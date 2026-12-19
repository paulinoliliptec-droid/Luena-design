// Pró-forma da Luena em PDF (spec 18/12, funcionalidade B). Mesmo desenho da pró-forma LilipTech da Sofia (cabeçalho com
// logótipo, dados do emitente, cliente, linhas, totais, pagamento e aviso), aqui com pdf-lib (JavaScript puro: não
// precisa de ficheiros de fontes no Vercel). Não é uma fatura: a fatura sai do software certificado pela AGT (ver invoicing.ts).
//
// Configuração (variáveis de ambiente, nada fixo no código):
//   LUENA_NIF (obrigatório)                  NIF da Luena Design. Sem ele não se emite nenhuma pró-forma.
//   LUENA_LEGAL_NAME                          denominação (por omissão «Luena Design»).
//   LUENA_REGIME_IVA                          menção do regime (por omissão «IVA: não aplicável»; a Luena não tem IVA).
//   LUENA_PROFORMA_VALID_DAYS                 validade em dias (por omissão 15).
//   WHATSAPP_TEMPLATE_PROFORMA (+ _LANG)     modelo Meta luena_proforma_enviada; envio pelo interruptor WHATSAPP_QUOTE_NOTIFY.
import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { randomBytes } from "node:crypto";
import { OFFICIAL_HOLDER, OFFICIAL_IBAN_DIGITS, kzFmt, tgCall } from "./payments.ts";
import { LOGO_LUENA_PNG_B64 } from "./assets/logo-luena-png.ts";
import { kzDigits, kzPorExtenso } from "./kz-extenso.ts";
import { ddmmyyyy, quoteLines, quoteNotifyMode, validUntil, type Quote, type QuoteItem } from "./quotes.ts";
import { isTestCustomer } from "./customer-notify.ts";
import { sendTemplate, waUserId, type WaResult } from "./whatsapp.ts";
import { logError } from "./observe.ts";
import { luandaDate } from "./production.ts";

export const PROFORMA_NOTICE = "Este documento não serve de fatura.";

export type Company = {
  name: string; nif: string; address: string; phone: string; email: string; site: string;
  bank: string; holder: string; iban: string; regime: string; validDays: number;
};

/** IBAN angolano completo a partir dos 21 dígitos da conta: AO06 0040 0000 6111 5727 1014 9. */
export const formatIbanAO = (digits: string) => `AO06${digits}`.replace(/(.{4})/g, "$1 ").trim();

/** Dados da Luena: os fixos vêm do site e da conta oficial; o NIF e o regime vêm da configuração. null = falta o NIF. */
export function luenaCompany(env: Record<string, string | undefined> = process.env): Company | null {
  const nif = (env.LUENA_NIF ?? "").replace(/\s/g, "");
  if (!/^\d{9,14}$/.test(nif)) return null;
  const days = Number(env.LUENA_PROFORMA_VALID_DAYS ?? 15);
  const wa = (env.LUENA_WHATSAPP ?? "244944692292").replace(/\D/g, "");
  return {
    name: env.LUENA_LEGAL_NAME?.trim() || "Luena Design",
    nif,
    address: "Luanda, Bairro Mártires de Kifangondo, Rua Nº 1",
    phone: `+${wa.slice(0, 3)} ${wa.slice(3, 6)} ${wa.slice(6, 9)} ${wa.slice(9)}`,
    email: "comercial@luenadesign.com",
    site: "luenadesign.com",
    bank: "BAI", holder: OFFICIAL_HOLDER, iban: formatIbanAO(OFFICIAL_IBAN_DIGITS),
    regime: env.LUENA_REGIME_IVA?.trim() || "IVA: não aplicável",
    validDays: Number.isInteger(days) && days > 0 && days <= 90 ? days : 15,
  };
}

/** PF 2026/0001 · PF 2026/0001-v2 */
export const proformaNumber = (year: number, seq: number, version = 1) =>
  `PF ${year}/${String(seq).padStart(4, "0")}${version > 1 ? `-v${version}` : ""}`;

export type ProformaModel = {
  number: string; issued: string; validUntil: string; company: Company;
  customer: { name: string; phone: string | null }; quoteId: number;
  lines: QuoteItem[]; subtotal: number; discount: number; total: number; deadline: string | null;
};

