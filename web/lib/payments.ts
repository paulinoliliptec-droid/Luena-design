// Comprovativos de pagamento: o cliente envia no WhatsApp → o agente regista (ferramenta) →
// a administração valida no Telegram (botões) ou no portal → a produção é avisada.
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { staffChatsFor } from "./customer-notify.ts";
import { plainText, routeStaff } from "./ops-channel.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const kzFmt = (n: number | null | undefined) =>
  n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;

export const DEPT_LABEL: Record<string, string> = {
  administracao: "Administração", operacoes: "Operações", brindes: "Brindes",
  impressao_estampagem: "Impressão e estampagem", corte_costura: "Corte e costura",
};
const ALLOWED_MIME: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf",
};
const MAX_FILE_BYTES = 10 * 1024 * 1024;

export type Proof = {
  id: number; el_conversation_id: string | null; file_ids: string[]; storage_paths: string[];
  customer_id: string | null; customer_ref: string | null; customer_name: string | null;
  amount_kz: number | null; reference: string | null; bank: string | null; paid_on: string | null;
  order_summary: string | null; department: string | null; status: "pendente" | "validado" | "rejeitado";
  reviewed_by: string | null; reviewed_at: string | null; review_note: string | null;
  tg_messages: { chat_id: number; message_id: number }[]; created_at: string;
  dest_iban: string | null; dest_name: string | null; iban_ok: boolean | null; name_ok: boolean | null;
  delivery_method?: "levantamento" | "domicilio" | null; delivery_address?: string | null;
};

/** Segredo do webhook Telegram derivado do token do bot (não exige mais uma variável). */
export function telegramWebhookSecret(botToken: string): string {
  return createHmac("sha256", botToken).update("luena-telegram-webhook").digest("hex");
}

/** Converte "150.000,50 Kz", "150000" ou 150000 em número; devolve null se não fizer sentido. */
export function parseKz(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/kz|aoa|kwanzas?/gi, "").replace(/\s/g, "");
  if (!s) return null;
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); // 150.000,50
  else s = s.replace(/[.,](?=\d{3}(\D|$))/g, "");                     // 150.000 / 150,000
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Normaliza o identificador WhatsApp para +dígitos quando é um número de telefone. */
export function phoneFromCaller(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = v.replace(/\D/g, "");
  return d.length >= 9 && d.length <= 15 ? `+${d}` : null;
}

/** O system__caller_id é o número da própria Luena (acontece nas conversas iniciadas por um modelo de saída)? */
export function isOwnNumber(v: unknown, env: Record<string, string | undefined> = process.env): boolean {
  if (typeof v !== "string" || !v.trim()) return false;
  const d = v.replace(/\D/g, "");
  const own = [env.WHATSAPP_PHONE_NUMBER_ID, env.WHATSAPP_OWN_NUMBER ?? "244944692292"].map((x) => (x ?? "").replace(/\D/g, "")).filter(Boolean);
  return own.includes(d);
}

/** Número do cliente a partir da conversa ElevenLabs (metadata.whatsapp). */
export function phoneFromConversation(conv: any): string | null {
  const w = conv?.metadata?.whatsapp;
  return phoneFromCaller(w?.whatsapp_user_id) ?? phoneFromCaller(w?.recipient?.phone) ?? null;
}

/**
 * Número WhatsApp do cliente. Nas conversas iniciadas por nós (modelo de saída) o system__caller_id traz o
 * identificador do número da Luena e não o do cliente: nesse caso, ou quando falta, lê-o da conversa.
 */
