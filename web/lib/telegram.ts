// Avisos informativos ao administrador pelo Telegram (@LuenaD_bot). Só envia; não aceita comandos.
import type { MappedConversation } from "./conversations";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const kz = (n: number | null) => (n == null ? "—" : `${Math.round(n).toLocaleString("pt-PT").replace(/\s/g, ".")} Kz`);

// Todas as conversas do agente com mensagens do cliente geram aviso (pedido do Garcia, 6/12).
export function shouldNotify(c: Pick<MappedConversation, "transcript">): boolean {
  return c.transcript.some((m) => m.role === "user");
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

export async function sendTelegram(text: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  // Vários destinatários separados por vírgula (ex.: "1196366816,123456789").
  const chats = (process.env.TELEGRAM_ADMIN_CHAT_ID ?? "").split(",").map((s) => s.trim()).filter((s) => /^-?\d+$/.test(s));
  if (!token || chats.length === 0) return false;
  const results = await Promise.all(chats.map(async (chat) => {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) console.error("telegram: HTTP", r.status);
      return r.ok;
    } catch {
      console.error("telegram: sem resposta");
      return false;
    }
  }));
  return results.some(Boolean); // conta como avisado se pelo menos um recebeu
}
