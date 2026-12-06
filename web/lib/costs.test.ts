import { test } from "node:test";
import assert from "node:assert/strict";
import { crossedMin, hourlyCost, marginView, orderCosts, parseQty } from "./costs.ts";

test("margem da encomenda", () => {
  const c = orderCosts({
    paidKz: 150000, deliveryFeeKz: 5000,
    materials: [{ qty: 10, unit_cost_kz: 2500 }, { qty: 2.5, unit_cost_kz: 4000 }],
    others: [{ amount_kz: 3000 }],
    labour: [{ minutes: 176 * 60, baseSalaryKz: 176000 }], // 176 h a 1.000 Kz/h
  });
  assert.equal(c.revenue, 155000);
  assert.equal(c.materials, 35000);
  assert.equal(c.labour, 176000);
  assert.equal(c.others, 3000);
  assert.equal(c.margin, 155000 - 214000);
  assert.equal(orderCosts({ paidKz: null, materials: [], others: [], labour: [] }).marginPct, null);
});

test("custo/hora e quantidades", () => {
  assert.equal(hourlyCost(176000), 1000);
  assert.equal(hourlyCost(null), 0);
  assert.equal(parseQty("2,5"), 2.5);
  assert.equal(parseQty("0"), null);
  assert.equal(parseQty("abc"), null);
});

test("aviso de stock só na passagem do mínimo", () => {
  assert.equal(crossedMin(12, 9, 10), true);
  assert.equal(crossedMin(9, 8, 10), false);
  assert.equal(crossedMin(12, 11, 10), false);
  assert.equal(crossedMin(5, 0, 0), false);
});

test("margem estimada vs real", () => {
  assert.deepEqual(marginView(null), { estMargin: null, estPct: null, realMargin: null, realPct: null, deviation: null, closed: false });
  // estimada só com receita (sem custo previsto): não há estimativa
  assert.equal(marginView({ est_revenue_kz: 100000, est_cost_kz: null, real_revenue_kz: null, real_cost_kz: null, closed_at: null }).estMargin, null);
  const open = marginView({ est_revenue_kz: 150000, est_cost_kz: 90000, real_revenue_kz: null, real_cost_kz: null, closed_at: null });
  assert.equal(open.estMargin, 60000); assert.equal(open.estPct, 40); assert.equal(open.realMargin, null); assert.equal(open.closed, false);
  const done = marginView({ est_revenue_kz: 150000, est_cost_kz: 90000, real_revenue_kz: 155000, real_cost_kz: 110000, closed_at: "2026-12-06T10:00:00Z" });
  assert.equal(done.realMargin, 45000); assert.equal(done.realPct, 29); assert.equal(done.deviation, -15000); assert.equal(done.closed, true);
});
