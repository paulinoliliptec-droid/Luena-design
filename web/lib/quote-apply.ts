// Efeitos de um orçamento: oficial (CRM, escalada, proposta ao cliente), perdido, aceite pelo cliente (encomenda).
import type { SupabaseClient } from "@supabase/supabase-js";
import { kzFmt, tgCall } from "./payments.ts";
import { forwardText } from "./post-call.ts";
import { updateEscalation } from "./escalations.ts";
import { isTestCustomer, staffChatsFor } from "./customer-notify.ts";
import { sendTemplate, waUserId, type WaResult } from "./whatsapp.ts";
import { logError } from "./observe.ts";
import { newOrderCode, trackingUrl } from "./orders.ts";
import { luandaDate } from "./production.ts";
import { issueProforma } from "./proforma.ts";
import { acceptDecision, ddmmyyyy, quoteNotifyMode, quoteParams, quoteSendBlock, quoteSummary, validUntil, type Quote } from "./quotes.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Texto curto que fica como nota da escalada e no histórico do cliente. */
export function quoteNote(q: Pick<Quote, "id" | "resultado" | "product" | "quantity" | "total_kz" | "deadline_text" | "lost_reason" | "next_step">): string {
  if (q.resultado === "perdido") return `Orçamento #${q.id}: perdido${q.lost_reason ? ` (${q.lost_reason})` : ""}.`;
  return [`Orçamento #${q.id}: ${q.product ?? "—"}`, q.quantity ? `${q.quantity} un.` : null, q.total_kz != null ? kzFmt(q.total_kz) : null,
    q.deadline_text ? `prazo ${q.deadline_text}` : null, q.resultado ? `(${q.resultado})` : null, q.next_step ? `— ${q.next_step}` : null].filter(Boolean).join(", ").replace(", (", " (").replace(", —", " —");
}

export const siteOrigin = () => (process.env.PUBLIC_SITE_URL ?? "https://luena-design.vercel.app").replace(/\/+$/, "");

async function customerIdFor(supa: SupabaseClient, q: Quote): Promise<string | null> {
  if (q.customer_id) return q.customer_id;
  if (q.customer_ref) {
    const { data } = await supa.from("crm_customers").select("id").eq("phone", q.customer_ref).maybeSingle();
    if (data?.id) return data.id;
  }
  return null;
}

/** Cliente novo escolhido no Telegram: só entra no CRM depois do ✅ (antes disso nada muda no CRM). */
async function createCustomerIfNew(supa: SupabaseClient, q: Quote, actor: string): Promise<string | null> {
  if (!q.new_customer || !q.customer_name) return null;
  const phone = q.customer_ref && /^\+?\d{9,15}$/.test(q.customer_ref) ? q.customer_ref : null;
  const { data } = await supa.from("crm_customers").insert({ name: q.customer_name.slice(0, 200), phone, source: "manual", notes: `Criado no Telegram por ${actor} (Orçamento #${q.id}).` }).select("id").single();
  return data?.id ?? null;
}

/** Histórico de cada preço validado: quem, quando, transcrição, áudio original e preço anterior. */
export async function recordPriceHistory(supa: SupabaseClient, q: Quote, actor: string, action: string, old: { total: number | null; items: unknown } | null): Promise<void> {
  await supa.from("quote_price_history").insert({
    quote_id: q.id, action, actor: actor.slice(0, 120), old_total_kz: old?.total ?? null, new_total_kz: q.total_kz,
    old_items: old?.items ?? null, new_items: q.items ?? [], discount_kz: q.discount_kz ?? 0,
    transcript: q.raw_text, voice_file_ids: q.voice_file_ids ?? [], revises_quote_id: q.revises_quote_id ?? null,
  });
}

