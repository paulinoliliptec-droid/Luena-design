// Fluxo depois da chamada: mensagens soltas ao bot (sem «responder»), escolha do cliente e lembretes.
import type { SupabaseClient } from "@supabase/supabase-js";
import { tgCall } from "./payments.ts";
import { isTestCustomer, staffChatsFor } from "./customer-notify.ts";
import { currentOffHours } from "./off-hours.ts";
import { handleProofForward, handleReportMessage, logDenied, present } from "./quote-flow.ts";
import { NEW_CUSTOMER, maskPhone, nameTokens, parsePickCallback, payReminderDue, pendingReportsText, rankCustomers, reportReminderDue } from "./post-call.ts";
import { structureReport, type Parsed } from "./quote-parse.ts";
import { luandaDate } from "./production.ts";
import type { Quote } from "./quotes.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const send = (chat: number, text: string, extra: Record<string, unknown> = {}) =>
  tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

async function staff(supa: SupabaseClient, chat: number) {
  const { data } = await supa.from("telegram_recipients").select("chat_id, name, status, notify_handoff, can_price").eq("chat_id", chat).maybeSingle();
  return data && data.status === "approved" && (data.notify_handoff || data.can_price) ? data : null;
}

/** Só o necessário para voltar a tratar a mensagem depois de o consultor escolher o cliente. */
function keep(m: any) {
  return { message_id: m.message_id, chat: { id: m.chat.id, type: m.chat.type }, from: { id: m.from.id, first_name: m.from.first_name },
    text: m.text, caption: m.caption, voice: m.voice, audio: m.audio, photo: m.photo, document: m.document };
}

/**
 * Mensagem privada de um consultor SEM responder a nenhuma mensagem do bot.
 * Voz/texto → relato (pergunta a que cliente). Foto/PDF → comprovativo (pergunta a que orçamento). true = tratada.
 */