/** Conteúdo da pró-forma. Lança erro se as linhas não baterem com o total do orçamento (nunca emitir valores trocados). */
export function proformaModel(q: Quote, company: Company, meta: { number: string; issued: string; validUntil: string }): ProformaModel {
  if (q.total_kz == null) throw new Error("orçamento sem preço total");
  const lines = quoteLines(q);
  const subtotal = Math.round(lines.reduce((s, l) => s + l.quantidade * l.preco_unitario_kz, 0));
  const discount = Math.round(Number(q.discount_kz ?? 0));
  const total = Math.round(Number(q.total_kz));
  if (subtotal - discount !== total) throw new Error(`linhas (${subtotal} − ${discount}) não batem com o total ${total}`);
  return {
    ...meta, company, quoteId: q.id, lines, subtotal, discount, total, deadline: q.deadline_text,
    customer: { name: q.customer_name?.trim() || "Cliente", phone: q.customer_ref && /^\+?\d{9,15}$/.test(q.customer_ref) ? q.customer_ref : null },
  };
}

// WinAnsi (fontes padrão do PDF): troca o que não existe nessa tabela para o pdf-lib não falhar.
const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
export const pdfSafe = (s: string) => [...s.normalize("NFC")].map((c) => (c.charCodeAt(0) <= 0xff || WINANSI_EXTRA.includes(c) ? c : "-")).join("");

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of pdfSafe(text).split(/\s+/)) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= width || !line) line = next; else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out;
}

const NAVY = rgb(0x2e / 255, 0x31 / 255, 0x91 / 255);
const GREY = rgb(0.35, 0.35, 0.4);
const RED = rgb(0.75, 0.1, 0.1);

