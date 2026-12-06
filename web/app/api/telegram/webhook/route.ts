import { timingSafeEqual } from "node:crypto";
import { serviceClient } from "@/lib/staff-auth";
import { decideProof, parseCallback, telegramWebhookSecret, tgCall } from "@/lib/payments";
import { parseEscCallback, updateEscalation } from "@/lib/escalations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Webhook do bot @LuenaD_bot: recebe /start (pedidos de acesso) e os botões (validar/rejeitar comprovativos).
// O Telegram envia o cabeçalho X-Telegram-Bot-Api-Secret-Token definido no setWebhook.
function authorized(req: Request, token: string): boolean {
  const got = Buffer.from(req.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const want = Buffer.from(telegramWebhookSecret(token));
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(req: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !authorized(req, token)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return new Response("ok"); // responder 200 para o Telegram não insistir
  const u: any = await req.json().catch(() => ({}));

  // Pedido de acesso: quem escreve ao bot fica pendente até o admin autorizar no portal.
  const chat = u?.message?.chat;
  if (chat && chat.type === "private" && typeof chat.id === "number") {
    const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
    const username = chat.username ? String(chat.username).slice(0, 64) : null;
    const { data: existing } = await supa.from("telegram_recipients").select("status").eq("chat_id", chat.id).maybeSingle();
    if (existing) {
      await supa.from("telegram_recipients").update({ last_seen_at: new Date().toISOString(), username }).eq("chat_id", chat.id);
    } else {
      await supa.from("telegram_recipients").insert({ chat_id: chat.id, name, username, last_seen_at: new Date().toISOString() });
      await tgCall("sendMessage", { chat_id: chat.id, text: "Olá! O seu pedido para receber avisos da Luena Design foi enviado à administração. Vai receber uma mensagem quando for autorizado." });
    }
    return new Response("ok");
  }

  // Botões dos comprovativos.
  const cq = u?.callback_query;
  if (cq && typeof cq.id === "string") {
    const from = cq.from;
    const answer = (text: string) => tgCall("answerCallbackQuery", { callback_query_id: cq.id, text, show_alert: false });

    // Botões das escaladas para consultor: quem recebe avisos «Consultor» pode assumir ou resolver.
    const escAction = parseEscCallback(cq.data);
    if (escAction && typeof from?.id === "number") {
      const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_handoff").eq("chat_id", from.id).maybeSingle();
      if (!who || who.status !== "approved" || !who.notify_handoff) { await answer("Sem permissão."); return new Response("ok"); }
      const r = await updateEscalation(supa, escAction.id, escAction.action, `${who.name ?? from.first_name ?? "Telegram"} (Telegram)`);
      await answer(r.ok ? (escAction.action === "take" ? "Ficou consigo. Ligue ao cliente." : "Marcado como resolvido.") : r.reason);
      return new Response("ok");
    }

    const parsed = parseCallback(cq.data);
    if (!parsed || typeof from?.id !== "number") { await answer("Acção desconhecida."); return new Response("ok"); }

    // Só quem está autorizado a validar pagamentos pode carregar nos botões.
    const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_payments").eq("chat_id", from.id).maybeSingle();
    if (!who || who.status !== "approved" || !who.notify_payments) { await answer("Sem permissão para validar pagamentos."); return new Response("ok"); }

    const actor = `${who.name ?? from.first_name ?? "Telegram"} (Telegram)`;
    const r = await decideProof(supa, parsed.id, parsed.action === "ok", actor);
    if (r.ok) await answer(parsed.action === "ok" ? `Validado. Produção avisada (${r.productionNotified}).` : "Comprovativo rejeitado.");
    else await answer(r.reason === "already_decided" ? `Já foi decidido: ${r.proof?.status} por ${r.proof?.reviewed_by ?? "—"}.` : "Comprovativo não encontrado.");
    return new Response("ok");
  }
  return new Response("ok");
}
