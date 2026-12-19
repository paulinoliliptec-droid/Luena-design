// Relato da chamada no Telegram: o consultor responde à escalada com voz/texto ou usa «Responder por perguntas».
// O bot arruma os campos, pergunta só o que falta, mostra o resumo com Confirmar/Corrigir e aplica a regra do preço.
import type { SupabaseClient } from "@supabase/supabase-js";
import { registerProof, tgCall } from "./payments.ts";
import { staffChatsFor } from "./customer-notify.ts";
import { structureReport, parseKzSpoken } from "./quote-parse.ts";
import { acceptQuoteRecord, applyLost, applyOfficial, siteOrigin } from "./quote-apply.ts";
import { issueProforma } from "./proforma.ts";
import { luandaDate } from "./production.ts";
import {
  ELISIO_CHAT, HIGH_VALUE_KZ, approvalAudience, approvalKeyboard, confirmKeyboard, missingFields, nextQuestion, officialDecision,
  acceptDecision, proofReplyTarget, quoteSummary, replyTarget, reportGate, type Quote, type QuoteField,
} from "./quotes.ts";

type Who = { chat_id: number; name: string | null; status: string; notify_handoff: boolean; can_price: boolean };
type TgMsg = { chat_id: number; message_id: number };

async function who(supa: SupabaseClient, chat: number): Promise<Who | null> {
  const { data } = await supa.from("telegram_recipients").select("chat_id, name, status, notify_handoff, can_price").eq("chat_id", chat).maybeSingle();
  return data && data.status === "approved" ? (data as Who) : null;
}
const actorName = (w: Who) => `${w.name ?? "Consultor"} (Telegram)`;

/** Quem não tem permissão: recusa e fica registado (auditoria). */
export async function logDenied(supa: SupabaseClient, from: any, what: string): Promise<void> {
  await supa.from("audit_logs").insert({ actor: `telegram:${from?.id ?? "?"}`, action: "pricing.denied", target: what.slice(0, 120),
    details: { username: from?.username ?? null, name: [from?.first_name, from?.last_name].filter(Boolean).join(" ") || null } });
}
const send = (chat: number, text: string, extra: Record<string, unknown> = {}) =>
  tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

/** ask_field guarda «campo actual|opcionais já saltados». */
export function parseAsk(v: string | null | undefined): { current: string | null; skipped: string[] } {
  const [cur, sk] = String(v ?? "").split("|");
  return { current: cur || null, skipped: sk ? sk.split(",").filter(Boolean) : [] };
}
export const formatAsk = (current: string | null, skipped: string[]) => `${current ?? ""}|${skipped.join(",")}`;

/** Valor de uma resposta a uma pergunta guiada. null = não percebi. */
export function answerValue(field: string, text: string): Partial<Quote> | null {
  const t = text.trim();
  if (!t) return null;
  switch (field) {
    case "resultado": {
      const v = t.toLowerCase();
      if (/ganh|fech|aceit/.test(v)) return { resultado: "ganho" };
      if (/perd|desist|recus/.test(v)) return { resultado: "perdido", lost_reason: t.slice(0, 300) };
      if (/pend|pens|aguard/.test(v)) return { resultado: "pendente" };
      return null;
    }
    case "quantity": { const n = parseKzSpoken(t.replace(/\D+$/, "")); return n && n > 0 && n < 1_000_000 ? { quantity: n } : null; }
    case "total_kz": case "ajustar": { const n = parseKzSpoken(t); return n && n > 0 ? { total_kz: n } : null; }
    case "product": return { product: t.slice(0, 300) };
    case "deadline_text": return { deadline_text: t.slice(0, 200) };
    case "next_step": return { next_step: t.slice(0, 300) };
    default: return null;
  }
}

/** Junta campos novos aos antigos e acerta o preço unitário. */
export function mergeQuote(old: Partial<Quote>, add: Partial<Quote>): Partial<Quote> {
  const out: Partial<Quote> = { ...old };
  for (const [k, v] of Object.entries(add)) if (v !== undefined && v !== null && v !== "") (out as any)[k] = v;
  if (add.total_kz != null && add.unit_kz == null && out.quantity) out.unit_kz = Math.round(Number(out.total_kz) / out.quantity);
  if (add.quantity && add.total_kz == null && out.unit_kz != null && old.total_kz == null) out.total_kz = out.unit_kz * add.quantity;
  if (add.quantity && out.total_kz != null && add.total_kz == null) out.unit_kz = Math.round(Number(out.total_kz) / add.quantity);
  // Novo total sem linhas novas: as linhas antigas deixam de bater certo com o total.
  if (add.total_kz != null && !add.items?.length && old.items?.length) out.items = [];
  return out;
}

