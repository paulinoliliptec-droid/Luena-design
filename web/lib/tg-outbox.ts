// Fila dos avisos do Telegram fora do horário. Fora de horas, as mensagens novas para a equipa ficam
// guardadas e saem no dia útil seguinte (WORK_START), com um resumo à cabeça.
// Saem logo: respostas a quem está a carregar nos botões agora (contexto interactivo), respostas a
// mensagens existentes (reply_parameters) e edições.
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { currentOffHours, WORK_START } from "./off-hours.ts";

const interactive = new AsyncLocalStorage<number | null>();
/** Corre fn sabendo que chatId está activo agora (as mensagens para ele não ficam na fila). */
export const withInteractiveChat = <T>(chatId: number | null, fn: () => Promise<T>) => interactive.run(chatId, fn);

const QUEUEABLE = new Set(["sendMessage", "sendPhoto", "sendDocument"]);

function sb(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}

/** Converte o pedido num texto simples para a fila (ficheiros: só a legenda; o ficheiro está no portal). */
export function toQueued(method: string, body: Record<string, unknown> | FormData): { chat_id: number; payload: Record<string, unknown> } | null {
  const get = (k: string) => (body instanceof FormData ? body.get(k) : body[k]);
  const chat = Number(get("chat_id"));
  if (!Number.isFinite(chat)) return null;
  if (method === "sendMessage" && !(body instanceof FormData)) return { chat_id: chat, payload: { ...body } };
  const caption = String(get("caption") ?? "").trim();
  const rm = get("reply_markup");
  const payload: Record<string, unknown> = { chat_id: chat, parse_mode: get("parse_mode") ?? "HTML", text: `${caption}\n\n📎 O ficheiro está no portal.`.trim() };
  if (rm) payload.reply_markup = typeof rm === "string" ? JSON.parse(rm) : rm;
  return { chat_id: chat, payload };
}

/** Devolve true se a mensagem ficou na fila (e não deve ser enviada agora). */
export async function maybeQueue(method: string, body: Record<string, unknown> | FormData): Promise<boolean> {
  if (!QUEUEABLE.has(method)) return false;
  const get = (k: string) => (body instanceof FormData ? body.get(k) : body[k]);
  if (get("reply_parameters")) return false;
  const chat = Number(get("chat_id"));
  if (interactive.getStore() != null && interactive.getStore() === chat) return false;
  const supa = sb();
  if (!supa) return false;
  const o = await currentOffHours(supa).catch(() => ({ off: false as const }));
  if (!o.off) return false;
  const q = toQueued(method, body);
  if (!q) return false;
  const { error } = await supa.from("telegram_outbox").insert({ chat_id: q.chat_id, payload: q.payload, deliver_after: o.resumeAt.toISOString(), reason: o.reason });
  return !error; // se a fila falhar, envia logo (melhor do que perder o aviso)
}

/** Envia o que já pode sair. Chamado pelo agendador (a cada 5 min). */
export async function flushOutbox(supa: SupabaseClient): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return 0;
  if ((await currentOffHours(supa)).off) return 0;
  const { data } = await supa.from("telegram_outbox").select("id, chat_id, payload, created_at").is("sent_at", null).lte("deliver_after", new Date().toISOString()).order("id").limit(200);
  if (!data?.length) return 0;
  const send = async (payload: unknown) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    return j?.ok ? null : (j?.description ?? "sem resposta");
  };
  const byChat = new Map<number, typeof data>();
  for (const m of data) byChat.set(m.chat_id, [...(byChat.get(m.chat_id) ?? []), m]);
  let n = 0;
  for (const [chat, msgs] of byChat) {
    await send({ chat_id: chat, parse_mode: "HTML", text: `☀️ <b>Bom dia!</b> Há ${msgs.length} ${msgs.length === 1 ? "aviso recebido" : "avisos recebidos"} fora do horário (domingo, feriado ou depois do fecho). Os clientes foram informados de que seriam atendidos hoje a partir das ${WORK_START.replace(":", "h")}.` });
    for (const m of msgs) {
      const err = await send(m.payload);
      await supa.from("telegram_outbox").update({ sent_at: new Date().toISOString(), error: err }).eq("id", m.id);
      if (!err) n++;
    }
  }
  return n;
}
