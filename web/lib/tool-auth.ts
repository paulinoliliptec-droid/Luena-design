import { timingSafeEqual } from "node:crypto";

/** As ferramentas do agente ElevenLabs enviam o cabeçalho X-Luena-Tool-Secret (segredo guardado no ElevenLabs). */
export function toolAuthorized(req: Request): boolean {
  const secret = process.env.AGENT_TOOL_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("x-luena-tool-secret") ?? "");
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}