/** Mostra a próxima pergunta ou o resumo final com Confirmar/Corrigir. */
export async function present(supa: SupabaseClient, q: Quote, chat: number) {
  const { skipped } = parseAsk(q.ask_field);
  const next = nextQuestion(q, q.source === "perguntas" ? skipped : ["deadline_text", "next_step"]);
  if (next) {
    await supa.from("quotes").update({ ask_field: formatAsk(next.field, skipped) }).eq("id", q.id);
    // Com botões: carregar no botão ou responder à mensagem. Sem botões: o Telegram abre logo a resposta.
    await send(chat, next.text, { reply_markup: next.buttons ? { inline_keyboard: next.buttons } : { force_reply: true, input_field_placeholder: "Responda aqui" } });
    return;
  }
  await supa.from("quotes").update({ ask_field: formatAsk(null, skipped) }).eq("id", q.id);
  await send(chat, `${quoteSummary(q)}\n\nEstá certo? <b>Confirmar</b> regista. Para corrigir, responda a esta mensagem com voz ou texto.`, { reply_markup: confirmKeyboard(q.id) });
}

async function loadQuote(supa: SupabaseClient, id: number): Promise<Quote | null> {
  const { data } = await supa.from("quotes").select("*").eq("id", id).maybeSingle();
  return (data as Quote) ?? null;
}

async function draftForEscalation(supa: SupabaseClient, escId: number, w: Who, source: Quote["source"]): Promise<Quote | { error: string }> {
  const { data: e } = await supa.from("escalations").select("id, status, customer_ref, customer_name, customer_id, question").eq("id", escId).maybeSingle();
  const gate = reportGate(e?.status);
  if (gate === "assumir_primeiro") return { error: `Carregue primeiro em «Eu trato» na escalada #${escId}.` };
  if (gate === "ja_resolvida") return { error: `A escalada #${escId} já está resolvida.` };
  if (gate !== "ok" || !e) return { error: `Não encontrei a escalada #${escId}.` };
  const { data: existing } = await supa.from("quotes").select("*").eq("escalation_id", escId).in("status", ["rascunho", "por_aprovar"]).order("id", { ascending: false }).limit(1);
  if (existing?.[0]) {
    const q = existing[0] as Quote;
    if (q.status === "por_aprovar") return { error: `O Orçamento #${q.id} desta escalada já está à espera de aprovação.` };
    return q;
  }
  const { data, error } = await supa.from("quotes").insert({
    escalation_id: escId, customer_ref: e.customer_ref, customer_name: e.customer_name, customer_id: e.customer_id,
    source, reported_by: actorName(w), reported_chat: w.chat_id, ask_field: "|",
  }).select("*").single();
  if (error || !data) return { error: "Não consegui criar o orçamento. Tente outra vez." };
  return data as Quote;
}

/**
 * Mensagem (texto/voz) em resposta a uma mensagem do bot sobre escalada/orçamento.
 * Devolve true se tratou a mensagem (o webhook pára aí).
 */
