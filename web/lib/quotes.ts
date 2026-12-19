// Orçamentos relatados pelos consultores depois da chamada (Telegram).
// Regras puras: campos em falta, quem torna o preço oficial, transições, validade, perguntas guiadas e botões.
// Desenho: docs/superpowers/specs/2026-12-16-relato-chamada-design.md
import { kzFmt } from "./payments.ts";
import { kzDuasFormas } from "./kz-extenso.ts";

export type QuoteStatus = "rascunho" | "por_aprovar" | "oficial" | "enviado" | "aceite" | "recusado" | "expirado" | "perdido" | "cancelado";
export type Resultado = "ganho" | "perdido" | "pendente";

export type Quote = {
  id: number; escalation_id: number | null; customer_id: string | null; customer_ref: string | null; customer_name: string | null;
  deal_id: string | null; order_id: number | null; status: QuoteStatus; resultado: Resultado | null;
  product: string | null; category: string | null; technique: string | null; fabric: string | null;
  quantity: number | null; unit_kz: number | null; total_kz: number | null; deadline_text: string | null; due_date: string | null;
  urgent: boolean | null; next_step: string | null; note: string | null; lost_reason: string | null; raw_text: string | null;
  source: "voz" | "texto" | "perguntas" | null; ask_field: string | null; reported_by: string | null; reported_chat: number | null;
  approved_by: string | null; approved_at: string | null; valid_until: string | null; sent_at: string | null; wa_result: unknown; consultant_requested_at?: string | null; consultant_escalation_id?: number | null;
  accepted_at: string | null; tg_messages: { chat_id: number; message_id: number }[]; created_at: string; updated_at: string;
  items?: QuoteItem[]; discount_kz?: number | null; wants_proforma?: boolean; voice_file_ids?: string[]; new_customer?: boolean;
  revises_quote_id?: number | null;
};

/** Linha do orçamento (várias peças no mesmo pedido). */
export type QuoteItem = { descricao: string; quantidade: number; preco_unitario_kz: number };

/** Soma das linhas (sem desconto). */
export const itemsSubtotal = (items: QuoteItem[] | null | undefined) =>
  (items ?? []).reduce((s, i) => s + Number(i.quantidade) * Number(i.preco_unitario_kz), 0);

/** Linhas para documentos: as do orçamento ou, sem elas, uma linha com produto/quantidade/preço. */
export function quoteLines(q: Pick<Quote, "product" | "quantity" | "unit_kz" | "total_kz"> & { items?: QuoteItem[] | null; discount_kz?: number | null }): QuoteItem[] {
  if (q.items?.length) return q.items;
  const qty = q.quantity ?? 1;
  const total = Number(q.total_kz ?? 0) + Number(q.discount_kz ?? 0);
  const unit = q.unit_kz != null && Number(q.unit_kz) * qty === total ? Number(q.unit_kz) : total / qty;
  return [{ descricao: q.product ?? "Pedido", quantidade: qty, preco_unitario_kz: unit }];
}

export const QUOTE_VALID_DAYS = 7;
export const HIGH_VALUE_KZ = 1_000_000;
export const ELISIO_CHAT = 7390413873;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type QuoteField = "resultado" | "product" | "quantity" | "total_kz" | "deadline_text" | "next_step";

/** Campos obrigatórios em falta. Perdido só precisa do resultado. */
export function missingFields(q: Partial<Quote>): QuoteField[] {
  if (!q.resultado) return ["resultado"];
  if (q.resultado === "perdido") return [];
  const out: QuoteField[] = [];
  if (!q.product) out.push("product");
  if (!q.quantity) out.push("quantity");
  if (q.total_kz == null) out.push("total_kz");
  return out;
}

/** Quem confirma decide se o preço fica oficial, vai para aprovação ou precisa do Elísio (≥ 1 milhão). */
export function officialDecision(q: Pick<Quote, "total_kz">, actor: { chat: number; can_price: boolean }): "oficial" | "por_aprovar" | "so_elisio" {
  const total = Number(q.total_kz ?? 0);
  if (total >= HIGH_VALUE_KZ && actor.chat !== ELISIO_CHAT) return "so_elisio";
  return actor.can_price ? "oficial" : "por_aprovar";
}

/** Quem recebe o pedido de aprovação: ≥ 1 milhão só o Elísio; senão todos os autorizados. */
export function approvalAudience(total: number | null, recipients: { chat_id: number; can_price: boolean }[]): number[] {
  if (Number(total ?? 0) >= HIGH_VALUE_KZ) return [ELISIO_CHAT];
  return recipients.filter((r) => r.can_price).map((r) => Number(r.chat_id));
}

const TRANSITIONS: Record<QuoteStatus, QuoteStatus[]> = {
  rascunho: ["por_aprovar", "oficial", "perdido", "cancelado"],
  por_aprovar: ["oficial", "rascunho"],
  oficial: ["enviado", "aceite", "recusado", "expirado"],
  enviado: ["aceite", "recusado", "expirado"],
  aceite: [], recusado: [], expirado: [], perdido: [], cancelado: [],
};
export const canTransition = (from: QuoteStatus, to: QuoteStatus) => TRANSITIONS[from]?.includes(to) ?? false;

