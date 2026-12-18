// WhatsApp como 2.º canal dos avisos à equipa (12/12/2026, opção (b) aprovada pelo Garcia).
//
// O Telegram continua a ser o canal por omissão. Cada aviso interno passa por routeStaff(): recebe a lista de
// chats Telegram que o código já escolhia e devolve os que continuam a ir pelo Telegram. As pessoas cujo canal
// é o WhatsApp recebem um modelo aprovado com um botão-link para o portal (/equipa/a/<token>), onde fazem a
// acção (concluir etapa, validar pagamento…). O canal é só transporte: as permissões são as mesmas flags.
//
// Guardas (iguais às da SERAFY):
//  - WHATSAPP_OPS_ENABLED=true liga tudo; sem ela, routeStaff devolve a lista tal como veio (comportamento de hoje).
//  - Enquanto WHATSAPP_OPS_LIVE≠true, só recebem os números de WHATSAPP_OPS_ALLOWED_NUMBERS (por omissão 351961767411).
//  - Só se envia um modelo APROVADO na Meta (verificado com META_WA_TOKEN; sem token, nada é enviado).
//  - Um envio de cada vez, sem retries. Resultado incerto fica «incerto» e ninguém reenvia sozinho.
//  - Se o WhatsApp não for possível, vai pelo Telegram se a pessoa o tiver; senão fica «pendente» e o admin é avisado.
// Os números e segredos nunca vão para os logs (maskPhone).
import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isTestCustomer, staffChatsFor, testNumbers } from "./customer-notify.ts";
import { currentOffHours } from "./off-hours.ts";
import { AGENT_VAR_DEFAULTS } from "./whatsapp.ts";
import { logError } from "./observe.ts";

type Env = Record<string, string | undefined>;
export type Channel = "telegram" | "whatsapp";
export type Preference = "auto" | Channel;
export type OpsKind = "etapa" | "comprovativo" | "provisoria" | "consultor" | "pronta" | "taxa" | "alerta" | "relatorio";
export type Flag = "notify_orders" | "notify_handoff" | "notify_payments" | "notify_production" | "notify_stock" | "notify_reports";
export const OPS_FLAGS: Flag[] = ["notify_orders", "notify_handoff", "notify_payments", "notify_production", "notify_stock", "notify_reports"];

export const DEFAULT_WABA_ID = "4834183293468635";
export const DEFAULT_ALLOWED = "351961767411";
export const LINK_TTL_DAYS = 14;

// ---------------- Regras puras (testadas) ----------------

export const opsEnabled = (env: Env = process.env) => (env.WHATSAPP_OPS_ENABLED ?? "").trim().toLowerCase() === "true";

/** Número autorizado a receber? Fora do modo live: a lista do ambiente + os números autorizados pelo admin no portal (`extra`). */
export function opsAllowed(number: string | null | undefined, env: Env = process.env, extra: string[] = []): boolean {
  const d = (number ?? "").replace(/\D/g, "");
  if (d.length < 8) return false;
  if ((env.WHATSAPP_OPS_LIVE ?? "").trim().toLowerCase() === "true") return true;
  const list = (env.WHATSAPP_OPS_ALLOWED_NUMBERS ?? DEFAULT_ALLOWED).split(/[,;\s]+/).concat(extra).map((s) => s.replace(/\D/g, "")).filter(Boolean);
  return list.includes(d);
}

/** Números que o admin autorizou no portal (caixa «Autorizado WhatsApp»), só de pessoas activas. */
export async function portalAllowedNumbers(supa: SupabaseClient): Promise<string[]> {
  const [a, b] = await Promise.all([
    supa.from("ops_wa_recipients").select("whatsapp_number").eq("wa_authorized", true).eq("status", "approved"),
    supa.from("telegram_recipients").select("whatsapp_number").eq("wa_authorized", true).eq("status", "approved"),
  ]);
  return [...(a.data ?? []), ...(b.data ?? [])].map((r: { whatsapp_number: string | null }) => r.whatsapp_number ?? "").filter(Boolean);
}

