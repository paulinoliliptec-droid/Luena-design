// Conversas do agente ElevenLabs → CRM (Supabase). Usado pelo webhook pós-conversa e pela sincronização.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertKind, formatAlert, notifyRecipients, shouldNotify } from "./telegram.ts";
import { isStopRequest, recordOptOut } from "./customer-notify.ts";
import { isNoise } from "./memory.ts";

const TOLERANCE_SECS = 30 * 60; // igual ao SDK oficial

// Cabeçalho "ElevenLabs-Signature: t=<unix>,v0=<hex(HMAC-SHA256(secret, `${t}.${rawBody}`))>"
export function verifyElevenLabsSignature(rawBody: string, header: string | null, secret: string, nowSecs = Math.floor(Date.now() / 1000)): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  const t = Number(parts.t);
  const v0 = parts.v0;
  if (!Number.isFinite(t) || !v0) return false;
  if (Math.abs(nowSecs - t) > TOLERANCE_SECS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const a = Buffer.from(v0);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface MappedConversation {
  el_conversation_id: string;
  channel: "whatsapp" | "email" | "outro";
  customer_phone: string | null;
  customer_email: string | null;
  customer_name: string | null;
  started_at: string | null;
  duration_secs: number | null;
  title: string | null;
  summary: string | null;
  transcript: { role: string; message: string; t: number | null }[];
  data: Record<string, unknown>;
  product: string | null;
  quantity: number | null;
  deadline: string | null;
  location: string | null;
  estimated_value_kz: number | null;
  order_confirmed: boolean;
  needs_human: boolean;
  handoff_reason: string | null;
  usage?: ConversationUsage | null;
}

export type ConversationUsage = { credits: number | null; usd: number | null; llm_usd: number | null; tokens_in: number; tokens_cached: number; tokens_out: number; model: string | null; tool_calls: number; tool_errors: number; termination: string | null };

/** Custos e consumo da conversa (metadata.charging da ElevenLabs). */
export function mapUsage(d: any): ConversationUsage | null {
  const m = d?.metadata;
  if (!m) return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const usage = m.charging?.llm_usage?.irreversible_generation?.model_usage ?? m.charging?.llm_usage?.initiated_generation?.model_usage ?? {};
  let tin = 0, tcache = 0, tout = 0; let model: string | null = null;
  for (const [k, u] of Object.entries<any>(usage)) {
    model = model ?? k;
    tin += Number(u?.input?.tokens ?? 0); tcache += Number(u?.input_cache_read?.tokens ?? 0); tout += Number(u?.output_total?.tokens ?? 0);
  }
  let calls = 0, errs = 0;
  for (const t of Array.isArray(d.transcript) ? d.transcript : []) for (const r of Array.isArray(t?.tool_results) ? t.tool_results : []) { calls++; if (r?.is_error) errs++; }
  return { credits: n(m.cost), usd: n(m.cost_fiat), llm_usd: n(m.charging?.llm_price), tokens_in: tin, tokens_cached: tcache, tokens_out: tout, model, tool_calls: calls, tool_errors: errs, termination: typeof m.termination_reason === "string" ? m.termination_reason.slice(0, 200) : null };
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null);
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^\d.]/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const bool = (v: unknown) => v === true || v === "true";

// Converte o objecto de conversa do ElevenLabs (igual no webhook e na API) para a nossa tabela.
export function mapConversation(d: any): MappedConversation | null {
  if (!d || typeof d.conversation_id !== "string") return null;
  const dc = d.analysis?.data_collection_results ?? {};
  const val = (k: string) => (dc[k] && typeof dc[k] === "object" ? dc[k].value : dc[k]);

  const transcript = Array.isArray(d.transcript)
    ? d.transcript
        .filter((m: any) => typeof m?.message === "string" && m.message.trim())
        .map((m: any) => ({ role: m.role === "agent" ? "agent" : "user", message: String(m.message).slice(0, 8000), t: typeof m.time_in_call_secs === "number" ? m.time_in_call_secs : null }))
    : [];

  const firstUser = transcript.find((m: { role: string }) => m.role === "user")?.message ?? "";
  const isEmail = firstUser.startsWith("[CANAL: EMAIL]");
  const waId: string | undefined = d.metadata?.whatsapp?.whatsapp_user_id ?? d.metadata?.whatsapp?.recipient?.phone;
  const channel = waId || d.conversation_initiation_source === "whatsapp" || d.metadata?.conversation_initiation_source === "whatsapp"
    ? "whatsapp" : isEmail ? "email" : "outro";

  let email: string | null = null;
  if (isEmail) {
    const m = /Remetente:.*<([^<>\s]+@[^<>\s]+)>/.exec(firstUser);
    email = m ? m[1].toLowerCase() : null;
  }
  const phone = waId && /^\d{6,15}$/.test(String(waId)) ? `+${waId}` : null;
  const start = d.metadata?.start_time_unix_secs;

  return {
    el_conversation_id: d.conversation_id,
    channel,
    customer_phone: phone,
    customer_email: email,
    customer_name: str(val("nome_cliente")),
    started_at: typeof start === "number" ? new Date(start * 1000).toISOString() : null,
    duration_secs: typeof d.metadata?.call_duration_secs === "number" ? d.metadata.call_duration_secs : null,
    title: str(d.analysis?.call_summary_title),
    summary: typeof d.analysis?.transcript_summary === "string" ? d.analysis.transcript_summary.slice(0, 4000) : null,
    transcript,
    data: Object.fromEntries(Object.entries(dc).map(([k, v]: [string, any]) => [k, v && typeof v === "object" ? v.value ?? null : v])),
    product: str(val("produto")),
    quantity: num(val("quantidade")),
    deadline: str(val("prazo")),
    location: str(val("localidade")),
    estimated_value_kz: num(val("valor_estimado_kz")),
    order_confirmed: bool(val("pedido_confirmado")),
    needs_human: bool(val("precisa_humano")),
    handoff_reason: str(val("motivo_humano")),
    usage: mapUsage(d),
  };
}

