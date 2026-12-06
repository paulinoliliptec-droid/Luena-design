// Cálculo de assiduidade (puro, sem rede): presenças, atrasos, faltas e horas extra por dia.
// Angola usa UTC+1 todo o ano (sem horário de verão).
export const LUANDA_OFFSET_MIN = 60;

export type Schedule = {
  shift_start: string; // "08:00" ou "08:00:00"
  shift_end: string;
  work_days: number[]; // 1 = segunda … 7 = domingo
  late_tolerance_min: number;
};
export type AttEvent = { kind: "in" | "out"; at: string; voided?: boolean };
export type Absence = { day: string; kind: string; note?: string | null };
export type DayStatus =
  | "presente" | "atraso" | "falta" | "justificada" | "ferias" | "doenca" | "folga_registada"
  | "folga" | "feriado" | "futuro" | "antes_admissao";

export type DayRow = {
  day: string; weekday: number; status: DayStatus; scheduled: boolean;
  firstIn: string | null; lastOut: string | null; // "HH:MM" hora de Luanda
  workedMin: number; lateMin: number; overtimeMin: number; missingOut: boolean;
  holidayName?: string; absenceNote?: string | null;
};
export type MonthSummary = {
  scheduledDays: number; presentDays: number; lateDays: number; lateMin: number;
  unjustifiedAbsences: number; justifiedAbsences: number; workedMin: number; overtimeMin: number;
};

const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/** Dia local (AAAA-MM-DD) e minutos desde a meia-noite em Luanda. */
export function luandaParts(iso: string): { day: string; min: number } {
  const d = new Date(new Date(iso).getTime() + LUANDA_OFFSET_MIN * 60_000);
  return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
export function luandaToday(now = new Date()): { day: string; min: number } { return luandaParts(now.toISOString()); }
/** 1 = segunda … 7 = domingo */
export function weekdayOf(day: string): number { const w = new Date(`${day}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; }
export function daysOfMonth(year: number, month: number): string[] {
  const n = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${year}-${pad(month)}-${pad(i + 1)}`);
}
/** Intervalo UTC [início, fim) de um mês em hora de Luanda, para consultas. */
export function monthRangeUtc(year: number, month: number): { from: string; to: string } {
  const from = new Date(Date.UTC(year, month - 1, 1) - LUANDA_OFFSET_MIN * 60_000);
  const to = new Date(Date.UTC(year, month, 1) - LUANDA_OFFSET_MIN * 60_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

const ABSENCE_STATUS: Record<string, DayStatus> = {
  justificada: "justificada", injustificada: "falta", ferias: "ferias", doenca: "doenca", folga: "folga_registada",
};

export function computeMonth(opts: {
  year: number; month: number; schedule: Schedule; events: AttEvent[];
  absences?: Absence[]; holidays?: { day: string; name: string }[]; hiredOn?: string | null; now?: Date;
}): { days: DayRow[]; summary: MonthSummary } {
  const { schedule } = opts;
  const start = toMin(schedule.shift_start), end = toMin(schedule.shift_end);
  const today = luandaToday(opts.now);
  const hol = new Map((opts.holidays ?? []).map((h) => [h.day, h.name]));
  const abs = new Map((opts.absences ?? []).map((a) => [a.day, a]));

  const byDay = new Map<string, { kind: "in" | "out"; min: number }[]>();
  for (const e of opts.events) {
    if (e.voided) continue;
    const p = luandaParts(e.at);
    if (!byDay.has(p.day)) byDay.set(p.day, []);
    byDay.get(p.day)!.push({ kind: e.kind, min: p.min });
  }

  const days: DayRow[] = daysOfMonth(opts.year, opts.month).map((day) => {
    const weekday = weekdayOf(day);
    const holidayName = hol.get(day);
    const scheduled = schedule.work_days.includes(weekday) && !holidayName;
    const evs = (byDay.get(day) ?? []).sort((a, b) => a.min - b.min);
    const row: DayRow = { day, weekday, status: "folga", scheduled, firstIn: null, lastOut: null, workedMin: 0, lateMin: 0, overtimeMin: 0, missingOut: false, holidayName };

    // Pares entrada→saída. Uma entrada sem saída conta até agora (hoje) ou fica sem horas (dias passados).
    let openAt: number | null = null; let worked = 0; let firstIn: number | null = null; let lastOut: number | null = null;
    for (const e of evs) {
      if (e.kind === "in") { if (openAt === null) openAt = e.min; if (firstIn === null) firstIn = e.min; }
      else if (openAt !== null) { worked += e.min - openAt; lastOut = e.min; openAt = null; }
    }
    if (openAt !== null) {
      if (day === today.day && today.min > openAt) worked += today.min - openAt;
      else if (day !== today.day) row.missingOut = true;
    }
    row.firstIn = firstIn === null ? null : hhmm(firstIn);
    row.lastOut = lastOut === null ? null : hhmm(lastOut);
    row.workedMin = worked;

    if (opts.hiredOn && day < opts.hiredOn) { row.status = "antes_admissao"; return row; }
    const a = abs.get(day);
    if (a) row.absenceNote = a.note ?? null;

    if (firstIn !== null) {
      if (scheduled) {
        const late = firstIn - start;
        row.lateMin = late > schedule.late_tolerance_min ? late : 0;
        row.overtimeMin = lastOut !== null && lastOut > end ? lastOut - end : 0;
        row.status = row.lateMin > 0 ? "atraso" : "presente";
      } else {
        row.overtimeMin = worked; // dia de folga ou feriado trabalhado: tudo conta como extra
        row.status = "presente";
      }
      return row;
    }
    if (a) { row.status = ABSENCE_STATUS[a.kind] ?? "falta"; return row; }
    if (holidayName) { row.status = "feriado"; return row; }
    if (!scheduled) { row.status = "folga"; return row; }
    const past = day < today.day || (day === today.day && today.min >= end);
    row.status = past ? "falta" : "futuro";
    return row;
  });

  const summary: MonthSummary = { scheduledDays: 0, presentDays: 0, lateDays: 0, lateMin: 0, unjustifiedAbsences: 0, justifiedAbsences: 0, workedMin: 0, overtimeMin: 0 };
  for (const d of days) {
    if (d.status === "antes_admissao") continue;
    if (d.scheduled) summary.scheduledDays++;
    if (d.status === "presente" || d.status === "atraso") summary.presentDays++;
    if (d.status === "atraso") { summary.lateDays++; summary.lateMin += d.lateMin; }
    if (d.status === "falta") summary.unjustifiedAbsences++;
    if (["justificada", "ferias", "doenca", "folga_registada"].includes(d.status)) summary.justifiedAbsences++;
    summary.workedMin += d.workedMin;
    summary.overtimeMin += d.overtimeMin;
  }
  return { days, summary };
}

export const fmtHours = (min: number) => `${Math.floor(min / 60)}h${pad(min % 60)}`;