export async function handleReportMessage(supa: SupabaseClient, m: any): Promise<boolean> {
  const target = replyTarget(m?.reply_to_message?.text ?? m?.reply_to_message?.caption);
  const hasVoice = !!(m?.voice?.file_id || m?.audio?.file_id);
  const text: string = typeof m?.text === "string" ? m.text : "";
  if (!target || (!hasVoice && !text) || typeof m?.from?.id !== "number") return false;
  const chat = m.chat.id as number;
  const w = await who(supa, m.from.id);
  if (!w || (!w.notify_handoff && !w.can_price)) { await logDenied(supa, m.from, "relato"); await send(chat, "Sem permissão para relatar chamadas."); return true; }

  let q: Quote | null;
  if (target.kind === "escalation") {
    const r = await draftForEscalation(supa, target.id, w, hasVoice ? "voz" : "texto");
    if ("error" in r) { await send(chat, r.error); return true; }
    q = r;
  } else {
    q = await loadQuote(supa, target.id);
    if (!q) { await send(chat, `Não encontrei o Orçamento #${target.id}.`); return true; }
  }

  // Ajustar o preço (só autorizados): resposta a «Orçamento #id — ajustar».
  if (target.kind === "quote" && target.field === "ajustar") {
    const v = answerValue("ajustar", text);
    if (!v) { await send(chat, "Escreva só o valor total, por exemplo: 350000 ou 350 mil."); return true; }
    const r = await approveQuote(supa, q.id, w, v.total_kz!);
    await send(chat, r);
    return true;
  }
  if (q.status !== "rascunho") { await send(chat, `O Orçamento #${q.id} já está «${q.status}». Não pode ser alterado aqui.`); return true; }
  if (q.reported_chat && q.reported_chat !== w.chat_id && !w.can_price) { await send(chat, `O Orçamento #${q.id} está com ${q.reported_by ?? "outro consultor"}.`); return true; }

  // Resposta a uma pergunta guiada: só esse campo.
  if (target.kind === "quote" && target.field && !hasVoice) {
    const v = answerValue(target.field, text);
    if (!v) { await send(chat, `Não percebi. ${nextQuestion({ ...q, ask_field: null } as Quote)?.text ?? ""}`); return true; }
    const merged = mergeQuote(q, v);
    const { data } = await supa.from("quotes").update({ ...pick(merged), raw_text: appendRaw(q.raw_text, `${target.field}: ${text}`) }).eq("id", q.id).eq("status", "rascunho").select("*").single();
    await present(supa, (data ?? merged) as Quote, chat);
    return true;
  }

  // Relato livre (voz ou texto), novo ou correcção.
  let said = text;
  if (hasVoice) {
    await tgCall("sendChatAction", { chat_id: chat, action: "typing" });
    const { transcribeTelegramVoice } = await import("./quote-parse.ts");
    const t = await transcribeTelegramVoice(m.voice?.file_id ?? m.audio?.file_id);
    if (!t.ok) {
      console.error("relato: transcrição falhou:", t.error);
      await send(chat, `Não consegui ouvir a nota de voz (${t.error}). Escreva o relato em resposta à mesma mensagem, ou use «Responder por perguntas».`, { reply_markup: { inline_keyboard: [[{ text: "📝 Responder por perguntas", callback_data: `quo:ask:${q.escalation_id ?? 0}` }]] } });
      return true;
    }
    said = t.text;
    await send(chat, `🎤 Ouvi: «${said.slice(0, 900).replace(/</g, "&lt;")}»`);
  }
  const { data: e } = q.escalation_id ? await supa.from("escalations").select("question").eq("id", q.escalation_id).maybeSingle() : { data: null };
  const parsed = await structureReport(said, { question: e?.question ?? "", customer: q.customer_name, today: luandaDate() });
  const merged = mergeQuote(q, parsed);
  const voiceId: string | undefined = m.voice?.file_id ?? m.audio?.file_id;
  const { data } = await supa.from("quotes").update({ ...pick(merged), raw_text: appendRaw(q.raw_text, said), source: q.source ?? (hasVoice ? "voz" : "texto"),
    ...(voiceId ? { voice_file_ids: [...(q.voice_file_ids ?? []), voiceId] } : {}) })
    .eq("id", q.id).eq("status", "rascunho").select("*").single();
  await present(supa, (data ?? merged) as Quote, chat);
  return true;
}

const COLS = ["resultado", "product", "category", "technique", "fabric", "quantity", "unit_kz", "total_kz", "deadline_text", "due_date", "urgent", "next_step", "note", "lost_reason", "items", "discount_kz", "wants_proforma"] as const;
function pick(q: Partial<Quote>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of COLS) if ((q as any)[k] !== undefined) out[k] = (q as any)[k];
  return out;
}
const appendRaw = (old: string | null, add: string) => (old ? `${old}\n---\n${add}` : add).slice(-6000);

