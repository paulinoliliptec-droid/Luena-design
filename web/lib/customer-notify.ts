// Avisos ao cliente no WhatsApp (modelos aprovados, enviados pela ElevenLabs em nome do agente Luena).
// Momentos: pagamento validado (código de rastreio), cada etapa de produção concluída, encomenda pronta, entregue.
//
// Interruptor WHATSAPP_CLIENT_NOTIFY:
//   off  (por omissão) — nada é enviado; fica registado «desligado» na encomenda.
//   test — só envia para os números em WHATSAPP_TEST_NUMBERS (ex.: 351961767411); os outros ficam «bloqueado_teste».
//   live — envia a todos os clientes.
// Cada modelo tem o nome em WHATSAPP_TEMPLATE_<MOMENTO>, o idioma em WHATSAPP_TEMPLATE_<MOMENTO>_LANG e a ordem das
// variáveis em WHATSAPP_TEMPLATE_<MOMENTO>_PARAMS (ex.: "nome,codigo,link" ou, para variáveis nomeadas,
// "customer_name=nome,order_code=codigo"). Sem _PARAMS usa a ordem por omissão de cada momento (abaixo).
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendTemplate, waUserId, type TemplateParam, type WaResult } from "./whatsapp.ts";

export type NotifyMoment = "PAGAMENTO" | "ETAPA" | "PRONTA" | "ENTREGUE";
export type NotifyFacts = {
  nome: string; codigo: string; link: string;
  etapa?: string; progresso?: string; prazo?: string; entrega?: string;
};
type FactKey = keyof NotifyFacts;
const FACT_KEYS: FactKey[] = ["nome", "codigo", "link", "etapa", "progresso", "prazo", "entrega"];

/** Ordem por omissão das variáveis {{1}}, {{2}}… de cada modelo (o que foi proposto à Meta). */
export const DEFAULT_PARAMS: Record<NotifyMoment, string> = {
  PAGAMENTO: "nome,codigo,link",
  ETAPA: "nome,codigo,etapa,progresso,link",
  PRONTA: "nome,codigo,entrega,link",
  ENTREGUE: "nome,codigo",
};

/** Intervalo mínimo entre avisos de etapa à mesma encomenda; os que caem dentro dele são agrupados no seguinte. */
export const STAGE_MIN_GAP_MS = 2 * 60_000;

type Env = Record<string, string | undefined>;
export type NotifyMode = "off" | "test" | "live";

export function notifyMode(env: Env = process.env): NotifyMode {
  const m = (env.WHATSAPP_CLIENT_NOTIFY ?? "").trim().toLowerCase();
  return m === "live" || m === "test" ? m : "off";
}

export function testNumbers(env: Env = process.env): Set<string> {
  return new Set((env.WHATSAPP_TEST_NUMBERS ?? "").split(/[,;]+/).map((s) => s.replace(/\D/g, "")).filter((s) => s.length >= 9));
}

/** Decide se pode enviar para este destinatário. Devolve o motivo quando não pode. */
export function gate(to: string | null | undefined, env: Env = process.env): { ok: true; user: string } | { ok: false; reason: string } {
  const mode = notifyMode(env);
  if (mode === "off") return { ok: false, reason: "desligado" };
  const user = waUserId(to);
  if (!user) return { ok: false, reason: "cliente sem número WhatsApp" };
  if (mode === "test" && !testNumbers(env).has(user.replace(/\D/g, ""))) return { ok: false, reason: "bloqueado_teste" };
  return { ok: true, user };
}

/** Constrói os parâmetros do modelo a partir da especificação (posicional ou nomeada). Null se a especificação for inválida ou faltar um valor. */
export function buildParams(spec: string, facts: NotifyFacts): TemplateParam[] | null {
  const parts = spec.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: TemplateParam[] = [];
  let named: boolean | null = null;
  for (const p of parts) {
    const [name, key] = p.includes("=") ? p.split("=", 2).map((s) => s.trim()) : [null, p];
    if (!FACT_KEYS.includes(key as FactKey)) return null;
    if (named === null) named = name !== null;
    if (named !== (name !== null)) return null; // a Meta não mistura posicionais e nomeados
    const v = facts[key as FactKey];
    if (v == null || v === "") return null;
    out.push(name ? { name, text: v } : v);
  }
  return out;
}

