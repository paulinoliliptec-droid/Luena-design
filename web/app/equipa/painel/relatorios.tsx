"use client";
// Relatórios (só administração): encomendas, prazos, tempos por etapa, custos e margens por mês, com exportação CSV.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { orderCosts, marginView, type CostSummary, type MarginView } from "@/lib/cost-calc";
import { BarChart, type Bar } from "./rh";

const kz = (n: number | null | undefined) => `${String(Math.round(Number(n ?? 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const ST: Record<string, string> = { provisoria: "Provisória — a validar", aguarda_pagamento: "A aguardar pagamento", pagamento_validado: "Pagamento confirmado", em_producao: "Em produção", pronta: "Pronta", entregue: "Entregue", cancelada: "Cancelada" };
const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthStart = (m: string) => `${m}-01T00:00:00+01:00`; // Luanda
const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };
const shiftMonth = (m: string, k: number) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 1 + k, 1)); return ym(d); };
const luandaDay = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString().slice(0, 10);

type O = { id: number; code: string; customer_name: string | null; status: string; paid_kz: number | null; delivery_fee_kz: number | null; due_date: string | null; ready_at: string | null; created_at: string };
type T = { order_id: number; label: string; department: string | null; started_at: string | null; finished_at: string | null; started_by_user: string | null; finished_by_user: string | null; blocked: boolean; status: string; qty_rejected: number | null };

export function Relatorios({ sb }: { sb: SupabaseClient }) {
  const [month, setMonth] = useState(ym(new Date(Date.now() + 3_600_000)));
  const [raw, setRaw] = useState<any>(null);

  const load = useCallback(async () => {
    setRaw(null);
    const from6 = monthStart(shiftMonth(month, -5)), to = monthStart(nextMonth(month));
    const { data: orders } = await sb.from("orders").select("id, code, customer_name, status, paid_kz, delivery_fee_kz, due_date, ready_at, created_at").gte("created_at", from6).lt("created_at", to).not("status", "in", "(provisoria,aguarda_pagamento,cancelada)").order("created_at");
    const ids = (orders ?? []).map((o) => o.id);
    const none = { data: [] as any[] };
    const [tasks, movs, others, staff, proofs, mats, blocked, margins] = await Promise.all([
      ids.length ? sb.from("production_tasks").select("order_id, label, department, started_at, finished_at, started_by_user, finished_by_user, blocked, status, qty_rejected").in("order_id", ids) : none,
      ids.length ? sb.from("material_movements").select("order_id, material_id, qty, unit_cost_kz").eq("kind", "consumo").in("order_id", ids) : none,
      ids.length ? sb.from("order_costs").select("order_id, amount_kz").in("order_id", ids) : none,
      sb.from("staff_profiles").select("user_id, base_salary_kz"),
      sb.from("payment_proofs").select("status").gte("created_at", monthStart(month)).lt("created_at", to),
      sb.from("materials").select("id, name, unit, stock_qty, min_stock, active"),
      sb.from("production_tasks").select("id", { count: "exact", head: true }).eq("blocked", true).neq("status", "concluida"),
      ids.length ? sb.from("order_margins").select("*").in("order_id", ids) : none,
    ]);
    setRaw({ orders: orders ?? [], tasks: tasks.data ?? [], movs: movs.data ?? [], others: others.data ?? [], salaries: new Map((staff.data ?? []).map((s: any) => [s.user_id, s.base_salary_kz])), proofs: proofs.data ?? [], mats: mats.data ?? [], blockedNow: blocked.count ?? 0, margins: new Map((margins.data ?? []).map((m: any) => [m.order_id, m])) });
  }, [sb, month]);
  useEffect(() => { load(); }, [load]);

  const r = useMemo(() => {
    if (!raw) return null;
    const costOf = (o: O): CostSummary => orderCosts({
      paidKz: o.paid_kz, deliveryFeeKz: o.delivery_fee_kz,
      materials: raw.movs.filter((m: any) => m.order_id === o.id),
      others: raw.others.filter((x: any) => x.order_id === o.id),
      labour: raw.tasks.filter((t: T) => t.order_id === o.id).map((t: T) => ({ minutes: t.started_at && t.finished_at ? (Date.parse(t.finished_at) - Date.parse(t.started_at)) / 60000 : null, baseSalaryKz: raw.salaries.get(t.finished_by_user ?? t.started_by_user) ?? null })),
    });
    const all = (raw.orders as O[]).filter((o) => o.status !== "cancelada").map((o) => ({ ...o, m: ym(new Date(Date.parse(o.created_at) + 3_600_000)), cost: costOf(o), mv: marginView(raw.margins.get(o.id)) as MarginView }));
    const cur = all.filter((o) => o.m === month);
    const finished = cur.filter((o) => o.ready_at);
    const onTime = finished.filter((o) => o.due_date && luandaDay(o.ready_at!) <= o.due_date).length;
    const leadDays = finished.map((o) => (Date.parse(o.ready_at!) - Date.parse(o.created_at)) / 86_400_000);
    const tot = cur.reduce((s, o) => ({ rev: s.rev + o.cost.revenue, cost: s.cost + o.cost.total, mat: s.mat + o.cost.materials, lab: s.lab + o.cost.labour, oth: s.oth + o.cost.others }), { rev: 0, cost: 0, mat: 0, lab: 0, oth: 0 });

    const trend: Bar[] = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5)).map((m) => {
      const os = all.filter((o) => o.m === m);
      const rev = os.reduce((s, o) => s + o.cost.revenue, 0), cost = os.reduce((s, o) => s + o.cost.total, 0);
      return { label: MONTHS[Number(m.slice(5)) - 1], title: `${m}: receita ${kz(rev)} · custos ${kz(cost)} · margem ${kz(rev - cost)}`,
        segments: [{ name: "Custos", value: Math.min(cost, Math.max(rev, cost)), color: "#f28f3f" }, { name: "Margem", value: Math.max(0, rev - cost), color: "#1fa855" }] };
    });

    const curIds = new Set(cur.map((o) => o.id));
    const byStep = new Map<string, number[]>();
    for (const t of raw.tasks as T[]) if (curIds.has(t.order_id) && t.started_at && t.finished_at) byStep.set(t.label, [...(byStep.get(t.label) ?? []), (Date.parse(t.finished_at) - Date.parse(t.started_at)) / 3_600_000]);
    const steps: Bar[] = [...byStep.entries()].map(([label, hs]) => ({ label: label.slice(0, 10), title: `${label}: média ${(hs.reduce((a, b) => a + b, 0) / hs.length).toFixed(1)} h (${hs.length} etapas)`, segments: [{ name: "Horas (média)", value: hs.reduce((a, b) => a + b, 0) / hs.length, color: "#26a9e0" }] }));
    const rejected = (raw.tasks as T[]).filter((t) => curIds.has(t.order_id)).reduce((s, t) => s + (t.qty_rejected ?? 0), 0);

    const statusCount = Object.entries(cur.reduce<Record<string, number>>((acc, o) => ({ ...acc, [o.status]: (acc[o.status] ?? 0) + 1 }), {}));
    const low = raw.mats.filter((m: any) => m.active && m.min_stock > 0 && Number(m.stock_qty) <= Number(m.min_stock));
    const proofs = { ok: raw.proofs.filter((p: any) => p.status === "validado").length, no: raw.proofs.filter((p: any) => p.status === "rejeitado").length, wait: raw.proofs.filter((p: any) => p.status === "pendente").length };
    // Estimada vs real: só as encomendas que têm as duas (entregues com custo previsto) entram na comparação.
    const both = cur.filter((o) => o.mv.estMargin != null && o.mv.realMargin != null);
    const cmp = { n: both.length, est: both.reduce((s, o) => s + o.mv.estMargin!, 0), real: both.reduce((s, o) => s + o.mv.realMargin!, 0),
      closed: cur.filter((o) => o.mv.closed).length, realSum: cur.filter((o) => o.mv.closed).reduce((s, o) => s + o.mv.realMargin!, 0) };
    return { cur, finished, onTime, leadDays, tot, trend, steps, statusCount, low, proofs, rejected, cmp };
  }, [raw, month]);

  function csv() {
    if (!r) return;
    const head = ["Encomenda", "Cliente", "Estado", "Criada", "Prazo", "Pronta", "No prazo", "Receita Kz", "Materiais Kz", "Mão-de-obra Kz", "Outros Kz", "Margem até agora Kz", "Margem %", "Margem estimada Kz", "Margem real Kz", "Diferença real − estimada Kz"];
    const rows = r.cur.map((o) => [o.code, o.customer_name ?? "", ST[o.status] ?? o.status, luandaDay(o.created_at), o.due_date ?? "", o.ready_at ? luandaDay(o.ready_at) : "",
      o.ready_at && o.due_date ? (luandaDay(o.ready_at) <= o.due_date ? "sim" : "não") : "", o.cost.revenue, o.cost.materials, o.cost.labour, o.cost.others, o.cost.margin, o.cost.marginPct ?? "", o.mv.estMargin ?? "", o.mv.realMargin ?? "", o.mv.deviation ?? ""]);
    const text = [head, ...rows].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
    a.download = `luena-relatorio-${month}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  return (
    <div className="rh">
      <div className="esc-actions">
        <button className="btn btn-sm btn-ghost" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Mês anterior">←</button>
        <input className="crm-search prod-num" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <button className="btn btn-sm btn-ghost" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Mês seguinte">→</button>
        <button className="btn btn-sm btn-primary" onClick={csv} disabled={!r?.cur.length}>Exportar CSV</button>
      </div>
      {!r ? <p className="staff-note">A carregar…</p> : (
        <>
          <div className="kpi-grid">
            <div className="kpi kpi-static"><span>Encomendas no mês</span><strong>{r.cur.length}</strong></div>
            <div className="kpi kpi-static"><span>Terminadas no prazo</span><strong>{r.finished.length ? `${Math.round((r.onTime / r.finished.length) * 100)}%` : "—"}</strong></div>
            <div className="kpi kpi-static"><span>Pagamento → pronta (média)</span><strong>{r.leadDays.length ? `${(r.leadDays.reduce((a, b) => a + b, 0) / r.leadDays.length).toFixed(1)} dias` : "—"}</strong></div>
            <div className={`kpi kpi-static ${raw.blockedNow ? "kpi-alert" : ""}`}><span>Etapas bloqueadas agora</span><strong>{raw.blockedNow}</strong></div>
            <div className="kpi kpi-static"><span>Receita</span><strong>{kz(r.tot.rev)}</strong></div>
            <div className="kpi kpi-static"><span>Custos (mat. {kz(r.tot.mat)} · m.o. {kz(r.tot.lab)} · outros {kz(r.tot.oth)})</span><strong>{kz(r.tot.cost)}</strong></div>
            <div className={`kpi kpi-static ${r.tot.rev - r.tot.cost < 0 ? "kpi-alert" : ""}`}><span>Margem até agora (todas)</span><strong>{kz(r.tot.rev - r.tot.cost)}{r.tot.rev > 0 ? ` · ${Math.round(((r.tot.rev - r.tot.cost) / r.tot.rev) * 100)}%` : ""}</strong></div>
            <div className={`kpi kpi-static ${r.cmp.realSum < 0 ? "kpi-alert" : "kpi-navy"}`}><span>Margem real (entregues)</span><strong>{r.cmp.closed ? kz(r.cmp.realSum) : "—"}</strong><small>{r.cmp.closed} encomenda{r.cmp.closed === 1 ? "" : "s"} fechada{r.cmp.closed === 1 ? "" : "s"}</small></div>
            <div className={`kpi kpi-static ${r.cmp.real - r.cmp.est < 0 ? "kpi-alert" : ""}`}><span>Real vs estimada</span><strong>{r.cmp.n ? kz(r.cmp.real - r.cmp.est) : "—"}</strong><small>{r.cmp.n ? `estimada ${kz(r.cmp.est)} · real ${kz(r.cmp.real)} (${r.cmp.n})` : "precisa de custo previsto no Catálogo"}</small></div>
            <div className="kpi kpi-static"><span>Comprovativos: validados / rejeitados / pendentes</span><strong>{r.proofs.ok} / {r.proofs.no} / {r.proofs.wait}</strong></div>
            <div className="kpi kpi-static"><span>Unidades rejeitadas na produção</span><strong>{r.rejected}</strong></div>
            <div className={`kpi kpi-static ${r.low.length ? "kpi-warn" : ""}`}><span>Materiais abaixo do mínimo</span><strong>{r.low.length}</strong></div>
          </div>

          <section className="rh-panel"><h2>Receita, custos e margem — últimos 6 meses</h2><BarChart bars={r.trend} format={kz} /></section>
          <section className="rh-panel"><h2>Tempo médio por etapa (horas, encomendas do mês)</h2>
            {r.steps.length ? <BarChart bars={r.steps} format={(v) => `${v.toFixed(1)} h`} /> : <p className="staff-note">Ainda sem etapas concluídas neste mês.</p>}
          </section>
          <section className="rh-panel"><h2>Encomendas do mês</h2>
            {r.statusCount.length > 0 && <p className="staff-note">{r.statusCount.map(([s, n]) => `${ST[s] ?? s}: ${n}`).join(" · ")}</p>}
            {r.cur.length === 0 ? <p className="staff-note">Sem encomendas neste mês.</p> : (
              <div className="rh-scroll"><table className="rh-table">
                <thead><tr><th>Encomenda</th><th>Cliente</th><th>Estado</th><th>Prazo</th><th>Pronta</th><th>Receita</th><th>Custos</th><th>Margem até agora</th><th>Estimada</th><th>Real</th></tr></thead>
                <tbody>{r.cur.map((o) => {
                  const late = o.due_date && (o.ready_at ? luandaDay(o.ready_at) > o.due_date : luandaDay(new Date().toISOString()) > o.due_date);
                  return (
                    <tr key={o.id}><td><strong>{o.code}</strong></td><td>{o.customer_name ?? "—"}</td><td>{ST[o.status] ?? o.status}</td>
                      <td><span className={late ? "pill pill-red" : ""}>{o.due_date?.split("-").reverse().join("/") ?? "—"}</span></td>
                      <td>{o.ready_at ? luandaDay(o.ready_at).split("-").reverse().join("/") : "—"}</td>
                      <td>{kz(o.cost.revenue)}</td><td>{kz(o.cost.total)}</td><td className={o.cost.margin < 0 ? "st-abs" : ""}>{kz(o.cost.margin)}{o.cost.marginPct != null ? ` (${o.cost.marginPct}%)` : ""}</td>
                      <td>{o.mv.estMargin != null ? kz(o.mv.estMargin) : "—"}</td>
                      <td className={o.mv.realMargin != null && o.mv.realMargin < 0 ? "st-abs" : ""}>{o.mv.realMargin != null ? kz(o.mv.realMargin) : "—"}{o.mv.deviation != null ? <small> ({o.mv.deviation >= 0 ? "+" : ""}{kz(o.mv.deviation)})</small> : null}</td></tr>
                  );
                })}</tbody>
              </table></div>
            )}
          </section>
          <p className="staff-note">Receita = valor pago + taxa de entrega. Custos = materiais consumidos + mão-de-obra estimada (tempo das etapas × salário base ÷ 176 h) + outros custos registados (transporte, horas extra, serviços externos…). Estimada = receita prevista − custo previsto do Catálogo × quantidade, fixada quando a produção começa. Real = fechada na entrega. Valores internos: só a administração vê.</p>
        </>
      )}
    </div>
  );
}