/** Botões quo:* — devolve o texto do answerCallbackQuery. */
export async function handleQuoteCallback(supa: SupabaseClient, cq: any, p: { action: string; id: number; value?: string }): Promise<string> {
  const chat = cq?.message?.chat?.id as number;
  const w = await who(supa, cq.from.id);
  if (!w || (!w.notify_handoff && !w.can_price)) { await logDenied(supa, cq.from, `quo:${p.action}:${p.id}`); return "Sem permissão."; }

  if (p.action === "ask") {
    const r = await draftForEscalation(supa, p.id, w, "perguntas");
    if ("error" in r) return r.error;
    await supa.from("quotes").update({ source: "perguntas" }).eq("id", r.id);
    await present(supa, { ...r, source: "perguntas" }, chat);
    return `Orçamento #${r.id}: responda às perguntas.`;
  }
  const q = await loadQuote(supa, p.id);
  if (!q) return "Orçamento não encontrado.";

  if (p.action === "res" || p.action === "skip") {
    if (q.status !== "rascunho") return `Já está «${q.status}».`;
    const { skipped } = parseAsk(q.ask_field);
    const patch: Partial<Quote> = p.action === "res" && (p.value === "ganho" || p.value === "perdido" || p.value === "pendente") ? { resultado: p.value } : {};
    const sk = p.action === "skip" && p.value ? [...new Set([...skipped, p.value])] : skipped;
    const { data } = await supa.from("quotes").update({ ...patch, ask_field: formatAsk(null, sk) }).eq("id", q.id).eq("status", "rascunho").select("*").single();
    if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    await present(supa, (data ?? q) as Quote, chat);
    return "Ok.";
  }
  if (p.action === "fix") {
    if (q.status !== "rascunho") return `Já está «${q.status}».`;
    await send(chat, `Orçamento #${q.id}\nResponda a ESTA mensagem com a correcção (voz ou texto). Só muda o que disser.`, { reply_markup: { force_reply: true } });
    return "Envie a correcção.";
  }
  if (p.action === "ok") return confirmQuote(supa, q, w, cq);
  if (p.action === "can") {
    if (q.status !== "rascunho") return `Já está «${q.status}».`;
    if (q.reported_chat && q.reported_chat !== w.chat_id && !w.can_price) return `Está com ${q.reported_by ?? "outro consultor"}.`;
    const { data } = await supa.from("quotes").update({ status: "cancelado", ask_field: null }).eq("id", q.id).eq("status", "rascunho").select("id").maybeSingle();
    if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (!data) return "Já foi tratado.";
    await supa.from("audit_logs").insert({ actor: actorName(w), action: "quote.cancelled", target: `quote:${q.id}`, details: { escalation: q.escalation_id } });
    await send(chat, `❌ Orçamento #${q.id} cancelado. Nada foi gravado no CRM nem enviado ao cliente.`);
    return "Cancelado.";
  }
  if (p.action === "pf") {
    if (!w.can_price && q.reported_chat !== w.chat_id) return "Só quem relatou ou quem dá preço pode pedir a pró-forma.";
    if (!["oficial", "enviado", "aceite"].includes(q.status)) return `O preço ainda não é oficial («${q.status}»).`;
    if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (!q.wants_proforma) await supa.from("quotes").update({ wants_proforma: true }).eq("id", q.id);
    const r = await issueProforma(supa, { ...q, wants_proforma: true }, actorName(w), siteOrigin());
    if (!r.ok) await send(chat, `⚠️ Pró-forma do Orçamento #${q.id} não emitida: ${r.error.replace(/</g, "&lt;")}.`);
    return r.ok ? `Pró-forma ${r.number}${r.reused ? " (já existia)" : ""}.` : "Não emitida.";
  }
  if (p.action === "pwt") {
    await supa.from("quotes").update({ pay_reminded_at: new Date().toISOString() }).eq("id", q.id);
    if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    return "Ok, volto a perguntar daqui a 2 dias.";
  }
  if (p.action === "apr") return approveQuote(supa, q.id, w);
  if (p.action === "adj") {
    if (!w.can_price) return "Só quem está autorizado a dar preço pode ajustar.";
    if (Number(q.total_kz ?? 0) >= HIGH_VALUE_KZ && w.chat_id !== ELISIO_CHAT) return "Acima de 1.000.000 Kz só o Elísio.";
    await send(chat, `Orçamento #${q.id} — ajustar\nResponda a esta mensagem com o valor TOTAL correcto em Kz.`, { reply_markup: { force_reply: true } });
    return "Envie o valor.";
  }
  return "Acção desconhecida.";
}