export function paramsFor(moment: NotifyMoment, facts: NotifyFacts, env: Env = process.env): TemplateParam[] | null {
  return buildParams(env[`WHATSAPP_TEMPLATE_${moment}_PARAMS`] || DEFAULT_PARAMS[moment], facts);
}

type NotifyEntry = { kind: string; at: string; ok: boolean; error?: string | null; conversation_id?: string | null };

/** Já houve um envio com sucesso deste aviso? (evita duplicar quando alguém carrega duas vezes ou o pedido é repetido) */
export function alreadySent(list: unknown[] | null | undefined, kind: string): boolean {
  return (list ?? []).some((n) => (n as NotifyEntry)?.kind === kind && (n as NotifyEntry).ok);
}

/** Houve um aviso de etapa com sucesso há menos de STAGE_MIN_GAP_MS? */
export function stageTooSoon(list: unknown[] | null | undefined, now = Date.now()): boolean {
  return (list ?? []).some((n) => {
    const e = n as NotifyEntry;
    return e?.ok && typeof e.kind === "string" && e.kind.startsWith("wa_etapa:") && now - Date.parse(e.at) < STAGE_MIN_GAP_MS;
  });
}

export const firstName = (n: string | null | undefined) => (n ?? "").trim().split(/\s+/)[0] || "cliente";

type OrderLike = { id: number; code: string; customer_ref: string | null; notifications?: unknown[] | null };

/**
 * Envia (ou não) um aviso ao cliente e regista o resultado em orders.notifications com a chave `kind`.
 * Nunca lança: um aviso falhado não pode travar a produção. Sem retries: o registo diz o que aconteceu.
 */
export async function notifyCustomer(
  supa: SupabaseClient, order: OrderLike, moment: NotifyMoment, kind: string, facts: NotifyFacts,
  opts: { throttleStage?: boolean } = {},
): Promise<WaResult & { skipped?: string }> {
  try {
    const { data: fresh } = await supa.from("orders").select("notifications").eq("id", order.id).maybeSingle();
    const list = ((fresh?.notifications ?? order.notifications ?? []) as unknown[]);
    if (alreadySent(list, kind)) return { ok: true, skipped: "já enviado" };

    let r: WaResult & { skipped?: string };
    const g = gate(order.customer_ref);
    const params = paramsFor(moment, facts);
    if (!g.ok) r = { ok: false, error: g.reason, skipped: g.reason };
    else if (opts.throttleStage && stageTooSoon(list)) r = { ok: false, error: "agrupado no aviso seguinte", skipped: "agrupado" };
    else if (!params) r = { ok: false, error: `WHATSAPP_TEMPLATE_${moment}_PARAMS inválido ou valor em falta` };
    else r = await sendTemplate(g.user, `WHATSAPP_TEMPLATE_${moment}`, params, {
      business: "luena", customer_name: facts.nome, order_code: facts.codigo, tracking_url: facts.link,
      outbound_reason: `aviso_${moment.toLowerCase()}`, ...(facts.etapa ? { stage: facts.etapa } : {}),
    });

    const entry: NotifyEntry = { kind, at: new Date().toISOString(), ok: r.ok, error: r.error ?? null, conversation_id: r.conversation_id ?? null };
    await supa.from("orders").update({ notifications: [...list, entry] }).eq("id", order.id);
    order.notifications = [...list, entry];
    return r;
  } catch (e) {
    console.error("aviso ao cliente:", e instanceof Error ? e.message : e);
    return { ok: false, error: "erro interno" };
  }
}

/** Texto curto para o Telegram da equipa: o que aconteceu com o aviso ao cliente. */
export function notifyLine(r: { ok: boolean; error?: string; skipped?: string }): string {
  if (r.ok) return r.skipped === "já enviado" ? "📲 Cliente já tinha sido avisado." : "📲 Cliente avisado no WhatsApp ✅";
  if (r.skipped === "desligado") return "";
  if (r.skipped === "agrupado") return "📲 Aviso ao cliente agrupado no próximo (etapas seguidas).";
  if (r.skipped === "bloqueado_teste") return "📲 Avisos em modo de teste: este cliente não foi avisado.";
  return `📲 Cliente NÃO avisado (${r.error ?? "erro"}).`;
}
