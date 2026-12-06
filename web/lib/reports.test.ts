import { test } from "node:test";
import assert from "node:assert/strict";
import { periodRange } from "./reports.ts";

test("dia: desde a meia-noite de Luanda; à segunda inclui o domingo", () => {
  const sab = periodRange("dia", new Date("2026-12-05T16:05:00Z"));
  assert.equal(sab.from.toISOString(), "2026-12-04T23:00:00.000Z");
  const seg = periodRange("dia", new Date("2026-12-07T16:05:00Z"));
  assert.equal(seg.from.toISOString(), "2026-12-05T23:00:00.000Z");
});
test("semana: desde segunda", () => {
  assert.equal(periodRange("semana", new Date("2026-12-12T16:15:00Z")).from.toISOString(), "2026-12-06T23:00:00.000Z");
});
test("mês: o mês anterior completo", () => {
  const r = periodRange("mes", new Date("2027-01-01T07:00:00Z"));
  assert.equal(r.from.toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(r.to.toISOString(), "2026-12-31T23:00:00.000Z");
  assert.equal(r.label, "Dezembro de 2026");
});

import { marginLine } from "./reports.ts";
test("relatório: linha da margem real", () => {
  assert.equal(marginLine([]), null);
  const l = marginLine([
    { est_revenue_kz: 150000, est_cost_kz: 90000, real_revenue_kz: 150000, real_cost_kz: 100000, closed_at: "2026-12-06T10:00:00Z" },
    { est_revenue_kz: 50000, est_cost_kz: null, real_revenue_kz: 50000, real_cost_kz: 20000, closed_at: "2026-12-06T11:00:00Z" },
  ])!;
  assert.match(l, /80\.000 Kz/); assert.match(l, /\(40%\)/); assert.match(l, /-10\.000 Kz face ao estimado \(1\)/);
});
