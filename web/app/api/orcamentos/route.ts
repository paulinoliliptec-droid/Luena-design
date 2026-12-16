import { staffFromRequest } from "@/lib/staff-auth";
import { ELISIO_CHAT } from "@/lib/quotes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Portal (só admin): ligar/desligar «autorizado a dar preço» de uma pessoa do Telegram. O Elísio fica sempre ligado.
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const chat = Number(b.chat_id);
  if (!Number.isSafeInteger(chat) || typeof b.can_price !== "boolean") return Response.json({ error: "pedido inválido" }, { status: 400 });
  if (chat === ELISIO_CHAT && !b.can_price) return Response.json({ error: "O Elísio está sempre autorizado a dar preço." }, { status: 409 });
  const { data, error } = await ctx.supa.from("telegram_recipients").update({ can_price: b.can_price }).eq("chat_id", chat).eq("status", "approved").select("chat_id, name").maybeSingle();
  if (error || !data) return Response.json({ error: "Pessoa não encontrada ou não aprovada no Telegram." }, { status: 404 });
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"} (portal)`;
  await ctx.supa.from("audit_logs").insert({ actor, action: "pricing.delegate", target: `tg:${chat}`, details: { name: data.name, can_price: b.can_price } });
  return Response.json({ ok: true });
}