/** Negócio no CRM (cria ou actualiza) com o valor e o estado. */
async function upsertDeal(supa: SupabaseClient, q: Quote, customerId: string | null, stage: "proposta" | "ganho" | "perdido"): Promise<string | null> {
  if (!customerId) return q.deal_id;
  const row = { customer_id: customerId, title: `Orçamento #${q.id}${q.product ? ` — ${q.product}` : ""}`.slice(0, 200), product: q.product, quantity: q.quantity, value_kz: q.total_kz, stage, expected_date: q.due_date };
  if (q.deal_id) { await supa.from("crm_deals").update(row).eq("id", q.deal_id); return q.deal_id; }
  const { data } = await supa.from("crm_deals").insert(row).select("id").single();
  return data?.id ?? null;
}

async function tellReporter(q: Quote, text: string) {
  if (!q.reported_chat) return;
  await tgCall("sendMessage", { chat_id: q.reported_chat, text, parse_mode: "HTML", disable_web_page_preview: true });
}

/** Preço oficial: validade, CRM, escalada fechada com a nota, auditoria e (se ligado) proposta ao cliente. */
export async function applyOfficial(supa: SupabaseClient, q: Quote, actor: string, prevTotal?: number | null): Promise<Quote> {
  const customerId = (await customerIdFor(supa, q)) ?? (await createCustomerIfNew(supa, q, actor));
  // Revisão: o orçamento anterior do mesmo cliente deixa de valer (a pró-forma dele passa a «substituída»).
  let old: { total: number | null; items: unknown } | null = prevTotal != null ? { total: prevTotal, items: q.items ?? [] } : null;
  if (q.revises_quote_id) {
    const { data: prev } = await supa.from("quotes").update({ status: "expirado", lost_reason: `Substituído pelo Orçamento #${q.id}` })
      .eq("id", q.revises_quote_id).in("status", ["oficial", "enviado"]).select("total_kz, items").maybeSingle();
    if (prev && !old) old = { total: prev.total_kz, items: prev.items };
  }
  const valid = q.valid_until ?? validUntil(new Date());
  const dealId = await upsertDeal(supa, { ...q, valid_until: valid }, customerId, "proposta");
  const { data } = await supa.from("quotes").update({ valid_until: valid, customer_id: customerId, deal_id: dealId }).eq("id", q.id).select("*").single();
  const fresh = (data ?? { ...q, valid_until: valid }) as Quote;
  const note = quoteNote(fresh);
  if (customerId) {
    await supa.from("crm_activities").insert({ customer_id: customerId, deal_id: dealId, kind: "orcamento", author_email: actor.slice(0, 120), body: `${note} Válido até ${ddmmyyyy(valid)}. Aprovado por ${actor}.` });
    await supa.from("crm_customers").update({ stage: "proposta", last_contact_at: new Date().toISOString() }).eq("id", customerId).in("stage", ["novo", "qualificado"]);
  }
  if (fresh.escalation_id) await updateEscalation(supa, fresh.escalation_id, "done", actor, note);
  await supa.from("audit_logs").insert({ actor, action: "quote.official", target: `quote:${q.id}`, details: { total_kz: fresh.total_kz, quantity: fresh.quantity, escalation: fresh.escalation_id, old_total_kz: old?.total ?? null } });
  await recordPriceHistory(supa, fresh, actor, prevTotal != null ? "ajustado_e_validado" : "validado", old);
  // Pró-forma pedida: substitui a proposta automática (leva o mesmo preço e o PDF).
  if (fresh.wants_proforma) {
    const pf = await issueProforma(supa, fresh, actor, siteOrigin());
    await tellReporter(fresh, pf.ok
      ? `✅ <b>Orçamento #${q.id} oficial</b> (${esc(actor)}).\n${esc(note)}\nPró-forma <b>${esc(pf.number)}</b> emitida${pf.reused ? " (já existia)" : ""}.`
      : `✅ <b>Orçamento #${q.id} oficial</b> (${esc(actor)}).\n${esc(note)}\n⚠️ Pró-forma não emitida: ${esc(pf.error)}.`);
    return fresh;
  }
  const wa = await sendQuoteToCustomer(supa, fresh);
  const waLine = wa.ok ? "📲 Proposta enviada ao cliente no WhatsApp." : wa.skipped === "modelo_inactivo" || wa.skipped === "desligado"
    ? "ℹ️ Proposta automática ainda desligada (modelo à espera da Meta): o agente usa este preço quando o cliente voltar a escrever."
    : `⚠️ Proposta não enviada: ${esc(wa.skipped ?? wa.error ?? "erro")}.`;
  await tellReporter(fresh, `✅ <b>Orçamento #${q.id} oficial</b> (${esc(actor)}).\n${esc(note)}\n${waLine}`);
  if (fresh.reported_chat) await tgCall("sendMessage", { chat_id: fresh.reported_chat, text: `Orçamento #${q.id}: se o cliente pedir pró-forma, carregue aqui.`,
    reply_markup: { inline_keyboard: [[{ text: "📄 Emitir pró-forma", callback_data: `quo:pf:${q.id}` }]] } });
  if (!wa.ok && fresh.reported_chat) {
    // Sem proposta automática: mensagem pronta para o consultor reencaminhar; o cliente aceita com um toque.
    await tellReporter(fresh, "📤 <b>Reencaminhe a mensagem seguinte ao cliente</b> (toque nela → Reencaminhar, ou copie e cole no WhatsApp). Com um toque no link, o cliente aceita e o agente trata do pagamento.");
    await tgCall("sendMessage", { chat_id: fresh.reported_chat, text: forwardText(fresh), disable_web_page_preview: true });
  }
  return fresh;
}