export async function handleLooseMessage(supa: SupabaseClient, m: any): Promise<boolean> {
  if (m?.chat?.type !== "private" || m.reply_to_message || typeof m?.from?.id !== "number") return false;
  const isFile = !!(m.document?.file_id || (Array.isArray(m.photo) && m.photo.length));
  const isVoice = !!(m.voice?.file_id || m.audio?.file_id);
  const text = typeof m.text === "string" ? m.text.trim() : "";
  if (!isFile && !isVoice && (!text || text.startsWith("/"))) return false;
  const w = await staff(supa, m.from.id);
  if (!w) {
    // Fora da lista: não se trata nada; nota de voz ou mensagem de preço fica registada (spec: ignorar e registar).
    if (isVoice || /pre[çc]o|pr[óo][\s-]?forma|kwanza|\bkz\b/i.test(text)) await logDenied(supa, m.from, isVoice ? "nota de voz" : "mensagem de preço");
    return false;
  }
  const chat = m.chat.id as number;

  if (isFile) {
    let q = supa.from("quotes").select("id, customer_name, status, total_kz").in("status", ["oficial", "enviado", "aceite"])
      .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(8);
    if (!w.can_price) q = q.eq("reported_chat", chat);
    const { data: rows } = await q;
    if (!rows?.length) return false; // não é comprovativo de um orçamento: segue o caminho normal
    const { data: p } = await supa.from("tg_pending").insert({ chat_id: chat, kind: "comprovativo", payload: { message: keep(m) } }).select("id").single();
    if (!p) return false;
    await send(chat, "📎 <b>De que cliente é este comprovativo?</b>", { reply_markup: { inline_keyboard: [
      ...rows.map((r) => [{ text: `${r.customer_name ?? "Cliente"} — Orçamento #${r.id}`.slice(0, 60), callback_data: `pick:prf:${p.id}:${r.id}` }]),
      [{ text: "❌ Nenhum destes", callback_data: `pick:prf:${p.id}:0` }],
    ] }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
    return true;
  }

  const { data: escs } = await supa.from("escalations").select("id, customer_name").eq("status", "em_contacto").eq("taken_chat", chat).order("taken_at", { ascending: false }).limit(8);
  if (!escs?.length) {
    // Quem dá preço pode relatar sem escalada: «Já falei com a cliente X, combinámos o preço Y».
    if (w.can_price) return directReport(supa, m, w, isVoice, text);
    if (!isVoice) return false;
    await send(chat, "Não tem nenhum cliente em mãos («Eu trato»). Para relatar uma chamada, carregue primeiro em «Eu trato» na escalada e depois mande a nota de voz.");
    return true;
  }
  const { data: p } = await supa.from("tg_pending").insert({ chat_id: chat, kind: "relato", payload: { message: keep(m) } }).select("id").single();
  if (!p) return false;
  await send(chat, escs.length === 1 ? `🎤 <b>Este relato é sobre ${esc(escs[0].customer_name ?? "o cliente")}</b> (escalada #${escs[0].id})?` : "🎤 <b>Este relato é sobre que cliente?</b>", {
    reply_markup: { inline_keyboard: [
      ...escs.map((e) => [{ text: `${escs.length === 1 ? "✅ Sim — " : ""}${e.customer_name ?? "Cliente"} (#${e.id})`.slice(0, 60), callback_data: `pick:rel:${p.id}:${e.id}` }]),
      [{ text: escs.length === 1 ? "❌ Não" : "❌ Nenhum destes", callback_data: `pick:rel:${p.id}:0` }],
    ] }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  });
  return true;
}

type Candidate = { id: string; name: string | null; phone: string | null };
type DirectPayload = { said: string; parsed: Parsed; voice: string | null; source: "voz" | "texto"; name: string; candidates: Candidate[] };

/** Procura o cliente no CRM pelo nome dito (aproximada, sem acentos nem maiúsculas). */
async function findCustomers(supa: SupabaseClient, name: string): Promise<Candidate[]> {
  const toks = nameTokens(name);
  if (!toks.length) return [];
  const { data } = await supa.from("crm_customers").select("id, name, phone").or(toks.map((t) => `name.ilike.%${t}%`).join(",")).limit(40);
  return rankCustomers(name, (data ?? []) as Candidate[]);
}

/** Relato directo do administrador (sem escalada): transcreve, arruma e pergunta qual é o cliente. Nada é gravado antes do ✅. */
async function directReport(supa: SupabaseClient, m: any, w: { chat_id: number; name: string | null }, isVoice: boolean, text: string): Promise<boolean> {
  const chat = m.chat.id as number;
  let said = text;
  const voice: string | null = m.voice?.file_id ?? m.audio?.file_id ?? null;
  if (isVoice && voice) {
    await tgCall("sendChatAction", { chat_id: chat, action: "typing" });
    const { transcribeTelegramVoice } = await import("./quote-parse.ts");
    const t = await transcribeTelegramVoice(voice);
    if (!t.ok) { await send(chat, `Não consegui ouvir a nota de voz (${esc(t.error)}). Escreva a mensagem, por exemplo: «Falei com a Maria Santos, 50 regatas a 7 500 Kz cada, quer pró-forma».`); return true; }
    said = t.text;
    await send(chat, `🎤 Ouvi: «${esc(said.slice(0, 900))}»`);
  }
  const parsed = await structureReport(said, { question: "", customer: null, today: luandaDate() });
  const name = parsed.customer_hint?.trim();
  if (!name) {
    await send(chat, "Não percebi de que cliente se trata. Comece por «Falei com …» e o nome do cliente, ou responda à mensagem da escalada.");
    return true;
  }
  const candidates = await findCustomers(supa, name);
  const payload: DirectPayload = { said, parsed, voice, source: isVoice ? "voz" : "texto", name, candidates };
  const { data: p } = await supa.from("tg_pending").insert({ chat_id: chat, kind: "direto", payload }).select("id").single();
  if (!p) return false;
  const head = candidates.length === 0 ? `🔎 Não encontrei «${esc(name)}» no CRM. Criar cliente novo?`
    : candidates.length === 1 ? `🔎 É este o cliente «${esc(name)}»?` : `🔎 Encontrei ${candidates.length} clientes para «${esc(name)}». Qual é?`;
  await send(chat, head, { reply_markup: { inline_keyboard: [
    ...candidates.map((c, i) => [{ text: `${c.name ?? "Cliente"} · ${maskPhone(c.phone)}`.slice(0, 60), callback_data: `pick:dir:${p.id}:${i + 1}` }]),
    [{ text: `➕ Cliente novo «${name}»`.slice(0, 60), callback_data: `pick:dir:${p.id}:${NEW_CUSTOMER}` }],
    [{ text: "❌ Cancelar", callback_data: `pick:dir:${p.id}:0` }],
  ] }, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  return true;
}

const QUOTE_COLS = ["resultado", "product", "category", "technique", "fabric", "quantity", "unit_kz", "total_kz", "deadline_text", "due_date", "urgent", "next_step", "note", "lost_reason", "items", "discount_kz", "wants_proforma"] as const;

/** Cliente escolhido: cria o rascunho do orçamento e mostra o cartão (Confirmar · Corrigir · Cancelar). */
async function startDirectQuote(supa: SupabaseClient, chat: number, w: { chat_id: number; name: string | null }, pl: DirectPayload, target: number): Promise<string> {
  const c = target === NEW_CUSTOMER ? null : pl.candidates[target - 1];
  if (target !== NEW_CUSTOMER && !c) return "Escolha inválida.";
  // Orçamento ainda em aberto do mesmo cliente: o novo substitui-o (pró-forma -v2).
  let revises: number | null = null;
  if (c) {
    const or = [`customer_id.eq.${c.id}`, c.phone ? `customer_ref.eq.${c.phone}` : null].filter(Boolean).join(",");
    const { data: open } = await supa.from("quotes").select("id").or(or).in("status", ["oficial", "enviado"]).order("id", { ascending: false }).limit(1);
    revises = open?.[0]?.id ?? null;
  }
  const fields: Record<string, unknown> = {};
  for (const k of QUOTE_COLS) if ((pl.parsed as any)[k] !== undefined) fields[k] = (pl.parsed as any)[k];
  const { data: q, error } = await supa.from("quotes").insert({
    ...fields, escalation_id: null, customer_id: c?.id ?? null, customer_ref: c?.phone ?? null, customer_name: c?.name ?? pl.name,
    new_customer: !c, revises_quote_id: revises, source: pl.source, raw_text: pl.said.slice(-6000), voice_file_ids: pl.voice ? [pl.voice] : [],
    reported_by: `${w.name ?? "Consultor"} (Telegram)`, reported_chat: w.chat_id, ask_field: "|",
  }).select("*").single();
  if (error || !q) { await send(chat, "Não consegui criar o orçamento. Tente outra vez."); return "Erro."; }
  await present(supa, q as Quote, chat);
  return c ? `Cliente: ${c.name ?? "—"}.` : "Cliente novo (só entra no CRM depois do ✅).";
}

/** Botão pick:* — trata a mensagem guardada como se tivesse sido enviada em resposta à mensagem certa. */
export async function handlePickCallback(supa: SupabaseClient, cq: any, portalUrl: string): Promise<string | null> {
  const p = parsePickCallback(cq?.data);
  if (!p) return null;
  const chat = cq.message?.chat?.id as number;
  const { data: row } = await supa.from("tg_pending").delete().eq("id", p.pending).eq("chat_id", cq.from.id).select("payload").maybeSingle();
  if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (!row) return "Já foi tratado.";
  if (p.kind === "dir") {
    if (p.target === 0) { await send(chat, "Ok, cancelado. Nada foi gravado."); return "Cancelado."; }
    const w = await staff(supa, cq.from.id);
    if (!w?.can_price) { await logDenied(supa, cq.from, "pick:dir"); return "Sem permissão."; }
    return startDirectQuote(supa, chat, w, row.payload as DirectPayload, p.target);
  }
  if (p.target === 0) {
    if (p.kind === "rel") await send(chat, "Ok. Para relatar, responda (deslize para a direita) à mensagem da escalada certa com a nota de voz.");
    else await send(chat, "Ok, não registei. Se for de outro cliente, registe o comprovativo no portal (Pagamentos).");
    return "Ok.";
  }
  const m = { ...(row.payload as any).message, reply_to_message: { text: p.kind === "rel" ? `Escalada #${p.target}` : `Orçamento #${p.target}` } };
  const done = p.kind === "rel" ? await handleReportMessage(supa, m) : await handleProofForward(supa, m, portalUrl);
  return done ? "Ok." : "Não consegui tratar esta mensagem.";
}

/**
 * Lembretes (corre com a sincronização, a cada 5 min, só em horário de trabalho):
 * relato por fazer 3 h depois do «Eu trato»; comprovativo por enviar 2 dias depois do aceite.
 */
export async function sendPostCallReminders(supa: SupabaseClient, now = new Date()): Promise<{ reports: number; payments: number }> {
  if ((await currentOffHours(supa, now)).off) return { reports: 0, payments: 0 };
  let reports = 0, payments = 0;
  await supa.from("tg_pending").delete().lt("created_at", new Date(now.getTime() - 2 * 86_400_000).toISOString());

  const { data: escs } = await supa.from("escalations").select("id, customer_name, customer_ref, status, taken_at, reminded_at, taken_chat")
    .eq("status", "em_contacto").not("taken_chat", "is", null).limit(50);
  for (const e of escs ?? []) {
    if (!reportReminderDue(e, now)) continue;
    const { data: done } = await supa.from("quotes").select("id").eq("escalation_id", e.id).neq("status", "rascunho").limit(1);
    if (done?.length) continue; // já relatado (a aguardar aprovação ou fechado)
    const q = supa.from("escalations").update({ reminded_at: now.toISOString() }).eq("id", e.id);
    const { data: won } = await (e.reminded_at ? q.eq("reminded_at", e.reminded_at) : q.is("reminded_at", null)).select("id").maybeSingle();
    if (!won) continue;
    for (const chat of staffChatsFor(e.customer_ref, [Number(e.taken_chat)])) {
      await send(chat, `⏰ <b>Escalada #${e.id} — ${esc(e.customer_name ?? "cliente")}</b>: ainda não relatou a chamada.\nResponda a ESTA mensagem com uma nota de voz (o que ficou combinado e o preço), ou use um botão.`, {
        reply_markup: { inline_keyboard: [
          [{ text: "📝 Responder por perguntas", callback_data: `quo:ask:${e.id}` }],
          [{ text: "⏳ Ainda não consegui falar", callback_data: `esc:wait:${e.id}` }],
          [{ text: "✅ Resolvido (sem orçamento)", callback_data: `esc:done:${e.id}` }],
        ] },
      });
      reports++;
    }
  }

  const { data: qs } = await supa.from("quotes").select("id, customer_name, customer_ref, status, accepted_at, pay_reminded_at, reported_chat, order_id, total_kz")
    .eq("status", "aceite").not("order_id", "is", null).not("reported_chat", "is", null).limit(50);
  for (const q of qs ?? []) {
    const { data: o } = await supa.from("orders").select("code, status").eq("id", q.order_id).maybeSingle();
    if (!payReminderDue(q, o?.status ?? null, now)) continue;
    const upd = supa.from("quotes").update({ pay_reminded_at: now.toISOString() }).eq("id", q.id);
    const { data: won } = await (q.pay_reminded_at ? upd.eq("pay_reminded_at", q.pay_reminded_at) : upd.is("pay_reminded_at", null)).select("id").maybeSingle();
    if (!won) continue;
    for (const chat of staffChatsFor(q.customer_ref, [Number(q.reported_chat)])) {
      await send(chat, `💳 <b>Orçamento #${q.id} — ${o?.code ?? ""} (${esc(q.customer_name ?? "cliente")})</b>: o cliente já pagou?\nSe lhe mandou o comprovativo a si, responda a ESTA mensagem com a foto ou o PDF.`, {
        reply_markup: { inline_keyboard: [[{ text: "Ainda não pagou", callback_data: `quo:pwt:${q.id}` }]] },
      });
      payments++;
    }
  }
  return { reports, payments };
}

/** Para a lista das 8h: assumidas há mais de 12 h sem relato. */
export async function pendingReportsSection(supa: SupabaseClient, now = new Date()): Promise<string | null> {
  const { data } = await supa.from("escalations").select("id, customer_name, customer_ref, taken_by, taken_at")
    .eq("status", "em_contacto").lt("taken_at", new Date(now.getTime() - 12 * 3_600_000).toISOString()).order("taken_at").limit(30);
  const rows = [];
  for (const e of data ?? []) {
    const { data: done } = await supa.from("quotes").select("id").eq("escalation_id", e.id).neq("status", "rascunho").limit(1);
    if (!done?.length && !isTestCustomer(e.customer_ref)) rows.push(e);
  }
  return pendingReportsText(rows);
}
