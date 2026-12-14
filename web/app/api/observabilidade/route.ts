import { serviceClient, staffFromRequest } from "@/lib/staff-auth";
import { whatsappHealth } from "@/lib/observe-whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Dados do servidor para a página Observabilidade (só admin): saldo ElevenLabs e saúde do WhatsApp (equipa e clientes).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const supa = serviceClient();
  const [elevenlabs, whatsapp] = await Promise.all([balance(), supa ? whatsappHealth(supa).catch(() => null) : Promise.resolve(null)]);
  return Response.json({ elevenlabs, whatsapp });
}

async function balance() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return null;
  const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const j: any = r?.ok ? await r.json().catch(() => null) : null;
  if (!j) return null;
  return { tier: j.tier ?? null, used: j.character_count ?? null, limit: j.character_limit ?? null, reset_unix: j.next_character_count_reset_unix ?? null };
}
