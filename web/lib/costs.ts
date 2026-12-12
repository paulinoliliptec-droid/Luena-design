// Materiais, custos e rentabilidade (Fase 3). Stock e custo médio são mantidos pela base de dados (trigger).
// Custos internos e margens: só administração (RLS + rotas com { admin: true }).
import type { SupabaseClient } from "@supabase/supabase-js";
import { kzFmt, tgCall } from "./payments.ts";
import { plainText, routeStaff } from "./ops-channel.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export { WORK_HOURS_MONTH, hourlyCost, orderCosts, parseQty, crossedMin, marginView, COST_CATEGORIES, type CostInputs, type CostSummary, type MarginRow, type MarginView, type CostCategory } from "./cost-calc.ts";
import { crossedMin, orderCosts } from "./cost-calc.ts";

/** Fecha a margem real da encomenda: materiais consumidos, mão-de-obra das etapas e outros custos, congelados neste momento. */
export async function closeOrderMargin(supa: SupabaseClient, orderId: number, actor: string): Promise<{ ok: boolean; margin?: number; cost?: number }> {
  const [o, mv, oc, ts, st] = await Promise.all([
    supa.from("orders").select("paid_kz, delivery_fee_kz").eq("id", orderId).maybeSingle(),
    supa.from("material_movements").select("qty, unit_cost_kz").eq("order_id", orderId).eq("kind", "consumo"),
    supa.from("order_costs").select("amount_kz").eq("order_id", orderId),
    supa.from("production_tasks").select("started_at, finished_at, started_by_user, finished_by_user").eq("order_id", orderId),
    supa.from("staff_profiles").select("user_id, base_salary_kz"),
  ]);
  if (!o.data) return { ok: false };
  const sal = new Map((st.data ?? []).map((s) => [s.user_id, s.base_salary_kz as number | null]));
  const c = orderCosts({
    paidKz: o.data.paid_kz, deliveryFeeKz: o.data.delivery_fee_kz,
    materials: (mv.data ?? []) as { qty: number; unit_cost_kz: number | null }[],
    others: (oc.data ?? []) as { amount_kz: number }[],
    labour: (ts.data ?? []).map((t) => ({ minutes: t.started_at && t.finished_at ? (Date.parse(t.finished_at) - Date.parse(t.started_at)) / 60000 : null, baseSalaryKz: sal.get(t.finished_by_user ?? t.started_by_user) ?? null })),
  });
  const { error } = await supa.from("order_margins").upsert({
    order_id: orderId, real_revenue_kz: c.revenue, real_materials_kz: c.materials, real_labour_kz: c.labour, real_others_kz: c.others,
    real_cost_kz: c.total, closed_at: new Date().toISOString(), closed_by: actor.slice(0, 120),
  }, { onConflict: "order_id" });
  if (error) { console.error("margem real:", error.message); return { ok: false }; }
  await supa.from("audit_logs").insert({ actor, action: "order.margin_closed", target: String(orderId), details: { revenue: c.revenue, cost: c.total, margin: c.margin } });
  return { ok: true, margin: c.margin, cost: c.total };
}

// ---------------- Base de dados ----------------

export type Movement = { material_id: number; kind: "entrada" | "consumo" | "ajuste"; qty: number; unit_cost_kz?: number | null; order_id?: number | null; task_id?: number | null; note?: string | null };

/** Regista um movimento de stock e avisa no Telegram (quem tem «Stock») se ficar abaixo do mínimo. */
export async function addMovement(supa: SupabaseClient, m: Movement, actor: string): Promise<{ ok: true; stock: number } | { ok: false; reason: string }> {
  const { data: before } = await supa.from("materials").select("id, name, unit, stock_qty, min_stock, active").eq("id", m.material_id).maybeSingle();
  if (!before || !before.active) return { ok: false, reason: "Material não encontrado." };
  const { error } = await supa.from("material_movements").insert({
    material_id: m.material_id, kind: m.kind, qty: m.qty, unit_cost_kz: m.unit_cost_kz ?? null,
    order_id: m.order_id ?? null, task_id: m.task_id ?? null, note: m.note ?? null, actor: actor.slice(0, 120),
  });
  if (error) return { ok: false, reason: "Não foi possível registar o movimento." };
  const { data: after } = await supa.from("materials").select("stock_qty, unit_cost_kz").eq("id", m.material_id).single();
  const stock = Number(after?.stock_qty ?? 0);
  if (crossedMin(Number(before.stock_qty), stock, Number(before.min_stock))) {
    const { data: rec } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_stock", true);
    const text = `📉 <b>Stock baixo: ${esc(before.name)}</b>\nRestam ${stock} ${esc(before.unit)} (mínimo ${Number(before.min_stock)}).\nÚltimo movimento: ${m.kind} de ${m.qty} por ${esc(actor)}.\nCusto médio actual: ${kzFmt(Number(after?.unit_cost_kz ?? 0))}/${esc(before.unit)}.`;
    const chats = await routeStaff(supa, (rec ?? []).map((r) => r.chat_id), {
      kind: "alerta", flags: ["notify_stock"], key: `stock:${m.material_id}:${Date.now()}`, target: { id: m.material_id }, summary: plainText(text),
      params: () => ["stock baixo", `${before.name}: restam ${stock} ${before.unit} (mínimo ${Number(before.min_stock)})`],
    });
    await Promise.all(chats.map((chat_id) => tgCall("sendMessage", { chat_id, text, parse_mode: "HTML" })));
  }
  return { ok: true, stock };
}
