"use client";
// Portal do funcionário (ponto, assiduidade, remuneração) e gestão de equipa/salários para o admin.
// Acesso aos dados garantido por RLS: cada funcionário só lê o que é seu; o admin lê e gere tudo.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeMonth, fmtHours, luandaParts, luandaToday, monthRangeUtc, weekdayOf, type DayRow, type DayStatus } from "@/lib/attendance";

type Profile = {
  user_id: string; email: string | null; full_name: string | null; role: string; department: string | null; active: boolean;
  job_title: string | null; phone: string | null; shift_start: string; shift_end: string; work_days: number[];
  late_tolerance_min: number; base_salary_kz: number | null; remote_allowed: boolean; hired_on: string | null;
};
type Ev = { id: number; kind: "in" | "out"; at: string; source: string; voided: boolean; note: string | null };
type Payslip = {
  id?: number; user_id: string; period: string; base_kz: number; allowances_kz: number; overtime_hours: number; overtime_kz: number;
  bonus_kz: number; deductions_kz: number; net_kz: number; notes: string | null; source?: string;
};

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const MONTHS_FULL = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const WD = ["", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
export const DEPT_LABEL: Record<string, string> = {
  administracao: "Administração", operacoes: "Operações", brindes: "Brindes",
  impressao_estampagem: "Impressão e estampagem", corte_costura: "Corte e costura",
};
const ROLE_LABEL: Record<string, string> = { admin: "Administrador", section_lead: "Responsável de secção", employee: "Funcionário" };
const STATUS: Record<DayStatus, { l: string; c: string }> = {
  presente: { l: "Presente", c: "st-ok" }, atraso: { l: "Atraso", c: "st-late" }, falta: { l: "Falta", c: "st-abs" },
  justificada: { l: "Falta justificada", c: "st-just" }, ferias: { l: "Férias", c: "st-just" }, doenca: { l: "Doença", c: "st-just" },
  folga_registada: { l: "Folga", c: "st-just" }, folga: { l: "Descanso", c: "st-off" }, feriado: { l: "Feriado", c: "st-off" },
  futuro: { l: "—", c: "st-future" }, antes_admissao: { l: "—", c: "st-future" },
};
const BAR_COLOR: Record<string, string> = { "st-ok": "#1fa855", "st-late": "#f28f3f", "st-abs": "#d92d20", "st-just": "#26a9e0", "st-off": "#b8bdd0", "st-future": "#e3e6f0" };
const kz = (n: number | null | undefined) => `${String(Math.round(Number(n ?? 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const n0 = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const PROFILE_COLS = "user_id, email, full_name, role, department, active, job_title, phone, shift_start, shift_end, work_days, late_tolerance_min, base_salary_kz, remote_allowed, hired_on";

async function api(sb: SupabaseClient, path: string, body: unknown): Promise<{ ok: boolean; data: any }> {
  const { data } = await sb.auth.getSession();
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify(body),
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

// ---------------- Gráfico de barras (SVG simples, sem bibliotecas) ----------------
export type Bar = { label: string; segments: { value: number; color: string; name: string }[]; title?: string };
export function BarChart({ bars, height = 180, format, refLine }: { bars: Bar[]; height?: number; format: (n: number) => string; refLine?: { value: number; label: string } }) {
  const max = Math.max(1, refLine?.value ?? 0, ...bars.map((b) => b.segments.reduce((s, x) => s + x.value, 0))) * 1.1;
  const W = Math.max(320, bars.length * 26), H = height, pad = { l: 8, r: 8, t: 10, b: 22 };
  const bw = (W - pad.l - pad.r) / bars.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const legend = Array.from(new Map(bars.flatMap((b) => b.segments).map((s) => [s.name, s.color])).entries());
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Gráfico" preserveAspectRatio="none">
        {refLine && <g><line x1={pad.l} x2={W - pad.r} y1={y(refLine.value)} y2={y(refLine.value)} className="chart-ref" /></g>}
        {bars.map((b, i) => {
          let acc = 0;
          return (
            <g key={i}>
              <title>{b.title ?? `${b.label}: ${format(b.segments.reduce((s, x) => s + x.value, 0))}`}</title>
              {b.segments.map((s, j) => {
                const y0 = y(acc), y1 = y(acc + s.value); acc += s.value;
                return s.value > 0 ? <rect key={j} x={pad.l + i * bw + bw * 0.15} width={bw * 0.7} y={y1} height={Math.max(0, y0 - y1)} rx={2} fill={s.color} /> : null;
              })}
              <text x={pad.l + i * bw + bw / 2} y={H - 6} textAnchor="middle" className="chart-x">{b.label}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="chart-legend">
        {legend.map(([name, color]) => <span key={name}><i style={{ background: color }} />{name}</span>)}
        {refLine && <span><i className="chart-ref-key" />{refLine.label}</span>}
      </figcaption>
    </figure>
  );
}

function MonthPicker({ y, m, set }: { y: number; m: number; set: (y: number, m: number) => void }) {
  const prev = () => (m === 1 ? set(y - 1, 12) : set(y, m - 1));
  const next = () => (m === 12 ? set(y + 1, 1) : set(y, m + 1));
  return (
    <div className="rh-picker">
      <button onClick={prev} aria-label="Mês anterior">‹</button>
      <strong>{MONTHS_FULL[m - 1]} {y}</strong>
      <button onClick={next} aria-label="Mês seguinte">›</button>
    </div>
  );
}

// ---------------- Ponto e assiduidade ----------------
export function Assiduidade({ sb, userId, me, canClock, adminTools }: { sb: SupabaseClient; userId: string; me: { id: string }; canClock: boolean; adminTools: boolean }) {
  const t = luandaToday();
  const [y, setY] = useState(+t.day.slice(0, 4));
  const [m, setM] = useState(+t.day.slice(5, 7));
  const [prof, setProf] = useState<Profile | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [absences, setAbsences] = useState<{ day: string; kind: string; note: string | null }[]>([]);
  const [holidays, setHolidays] = useState<{ day: string; name: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    const { from, to } = monthRangeUtc(y, m);
    const first = `${y}-${String(m).padStart(2, "0")}-01`;
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const [p, e, a, h] = await Promise.all([
      sb.from("staff_profiles").select(PROFILE_COLS).eq("user_id", userId).maybeSingle(),
      sb.from("attendance_events").select("id, kind, at, source, voided, note").eq("user_id", userId).gte("at", from).lt("at", to).order("at"),
      sb.from("attendance_absences").select("day, kind, note").eq("user_id", userId).gte("day", first).lte("day", last),
      sb.from("company_holidays").select("day, name").gte("day", first).lte("day", last),
    ]);
    setProf((p.data as Profile) ?? null);
    setEvents((e.data as Ev[]) ?? []);
    setAbsences(a.data ?? []);
    setHolidays(h.data ?? []);
  }, [sb, userId, y, m]);
  useEffect(() => { load(); }, [load, tick]);
  useEffect(() => { const i = setInterval(() => setTick((x) => x + 1), 60_000); return () => clearInterval(i); }, []);

  const calc = useMemo(() => prof && computeMonth({
    year: y, month: m, events, absences, holidays, hiredOn: prof.hired_on,
    schedule: { shift_start: prof.shift_start, shift_end: prof.shift_end, work_days: prof.work_days, late_tolerance_min: prof.late_tolerance_min },
  }), [prof, events, absences, holidays, y, m]);

  const todayEvents = events.filter((e) => !e.voided && luandaParts(e.at).day === t.day);
  const lastToday = todayEvents[todayEvents.length - 1];
  const nextKind: "in" | "out" = lastToday?.kind === "in" ? "out" : "in";

  async function clock() {
    setBusy(true); setMsg(null);
    const pos = await new Promise<GeolocationPosition | null>((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(res, () => res(null), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 });
    });
    const r = await api(sb, "/api/ponto", { kind: nextKind, lat: pos?.coords.latitude, lng: pos?.coords.longitude, accuracy: pos?.coords.accuracy });
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: nextKind === "in" ? "Entrada registada. Bom trabalho!" : "Saída registada. Até amanhã!" } : { ok: false, text: r.data.error ?? "Não foi possível registar." });
    load();
  }

  async function classify(day: string, kind: string) {
    if (!kind) await sb.from("attendance_absences").delete().eq("user_id", userId).eq("day", day);
    else await sb.from("attendance_absences").upsert({ user_id: userId, day, kind, created_by: me.id }, { onConflict: "user_id,day" });
    load();
  }
  async function addEvent(day: string, time: string, kind: "in" | "out") {
    if (!/^\d{2}:\d{2}$/.test(time)) return;
    const [hh, mm] = time.split(":").map(Number);
    const at = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), hh - 1, mm)).toISOString(); // Luanda = UTC+1
    const { error } = await sb.from("attendance_events").insert({ user_id: userId, kind, at, source: "admin", created_by: me.id, note: "Lançado pelo admin" });
    setMsg(error ? { ok: false, text: "Não foi possível lançar (já existe uma marcação igual?)." } : null);
    load();
  }
  async function voidEvent(id: number, voided: boolean) {
    await sb.from("attendance_events").update({ voided }).eq("id", id);
    load();
  }

  if (!prof || !calc) return <p className="staff-intro">A carregar…</p>;
  const s = calc.summary;
  const shiftMin = (() => { const [a, b] = [prof.shift_start, prof.shift_end].map((x) => { const [h, mi] = x.split(":").map(Number); return h * 60 + mi; }); return b - a; })();
  const bars: Bar[] = calc.days.map((d) => ({
    label: String(+d.day.slice(8)),
    title: `${d.day.slice(8)}/${d.day.slice(5, 7)} · ${STATUS[d.status].l} · ${fmtHours(d.workedMin)}`,
    segments: d.workedMin > 0
      ? [{ value: (d.workedMin - d.overtimeMin) / 60, color: BAR_COLOR[STATUS[d.status].c], name: "Horas normais" }, { value: d.overtimeMin / 60, color: "#2e3191", name: "Horas extra" }]
      : [{ value: d.status === "falta" ? 0.25 : 0, color: BAR_COLOR["st-abs"], name: "Falta" }],
  }));

  return (
    <div className="rh">
      {canClock && (
        <section className="clock-card">
          <div>
            <span className="clock-kicker">Hoje · {WD[weekdayOf(t.day)]} {t.day.slice(8)}/{t.day.slice(5, 7)}</span>
            <strong className="clock-time">{String(Math.floor(t.min / 60)).padStart(2, "0")}:{String(t.min % 60).padStart(2, "0")}</strong>
            <span className="clock-sub">Horário {prof.shift_start.slice(0, 5)}–{prof.shift_end.slice(0, 5)} · {todayEvents.length ? todayEvents.map((e) => `${e.kind === "in" ? "Entrada" : "Saída"} ${String(Math.floor(luandaParts(e.at).min / 60)).padStart(2, "0")}:${String(luandaParts(e.at).min % 60).padStart(2, "0")}`).join(" · ") : "Ainda sem marcações"}</span>
          </div>
          <button className={`btn clock-btn ${nextKind === "in" ? "clock-in" : "clock-out"}`} onClick={clock} disabled={busy}>
            {busy ? "A registar…" : nextKind === "in" ? "Marcar entrada" : "Marcar saída"}
          </button>
          {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
        </section>
      )}
      {!canClock && msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}

      <MonthPicker y={y} m={m} set={(a, b) => { setY(a); setM(b); setOpen(null); }} />
      <div className="kpi-grid kpi-static">
        <div className="kpi"><span>Dias presentes</span><strong>{s.presentDays}<small> / {s.scheduledDays}</small></strong></div>
        <div className={`kpi ${s.lateDays ? "kpi-warn" : ""}`}><span>Atrasos</span><strong>{s.lateDays}<small> · {fmtHours(s.lateMin)}</small></strong></div>
        <div className={`kpi ${s.unjustifiedAbsences ? "kpi-alert" : ""}`}><span>Faltas injustificadas</span><strong>{s.unjustifiedAbsences}</strong></div>
        <div className="kpi"><span>Faltas justificadas / férias</span><strong>{s.justifiedAbsences}</strong></div>
        <div className="kpi"><span>Horas trabalhadas</span><strong>{fmtHours(s.workedMin)}</strong></div>
        <div className="kpi kpi-navy"><span>Horas extra</span><strong>{fmtHours(s.overtimeMin)}</strong></div>
      </div>

      <section className="rh-panel">
        <h2>Horas por dia</h2>
        <BarChart bars={bars} format={(v) => fmtHours(Math.round(v * 60))} refLine={{ value: shiftMin / 60, label: "Horário normal" }} />
      </section>

      <section className="rh-panel">
        <h2>Registo diário</h2>
        <table className="rh-table">
          <thead><tr><th>Dia</th><th>Estado</th><th>Entrada</th><th>Saída</th><th>Horas</th><th>Atraso</th><th>Extra</th></tr></thead>
          <tbody>
            {calc.days.filter((d) => d.status !== "antes_admissao").map((d) => (
              <DayLine key={d.day} d={d} open={open === d.day} toggle={() => setOpen(open === d.day ? null : d.day)}
                events={events.filter((e) => luandaParts(e.at).day === d.day)} adminTools={adminTools}
                classify={classify} addEvent={addEvent} voidEvent={voidEvent} />
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function DayLine({ d, open, toggle, events, adminTools, classify, addEvent, voidEvent }: {
  d: DayRow; open: boolean; toggle: () => void; events: Ev[]; adminTools: boolean;
  classify: (day: string, kind: string) => void; addEvent: (day: string, time: string, kind: "in" | "out") => void; voidEvent: (id: number, v: boolean) => void;
}) {
  const [time, setTime] = useState("08:00");
  const [kind, setKind] = useState<"in" | "out">("in");
  const st = STATUS[d.status];
  return (
    <>
      <tr className={`rh-row ${open ? "open" : ""}`} onClick={toggle}>
        <td>{WD[d.weekday]} {d.day.slice(8)}</td>
        <td><span className={`st ${st.c}`}>{d.holidayName ?? st.l}</span>{d.missingOut && <span className="st st-late" title="Entrada sem saída">sem saída</span>}</td>
        <td>{d.firstIn ?? "—"}</td><td>{d.lastOut ?? "—"}</td>
        <td>{d.workedMin ? fmtHours(d.workedMin) : "—"}</td>
        <td>{d.lateMin ? `${d.lateMin} min` : "—"}</td>
        <td>{d.overtimeMin ? fmtHours(d.overtimeMin) : "—"}</td>
      </tr>
      {open && (
        <tr className="rh-detail"><td colSpan={7}>
          <div className="rh-detail-in">
            <div>
              <strong>Marcações</strong>
              {events.length === 0 ? <p className="staff-note">Sem marcações neste dia.</p> : (
                <ul className="rh-events">
                  {events.map((e) => {
                    const p = luandaParts(e.at);
                    return (
                      <li key={e.id} className={e.voided ? "voided" : ""}>
                        {e.kind === "in" ? "Entrada" : "Saída"} {String(Math.floor(p.min / 60)).padStart(2, "0")}:{String(p.min % 60).padStart(2, "0")}
                        <small> · {e.source === "portal" ? "portal" : e.source === "machine" ? "máquina" : e.source === "admin" ? "admin" : "importação"}{e.voided ? " · anulada" : ""}</small>
                        {adminTools && <button className="link-btn" onClick={() => voidEvent(e.id, !e.voided)}>{e.voided ? "repor" : "anular"}</button>}
                      </li>
                    );
                  })}
                </ul>
              )}
              {d.absenceNote && <p className="staff-note">Nota: {d.absenceNote}</p>}
            </div>
            {adminTools && (
              <div className="rh-admin">
                <label>Classificar o dia
                  <select defaultValue="" onChange={(e) => classify(d.day, e.target.value)}>
                    <option value="">— escolher (vazio = limpar) —</option>
                    <option value="justificada">Falta justificada</option><option value="injustificada">Falta injustificada</option>
                    <option value="ferias">Férias</option><option value="doenca">Doença</option><option value="folga">Folga</option>
                  </select>
                </label>
                <div className="rh-add">
                  <select value={kind} onChange={(e) => setKind(e.target.value as "in" | "out")}><option value="in">Entrada</option><option value="out">Saída</option></select>
                  <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  <button className="btn btn-sm btn-ghost" onClick={() => addEvent(d.day, time, kind)}>Lançar marcação</button>
                </div>
              </div>
            )}
          </div>
        </td></tr>
      )}
    </>
  );
}

// ---------------- Remuneração ----------------
export function Remuneracao({ sb, userId }: { sb: SupabaseClient; userId: string }) {
  const [y, setY] = useState(+luandaToday().day.slice(0, 4));
  const [rows, setRows] = useState<Payslip[] | null>(null);
  useEffect(() => {
    sb.from("payslips").select("*").eq("user_id", userId).gte("period", `${y}-01-01`).lte("period", `${y}-12-01`).order("period")
      .then(({ data }) => setRows((data as Payslip[]) ?? []));
  }, [sb, userId, y]);
  if (!rows) return <p className="staff-intro">A carregar…</p>;
  const byMonth = new Map(rows.map((r) => [+r.period.slice(5, 7), r]));
  const total = rows.reduce((s, r) => s + n0(r.net_kz), 0);
  const otH = rows.reduce((s, r) => s + n0(r.overtime_hours), 0);
  const otKz = rows.reduce((s, r) => s + n0(r.overtime_kz), 0);
  const bars: Bar[] = MONTHS.map((l, i) => {
    const r = byMonth.get(i + 1);
    return {
      label: l, title: r ? `${MONTHS_FULL[i]}: líquido ${kz(r.net_kz)}` : `${MONTHS_FULL[i]}: sem recibo`,
      segments: r ? [
        { value: n0(r.base_kz) + n0(r.allowances_kz), color: "#2e3191", name: "Base e subsídios" },
        { value: n0(r.overtime_kz), color: "#f28f3f", name: "Horas extra" },
        { value: n0(r.bonus_kz), color: "#fdc90e", name: "Prémios" },
      ] : [],
    };
  });
  return (
    <div className="rh">
      <div className="rh-picker">
        <button onClick={() => setY(y - 1)} aria-label="Ano anterior">‹</button><strong>{y}</strong><button onClick={() => setY(y + 1)} aria-label="Ano seguinte">›</button>
      </div>
      <div className="kpi-grid kpi-static">
        <div className="kpi kpi-navy"><span>Total líquido recebido em {y}</span><strong>{kz(total)}</strong></div>
        <div className="kpi"><span>Média mensal</span><strong>{kz(rows.length ? total / rows.length : 0)}</strong></div>
        <div className="kpi"><span>Horas extra pagas</span><strong>{otH.toLocaleString("pt-PT")} h</strong></div>
        <div className="kpi"><span>Valor das horas extra</span><strong>{kz(otKz)}</strong></div>
      </div>
      <section className="rh-panel">
        <h2>Remuneração bruta por mês</h2>
        {rows.length ? <BarChart bars={bars} format={kz} /> : <p className="staff-note">Ainda não há recibos lançados para {y}.</p>}
      </section>
      {rows.length > 0 && (
        <section className="rh-panel">
          <h2>Recibos</h2>
          <table className="rh-table">
            <thead><tr><th>Mês</th><th>Base</th><th>Subsídios</th><th>Horas extra</th><th>Prémios</th><th>Descontos</th><th>Líquido</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.period}>
                  <td>{MONTHS_FULL[+r.period.slice(5, 7) - 1]}</td><td>{kz(r.base_kz)}</td><td>{kz(r.allowances_kz)}</td>
                  <td>{kz(r.overtime_kz)}{n0(r.overtime_hours) ? <small> ({r.overtime_hours} h)</small> : null}</td>
                  <td>{kz(r.bonus_kz)}</td><td>−{kz(r.deductions_kz)}</td><td><strong>{kz(r.net_kz)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

// ---------------- Equipa (admin) ----------------
export function Equipa({ sb, me }: { sb: SupabaseClient; me: { id: string } }) {
  const [list, setList] = useState<Profile[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<"perfil" | "ponto" | "salario">("perfil");
  const [inviting, setInviting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    const { data } = await sb.from("staff_profiles").select(PROFILE_COLS).order("active", { ascending: false }).order("full_name");
    setList((data as Profile[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setMsg(null);
    const r = await api(sb, "/api/equipa", { action: "invite", ...Object.fromEntries(f.entries()) });
    if (r.ok) { setMsg({ ok: true, text: "Convite enviado. A pessoa recebe um email para definir a palavra-passe." }); setInviting(false); load(); }
    else setMsg({ ok: false, text: r.data.error ?? "Não foi possível convidar." });
  }

  const p = list?.find((x) => x.user_id === sel) ?? null;
  return (
    <div className="crm-split">
      <aside className="crm-list">
        <div className="crm-toolbar"><button className="btn btn-sm btn-primary" onClick={() => setInviting(!inviting)}>{inviting ? "Cancelar" : "+ Novo funcionário"}</button></div>
        {inviting && (
          <form className="crm-new" onSubmit={invite}>
            <input name="full_name" placeholder="Nome completo" required />
            <input name="email" type="email" placeholder="Email" required />
            <input name="job_title" placeholder="Função (ex.: costureira)" />
            <select name="department" defaultValue=""><option value="">Secção…</option>{Object.entries(DEPT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <select name="role" defaultValue="employee">{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <button className="btn btn-sm btn-primary">Enviar convite</button>
          </form>
        )}
        {msg && <p className={msg.ok ? "clock-ok rh-pad" : "auth-error rh-pad"}>{msg.text}</p>}
        <ul className="crm-rows">
          {(list ?? []).map((x) => (
            <li key={x.user_id}>
              <button className={`crm-row ${sel === x.user_id ? "sel" : ""}`} onClick={() => { setSel(x.user_id); setView("perfil"); }}>
                <span className={`dot ${x.active ? "dot-ok" : ""}`} />
                <span><strong>{x.full_name ?? x.email}</strong><small>{[x.job_title, x.department && DEPT_LABEL[x.department]].filter(Boolean).join(" · ") || ROLE_LABEL[x.role]}</small></span>
                <span />
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section className="crm-detail">
        {!p ? <p className="staff-intro">Escolha um funcionário para ver o perfil, a assiduidade e os salários.</p> : (
          <>
            <div className="crm-status">
              {(["perfil", "ponto", "salario"] as const).map((v) => (
                <button key={v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{v === "perfil" ? "Perfil e horário" : v === "ponto" ? "Assiduidade" : "Remuneração"}</button>
              ))}
            </div>
            {view === "perfil" && <AccessLink key={`al-${p.user_id}`} sb={sb} userId={p.user_id} name={p.full_name ?? p.email ?? ""} />}
            {view === "perfil" && <PerfilForm key={p.user_id} sb={sb} p={p} isSelf={p.user_id === me.id} saved={load} />}
            {view === "ponto" && <Assiduidade key={p.user_id} sb={sb} userId={p.user_id} me={me} canClock={false} adminTools />}
            {view === "salario" && <Remuneracao key={p.user_id} sb={sb} userId={p.user_id} />}
          </>
        )}
      </section>
    </div>
  );
}

function PerfilForm({ sb, p, isSelf, saved }: { sb: SupabaseClient; p: Profile; isSelf: boolean; saved: () => void }) {
  const [f, setF] = useState(p);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (k: keyof Profile, v: unknown) => setF({ ...f, [k]: v });
  async function save() {
    const { error } = await sb.from("staff_profiles").update({
      full_name: f.full_name, job_title: f.job_title, phone: f.phone, department: f.department || null,
      role: isSelf ? p.role : f.role, active: isSelf ? true : f.active,
      shift_start: f.shift_start, shift_end: f.shift_end, work_days: [...f.work_days].sort(), late_tolerance_min: n0(f.late_tolerance_min),
      base_salary_kz: f.base_salary_kz === null || (f.base_salary_kz as unknown) === "" ? null : n0(f.base_salary_kz),
      remote_allowed: f.remote_allowed, hired_on: f.hired_on || null,
    }).eq("user_id", p.user_id);
    setMsg(error ? "Não foi possível guardar." : "Guardado.");
    if (!error) saved();
  }
  return (
    <div className="rh-form">
      <p className="staff-note">{p.email}</p>
      <div className="rh-form-grid">
        <label>Nome<input value={f.full_name ?? ""} onChange={(e) => set("full_name", e.target.value)} /></label>
        <label>Função<input value={f.job_title ?? ""} onChange={(e) => set("job_title", e.target.value)} /></label>
        <label>Telefone<input value={f.phone ?? ""} onChange={(e) => set("phone", e.target.value)} /></label>
        <label>Secção<select value={f.department ?? ""} onChange={(e) => set("department", e.target.value)}><option value="">—</option>{Object.entries(DEPT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Perfil<select value={f.role} disabled={isSelf} onChange={(e) => set("role", e.target.value)}>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Data de admissão<input type="date" value={f.hired_on ?? ""} onChange={(e) => set("hired_on", e.target.value)} /></label>
        <label>Entrada<input type="time" value={f.shift_start.slice(0, 5)} onChange={(e) => set("shift_start", e.target.value)} /></label>
        <label>Saída<input type="time" value={f.shift_end.slice(0, 5)} onChange={(e) => set("shift_end", e.target.value)} /></label>
        <label>Tolerância de atraso (min)<input type="number" min={0} max={120} value={f.late_tolerance_min} onChange={(e) => set("late_tolerance_min", e.target.value)} /></label>
        <label>Salário base (Kz)<input type="number" min={0} value={f.base_salary_kz ?? ""} onChange={(e) => set("base_salary_kz", e.target.value)} /></label>
      </div>
      <fieldset className="rh-days"><legend>Dias de trabalho</legend>
        {[1, 2, 3, 4, 5, 6, 7].map((d) => (
          <label key={d}><input type="checkbox" checked={f.work_days.includes(d)} onChange={(e) => set("work_days", e.target.checked ? [...f.work_days, d] : f.work_days.filter((x) => x !== d))} />{WD[d]}</label>
        ))}
      </fieldset>
      <label className="rh-check"><input type="checkbox" checked={f.remote_allowed} onChange={(e) => set("remote_allowed", e.target.checked)} />Pode marcar o ponto fora das instalações (trabalho externo)</label>
      {!isSelf && <label className="rh-check"><input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} />Conta activa (desligar impede o acesso ao portal)</label>}
      <div><button className="btn btn-sm btn-primary" onClick={save}>Guardar</button> {msg && <span className="staff-note">{msg}</span>}</div>
    </div>
  );
}

// ---------------- Salários do mês (admin) ----------------
export function Salarios({ sb, me }: { sb: SupabaseClient; me: { id: string } }) {
  const t = luandaToday();
  const [y, setY] = useState(+t.day.slice(0, 4));
  const [m, setM] = useState(+t.day.slice(5, 7));
  const [staff, setStaff] = useState<Profile[]>([]);
  const [rows, setRows] = useState<Record<string, Payslip>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const period = `${y}-${String(m).padStart(2, "0")}-01`;

  const load = useCallback(async () => {
    const [{ data: s }, { data: p }] = await Promise.all([
      sb.from("staff_profiles").select(PROFILE_COLS).eq("active", true).order("full_name"),
      sb.from("payslips").select("*").eq("period", period),
    ]);
    const profiles = (s as Profile[]) ?? [];
    const existing = new Map(((p as Payslip[]) ?? []).map((r) => [r.user_id, r]));
    const next: Record<string, Payslip> = {};
    for (const x of profiles) {
      next[x.user_id] = existing.get(x.user_id) ?? {
        user_id: x.user_id, period, base_kz: n0(x.base_salary_kz), allowances_kz: 0, overtime_hours: 0, overtime_kz: 0, bonus_kz: 0, deductions_kz: 0, net_kz: n0(x.base_salary_kz), notes: null,
      };
    }
    setStaff(profiles); setRows(next); setMsg(null);
  }, [sb, period]);
  useEffect(() => { load(); }, [load]);

  const setField = (uid: string, k: keyof Payslip, v: string) => setRows((r) => {
    const row = { ...r[uid], [k]: v === "" ? 0 : Number(v) } as Payslip;
    if (k !== "net_kz") row.net_kz = n0(row.base_kz) + n0(row.allowances_kz) + n0(row.overtime_kz) + n0(row.bonus_kz) - n0(row.deductions_kz);
    return { ...r, [uid]: row };
  });

  async function saveAll() {
    const payload = Object.values(rows).map(({ id: _id, source: _s, ...r }) => ({ ...r, period, source: "admin", created_by: me.id }));
    const { error } = await sb.from("payslips").upsert(payload, { onConflict: "user_id,period" });
    setMsg(error ? "Não foi possível guardar." : `Recibos de ${MONTHS_FULL[m - 1]} guardados (${payload.length}).`);
    if (!error) load();
  }

  const total = Object.values(rows).reduce((s, r) => s + n0(r.net_kz), 0);
  const cols: [keyof Payslip, string][] = [["base_kz", "Base"], ["allowances_kz", "Subsídios"], ["overtime_hours", "H. extra (h)"], ["overtime_kz", "Valor extra"], ["bonus_kz", "Prémios"], ["deductions_kz", "Descontos"], ["net_kz", "Líquido"]];
  return (
    <div className="rh">
      <MonthPicker y={y} m={m} set={(a, b) => { setY(a); setM(b); }} />
      <p className="staff-intro">Lance o recibo de cada pessoa. O líquido é calculado automaticamente (base + subsídios + extra + prémios − descontos) e pode ser corrigido. A importação da folha Excel chega quando tivermos o modelo que usam.</p>
      {staff.length === 0 ? <p className="staff-note">Ainda não há funcionários activos. Convide-os no separador Equipa.</p> : (
        <div className="rh-scroll">
          <table className="rh-table rh-pay">
            <thead><tr><th>Funcionário</th>{cols.map(([, l]) => <th key={l}>{l}</th>)}</tr></thead>
            <tbody>
              {staff.map((x) => (
                <tr key={x.user_id}>
                  <td><strong>{x.full_name ?? x.email}</strong>{rows[x.user_id]?.id ? <small> · guardado</small> : null}</td>
                  {cols.map(([k]) => (
                    <td key={k}><input type="number" min={0} step={k === "overtime_hours" ? 0.5 : 1} value={String(rows[x.user_id]?.[k] ?? 0)} onChange={(e) => setField(x.user_id, k, e.target.value)} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={7}>Total líquido do mês</td><td><strong>{kz(total)}</strong></td></tr></tfoot>
          </table>
        </div>
      )}
      <div className="rh-actions"><button className="btn btn-sm btn-primary" onClick={saveAll} disabled={!staff.length}>Guardar recibos do mês</button>{msg && <span className="staff-note">{msg}</span>}</div>
      <Feriados sb={sb} />
    </div>
  );
}

function Feriados({ sb }: { sb: SupabaseClient }) {
  const [list, setList] = useState<{ day: string; name: string }[]>([]);
  const year = luandaToday().day.slice(0, 4);
  const load = useCallback(() => {
    sb.from("company_holidays").select("day, name").gte("day", `${year}-01-01`).order("day").then(({ data }) => setList(data ?? []));
  }, [sb, year]);
  useEffect(() => { load(); }, [load]);
  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const day = String(f.get("day") ?? ""), name = String(f.get("name") ?? "").trim();
    if (!day || !name) return;
    await sb.from("company_holidays").upsert({ day, name });
    e.currentTarget.reset(); load();
  }
  return (
    <section className="rh-panel">
      <h2>Feriados e encerramentos</h2>
      <p className="staff-note">Nestes dias ninguém tem falta, e quem trabalhar recebe as horas como extra.</p>
      <form className="rh-add" onSubmit={add}><input type="date" name="day" required /><input name="name" placeholder="Nome (ex.: Dia da Independência)" required /><button className="btn btn-sm btn-ghost">Adicionar</button></form>
      <ul className="rh-events">
        {list.map((h) => (
          <li key={h.day}>{h.day.split("-").reverse().join("/")} · {h.name}
            <button className="link-btn" onClick={async () => { await sb.from("company_holidays").delete().eq("day", h.day); load(); }}>remover</button></li>
        ))}
      </ul>
    </section>
  );
}

// Link de acesso de uso único e sem prazo (para quem perdeu o email ou deixou expirar o convite).
function AccessLink({ sb, userId, name }: { sb: SupabaseClient; userId: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function gen() {
    if (!confirm(`Gerar um link de acesso para ${name}? Os links anteriores por usar deixam de funcionar.`)) return;
    setBusy(true); setErr(null);
    const r = await api(sb, "/api/equipa", { action: "access_link", user_id: userId });
    setBusy(false);
    if (r.ok) setUrl(r.data.url); else setErr(r.data.error ?? "Não foi possível gerar o link.");
  }
  return (
    <div className="rh-pad" style={{ display: "grid", gap: 8 }}>
      <div className="esc-actions"><button className="btn btn-sm" onClick={gen} disabled={busy}>{busy ? "A gerar…" : "Gerar link de acesso"}</button><small>Uso único, sem prazo. Serve para definir ou repor a palavra-passe.</small></div>
      {err && <p className="auth-error">{err}</p>}
      {url && (
        <div className="esc-actions">
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
          <button className="btn btn-sm" onClick={() => navigator.clipboard.writeText(url)}>Copiar</button>
          <a className="btn btn-sm btn-wa" target="_blank" rel="noopener" href={`https://wa.me/?text=${encodeURIComponent(`Olá ${name}, este é o seu link para entrar no portal da Luena Design e definir a palavra-passe (só funciona uma vez): ${url}`)}`}>Enviar por WhatsApp</a>
        </div>
      )}
    </div>
  );
}
