// Encomendas. Dois caminhos:
//  1) Proposta visual aprovada pelo cliente → encomenda PROVISÓRIA (a administração valida) → a aguardar pagamento →
//     comprovativo validado → produção. Nunca vai para produção sem pagamento validado.
//  2) Produto normal: a encomenda nasce quando o pagamento é validado.
import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPT_LABEL, kzFmt, tgCall, type Proof } from "./payments.ts";
import { alreadySent, firstName, notifyCustomer, notifyLine, staffChatsFor } from "./customer-notify.ts";
import { closeOrderMargin } from "./costs.ts";
import { plainText, routeStaff } from "./ops-channel.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I para não confundir
export const PICKUP_TEXT = "Pode levantar na Luena Design: Luanda, Bairro Mártires de Kifangondo, Rua Nº 1, na rua da Clínica do Exército.";
export const STATUS_LABEL: Record<string, string> = {
  provisoria: "Provisória — a validar", aguarda_pagamento: "Validada — a aguardar pagamento",
  pagamento_validado: "Pagamento confirmado", em_producao: "Em produção", pronta: "Pronta", entregue: "Entregue", cancelada: "Cancelada",
};

export type Order = {
  id: number; code: string; proof_id: number | null; customer_id: string | null; customer_ref: string | null; customer_name: string | null;
  summary: string | null; department: string | null; status: string; delivery_method: "levantamento" | "domicilio";
  delivery_address: string | null; delivery_fee_kz: number | null; paid_kz: number | null; notifications: unknown[]; created_at: string;
  creative_id?: number | null; estimate_kz?: number | null; quantity?: number | null; paid_at?: string | null;
  validated_by?: string | null; validated_at?: string | null; cancel_reason?: string | null;
};

export function newOrderCode(): string {
  let s = "LD-";
  for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}
export const trackingUrl = (origin: string, code: string) => `${origin}/encomenda/${code}`;

/** Texto do aviso «pronta» para o cliente, conforme levantamento ou entrega. */
export function readyDetails(o: Pick<Order, "delivery_method" | "delivery_address" | "delivery_fee_kz">): string {
  if (o.delivery_method === "domicilio") {
    const fee = o.delivery_fee_kz != null ? ` Taxa de entrega: ${kzFmt(o.delivery_fee_kz)}, a pagar para a conta BAI da Luena Design (0040 0000 6111 5727 10149).` : "";
    return `Vamos entregar na morada indicada${o.delivery_address ? ` (${o.delivery_address})` : ""}. Um consultor vai combinar a hora consigo.${fee}`;
  }
  return PICKUP_TEXT;
}

/** Link wa.me que abre o WhatsApp do cliente com a mensagem já escrita (quem valida só carrega em Enviar). */
export function clientWaLink(ref: string | null, text: string): string | null {
  const d = (ref ?? "").replace(/\D/g, "");
  return d.length >= 9 && d.length <= 15 ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : null;
}
export function paidMessage(o: Pick<Order, "customer_name" | "code">, origin: string): string {
  const name = (o.customer_name ?? "").split(" ")[0];
  return `Olá${name ? ` ${name}` : ""}! A Luena Design confirmou o seu pagamento. A sua encomenda ${o.code} já está em produção (prazo normal: 4 a 6 dias úteis). Pode acompanhar aqui: ${trackingUrl(origin, o.code)}`;
}
export function readyMessage(o: Pick<Order, "customer_name" | "code" | "delivery_method" | "delivery_address" | "delivery_fee_kz">, origin: string): string {
  const name = (o.customer_name ?? "").split(" ")[0];
  return `Olá${name ? ` ${name}` : ""}! A sua encomenda ${o.code} da Luena Design está pronta. ${readyDetails(o)} Acompanhe aqui: ${trackingUrl(origin, o.code)}`;
}

