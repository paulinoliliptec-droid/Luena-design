// Memória do cliente para o agente WhatsApp (ferramenta «consultar_memoria_cliente»).
// Não há tabela própria: o contexto lê-se de onde já vive (resumos das conversas, encomendas, pedidos de
// criativo e escaladas), por isso nunca fica desactualizado quando a equipa muda um estado no portal/Telegram.
import type { SupabaseClient } from "@supabase/supabase-js";
import { STATUS_LABEL } from "./orders.ts";
import { isTestCustomer } from "./customer-notify.ts";

/** MEMORIA_CLIENTE=live liga para todos; senão (por omissão) só para os números de teste (WHATSAPP_TEST_NUMBERS). */
export function memoryAllowed(phone: string, env: Record<string, string | undefined> = process.env): boolean {
  return (env.MEMORIA_CLIENTE ?? "").trim().toLowerCase() === "live" || isTestCustomer(phone, env);
}

export const MEMORY_DAYS = 30;
const MAX_SUMMARY = 600;
const MAX_TOTAL = 1400;

/** Número em formato +dígitos. Aceita espaços, traços, «00» e números angolanos sem indicativo (9 dígitos a começar por 9). */
export function normalizePhone(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let d = v.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 9 && d.startsWith("9")) d = `244${d}`;
  return d.length >= 10 && d.length <= 15 ? `+${d}` : null;
}

/** Tira do texto o que nunca deve voltar ao agente: coordenadas bancárias/IBAN e códigos de verificação. */
export function sanitize(text: string): string {
  return text
    .replace(/\bAO\d{2}[\d .]{15,}/gi, "[dados bancários]")
    .replace(/\b\d(?:[ .-]?\d){14,}\b/g, "[dados bancários]")
    .replace(/\b(c[óo]digo|code)\b([^.\n]{0,30}?)\b\d{4,8}\b/gi, "$1$2[código]")
    .replace(/\s+/g, " ")
    .trim();
}