/** Preferência da pessoa → definição global do admin → o canal que a pessoa tiver. null = nenhum canal. */
export function chooseChannel(pref: Preference | null | undefined, global: Channel, hasWa: boolean, hasTg: boolean): Channel | null {
  const want: Channel = pref === "whatsapp" ? "whatsapp" : pref === "telegram" ? "telegram" : global;
  if (want === "whatsapp" && hasWa) return "whatsapp";
  if (want === "telegram" && hasTg) return "telegram";
  if (hasTg) return "telegram";
  if (hasWa) return "whatsapp";
  return null;
}

/** Depois de tentar o WhatsApp: «done» = tratado; «telegram» = cai para o Telegram; «pending» = fica pendente + alerta ao admin. */
export function fallbackAfter(state: SendState, hasTg: boolean): "done" | "telegram" | "pending" {
  if (state === "enviado" || state === "em_fila" || state === "duplicado") return "done";
  return hasTg ? "telegram" : "pending"; // bloqueado, falhado e incerto: a pessoa tem de saber por outro lado
}

/** Normaliza para E.164. Aceita 9 dígitos angolanos (9XXXXXXXX → +244…) e o prefixo 00. */
export function toE164(input: string | null | undefined): string | null {
  let s = (input ?? "").replace(/[\s().-]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (/^9\d{8}$/.test(s)) s = `+244${s}`;
  if (/^[1-9]\d{7,14}$/.test(s)) s = `+${s}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

export function maskPhone(n: string | null | undefined): string {
  const d = (n ?? "").replace(/\D/g, "");
  if (d.length < 8) return "•••";
  return `+${d.slice(0, 3)}•••${d.slice(-3)}`;
}

export function templateFor(kind: OpsKind, env: Env = process.env): { name: string; lang: string } {
  return {
    name: env[`WHATSAPP_OPS_TEMPLATE_${kind.toUpperCase()}`]?.trim() || `luena_ops_${kind}`,
    lang: env.WHATSAPP_OPS_TEMPLATE_LANG?.trim() || "pt_PT",
  };
}

const cleanParam = (v: string) => (String(v ?? "").replace(/[\n\t\r]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 300) || "—");

/** Corpo do pedido à ElevenLabs (outbound-message): corpo + botão URL com o token. */
export function buildOutbound(o: {
  phoneId: string; agentId: string; waUser: string; template: string; lang: string; params: string[]; buttonSuffix: string | null; kind: OpsKind;
}): Record<string, unknown> {
  const components: Record<string, unknown>[] = [{ type: "body", parameters: o.params.map((p) => ({ type: "text", text: cleanParam(p) })) }];
  if (o.buttonSuffix) components.push({ type: "button", sub_type: "url", index: 0, parameters: [{ type: "text", text: o.buttonSuffix }] });
  return {
    whatsapp_phone_number_id: o.phoneId,
    whatsapp_user_id: o.waUser,
    template_name: o.template,
    template_language_code: o.lang,
    template_params: components,
    agent_id: o.agentId,
    // Se o funcionário responder, o agente sabe que é a equipa (o texto do modelo não lhe chega).
    conversation_initiation_client_data: { dynamic_variables: { ...AGENT_VAR_DEFAULTS, modo_conversa: "equipa_interna", outbound_reason: `ops_${o.kind}` } },
  };
}

export type SendState = "enviado" | "em_fila" | "duplicado" | "incerto" | "bloqueado" | "falhado";

/** Classifica a resposta: 4xx = não saiu (falhado); 5xx/sem resposta = pode ter saído (incerto, não repetir). */
export function classifyHttp(status: number | null): "enviado" | "falhado" | "incerto" {
  if (status === null) return "incerto";
  if (status >= 200 && status < 300) return "enviado";
  if (status >= 400 && status < 500) return "falhado";
  return "incerto";
}

// ---------------- Estado do modelo na Meta ----------------

const statusCache = new Map<string, { ok: boolean; reason: string; at: number }>();
export const _clearTemplateCache = () => statusCache.clear();

/** O modelo está APPROVED na Meta para este idioma? Sem META_WA_TOKEN responde «não» (não se envia às cegas). */
/**
 * Motivo legível de um erro da Graph API, para ficar em ops_wa_messages.error: código HTTP, code/subcode,
 * tipo, mensagem e fbtrace_id da Meta. O token (e qualquer coisa parecida com um token) é sempre tapado.
 */
export function metaErrorReason(status: number, body: string, token?: string): string {
  let e: any = null;
  try { e = JSON.parse(body)?.error ?? null; } catch { /* corpo não é JSON */ }
  const parts: string[] = [];
  if (e && typeof e === "object") {
    const code = [e.code, e.error_subcode].filter((x) => x !== undefined && x !== null).join("/");
    if (code) parts.push(`code ${code}`);
    if (e.type) parts.push(String(e.type));
    if (e.message) parts.push(String(e.message));
    if (e.error_user_msg) parts.push(String(e.error_user_msg));
    if (e.fbtrace_id) parts.push(`fbtrace ${e.fbtrace_id}`);
  } else if (body.trim()) {
    parts.push(body.trim());
  }
  let msg = `Meta HTTP ${status} ao verificar o modelo` + (parts.length ? ` (${parts.join("; ")})` : "");
  if (token && token.length >= 8) msg = msg.split(token).join("[token]");
  msg = msg.replace(/\b(EAA|EAAG|EAAB)[A-Za-z0-9]{20,}/g, "[token]").replace(/Bearer\s+\S+/gi, "Bearer [token]");
  return msg.slice(0, 500);
}

export async function templateApproved(name: string, lang: string, env: Env = process.env, f: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; reason: string }> {
  const token = env.META_WA_TOKEN?.trim();
  if (!token) return { ok: false, reason: "estado do modelo por confirmar (META_WA_TOKEN em falta)" };
  const key = `${name}|${lang}`;
  const hit = statusCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.ok ? { ok: true } : { ok: false, reason: hit.reason };
  const waba = env.WHATSAPP_WABA_ID?.trim() || DEFAULT_WABA_ID;
  const ver = env.WHATSAPP_GRAPH_VERSION?.trim() || "v23.0";
  let r: Response;
  try {
    r = await f(`https://graph.facebook.com/${ver}/${waba}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,language&limit=50`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  } catch {
    return { ok: false, reason: "Meta sem resposta ao verificar o modelo" };
  }
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    return { ok: false, reason: metaErrorReason(r.status, body, token) };
  }
  const j = (await r.json().catch(() => ({}))) as { data?: { name: string; status: string; language: string }[] };
  const t = (j.data ?? []).find((x) => x.name === name && x.language === lang);
  const res = !t ? { ok: false, reason: `modelo ${name} (${lang}) não existe na Meta` }
    : t.status !== "APPROVED" ? { ok: false, reason: `modelo ${name} está ${t.status}` } : { ok: true, reason: "" };
  statusCache.set(key, { ...res, at: Date.now() });
  return res.ok ? { ok: true } : { ok: false, reason: res.reason };
}

