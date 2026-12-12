// Mensagens de saída no WhatsApp (pela ElevenLabs). Fora de uma conversa activa, a Meta só permite
// modelos aprovados: cada modelo tem o nome numa variável de ambiente; sem ela, não se envia nada.
/**
 * Variáveis que o prompt do agente usa (secção «Contexto da conversa»). Vão SEMPRE todas nas conversas iniciadas por nós,
 * para o agente nunca ver um {{nome}} por preencher. Nas conversas iniciadas pelo cliente valem os placeholders do agente.
 */
export const AGENT_VAR_DEFAULTS: Record<string, string> = {
  modo_conversa: "cliente",
  outbound_reason: "nenhum",
  customer_name: "",
  order_code: "",
  stage: "",
  tracking_link: "",
  next_step: "",
  paid_value: "",
};

export type WaResult = { ok: boolean; conversation_id?: string; error?: string };

export function waUserId(ref: string | null | undefined): string | null {
  if (!ref) return null;
  if (/^\+?\d{9,15}$/.test(ref.replace(/\s/g, ""))) return ref.replace(/\D/g, "");
  return /^[A-Z]{2}\.[\w-]{6,}$/.test(ref) ? ref : null; // BSUID do WhatsApp
}

const clean = (v: string) => (v.replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 900) || "—");

/** Parâmetro de modelo: texto posicional ({{1}}…) ou nomeado ({{nome}}). */
export type TemplateParam = string | { name: string; text: string };

/**
 * Envia um modelo aprovado. templateEnv = nome da variável com o nome do modelo; o idioma vem de `${templateEnv}_LANG`,
 * senão de WHATSAPP_TEMPLATE_LANG. `context` vai para as dynamic_variables do agente (o texto do modelo não lhe chega).
 */
export async function sendTemplate(to: string | null | undefined, templateEnv: string, params: TemplateParam[], context?: Record<string, string>): Promise<WaResult> {
  const key = process.env.ELEVENLABS_API_KEY, agent = process.env.ELEVENLABS_AGENT_ID;
  const template = process.env[templateEnv], phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const lang = process.env[`${templateEnv}_LANG`] || process.env.WHATSAPP_TEMPLATE_LANG || process.env.WHATSAPP_ESCALATION_TEMPLATE_LANG || "pt_PT";
  const user = waUserId(to);
  if (!user) return { ok: false, error: "cliente sem número WhatsApp" };
  if (!key || !agent || !template || !phoneId) return { ok: false, error: `modelo ${templateEnv} não configurado` };
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/convai/whatsapp/outbound-message", {
      method: "POST",
      headers: { "Content-Type": "application/json", "xi-api-key": key },
      body: JSON.stringify({
        whatsapp_phone_number_id: phoneId,
        whatsapp_user_id: user,
        template_name: template,
        template_language_code: lang,
        template_params: [{
          type: "body",
          parameters: params.map((p) => typeof p === "string" ? { type: "text", text: clean(p) } : { type: "text", parameter_name: p.name, text: clean(p.text) }),
        }],
        agent_id: agent,
        conversation_initiation_client_data: { dynamic_variables: { ...AGENT_VAR_DEFAULTS, ...(context ?? {}) } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) console.error("whatsapp outbound:", r.status, JSON.stringify(j).slice(0, 300));
    return r.ok ? { ok: true, conversation_id: j.conversation_id } : { ok: false, error: `HTTP ${r.status}` };
  } catch {
    return { ok: false, error: "sem resposta" };
  }
}