export async function resolveCustomerPhone(callerId: string | null, conversationId: string | null): Promise<string | null> {
  const direct = isOwnNumber(callerId) ? null : phoneFromCaller(callerId);
  if (direct) return direct;
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || !conversationId || !/^[\w-]+$/.test(conversationId)) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(conversationId)}`,
      { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15_000) });
    return r.ok ? phoneFromConversation(await r.json()) : null;
  } catch {
    return null;
  }
}

// Conta oficial da Luena Design (BAI). O comprovativo só é válido se o destino for esta conta.
export const OFFICIAL_IBAN_DIGITS = "004000006111572710149";
export const OFFICIAL_HOLDER = "Luena Design";

/** O IBAN/coordenada de destino coincide com a conta oficial? (aceita AO06, espaços e pontos). null = não legível. */
export function ibanMatches(v: unknown): boolean | null {
  if (typeof v !== "string") return null;
  const digits = v.toUpperCase().replace(/^\s*AO\d{2}/, "").replace(/\D/g, "");
  if (digits.length < 15) return null;
  return digits.endsWith(OFFICIAL_IBAN_DIGITS) || digits === OFFICIAL_IBAN_DIGITS;
}

/** O nome do beneficiário é a Luena Design? null = não legível. */
export function holderMatches(v: unknown): boolean | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const n = v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /luena/.test(n) && /design/.test(n);
}

export function parseCallback(data: unknown): { action: "ok" | "no"; id: number } | null {
  if (typeof data !== "string") return null;
  const m = /^pay:(ok|no):(\d{1,12})$/.exec(data);
  return m ? { action: m[1] as "ok" | "no", id: Number(m[2]) } : null;
}

const mark = (ok: boolean | null) => (ok === true ? "✅" : ok === false ? "⚠️ NÃO CONFERE" : "❔ não legível");

export function proofCaption(p: Pick<Proof, "id" | "customer_name" | "customer_ref" | "amount_kz" | "reference" | "bank" | "paid_on" | "order_summary" | "department" | "dest_iban" | "dest_name" | "iban_ok" | "name_ok">, portalUrl?: string): string {
  const alert = p.iban_ok === false || p.name_ok === false;
  const lines = [
    alert ? `🚨 <b>ATENÇÃO: o destino do comprovativo não é a conta da Luena Design</b>` : null,
    `💰 <b>Comprovativo de pagamento #${p.id}</b>`,
    `Valor: <b>${kzFmt(p.amount_kz)}</b>`,
    `IBAN destino: ${esc(p.dest_iban ?? "—")} ${mark(p.iban_ok)}`,
    `Titular destino: ${esc(p.dest_name ?? "—")} ${mark(p.name_ok)}`,
    `Cliente: ${esc(p.customer_name ?? "—")}`,
    p.customer_ref ? `WhatsApp: ${esc(p.customer_ref)}` : null,
    p.bank ? `Banco: ${esc(p.bank)}` : null,
    p.reference ? `Referência: ${esc(p.reference)}` : null,
    p.paid_on ? `Data: ${esc(p.paid_on)}` : null,
    p.department ? `Secção: ${esc(DEPT_LABEL[p.department] ?? p.department)}` : null,
    p.order_summary ? `\nPedido: ${esc(p.order_summary.slice(0, 400))}` : null,
    `\nConfirme na conta BAI se o valor entrou antes de validar.`,
    portalUrl ? `<a href="${portalUrl}">Abrir no portal</a>` : null,
  ];
  return lines.filter(Boolean).join("\n").slice(0, 1020);
}

export function productionText(p: Proof): string {
  return [
    `🏭 <b>Pagamento validado — iniciar produção</b>`,
    `Pedido do comprovativo #${p.id}`,
    `Cliente: ${esc(p.customer_name ?? "—")}${p.customer_ref ? ` (${esc(p.customer_ref)})` : ""}`,
    p.department ? `Secção: ${esc(DEPT_LABEL[p.department] ?? p.department)}` : null,
    p.order_summary ? `\n${esc(p.order_summary.slice(0, 800))}` : null,
    `\nPrazo normal: 4 a 6 dias úteis a partir de hoje.`,
  ].filter(Boolean).join("\n");
}

// ---------------- Telegram ----------------
import { maybeQueue } from "./tg-outbox.ts";
async function tg(method: string, body: Record<string, unknown> | FormData): Promise<any> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  // Fora do horário, os avisos novos para a equipa ficam na fila (saem no dia útil seguinte).
  if (await maybeQueue(method, body)) return null;
  const attempts = TG_IDEMPOTENT.has(method) ? 2 : 1; // enviar mensagens nunca se repete (podia duplicar)
  for (let i = 1; i <= attempts; i++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        ...(body instanceof FormData ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok && !tgHarmless(j?.description)) console.error("telegram:", method, r.status, j?.description);
      return j?.ok ? j.result : null;
    } catch (e) {
      if (i < attempts) { await new Promise((res) => setTimeout(res, 800)); continue; }
      console.error("telegram: sem resposta", method, tgCause(e), attempts > 1 ? `(${attempts} tentativas)` : "");
      return null;
    }
  }
  return null;
}

/** Métodos que se podem repetir sem efeitos duplicados (editar/tirar botões, responder a um clique). */
export const TG_IDEMPOTENT = new Set(["editMessageReplyMarkup", "editMessageText", "answerCallbackQuery", "deleteMessage", "getFile", "setWebhook", "getMe"]);
/** «message is not modified» = os botões já estavam como pedido; não é falha. */
export const tgHarmless = (d?: string | null) => typeof d === "string" && /message is not modified/i.test(d);
/** Motivo de rede legível (sem segredos): timeout, ECONNRESET, ENOTFOUND… */
export function tgCause(e: unknown): string {
  if (!(e instanceof Error)) return String(e).slice(0, 120);
  const c: any = (e as any).cause;
  const code = c?.code ?? c?.name ?? (e.name === "TimeoutError" ? "timeout 15 s" : e.name);
  return `${code}${c?.message && c.message !== code ? ` ${String(c.message).slice(0, 120)}` : ""}`;
}
export const tgCall = tg;

