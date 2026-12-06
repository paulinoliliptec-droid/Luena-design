import { test } from "node:test";
import assert from "node:assert/strict";
import { crossedMin, hourlyCost, orderCosts, parseQty } from "./costs.ts";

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