/** Relato «perdido»: CRM e escalada fechados, fica para a análise de preços. */
export async function applyLost(supa: SupabaseClient, q: Quote, actor: string): Promise<void> {
  const customerId = await customerIdFor(supa, q);
  const dealId = await upsertDeal(supa, q, customerId, "perdido");
  await supa.from("quotes").update({ customer_id: customerId, deal_id: dealId }).eq("id", q.id);
  const note = quoteNote(q);
  if (customerId) await supa.from("crm_activities").insert({ customer_id: customerId, deal_id: dealId, kind: "orcamento", author_email: actor.slice(0, 120), body: note });
  if (q.escalation_id) await updateEscalation(supa, q.escalation_id, "done", actor, note);
  await supa.from("audit_logs").insert({ actor, action: "quote.lost", target: `quote:${q.id}`, details: { reason: q.lost_reason, escalation: q.escalation_id } });
}

/** Proposta ao cliente pelo modelo luena_proposta_orcamento (interruptor WHATSAPP_QUOTE_NOTIFY, por omissão off). */
export async function sendQuoteToCustomer(supa: SupabaseClient, q: Quote): Promise<WaResult & { skipped?: string }> {
  let r: WaResult & { skipped?: string };
  const mode = quoteNotifyMode();
  const user = waUserId(q.customer_ref);
  const params = quoteParams(q);
  const block = quoteSendBlock(q);
  if (block) return { ok: false, skipped: block === "ja_enviado" ? "proposta já enviada" : "falha anterior: verificar o estado antes de reenviar" };
  if (mode === "off") r = { ok: false, skipped: "desligado" };
  else if (!process.env.WHATSAPP_TEMPLATE_PROPOSTA) r = { ok: false, skipped: "modelo_inactivo" };
  else if (!user) r = { ok: false, skipped: "cliente sem número WhatsApp" };
  else if (mode === "test" && !isTestCustomer(q.customer_ref)) r = { ok: false, skipped: "bloqueado_teste" };
  else {
    const { data: out } = await supa.from("wa_opt_outs").select("wa_user").eq("wa_user", user).maybeSingle();
    r = out ? { ok: false, skipped: "cliente pediu para parar" }
      : await sendTemplate(q.customer_ref, "WHATSAPP_TEMPLATE_PROPOSTA", params, {
        modo_conversa: "cliente", outbound_reason: "proposta_orcamento", customer_name: q.customer_name ?? "",
        next_step: `Proposta do Orçamento n.º ${q.id} enviada: ${q.product ?? "pedido"}, ${q.quantity ?? "—"} un., total ${kzFmt(q.total_kz)}, válida até ${ddmmyyyy(q.valid_until)}. Se o cliente aceitar ou recusar, usar responder_orcamento.`.slice(0, 500),
      });
    if (!r.ok && !r.skipped) logError("whatsapp cliente", `luena_proposta_orcamento → falhado: ${r.error ?? "erro"}`, { quote: q.id });
  }
  // Guarda os valores exactos das 6 variáveis ({{1}}…{{6}}) junto do resultado.
  const patch: Record<string, unknown> = { wa_result: { ...r, params, mode, at: new Date().toISOString() } };
  if (r.ok) Object.assign(patch, { status: "enviado", sent_at: new Date().toISOString() });
  await supa.from("quotes").update(patch).eq("id", q.id).in("status", ["oficial", "enviado"]);
  return r;
}

