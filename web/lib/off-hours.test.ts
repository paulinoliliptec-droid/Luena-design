import { test } from "node:test";
import assert from "node:assert/strict";
import { clientNotice, offHours } from "./off-hours.ts";

// Horas em UTC; Luanda = UTC+1.
test("dentro do horário (sábado 10h Luanda)", () => {
  assert.equal(offHours(new Date("2026-12-05T09:00:00Z")).off, false);
});
test("domingo → segunda às 08h, e a equipa só é avisada na segunda", () => {
  const o = offHours(new Date("2026-12-06T15:00:00Z"));
  assert.ok(o.off && o.reason === "domingo" && o.resumeIso === "2026-12-07");
  assert.ok(o.off && o.resumeAt.toISOString() === "2026-12-07T07:00:00.000Z");
  assert.match(clientNotice(o)!, /domingo.*amanhã \(segunda-feira, 07\/12\/2026\)/);
});
test("segunda 16:30 Luanda já é fora do horário → terça", () => {
  const o = offHours(new Date("2026-12-07T15:30:00Z"));
  assert.ok(o.off && o.reason === "depois_do_fecho" && o.resumeIso === "2026-12-08");
  assert.equal(offHours(new Date("2026-12-07T15:29:00Z")).off, false);
});
test("sábado depois do fecho salta o domingo", () => {
  const o = offHours(new Date("2026-12-05T17:00:00Z"));
  assert.ok(o.off && o.resumeIso === "2026-12-07");
});
test("feriado à segunda → terça", () => {
  const o = offHours(new Date("2026-12-06T12:00:00Z"), new Set(["2026-12-07"]));
  assert.ok(o.off && o.resumeIso === "2026-12-08");
  const f = offHours(new Date("2026-12-25T10:00:00Z"), new Set(["2026-12-25"]));
  assert.ok(f.off && f.reason === "feriado" && f.resumeIso === "2026-12-26");
});
test("de madrugada recomeça no próprio dia", () => {
  const o = offHours(new Date("2026-12-08T05:00:00Z"));
  assert.ok(o.off && o.reason === "antes_da_abertura" && o.resumeIso === "2026-12-08");
});