export type OrderAction = "prod" | "ready" | "done" | "val" | "rej";
export function parseOrderCallback(data: unknown): { action: OrderAction; id: number } | null {
  if (typeof data !== "string") return null;
  const m = /^ord:(prod|ready|done|val|rej):(\d{1,12})$/.exec(data);
  return m ? { action: m[1] as OrderAction, id: Number(m[2]) } : null;
}
/** Valor da taxa escrito pelo admin no Telegram: "5000", "5.000 Kz", "5 000". */
export function parseFee(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const m = /^\s*([\d][\d .]*)(?:,\d{1,2})?\s*(kz|aoa)?\s*$/i.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(/[ .]/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? n : null;
}

async function logNotify(supa: SupabaseClient, o: Order, kind: string, r: { ok: boolean; error?: string }) {
  const list = [...(o.notifications ?? []), { kind, at: new Date().toISOString(), ok: r.ok, error: r.error ?? null }];
  await supa.from("orders").update({ notifications: list }).eq("id", o.id);
  o.notifications = list;
}

async function adminRecipients(supa: SupabaseClient, customerRef: string | null): Promise<number[]> {
  const { data } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
  return staffChatsFor(customerRef, (data ?? []).map((r) => r.chat_id));
}

/** Cria a encomenda a partir do comprovativo validado e avisa o cliente (modelo «pagamento validado»). */
export async function createOrderFromProof(supa: SupabaseClient, proof: Proof & { delivery_method?: string | null; delivery_address?: string | null }, origin: string, actor: string): Promise<Order | null> {
  const { data: existing } = await supa.from("orders").select("*").eq("proof_id", proof.id).maybeSingle();
  if (existing) return existing as Order;
  const now = new Date().toISOString();
  let order: Order | null = null;
  // Se o cliente tem uma encomenda provisória ou validada à espera de pagamento, o comprovativo é dessa encomenda.
  const waiting = await awaitingOrderFor(supa, proof.customer_ref);
  if (waiting) {
    const { data } = await supa.from("orders").update({
      proof_id: proof.id, status: "pagamento_validado", paid_kz: proof.amount_kz, paid_at: now,
      ...(proof.delivery_method === "domicilio" ? { delivery_method: "domicilio", delivery_address: proof.delivery_address ?? waiting.delivery_address } : {}),
      ...(waiting.department ? {} : { department: proof.department }),
      ...(waiting.status === "provisoria" ? { validated_by: actor.slice(0, 120), validated_at: now } : {}),
    }).eq("id", waiting.id).in("status", ["provisoria", "aguarda_pagamento"]).is("proof_id", null).select("*").maybeSingle();
    if (data) {
      order = data as Order;
      await supa.from("order_events").insert({ order_id: order.id, status: "pagamento_validado", actor, note: waiting.status === "provisoria" ? "Validada ao validar o pagamento." : null });
      await supa.from("audit_logs").insert({ actor, action: "order.paid", target: order.code, details: { proof: proof.id, from: waiting.status } });
    }
  }
  for (let attempt = 0; attempt < 5 && !order; attempt++) {
    const { data, error } = await supa.from("orders").insert({
      code: newOrderCode(), proof_id: proof.id, customer_id: proof.customer_id, customer_ref: proof.customer_ref,
      customer_name: proof.customer_name, summary: proof.order_summary, department: proof.department,
      delivery_method: proof.delivery_method === "domicilio" ? "domicilio" : "levantamento",
      delivery_address: proof.delivery_address ?? null, paid_kz: proof.amount_kz, paid_at: now,
    }).select("*").single();
    if (data) {
      order = data as Order;
      await supa.from("order_events").insert({ order_id: order.id, status: "pagamento_validado", actor });
    } else if (error && !/duplicate|unique/i.test(error.message)) throw new Error(`orders: ${error.message}`);
  }
  if (!order) return null;
  if (order.customer_id) await supa.from("crm_activities").insert({ customer_id: order.customer_id, kind: "sistema", body: `Encomenda ${order.code} criada (pagamento validado).` });

  // Cliente: pagamento confirmado + código e link (modelo luena_pagamento_confirmado; NÃO usar luena_encomenda_validada,
  // que pede o pagamento). Sem WHATSAPP_TEMPLATE_PAGAMENTO fica «modelo_inactivo» e a equipa usa o botão «Avisar cliente».
  await notifyCustomer(supa, order, "PAGAMENTO", "wa_pagamento", {
    nome: firstName(order.customer_name), codigo: order.code, link: trackingUrl(origin, order.code),
    valor: order.paid_kz != null ? kzFmt(Number(order.paid_kz)) : undefined,
  });

  // Entrega ao domicílio: o admin define a taxa conforme o local (no Telegram, respondendo com o valor).
  if (order.delivery_method === "domicilio" && order.delivery_fee_kz == null) {
    const text = [
      `🚚 <b>Definir taxa de entrega — ${order.code}</b>`,
      `Cliente: ${esc(order.customer_name ?? "—")}${order.customer_ref ? ` (${esc(order.customer_ref)})` : ""}`,
      `Morada: <b>${esc(order.delivery_address ?? "por confirmar")}</b>`,
      order.summary ? `Pedido: ${esc(order.summary.slice(0, 300))}` : null,
      `\n<b>Responda a esta mensagem só com o valor</b> (ex.: 5000). Também pode definir no portal, separador Encomendas.`,
    ].filter(Boolean).join("\n");
    const feeChats = await routeStaff(supa, await adminRecipients(supa, order.customer_ref), {
      kind: "taxa", flags: ["notify_payments"], customerRef: order.customer_ref, key: `taxa:${order.id}`,
      target: { id: order.id, code: order.code }, summary: plainText(text),
      params: () => [order.code, order.delivery_address ?? "morada por confirmar"],
    });
    for (const chat of feeChats) await tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML", reply_markup: { force_reply: true, selective: false } });
  }
  return order;
}

export function productionKeyboard(o: Pick<Order, "id">) {
  return { inline_keyboard: [[{ text: "🧵 Em produção", callback_data: `ord:prod:${o.id}` }, { text: "📦 Pronta", callback_data: `ord:ready:${o.id}` }]] };
}

/** Muda o estado da encomenda e avisa quem deve saber. */
export async function setOrderStatus(supa: SupabaseClient, id: number, status: "em_producao" | "pronta" | "entregue", actor: string, origin: string):
  Promise<{ ok: true; order: Order; notified: boolean } | { ok: false; reason: string }> {
  const allowedFrom: Record<string, string[]> = {
    em_producao: ["pagamento_validado"], pronta: ["pagamento_validado", "em_producao"], entregue: ["pronta"],
  };
  const patch: Record<string, unknown> = { status };
  if (status === "pronta") patch.ready_at = new Date().toISOString();
  if (status === "entregue") patch.delivered_at = new Date().toISOString();
  const { data } = await supa.from("orders").update(patch).eq("id", id).in("status", allowedFrom[status]).select("*").maybeSingle();
  if (!data) {
    const { data: cur } = await supa.from("orders").select("status, code").eq("id", id).maybeSingle();
    return { ok: false, reason: cur ? `A encomenda ${cur.code} já está «${STATUS_LABEL[cur.status] ?? cur.status}».` : "Encomenda não encontrada." };
  }
  const order = data as Order;
  await supa.from("order_events").insert({ order_id: order.id, status, actor });
  await supa.from("audit_logs").insert({ actor, action: `order.${status}`, target: order.code, details: {} });
  if (status === "entregue") await closeOrderMargin(supa, order.id, actor);

  let notified = false;
  if (status === "pronta") {
    // Pronta: uma pessoa da equipa liga ao cliente (decisão do Garcia). Avisa a administração e os consultores.
    const phone = order.customer_ref && /^\+\d{9,15}$/.test(order.customer_ref) ? order.customer_ref : null;
    const text = [
      `📦 <b>Encomenda ${order.code} pronta</b> (marcada por ${esc(actor)})`,
      `Cliente: ${esc(order.customer_name ?? "—")}`,
      phone ? `📞 <b>Ligue ao cliente: ${esc(phone)}</b>` : `📞 Ligue ao cliente (contacto: ${esc(order.customer_ref ?? "—")})`,
      order.delivery_method === "domicilio"
        ? `🚚 Entrega ao domicílio: ${esc(order.delivery_address ?? "morada por confirmar")}${order.delivery_fee_kz != null ? ` · taxa ${kzFmt(order.delivery_fee_kz)}` : " · ⚠️ taxa por definir"}. Combine a hora da entrega.`
        : `🏬 Levantamento na loja: combine a hora com o cliente.`,
      order.summary ? `Pedido: ${esc(order.summary.slice(0, 300))}` : null,
    ].filter(Boolean).join("\n");
    const { data: allCallers } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").or("notify_payments.eq.true,notify_handoff.eq.true");
    const callers = (await routeStaff(supa, staffChatsFor(order.customer_ref, (allCallers ?? []).map((c) => c.chat_id)), {
      kind: "pronta", flags: ["notify_payments", "notify_handoff"], customerRef: order.customer_ref, key: `pronta:${order.id}`,
      target: { id: order.id, code: order.code }, summary: plainText(text),
      params: () => [order.code, order.customer_name ?? "Cliente", order.delivery_method === "domicilio" ? `entrega em ${order.delivery_address ?? "morada por confirmar"}` : "levantamento na loja", phone ?? order.customer_ref ?? "sem número"],
    })).map((chat_id) => ({ chat_id }));
    const sent = await Promise.all((callers ?? []).map((c) => tgCall("sendMessage", {
      chat_id: c.chat_id, text, parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ Entregue / levantada", callback_data: `ord:done:${order.id}` }]] },
    })));
    notified = sent.some(Boolean);
    await logNotify(supa, order, "pronta_telegram", { ok: notified });
    // Cliente: encomenda pronta, com levantamento/entrega (modelo luena_encomenda_pronta). A chamada da equipa mantém-se.
    const wa = await notifyCustomer(supa, order, "PRONTA", "wa_pronta", {
      nome: firstName(order.customer_name), codigo: order.code, link: trackingUrl(origin, order.code), entrega: readyDetails(order),
    });
    const line = notifyLine(wa);
    if (line) await Promise.all((callers ?? []).map((c) => tgCall("sendMessage", { chat_id: c.chat_id, text: `${order.code}: ${line}`, parse_mode: "HTML" })));
  }
  if (status === "entregue") {
    await notifyCustomer(supa, order, "ENTREGUE", "wa_entregue", {
      nome: firstName(order.customer_name), codigo: order.code, link: trackingUrl(origin, order.code),
    });
  }
  return { ok: true, order, notified };
}

/** Define a taxa de entrega (admin). */
export async function setDeliveryFee(supa: SupabaseClient, code: string, fee: number, actor: string): Promise<Order | null> {
  const { data } = await supa.from("orders").update({ delivery_fee_kz: fee, delivery_fee_set_by: actor.slice(0, 120) })
    .eq("code", code.toUpperCase()).eq("delivery_method", "domicilio").neq("status", "cancelada").select("*").maybeSingle();
  if (data) await supa.from("audit_logs").insert({ actor, action: "order.delivery_fee", target: code, details: { fee } });
  return (data as Order) ?? null;
}

export function productionOrderText(o: Order): string {
  return [
    `🏭 <b>Pagamento validado — iniciar produção</b>`,
    `Encomenda <b>${o.code}</b>`,
    `Cliente: ${esc(o.customer_name ?? "—")}`,
    o.department ? `Secção: ${esc(DEPT_LABEL[o.department] ?? o.department)}` : null,
    o.summary ? `\n${esc(o.summary.slice(0, 800))}` : null,
    `\n${o.delivery_method === "domicilio" ? "🚚 Entrega ao domicílio" : "🏬 Levantamento na loja"} · Prazo normal: 4 a 6 dias úteis a partir de hoje.`,
    `Quando estiver pronta, carregue em «Pronta»: o cliente é avisado no WhatsApp.`,
  ].filter(Boolean).join("\n");
}

/** Depois de validar: cria a encomenda, avisa a produção (botões Em produção/Pronta) e dá a quem validou o link para avisar o cliente. */
export async function afterProofValidated(supa: SupabaseClient, proof: Proof, origin: string, actor: string): Promise<{ order: Order | null; productionNotified: number }> {
  const order = await createOrderFromProof(supa, proof, origin, actor);
  if (!order) return { order: null, productionNotified: 0 };
  // Produção por etapas: gera o roteiro e avisa a secção da 1.ª etapa (botões Iniciar/Concluir).
  // Sem roteiro configurado, mantém o aviso antigo (botões Em produção/Pronta).
  let sent: unknown[] = [];
  try {
    const { startProduction } = await import("./production.ts");
    const p = await startProduction(supa, order);
    if (p.tasks.length) sent = Array(p.notified).fill(true);
  } catch (e) { console.error("produção:", e instanceof Error ? e.message : e); }
  if (!sent.length) {
    const { count } = await supa.from("production_tasks").select("id", { count: "exact", head: true }).eq("order_id", order.id);
    if (!count) {
      const { data: prod } = await supa.from("telegram_recipients").select("chat_id, department").eq("status", "approved").eq("notify_production", true);
      const text = productionOrderText(order);
      const targets = (await routeStaff(supa, staffChatsFor(order.customer_ref, (prod ?? []).filter((r) => !order.department || !r.department || r.department === order.department).map((r) => r.chat_id)), {
        kind: "alerta", flags: ["notify_production"], department: order.department, customerRef: order.customer_ref, key: `producao:${order.id}`,
        target: { id: order.id, code: order.code }, summary: plainText(text),
        params: () => ["iniciar produção", `pagamento validado da encomenda ${order.code} (${order.customer_name ?? "cliente"}); marque «Em produção» e «Pronta» no portal`],
      })).map((chat_id) => ({ chat_id }));
      sent = await Promise.all(targets.map((r) => tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML", reply_markup: productionKeyboard(order) })));
    }
  }

  // Quem recebeu o comprovativo vê o código da encomenda e, sem modelo WhatsApp, o botão para avisar o cliente.
  const autoSent = alreadySent(order.notifications, "wa_pagamento");
  const wa = autoSent ? null : clientWaLink(order.customer_ref, paidMessage(order, origin));
  const rows: unknown[][] = [];
  if (wa) rows.push([{ text: "📲 Avisar cliente no WhatsApp", url: wa }]);
  rows.push([{ text: "🔎 Ver acompanhamento", url: trackingUrl(origin, order.code) }]);
  const info = `🧾 Encomenda <b>${order.code}</b> criada. Produção avisada: ${sent.filter(Boolean).length}.\n${autoSent ? "Cliente avisado no WhatsApp automaticamente." : wa ? "👉 Carregue em «Avisar cliente no WhatsApp» e depois em Enviar." : "Cliente sem número de WhatsApp: avise-o por outro meio."}`;
  for (const m of proof.tg_messages ?? []) {
    await tgCall("sendMessage", { chat_id: m.chat_id, text: info, parse_mode: "HTML", reply_markup: { inline_keyboard: rows }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }
  // Programa de afiliados: comissão sobre o pagamento validado (idempotente pelo comprovativo).
  try {
    const { commissionFromProof } = await import("./affiliates.ts");
    await commissionFromProof(supa, proof, order.id);
  } catch (e) { console.error("afiliados comissão:", e instanceof Error ? e.message : e); }
  return { order, productionNotified: sent.filter(Boolean).length };
}

/** A encomenda (provisória ou validada) que espera pagamento deste cliente, a mais recente. */
export async function awaitingOrderFor(supa: SupabaseClient, customerRef: string | null): Promise<Order | null> {
  if (!customerRef) return null;
  const { data } = await supa.from("orders").select("*").eq("customer_ref", customerRef).in("status", ["provisoria", "aguarda_pagamento"])
    .is("proof_id", null).order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as Order) ?? null;
}

export function validationKeyboard(o: Pick<Order, "id">) {
  return { inline_keyboard: [[{ text: "✅ Validar encomenda", callback_data: `ord:val:${o.id}` }, { text: "❌ Recusar", callback_data: `ord:rej:${o.id}` }]] };
}

/** Resumo para a administração validar a encomenda provisória (Telegram e portal). */
export function provisionalText(o: Order, extra: { product?: string | null; unitPrice?: number | null; priceText?: string | null; notes?: string | null; creativeId?: number | null }): string {
  return [
    `🟡 <b>Encomenda provisória ${o.code} — validar</b>`,
    `Cliente: ${esc(o.customer_name ?? "—")}${o.customer_ref ? ` (${esc(o.customer_ref)})` : ""}`,
    extra.product ? `Produto: <b>${esc(extra.product)}</b>` : null,
    o.quantity ? `Quantidade: <b>${o.quantity}</b>` : `Quantidade: por confirmar`,
    o.summary ? `Especificações: ${esc(o.summary.slice(0, 600))}` : null,
    extra.notes ? `Notas do cliente: ${esc(extra.notes.slice(0, 300))}` : null,
    extra.priceText ? `Preço de tabela: ${esc(extra.priceText)}` : `Preço de tabela: sem preço fixo (orçamento à medida)`,
    o.estimate_kz != null ? `Valor estimado: <b>${kzFmt(o.estimate_kz)}</b>${extra.unitPrice ? ` (${kzFmt(extra.unitPrice)} × ${o.quantity})` : ""}` : null,
    extra.creativeId ? `Proposta visual aprovada: Criativo #${extra.creativeId} (imagem acima; portal → Criativos)` : null,
    `\nA encomenda <b>não vai para produção</b> sem validação e sem pagamento validado.`,
    `👉 <b>Validar</b>: confirme preço, quantidades e prazo; depois o cliente recebe os dados de pagamento.`,
  ].filter(Boolean).join("\n");
}

export function awaitingPaymentMessage(o: Pick<Order, "customer_name" | "code" | "estimate_kz">, origin: string): string {
  const name = (o.customer_name ?? "").split(" ")[0];
  return `Olá${name ? ` ${name}` : ""}! A Luena Design validou a sua encomenda ${o.code}${o.estimate_kz != null ? ` no valor de ${kzFmt(o.estimate_kz)}` : ""}. Para avançarmos para a produção, faça a transferência para o Banco BAI, titular Luena Design, coordenada 0040 0000 6111 5727 10149, e envie o comprovativo neste WhatsApp. Acompanhe aqui: ${trackingUrl(origin, o.code)}`;
}

/** Administração valida (→ a aguardar pagamento) ou recusa (→ cancelada) a encomenda provisória. */
export async function decideProvisional(supa: SupabaseClient, id: number, approve: boolean, actor: string, origin: string, opts: { estimate?: number | null; reason?: string | null } = {}):
  Promise<{ ok: true; order: Order; waLink: string | null; autoSent: boolean } | { ok: false; reason: string }> {
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = approve
    ? { status: "aguarda_pagamento", validated_by: actor.slice(0, 120), validated_at: now, ...(opts.estimate != null ? { estimate_kz: opts.estimate } : {}) }
    : { status: "cancelada", cancel_reason: (opts.reason ?? "Recusada na validação").slice(0, 300) };
  const { data } = await supa.from("orders").update(patch).eq("id", id).eq("status", "provisoria").select("*").maybeSingle();
  if (!data) {
    const { data: cur } = await supa.from("orders").select("status, code").eq("id", id).maybeSingle();
    return { ok: false, reason: cur ? `A encomenda ${cur.code} já está «${STATUS_LABEL[cur.status] ?? cur.status}».` : "Encomenda não encontrada." };
  }
  const order = data as Order;
  await supa.from("order_events").insert({ order_id: order.id, status: approve ? "aguarda_pagamento" : "cancelada", actor, note: approve ? null : order.cancel_reason });
  await supa.from("audit_logs").insert({ actor, action: approve ? "order.validated" : "order.rejected", target: order.code, details: { estimate: order.estimate_kz ?? null, reason: order.cancel_reason ?? null } });
  if (order.customer_id) await supa.from("crm_activities").insert({ customer_id: order.customer_id, kind: "sistema", body: approve ? `Encomenda ${order.code} validada; a aguardar pagamento.` : `Encomenda provisória ${order.code} recusada.` });
  if (!approve) return { ok: true, order, waLink: null, autoSent: false };
  // Cliente: encomenda validada + valor; o modelo pede-lhe que responda para receber os dados de pagamento.
  const wa = await notifyCustomer(supa, order, "VALIDADA", "wa_validada", {
    nome: firstName(order.customer_name), codigo: order.code, link: trackingUrl(origin, order.code),
    valor: order.estimate_kz != null ? kzFmt(Number(order.estimate_kz)) : undefined,
  });
  const autoSent = wa.ok;
  return { ok: true, order, waLink: autoSent ? null : clientWaLink(order.customer_ref, awaitingPaymentMessage(order, origin)), autoSent };
}