/** Último orçamento oficial/enviado deste número (o mais recente). */
export async function latestQuoteFor(supa: SupabaseClient, phone: string): Promise<Quote | null> {
  const { data } = await supa.from("quotes").select("*").eq("customer_ref", phone).in("status", ["oficial", "enviado", "aceite"])
    .order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as Quote) ?? null;
}

/** O cliente aceitou ou recusou (ferramenta do agente). Aceite → encomenda directamente a aguardar pagamento. */
export async function respondQuote(supa: SupabaseClient, phone: string, accept: boolean, motivo: string | null, origin: string):
  Promise<{ ok: boolean; estado: string; message: string; codigo?: string; valor?: string }> {
  const q = await latestQuoteFor(supa, phone);
  if (!q) return { ok: false, estado: "sem_orcamento", message: "Não há orçamento aprovado para este cliente. Escala para um consultor (escalar_consultor)." };
  if (!accept) {
    if (q.status === "aceite") return { ok: false, estado: "ja_aceite", message: "Este orçamento já foi aceite; não o cancele aqui. Escala para um consultor." };
    await supa.from("quotes").update({ status: "recusado", lost_reason: motivo?.slice(0, 300) ?? null }).eq("id", q.id).in("status", ["oficial", "enviado"]);
    await upsertDeal(supa, q, await customerIdFor(supa, q), "perdido");
    await supa.from("audit_logs").insert({ actor: "agente", action: "quote.refused", target: `quote:${q.id}`, details: { motivo } });
    await tellReporter(q, `❌ O cliente recusou o <b>Orçamento #${q.id}</b>${motivo ? `: ${esc(motivo)}` : "."}`);
    return { ok: true, estado: "recusado", message: "Registado. Agradece e pergunta se pode ajudar com outra coisa." };
  }
  const decision = acceptDecision(q, luandaDate());
  if (decision === "ja_aceite") {
    const { data: o } = q.order_id ? await supa.from("orders").select("code, estimate_kz").eq("id", q.order_id).maybeSingle() : { data: null };
    return { ok: true, estado: "ja_aceite", codigo: o?.code, valor: o ? kzFmt(o.estimate_kz) : undefined, message: "Já estava aceite: dá os dados de pagamento e pede o comprovativo." };
  }
  if (decision === "expirado") {
    await supa.from("quotes").update({ status: "expirado" }).eq("id", q.id).in("status", ["oficial", "enviado"]);
    return { ok: false, estado: "expirado", message: `O orçamento expirou a ${ddmmyyyy(q.valid_until)}. Explica com simpatia e escala para um consultor confirmar o preço (escalar_consultor, motivo negociacao).` };
  }
  if (decision !== "criar") return { ok: false, estado: "indisponivel", message: "O preço ainda não foi aprovado pela equipa. Diz que o consultor confirma em breve." };

  const order = await acceptQuoteRecord(supa, q, origin, "agente", true);
  if (!order) return respondQuote(supa, phone, true, motivo, origin);
  return { ok: true, estado: "aceite", codigo: order.code, valor: kzFmt(q.total_kz), message: "Encomenda registada. Dá os dados de pagamento (BAI, titular Luena Design, coordenada 0040 0000 6111 5727 10149), o código e pede o comprovativo aqui no WhatsApp." };
}

