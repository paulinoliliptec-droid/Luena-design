import { staffFromRequest } from "@/lib/staff-auth";
import { setDeliveryFee, setOrderStatus } from "@/lib/orders";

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
  const id = Number(b.id);
  const status = b.status;
  if (!Number.isSafeInteger(id) || (status !== "em_producao" && status !== "pronta" && status !== "entregue")) return Response.json({ error: "pedido inválido" }, { status: 400 });
  const r = await setOrderStatus(ctx.supa, id, status, actor, new URL(req.url).origin);
  return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.reason }, { status: 409 });
}
