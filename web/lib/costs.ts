// Materiais, custos e rentabilidade (Fase 3). Stock e custo médio são mantidos pela base de dados (trigger).
// Custos internos e margens: só administração (RLS + rotas com { admin: true }).
import type { SupabaseClient } from "@supabase/supabase-js";
import { kzFmt, tgCall } from "./payments.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export { WORK_HOURS_MONTH, hourlyCost, orderCosts, parseQty, crossedMin, type CostInputs, type CostSummary } from "./cost-calc.ts";
import { crossedMin } from "./cost-calc.ts";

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
    await Promise.all((rec ?? []).map((r) => tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML" })));
  }
  return { ok: true, stock };
}