// ---------------- Links de acção ----------------

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createActionLink(supa: SupabaseClient, l: { kind: OpsKind; targetId?: number | null; targetCode?: string | null; recipientRef: string; recipientName: string | null; summary: string }): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const { error } = await supa.from("ops_action_links").insert({
    token_hash: hashToken(token), kind: l.kind, target_id: l.targetId ?? null, target_code: l.targetCode ?? null,
    recipient_ref: l.recipientRef, recipient_name: l.recipientName, summary: l.summary.slice(0, 2000),
    expires_at: new Date(Date.now() + LINK_TTL_DAYS * 86_400_000).toISOString(),
  });
  if (error) throw new Error(`ops_action_links: ${error.message}`);
  return token;
}

export type ActionLink = { id: number; kind: OpsKind; target_id: number | null; target_code: string | null; recipient_ref: string; recipient_name: string | null; summary: string | null; expires_at: string };

export async function findActionLink(supa: SupabaseClient, token: string): Promise<ActionLink | null> {
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return null;
  const { data } = await supa.from("ops_action_links").select("id, kind, target_id, target_code, recipient_ref, recipient_name, summary, expires_at").eq("token_hash", hashToken(token)).maybeSingle();
  if (!data || new Date(data.expires_at).getTime() < Date.now()) return null;
  return data as ActionLink;
}

