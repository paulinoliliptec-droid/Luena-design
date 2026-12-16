import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { ingestConversation } from "@/lib/conversations";
import { expireQuotes } from "@/lib/quote-apply";
import { sendPostCallReminders } from "@/lib/post-call-flow";
import { refreshRecipientsFromUpdates } from "@/lib/telegram";
import { flushOutbox } from "@/lib/tg-outbox";
import { flushOpsQueue } from "@/lib/ops-channel";
import { refreshNotifyStates } from "@/lib/customer-notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Rede de segurança do webhook: importa as conversas terminadas que ainda não estão no CRM.
// Chamada pelo agendador (Supabase pg_cron) com Authorization: Bearer <CRON_SECRET>.
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function handle(req: Request) {
  if (!authorized(req)) return new Response("Não autorizado", { status: 401 });
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, ELEVENLABS_API_KEY: el, ELEVENLABS_AGENT_ID: agent } = process.env;
  if (!url || !key || !el || !agent) return Response.json({ error: "configuração em falta" }, { status: 503 });

  const supa = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  // Novos pedidos de acesso ao bot (ficam pendentes até o admin autorizar).
  await refreshRecipientsFromUpdates(supa).catch(() => 0);
  await flushOutbox(supa).catch((e) => console.error("outbox:", e instanceof Error ? e.message : e));
  await flushOpsQueue(supa).catch((e) => console.error("ops whatsapp fila:", e instanceof Error ? e.message : e));
  await expireQuotes(supa).catch((e) => console.error("orçamentos expirados:", e instanceof Error ? e.message : e));
  await sendPostCallReminders(supa).catch((e) => console.error("lembretes pós-chamada:", e instanceof Error ? e.message : e));
  // Estado dos avisos ao cliente (entregue/lido/respondido/falhado).
  const notifyStates = await refreshNotifyStates(supa, el).catch((e) => { console.error("estados avisos:", e instanceof Error ? e.message : e); return 0; });
  const headers = { "xi-api-key": el };
  const list = await fetch(`https://api.elevenlabs.io/v1/convai/conversations?agent_id=${encodeURIComponent(agent)}&page_size=30`,
    { headers, signal: AbortSignal.timeout(20_000) });
  if (!list.ok) return Response.json({ error: `lista: HTTP ${list.status}` }, { status: 502 });
  const { conversations = [] } = (await list.json()) as { conversations?: { conversation_id: string; status: string; start_time_unix_secs?: number }[] };

  // Conversas anteriores a SYNC_IGNORE_BEFORE_UNIX (ex.: testes apagados) não voltam a ser importadas.
  const cutoff = Number(process.env.SYNC_IGNORE_BEFORE_UNIX ?? 0) || 0;
  const done = conversations.filter((c) => c.status === "done" && (c.start_time_unix_secs ?? Infinity) >= cutoff).map((c) => c.conversation_id);
  if (done.length === 0) return Response.json({ imported: 0, notifyStates });
  const { data: known } = await supa.from("agent_conversations").select("el_conversation_id").in("el_conversation_id", done);
  const knownSet = new Set((known ?? []).map((k) => k.el_conversation_id));

  let imported = 0;
  for (const id of done.filter((d) => !knownSet.has(d)).slice(0, 15)) {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) continue;
    try {
      if ((await ingestConversation(supa, await r.json())) === "ok") imported++;
    } catch (e) {
      console.error("sync: falha", id, e instanceof Error ? e.message : e);
    }
  }
  return Response.json({ imported, notifyStates });
}

export const GET = handle;
export const POST = handle;