/** PDF A4 da pró-forma. */
export async function buildProformaPdf(m: ProformaModel): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Pró-forma ${m.number}`); pdf.setAuthor(m.company.name); pdf.setProducer("Luena Design"); pdf.setCreator("Luena Design");
  const page: PDFPage = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const L = 48, R = 595.28 - 48;
  const text = (s: string, x: number, y: number, o: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; right?: boolean } = {}) => {
    const f = o.f ?? font, size = o.size ?? 9.5, t = pdfSafe(s);
    page.drawText(t, { x: o.right ? x - f.widthOfTextAtSize(t, size) : x, y, size, font: f, color: o.color ?? rgb(0.1, 0.1, 0.12) });
  };

  // Cabeçalho: logótipo e emitente à esquerda; título, número e datas à direita.
  const logo = await pdf.embedPng(Buffer.from(LOGO_LUENA_PNG_B64, "base64"));
  const lw = 86, lh = (logo.height / logo.width) * lw;
  page.drawImage(logo, { x: L, y: 790 - lh, width: lw, height: lh });
  let y = 790 - lh - 16;
  text(m.company.name, L, y, { f: bold, size: 11 }); y -= 13;
  text(`NIF ${m.company.nif}`, L, y); y -= 12;
  text(m.company.address, L, y); y -= 12;
  text(`${m.company.phone} · ${m.company.email} · ${m.company.site}`, L, y, { color: GREY });
  text("FATURA PRÓ-FORMA", R, 772, { f: bold, size: 16, color: NAVY, right: true });
  text(`N.º ${m.number}`, R, 752, { f: bold, size: 11, right: true });
  text(`Data de emissão: ${ddmmyyyy(m.issued)}`, R, 736, { right: true });
  text(`Válida até: ${ddmmyyyy(m.validUntil)}`, R, 722, { f: bold, right: true });
  text(`Referência interna: Orçamento #${m.quoteId}`, R, 708, { color: GREY, right: true });

  // Aviso bem visível.
  y -= 26;
  page.drawRectangle({ x: L, y: y - 8, width: R - L, height: 24, color: rgb(1, 0.95, 0.93), borderColor: RED, borderWidth: 1 });
  const notice = PROFORMA_NOTICE.toUpperCase();
  text(notice, (L + R) / 2 + bold.widthOfTextAtSize(pdfSafe(notice), 11) / 2, y, { f: bold, size: 11, color: RED, right: true });

  // Cliente.
  y -= 36;
  text("Cliente", L, y, { f: bold, color: NAVY }); y -= 13;
  text(m.customer.name, L, y, { f: bold, size: 10.5 }); y -= 12;
  if (m.customer.phone) { text(`Telefone: ${m.customer.phone}`, L, y); y -= 12; }

  // Linhas.
  y -= 14;
  const cols = { desc: L + 6, qty: 360, unit: 450, total: R - 6 };
  page.drawRectangle({ x: L, y: y - 6, width: R - L, height: 20, color: NAVY });
  const white = rgb(1, 1, 1);
  text("Descrição", cols.desc, y, { f: bold, color: white });
  text("Qtd.", cols.qty, y, { f: bold, color: white, right: true });
  text("Preço unit. (Kz)", cols.unit, y, { f: bold, color: white, right: true });
  text("Total (Kz)", cols.total, y, { f: bold, color: white, right: true });
  y -= 22;
  for (const l of m.lines) {
    const rows = wrap(l.descricao, font, 9.5, 280);
    text(String(l.quantidade), cols.qty, y, { right: true });
    text(kzDigits(l.preco_unitario_kz), cols.unit, y, { right: true });
    text(kzDigits(l.quantidade * l.preco_unitario_kz), cols.total, y, { right: true });
    for (const r of rows) { text(r, cols.desc, y); y -= 12; }
    y -= 4;
    page.drawLine({ start: { x: L, y: y + 8 }, end: { x: R, y: y + 8 }, thickness: 0.5, color: rgb(0.85, 0.85, 0.88) });
  }

  // Totais.
  y -= 8;
  const tot = (label: string, v: string, b = false) => { text(label, 430, y, { f: b ? bold : font, right: true }); text(v, cols.total, y, { f: b ? bold : font, right: true, size: b ? 11 : 9.5 }); y -= b ? 16 : 13; };
  tot("Subtotal", `${kzDigits(m.subtotal)} Kz`);
  if (m.discount) tot("Desconto", `− ${kzDigits(m.discount)} Kz`);
  tot("Impostos", m.company.regime);
  tot("TOTAL", `${kzDigits(m.total)} Kz`, true);
  for (const r of wrap(`São ${kzPorExtenso(m.total)}.`, font, 9, R - L)) { text(r, L, y, { color: GREY, size: 9 }); y -= 11; }
  if (m.deadline) { y -= 4; text(`Prazo de entrega combinado: ${m.deadline}`, L, y); y -= 12; }

  // Pagamento.
  y -= 16;
  text("Dados para pagamento", L, y, { f: bold, color: NAVY }); y -= 13;
  text(`Banco ${m.company.bank} · Titular: ${m.company.holder}`, L, y); y -= 12;
  text(`IBAN: ${m.company.iban}`, L, y, { f: bold }); y -= 12;
  text(`Indique no descritivo: ${m.number}. Envie o comprovativo pelo WhatsApp ${m.company.phone}.`, L, y, { color: GREY });

  // Rodapé.
  text(`${PROFORMA_NOTICE} A fatura é emitida depois do pagamento.`, L, 64, { f: bold, size: 9, color: RED });
  text(`Pró-forma válida até ${ddmmyyyy(m.validUntil)}. Preços em Kwanzas (Kz). ${m.company.regime}.`, L, 50, { size: 8.5, color: GREY });
  text(`${m.company.name} · NIF ${m.company.nif} · ${m.company.address}`, L, 38, { size: 8, color: GREY });
  return pdf.save();
}

/** Escolhe número e versão: revisão de outro orçamento → mesma base, versão seguinte; senão número novo. */
export function planNumber(prev: { year: number; seq: number; version: number } | null, freshSeq: () => Promise<number>, year: number):
  Promise<{ year: number; seq: number; version: number }> {
  return prev ? Promise.resolve({ year: prev.year, seq: prev.seq, version: prev.version + 1 }) : freshSeq().then((seq) => ({ year, seq, version: 1 }));
}