export type Who = { name: string | null; status: string; notify_payments: boolean; notify_production: boolean; notify_handoff: boolean; notify_orders: boolean; department: string | null };

/** Permissões actuais de quem recebeu o link (lidas de novo a cada acção: se o admin tirar a permissão, o link deixa de servir). */
export async function whoFor(supa: SupabaseClient, ref: string): Promise<Who | null> {
  const [kind, id] = ref.split(":");
  const cols = "name, status, notify_payments, notify_production, notify_handoff, notify_orders, department";
  const q = kind === "tg" ? supa.from("telegram_recipients").select(cols).eq("chat_id", Number(id))
    : kind === "wa" ? supa.from("ops_wa_recipients").select(cols).eq("id", Number(id)) : null;
  if (!q) return null;
  const { data } = await q.maybeSingle();
  return (data as Who) ?? null;
}

// ---------------- Envio ----------------

export type StaffEvent = {
  kind: OpsKind;
  flags: Flag[];                    // quem tem QUALQUER destas permissões (pessoas só-WhatsApp)
  department?: string | null;       // filtra pessoas só-WhatsApp com secção
  customerRef?: string | null;      // clientes de teste: só números de teste
  key: string;                      // único por evento (não se envia duas vezes o mesmo aviso à mesma pessoa)
  target?: { id?: number | null; code?: string | null };
  summary: string;                  // texto simples mostrado na página da acção
  params: (firstName: string) => string[];
};

type WaTarget = { ref: string; name: string | null; number: string; chat: number | null };

async function globalChannel(supa: SupabaseClient): Promise<Channel> {
  const { data } = await supa.from("app_settings").select("value").eq("key", "ops_default_channel").maybeSingle();
  return data?.value === "whatsapp" ? "whatsapp" : "telegram";
}

/** Alerta à administração no Telegram. Testes (cliente ou destinatário de teste) só vão para TELEGRAM_TEST_CHAT_IDS. */
async function alertAdmins(supa: SupabaseClient, text: string, refs: (string | null | undefined)[] = []): Promise<void> {
  const { tgCall } = await import("./payments.ts");
  const { data } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
  const testRef = refs.find((r) => isTestCustomer(r)) ?? null;
  for (const chat of staffChatsFor(testRef, (data ?? []).map((r) => Number(r.chat_id)))) await tgCall("sendMessage", { chat_id: chat, text, parse_mode: "HTML" });
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const first = (n: string | null) => (n ?? "").trim().split(/\s+/)[0] || "colega";

async function sendNow(row: { wa_user: string; template: string; lang: string; params: string[]; button_suffix: string | null; kind: OpsKind }, env: Env = process.env): Promise<{ state: "enviado" | "falhado" | "incerto"; error?: string; conversation_id?: string }> {
  const key = env.ELEVENLABS_API_KEY, agent = env.ELEVENLABS_AGENT_ID, phoneId = env.WHATSAPP_PHONE_NUMBER_ID;
  if (!key || !agent || !phoneId) return { state: "falhado", error: "ElevenLabs/WhatsApp não configurado" };
  const body = buildOutbound({ phoneId, agentId: agent, waUser: row.wa_user, template: row.template, lang: row.lang, params: row.params, buttonSuffix: row.button_suffix, kind: row.kind });
  let status: number | null = null, j: any = {};
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/convai/whatsapp/outbound-message", {
      method: "POST", headers: { "Content-Type": "application/json", "xi-api-key": key }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    status = r.status;
    j = await r.json().catch(() => ({}));
  } catch { /* incerto */ }
  const state = classifyHttp(status);
  if (state !== "enviado") console.error("ops whatsapp:", row.template, status ?? "sem resposta", String(j?.detail?.message ?? j?.detail ?? "").slice(0, 200));
  const detail = String(j?.detail?.message ?? (typeof j?.detail === "string" ? j.detail : j?.detail ? JSON.stringify(j.detail) : "")).replace(/\b(EAA|EAAG|EAAB)[A-Za-z0-9]{20,}/g, "[token]").slice(0, 300);
  return state === "enviado" ? { state, conversation_id: j.conversation_id }
    : { state, error: status === null ? "sem resposta (pode ter sido enviado)" : `ElevenLabs HTTP ${status}${detail ? ` (${detail})` : ""}` };
}

