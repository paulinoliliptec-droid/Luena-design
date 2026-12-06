import { staffFromRequest } from "@/lib/staff-auth";
import { decideProof } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Decisão sobre um comprovativo a partir do portal (mesma lógica dos botões do Telegram).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const id = Number(b.id);
  if (!Number.isSafeInteger(id) || (b.action !== "approve" && b.action !== "reject")) return Response.json({ error: "pedido inválido" }, { status: 400 });
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 300) || null : null;
  const actor = ctx.profile.full_name ?? ctx.user.email ?? "admin";
  const r = await decideProof(ctx.supa, id, b.action === "approve", `${actor} (portal)`, note);
  if (!r.ok) return Response.json({ error: r.reason === "already_decided" ? `Já foi decidido (${r.proof?.status}).` : "Não encontrado." }, { status: 409 });
  return Response.json({ ok: true, productionNotified: r.productionNotified });
}
