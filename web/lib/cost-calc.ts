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

export const COST_CATEGORIES = { transporte: "Transporte", horas_extra: "Horas extra", servico_externo: "Serviço externo", outro: "Outro" } as const;
export type CostCategory = keyof typeof COST_CATEGORIES;

export type MarginRow = {
  est_revenue_kz: number | null; est_cost_kz: number | null;
  real_revenue_kz: number | null; real_cost_kz: number | null; closed_at: string | null;
};
export type MarginView = {
  estMargin: number | null; estPct: number | null; realMargin: number | null; realPct: number | null;
  /** Diferença real − estimada (Kz); negativo = custou mais do que o previsto. */
  deviation: number | null; closed: boolean;
};
const pct = (m: number, r: number) => (r > 0 ? Math.round((m / r) * 1000) / 10 : null);
/** Margem estimada (prevista antes da produção) e real (fechada na entrega). */
export function marginView(m: MarginRow | null | undefined): MarginView {
  if (!m) return { estMargin: null, estPct: null, realMargin: null, realPct: null, deviation: null, closed: false };
  const er = Number(m.est_revenue_kz ?? 0);
  const estMargin = m.est_cost_kz != null && m.est_revenue_kz != null ? er - Number(m.est_cost_kz) : null;
  const closed = Boolean(m.closed_at) && m.real_cost_kz != null;
  const rr = Number(m.real_revenue_kz ?? 0);
  const realMargin = closed ? rr - Number(m.real_cost_kz) : null;
  return {
    estMargin, estPct: estMargin != null ? pct(estMargin, er) : null,
    realMargin, realPct: realMargin != null ? pct(realMargin, rr) : null,
    deviation: estMargin != null && realMargin != null ? Math.round((realMargin - estMargin) * 100) / 100 : null, closed,
  };
}

/** Quantidade escrita no portal: "2", "2,5", "0.75". */
export function parseQty(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim().replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? Math.round(n * 1000) / 1000 : null;
}

/** O stock acabou de ficar abaixo do mínimo com este consumo? (avisa só uma vez, na passagem) */
export const crossedMin = (before: number, after: number, min: number) => min > 0 && before > min && after <= min;

