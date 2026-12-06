// Horário de atendimento (pedido do Elísio, 6/12): segunda a sábado até às 16:30, hora de Luanda (UTC+1).
// Domingos e feriados: o cliente é avisado de que o pedido é tratado no dia útil seguinte e a equipa só é
// notificada nesse dia. Depois das 16:30 (seg.–sáb.): igual, com resumo na manhã seguinte.
export const WORK_START = process.env.WORK_START ?? "08:00";
export const WORK_END = process.env.WORK_END ?? "16:30";
const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Data e minutos do dia em Luanda (UTC+1, sem hora de Verão). */
function luanda(at: Date) {
  const l = new Date(at.getTime() + 3_600_000);
  return { iso: l.toISOString().slice(0, 10), dow: l.getUTCDay(), min: l.getUTCHours() * 60 + l.getUTCMinutes() };
}
const isWorkingDay = (iso: string, dow: number, holidays: Set<string>) => dow !== 0 && !holidays.has(iso);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export type OffHours = { off: false } | { off: true; reason: "domingo" | "feriado" | "depois_do_fecho" | "antes_da_abertura"; resumeIso: string; resumeLabel: string; resumeAt: Date };

/** Está fora do horário? Se sim, quando recomeça (dia útil seguinte às WORK_START). */
export function offHours(at: Date, holidays: Set<string> = new Set()): OffHours {
  const { iso, dow, min } = luanda(at);
  const working = isWorkingDay(iso, dow, holidays);
  if (working && min >= mins(WORK_START) && min < mins(WORK_END)) return { off: false };
  const reason = dow === 0 ? "domingo" : !working ? "feriado" : min >= mins(WORK_END) ? "depois_do_fecho" : "antes_da_abertura";
  let d = reason === "antes_da_abertura" ? iso : addDays(iso, 1);
  for (let i = 0; i < 14; i++) {
    const dw = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (isWorkingDay(d, dw, holidays)) break;
    d = addDays(d, 1);
  }
  const [y, m, dd] = d.split("-");
  const dw = new Date(`${d}T00:00:00Z`).getUTCDay();
  const resumeAt = new Date(Date.parse(`${d}T${WORK_START}:00Z`) - 3_600_000);
  const quando = d === addDays(iso, 1) ? "amanhã" : DIAS[dw];
  return { off: true, reason, resumeIso: d, resumeAt, resumeLabel: `${quando} (${DIAS[dw]}, ${dd}/${m}/${y}) a partir das ${WORK_START.replace(":", "h")}` };
}

/** Frase para o agente dizer ao cliente (ou null dentro do horário). */
export function clientNotice(o: OffHours): string | null {
  if (!o.off) return null;
  const why = o.reason === "domingo" ? "Hoje é domingo" : o.reason === "feriado" ? "Hoje é feriado" : `O nosso atendimento funciona de segunda a sábado até às ${WORK_END.replace(":", "h")}`;
  return `${why}: o seu pedido fica registado e a equipa dá-lhe seguimento ${o.resumeLabel}.`;
}

// ---------------- Base de dados ----------------
import type { SupabaseClient } from "@supabase/supabase-js";

export async function loadHolidays(supa: SupabaseClient): Promise<Set<string>> {
  const { data } = await supa.from("company_holidays").select("day");
  return new Set((data ?? []).map((h) => String(h.day)));
}

export async function currentOffHours(supa: SupabaseClient, at = new Date()): Promise<OffHours> {
  return offHours(at, await loadHolidays(supa));
}

/** Nota para as respostas das ferramentas do agente (null dentro do horário). */
export async function agentHoursNote(supa: SupabaseClient): Promise<string | null> {
  const n = clientNotice(await currentOffHours(supa).catch(() => ({ off: false as const })));
  return n ? `FORA DO HORÁRIO: não prometas contacto, validação ou produção hoje. Diz ao cliente, com simpatia: «${n}»` : null;
}
