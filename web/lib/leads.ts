// Qualificação de leads: só os quentes alertam o consultor (desenho 2026-12-16-leads-quentes).
export type Temperature = "quente" | "morno" | "frio";
export type LeadSignals = {
  quantity: number | null; deadline: string | null; valueKz: number | null;
  designApproved?: boolean; orderConfirmed?: boolean; wantsInvoice?: boolean; wantsPayment?: boolean; sentProof?: boolean;
  reason?: string | null; urgent?: boolean; outOfScope?: boolean;
};
export const TEMP_ICON: Record<Temperature, string> = { quente: "🔥", morno: "🌤", frio: "❄️" };
export const TEMP_LABEL: Record<Temperature, string> = { quente: "Quente", morno: "Morno", frio: "Frio" };
const ALWAYS = new Set(["reclamacao", "encomenda_existente", "valor_alto"]);
const kz = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;

export function hotLimit(): number {
  const n = Number(process.env.LEAD_HOT_KZ);
  return Number.isFinite(n) && n > 0 ? n : 100_000;
}

export function classifyLead(s: LeadSignals, hotKz = hotLimit()): { temperature: Temperature; why: string; missing: ("quantidade" | "prazo")[] } {
  if (s.reason && ALWAYS.has(s.reason)) return { temperature: "quente", why: s.reason === "reclamacao" ? "reclamação" : s.reason === "valor_alto" ? "valor alto" : "encomenda existente", missing: [] };
  if (s.urgent) return { temperature: "quente", why: "marcado como urgente", missing: [] };
  if (s.outOfScope) return { temperature: "frio", why: "fora do âmbito de venda", missing: [] };
  const qty = s.quantity && s.quantity > 0 ? s.quantity : null;
  const deadline = s.deadline?.trim() || null;
  const value = s.valueKz && s.valueKz > 0 ? s.valueKz : null;
  if (value && value >= hotKz) return { temperature: "quente", why: `total estimado ${kz(value)}${qty ? `, ${qty} un.` : ""}`, missing: [] };
  const signals = [
    deadline ? `prazo ${deadline}` : null, s.designApproved ? "desenho aprovado" : null, s.orderConfirmed ? "confirmou o pedido" : null, s.wantsInvoice ? "pediu proforma" : null,
    s.wantsPayment ? "pediu dados de pagamento" : null, s.sentProof ? "enviou comprovativo" : null,
  ].filter(Boolean) as string[];
  if (qty && signals.length) return { temperature: "quente", why: [`${qty} un.`, ...signals].join(" + "), missing: [] };
  if (!qty && !signals.length) return { temperature: "frio", why: value ? `só preço (${kz(value)})` : "sem quantidade nem prazo", missing: ["quantidade", "prazo"] };
  const missing: ("quantidade" | "prazo")[] = [];
  if (!qty) missing.push("quantidade");
  if (!deadline) missing.push("prazo");
  return { temperature: "morno", why: [qty ? `${qty} un.` : null, ...signals].filter(Boolean).join(" + ") || "interesse", missing };
}

/** Lê os sinais enviados pela ferramenta escalar_consultor. Nunca falha: o que não vier fica vazio. */
export function leadSignalsFromTool(b: Record<string, unknown>): LeadSignals {
  const num = (v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^\d]/g, "")) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const str = (v: unknown) => (typeof v === "string" && v.trim() && !/^(null|n\/a|-|nenhum|não indicado)$/i.test(v.trim()) ? v.trim().slice(0, 80) : null);
  const raw = Array.isArray(b.sinais) ? b.sinais : typeof b.sinais === "string" ? b.sinais.split(/[,;\s]+/) : [];
  const sig = new Set(raw.map((x) => String(x).trim().toLowerCase()));
  return {
    quantity: num(b.quantidade), deadline: str(b.prazo), valueKz: num(b.valor_estimado_kz),
    designApproved: sig.has("desenho_aprovado"), orderConfirmed: sig.has("confirmou_pedido"), wantsInvoice: sig.has("pede_proforma"), wantsPayment: sig.has("pede_pagamento"),
    sentProof: sig.has("enviou_comprovativo"), outOfScope: sig.has("fora_ambito"),
  };
}

export type WarmRow = { id: number; customer_name: string | null; customer_ref: string | null; question: string; temperature_reason: string | null; created_at: string };
const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Lista diária de leads mornos (Telegram, HTML). null quando não há nenhum: não se envia mensagem vazia. */
export function warmLeadsText(rows: WarmRow[]): string | null {
  if (!rows.length) return null;
  const lines = rows.slice(0, 25).map((r) => {
    const phone = r.customer_ref && /^\+\d+$/.test(r.customer_ref) ? r.customer_ref : "sem número";
    return `🌤 <b>#${r.id} ${escHtml(r.customer_name ?? "Cliente")}</b> · ${phone}\n${escHtml(r.question.slice(0, 160))}${r.temperature_reason ? `\n<i>${escHtml(r.temperature_reason)}</i>` : ""}`;
  });
  const more = rows.length > 25 ? `\n… e mais ${rows.length - 25} no portal (Consultores → Mornos).` : "";
  return `🌤 <b>Leads mornos (${rows.length})</b>\nAinda por atender. Interesse real, mas sem quantidade ou prazo: ligar depois dos quentes.\n\n${lines.join("\n\n")}${more}`;
}
