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
