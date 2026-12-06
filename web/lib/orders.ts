// Encomendas: nascem quando o pagamento é validado; o cliente recebe o código e acompanha no site.
import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPT_LABEL, kzFmt, tgCall, type Proof } from "./payments.ts";
import { sendTemplate } from "./whatsapp.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I para não confundir
export const PICKUP_TEXT = "Pode levantar na Luena Design: Luanda, Bairro Mártires de Kifangondo, Rua Nº 1, na rua da Clínica do Exército.";
export const STATUS_LABEL: Record<string, string> = {
  pagamento_validado: "Pagamento confirmado", em_producao: "Em produção", pronta: "Pronta", entregue: "Entregue", cancelada: "Cancelada",
};

export type Order = {
  id: number; code: string; proof_id: number | null; customer_id: string | null; customer_ref: string | null; customer_name: string | null;
  summary: string | null; department: string | null; status: string; delivery_method: "levantamento" | "domicilio";
  delivery_address: string | null; delivery_fee_kz: number | null; paid_kz: number | null; notifications: unknown[]; created_at: string;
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

export function parseOrderCallback(data: unknown): { action: "prod" | "ready" | "done"; id: number } | null {
  if (typeof data !== "string") return null;
  const m = /^ord:(prod|ready|done):(\d{1,12})$/.exec(data);
  return m ? { action: m[1] as "prod" | "ready" | "done", id: Number(m[2]) } : null;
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

async function adminRecipients(supa: SupabaseClient): Promise<number[]> {
  const { data } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
  return (data ?? []).map((r) => r.chat_id);
}

/** Cria a encomenda a partir do comprovativo validado e avisa o cliente (modelo «pagamento validado»). */
export async function createOrderFromProof(supa: SupabaseClient, proof: Proof & { delivery_method?: string | null; delivery_address?: string | null }, origin: string, actor: string): Promise<Order | null> {
  const { data: existing } = await supa.from("orders").select("*").eq("proof_id", proof.id).maybeSingle();
  if (existing) return existing as Order;
  let order: Order | null = null;
  for (let attempt = 0; attempt < 5 && !order; attempt++) {
    const { data, error } = await supa.from("orders").insert({
      code: newOrderCode(), proof_id: proof.id, customer_id: proof.customer_id, customer_ref: proof.customer_ref,
      customer_name: proof.customer_name, summary: proof.order_summary, department: proof.department,
      delivery_method: proof.delivery_method === "domicilio" ? "domicilio" : "levantamento",
      delivery_address: proof.delivery_address ?? null, paid_kz: proof.amount_kz,
    }).select("*").single();
    if (data) order = data as Order;
    else if (error && !/duplicate|unique/i.test(error.message)) throw new Error(`orders: ${error.message}`);
  }
  if (!order) return null;
  await supa.from("order_events").insert({ order_id: order.id, status: "pagamento_validado", actor });
  if (order.customer_id) await supa.from("crm_activities").insert({ customer_id: order.customer_id, kind: "sistema", body: `Encomenda ${order.code} criada (pagamento validado).` });

  // Cliente: pagamento confirmado + link de acompanhamento. {{1}} nome, {{2}} código, {{3}} link
  const r = await sendTemplate(order.customer_ref, "WHATSAPP_TEMPLATE_PAGAMENTO", [
    (order.customer_name ?? "cliente").split(" ")[0], order.code, trackingUrl(origin, order.code),
  ]);
  await logNotify(supa, order, "pagamento_validado", r);

  // Entrega ao domicílio: o admin define a taxa conforme o local (no Telegram, respondendo com o valor).
  if (order.delivery_method === "domicilio" && order.delivery_fee_kz == null) {
    const text = [
      `🚚 <b>Definir taxa de entrega — ${order.code}</b>`,
      `Cliente: ${esc(order.customer_name ?? "—")}${order.customer_ref ? ` (${esc(order.customer_ref)})` : ""}`,
      `Morada: <b>${esc(order.delivery_address ?? "por confirmar")}</b>`,
      order.summary ? `Pedido: ${esc(order.summary.slice(0, 300))}` : null,
      `\n<b>Responda a esta mensagem só com o valor</b> (ex.: 5000). Também pode definir no portal, separador Encomendas.`,
    ].filter(Boolean).join("\n");
    for (const chat of await adminRecipients(supa)) await tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML", reply_markup: { force_reply: true, selective: false } });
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
    const { data: callers } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").or("notify_payments.eq.true,notify_handoff.eq.true");
    const sent = await Promise.all((callers ?? []).map((c) => tgCall("sendMessage", {
      chat_id: c.chat_id, text, parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ Entregue / levantada", callback_data: `ord:done:${order.id}` }]] },
    })));
    notified = sent.some(Boolean);
    await logNotify(supa, order, "pronta_telegram", { ok: notified });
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
      const targets = (prod ?? []).filter((r) => !order.department || !r.department || r.department === order.department);
      const text = productionOrderText(order);
      sent = await Promise.all(targets.map((r) => tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML", reply_markup: productionKeyboard(order) })));
    }
  }

  // Quem recebeu o comprovativo vê o código da encomenda e, sem modelo WhatsApp, o botão para avisar o cliente.
  const autoSent = (order.notifications as { kind: string; ok: boolean }[]).some((n) => n.kind === "pagamento_validado" && n.ok);
  const wa = autoSent ? null : clientWaLink(order.customer_ref, paidMessage(order, origin));
  const rows: unknown[][] = [];
  if (wa) rows.push([{ text: "📲 Avisar cliente no WhatsApp", url: wa }]);
  rows.push([{ text: "🔎 Ver acompanhamento", url: trackingUrl(origin, order.code) }]);
  const info = `🧾 Encomenda <b>${order.code}</b> criada. Produção avisada: ${sent.filter(Boolean).length}.\n${autoSent ? "Cliente avisado no WhatsApp automaticamente." : wa ? "👉 Carregue em «Avisar cliente no WhatsApp» e depois em Enviar." : "Cliente sem número de WhatsApp: avise-o por outro meio."}`;
  for (const m of proof.tg_messages ?? []) {
    await tgCall("sendMessage", { chat_id: m.chat_id, text: info, parse_mode: "HTML", reply_markup: { inline_keyboard: rows }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }
  return { order, productionNotified: sent.filter(Boolean).length };
}
