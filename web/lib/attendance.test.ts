import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMonth, luandaParts, monthRangeUtc, weekdayOf } from "./attendance.ts";

const sched = { shift_start: "08:00:00", shift_end: "17:00:00", work_days: [1, 2, 3, 4, 5], late_tolerance_min: 10 };
// Hora de Luanda = UTC+1: 08:05 em Luanda = 07:05Z.
const at = (day: string, hhmmLuanda: string) => {
  const [h, m] = hhmmLuanda.split(":").map(Number);
  return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), h - 1, m)).toISOString();
};
const NOW = new Date("2026-12-31T20:00:00Z");

test("fuso de Luanda e dia da semana", () => {
  assert.deepEqual(luandaParts("2026-12-01T23:30:00Z"), { day: "2026-12-02", min: 30 });
  assert.equal(weekdayOf("2026-12-07"), 1); // segunda
  assert.equal(weekdayOf("2026-12-06"), 7); // domingo
  assert.deepEqual(monthRangeUtc(2026, 12), { from: "2026-11-30T23:00:00.000Z", to: "2026-12-31T23:00:00.000Z" });
});

test("presença, atraso dentro e fora da tolerância, horas extra", () => {
  const { days, summary } = computeMonth({
    year: 2026, month: 12, schedule: sched, now: NOW,
    events: [
      { kind: "in", at: at("2026-12-01", "08:09") }, { kind: "out", at: at("2026-12-01", "17:00") }, // dentro da tolerância
      { kind: "in", at: at("2026-12-02", "08:25") }, { kind: "out", at: at("2026-12-02", "18:30") }, // atraso 25 + extra 90
    ],
  });
  const d1 = days[0], d2 = days[1];
  assert.equal(d1.status, "presente"); assert.equal(d1.lateMin, 0); assert.equal(d1.workedMin, 531);
  assert.equal(d2.status, "atraso"); assert.equal(d2.lateMin, 25); assert.equal(d2.overtimeMin, 90);
  assert.equal(d2.firstIn, "08:25"); assert.equal(d2.lastOut, "18:30");
  assert.equal(summary.lateDays, 1); assert.equal(summary.lateMin, 25); assert.equal(summary.overtimeMin, 90);
});

test("faltas: injustificada por omissão, justificada pelo admin, feriado e fim-de-semana não contam", () => {
  const { days, summary } = computeMonth({
    year: 2026, month: 12, schedule: sched, now: NOW, events: [],
    absences: [{ day: "2026-12-03", kind: "doenca", note: "atestado" }],
    holidays: [{ day: "2026-12-25", name: "Natal" }],
  });
  const by = (d: string) => days.find((x) => x.day === d)!;
  assert.equal(by("2026-12-01").status, "falta");
  assert.equal(by("2026-12-03").status, "doenca");
  assert.equal(by("2026-12-25").status, "feriado");
  assert.equal(by("2026-12-06").status, "folga");
  // Dezembro 2026: 23 dias úteis, menos o Natal = 22; 1 doença → 21 faltas injustificadas.
  assert.equal(summary.scheduledDays, 22);
  assert.equal(summary.justifiedAbsences, 1);
  assert.equal(summary.unjustifiedAbsences, 21);
});

test("domingo trabalhado conta tudo como extra; dias futuros e antes da admissão não são faltas", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  const { days, summary } = computeMonth({
    year: 2026, month: 12, schedule: sched, now, hiredOn: "2026-12-07",
    events: [
      { kind: "in", at: at("2026-12-06", "09:00") }, { kind: "out", at: at("2026-12-06", "12:00") },
      { kind: "in", at: at("2026-12-07", "08:00") }, { kind: "out", at: at("2026-12-07", "17:00") },
      { kind: "in", at: at("2026-12-08", "08:00") }, { kind: "out", at: at("2026-12-08", "17:00"), voided: true },
    ],
  });
  const by = (d: string) => days.find((x) => x.day === d)!;
  assert.equal(by("2026-12-02").status, "antes_admissao");
  assert.equal(by("2026-12-06").status, "antes_admissao");
  assert.equal(by("2026-12-08").missingOut, true); // saída anulada
  assert.equal(by("2026-12-09").status, "falta");
  assert.equal(by("2026-12-10").status, "futuro"); // hoje, turno ainda a decorrer
  assert.equal(by("2026-12-11").status, "futuro");
  assert.equal(summary.unjustifiedAbsences, 1);
});

test("entrada sem saída hoje conta horas até agora", () => {
  const now = new Date(at("2026-12-10", "10:00"));
  const { days } = computeMonth({ year: 2026, month: 12, schedule: sched, now, events: [{ kind: "in", at: at("2026-12-10", "08:00") }] });
  assert.equal(days[9].workedMin, 120);
  assert.equal(days[9].missingOut, false);
});

test("trabalho num domingo (sem admissão) é tudo extra", () => {
  const { days } = computeMonth({
    year: 2026, month: 12, schedule: sched, now: NOW,
    events: [{ kind: "in", at: at("2026-12-06", "09:00") }, { kind: "out", at: at("2026-12-06", "12:00") }],
  });
  assert.equal(days[5].status, "presente"); assert.equal(days[5].overtimeMin, 180);
});
