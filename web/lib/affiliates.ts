// Programa de afiliados (spec Luena, funcionalidade C).
// Regras decididas pelo Garcia (19/12/2026): 1 % (configurável) sobre o valor ANTES do desconto, em TODAS as
// compras do cliente trazido, sem janela por enquanto, pago em 5 dias úteis por transferência; IBAN e número
// Multicaixa Express pedidos no registo. Tudo começa desligado (app_settings «afiliados».enabled = false).
// Nenhuma mensagem sai sem modelo Meta configurado; durante testes, só para AFFILIATE_WA_TEST_ALLOWLIST.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addWorkingDays } from "./production.ts";

export const TERMS_VERSION = "2026-12-19";

export type AffiliateSettings = {
  enabled: boolean;
  rate_pct: number;
  base: "antes_do_desconto" | "pago";
  pay_within_working_days: number;
  hold_days: number;
  attribution_window_days: number | null;
  min_payout_kz: number | null;
  notify_proforma: boolean;
};

export const DEFAULT_SETTINGS: AffiliateSettings = {
  enabled: false, rate_pct: 1, base: "antes_do_desconto", pay_within_working_days: 5, hold_days: 0,
  attribution_window_days: null, min_payout_kz: null, notify_proforma: false,
};

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export function parseSettings(raw: unknown): AffiliateSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    rate_pct: Math.min(100, num(r.rate_pct, DEFAULT_SETTINGS.rate_pct)),
    base: r.base === "pago" ? "pago" : "antes_do_desconto",
    pay_within_working_days: Math.round(num(r.pay_within_working_days, DEFAULT_SETTINGS.pay_within_working_days)),
    hold_days: Math.round(num(r.hold_days, 0)),
    attribution_window_days: numOrNull(r.attribution_window_days),
    min_payout_kz: numOrNull(r.min_payout_kz),
    notify_proforma: r.notify_proforma === true,
  };
}

export async function loadSettings(supa: SupabaseClient): Promise<AffiliateSettings> {
  const { data } = await supa.from("app_settings").select("value").eq("key", "afiliados").maybeSingle();
  return parseSettings(data?.value);
}

// ---------- Regras puras (testadas em affiliates.test.ts) ----------

/** Código do afiliado: LUE- + 4 dígitos. */
export function newCode(rand: (max: number) => number = randomInt): string {
  return `LUE-${String(rand(10000)).padStart(4, "0")}`;
}

export function normalizeCode(v: unknown): string | null {
  const m = /^\s*LUE[-\s]?(\d{4})\s*$/i.exec(String(v ?? ""));
  return m ? `LUE-${m[1]}` : null;
}

/** Procura o código na primeira mensagem do cliente (texto pré-preenchido do link). */
export function codeInMessage(text: string | null | undefined): string | null {
  const m = /\bLUE[-\s]?(\d{4})\b/i.exec(text ?? "");
  return m ? `LUE-${m[1]}` : null;
}

/** Número angolano só com dígitos, com 244. Aceita 9 dígitos, +244, 00244. */
export function normalizePhone(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 9 && d.startsWith("9")) d = `244${d}`;
  return /^2449\d{8}$/.test(d) ? d : null;
}

export function validEmail(v: unknown): string | null {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[a-z]{2,}$/.test(s) ? s : null;
}

/** IBAN angolano: AO06 + 21 dígitos. Guarda só os caracteres, sem espaços. */
export function normalizeIban(v: unknown): string | null {
  const s = String(v ?? "").replace(/\s/g, "").toUpperCase();
  return /^AO06\d{21}$/.test(s) ? s : null;
}

/** O afiliado vê só o primeiro nome e a inicial do apelido. */
export function maskName(name: string | null | undefined): string {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Cliente";
  const first = parts[0][0].toUpperCase() + parts[0].slice(1).toLowerCase();
  return parts.length > 1 ? `${first} ${parts[parts.length - 1][0].toUpperCase()}.` : first;
}

/**
 * Base antes do desconto: se o pagamento corresponde a um orçamento com desconto, a base cresce na mesma
 * proporção (pagamento parcial → base proporcional). Sem desconto conhecido, a base é o valor pago.
 */