/** Parâmetros do modelo luena_proforma_enviada: nome, número, total (sem «Kz»), válida até, ligação ao PDF. */
export const proformaParams = (m: Pick<ProformaModel, "customer" | "number" | "total" | "validUntil">, link: string) =>
  [m.customer.name.split(/\s+/)[0] || "cliente", m.number, kzFmt(m.total).replace(/ Kz$/, ""), ddmmyyyy(m.validUntil), link];

async function sendTelegramDocument(chat: number, bytes: Uint8Array, filename: string, caption: string): Promise<boolean> {
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  if (!bot) return false;
  const fd = new FormData();
  fd.set("chat_id", String(chat));
  fd.set("caption", caption.slice(0, 1000));
  fd.set("parse_mode", "HTML");
  fd.set("document", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), filename);
  try {
    const r = await fetch(`https://api.telegram.org/bot${bot}/sendDocument`, { method: "POST", body: fd, signal: AbortSignal.timeout(30_000) });
    return r.ok;
  } catch { return false; }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type IssueResult = { ok: true; number: string; link: string; wa: WaResult & { skipped?: string }; reused?: boolean } | { ok: false; error: string };

/**
 * Emite (ou reaproveita) a pró-forma de um orçamento oficial: PDF no Storage, ligada ao orçamento, aviso ao cliente
 * pelo modelo aprovado (interruptor WHATSAPP_QUOTE_NOTIFY) e o PDF no Telegram de quem relatou, com o resultado do envio.
 */