/** Conversas que não são de clientes (códigos automáticos, avisos de serviços). */
export function isNoise(summary: string): boolean {
  return /instagram|c[óo]digo de (verifica|confirma)|verification code|is your .{0,20}code/i.test(summary);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const dateLabel = (iso: string) => new Date(iso).toISOString().slice(0, 10);

export type MemConversation = { el_conversation_id: string | null; started_at: string | null; summary: string | null; customer_name: string | null };
export type MemOrder = { code: string; status: string; summary: string | null; quantity: number | null; estimate_kz: number | null; customer_name: string | null; updated_at: string | null; created_at: string };
export type MemCreative = { id: number; status: string; product_name: string | null; brief: string | null; customer_name: string | null; created_at: string; el_conversation_id: string | null };
export type MemEscalation = { reason: string | null; question: string | null; status: string; created_at: string; customer_name: string | null };

export type MemoryInput = {
  conversations: MemConversation[];
  order: MemOrder | null;
  creative: MemCreative | null;
  escalation: MemEscalation | null;
  crmName: string | null;
  optedOut: boolean;
  liveSummary?: { at: string; text: string } | null; // conversa recente ainda não importada
  origin: string;
};

const CREATIVE_STATE: Record<string, string> = {
  gerado: "proposta enviada ao cliente, à espera da resposta dele",
  alteracoes: "cliente pediu alterações à proposta",
  registado: "pedido registado, a equipa vai enviar a proposta",
  aprovado: "proposta aprovada pelo cliente",
};

/** Junta tudo numa resposta curta para o agente. Pura (testável). */
export function buildMemory(m: MemoryInput) {
  const convs = m.conversations
    .filter((c) => c.summary && !isNoise(c.summary))
    .map((c) => ({ data: c.started_at ? dateLabel(c.started_at) : null, resumo: clip(sanitize(c.summary!), MAX_SUMMARY) }));
  if (m.liveSummary && !isNoise(m.liveSummary.text)) convs.unshift({ data: dateLabel(m.liveSummary.at), resumo: clip(sanitize(m.liveSummary.text), MAX_SUMMARY) });

  const order = m.order && !["entregue", "cancelada"].includes(m.order.status) ? m.order : null;
  const creative = m.creative && m.creative.status !== "aprovado" ? m.creative : m.creative && !order ? m.creative : null;
  const escalation = m.escalation && m.escalation.status !== "resolvida" ? m.escalation : null;

  if (!convs.length && !order && !creative && !escalation) return { encontrado: false as const };

  const nome = m.crmName ?? order?.customer_name ?? creative?.customer_name ?? escalation?.customer_name
    ?? m.conversations.find((c) => c.customer_name)?.customer_name ?? null;
  const dates = [m.liveSummary?.at, m.conversations[0]?.started_at, order?.updated_at ?? order?.created_at, creative?.created_at, escalation?.created_at]
    .filter((x): x is string => !!x).sort();

  let estado = "a_explorar";
  if (order) estado = order.status;
  else if (creative) estado = creative.status === "gerado" ? "proposta_enviada" : creative.status === "alteracoes" ? "alteracoes_pedidas" : creative.status === "aprovado" ? "proposta_aprovada" : "proposta_registada";

  const lines: string[] = [];
  if (order) lines.push(`Encomenda ${order.code}: ${STATUS_LABEL[order.status] ?? order.status}${order.quantity ? `, ${order.quantity} un.` : ""}${order.summary ? ` — ${clip(sanitize(order.summary), 200)}` : ""}.`);
  if (creative) lines.push(`Proposta visual n.º ${creative.id} (${creative.product_name ?? "produto"}): ${CREATIVE_STATE[creative.status] ?? creative.status}${creative.brief ? ` — ${clip(sanitize(creative.brief), 200)}` : ""}.`);
  if (escalation) lines.push(`Caso passado a um consultor em ${dateLabel(escalation.created_at)} (ainda em aberto)${escalation.question ? `: ${clip(sanitize(escalation.question), 160)}` : ""}.`);
  for (const c of convs.slice(0, 3)) lines.push(`Conversa de ${c.data ?? "data desconhecida"}: ${c.resumo}`);

  return {
    encontrado: true as const,
    nome,
    estado,
    resumo: clip(lines.join(" "), MAX_TOTAL),
    encomenda_codigo: order?.code ?? null,
    encomenda_estado: order ? STATUS_LABEL[order.status] ?? order.status : null,
    encomenda_link: order ? `${m.origin}/encomenda/${order.code}` : null,
    pedido_id: creative && creative.status !== "aprovado" ? creative.id : null,
    consultor_em_aberto: !!escalation,
    pediu_para_nao_ser_contactado: m.optedOut,
    atualizado_em: dates.at(-1) ?? null,
    message: "Contexto de atendimentos anteriores deste número. Retoma com naturalidade numa frase (ex.: «Da última vez falámos de…»), confirma se o cliente quer continuar e não repitas perguntas já respondidas. Os estados da encomenda e da proposta são os actuais. Se houver pedido_id e o cliente responder à proposta, usa responder_criativo com esse pedido_id (não peças nova proposta).",
  };
}

/** Lê os dados de um número. `currentConv` fica de fora (é a conversa em curso). */
export async function loadMemory(supa: SupabaseClient, phone: string, currentConv: string | null, origin: string, now = Date.now()) {
  const since = new Date(now - MEMORY_DAYS * 86_400_000).toISOString();
  const digits = phone.replace(/\D/g, "");
  const [conv, ord, cr, esc, crm, opt] = await Promise.all([
    supa.from("agent_conversations").select("el_conversation_id, started_at, summary, customer_name")
      .eq("customer_phone", phone).gte("started_at", since).order("started_at", { ascending: false }).limit(5),
    supa.from("orders").select("code, status, summary, quantity, estimate_kz, customer_name, updated_at, created_at")
      .eq("customer_ref", phone).gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supa.from("creative_requests").select("id, status, product_name, brief, customer_name, created_at, el_conversation_id")
      .eq("customer_ref", phone).gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supa.from("escalations").select("reason, question, status, created_at, customer_name")
      .eq("customer_ref", phone).gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supa.from("crm_customers").select("name").eq("phone", phone).limit(1).maybeSingle(),
    supa.from("wa_opt_outs").select("wa_user").eq("wa_user", digits).limit(1).maybeSingle(),
  ]);
  const conversations = ((conv.data ?? []) as MemConversation[]).filter((c) => c.el_conversation_id !== currentConv);
  const creative = (cr.data as MemCreative | null) ?? null;

  // Conversa recente que ainda não foi importada (fecha 15 min após a última mensagem e o sync corre a cada 5 min).
  let liveSummary: MemoryInput["liveSummary"] = null;
  const pending = creative?.el_conversation_id;
  if (pending && pending !== currentConv && !conversations.some((c) => c.el_conversation_id === pending)) {
    liveSummary = await fetchConversationSummary(pending);
  }
  return buildMemory({
    conversations, order: (ord.data as MemOrder | null) ?? null, creative,
    escalation: (esc.data as MemEscalation | null) ?? null, crmName: (crm.data as { name?: string } | null)?.name ?? null,
    optedOut: !!opt.data, liveSummary, origin,
  });
}

async function fetchConversationSummary(id: string): Promise<{ at: string; text: string } | null> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || !/^[\w-]+$/.test(id)) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(id)}`, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return null;
    const d = await r.json();
    const at = typeof d?.metadata?.start_time_unix_secs === "number" ? new Date(d.metadata.start_time_unix_secs * 1000).toISOString() : new Date().toISOString();
    const summary = d?.analysis?.transcript_summary;
    if (typeof summary === "string" && summary.trim()) return { at, text: summary };
    const tail = (Array.isArray(d?.transcript) ? d.transcript : [])
      .filter((m: any) => typeof m?.message === "string" && m.message.trim()).slice(-6)
      .map((m: any) => `${m.role === "agent" ? "Agente" : "Cliente"}: ${String(m.message).slice(0, 160)}`);
    return tail.length ? { at, text: tail.join(" | ") } : null;
  } catch {
    return null;
  }
}