/** Data (YYYY-MM-DD, Luanda = UTC+1) até à qual o orçamento vale. */
export function validUntil(now: Date, days = QUOTE_VALID_DAYS): string {
  const d = new Date(now.getTime() + 3_600_000);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const ddmmyyyy = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "—");

export const FIELD_LABEL: Record<QuoteField, string> = {
  resultado: "Resultado", product: "Produto", quantity: "Quantidade", total_kz: "Preço total", deadline_text: "Prazo", next_step: "Próximo passo",
};
export const GUIDED_ORDER: readonly QuoteField[] = ["resultado", "product", "quantity", "total_kz", "deadline_text", "next_step"];
const OPTIONAL: QuoteField[] = ["deadline_text", "next_step"];

type Btn = { text: string; callback_data: string };
/** Próxima pergunta do modo guiado (ou dos campos em falta). `asked` = opcionais já perguntados/saltados. */
export function nextQuestion(q: Partial<Quote> & { id?: number }, asked: string[] = []): { field: QuoteField; text: string; buttons?: Btn[][] } | null {
  const id = q.id ?? 0;
  const missing = missingFields(q);
  const order = q.resultado === "perdido" ? [] : GUIDED_ORDER;
  const field = missing[0] ?? order.find((f) => OPTIONAL.includes(f) && !asked.includes(f) && !(q as any)[f]) ?? null;
  if (!field) return null;
  const head = `Orçamento #${id} — ${field}`;
  switch (field) {
    case "resultado": return { field, text: `${head}\nComo correu a chamada?`, buttons: [[
      { text: "✅ Ganho", callback_data: `quo:res:${id}:ganho` }, { text: "⏳ Pendente", callback_data: `quo:res:${id}:pendente` }, { text: "❌ Perdido", callback_data: `quo:res:${id}:perdido` }]] };
    case "product": return { field, text: `${head}\nQue produto? (ex.: 50 abadás sublimados, malha fria) — responda a esta mensagem.` };
    case "quantity": return { field, text: `${head}\nQuantas unidades? — responda a esta mensagem só com o número.` };
    case "total_kz": return { field, text: `${head}\nPreço TOTAL combinado em Kz? (ex.: 360000 ou 360 mil) — responda a esta mensagem.` };
    case "deadline_text": return { field, text: `${head}\nPrazo de entrega combinado? — responda a esta mensagem.`, buttons: [[{ text: "Saltar", callback_data: `quo:skip:${id}:deadline_text` }]] };
    case "next_step": return { field, text: `${head}\nPróximo passo ou nota? — responda a esta mensagem.`, buttons: [[{ text: "Saltar", callback_data: `quo:skip:${id}:next_step` }]] };
  }
}