export async function issueProforma(supa: SupabaseClient, q: Quote, actor: string, origin: string, now = new Date()): Promise<IssueResult> {
  const company = luenaCompany();
  if (!company) return { ok: false, error: "falta configurar o NIF da Luena (LUENA_NIF)" };
  if (!["oficial", "enviado", "aceite"].includes(q.status)) return { ok: false, error: `o orçamento está «${q.status}»: só com preço oficial` };

  // Já emitida para este orçamento com o mesmo total: não duplica.
  const { data: mine } = await supa.from("proformas").select("*").eq("quote_id", q.id).eq("status", "emitida").order("id", { ascending: false }).limit(1);
  if (mine?.[0] && Number(mine[0].total_kz) === Number(q.total_kz)) {
    return { ok: true, number: mine[0].number, link: `${origin}/pf/${mine[0].public_token}`, wa: { ok: false, skipped: "já emitida" }, reused: true };
  }
  // Versão anterior: a deste orçamento (preço mudou) ou a do orçamento que este substitui.
  let prev = mine?.[0] ?? null;
  if (!prev && q.revises_quote_id) {
    const { data } = await supa.from("proformas").select("*").eq("quote_id", q.revises_quote_id).eq("status", "emitida").order("id", { ascending: false }).limit(1);
    prev = data?.[0] ?? null;
  }
  const issued = luandaDate(now);
  const valid = validUntil(now, company.validDays);
  const year = Number(issued.slice(0, 4));
  const num = await planNumber(prev ? { year: prev.year, seq: prev.seq, version: prev.version } : null, async () => {
    const { data, error } = await supa.rpc("next_proforma_seq", { p_year: year });
    if (error || typeof data !== "number") throw new Error(`numeração: ${error?.message ?? "sem resposta"}`);
    return data;
  }, year);
  const number = proformaNumber(num.year, num.seq, num.version);

  let model: ProformaModel;
  try { model = proformaModel(q, company, { number, issued, validUntil: valid }); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  const bytes = await buildProformaPdf(model);
  const path = `${num.year}/${number.replace(/[^\w-]+/g, "_")}.pdf`;
  const up = await supa.storage.from("proformas").upload(path, bytes, { contentType: "application/pdf", upsert: false });
  if (up.error) return { ok: false, error: `storage: ${up.error.message}` };
  const token = randomBytes(18).toString("base64url");
  const { data: row, error } = await supa.from("proformas").insert({
    quote_id: q.id, year: num.year, seq: num.seq, version: num.version, number, total_kz: model.total, valid_until: valid,
    storage_path: path, public_token: token, issued_by: actor.slice(0, 120),
  }).select("id").single();
  if (error || !row) return { ok: false, error: `registo: ${error?.message ?? "falhou"}` };
  if (prev) await supa.from("proformas").update({ status: "substituida", replaced_by: row.id }).eq("id", prev.id).eq("status", "emitida");
  // A pró-forma vale 15 dias: o orçamento não pode expirar antes dela.
  if (!q.valid_until || q.valid_until < valid) await supa.from("quotes").update({ valid_until: valid }).eq("id", q.id);

  const link = `${origin}/pf/${token}`;
  const wa = await sendProformaToCustomer(supa, q, model, link);
  await supa.from("proformas").update({ wa_result: { ...wa, mode: quoteNotifyMode(), at: new Date().toISOString() } }).eq("id", row.id);

  const waLine = wa.ok ? "📲 Enviada ao cliente no WhatsApp." : `ℹ️ Não foi enviada ao cliente (${esc(wa.skipped ?? wa.error ?? "erro")}): reencaminhe este PDF ao cliente.`;
  const caption = `📄 <b>Pró-forma ${esc(number)}</b> · Orçamento #${q.id}\n${esc(model.customer.name)} · <b>${kzFmt(model.total)}</b> · válida até ${ddmmyyyy(valid)}${prev ? `\nSubstitui ${esc(prev.number)}.` : ""}\n${waLine}`;
  const chats = [...new Set([q.reported_chat].filter((c): c is number => typeof c === "number"))];
  const tg: Record<string, boolean> = {};
  for (const c of chats) tg[c] = await sendTelegramDocument(c, bytes, `${path.split("/").pop()}`, caption);
  await supa.from("proformas").update({ tg_result: tg }).eq("id", row.id);

  if (q.customer_id) await supa.from("crm_activities").insert({ customer_id: q.customer_id, deal_id: q.deal_id, kind: "orcamento", author_email: actor.slice(0, 120),
    body: `Pró-forma ${number} emitida: ${kzFmt(model.total)}, válida até ${ddmmyyyy(valid)}.${prev ? ` Substitui ${prev.number}.` : ""} ${wa.ok ? "Enviada ao cliente." : "Não enviada automaticamente."}` });
  await supa.from("audit_logs").insert({ actor: actor.slice(0, 120), action: "proforma.issued", target: `quote:${q.id}`, details: { number, total_kz: model.total, valid_until: valid, replaces: prev?.number ?? null, wa: wa.ok ? "enviada" : wa.skipped ?? wa.error } });
  return { ok: true, number, link, wa };
}

/** Aviso ao cliente pelo modelo luena_proforma_enviada (o modelo funciona dentro e fora da janela de 24 h). */
async function sendProformaToCustomer(supa: SupabaseClient, q: Quote, m: ProformaModel, link: string): Promise<WaResult & { skipped?: string }> {
  const mode = quoteNotifyMode();
  const user = waUserId(q.customer_ref);
  if (mode === "off") return { ok: false, skipped: "envio automático desligado" };
  if (!process.env.WHATSAPP_TEMPLATE_PROFORMA) return { ok: false, skipped: "modelo luena_proforma_enviada ainda não aprovado" };
  if (!user) return { ok: false, skipped: "cliente sem número WhatsApp" };
  if (mode === "test" && !isTestCustomer(q.customer_ref)) return { ok: false, skipped: "bloqueado_teste" };
  const { data: out } = await supa.from("wa_opt_outs").select("wa_user").eq("wa_user", user).maybeSingle();
  if (out) return { ok: false, skipped: "cliente pediu para parar" };
  const r = await sendTemplate(q.customer_ref, "WHATSAPP_TEMPLATE_PROFORMA", proformaParams(m, link), {
    modo_conversa: "cliente", outbound_reason: "proforma_enviada", customer_name: q.customer_name ?? "",
    next_step: `Pró-forma ${m.number} enviada (Orçamento n.º ${q.id}): total ${kzFmt(m.total)}, válida até ${ddmmyyyy(m.validUntil)}. Pagamento por transferência para o IBAN ${m.company.iban} (${m.company.holder}); pedir o comprovativo.`.slice(0, 500),
  });
  if (!r.ok) logError("whatsapp cliente", `luena_proforma_enviada → falhado: ${r.error ?? "erro"}`, { quote: q.id });
  return r;
}