/** Tenta o WhatsApp para uma pessoa. Regista sempre em ops_wa_messages. */
export async function deliver(supa: SupabaseClient, ev: StaffEvent, t: WaTarget, env: Env = process.env): Promise<{ state: SendState; reason?: string; id?: number }> {
  const waUser = t.number.replace(/\D/g, "");
  const { name: template, lang } = templateFor(ev.kind, env);
  const base = {
    kind: ev.kind, recipient_ref: t.ref, recipient_name: t.name, number_masked: maskPhone(t.number), wa_user: waUser,
    template, lang, params: ev.params(first(t.name)).map(cleanParam),
  };
  const dedup = `${ev.key}|${t.ref}`;
  const record = async (status: string, extra: Record<string, unknown> = {}, key = dedup) =>
    supa.from("ops_wa_messages").insert({ ...base, dedup_key: key, status, ...extra }).select("id").maybeSingle();
  // Bloqueios ficam registados com chave própria: não impedem um envio futuro do mesmo aviso.
  const blocked = async (reason: string) => {
    const { data } = await record("bloqueado", { error: reason }, `${dedup}#bloqueado#${Date.now()}`);
    return { state: "bloqueado" as const, reason, id: data?.id };
  };

  const extra = await portalAllowedNumbers(supa).catch(() => [] as string[]);
  if (!opsAllowed(t.number, env, extra)) return blocked("número não autorizado (fase de teste)");
  const st = await templateApproved(template, lang, env);
  if (!st.ok) return blocked(st.reason);
  const token = await createActionLink(supa, { kind: ev.kind, targetId: ev.target?.id, targetCode: ev.target?.code, recipientRef: t.ref, recipientName: t.name, summary: ev.summary });

  const off = await currentOffHours(supa).catch(() => ({ off: false as const }));
  if (off.off) {
    const { error } = await record("em_fila", { button_suffix: token, deliver_after: off.resumeAt.toISOString() });
    return error ? { state: "duplicado" } : { state: "em_fila" };
  }
  // Reserva a chave antes de enviar: se já existir, este aviso já foi tratado (não se repete).
  const { data: claimed, error } = await record("a_enviar", { button_suffix: token });
  if (error || !claimed) return { state: "duplicado" };
  const res = await sendNow({ ...base, button_suffix: token }, env);
  await supa.from("ops_wa_messages").update({ status: res.state, error: res.error ?? null, el_conversation_id: res.conversation_id ?? null, updated_at: new Date().toISOString() }).eq("id", claimed.id);
  return { state: res.state, reason: res.error, id: claimed.id };
}

/**
 * Recebe os chats Telegram que o código já ia avisar e devolve os que continuam a ir pelo Telegram.
 * Com WHATSAPP_OPS_ENABLED desligada devolve a lista tal como veio, sem ler a base de dados.
 */