// Mostra só o texto do cliente nas conversas por email (o resto é o envelope que enviamos ao agente).
export function emailCustomerText(message: string): string {
  const m = /<<<\n([\s\S]*?)\n>>>/.exec(message);
  return m ? m[1].trim() : message;
}

/**
 * O agente prometeu seguimento humano (precisa_humano) mas não abriu escalada: abre-se uma automaticamente,
 * para nenhum lead ficar esquecido. Só WhatsApp, com número, sem ruído e sem escalada aberta desse número.
 */
export function needsAutoEscalation(c: Pick<MappedConversation, "needs_human" | "customer_phone" | "channel" | "summary">, hasOpen: boolean): boolean {
  if (!c.needs_human || !c.customer_phone || hasOpen) return false;
  if (c.channel !== "whatsapp") return false;
  return !isNoise(c.summary ?? "");
}

// Grava (idempotente) a conversa, liga/cria o cliente, regista actividade e cria negócio se o pedido foi confirmado.
export async function ingestConversation(supa: SupabaseClient, d: any): Promise<"ok" | "ignored"> {
  const c = mapConversation(d);
  if (!c || c.transcript.length === 0) return "ignored";

  // Email: completa o endereço a partir do registo do canal email, se existir.
  if (c.channel === "email" && !c.customer_email) {
    const { data: em } = await supa.from("email_messages").select("from_address, reply_to_address")
      .eq("el_conversation_id", c.el_conversation_id).limit(1).maybeSingle();
    if (em) c.customer_email = (em.reply_to_address || em.from_address) ?? null;
  }

  const customerId = await upsertCustomer(supa, c);

  // Programa de afiliados: liga o cliente ao afiliado se a 1.ª mensagem trouxer o código LUE-XXXX.
  if (customerId && c.channel === "whatsapp") {
    const firstMessage = c.transcript.find((m: { role: string }) => m.role === "user")?.message ?? "";
    if (/LUE/i.test(firstMessage)) {
      const { attributeFromConversation } = await import("./affiliates.ts");
      await attributeFromConversation(supa, { customerId, customerPhone: c.customer_phone, customerName: c.customer_name, firstMessage, startedAt: c.started_at, conversationId: c.el_conversation_id })
        .catch((e) => console.error("afiliados:", e instanceof Error ? e.message : e));
    }
  }

  // Pedido para parar os avisos («PARAR», «não quero receber mais»…): deixa de receber modelos de saída.
  if (c.channel === "whatsapp" && c.customer_phone && c.transcript.some((m: { role: string; message: string }) => m.role === "user" && isStopRequest(m.message))) {
    await recordOptOut(supa, c.customer_phone, "whatsapp", `conversa ${c.el_conversation_id}`).catch((e) => console.error("opt-out:", e instanceof Error ? e.message : e));
  }

  const { data: existing } = await supa.from("agent_conversations").select("id, status").eq("el_conversation_id", c.el_conversation_id).maybeSingle();
  const row = { ...c, customer_id: customerId };
  let convId: string;
  if (existing) {
    // Não mexe no estado de tratamento definido pela equipa.
    const { error } = await supa.from("agent_conversations").update(row).eq("id", existing.id);
    if (error) throw new Error(`conversa: ${error.message}`);
    convId = existing.id;
  } else {
    const { data: ins, error } = await supa.from("agent_conversations").insert(row).select("id").single();
    if (error) {
      if (error.code === "23505") return "ok"; // outra entrega em simultâneo
      throw new Error(`conversa: ${error.message}`);
    }
    convId = ins.id;
    if (customerId) {
      const canal = c.channel === "whatsapp" ? "WhatsApp" : c.channel === "email" ? "Email" : "Agente";
      await supa.from("crm_activities").insert({
        customer_id: customerId, conversation_id: convId, kind: c.channel === "email" ? "email" : "whatsapp",
        author_email: "agente", body: `${canal}: ${c.title ?? c.summary?.slice(0, 160) ?? "conversa com o agente"}`,
      });
    }
  }

  // Aviso ao administrador (uma só vez por conversa).
  // Só conversas recentes (evita uma avalanche de avisos na primeira sincronização).
  const recent = !c.started_at || Date.now() - new Date(c.started_at).getTime() < 24 * 3600_000;

  // Seguimento garantido: escalada automática (com «Eu trato» e relato) em vez do simples alerta de conversa.
  if (!existing && recent && c.needs_human && c.customer_phone) {
    try {
      const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const [{ data: open }, { data: same }] = await Promise.all([
        supa.from("escalations").select("id").eq("customer_ref", c.customer_phone).neq("status", "resolvida").gte("created_at", since).limit(1),
        supa.from("escalations").select("id").eq("el_conversation_id", c.el_conversation_id).limit(1),
      ]);
      if (needsAutoEscalation(c, !!open?.length || !!same?.length)) {
        const { registerEscalation } = await import("./escalations.ts");
        const question = [c.handoff_reason ? `Seguimento prometido pelo agente: ${c.handoff_reason}.` : "Seguimento prometido pelo agente.",
          c.product ? `Produto: ${c.product}${c.quantity ? ` (${c.quantity} un.)` : ""}.` : null, c.deadline ? `Prazo: ${c.deadline}.` : null,
          c.summary ? `Resumo: ${c.summary}` : null].filter(Boolean).join(" ").slice(0, 1500);
        const r = await registerEscalation(supa, { conversationId: c.el_conversation_id, callerId: c.customer_phone, customerName: c.customer_name, question, reason: "outro", urgency: "normal", department: null,
          signals: { quantity: c.quantity, deadline: c.deadline, valueKz: c.estimated_value_kz, orderConfirmed: c.order_confirmed } });
        if (!r.duplicate) await supa.from("agent_conversations").update({ notified_at: new Date().toISOString() }).eq("id", convId).is("notified_at", null);
      }
    } catch (e) {
      console.error("escalada automática:", e instanceof Error ? e.message : e);
    }
  }

  if (recent && shouldNotify(c)) {
    const { data: n } = await supa.from("agent_conversations").select("notified_at").eq("id", convId).single();
    if (n && !n.notified_at) {
      const portal = `${process.env.PUBLIC_SITE_URL ?? "https://luena-design.vercel.app"}/equipa/painel`;
      let kind = alertKind(c);
      if (kind === "handoff") {
        // A escalada já avisou (quente/morno) ou é fria: o alerta genérico não volta a ir aos consultores.
        const { data: esc } = await supa.from("escalations").select("temperature").eq("el_conversation_id", c.el_conversation_id).order("id", { ascending: false }).limit(1).maybeSingle();
        if (esc?.temperature) kind = "conversation";
      }
      if (await notifyRecipients(supa, kind, formatAlert(c, portal), c.customer_phone)) {
        await supa.from("agent_conversations").update({ notified_at: new Date().toISOString() }).eq("id", convId).is("notified_at", null);
      }
    }
  }

  if (customerId && c.order_confirmed) {
    const title = [c.quantity ? `${c.quantity}×` : null, c.product ?? "Pedido"].filter(Boolean).join(" ");
    await supa.from("crm_deals").upsert({
      customer_id: customerId, conversation_id: convId, title, product: c.product, quantity: c.quantity,
      value_kz: c.estimated_value_kz, stage: "novo",
    }, { onConflict: "conversation_id", ignoreDuplicates: true });
  }
  return "ok";
}

async function upsertCustomer(supa: SupabaseClient, c: MappedConversation): Promise<string | null> {
  if (!c.customer_phone && !c.customer_email) return null;
  const col = c.customer_phone ? "phone" : "email";
  const key = (c.customer_phone ?? c.customer_email)!;
  const now = new Date().toISOString();
  const { data: found } = await supa.from("crm_customers").select("id, name, location").eq(col, key).maybeSingle();
  if (found) {
    await supa.from("crm_customers").update({
      last_contact_at: c.started_at ?? now,
      ...(found.name ? {} : c.customer_name ? { name: c.customer_name } : {}),
      ...(found.location ? {} : c.location ? { location: c.location } : {}),
    }).eq("id", found.id);
    return found.id;
  }
  const { data: ins, error } = await supa.from("crm_customers").insert({
    name: c.customer_name, [col]: key, location: c.location,
    source: c.channel === "outro" ? "manual" : c.channel, last_contact_at: c.started_at ?? now,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") {
      const { data: again } = await supa.from("crm_customers").select("id").eq(col, key).maybeSingle();
      return again?.id ?? null;
    }
    throw new Error(`cliente: ${error.message}`);
  }
  return ins.id;
}