const keyboard = (id: number) => ({
  inline_keyboard: [[{ text: "✅ Validar pagamento", callback_data: `pay:ok:${id}` }, { text: "❌ Rejeitar", callback_data: `pay:no:${id}` }]],
});

async function downloadFile(conversationId: string, fileId: string): Promise<{ bytes: ArrayBuffer; mime: string } | null> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(fileId)}`,
      { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const mime = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_MIME[mime]) return null;
    const bytes = await r.arrayBuffer();
    return bytes.byteLength > 0 && bytes.byteLength <= MAX_FILE_BYTES ? { bytes, mime } : null;
  } catch {
    return null;
  }
}

export type ProofInput = {
  conversationId: string; fileIds: string[]; callerId: string | null; customerName: string | null;
  amount: number | null; reference: string | null; bank: string | null; paidOn: string | null;
  orderSummary: string | null; department: string | null; destIban: string | null; destName: string | null;
  deliveryMethod?: "levantamento" | "domicilio" | null; deliveryAddress?: string | null;
  /** Ficheiro já descarregado (comprovativo reencaminhado no Telegram por um consultor): não vai à ElevenLabs. */
  preloaded?: { id: string; bytes: ArrayBuffer; mime: string }[];
  /** Nota interna (ex.: «reencaminhado por X no Telegram»). */
  note?: string | null;
};

/** Regista o comprovativo, guarda o ficheiro e avisa quem valida pagamentos. Idempotente por conversa+ficheiros. */
export async function registerProof(supa: SupabaseClient, input: ProofInput, portalUrl: string): Promise<{ id: number; duplicate: boolean; notified: number }> {
  const files = [...new Set(input.fileIds)].slice(-3); // os mais recentes (o comprovativo acabou de chegar)
  const { data: dup } = await supa.from("payment_proofs").select("id").eq("el_conversation_id", input.conversationId).eq("file_ids", `{${files.map((f) => `"${f}"`).join(",")}}`).maybeSingle();
  if (dup) return { id: dup.id, duplicate: true, notified: 0 };

  const phone = await resolveCustomerPhone(input.callerId, input.conversationId);
  let customerId: string | null = null;
  if (phone) {
    const { data: c } = await supa.from("crm_customers").select("id, name").eq("phone", phone).maybeSingle();
    customerId = c?.id ?? null;
  }
  const { data: row, error } = await supa.from("payment_proofs").insert({
    el_conversation_id: input.conversationId, file_ids: files, customer_id: customerId,
    customer_ref: phone ?? (isOwnNumber(input.callerId) ? null : input.callerId), customer_name: input.customerName,
    amount_kz: input.amount, reference: input.reference, bank: input.bank, paid_on: input.paidOn,
    order_summary: input.orderSummary, department: input.department,
    dest_iban: input.destIban, dest_name: input.destName,
    delivery_method: input.deliveryMethod ?? null, delivery_address: input.deliveryAddress ?? null,
    iban_ok: ibanMatches(input.destIban), name_ok: holderMatches(input.destName),
  }).select("*").single();
  if (error || !row) throw new Error(`payment_proofs: ${error?.message ?? "sem linha"}`);
  const proof = row as Proof;

  // Guarda os ficheiros no Storage privado (o mais recente é o que vai para o Telegram).
  const stored: { path: string; bytes: ArrayBuffer; mime: string }[] = [];
  for (const f of files) {
    const pre = input.preloaded?.find((p) => p.id === f);
    const got = pre && ALLOWED_MIME[pre.mime] ? { bytes: pre.bytes, mime: pre.mime } : pre ? null : await downloadFile(input.conversationId, f);
    if (!got) continue;
    const path = `${proof.id}/${f.replace(/[^\w.-]/g, "_")}.${ALLOWED_MIME[got.mime]}`;
    const up = await supa.storage.from("comprovativos").upload(path, got.bytes, { contentType: got.mime, upsert: true });
    if (!up.error) stored.push({ path, ...got });
  }
  if (stored.length) await supa.from("payment_proofs").update({ storage_paths: stored.map((s) => s.path) }).eq("id", proof.id);
  if (customerId) {
    await supa.from("crm_activities").insert({ customer_id: customerId, kind: "sistema", body: `Comprovativo #${proof.id} recebido ${input.note ? `(${input.note})` : "no WhatsApp"} (${kzFmt(input.amount)}). A aguardar validação.` });
  }

  // Avisa quem valida pagamentos, com o ficheiro e os botões.
  const { data: allRecips } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
  const caption = proofCaption(proof, portalUrl);
  const recips = (await routeStaff(supa, staffChatsFor(proof.customer_ref, (allRecips ?? []).map((r) => r.chat_id)), {
    kind: "comprovativo", flags: ["notify_payments"], customerRef: proof.customer_ref, key: `comprovativo:${proof.id}`,
    target: { id: proof.id }, summary: plainText(caption),
    params: () => [proof.customer_name ?? "Cliente", kzFmt(input.amount), `${input.bank ?? "banco por indicar"}, ${input.paidOn ?? "data por indicar"}`],
  })).map((chat_id) => ({ chat_id }));
  const last = stored[stored.length - 1];
  const msgs: { chat_id: number; message_id: number }[] = [];
  for (const r of recips ?? []) {
    let res: any = null;
    if (last) {
      const fd = new FormData();
      fd.set("chat_id", String(r.chat_id));
      fd.set("caption", caption);
      fd.set("parse_mode", "HTML");
      fd.set("reply_markup", JSON.stringify(keyboard(proof.id)));
      const isPdf = last.mime === "application/pdf";
      fd.set(isPdf ? "document" : "photo", new Blob([last.bytes], { type: last.mime }), `comprovativo-${proof.id}.${ALLOWED_MIME[last.mime]}`);
      res = await tg(isPdf ? "sendDocument" : "sendPhoto", fd);
    }
    if (!res) {
      res = await tg("sendMessage", {
        chat_id: r.chat_id, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: keyboard(proof.id),
        text: `${caption}\n\n<i>Ficheiro não anexado — veja a imagem na conversa do agente.</i>`,
      });
    }
    if (res?.message_id) msgs.push({ chat_id: r.chat_id, message_id: res.message_id });
  }
  if (msgs.length) await supa.from("payment_proofs").update({ tg_messages: msgs }).eq("id", proof.id);
  return { id: proof.id, duplicate: false, notified: msgs.length };
}

