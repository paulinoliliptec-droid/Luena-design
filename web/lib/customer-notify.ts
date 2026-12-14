// Avisos ao cliente no WhatsApp (modelos aprovados, enviados pela ElevenLabs em nome do agente Luena).
// Momentos: encomenda provisória validada (a aguardar pagamento), pagamento confirmado (código da encomenda),
// cada etapa de produção concluída, encomenda pronta, entregue.
//
// Interruptor WHATSAPP_CLIENT_NOTIFY:
//   off  (por omissão) — nada é enviado; fica registado «desligado» na encomenda.
//   test — só envia para os números em WHATSAPP_TEST_NUMBERS (separados por vírgula); os outros ficam «bloqueado_teste».
//   live — envia a todos os clientes (excepto quem pediu para parar: tabela wa_opt_outs).
// Cada modelo tem o nome em WHATSAPP_TEMPLATE_<MOMENTO>. Sem essa variável o aviso fica «modelo_inactivo» e não se
// envia nada: só se define depois de o modelo estar ACTIVO na Meta. Idioma: WHATSAPP_TEMPLATE_<MOMENTO>_LANG.
// Ordem das variáveis: WHATSAPP_TEMPLATE_<MOMENTO>_PARAMS (ex.: "nome,codigo,valor"; nomeadas: "customer_name=nome").
// O agente recebe sempre o contexto em dynamic_variables (o texto do modelo não lhe chega).
// Sem retries: se o resultado for incerto, fica registado e ninguém reenvia sozinho.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendTemplate, waUserId, type TemplateParam, type WaResult } from "./whatsapp.ts";
import { logError } from "./observe.ts";

export type NotifyMoment = "VALIDADA" | "PAGAMENTO" | "ETAPA" | "PRONTA" | "ENTREGUE";
export type NotifyFacts = {
  nome: string; codigo: string; link: string;
  valor?: string; etapa?: string; progresso?: string; entrega?: string;
};
type FactKey = keyof NotifyFacts;
const FACT_KEYS: FactKey[] = ["nome", "codigo", "link", "valor", "etapa", "progresso", "entrega"];

/** Variáveis {{1}}, {{2}}… dos modelos activos na Meta (confirmadas pelo Garcia a 11/12/2026). */
export const DEFAULT_PARAMS: Record<NotifyMoment, string> = {
  VALIDADA: "nome,codigo,valor",                  // luena_encomenda_validada (pede o pagamento: só antes de pagar!)
  PAGAMENTO: "nome,valor,codigo,link",            // luena_pagamento_confirmado (a submeter; usar só quando activo)
  ETAPA: "nome,codigo,etapa,progresso,link",      // luena_etapa_concluida (submetido; usar só quando activo)
  PRONTA: "nome,codigo",                          // luena_encomenda_pronta
  ENTREGUE: "nome,codigo",
};