/** Confirmar o resumo: perdido fecha; senão a regra do preço decide oficial ou aprovação. */
async function confirmQuote(supa: SupabaseClient, q: Quote, w: Who, cq: any): Promise<string> {
  if (q.status !== "rascunho") return `Já está «${q.status}».`;
  if (missingFields(q).length) { await present(supa, q, cq.message.chat.id); return "Faltam dados."; }
  const actor = actorName(w);
  if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (q.resultado === "perdido") {
    const { data } = await supa.from("quotes").update({ status: "perdido" }).eq("id", q.id).eq("status", "rascunho").select("*").maybeSingle();
    if (!data) return "Já foi tratado.";
    await applyLost(supa, data as Quote, actor);
    await send(cq.message.chat.id, `Registado: Orçamento #${q.id} perdido. Escalada fechada.`);
    return "Registado como perdido.";
  }
  const decision = officialDecision(q, { chat: w.chat_id, can_price: w.can_price });
  if (decision === "oficial") {
    const { data } = await supa.from("quotes").update({ status: "oficial", approved_by: actor, approved_at: new Date().toISOString() }).eq("id", q.id).eq("status", "rascunho").select("*").maybeSingle();
    if (!data) return "Já foi tratado.";
    await applyOfficial(supa, data as Quote, actor);
    return "Preço oficial.";
  }
  const { data } = await supa.from("quotes").update({ status: "por_aprovar" }).eq("id", q.id).eq("status", "rascunho").select("*").maybeSingle();
  if (!data) return "Já foi tratado.";
  const { data: people } = await supa.from("telegram_recipients").select("chat_id, can_price").eq("status", "approved").eq("can_price", true);
  const audience = staffChatsFor(q.customer_ref, approvalAudience(q.total_kz, (people ?? []) as any));
  const tg: TgMsg[] = [];
  for (const chat of audience) {
    const r = await send(chat, `💬 <b>Preço por aprovar</b> — relatado por ${actor}\n\n${quoteSummary(data as Quote)}`, { reply_markup: approvalKeyboard(q.id) });
    if (r?.message_id) tg.push({ chat_id: chat, message_id: r.message_id });
  }
  await supa.from("quotes").update({ tg_messages: tg }).eq("id", q.id);
  await send(cq.message.chat.id, decision === "so_elisio"
    ? `Orçamento #${q.id}: acima de 1.000.000 Kz, enviado ao Elísio para aprovar o preço.`
    : `Orçamento #${q.id}: enviado para aprovação do preço (${audience.length} pessoa${audience.length === 1 ? "" : "s"}).`);
  return "Enviado para aprovação.";
}

