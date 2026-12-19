// Resposta do serviço Cloud Run «luena-criativo-2d» (código aleatório de cada trabalho).
import { serviceClient } from "@/lib/staff-auth";
import { handleCallback } from "@/lib/creative2d";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  let body: unknown = null;
  try { body = await req.json(); } catch { /* vazio */ }
  const r = await handleCallback(supa, body, bearer);
  return Response.json({ msg: r.msg }, { status: r.status });
}
