import { timingSafeEqual } from "node:crypto";
import { withInteractiveChat } from "@/lib/tg-outbox";
import { serviceClient } from "@/lib/staff-auth";
import { decideProof, parseCallback, telegramWebhookSecret, tgCall } from "@/lib/payments";
import { parseEscCallback, updateEscalation } from "@/lib/escalations";
import { afterProofValidated, decideProvisional, parseFee, parseOrderCallback, setDeliveryFee, setOrderStatus } from "@/lib/orders";
import { kzFmt } from "@/lib/payments";
import { actOnTask, parseTaskCallback, tgMayAct } from "@/lib/production";
import { handleProofForward, handleQuoteCallback, handleReportMessage } from "@/lib/quote-flow";
import { handleLooseMessage, handlePickCallback } from "@/lib/post-call-flow";
import { parseQuoteCallback } from "@/lib/quotes";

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
  // Quem está a usar o bot agora recebe as respostas logo, mesmo fora do horário; avisos para os outros ficam na fila.
  const u: any = await req.clone().json().catch(() => ({}));
  const active = u?.callback_query?.message?.chat?.id ?? u?.message?.chat?.id ?? null;
  return withInteractiveChat(typeof active === "number" ? active : null, () => handle(req));
}

async function handle(req: Request) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !authorized(req, token)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return new Response("ok"); // responder 200 para o Telegram não insistir
  const u: any = await req.json().catch(() => ({}));
  const origin = new URL(req.url).origin;

  // Resposta do admin com o valor da taxa de entrega (a mensagem original traz o código LD-XXXXXX).
  const reply = u?.message?.reply_to_message;
  if (u?.message?.chat?.type === "private" && reply && typeof u.message.from?.id === "number") {
    const code = /Definir taxa de entrega — (LD-[A-Z0-9]{6})/.exec(String(reply.text ?? ""))?.[1];
    if (code) {
      const chatId = u.message.chat.id;
      const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_payments").eq("chat_id", u.message.from.id).maybeSingle();
      if (!who || who.status !== "approved" || !who.notify_payments) { await tgCall("sendMessage", { chat_id: chatId, text: "Sem permissão para definir taxas." }); return new Response("ok"); }
      const fee = parseFee(u.message.text);
      if (fee === null) { await tgCall("sendMessage", { chat_id: chatId, text: "Escreva só o valor, por exemplo: 5000" }); return new Response("ok"); }
      const o = await setDeliveryFee(supa, code, fee, `${who.name ?? "admin"} (Telegram)`);
      await tgCall("sendMessage", { chat_id: chatId, text: o ? `✅ Taxa de entrega de ${code}: ${kzFmt(fee)}. O cliente vê-a no aviso «pronta» e na página de acompanhamento.` : `Não encontrei a encomenda ${code} com entrega ao domicílio.` });
      return new Response("ok");
    }
  }

  // Relato da chamada (voz/texto em resposta à escalada ou a uma pergunta do orçamento) e comprovativo reencaminhado.
  if (u?.message?.chat?.type === "private" && u.message.reply_to_message) {
    try {
      if (await handleProofForward(supa, u.message, `${origin}/equipa/painel`)) return new Response("ok");
      if (await handleReportMessage(supa, u.message)) return new Response("ok");
    } catch (e) {
      console.error("relato/telegram:", e instanceof Error ? e.message : e);
      await tgCall("sendMessage", { chat_id: u.message.chat.id, text: "Houve um erro a registar. Tente outra vez daqui a pouco." });
      return new Response("ok");
    }
  }

  // Consultor mandou voz/texto/foto sem «responder»: o bot pergunta de que cliente é.
  if (u?.message?.chat?.type === "private" && !u.message.reply_to_message) {
    try {
      if (await handleLooseMessage(supa, u.message)) return new Response("ok");
    } catch (e) {
      console.error("mensagem solta/telegram:", e instanceof Error ? e.message : e);
    }
  }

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
      if (escAction.action === "wait") {
        await supa.from("escalations").update({ reminded_at: new Date().toISOString() }).eq("id", escAction.id).eq("status", "em_contacto");
        if (cq.message) await tgCall("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
        await answer("Ok, lembro daqui a 3 horas.");
        return new Response("ok");
      }
      const r = await updateEscalation(supa, escAction.id, escAction.action, `${who.name ?? from.first_name ?? "Telegram"} (Telegram)`);
      if (r.ok && escAction.action === "take") await supa.from("escalations").update({ taken_chat: from.id }).eq("id", escAction.id);
      await answer(r.ok ? (escAction.action === "take" ? "Ficou consigo. Ligue ao cliente." : "Marcado como resolvido.") : r.reason);
      return new Response("ok");
    }

    // Escolha do cliente para um relato/comprovativo enviado sem «responder».
    if (typeof cq.data === "string" && cq.data.startsWith("pick:") && typeof from?.id === "number") {
      try { await answer((await handlePickCallback(supa, cq, `${origin}/equipa/painel`)) ?? "Ok."); }
      catch (e) { console.error("escolha/telegram:", e instanceof Error ? e.message : e); await answer("Erro. Tente outra vez."); }
      return new Response("ok");
    }

    // Botões dos orçamentos (relato da chamada, aprovação do preço).
    const quoAction = parseQuoteCallback(cq.data);
    if (quoAction && typeof from?.id === "number") {
      try { await answer(await handleQuoteCallback(supa, cq, quoAction)); }
      catch (e) { console.error("orçamento/telegram:", e instanceof Error ? e.message : e); await answer("Erro. Tente outra vez."); }
      return new Response("ok");
    }

    // Botões das etapas de produção: Iniciar / Concluir (produção da secção ou admin).
    const tskAction = parseTaskCallback(cq.data);
    if (tskAction && typeof from?.id === "number") {
      const [{ data: who }, { data: task }] = await Promise.all([
        supa.from("telegram_recipients").select("name, status, notify_payments, notify_production, department").eq("chat_id", from.id).maybeSingle(),
        supa.from("production_tasks").select("department").eq("id", tskAction.id).maybeSingle(),
      ]);
      if (!task) { await answer("Etapa não encontrada."); return new Response("ok"); }
      if (!tgMayAct(who, task.department)) { await answer("Esta etapa é de outra secção."); return new Response("ok"); }
      const r = await actOnTask(supa, tskAction.id, tskAction.action, `${who!.name ?? from.first_name ?? "Telegram"} (Telegram)`, origin);
      await answer(!r.ok ? r.reason : tskAction.action === "start" ? `${r.code}: «${r.task.label}» iniciada.` : r.next ? `${r.code}: concluída. Avisada a etapa «${r.next.label}».` : `${r.code}: produção terminada — encomenda pronta.`);
      return new Response("ok");
    }

    // Botões das encomendas: Em produção / Pronta (produção ou admin) e Entregue (admin).
    const ordAction = parseOrderCallback(cq.data);
    // Encomenda provisória: só quem valida pagamentos (administração) pode validar ou recusar.
    if (ordAction && (ordAction.action === "val" || ordAction.action === "rej") && typeof from?.id === "number") {
      const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_payments").eq("chat_id", from.id).maybeSingle();
      if (!who || who.status !== "approved" || !who.notify_payments) { await answer("Sem permissão para validar encomendas."); return new Response("ok"); }
      const actor = `${who.name ?? from.first_name ?? "Telegram"} (Telegram)`;
      const r = await decideProvisional(supa, ordAction.id, ordAction.action === "val", actor, origin);
      await answer(!r.ok ? r.reason : ordAction.action === "val" ? (r.autoSent ? `${r.order.code} validada. Cliente avisado no WhatsApp.` : `${r.order.code} validada. Envie os dados de pagamento ao cliente.`) : `${r.order.code} recusada.`);
      if (r.ok && cq.message) {
        const rows = r.waLink ? [[{ text: "📲 Enviar dados de pagamento ao cliente", url: r.waLink }]] : [];
        await tgCall("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: rows } });
        await tgCall("sendMessage", { chat_id: cq.message.chat.id, parse_mode: "HTML", reply_parameters: { message_id: cq.message.message_id, allow_sending_without_reply: true },
          text: ordAction.action === "val" ? `✅ <b>${r.order.code}</b> validada por ${actor}. Está a aguardar pagamento.${r.autoSent ? " Cliente avisado no WhatsApp ✅ (o agente envia os dados de pagamento quando ele responder)." : r.waLink ? " Carregue em «Enviar dados de pagamento ao cliente»." : " O cliente não tem número de WhatsApp: avise-o por outro meio."}` : `❌ <b>${r.order.code}</b> recusada por ${actor}.` });
      }
      return new Response("ok");
    }
    if (ordAction && typeof from?.id === "number") {
      const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_payments, notify_production").eq("chat_id", from.id).maybeSingle();
      const allowed = who && who.status === "approved" && (who.notify_payments || (who.notify_production && ordAction.action !== "done"));
      if (!allowed) { await answer("Sem permissão."); return new Response("ok"); }
      const status = ordAction.action === "prod" ? "em_producao" : ordAction.action === "ready" ? "pronta" : "entregue";
      const r = await setOrderStatus(supa, ordAction.id, status, `${who!.name ?? from.first_name ?? "Telegram"} (Telegram)`, origin);
      await answer(r.ok ? (status === "pronta" ? `${r.order.code}: pronta. Administração avisada.` : `${r.order.code}: ${status === "em_producao" ? "em produção" : "entregue"}.`) : r.reason);
      if (r.ok && cq.message && status !== "entregue") {
        const kb = status === "em_producao" ? { inline_keyboard: [[{ text: "📦 Pronta", callback_data: `ord:ready:${ordAction.id}` }]] } : { inline_keyboard: [] };
        await tgCall("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: kb });
      } else if (r.ok && cq.message) {
        await tgCall("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
      }
      return new Response("ok");
    }

    const parsed = parseCallback(cq.data);
    if (!parsed || typeof from?.id !== "number") { await answer("Acção desconhecida."); return new Response("ok"); }

    // Só quem está autorizado a validar pagamentos pode carregar nos botões.
    const { data: who } = await supa.from("telegram_recipients").select("name, status, notify_payments").eq("chat_id", from.id).maybeSingle();
    if (!who || who.status !== "approved" || !who.notify_payments) { await answer("Sem permissão para validar pagamentos."); return new Response("ok"); }

    const actor = `${who.name ?? from.first_name ?? "Telegram"} (Telegram)`;
    const r = await decideProof(supa, parsed.id, parsed.action === "ok", actor);
    if (r.ok && parsed.action === "ok") {
      const a = await afterProofValidated(supa, r.proof, origin, actor);
      await answer(a.order ? `Validado. Encomenda ${a.order.code} criada; produção avisada (${a.productionNotified}).` : "Validado.");
    } else if (r.ok) await answer("Comprovativo rejeitado.");
    else await answer(r.reason === "already_decided" ? `Já foi decidido: ${r.proof?.status} por ${r.proof?.reviewed_by ?? "—"}.` : "Comprovativo não encontrado.");
    return new Response("ok");
  }
  return new Response("ok");
}
