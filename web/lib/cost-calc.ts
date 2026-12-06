// Cálculos de custos e margens, sem dependências de servidor (usados no portal e nas rotas).
export const WORK_HOURS_MONTH = 22 * 8; // base para o custo/hora estimado a partir do salário base


/** Custo/hora estimado de um funcionário a partir do salário base mensal. */
export const hourlyCost = (baseSalaryKz: number | null | undefined) => (baseSalaryKz && baseSalaryKz > 0 ? baseSalaryKz / WORK_HOURS_MONTH : 0);

export type CostInputs = {
  paidKz: number | null; deliveryFeeKz?: number | null;
  materials: { qty: number; unit_cost_kz: number | null }[];
  others: { amount_kz: number }[];
  labour: { minutes: number | null; baseSalaryKz: number | null }[];
};
export type CostSummary = { revenue: number; materials: number; labour: number; others: number; total: number; margin: number; marginPct: number | null };

/** Receita (pago + taxa de entrega) menos materiais, mão-de-obra estimada e outros custos. */
export function orderCosts(i: CostInputs): CostSummary {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const revenue = (Number(i.paidKz) || 0) + (Number(i.deliveryFeeKz) || 0);
  const materials = i.materials.reduce((s, m) => s + Number(m.qty) * (Number(m.unit_cost_kz) || 0), 0);
  const labour = i.labour.reduce((s, l) => s + ((l.minutes ?? 0) / 60) * hourlyCost(l.baseSalaryKz), 0);
  const others = i.others.reduce((s, o) => s + (Number(o.amount_kz) || 0), 0);
  const total = materials + labour + others;
  return { revenue: r2(revenue), materials: r2(materials), labour: r2(labour), others: r2(others), total: r2(total), margin: r2(revenue - total), marginPct: revenue > 0 ? Math.round(((revenue - total) / revenue) * 1000) / 10 : null };
}

/** Quantidade escrita no portal: "2", "2,5", "0.75". */
export function parseQty(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim().replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? Math.round(n * 1000) / 1000 : null;
}

/** O stock acabou de ficar abaixo do mínimo com este consumo? (avisa só uma vez, na passagem) */
export const crossedMin = (before: number, after: number, min: number) => min > 0 && before > min && after <= min;