export async function routeStaff(supa: SupabaseClient, chats: number[], ev: StaffEvent, env: Env = process.env): Promise<number[]> {
  if (!opsEnabled(env)) return chats;
  try {
    const global = await globalChannel(supa);
    const keep: number[] = [];
    const targets: WaTarget[] = [];
    if (chats.length) {
      const { data } = await supa.from("telegram_recipients").select("chat_id, name, whatsapp_number, preferred_channel").in("chat_id", chats);
      const byChat = new Map((data ?? []).map((r) => [Number(r.chat_id), r]));
      for (const chat of chats) {
        const r = byChat.get(chat);
        const ch = chooseChannel(r?.preferred_channel as Preference, global, !!r?.whatsapp_number, true);
        if (ch === "whatsapp" && r?.whatsapp_number) targets.push({ ref: `tg:${chat}`, name: r.name, number: r.whatsapp_number, chat });
        else keep.push(chat);
      }
    }
    // Pessoas só com WhatsApp, com as mesmas permissões.
    const { data: waOnly } = await supa.from("ops_wa_recipients").select("id, name, whatsapp_number, department, " + OPS_FLAGS.join(", ")).eq("status", "approved");
    const testCustomer = isTestCustomer(ev.customerRef, env);
    const tests = testNumbers(env);
    for (const r of (waOnly ?? []) as any[]) {
      if (!ev.flags.some((f) => r[f])) continue;
      if (ev.department && r.department && r.department !== ev.department) continue;
      if (testCustomer && !tests.has(String(r.whatsapp_number).replace(/\D/g, ""))) continue;
      if (targets.some((t) => t.number === r.whatsapp_number)) continue;
      targets.push({ ref: `wa:${r.id}`, name: r.name, number: r.whatsapp_number, chat: null });
    }
    // Um envio de cada vez.
    for (const t of targets) {
      let res: { state: SendState; reason?: string; id?: number };
      try { res = await deliver(supa, ev, t, env); } catch (e) { res = { state: "falhado", reason: e instanceof Error ? e.message.slice(0, 200) : "erro" }; }
      const next = fallbackAfter(res.state, t.chat !== null);
      if (next !== "done") logOpsFailure(ev.kind, templateFor(ev.kind, env).name, t.number, res.state, res.reason, next === "telegram" ? "seguiu pelo Telegram" : "ficou pendente (admin avisado)");
      if (next === "telegram") keep.push(t.chat!);
      if (next === "pending") {
        if (res.id) await supa.from("ops_wa_messages").update({ status: "pendente", updated_at: new Date().toISOString() }).eq("id", res.id);
        await alertAdmins(supa, `⚠️ <b>Aviso WhatsApp não entregue</b> a ${escHtml(t.name ?? "—")} (${maskPhone(t.number)}).\nMotivo: ${escHtml(res.reason ?? res.state)}\nAviso: ${escHtml(ev.summary.slice(0, 300))}\nVeja Equipa → Avisos → WhatsApp pendentes.`, [ev.customerRef, t.number]);
      }
    }
    return chats.filter((c) => keep.includes(c));
  } catch (e) {
    console.error("ops whatsapp: falhou, segue pelo Telegram:", e instanceof Error ? e.message : e);
    return chats;
  }
}

/**
 * Regista uma falha do WhatsApp da equipa em Observabilidade (app_errors), agrupada por modelo + motivo.
 * O fbtrace da Meta muda a cada pedido: fica só no detalhe, para não partir o agrupamento.
 */
export function opsFailureMessage(template: string, state: string, reason?: string): string {
  const r = (reason ?? state).replace(/;?\s*fbtrace [\w-]+/g, "");
  return `${template} → ${state}: ${r}`.slice(0, 400);
}
function logOpsFailure(kind: OpsKind, template: string, number: string, state: string, reason: string | undefined, outcome: string): void {
  logError("whatsapp equipa", opsFailureMessage(template, state, reason), { aviso: kind, destino: maskPhone(number), resultado: outcome, motivo_completo: reason ?? null });
}

