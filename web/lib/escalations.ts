// Escalada para humanos: o agente não sabe resolver → regista a questão → avisa os consultores
// (Telegram com botão «Eu trato» e WhatsApp por modelo aprovado pela Meta) para ligarem ao cliente.
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPT_LABEL, isOwnNumber, phoneFromCaller, resolveCustomerPhone, tgCall } from "./payments.ts";
import { isTestCustomer, staffChatsFor } from "./customer-notify.ts";
import { deliver, plainText, routeStaff } from "./ops-channel.ts";
import { AGENT_VAR_DEFAULTS } from "./whatsapp.ts";
import { classifyLead, warmLeadsText, type LeadSignals, type Temperature, type WarmRow } from "./leads.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const REASONS: Record<string, string> = {
  pergunta_complexa: "Pergunta que o agente não sabe responder",
  reclamacao: "Reclamação ou problema",
  negociacao: "Negociação de preço/condições",
  pedido_humano: "Cliente pediu para falar com uma pessoa",
  encomenda_existente: "Estado de uma encomenda",
  valor_alto: "Encomenda de 1.000.000 Kz ou mais (modalidade de pagamento)",
  outro: "Outro",
};

export type Escalation = {
  id: number; el_conversation_id: string | null; customer_ref: string | null; customer_name: string | null;
  customer_id: string | null; question: string; reason: string | null; urgency: string | null; department: string | null;
  status: "aberta" | "em_contacto" | "resolvida"; taken_by: string | null; taken_at: string | null;
  notifications: { telegram?: { chat_id: number; message_id: number }[]; whatsapp?: unknown[] }; created_at: string;
};

export function parseEscCallback(data: unknown): { action: "take" | "done" | "wait"; id: number } | null {
  if (typeof data !== "string") return null;
  const m = /^esc:(take|done|wait):(\d{1,12})$/.exec(data);
  return m ? { action: m[1] as "take" | "done" | "wait", id: Number(m[2]) } : null;
}

export function escalationText(e: Pick<Escalation, "id" | "customer_name" | "customer_ref" | "question" | "reason" | "urgency" | "department">): string {
  const phone = e.customer_ref && /^\+\d+$/.test(e.customer_ref) ? e.customer_ref : null;
  return [
    `${e.urgency === "urgente" ? "🚨" : "📞"} <b>Cliente precisa de um consultor #${e.id}</b>${e.urgency === "urgente" ? " (URGENTE)" : ""}`,
    `Cliente: ${esc(e.customer_name ?? "—")}`,
    phone ? `Telefone: <b>${esc(phone)}</b>` : e.customer_ref ? `WhatsApp: ${esc(e.customer_ref)}` : null,
    e.reason ? `Motivo: ${esc(REASONS[e.reason] ?? e.reason)}` : null,
    e.department ? `Secção: ${esc(DEPT_LABEL[e.department] ?? e.department)}` : null,
    `\n<b>Questão:</b> ${esc(e.question.slice(0, 700))}`,
    phone ? `\n<a href="https://wa.me/${phone.replace(/\D/g, "")}">Abrir WhatsApp do cliente</a> · Ligar: ${esc(phone)}` : null,
  ].filter(Boolean).join("\n").slice(0, 4000);
}

const keyboard = (id: number) => ({
  inline_keyboard: [[{ text: "📞 Eu trato / vou ligar", callback_data: `esc:take:${id}` }, { text: "✅ Resolvido", callback_data: `esc:done:${id}` }]],
});

/** Depois de «Eu trato»: relatar por perguntas (ou responder com voz/texto) e, sem orçamento, «Resolvido». */
export const takenKeyboard = (id: number) => ({
  inline_keyboard: [[{ text: "📝 Responder por perguntas", callback_data: `quo:ask:${id}` }], [{ text: "✅ Resolvido (sem orçamento)", callback_data: `esc:done:${id}` }]],
});