export function commissionFor(paidKz: number, ratePct: number, quote?: { total_kz: number | null; discount_kz: number | null } | null, base: AffiliateSettings["base"] = "antes_do_desconto") {
  const paid = Math.max(0, Number(paidKz) || 0);
  const total = Number(quote?.total_kz) || 0, disc = Number(quote?.discount_kz) || 0;
  const baseKz = base === "antes_do_desconto" && total > 0 && disc > 0 ? Math.round(paid * (total + disc) / total) : Math.round(paid);
  const amount = Math.round(baseKz * ratePct) / 100;
  return { base_kz: baseKz, amount_kz: Math.round(amount) };
}

/** Auto-indicação: o cliente tem o número do próprio afiliado. */
export function isSelfReferral(customerPhone: string | null | undefined, affiliatePhone: string): boolean {
  const c = normalizePhone(customerPhone);
  return !!c && c === normalizePhone(affiliatePhone);
}

/** Cliente que já existia antes desta conversa não conta (margem de 10 minutos para a criação na mesma ingestão). */
export function isPreExisting(customerCreatedAt: string, conversationStartedAt: string | null): boolean {
  if (!conversationStartedAt) return false;
  return new Date(customerCreatedAt).getTime() < new Date(conversationStartedAt).getTime() - 10 * 60_000;
}