/** Alvo do link de acção a partir da chave guardada (ex.: «consultor:38|wa:3»). */
export function targetFromKey(key: string | null | undefined): number | null {
  const m = /^[a-z_]+:(\d+)(?:[|#]|$)/.exec(key ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Reenvio pedido pelo admin: avisos pendentes/bloqueados voltam à fila com um link novo e saem no próximo ciclo
 * do agendador (que volta a verificar a autorização e o modelo). Só por acção humana; nunca automático.
 */
export async function requeueOpsMessages(supa: SupabaseClient, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const { data } = await supa.from("ops_wa_messages").select("id, kind, recipient_ref, recipient_name, params, dedup_key, status").in("id", ids).in("status", ["pendente", "bloqueado"]);
  let n = 0;
  for (const m of data ?? []) {
    const token = await createActionLink(supa, {
      kind: m.kind, targetId: targetFromKey(m.dedup_key), recipientRef: m.recipient_ref, recipientName: m.recipient_name,
      summary: (Array.isArray(m.params) ? m.params : []).join(" · "),
    });
    const { data: ok } = await supa.from("ops_wa_messages").update({ status: "em_fila", deliver_after: new Date().toISOString(), button_suffix: token, error: null, updated_at: new Date().toISOString() })
      .eq("id", m.id).in("status", ["pendente", "bloqueado"]).select("id").maybeSingle();
    if (ok) n++;
  }
  return n;
}

/** Envia os avisos WhatsApp que ficaram na fila fora do horário. Chamado pelo agendador (a cada 5 min). */
export async function flushOpsQueue(supa: SupabaseClient, env: Env = process.env): Promise<number> {
  if (!opsEnabled(env)) return 0;
  if ((await currentOffHours(supa)).off) return 0;
  const { data } = await supa.from("ops_wa_messages").select("*").eq("status", "em_fila").lte("deliver_after", new Date().toISOString()).order("id").limit(50);
  let n = 0;
  const extra = data?.length ? await portalAllowedNumbers(supa).catch(() => [] as string[]) : [];
  for (const m of data ?? []) {
    // Reserva a linha (se outro agendador já a apanhou, salta).
    const { data: mine } = await supa.from("ops_wa_messages").update({ status: "a_enviar", updated_at: new Date().toISOString() }).eq("id", m.id).eq("status", "em_fila").select("id").maybeSingle();
    if (!mine) continue;
    const allowed = opsAllowed(m.wa_user, env, extra);
    const st = allowed ? await templateApproved(m.template, m.lang, env) : { ok: false as const, reason: "número não autorizado (fase de teste)" };
    if (!st.ok) {
      await supa.from("ops_wa_messages").update({ status: "pendente", error: st.reason, updated_at: new Date().toISOString() }).eq("id", m.id);
      logOpsFailure(m.kind, m.template, m.wa_user, "pendente", st.reason, "fila: não enviado (admin avisado)");
      await alertAdmins(supa, `⚠️ <b>Aviso WhatsApp da fila não enviado</b> a ${escHtml(m.recipient_name ?? "—")} (${m.number_masked}).\nMotivo: ${escHtml(st.reason)}`, [m.wa_user]);
      continue;
    }
    const res = await sendNow({ wa_user: m.wa_user, template: m.template, lang: m.lang, params: m.params, button_suffix: m.button_suffix, kind: m.kind }, env);
    await supa.from("ops_wa_messages").update({ status: res.state === "enviado" ? "enviado" : "pendente", error: res.error ?? null, el_conversation_id: res.conversation_id ?? null, updated_at: new Date().toISOString() }).eq("id", m.id);
    if (res.state === "enviado") { n++; continue; }
    logOpsFailure(m.kind, m.template, m.wa_user, res.state, res.error, "fila: não reenviado (admin avisado)");
    await alertAdmins(supa, `⚠️ <b>Aviso WhatsApp da fila ${res.state === "incerto" ? "com resultado incerto" : "falhou"}</b> a ${escHtml(m.recipient_name ?? "—")} (${m.number_masked}). Não é reenviado automaticamente.`, [m.wa_user]);
  }
  return n;
}

/** Texto HTML do Telegram → texto simples para a página da acção. */
export function plainText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim();
}
