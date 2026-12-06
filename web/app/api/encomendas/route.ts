import { staffFromRequest } from "@/lib/staff-auth";
import { decideProvisional, setDeliveryFee, setOrderStatus } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Portal: mudar o estado da encomenda ou definir a taxa de entrega (admin).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"} (portal)`;
  if (b.action === "fee") {
    const fee = Number(b.fee);
    if (typeof b.code !== "string" || !Number.isFinite(fee) || fee < 0 || fee > 10_000_000) return Response.json({ error: "valor inválido" }, { status: 400 });
    const o = await setDeliveryFee(ctx.supa, b.code, fee, actor);
    return o ? Response.json({ ok: true }) : Response.json({ error: "encomenda sem entrega ao domicílio" }, { status: 404 });
  }
  if (b.action === "validate" || b.action === "reject") {
    const id = Number(b.id);
    if (!Number.isSafeInteger(id)) return Response.json({ error: "pedido inválido" }, { status: 400 });
    const est = b.estimate === undefined || b.estimate === "" || b.estimate === null ? null : Number(b.estimate);
    if (est !== null && (!Number.isFinite(est) || est < 0 || est > 1_000_000_000)) return Response.json({ error: "valor inválido" }, { status: 400 });
    const r = await decideProvisional(ctx.supa, id, b.action === "validate", actor, new URL(req.url).origin, { estimate: est, reason: typeof b.reason === "string" ? b.reason : null });
    return r.ok ? Response.json({ ok: true, wa: r.waLink }) : Response.json({ error: r.reason }, { status: 409 });
  }
  const id = Number(b.id);
  const status = b.status;
  if (!Number.isSafeInteger(id) || (status !== "em_producao" && status !== "pronta" && status !== "entregue")) return Response.json({ error: "pedido inválido" }, { status: 400 });
  const r = await setOrderStatus(ctx.supa, id, status, actor, new URL(req.url).origin);
  return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.reason }, { status: 409 });
}