export function withinWindow(linkedAt: string, paidAt: string, windowDays: number | null): boolean {
  if (windowDays == null) return true;
  return new Date(paidAt).getTime() - new Date(linkedAt).getTime() <= windowDays * 86_400_000;
}

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const newPhoneCode = () => String(randomInt(1_000_000)).padStart(6, "0");

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const kz = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} Kz`;

// ---------- Mensagens ao afiliado (só por modelo Meta; nunca texto livre) ----------

export const TEMPLATES = {
  codigo: "WHATSAPP_TEMPLATE_AFILIADO_CODIGO",          // {{1}} código de 6 dígitos
  boas_vindas: "WHATSAPP_TEMPLATE_AFILIADO_BOAS_VINDAS", // {{1}} nome, {{2}} código LUE, {{3}} link
  cliente: "WHATSAPP_TEMPLATE_AFILIADO_CLIENTE",        // {{1}} nome reduzido do cliente
  comissao: "WHATSAPP_TEMPLATE_AFILIADO_COMISSAO",      // {{1}} valor da comissão, {{2}} valor base
  paga: "WHATSAPP_TEMPLATE_AFILIADO_PAGA",              // {{1}} valor pago
} as const;

/** Durante os testes só se envia para números da lista. Sem lista, envia a todos (só depois do «ok» do Garcia). */
export function mayMessage(phone: string, env: Record<string, string | undefined> = process.env): boolean {
  const list = (env.AFFILIATE_WA_TEST_ALLOWLIST ?? "").split(",").map((s) => normalizePhone(s)).filter(Boolean);
  if (env.AFFILIATE_WA_LIVE === "1") return true;
  return list.includes(normalizePhone(phone));
}

export async function notifyAffiliate(supa: SupabaseClient, aff: { id: number; phone: string }, kind: keyof typeof TEMPLATES, params: string[]): Promise<string> {
  let result: string;
  if (!mayMessage(aff.phone)) result = "não enviado: número fora da lista de testes";
  else {
    const { sendTemplate } = await import("./whatsapp.ts");
    const r = await sendTemplate(aff.phone, TEMPLATES[kind], params);
    result = r.ok ? "enviado" : `não enviado: ${r.error}`;
  }
  await supa.from("audit_logs").insert({ actor: "afiliados", action: `affiliate.notify.${kind}`, target: String(aff.id), details: { result } });
  return result;
}

// ---------- Operações na base de dados ----------

type Aff = { id: number; code: string; name: string; phone: string; status: string; rate_pct: number | null };

export async function findByCode(supa: SupabaseClient, code: string): Promise<Aff | null> {
  const c = normalizeCode(code);
  if (!c) return null;
  const { data } = await supa.from("affiliates").select("id, code, name, phone, status, rate_pct").eq("code", c).maybeSingle();
  return (data as Aff) ?? null;
}

/** Liga o cliente ao afiliado quando a primeira mensagem traz o código. Devolve o motivo quando não liga. */
export async function attributeFromConversation(supa: SupabaseClient, input: {
  customerId: string; customerPhone: string | null; customerName: string | null; firstMessage: string; startedAt: string | null; conversationId: string | null;
}): Promise<{ linked: boolean; reason: string }> {
  const settings = await loadSettings(supa);
  if (!settings.enabled) return { linked: false, reason: "programa desligado" };
  const code = codeInMessage(input.firstMessage);
  if (!code) return { linked: false, reason: "sem código" };
  const aff = await findByCode(supa, code);
  if (!aff || aff.status !== "activo") return { linked: false, reason: "afiliado inexistente ou inactivo" };
  if (isSelfReferral(input.customerPhone, aff.phone)) {
    await supa.from("audit_logs").insert({ actor: "afiliados", action: "affiliate.self_referral", target: String(aff.id), details: { customer_id: input.customerId } });
    return { linked: false, reason: "auto-indicação" };
  }
  const { data: existing } = await supa.from("affiliate_customers").select("id").eq("customer_id", input.customerId).eq("status", "ligado").maybeSingle();
  if (existing) return { linked: false, reason: "cliente já ligado a um afiliado" };
  const { data: cust } = await supa.from("crm_customers").select("created_at").eq("id", input.customerId).maybeSingle();
  if (cust && isPreExisting(cust.created_at, input.startedAt)) return { linked: false, reason: "cliente já existia" };
  const { error } = await supa.from("affiliate_customers").insert({ affiliate_id: aff.id, customer_id: input.customerId, source: "codigo", status: "ligado", el_conversation_id: input.conversationId });
  if (error) return { linked: false, reason: error.code === "23505" ? "cliente já ligado a um afiliado" : error.message };
  await supa.from("crm_activities").insert({ customer_id: input.customerId, kind: "sistema", body: `Cliente trazido pelo afiliado ${aff.code} (${aff.name}).` });
  await notifyAffiliate(supa, aff, "cliente", [maskName(input.customerName)]);
  return { linked: true, reason: aff.code };
}

/** Depois de um pagamento validado: cria a comissão (idempotente pelo comprovativo). */
export async function commissionFromProof(supa: SupabaseClient, proof: { id: number; customer_id: string | null; amount_kz: number | null; reviewed_at?: string | null }, orderId: number | null): Promise<{ created: boolean; reason: string; amount_kz?: number }> {
  const settings = await loadSettings(supa);
  if (!settings.enabled) return { created: false, reason: "programa desligado" };
  if (!proof.customer_id || !proof.amount_kz) return { created: false, reason: "sem cliente ou valor" };
  const { data: link } = await supa.from("affiliate_customers").select("affiliate_id, created_at").eq("customer_id", proof.customer_id).eq("status", "ligado").maybeSingle();
  if (!link) return { created: false, reason: "cliente sem afiliado" };
  const paidAt = proof.reviewed_at ?? new Date().toISOString();
  if (!withinWindow(link.created_at, paidAt, settings.attribution_window_days)) return { created: false, reason: "fora da janela" };
  const { data: aff } = await supa.from("affiliates").select("id, code, name, phone, status, rate_pct").eq("id", link.affiliate_id).maybeSingle();
  if (!aff || aff.status !== "activo") return { created: false, reason: "afiliado inactivo" };

  // Orçamento com desconto ligado à encomenda (ou o último aceite do cliente) → base antes do desconto.
  let quote: { total_kz: number | null; discount_kz: number | null } | null = null;
  if (orderId) quote = (await supa.from("quotes").select("total_kz, discount_kz").eq("order_id", orderId).order("id", { ascending: false }).limit(1).maybeSingle()).data;
  if (!quote) quote = (await supa.from("quotes").select("total_kz, discount_kz").eq("customer_id", proof.customer_id).not("accepted_at", "is", null).order("accepted_at", { ascending: false }).limit(1).maybeSingle()).data;

  const rate = aff.rate_pct ?? settings.rate_pct;
  const c = commissionFor(Number(proof.amount_kz), rate, quote, settings.base);
  const now = new Date();
  const available = settings.hold_days > 0 ? new Date(now.getTime() + settings.hold_days * 86_400_000) : now;
  const { data: hol } = await supa.from("company_holidays").select("day");
  const holidays = new Set((hol ?? []).map((h: { day: string }) => String(h.day).slice(0, 10)));
  const payBy = addWorkingDays(available.toISOString().slice(0, 10), settings.pay_within_working_days, holidays);
  const { error } = await supa.from("affiliate_commissions").insert({
    affiliate_id: aff.id, customer_id: proof.customer_id, proof_id: proof.id, order_id: orderId,
    paid_kz: Number(proof.amount_kz), base_kz: c.base_kz, rate_pct: rate, amount_kz: c.amount_kz,
    status: settings.hold_days > 0 ? "pendente" : "disponivel", available_at: available.toISOString(), pay_by: payBy,
  });
  if (error) return { created: false, reason: error.code === "23505" ? "já existia" : error.message };
  await notifyAffiliate(supa, aff, "comissao", [kz(c.amount_kz), kz(c.base_kz)]);
  // Aviso a quem trata dos pagamentos no Telegram.
  await notifyStaff(supa, `🤝 <b>Comissão de afiliado</b>\n${escHtml(aff.name)} (${aff.code}): <b>${kz(c.amount_kz)}</b> (${rate} % de ${kz(c.base_kz)}).\nPagar por transferência até ${payBy.split("-").reverse().join("/")}. Ver no portal: Vendas → Afiliados.`);
  return { created: true, reason: aff.code, amount_kz: c.amount_kz };
}

const escHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Aviso no Telegram a quem trata dos pagamentos (destinatários aprovados com notify_payments). */
export async function notifyStaff(supa: SupabaseClient, text: string): Promise<number> {
  try {
    const { tgCall } = await import("./payments.ts");
    const { data: admins } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
    await Promise.all((admins ?? []).map((a: { chat_id: number }) => tgCall("sendMessage", { chat_id: a.chat_id, text, parse_mode: "HTML" })));
    return admins?.length ?? 0;
  } catch (e) { console.error("afiliados telegram:", e instanceof Error ? e.message : e); return 0; }
}

/** Intervalo mínimo entre dois pedidos de pagamento do mesmo afiliado. */
export const PAYOUT_REQUEST_COOLDOWN_H = 24;

/**
 * O afiliado pode pedir o pagamento já? Precisa de comissões «a pagar», de dados de pagamento e de não ter
 * pedido nas últimas 24 horas. Sem mínimo, salvo se o admin o definir (min_payout_kz).
 */
export function payoutRequestError(i: { availableKz: number; iban: string | null; mcx: string | null; lastRequestedAt: string | null; minPayoutKz: number | null; now?: Date }): string | null {
  const now = i.now ?? new Date();
  if (!(i.availableKz > 0)) return "Ainda não tem comissões a pagar.";
  if (i.minPayoutKz != null && i.availableKz < i.minPayoutKz) return `O valor mínimo para levantar é ${kz(i.minPayoutKz)}.`;
  if (!i.iban && !i.mcx) return "Indique primeiro o IBAN ou o número Multicaixa Express.";
  if (i.lastRequestedAt && now.getTime() - new Date(i.lastRequestedAt).getTime() < PAYOUT_REQUEST_COOLDOWN_H * 3_600_000) return "Já pediu o pagamento. A equipa foi avisada e trata dele em breve.";
  return null;
}

/** Passa a «disponível» as comissões pendentes cujo prazo de retenção já passou (só se hold_days > 0). */
export async function releaseHeld(supa: SupabaseClient, now = new Date()): Promise<number> {
  const { data } = await supa.from("affiliate_commissions").update({ status: "disponivel" }).eq("status", "pendente").lte("available_at", now.toISOString()).select("id");
  return data?.length ?? 0;
}

/** Link mágico do painel (30 dias). Devolve o token em claro uma única vez. */
export async function issuePanelLink(supa: SupabaseClient, affiliateId: number, origin: string): Promise<string> {
  const token = newToken();
  await supa.from("affiliates").update({ panel_token_hash: hashToken(token), panel_token_expires: new Date(Date.now() + 30 * 86_400_000).toISOString(), updated_at: new Date().toISOString() }).eq("id", affiliateId);
  return `${origin}/afiliados/painel/${token}`;
}

export async function affiliateFromPanelToken(supa: SupabaseClient, token: string) {
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return null;
  const { data } = await supa.from("affiliates").select("id, code, name, email, phone, status, iban, mcx_express, rate_pct, panel_token_expires, payout_requested_at").eq("panel_token_hash", hashToken(token)).maybeSingle();
  if (!data || !data.panel_token_expires || new Date(data.panel_token_expires) < new Date()) return null;
  return data;
}