/** Envia o modelo WhatsApp aprovado ao consultor (só se o modelo estiver configurado). */
async function sendWhatsAppTemplate(to: string, params: { consultor: string; cliente: string; telefone: string; assunto: string }):
  Promise<{ ok: boolean; conversation_id?: string; error?: string }> {
  const key = process.env.ELEVENLABS_API_KEY, agent = process.env.ELEVENLABS_AGENT_ID;
  const template = process.env.WHATSAPP_ESCALATION_TEMPLATE, phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const lang = process.env.WHATSAPP_ESCALATION_TEMPLATE_LANG || "pt_PT";
  if (!key || !agent || !template || !phoneId) return { ok: false, error: "modelo WhatsApp não configurado" };
  const text = (v: string) => v.replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   ").slice(0, 900) || "—";
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/convai/whatsapp/outbound-message", {
      method: "POST",
      headers: { "Content-Type": "application/json", "xi-api-key": key },
      body: JSON.stringify({
        whatsapp_phone_number_id: phoneId,
        whatsapp_user_id: to.replace(/\D/g, ""),
        template_name: template,
        template_language_code: lang,
        template_params: [{
          type: "body",
          parameters: [
            { type: "text", text: text(params.consultor) },
            { type: "text", text: text(params.cliente) },
            { type: "text", text: text(params.telefone) },
            { type: "text", text: text(params.assunto) },
          ],
        }],
        agent_id: agent,
        // Se o consultor responder, o agente sabe que fala com a equipa e não com um cliente.
        conversation_initiation_client_data: { dynamic_variables: { ...AGENT_VAR_DEFAULTS, modo_conversa: "consultor_interno", outbound_reason: "escalada" } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, conversation_id: j.conversation_id } : { ok: false, error: `HTTP ${r.status}` };
  } catch {
    return { ok: false, error: "sem resposta" };
  }
}

/** Valores altos (≥ 1 milhão Kz) vão só para estas pessoas (app_settings «escalada_valor_alto_chats»; por omissão o Elísio). */
export const HIGH_VALUE_DEFAULT_CHATS = [7390413873];
export function highValueChats(value: unknown): number[] {
  const list = Array.isArray(value) ? value.map(Number).filter((n) => Number.isFinite(n) && n !== 0) : [];
  return list.length ? list : HIGH_VALUE_DEFAULT_CHATS;
}

export type EscalationInput = {
  conversationId: string | null; callerId: string | null; customerName: string | null;
  question: string; reason: string | null; urgency: string | null; department: string | null;
  /** Sinais do lead. Sem sinais a escalada é tratada como quente (comportamento antigo). */
  signals?: LeadSignals;
};
export type EscalationResult = { id: number; telegram: number; whatsapp: number; duplicate: boolean; temperature: Temperature; missing: string[] };

export async function registerEscalation(supa: SupabaseClient, input: EscalationInput): Promise<EscalationResult> {
  const lead = input.signals
    ? classifyLead({ ...input.signals, reason: input.reason, urgent: input.urgency === "urgente" })
    : { temperature: "quente" as Temperature, why: "", missing: [] as string[] };
  // Evita repetir a mesma escalada na mesma conversa (o agente pode chamar duas vezes).
  // Um lead morno/frio que volta com os dados em falta sobe de nível e alerta outra vez (🔥 com som).
  if (input.conversationId) {
    const { data: open } = await supa.from("escalations").select("id, temperature, alerted_at").eq("el_conversation_id", input.conversationId).neq("status", "resolvida").maybeSingle();
    if (open) {
      const cold = open.temperature === "morno" || open.temperature === "frio";
      if (cold && lead.temperature === "quente") {
        const { data: up } = await supa.from("escalations").update({ temperature: "quente", temperature_reason: lead.why, question: input.question })
          .eq("id", open.id).eq("temperature", open.temperature).select("*").maybeSingle();
        if (up) return { ...(await notifyEscalation(supa, up as Escalation, phoneOf(up as Escalation), lead.why)), temperature: "quente", missing: [] };
      }
      if (lead.temperature === "morno" && open.temperature === "frio") {
        const { data: up } = await supa.from("escalations").update({ temperature: "morno", temperature_reason: lead.why, question: input.question })
          .eq("id", open.id).eq("temperature", "frio").select("*").maybeSingle();
        if (up) return { ...(await notifyEscalation(supa, up as Escalation, phoneOf(up as Escalation), lead.why, "morno")), temperature: "morno", missing: lead.missing };
      }
      const t = (open.temperature ?? "quente") as Temperature;
      return { id: open.id, telegram: 0, whatsapp: 0, duplicate: true, temperature: t, missing: lead.missing };
    }
  }
  const phone = await resolveCustomerPhone(input.callerId, input.conversationId);
  let customerId: string | null = null;
  if (phone) {
    const { data: c } = await supa.from("crm_customers").select("id").eq("phone", phone).maybeSingle();
    customerId = c?.id ?? null;
  }
  const { data: row, error } = await supa.from("escalations").insert({
    el_conversation_id: input.conversationId, customer_ref: phone ?? (isOwnNumber(input.callerId) ? null : input.callerId), customer_name: input.customerName,
    customer_id: customerId, question: input.question, reason: input.reason, urgency: input.urgency, department: input.department,
    temperature: lead.temperature, temperature_reason: lead.why || null,
  }).select("*").single();
  if (error || !row) throw new Error(`escalations: ${error?.message ?? "sem linha"}`);
  const e = row as Escalation;
  if (customerId) await supa.from("crm_activities").insert({ customer_id: customerId, kind: "sistema", body: `Escalada #${e.id} (${lead.temperature}) para consultor: ${input.question.slice(0, 300)}` });
  if (e.customer_ref) await markQuoteConsultant(supa, e.customer_ref, e.id);
  if (lead.temperature === "frio") return { id: e.id, telegram: 0, whatsapp: 0, duplicate: false, temperature: "frio", missing: lead.missing };
  if (lead.temperature === "morno") return { ...(await notifyEscalation(supa, e, phone, lead.why, "morno")), temperature: "morno", missing: lead.missing };
  // Um lead quente substitui pedidos mornos/frios do mesmo número que ninguém pegou ainda.
  if (e.customer_ref) {
    await supa.from("escalations").update({ status: "resolvida", resolved_at: new Date().toISOString(), resolution_note: `Substituída pela escalada #${e.id} (lead quente).` })
      .eq("customer_ref", e.customer_ref).neq("id", e.id).in("temperature", ["morno", "frio"]).eq("status", "aberta");
  }
  return { ...(await notifyEscalation(supa, e, phone, lead.why)), temperature: "quente", missing: [] };
}

/** «Falar com consultor» depois de uma proposta: fica registado no orçamento em aberto deste número. */
async function markQuoteConsultant(supa: SupabaseClient, ref: string, escalationId: number) {
  const { data } = await supa.from("quotes").select("id").eq("customer_ref", ref).in("status", ["oficial", "enviado"])
    .order("created_at", { ascending: false }).limit(1);
  const id = data?.[0]?.id;
  if (!id) return;
  await supa.from("quotes").update({ consultant_requested_at: new Date().toISOString(), consultant_escalation_id: escalationId }).eq("id", id);
  await supa.from("audit_logs").insert({ actor: "agente", action: "quote.consultant", target: `quote:${id}`, details: { escalation: escalationId } });
}

const phoneOf = (e: Escalation) => (e.customer_ref && /^\+\d+$/.test(e.customer_ref) ? e.customer_ref : null);

async function notifyEscalation(supa: SupabaseClient, e: Escalation, phone: string | null, why: string, tier: "quente" | "morno" = "quente"): Promise<Omit<EscalationResult, "temperature" | "missing">> {
  const prev = e.notifications ?? {};
  await supa.from("escalations").update({ alerted_at: new Date().toISOString() }).eq("id", e.id);
  if (tier === "morno") {
    // Morno: chega ao consultor, mas abaixo do quente — Telegram silencioso, sem WhatsApp, a atender depois dos quentes.
    const text = `🌤 <b>Lead morno — atender depois dos quentes</b>${why ? `\n${esc(why)}` : ""}\n${escalationText(e)}`;
    const { data: allRecips } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_handoff", true);
    const tg: { chat_id: number; message_id: number }[] = [];
    for (const chat of staffChatsFor(e.customer_ref, (allRecips ?? []).map((r) => r.chat_id))) {
      const res = await tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, disable_notification: true, reply_markup: keyboard(e.id) });
      if (res?.message_id) tg.push({ chat_id: chat, message_id: res.message_id });
    }
    await supa.from("escalations").update({ notifications: { ...prev, telegram: [...(prev.telegram ?? []), ...tg] } }).eq("id", e.id);
    return { id: e.id, telegram: tg.length, whatsapp: 0, duplicate: false };
  }
  const text = (why ? `🔥 <b>Lead quente:</b> ${esc(why)}\n` : "") + escalationText(e);
  if (e.reason === "valor_alto") return notifyHighValue(supa, e, text, phone);

  // Telegram: quem recebe avisos de "Consultor" (notify_handoff).
  const { data: allRecips } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_handoff", true);
  const recips = (await routeStaff(supa, staffChatsFor(e.customer_ref, (allRecips ?? []).map((r) => r.chat_id)), {
    kind: "consultor", flags: ["notify_handoff"], department: e.department, customerRef: e.customer_ref, key: `consultor:${e.id}`,
    target: { id: e.id }, summary: plainText(text),
    params: () => [e.customer_name ?? "Cliente", phone ?? e.customer_ref ?? "sem número", e.question.slice(0, 300)],
  })).map((chat_id) => ({ chat_id }));
  const tg: { chat_id: number; message_id: number }[] = [...(prev.telegram ?? [])];
  for (const r of recips ?? []) {
    const res = await tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: keyboard(e.id) });
    if (res?.message_id) tg.push({ chat_id: r.chat_id, message_id: res.message_id });
  }

  // WhatsApp: consultores registados pelo admin (filtra por secção quando a escalada tem secção).
  const { data: contacts } = process.env.WHATSAPP_ESCALATION_TEMPLATE
    ? await supa.from("escalation_contacts").select("id, name, phone, department").eq("active", true).eq("notify_whatsapp", true)
    : { data: [] as { id: number; name: string; phone: string; department: string | null }[] };
  const targets = (contacts ?? []).filter((c) => !e.department || !c.department || c.department === e.department);
  const wa: unknown[] = [];
  for (const c of targets) {
    const res = await sendWhatsAppTemplate(c.phone, {
      consultor: c.name, cliente: e.customer_name ?? "Cliente", telefone: phone ?? e.customer_ref ?? "—", assunto: e.question,
    });
    wa.push({ contact_id: c.id, ...res });
  }
  await supa.from("escalations").update({ notifications: { telegram: tg, whatsapp: wa } }).eq("id", e.id);
  return { id: e.id, telegram: tg.length, whatsapp: wa.filter((w: any) => w.ok).length, duplicate: false };
}

