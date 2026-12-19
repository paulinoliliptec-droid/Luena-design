// Depois da chamada: relato/comprovativo enviados sem responder à mensagem, mensagem pronta para o cliente
// aceitar no WhatsApp, e lembretes (relato esquecido, comprovativo esquecido).
import type { Quote } from "./quotes.ts";

const HOUR = 3_600_000;
const kz = (n: number | null | undefined) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const ddmm = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const luenaWhatsApp = () => (process.env.LUENA_WHATSAPP ?? "244944692292").replace(/\D/g, "");

/** Abre o WhatsApp da Luena com «Aceito o orçamento n.º X» já escrito: o agente regista o aceite. */
export function acceptLink(quoteId: number, number = luenaWhatsApp()): string {
  return `https://wa.me/${number}?text=${encodeURIComponent(`Olá! Aceito o orçamento n.º ${quoteId} da Luena Design.`)}`;
}

/** Texto que o consultor reencaminha ao cliente (copiar/colar ou reencaminhar). */
export function forwardText(q: Pick<Quote, "id" | "customer_name" | "product" | "quantity" | "total_kz" | "valid_until" | "deadline_text">, number = luenaWhatsApp()): string {
  const first = (q.customer_name ?? "").split(/[\s-]+/)[0];
  return [
    `Olá${first ? ` ${first}` : ""}! Segue o orçamento da Luena Design (n.º ${q.id}):`,
    `• ${q.product ?? "Pedido"}${q.quantity ? ` — ${q.quantity} un.` : ""}`,
    `• Total: ${kz(q.total_kz)}`,
    q.deadline_text ? `• Prazo: ${q.deadline_text}` : null,
    `• Válido até ${ddmm(q.valid_until)}`,
    ``,
    `Para aceitar, toque aqui e envie a mensagem: ${acceptLink(q.id, number)}`,
  ].filter((l) => l !== null).join("\n");
}

/** pick:rel:<pendente>:<escalada> (relato) · pick:prf:<pendente>:<orçamento> (comprovativo) ·
 *  pick:dir:<pendente>:<n.º do candidato | 99 = cliente novo | 0 = cancelar> (preço dito directamente pelo administrador) */
export function parsePickCallback(data: unknown): { kind: "rel" | "prf" | "dir"; pending: number; target: number } | null {
  if (typeof data !== "string") return null;
  const m = /^pick:(rel|prf|dir):(\d{1,12}):(\d{1,12})$/.exec(data);
  return m ? { kind: m[1] as "rel" | "prf" | "dir", pending: Number(m[2]), target: Number(m[3]) } : null;
}

export const NEW_CUSTOMER = 99;
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Palavras do nome que servem para procurar (≥ 3 letras, sem «da/de/dos»). */
export function nameTokens(name: string): string[] {
  return [...new Set(name.split(/[^\p{L}]+/u).filter((t) => t.length >= 3 && !/^d[aeo]s?$/i.test(t)))].slice(0, 4);
}

/**
 * Ordena candidatos do CRM: primeiro os que têm todas as palavras do nome; se houver algum assim, só esses.
 * Nunca escolhe sozinho: quem decide é o administrador, nos botões.
 */
export function rankCustomers<T extends { name: string | null }>(name: string, rows: T[], max = 6): T[] {
  const toks = nameTokens(name).map(fold);
  if (!toks.length) return [];
  const scored = rows.map((r) => ({ r, n: toks.filter((t) => fold(r.name ?? "").includes(t)).length })).filter((x) => x.n > 0);
  const full = scored.filter((x) => x.n === toks.length);
  return (full.length ? full : scored.sort((a, b) => b.n - a.n)).slice(0, max).map((x) => x.r);
}

/** Telefone só com os últimos 3 dígitos à vista (o botão aparece no Telegram de quem escolhe). */
export const maskPhone = (p: string | null | undefined) => (p ? `…${p.replace(/\D/g, "").slice(-3)}` : "sem telefone");

/** Relato esquecido: 3 h depois do «Eu trato» (ou do último lembrete/«ainda não consegui falar»). */
export function reportReminderDue(e: { status: string; taken_at: string | null; reminded_at: string | null }, now = new Date()): boolean {
  if (e.status !== "em_contacto" || !e.taken_at) return false;
  const since = new Date(e.reminded_at ?? e.taken_at).getTime();
  return now.getTime() - since >= 3 * HOUR;
}

/** Comprovativo esquecido: encomenda aceite há 2 dias e ainda a aguardar pagamento (repete de 2 em 2 dias). */
export function payReminderDue(q: { status: string; accepted_at: string | null; pay_reminded_at: string | null }, orderStatus: string | null, now = new Date()): boolean {
  if (q.status !== "aceite" || !q.accepted_at || orderStatus !== "aguarda_pagamento") return false;
  const since = new Date(q.pay_reminded_at ?? q.accepted_at).getTime();
  return now.getTime() - since >= 48 * HOUR;
}

/** Secção da lista das 8h: quem assumiu um cliente e ainda não relatou a chamada. */
export function pendingReportsText(rows: { id: number; customer_name: string | null; taken_by: string | null; taken_at: string | null }[]): string | null {
  if (!rows.length) return null;
  const lines = rows.slice(0, 20).map((r) => `• <b>#${r.id} ${esc(r.customer_name ?? "Cliente")}</b> — com ${esc((r.taken_by ?? "?").replace(/ \(Telegram\)$/, ""))} desde ${ddmm(r.taken_at)}`);
  return `📞 <b>Chamadas por relatar (${rows.length})</b>\nAssumidas («Eu trato») mas sem relato. Respondam à escalada com uma nota de voz.\n${lines.join("\n")}`;
}