/** Resumo para o Telegram (HTML). */
export function quoteSummary(q: Partial<Quote> & { id: number }): string {
  const res = q.resultado === "ganho" ? "✅ Ganho" : q.resultado === "perdido" ? "❌ Perdido" : q.resultado === "pendente" ? "⏳ Pendente" : "—";
  return [
    `🧾 <b>Orçamento #${q.id}</b>${q.escalation_id ? ` (escalada #${q.escalation_id})` : ""}`,
    `Cliente: ${esc(q.customer_name ?? "—")}${q.customer_ref ? ` (${esc(q.customer_ref)})` : ""}`,
    `Resultado: ${res}`,
    q.product ? `Produto: <b>${esc(q.product)}</b>` : null,
    q.technique || q.fabric ? `Técnica/tecido: ${esc([q.technique, q.fabric].filter(Boolean).join(" · "))}` : null,
    q.quantity && !q.items?.length ? `Quantidade: <b>${q.quantity}</b>` : null,
    ...(q.items?.length ? q.items.map((i) => `• ${esc(i.descricao)}: <b>${i.quantidade}</b> × ${kzDuasFormas(i.preco_unitario_kz)}`) : []),
    q.discount_kz ? `Desconto: ${kzDuasFormas(Number(q.discount_kz))}` : null,
    q.unit_kz != null && !q.items?.length ? `Preço por unidade: <b>${kzDuasFormas(Number(q.unit_kz))}</b>` : null,
    q.total_kz != null ? `Preço total: <b>${kzDuasFormas(Number(q.total_kz))}</b>` : null,
    q.wants_proforma ? "📄 Pediu pró-forma: sai depois do ✅" : null,
    q.revises_quote_id ? `Substitui o Orçamento #${q.revises_quote_id}` : null,
    q.deadline_text ? `Prazo: ${esc(q.deadline_text)}${q.urgent ? " (urgente)" : ""}` : null,
    q.next_step ? `Próximo passo: ${esc(q.next_step)}` : null,
    q.note ? `Nota: ${esc(q.note.slice(0, 400))}` : null,
    q.lost_reason ? `Motivo da perda: ${esc(q.lost_reason)}` : null,
    q.valid_until ? `Válido até: ${ddmmyyyy(q.valid_until)}` : null,
  ].filter(Boolean).join("\n");
}

export type QuoteAction = "ok" | "fix" | "ask" | "apr" | "adj" | "res" | "skip" | "pwt" | "can" | "pf";
export function parseQuoteCallback(data: unknown): { action: QuoteAction; id: number; value?: string } | null {
  if (typeof data !== "string") return null;
  const m = /^quo:(ok|fix|ask|apr|adj|res|skip|pwt|can|pf):(\d{1,12})(?::([a-z_]{1,20}))?$/.exec(data);
  if (!m) return null;
  return m[3] ? { action: m[1] as QuoteAction, id: Number(m[2]), value: m[3] } : { action: m[1] as QuoteAction, id: Number(m[2]) };
}

export const confirmKeyboard = (id: number) => ({ inline_keyboard: [[
  { text: "✅ Confirmar", callback_data: `quo:ok:${id}` }, { text: "✏️ Corrigir", callback_data: `quo:fix:${id}` }, { text: "❌ Cancelar", callback_data: `quo:can:${id}` }]] });
export const approvalKeyboard = (id: number) => ({ inline_keyboard: [[{ text: "✅ Aprovar preço", callback_data: `quo:apr:${id}` }, { text: "✏️ Ajustar", callback_data: `quo:adj:${id}` }]] });

/** Escalada: só se relata depois de «Eu trato». */
export function reportGate(escStatus: string | null | undefined): "ok" | "assumir_primeiro" | "ja_resolvida" | "nao_encontrada" {
  if (escStatus === "em_contacto") return "ok";
  if (escStatus === "aberta") return "assumir_primeiro";
  if (escStatus === "resolvida") return "ja_resolvida";
  return "nao_encontrada";
}

/** A que se refere a mensagem a que o consultor respondeu (texto da mensagem original do bot). */
export function replyTarget(replyText: string | null | undefined):
  { kind: "escalation"; id: number } | { kind: "quote"; id: number; field?: string } | null {
  const t = String(replyText ?? "");
  const q = /Orçamento #(\d{1,12})(?: — ([a-z_]{1,20}))?/.exec(t);
  if (q) return q[2] ? { kind: "quote", id: Number(q[1]), field: q[2] } : { kind: "quote", id: Number(q[1]) };
  const e = /(?:Cliente precisa de um consultor|Escalada) #(\d{1,12})/.exec(t);
  if (e) return { kind: "escalation", id: Number(e[1]) };
  return null;
}

/** Comprovativo reencaminhado: em resposta a uma mensagem de orçamento ou da encomenda criada no aceite. */
export function proofReplyTarget(replyText: string | null | undefined): { kind: "order"; code: string } | { kind: "quote"; id: number } | null {
  const t = String(replyText ?? "");
  const o = /\b(LD-[A-Z0-9]{6})\b/.exec(t);
  if (o && /Orçamento #\d+/.test(t)) return { kind: "order", code: o[1] };
  const q = /Orçamento #(\d{1,12})/.exec(t);
  return q ? { kind: "quote", id: Number(q[1]) } : null;
}

/** O cliente aceitou: cria encomenda, já aceite, expirado ou indisponível. `today` = YYYY-MM-DD (Luanda). */
export function acceptDecision(q: Pick<Quote, "status" | "valid_until" | "order_id">, today: string): "criar" | "ja_aceite" | "expirado" | "indisponivel" {
  if (q.order_id || q.status === "aceite") return "ja_aceite";
  if (q.status === "expirado") return "expirado";
  if (q.status !== "oficial" && q.status !== "enviado") return "indisponivel";
  if (q.valid_until && q.valid_until < today) return "expirado";
  return "criar";
}

/** Parâmetros do modelo luena_proposta_orcamento: nome, produto, quantidade, valor (sem «Kz»), prazo, válido até. */
export function quoteParams(q: Pick<Quote, "customer_name" | "product" | "quantity" | "total_kz" | "deadline_text" | "valid_until">): string[] {
  const nome = (q.customer_name ?? "").trim().split(/\s+/)[0] || "cliente";
  return [nome, q.product ?? "—", String(q.quantity ?? "—"), kzFmt(q.total_kz).replace(/ Kz$/, ""), q.deadline_text || "a combinar", ddmmyyyy(q.valid_until)];
}

/** Idempotência: não reenviar se já foi enviada, nem repetir sozinho depois de uma falha (verificar primeiro). */
export function quoteSendBlock(q: Pick<Quote, "status" | "sent_at" | "wa_result">): "ja_enviado" | "falha_anterior" | null {
  if (q.sent_at || q.status === "enviado") return "ja_enviado";
  const w = (q.wa_result ?? null) as { ok?: boolean; skipped?: string; error?: string } | null;
  if (w && !w.ok && !w.skipped && w.error) return "falha_anterior";
  return null;
}

export type QuoteNotifyMode = "off" | "test" | "live";
export function quoteNotifyMode(env: Record<string, string | undefined> = process.env): QuoteNotifyMode {
  const v = (env.WHATSAPP_QUOTE_NOTIFY ?? "").trim().toLowerCase();
  return v === "live" || v === "test" ? v : "off";
}