/** Aprovar (ou ajustar e aprovar) — só autorizados; ≥ 1 milhão só o Elísio. Condicional: só o primeiro decide. */
export async function approveQuote(supa: SupabaseClient, id: number, w: Who, adjustedTotal?: number): Promise<string> {
  if (!w.can_price) return "Só quem está autorizado a dar preço pode aprovar.";
  const q = await loadQuote(supa, id);
  if (!q) return "Orçamento não encontrado.";
  const total = adjustedTotal ?? Number(q.total_kz ?? 0);
  if (total >= HIGH_VALUE_KZ && w.chat_id !== ELISIO_CHAT) return "Acima de 1.000.000 Kz só o Elísio pode aprovar.";
  if (q.status !== "por_aprovar" && !(adjustedTotal != null && q.status === "rascunho")) return q.approved_by ? `Já decidido por ${q.approved_by}.` : `Já está «${q.status}».`;
  const actor = actorName(w);
  const patch: Record<string, unknown> = { status: "oficial", approved_by: actor, approved_at: new Date().toISOString() };
  if (adjustedTotal != null) Object.assign(patch, { total_kz: adjustedTotal, unit_kz: q.quantity ? Math.round(adjustedTotal / q.quantity) : q.unit_kz, items: [], discount_kz: 0 });
  const { data } = await supa.from("quotes").update(patch).eq("id", id).eq("status", q.status).select("*").maybeSingle();
  if (!data) return "Já decidido por outra pessoa.";
  for (const m of q.tg_messages ?? []) {
    await tgCall("editMessageReplyMarkup", { chat_id: m.chat_id, message_id: m.message_id, reply_markup: { inline_keyboard: [] } });
    await tgCall("sendMessage", { chat_id: m.chat_id, parse_mode: "HTML", text: `✅ Orçamento #${id} aprovado por <b>${actor.replace(/</g, "&lt;")}</b>.`, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }
  await applyOfficial(supa, data as Quote, actor, adjustedTotal != null ? Number(q.total_kz ?? 0) : undefined);
  return adjustedTotal != null ? `Preço ajustado e aprovado: Orçamento #${id}.` : "Aprovado.";
}

/**
 * Comprovativo que chegou ao consultor (ex.: WhatsApp pessoal): reencaminha-o ao bot em resposta à mensagem
 * do orçamento ou do aceite. Entra como comprovativo normal (Validar/Rejeitar para quem valida pagamentos).
 */
export async function handleProofForward(supa: SupabaseClient, m: any, portalUrl: string): Promise<boolean> {
  const file = m?.document ?? (Array.isArray(m?.photo) ? m.photo[m.photo.length - 1] : null);
  const target = proofReplyTarget(m?.reply_to_message?.text ?? m?.reply_to_message?.caption);
  if (!file?.file_id || !target || typeof m?.from?.id !== "number") return false;
  const chat = m.chat.id as number;
  const w = await who(supa, m.from.id);
  if (!w || (!w.notify_handoff && !w.can_price)) { await send(chat, "Sem permissão para registar comprovativos."); return true; }
  let q: Quote | null = null;
  let code: string | null = null;
  if (target.kind === "quote") q = await loadQuote(supa, target.id);
  else {
    const { data: o } = await supa.from("orders").select("id, code").eq("code", target.code).maybeSingle();
    if (o) { code = o.code; const { data } = await supa.from("quotes").select("*").eq("order_id", o.id).maybeSingle(); q = (data as Quote) ?? null; }
  }
  if (!q || !q.customer_ref) { await send(chat, "Não encontrei o orçamento/encomenda desta mensagem."); return true; }
  if (q.status !== "aceite" || !q.order_id) {
    // Quem pagou aceitou: o comprovativo de um orçamento oficial ainda válido cria a encomenda e segue para validação.
    const d = acceptDecision(q, luandaDate());
    if (d === "expirado") { await send(chat, `O Orçamento #${q.id} expirou a ${q.valid_until ?? "—"}. Fale com quem aprova o preço antes de registar o pagamento.`); return true; }
    if (d === "criar") {
      const order = await acceptQuoteRecord(supa, q, new URL(portalUrl).origin, actorName(w), false);
      if (order) await send(chat, `🤝 Orçamento #${q.id} marcado como aceite (o cliente pagou) → encomenda <b>${order.code}</b>.`);
      q = await loadQuote(supa, q.id);
    }
    if (!q || q.status !== "aceite" || !q.order_id) { await send(chat, `O Orçamento #${q?.id ?? "?"} ainda não tem preço oficial (estado «${q?.status ?? "?"}»). Confirme primeiro o preço, ou registe o comprovativo no portal.`); return true; }
  }
  const mime = m.document ? String(m.document.mime_type ?? "") : "image/jpeg";
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  let bytes: ArrayBuffer | null = null;
  try {
    const f = await fetch(`https://api.telegram.org/bot${bot}/getFile?file_id=${encodeURIComponent(file.file_id)}`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
    if (f?.result?.file_path && (f.result.file_size ?? 0) <= 10 * 1024 * 1024) {
      const r = await fetch(`https://api.telegram.org/file/bot${bot}/${f.result.file_path}`, { signal: AbortSignal.timeout(30_000) });
      if (r.ok) bytes = await r.arrayBuffer();
    }
  } catch (e) { console.error("comprovativo telegram:", e instanceof Error ? e.message : e); }
  if (!bytes) { await send(chat, "Não consegui descarregar o ficheiro (máx. 10 MB, foto ou PDF). Tente outra vez."); return true; }
  if (!code) { const { data: o } = await supa.from("orders").select("code").eq("id", q.order_id).maybeSingle(); code = o?.code ?? null; }
  const id = String(file.file_unique_id ?? file.file_id).slice(0, 80);
  const r = await registerProof(supa, {
    conversationId: `telegram-${chat}-${m.message_id}`, fileIds: [id], callerId: q.customer_ref, customerName: q.customer_name,
    amount: null, reference: null, bank: null, paidOn: null,
    orderSummary: `${code ?? "encomenda"} · Orçamento #${q.id} · reencaminhado por ${actorName(w)}`.slice(0, 300),
    department: null, destIban: null, destName: null, preloaded: [{ id, bytes, mime }], note: `reencaminhado por ${actorName(w)} no Telegram`,
  }, portalUrl);
  await send(chat, r.duplicate ? `Este comprovativo já estava registado (#${r.id}).` : `✅ Comprovativo #${r.id} registado para ${code ?? `o Orçamento #${q.id}`}. Quem valida pagamentos foi avisado (${r.notified}).`);
  return true;
}

export type { QuoteField };
