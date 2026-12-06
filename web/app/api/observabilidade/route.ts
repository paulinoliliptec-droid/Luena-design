import { staffFromRequest } from "@/lib/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Saldo da conta ElevenLabs (créditos do mês) para a página Observabilidade. Só admin.
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return Response.json({ elevenlabs: null });
  const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const j: any = r?.ok ? await r.json().catch(() => null) : null;
  if (!j) return Response.json({ elevenlabs: null });
  return Response.json({ elevenlabs: { tier: j.tier ?? null, used: j.character_count ?? null, limit: j.character_limit ?? null, reset_unix: j.next_character_count_reset_unix ?? null } });
}