/**
 * Aceite do orçamento → encomenda a aguardar pagamento. Usado pelo agente (cliente disse «aceito») e pelo consultor
 * (reencaminhou o comprovativo: quem pagou aceitou). null = outro aceite chegou primeiro.
 */
export async function acceptQuoteRecord(supa: SupabaseClient, q: Quote, origin: string, actor: string, tellConsultant: boolean): Promise<{ id: number; code: string } | null> {
  const customerId = await customerIdFor(supa, q);
  const summary = [q.product, q.quantity ? `${q.quantity} un.` : null, q.deadline_text ? `prazo: ${q.deadline_text}` : null, `Orçamento #${q.id}`].filter(Boolean).join(" · ");
  let order: { id: number; code: string } | null = null;
  for (let i = 0; i < 3 && !order; i++) {
    const { data, error } = await supa.from("orders").insert({
      code: newOrderCode(), status: "aguarda_pagamento", customer_id: customerId, customer_ref: q.customer_ref, customer_name: q.customer_name,
      summary, quantity: q.quantity, estimate_kz: q.total_kz, validated_by: q.approved_by ?? "orçamento", validated_at: new Date().toISOString(),
    }).select("id, code").single();
    if (data) order = data; else if (error && !/duplicate|unique/i.test(error.message)) throw new Error(`orders: ${error.message}`);
  }
  if (!order) throw new Error("orders: sem código livre");
  // Condicional: se dois «aceitar» chegarem juntos, só um liga a encomenda; o outro cancela a sua.
  const { data: won } = await supa.from("quotes").update({ status: "aceite", accepted_at: new Date().toISOString(), order_id: order.id, customer_id: customerId })
    .eq("id", q.id).is("order_id", null).select("id").maybeSingle();
  if (!won) {
    await supa.from("orders").update({ status: "cancelada", cancel_reason: "Duplicado do aceite do orçamento" }).eq("id", order.id);
    return null;
  }
  await supa.from("order_events").insert({ order_id: order.id, status: "aguarda_pagamento", actor: actor.slice(0, 120), note: `Aceite do Orçamento #${q.id}` });
  await upsertDeal(supa, q, customerId, "ganho");
  if (customerId) await supa.from("crm_activities").insert({ customer_id: customerId, kind: "sistema", body: `Cliente aceitou o Orçamento #${q.id} → encomenda ${order.code} (a aguardar pagamento).` });
  await supa.from("audit_logs").insert({ actor: actor.slice(0, 120), action: "quote.accepted", target: `quote:${q.id}`, details: { order: order.code, total_kz: q.total_kz } });
  const chats = tellConsultant ? staffChatsFor(q.customer_ref, q.reported_chat ? [q.reported_chat] : []) : [];
  for (const chat of chats) {
    await tgCall("sendMessage", { chat_id: chat, parse_mode: "HTML", disable_web_page_preview: true,
      text: `🎉 O cliente aceitou o Orçamento #${q.id} → ${order.code} (${kzFmt(q.total_kz)}), a aguardar pagamento.\nO agente pediu o comprovativo no WhatsApp. Se o comprovativo lhe chegar a si, <b>reencaminhe-o aqui em resposta a esta mensagem</b> (foto ou PDF).\n${trackingUrl(origin, order.code)}` });
  }
  return order;
}

/** Orçamentos que passaram da validade (sem avisar o cliente). */
export async function expireQuotes(supa: SupabaseClient, today = luandaDate()): Promise<number> {
  const { data } = await supa.from("quotes").update({ status: "expirado" }).in("status", ["oficial", "enviado"]).lt("valid_until", today).select("id");
  return data?.length ?? 0;
}

export { quoteSummary };