/** Valor alto: Telegram E WhatsApp (os dois, não um ou outro) só para as pessoas definidas. */
async function notifyHighValue(supa: SupabaseClient, e: Escalation, text: string, phone: string | null) {
  const { data: setting } = await supa.from("app_settings").select("value").eq("key", "escalada_valor_alto_chats").maybeSingle();
  const wanted = highValueChats(setting?.value);
  const { data: people } = await supa.from("telegram_recipients").select("chat_id, name, whatsapp_number").eq("status", "approved").in("chat_id", wanted);
  const chats = staffChatsFor(e.customer_ref, (people ?? []).map((p) => Number(p.chat_id)));
  const tg: { chat_id: number; message_id: number }[] = [];
  for (const chat of chats) {
    const res = await tgCall("sendMessage", { chat_id: chat, text: `💰 <b>Valor alto (≥ 1.000.000 Kz)</b>\n${text}`, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: keyboard(e.id) });
    if (res?.message_id) tg.push({ chat_id: chat, message_id: res.message_id });
  }
  const wa: unknown[] = [];
  for (const p of people ?? []) {
    if (!p.whatsapp_number || !chats.includes(Number(p.chat_id))) continue;
    try {
      const r = await deliver(supa, {
        kind: "consultor", flags: ["notify_handoff"], customerRef: e.customer_ref, key: `consultor:${e.id}`, target: { id: e.id },
        summary: plainText(text), params: () => [e.customer_name ?? "Cliente", phone ?? e.customer_ref ?? "sem número", `[VALOR ALTO] ${e.question}`.slice(0, 300)],
      }, { ref: `tg:${p.chat_id}`, name: p.name, number: p.whatsapp_number, chat: Number(p.chat_id) });
      wa.push({ chat_id: p.chat_id, state: r.state, reason: r.reason ?? null });
    } catch (err) {
      wa.push({ chat_id: p.chat_id, state: "falhado", reason: err instanceof Error ? err.message.slice(0, 200) : "erro" });
    }
  }
  await supa.from("escalations").update({ notifications: { telegram: tg, whatsapp: wa } }).eq("id", e.id);
  return { id: e.id, telegram: tg.length, whatsapp: wa.filter((w: any) => w.state === "enviado" || w.state === "em_fila").length, duplicate: false };
}

