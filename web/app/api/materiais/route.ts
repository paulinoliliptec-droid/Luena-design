import { staffFromRequest } from "@/lib/staff-auth";
import { addMovement, closeOrderMargin, parseQty } from "@/lib/costs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Materiais e custos (só administração): fichas de material, entradas/ajustes de stock e outros custos por encomenda.
// O stock nunca é escrito directamente: muda só através de movimentos (trigger na base de dados).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const { supa, profile, user } = ctx;
  const actor = `${profile.full_name ?? user.email ?? "admin"} (portal)`;
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const bad = (m: string, s = 400) => Response.json({ error: m }, { status: s });
  const num = (v: unknown) => (v === "" || v == null ? null : Number(String(v).replace(",", ".")));

  if (b.action === "save_material") {
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 100) : "";
    const unit = typeof b.unit === "string" && b.unit.trim() ? b.unit.trim().slice(0, 20) : "un";
    const min = num(b.min_stock) ?? 0;
    if (!name || !Number.isFinite(min) || min < 0) return bad("nome e stock mínimo válidos");
    const row: Record<string, unknown> = {
      name, unit, min_stock: min, category: typeof b.category === "string" ? b.category.trim().slice(0, 60) || null : null,
      supplier: typeof b.supplier === "string" ? b.supplier.trim().slice(0, 120) || null : null, active: b.active !== false, updated_at: new Date().toISOString(),
    };
    if (!b.id) {
      const cost = num(b.unit_cost_kz) ?? 0;
      if (!Number.isFinite(cost) || cost < 0) return bad("custo inválido");
      row.unit_cost_kz = cost; // custo inicial; depois passa a ser o médio das entradas
    }
    const { data, error } = b.id
      ? await supa.from("materials").update(row).eq("id", Number(b.id)).select("id").single()
      : await supa.from("materials").insert(row).select("id").single();
    if (error) return bad(/unique|duplicate/i.test(error.message) ? "Já existe um material com esse nome." : "Não foi possível guardar.", 409);
    await supa.from("audit_logs").insert({ actor, action: b.id ? "material.update" : "material.create", target: name, details: row });
    // Stock inicial entra como movimento, para ficar no histórico.
    const initial = parseQty(b.initial_stock);
    if (!b.id && initial) await addMovement(supa, { material_id: data.id, kind: "entrada", qty: initial, unit_cost_kz: num(b.unit_cost_kz), note: "Stock inicial" }, actor);
    return Response.json({ ok: true, id: data.id });
  }

  if (b.action === "movement") {
    const kind = b.kind;
    if (kind !== "entrada" && kind !== "ajuste" && kind !== "consumo") return bad("tipo inválido");
    let qty: number | null;
    if (kind === "ajuste") { const q = num(b.qty); qty = q != null && Number.isFinite(q) && q !== 0 && Math.abs(q) <= 1_000_000 ? q : null; }
    else qty = parseQty(b.qty);
    if (!qty) return bad("quantidade inválida");
    const cost = num(b.unit_cost_kz);
    if (kind === "entrada" && (cost == null || !Number.isFinite(cost) || cost < 0)) return bad("indique o custo unitário da compra");
    if (kind === "ajuste" && !(typeof b.note === "string" && b.note.trim())) return bad("o ajuste exige motivo");
    const r = await addMovement(supa, {
      material_id: Number(b.material_id), kind, qty, unit_cost_kz: kind === "entrada" ? cost : null,
      order_id: b.order_id ? Number(b.order_id) : null, note: typeof b.note === "string" ? b.note.trim().slice(0, 300) : null,
    }, actor);
    return r.ok ? Response.json({ ok: true, stock: r.stock }) : bad(r.reason, 409);
  }

  if (b.action === "order_cost") {
    const amount = num(b.amount_kz);
    const label = typeof b.label === "string" ? b.label.trim().slice(0, 120) : "";
    if (!label || amount == null || !Number.isFinite(amount) || amount < 0 || amount > 100_000_000) return bad("descrição e valor válidos");
    const category = ["transporte", "horas_extra", "servico_externo", "outro"].includes(String(b.category)) ? String(b.category) : "outro";
    const { error } = await supa.from("order_costs").insert({ order_id: Number(b.order_id), label, amount_kz: amount, actor, category });
    if (error) return bad("Não foi possível guardar.", 409);
    await supa.from("audit_logs").insert({ actor, action: "order.cost", target: String(b.order_id), details: { label, amount } });
    return Response.json({ ok: true });
  }
  if (b.action === "close_margin") {
    const id = Number(b.order_id);
    const { data: o } = await supa.from("orders").select("status").eq("id", id).maybeSingle();
    if (!o) return bad("Encomenda não encontrada.", 404);
    if (o.status !== "entregue") return bad("A margem real só se fecha depois de a encomenda ser entregue.", 409);
    const r = await closeOrderMargin(supa, id, actor);
    return r.ok ? Response.json({ ok: true, margin: r.margin }) : bad("Não foi possível calcular.", 500);
  }

  if (b.action === "order_product") {
    const id = Number(b.order_id);
    const pid = b.product_id ? Number(b.product_id) : null;
    const qty = b.quantity != null && b.quantity !== "" ? Math.round(Number(b.quantity)) : null;
    if ((pid != null && !Number.isSafeInteger(pid)) || (qty != null && (!Number.isSafeInteger(qty) || qty <= 0 || qty > 1_000_000))) return bad("produto e quantidade válidos");
    const patch: Record<string, unknown> = { product_id: pid };
    if (qty != null) patch.quantity = qty;
    const { error } = await supa.from("orders").update(patch).eq("id", id);
    if (error) return bad("Não foi possível guardar.", 409);
    await supa.from("audit_logs").insert({ actor, action: "order.product", target: String(id), details: patch });
    return Response.json({ ok: true });
  }
  return bad("acção desconhecida");
}
