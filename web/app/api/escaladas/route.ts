import { staffFromRequest } from "@/lib/staff-auth";
import { updateEscalation } from "@/lib/escalations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Portal: assumir ou resolver uma escalada (mesma lógica dos botões do Telegram).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const id = Number(b.id);
  if (!Number.isSafeInteger(id) || (b.action !== "take" && b.action !== "done")) return Response.json({ error: "pedido inválido" }, { status: 400 });
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 500) || null : null;
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"} (portal)`;
  const r = await updateEscalation(ctx.supa, id, b.action, actor, note);
  return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.reason }, { status: 409 });
}
