import { timingSafeEqual } from "node:crypto";
import { serviceClient, staffFromRequest } from "@/lib/staff-auth";
import { sendReport, buildReport, type Period } from "@/lib/reports";
import { sendWarmLeads } from "@/lib/escalations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Relatórios no Telegram. Chamado pelo agendador (pg_cron, Authorization: Bearer CRON_SECRET)
// ou pelo admin no portal (pré-visualizar ou enviar agora).
function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vazio */ }
  if (body.periodo === "leads" && cronAuthorized(req)) {
    const supa = serviceClient();
    if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
    return Response.json(await sendWarmLeads(supa));
  }
  const p = (["dia", "semana", "mes"].includes(String(body.periodo)) ? body.periodo : "dia") as Period;
  if (cronAuthorized(req)) {
    const supa = serviceClient();
    if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
    const r = await sendReport(supa, p);
    return Response.json({ sent: r.sent });
  }
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  if (body.action === "send") { const r = await sendReport(ctx.supa, p); return Response.json({ ok: true, sent: r.sent, text: r.text }); }
  return Response.json({ ok: true, text: await buildReport(ctx.supa, p) });
}
