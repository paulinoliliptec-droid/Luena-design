// Avisos informativos pelo Telegram (@LuenaD_bot). Só envia; não aceita comandos.
import { maybeQueue } from "./tg-outbox.ts";
// Destinatários e o que cada um recebe ficam na tabela telegram_recipients (geridos pelo admin no portal).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MappedConversation } from "./conversations";
import { staffChatsFor } from "./customer-notify.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);

export type AlertKind = "order" | "handoff" | "conversation";

// Todas as conversas do agente com mensagens do cliente geram aviso (pedido do Garcia, 6/12).
export function shouldNotify(c: Pick<MappedConversation, "transcript">): boolean {
  return c.transcript.some((m) => m.role === "user");
}

export function alertKind(c: Pick<MappedConversation, "order_confirmed" | "needs_human">): AlertKind {
  return c.order_confirmed ? "order" : c.needs_human ? "handoff" : "conversation";
}

export function wantsAlert(r: { notify_conversations: boolean; notify_orders: boolean; notify_handoff: boolean }, kind: AlertKind): boolean {
  return kind === "order" ? r.notify_orders : kind === "handoff" ? r.notify_handoff : r.notify_conversations;
}

export function formatAlert(c: MappedConversation, portalUrl: string): string {
  const canal = c.channel === "whatsapp" ? "WhatsApp" : c.channel === "email" ? "Email" : "Agente";
  const head = c.order_confirmed ? "🟢 <b>Novo pedido confirmado</b>"
    : c.needs_human ? "🔴 <b>Cliente precisa de consultor</b>"
    : "💬 <b>Nova conversa com o agente</b>";
  const lines = [
    head,
    `Canal: ${canal}`,
    `Cliente: ${esc(c.customer_name ?? "—")}`,
    c.customer_phone ? `Telefone: ${esc(c.customer_phone)}` : null,
    c.customer_email ? `Email: ${esc(c.customer_email)}` : null,
    c.product ? `Produto: ${esc(c.product)}` : null,
    c.quantity ? `Quantidade: ${c.quantity}` : null,
    c.deadline ? `Prazo: ${esc(c.deadline)}` : null,
    c.location ? `Local: ${esc(c.location)}` : null,
    c.estimated_value_kz ? `Valor estimado: ${kz(c.estimated_value_kz)}` : null,
    c.needs_human && c.handoff_reason ? `Motivo: ${esc(c.handoff_reason)}` : null,
    c.summary ? `\n${esc(c.summary.slice(0, 600))}` : null,
    `\n<a href="${portalUrl}">Abrir no CRM</a>${c.customer_phone ? ` · <a href="https://wa.me/${c.customer_phone.replace(/\D/g, "")}">WhatsApp</a>` : ""}`,
  ];
  return lines.filter(Boolean).join("\n");
}

async function sendTo(token: string, chat: string | number, text: string): Promise<boolean> {
  if (await maybeQueue("sendMessage", { chat_id: Number(chat), text, parse_mode: "HTML", disable_web_page_preview: true })) return true;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) console.error("telegram: HTTP", r.status);
    return r.ok;
  } catch (e) {
    const c: any = e instanceof Error ? (e as any).cause : null;
    console.error("telegram: sem resposta sendMessage", c?.code ?? (e instanceof Error ? e.name : ""));
    return false;
  }
}

// Envia o aviso aos destinatários autorizados que querem este tipo de aviso.
export async function notifyRecipients(supa: SupabaseClient, kind: AlertKind, text: string, customerRef?: string | null): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  const { data } = await supa.from("telegram_recipients")
    .select("chat_id, notify_conversations, notify_orders, notify_handoff").eq("status", "approved");
  // Conversas de números de teste: só os chats de teste (TELEGRAM_TEST_CHAT_IDS) recebem o alerta.
  const targets = staffChatsFor(customerRef, (data ?? []).filter((r) => wantsAlert(r, kind)).map((r) => r.chat_id));
  if (targets.length === 0) return false;
  const results = await Promise.all(targets.map((chat) => sendTo(token, chat, text)));
  return results.some(Boolean);
}

// Quem carregou em Start no bot fica como "pendente" até o admin autorizar.
export async function refreshRecipientsFromUpdates(supa: SupabaseClient): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return 0;
  const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates?allowed_updates=%5B%22message%22%5D`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) return 0;
  const { result = [] } = (await r.json()) as { result?: any[] };
  const people = new Map<number, { name: string | null; username: string | null }>();
  for (const u of result) {
    const chat = u?.message?.chat;
    if (!chat || chat.type !== "private" || typeof chat.id !== "number") continue;
    const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
    people.set(chat.id, { name, username: chat.username ? String(chat.username).slice(0, 64) : null });
  }
  let added = 0;
  for (const [chatId, p] of people) {
    const { data: existing } = await supa.from("telegram_recipients").select("chat_id").eq("chat_id", chatId).maybeSingle();
    if (existing) {
      await supa.from("telegram_recipients").update({ last_seen_at: new Date().toISOString(), username: p.username }).eq("chat_id", chatId);
    } else {
      const { error } = await supa.from("telegram_recipients").insert({ chat_id: chatId, name: p.name, username: p.username, last_seen_at: new Date().toISOString() });
      if (!error) added++;
    }
  }
  return added;
}

export async function sendWelcome(chatId: number, name: string | null): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  return sendTo(token, chatId, `✅ <b>Luena Design</b>\nOlá${name ? ` ${esc(name)}` : ""}! A administração autorizou esta conversa a receber avisos do CRM.`);
}
