import { createClient } from "@supabase/supabase-js";
import { ingestConversation, verifyElevenLabsSignature } from "@/lib/conversations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Webhook pós-conversa do ElevenLabs (assinado com HMAC). Só aceita conversas do agente da Luena Design.
export async function POST(req: Request) {
  const secret = process.env.ELEVENLABS_WEBHOOK_SECRET ?? "";
  const raw = await req.text();
  if (!verifyElevenLabsSignature(raw, req.headers.get("elevenlabs-signature"), secret)) {
    return new Response("assinatura inválida", { status: 401 });
  }

  let event: any;
  try { event = JSON.parse(raw); } catch { return new Response("json inválido", { status: 400 }); }
  if (event?.type !== "post_call_transcription") return Response.json({ ok: true, ignored: event?.type ?? "?" });
  if (event.data?.agent_id && event.data.agent_id !== process.env.ELEVENLABS_AGENT_ID) {
    return Response.json({ ok: true, ignored: "outro_agente" });
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("webhook: configuração do Supabase em falta");
    return new Response("indisponível", { status: 503 }); // 5xx → o ElevenLabs volta a tentar
  }
  try {
    const supa = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const r = await ingestConversation(supa, event.data);
    return Response.json({ ok: true, result: r });
  } catch (e) {
    console.error("webhook: falha ao gravar", e instanceof Error ? e.message : e);
    return new Response("erro", { status: 500 });
  }
}
