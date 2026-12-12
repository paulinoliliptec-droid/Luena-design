import { staffFromRequest } from "@/lib/staff-auth";
import { priceLine, type Product } from "@/lib/catalog";
import { tgCall } from "@/lib/payments";
import { plainText, routeStaff } from "@/lib/ops-channel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const num = (v: unknown, int = false) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100_000_000 ? (int ? Math.round(n) : n) : NaN;
};

// Criar/editar/desactivar produtos (admin). Alterações de preço avisam a administração no Telegram.
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const { supa } = ctx;
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"}`;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const p = (b.product ?? {}) as Record<string, unknown>;

  const name = typeof p.name === "string" ? p.name.trim().slice(0, 120) : "";
  const quote = p.quote_only === true;
  const price = quote ? null : num(p.price_kz);
  const bulkQty = quote ? null : num(p.bulk_min_qty, true);
  const bulkPrice = quote ? null : num(p.bulk_price_kz);
  if (!name) return Response.json({ error: "O nome é obrigatório." }, { status: 400 });
  if ([price, bulkQty, bulkPrice].some((x) => Number.isNaN(x))) return Response.json({ error: "Valores inválidos." }, { status: 400 });
  if (!quote && price == null) return Response.json({ error: "Indique o preço ou marque «orçamento à medida»." }, { status: 400 });
  if ((bulkQty == null) !== (bulkPrice == null)) return Response.json({ error: "Para preço de quantidade, preencha a quantidade mínima e o preço." }, { status: 400 });
  if (bulkQty != null && bulkQty < 2) return Response.json({ error: "A quantidade mínima deve ser 2 ou mais." }, { status: 400 });

  const row = {
    name, quote_only: quote, price_kz: price, bulk_min_qty: bulkQty, bulk_price_kz: bulkPrice,
    category: typeof p.category === "string" ? p.category.trim().slice(0, 60) || null : null,
    description: typeof p.description === "string" ? p.description.trim().slice(0, 400) || null : null,
    agent_notes: typeof p.agent_notes === "string" ? p.agent_notes.trim().slice(0, 400) || null : null,
    unit: typeof p.unit === "string" && p.unit.trim() ? p.unit.trim().slice(0, 30) : "unidade",
    route_id: Number.isSafeInteger(Number(p.route_id)) && Number(p.route_id) > 0 ? Number(p.route_id) : null,
    active: p.active !== false, sort: Number.isFinite(Number(p.sort)) ? Math.round(Number(p.sort)) : 100,
    updated_by: actor,
  };

  const id = Number(p.id);
  let before: Product | null = null;
  if (Number.isSafeInteger(id) && id > 0) {
    const { data } = await supa.from("catalog_products").select("*").eq("id", id).maybeSingle();
    before = (data as Product) ?? null;
    if (!before) return Response.json({ error: "Produto não encontrado." }, { status: 404 });
  }
  const res = before
    ? await supa.from("catalog_products").update(row).eq("id", id).select("*").single()
    : await supa.from("catalog_products").insert(row).select("*").single();
  if (res.error || !res.data) return Response.json({ error: "Não foi possível guardar." }, { status: 500 });
  const after = res.data as Product;

  const priceChanged = !before || priceLine(before) !== priceLine(after) || before.active !== after.active;
  if (priceChanged) {
    const text = before
      ? `🏷️ <b>Catálogo actualizado</b> por ${esc(actor)}\n<b>${esc(after.name)}</b>${after.active ? "" : " (desactivado)"}\nAntes: ${esc(priceLine(before))}\nAgora: ${esc(priceLine(after))}\nO agente já usa o novo preço.`
      : `🏷️ <b>Novo produto no catálogo</b> por ${esc(actor)}\n<b>${esc(after.name)}</b>: ${esc(priceLine(after))}\nO agente já o conhece.`;
    const { data: recips } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
    const chats = await routeStaff(supa, (recips ?? []).map((r) => r.chat_id), {
      kind: "alerta", flags: ["notify_payments"], key: `catalogo:${after.id}:${Date.now()}`, target: { id: after.id }, summary: plainText(text),
      params: () => ["catálogo", before ? `${after.name}: ${priceLine(after)} (antes: ${priceLine(before)})` : `novo produto ${after.name}: ${priceLine(after)}`],
    });
    await Promise.all(chats.map((chat_id) => tgCall("sendMessage", { chat_id, text, parse_mode: "HTML" })));
  }
  await supa.from("audit_logs").insert({ actor, action: before ? "catalog.update" : "catalog.create", target: after.name, details: { id: after.id } });
  return Response.json({ ok: true, product: after });
}