/** Consultor assume (vai ligar) ou marca como resolvido. Actualiza as mensagens Telegram de todos. */
export async function updateEscalation(supa: SupabaseClient, id: number, action: "take" | "done", actor: string, note?: string | null):
  Promise<{ ok: true; e: Escalation } | { ok: false; reason: string }> {
  const patch = action === "take"
    ? { status: "em_contacto", taken_by: actor.slice(0, 120), taken_at: new Date().toISOString() }
    : { status: "resolvida", resolved_at: new Date().toISOString(), resolution_note: note ?? null };
  let q = supa.from("escalations").update(patch).eq("id", id);
  q = action === "take" ? q.eq("status", "aberta") : q.neq("status", "resolvida");
  const { data } = await q.select("*").maybeSingle();
  if (!data) {
    const { data: cur } = await supa.from("escalations").select("status, taken_by").eq("id", id).maybeSingle();
    return { ok: false, reason: cur ? (cur.status === "resolvida" ? "Já está resolvida." : `Já está com ${cur.taken_by ?? "outra pessoa"}.`) : "Não encontrada." };
  }
  const e = data as Escalation;
  const label = action === "take"
    ? `📞 <b>${esc(actor)}</b> vai tratar deste cliente (Escalada #${id}).\n🎤 Depois da chamada, <b>responda a esta mensagem</b> com uma nota de voz ou texto (resultado, produto, quantidade, preço total, prazo), ou carregue em «Responder por perguntas».`
    : `✅ Escalada #${id} resolvida por <b>${esc(actor)}</b>.${note ? `\n${esc(note.slice(0, 500))}` : ""}`;
  await Promise.all((e.notifications.telegram ?? []).map(async (m) => {
    await tgCall("editMessageReplyMarkup", {
      chat_id: m.chat_id, message_id: m.message_id,
      reply_markup: action === "take" ? takenKeyboard(id) : { inline_keyboard: [] },
    });
    await tgCall("sendMessage", { chat_id: m.chat_id, text: label, parse_mode: "HTML", reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }));
  await supa.from("audit_logs").insert({ actor, action: `escalation.${action}`, target: String(id), details: { note: note ?? null } });
  return { ok: true, e };
}

/** Lista diária das 8h: leads mornos por atender, para quem recebe escaladas (notify_handoff). */
export async function sendWarmLeads(supa: SupabaseClient): Promise<{ sent: number; count: number }> {
  const { data } = await supa.from("escalations").select("id, customer_name, customer_ref, question, temperature_reason, created_at")
    .eq("temperature", "morno").eq("status", "aberta").gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString()).order("created_at", { ascending: false });
  const rows = ((data ?? []) as WarmRow[]).filter((r) => !isTestCustomer(r.customer_ref)); // testes nunca vão à equipa
  const { pendingReportsSection } = await import("./post-call-flow.ts");
  const text = [warmLeadsText(rows), await pendingReportsSection(supa)].filter(Boolean).join("\n\n");
  if (!text) return { sent: 0, count: 0 };
  const { data: recips } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_handoff", true);
  let sent = 0;
  for (const r of recips ?? []) {
    const res = await tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML", disable_web_page_preview: true });
    if (res?.message_id) sent++;
  }
  return { sent, count: rows.length };
}
