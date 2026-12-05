import { timingSafeEqual } from "node:crypto";
import { getConfig } from "@/lib/env";
import { runEmailChannel } from "@/lib/process";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function handle(req: Request) {
  if (!authorized(req)) return new Response("Não autorizado", { status: 401 });
  try {
    const cfg = getConfig();
    const results = await runEmailChannel(cfg);
    return Response.json({ mode: cfg.mode, results });
  } catch (e) {
    // Mensagem genérica para fora; o detalhe fica nos logs da Vercel.
    console.error("email/poll falhou:", e instanceof Error ? e.message : e);
    return Response.json({ error: "falha interna" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