/** O que o agente deve fazer a seguir, por momento (vai em next_step). */
export const NEXT_STEP: Record<NotifyMoment, string> = {
  VALIDADA: "A encomenda foi validada e aguarda pagamento: enviar os dados de pagamento (Banco BAI, titular Luena Design, coordenada 0040 0000 6111 5727 10149) e pedir o comprovativo nesta conversa.",
  PAGAMENTO: "Confirmar que o pagamento foi validado e a produção começou; dar o link de acompanhamento se o cliente pedir; prazo normal 4 a 6 dias úteis.",
  ETAPA: "Informar em que etapa está a encomenda e que o cliente recebe aviso a cada etapa; dar o link de acompanhamento.",
  PRONTA: "A encomenda está pronta. O cliente pode escolher «Levantar na loja» (Luanda, Bairro Mártires de Kifangondo, Rua Nº 1, rua da Clínica do Exército), «Pedir entrega» (pedir morada completa; a taxa é definida pela administração) ou «Falar com consultor» (escalar). Um consultor também vai ligar.",
  ENTREGUE: "Agradecer, confirmar que correu bem e perguntar se precisa de mais alguma coisa.",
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

/** O cliente é um número de teste (WHATSAPP_TEST_NUMBERS)? */
export function isTestCustomer(ref: string | null | undefined, env: Env = process.env): boolean {
  const d = (ref ?? "").replace(/\D/g, "");
  return d.length >= 9 && testNumbers(env).has(d);
}

/**
 * Destinatários do Telegram para avisos sobre um cliente. Se for um número de teste e TELEGRAM_TEST_CHAT_IDS
 * estiver definido, os avisos vão SÓ para esses chats (a equipa real não recebe ruído dos testes).
 */
export function staffChatsFor(ref: string | null | undefined, chats: number[], env: Env = process.env): number[] {
  if (!isTestCustomer(ref, env)) return chats;
  const test = (env.TELEGRAM_TEST_CHAT_IDS ?? "").split(/[,;\s]+/).map(Number).filter((n) => Number.isFinite(n) && n !== 0);
  return test.length ? test : chats;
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

/** Constrói os parâmetros do modelo a partir da especificação (posicional ou nomeada). Null se for inválida ou faltar um valor. */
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

/** Contexto para o agente: vai sempre, com as mesmas chaves, em todos os envios. */
export function agentContext(moment: NotifyMoment, facts: NotifyFacts): Record<string, string> {
  const stage = moment === "ETAPA" ? `${facts.etapa ?? "etapa"} concluída (${facts.progresso ?? "—"})`
    : moment === "VALIDADA" ? "encomenda validada, a aguardar pagamento"
    : moment === "PAGAMENTO" ? "pagamento validado, produção a começar" : moment === "PRONTA" ? "encomenda pronta" : "encomenda entregue";
  return {
    business: "luena",
    customer_name: facts.nome,
    order_code: facts.codigo,
    stage,
    tracking_link: facts.link,
    outbound_reason: `aviso_${moment.toLowerCase()}`,
    next_step: NEXT_STEP[moment],
    ...(facts.valor ? { paid_value: facts.valor } : {}),
  };
}

/** O cliente pediu para não receber mais mensagens? (texto curto, só o pedido) */
export function isStopRequest(text: string): boolean {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (!t || t.split(" ").length > 8) return false;
  return /^(stop|parar|pare|para|sair|cancelar|unsubscribe)( (avisos|mensagens|notificacoes|por favor|pf))*$/.test(t)
    || /\b(nao (quero|desejo) (receber|mais)|parem de (enviar|mandar)|deixem de (enviar|mandar)|remover (o )?(meu )?numero)\b/.test(t);
}

export type NotifyState = "enviado" | "entregue" | "lido" | "respondido" | "falhado";
type NotifyEntry = { kind: string; at: string; ok: boolean; state?: NotifyState | null; error?: string | null; conversation_id?: string | null; template?: string | null };

/** Estado do aviso a partir da conversa ElevenLabs (metadata.whatsapp.opening_message). */
export function waState(conv: any): NotifyState | null {
  const om = conv?.metadata?.whatsapp?.opening_message;
  if (conv?.status === "failed" || om?.failed_at_unix || om?.error) return "falhado";
  if (!om) return null;
  if (om.replied_at_unix) return "respondido";
  if (om.read_at_unix) return "lido";
  if (om.delivered_at_unix) return "entregue";
  if (om.sent_at_unix) return "enviado";
  return null;
}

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

/** Nome que não serve para tratar o cliente: vazio, «Cliente», «Teste», «Sr.»… */
export function isGenericName(n: string | null | undefined): boolean {
  const t = (n ?? "").trim();
  if (!t) return true;
  const first = t.split(/\s+/)[0].replace(/[.,]/g, "").toLowerCase();
  return ["cliente", "client", "customer", "teste", "test", "sr", "sra", "senhor", "senhora", "anonimo", "anónimo", "desconhecido"].includes(first)
    || /\bteste\b/i.test(t);
}

type OrderLike = { id: number; code: string; customer_ref: string | null; customer_id?: string | null; notifications?: unknown[] | null };

/** Se o nome da encomenda for genérico, usa o nome do cliente no CRM (por id ou telefone); senão «cliente». */
async function realFirstName(supa: SupabaseClient, order: OrderLike, given: string): Promise<string> {
  if (!isGenericName(given)) return given;
  const q = supa.from("crm_customers").select("name");
  const { data } = order.customer_id ? await q.eq("id", order.customer_id).maybeSingle()
    : order.customer_ref ? await q.eq("phone", order.customer_ref).maybeSingle() : { data: null };
  return data?.name && !isGenericName(data.name) ? firstName(data.name) : "cliente";
}

/**
 * Envia (ou não) um aviso ao cliente e regista o resultado em orders.notifications com a chave `kind`.
 * Nunca lança: um aviso falhado não pode travar a produção. Sem retries.
 */
export async function notifyCustomer(
  supa: SupabaseClient, order: OrderLike, moment: NotifyMoment, kind: string, facts: NotifyFacts,
  opts: { throttleStage?: boolean } = {},
): Promise<WaResult & { skipped?: string }> {
  try {
    const { data: fresh } = await supa.from("orders").select("notifications").eq("id", order.id).maybeSingle();
    const list = ((fresh?.notifications ?? order.notifications ?? []) as unknown[]);
    if (alreadySent(list, kind)) return { ok: true, skipped: "já enviado" };

    facts = { ...facts, nome: await realFirstName(supa, order, facts.nome) };
    let r: WaResult & { skipped?: string };
    const template = process.env[`WHATSAPP_TEMPLATE_${moment}`] || null;
    const g = gate(order.customer_ref);
    const params = paramsFor(moment, facts);
    if (!g.ok) r = { ok: false, error: g.reason, skipped: g.reason };
    else if (!template) r = { ok: false, error: "modelo_inactivo", skipped: "modelo_inactivo" };
    else if (await optedOut(supa, g.user)) r = { ok: false, error: "opt_out", skipped: "opt_out" };
    else if (opts.throttleStage && stageTooSoon(list)) r = { ok: false, error: "agrupado no aviso seguinte", skipped: "agrupado" };
    else if (!params) r = { ok: false, error: `WHATSAPP_TEMPLATE_${moment}_PARAMS inválido ou valor em falta` };
    else r = await sendTemplate(g.user, `WHATSAPP_TEMPLATE_${moment}`, params, agentContext(moment, facts));

    const entry: NotifyEntry = {
      kind, at: new Date().toISOString(), ok: r.ok, state: r.ok ? "enviado" : r.skipped ? null : "falhado",
      error: r.error ?? null, conversation_id: r.conversation_id ?? null, template,
    };
    await supa.from("orders").update({ notifications: [...list, entry] }).eq("id", order.id);
    order.notifications = [...list, entry];
    // Só falhas a sério (os «saltados» de propósito — modo test, opt-out, modelo inactivo, agrupado — não contam).
    if (!r.ok && !r.skipped) logError("whatsapp cliente", `${template ?? moment} → falhado: ${r.error ?? "sem motivo"}`.slice(0, 400), { encomenda: order.code, aviso: kind });
    return r;
  } catch (e) {
    console.error("aviso ao cliente:", e instanceof Error ? e.message : e);
    return { ok: false, error: "erro interno" };
  }
}

async function optedOut(supa: SupabaseClient, user: string): Promise<boolean> {
  const { data } = await supa.from("wa_opt_outs").select("wa_user").eq("wa_user", user.replace(/\D/g, "") || user).maybeSingle();
  return !!data;
}

/** Regista o pedido do cliente para parar (idempotente). */
export async function recordOptOut(supa: SupabaseClient, waUser: string, source: string, note?: string) {
  const id = waUser.replace(/\D/g, "") || waUser;
  await supa.from("wa_opt_outs").upsert({ wa_user: id, source, note: note?.slice(0, 300) ?? null }, { onConflict: "wa_user", ignoreDuplicates: true });
}

/**
 * Actualiza o estado (entregue/lido/respondido/falhado) dos avisos dos últimos 7 dias, lendo a conversa na ElevenLabs.
 * Chamado pela sincronização periódica. Devolve quantos avisos mudaram.
 */
export async function refreshNotifyStates(supa: SupabaseClient, elKey: string, max = 20): Promise<number> {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const { data: orders } = await supa.from("orders").select("id, notifications").gte("updated_at", since).limit(200);
  let changed = 0, calls = 0;
  for (const o of orders ?? []) {
    const list = (o.notifications ?? []) as NotifyEntry[];
    let dirty = false;
    for (const e of list) {
      if (!e?.conversation_id || e.state === "respondido" || e.state === "falhado" || calls >= max) continue;
      calls++;
      const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(e.conversation_id)}`,
        { headers: { "xi-api-key": elKey }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!r?.ok) continue;
      const s = waState(await r.json().catch(() => null));
      if (s && s !== e.state) { e.state = s; dirty = true; changed++; }
    }
    if (dirty) await supa.from("orders").update({ notifications: list }).eq("id", o.id);
  }
  return changed;
}

/** Texto curto para o Telegram da equipa: o que aconteceu com o aviso ao cliente. */
export function notifyLine(r: { ok: boolean; error?: string; skipped?: string }): string {
  if (r.ok) return r.skipped === "já enviado" ? "📲 Cliente já tinha sido avisado." : "📲 Cliente avisado no WhatsApp ✅";
  if (r.skipped === "desligado" || r.skipped === "modelo_inactivo") return "";
  if (r.skipped === "agrupado") return "📲 Aviso ao cliente agrupado no próximo (etapas seguidas).";
  if (r.skipped === "bloqueado_teste") return "📲 Avisos em modo de teste: este cliente não foi avisado.";
  if (r.skipped === "opt_out") return "📲 O cliente pediu para não receber avisos no WhatsApp.";
  return `📲 Cliente NÃO avisado (${r.error ?? "erro"}).`;
}