/** Decide um comprovativo (só se ainda estiver pendente). Actualiza o Telegram e avisa a produção quando validado. */
export async function decideProof(supa: SupabaseClient, id: number, approve: boolean, actor: string, note?: string | null):
  Promise<{ ok: true; proof: Proof; productionNotified: number } | { ok: false; reason: "not_found" | "already_decided"; proof?: Proof }> {
  const { data, error } = await supa.from("payment_proofs").update({
    status: approve ? "validado" : "rejeitado", reviewed_by: actor.slice(0, 120), reviewed_at: new Date().toISOString(), review_note: note ?? null,
  }).eq("id", id).eq("status", "pendente").select("*").maybeSingle();
  if (error || !data) {
    const { data: existing } = await supa.from("payment_proofs").select("*").eq("id", id).maybeSingle();
    return existing ? { ok: false, reason: "already_decided", proof: existing as Proof } : { ok: false, reason: "not_found" };
  }
  const proof = data as Proof;

  // Retira os botões das mensagens de todos e responde com a decisão.
  const label = approve ? `✅ <b>Pagamento validado</b> por ${esc(actor)}` : `❌ <b>Comprovativo rejeitado</b> por ${esc(actor)}${note ? `: ${esc(note)}` : ""}`;
  await Promise.all(proof.tg_messages.map(async (m) => {
    await tg("editMessageReplyMarkup", { chat_id: m.chat_id, message_id: m.message_id, reply_markup: { inline_keyboard: [] } });
    await tg("sendMessage", { chat_id: m.chat_id, text: `${label} (#${proof.id})`, parse_mode: "HTML", reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  }));

  await supa.from("audit_logs").insert({ actor, action: approve ? "payment.validate" : "payment.reject", target: String(proof.id), details: { amount_kz: proof.amount_kz, note: note ?? null } });
  if (proof.customer_id) {
    await supa.from("crm_activities").insert({ customer_id: proof.customer_id, kind: "sistema", body: approve ? `Pagamento do comprovativo #${proof.id} validado por ${actor}. Produção avisada.` : `Comprovativo #${proof.id} rejeitado por ${actor}${note ? `: ${note}` : ""}.` });
    if (approve) await supa.from("crm_customers").update({ stage: "ganho" }).eq("id", proof.customer_id);
  }

  // A produção e o cliente são avisados por afterProofValidated (lib/orders.ts), chamado pelas rotas.
  const productionNotified = 0;
  return { ok: true, proof, productionNotified };
}
