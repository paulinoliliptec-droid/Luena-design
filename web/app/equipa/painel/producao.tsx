"use client";
// Produção por secção: cada encomenda segue um roteiro; cada etapa pertence a uma secção.
// Funcionários vêem as etapas da sua secção; o responsável atribui; o admin vê tudo e gere os roteiros.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPT_LABEL } from "./rh";

type Task = {
  id: number; order_id: number; seq: number; label: string; department: string | null; status: "pendente" | "em_curso" | "concluida";
  started_at: string | null; finished_at: string | null; started_by: string | null; finished_by: string | null; note: string | null;
  assigned_to: string | null; qty_planned: number | null; qty_done: number | null; qty_rejected: number | null; blocked: boolean; block_reason: string | null;
  photos?: { path: string; url: string }[];
};
type POrder = {
  id: number; code: string; customer_name: string | null; summary: string | null; status: string; due_date: string | null;
  quantity: number | null; route_id: number | null; created_at: string; tasks: Task[]; current_task_id: number | null;
};
type Route = { id: number; name: string; steps: { label: string; department: string | null }[]; is_default: boolean; active: boolean };
type Data = { role: string; department: string | null; orders: POrder[]; routes: Route[]; materials: { id: number; name: string; unit: string }[]; staff: { user_id: string; full_name: string | null; email: string | null; department: string | null }[] };

const when = (s: string | null) => (s ? new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" }) : "—");
const dmy = (s: string | null) => (s ? s.split("-").reverse().join("/") : "—");
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const dur = (a: string | null, b: string | null) => {
  if (!a || !b) return null;
  const m = Math.round((Date.parse(b) - Date.parse(a)) / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
};

export async function staffApi(sb: SupabaseClient, path: string, body?: unknown): Promise<{ ok: boolean; data: any }> {
  const { data } = await sb.auth.getSession();
  const r = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { ok: r.ok, data: await r.json().catch(async () => ({ error: await r.text().catch(() => "") })) };
}

export function Producao({ sb }: { sb: SupabaseClient }) {
  const [d, setD] = useState<Data | null>(null);
  const [history, setHistory] = useState(false);
  const [mine, setMine] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await staffApi(sb, `/api/producao${history ? "?history=1" : ""}`);
    if (r.ok) setD(r.data); else setMsg({ ok: false, text: r.data.error ?? "Não foi possível carregar." });
  }, [sb, history]);
  useEffect(() => { load(); }, [load]);

  async function act(body: Record<string, unknown>, okText: (j: any) => string): Promise<boolean> {
    setBusy(true);
    const r = await staffApi(sb, "/api/producao", body);
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: okText(r.data) } : { ok: false, text: r.data.error ?? "Não foi possível." });
    load();
    return r.ok;
  }

  if (!d) return <p className="staff-note">{msg?.text ?? "A carregar…"}</p>;
  const isAdmin = d.role === "admin";
  const canAssign = isAdmin || d.role === "section_lead";
  const mayAct = (t: Task) => isAdmin || !t.department || t.department === d.department;
  const orders = d.orders.filter((o) => !mine || isAdmin || o.tasks.some((t) => t.id === o.current_task_id && mayAct(t)));
  const name = (uid: string | null) => { const s = d.staff.find((x) => x.user_id === uid); return s ? s.full_name ?? s.email : null; };

  return (
    <div className="rh prod">
      <p className="staff-intro">
        {isAdmin ? "Todas as encomendas em produção, etapa a etapa. Cada secção é avisada no Telegram quando chega a sua vez." :
          `Etapas da secção ${d.department ? DEPT_LABEL[d.department] ?? d.department : "—"}. Carregue em «Iniciar» quando começar e em «Concluir» quando terminar: a secção seguinte é avisada.`}
      </p>
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
      <div className="crm-filters esc-filters">
        <button className={!history ? "on" : ""} onClick={() => setHistory(false)}>Em produção</button>
        <button className={history ? "on" : ""} onClick={() => setHistory(true)}>Terminadas</button>
        {!isAdmin && !history && <button className={mine ? "on" : ""} onClick={() => setMine(!mine)}>{mine ? "Só a vez da minha secção" : "Todas da minha secção"}</button>}
      </div>

      {orders.length === 0 ? <p className="staff-note">{history ? "Ainda não há encomendas terminadas." : isAdmin ? "Sem encomendas em produção. Nascem quando um pagamento é validado." : "Nada à espera da sua secção neste momento."}</p> : (
        <ul className="esc-list">
          {orders.map((o) => {
            const late = o.due_date && o.due_date < today() && !history;
            const started = o.tasks.some((t) => t.status !== "pendente");
            return (
              <li key={o.id} className={`esc-item ${late ? "esc-urgent" : ""}`}>
                <header>
                  <strong>{o.code} · {o.customer_name ?? "Cliente"}</strong>
                  <span className={`pill ${late ? "pill-red" : ""}`}>{late ? "Atrasada · " : ""}Prazo {dmy(o.due_date)}</span>
                  <small>{o.quantity ? `${o.quantity} un · ` : ""}pago em {when(o.created_at)}</small>
                </header>
                {o.summary && <p className="esc-q">{o.summary}</p>}

                {o.tasks.length === 0 ? (
                  isAdmin ? <div className="esc-actions"><span>Sem etapas.</span>
                    <select className="crm-search" id={`r${o.id}`} defaultValue={d.routes.find((r) => r.is_default)?.id}>{d.routes.filter((r) => r.active).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                    <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act({ action: "generate", order_id: o.id, route_id: Number((document.getElementById(`r${o.id}`) as HTMLSelectElement).value) }, (j) => `Etapas criadas. Avisadas ${j.notified} pessoa(s).`)}>Gerar etapas</button>
                  </div> : null
                ) : (
                  <ol className="prod-steps">
                    {o.tasks.map((t) => (
                      <li key={t.id} className={`prod-step ps-${t.blocked ? "blocked" : t.status} ${t.id === o.current_task_id ? "ps-current" : ""}`}>
                        <button onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                          <b>{t.status === "concluida" ? "✓" : t.blocked ? "⛔" : t.status === "em_curso" ? "▶" : t.seq}</b>
                          <span>{t.label}<small>{t.department ? DEPT_LABEL[t.department] : "Qualquer secção"}</small></span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}

                {o.tasks.filter((t) => t.id === open).map((t) => (
                  <TaskPanel key={t.id} t={t} isCurrent={t.id === o.current_task_id} mayAct={mayAct(t) && !history} canAssign={canAssign && !history} d={d} name={name} busy={busy} act={act} sb={sb} reload={load} />
                ))}

                {isAdmin && !history && (
                  <div className="esc-actions">
                    {!started && o.tasks.length > 0 && (
                      <label>Roteiro <select className="crm-search" value={o.route_id ?? ""} onChange={(e) => act({ action: "route", order_id: o.id, route_id: Number(e.target.value) }, () => "Roteiro trocado.")}>
                        {d.routes.filter((r) => r.active || r.id === o.route_id).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select></label>
                    )}
                    <label>Quantidade <input className="crm-search prod-num" type="number" min={1} defaultValue={o.quantity ?? ""} onBlur={(e) => e.target.value && Number(e.target.value) !== o.quantity && act({ action: "quantity", order_id: o.id, quantity: Number(e.target.value) }, () => "Quantidade guardada.")} /></label>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {isAdmin && <Roteiros routes={d.routes} busy={busy} act={act} />}
    </div>
  );
}

function TaskPanel({ t, isCurrent, mayAct, canAssign, d, name, busy, act, sb, reload }: {
  t: Task; isCurrent: boolean; mayAct: boolean; canAssign: boolean; d: Data; name: (u: string | null) => string | null; busy: boolean;
  act: (b: Record<string, unknown>, ok: (j: any) => string) => Promise<boolean>; sb: SupabaseClient; reload: () => void;
}) {
  const [photoMsg, setPhotoMsg] = useState<string | null>(null);
  async function uploadPhoto(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    setPhotoMsg("A enviar…");
    const { data } = await sb.auth.getSession();
    const fd = new FormData();
    fd.set("task_id", String(t.id)); fd.set("file", f);
    const r = await fetch("/api/producao/foto", { method: "POST", headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: fd });
    const j = await r.json().catch(() => ({}));
    setPhotoMsg(r.ok ? "Fotografia guardada." : j.error ?? "Não foi possível enviar.");
    if (r.ok) reload();
  }
  const [q, setQ] = useState({ qty_planned: t.qty_planned ?? "", qty_done: t.qty_done ?? "", qty_rejected: t.qty_rejected ?? "", note: t.note ?? "" });
  const [reason, setReason] = useState("");
  const [mat, setMat] = useState({ material_id: "", qty: "" });
  const pending = t.qty_planned != null ? Math.max(0, t.qty_planned - (t.qty_done ?? 0) - (t.qty_rejected ?? 0)) : null;
  const staffHere = d.staff.filter((s) => !t.department || s.department === t.department || d.role === "admin");

  return (
    <div className="prod-panel">
      <dl className="pay-dl">
        <dt>Etapa</dt><dd>{t.seq}. {t.label} · {t.department ? DEPT_LABEL[t.department] : "qualquer secção"}</dd>
        <dt>Estado</dt><dd>{t.blocked ? `Bloqueada: ${t.block_reason}` : t.status === "concluida" ? "Concluída" : t.status === "em_curso" ? "Em curso" : "Por iniciar"}</dd>
        <dt>Início</dt><dd>{when(t.started_at)}{t.started_by ? ` · ${t.started_by}` : ""}</dd>
        <dt>Fim</dt><dd>{when(t.finished_at)}{t.finished_by ? ` · ${t.finished_by}` : ""}{dur(t.started_at, t.finished_at) ? ` · ${dur(t.started_at, t.finished_at)}` : ""}</dd>
        <dt>Responsável</dt><dd>{name(t.assigned_to) ?? "—"}</dd>
        <dt>Quantidades</dt><dd>planeadas {t.qty_planned ?? "—"} · concluídas {t.qty_done ?? "—"} · rejeitadas {t.qty_rejected ?? "—"}{pending != null ? ` · pendentes ${pending}` : ""}</dd>
      </dl>
      {(t.photos?.length ?? 0) > 0 && (
        <div className="prod-photos" aria-label="Fotografias da etapa">
          {t.photos!.map((p) => <a key={p.path} href={p.url} target="_blank" rel="noopener"><img src={p.url} alt={`Fotografia da etapa ${t.label}`} loading="lazy" /></a>)}
        </div>
      )}
      {mayAct && (
        <div className="esc-actions">
          <label className="btn btn-sm btn-ghost">📷 Juntar fotografia<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { uploadPhoto(e.target.files); e.target.value = ""; }} /></label>
          {photoMsg && <small role="status">{photoMsg}</small>}
        </div>
      )}
      {mayAct && (
        <>
          <div className="esc-actions">
            {isCurrent && !t.blocked && t.status === "pendente" && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act({ action: "start", task_id: t.id }, () => `«${t.label}» iniciada.`)}>▶️ Iniciar</button>}
            {isCurrent && !t.blocked && t.status !== "concluida" && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act({ action: "done", task_id: t.id }, (j) => j.next ? `Concluída. Avisada a etapa «${j.next}».` : `Produção de ${j.code} terminada: encomenda pronta, a administração vai ligar ao cliente.`)}>✅ Concluir</button>}
            {canAssign && t.status !== "concluida" && (
              <label>Responsável <select className="crm-search" value={t.assigned_to ?? ""} onChange={(e) => act({ action: "update", task_id: t.id, patch: { assigned_to: e.target.value || null } }, () => "Responsável atribuído.")}>
                <option value="">—</option>{staffHere.map((s) => <option key={s.user_id} value={s.user_id}>{s.full_name ?? s.email}</option>)}
              </select></label>
            )}
          </div>
          <div className="esc-actions">
            <label>Planeadas <input className="crm-search prod-num" type="number" min={0} value={q.qty_planned} onChange={(e) => setQ({ ...q, qty_planned: e.target.value })} /></label>
            <label>Concluídas <input className="crm-search prod-num" type="number" min={0} value={q.qty_done} onChange={(e) => setQ({ ...q, qty_done: e.target.value })} /></label>
            <label>Rejeitadas <input className="crm-search prod-num" type="number" min={0} value={q.qty_rejected} onChange={(e) => setQ({ ...q, qty_rejected: e.target.value })} /></label>
            <input className="crm-search" placeholder="Notas da etapa" value={q.note} onChange={(e) => setQ({ ...q, note: e.target.value })} />
            <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act({ action: "update", task_id: t.id, patch: q }, () => "Etapa actualizada.")}>Guardar</button>
          </div>
          {t.status !== "concluida" && (
            <div className="esc-actions">
              {t.blocked
                ? <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act({ action: "update", task_id: t.id, patch: { blocked: false, reason } }, () => "Etapa desbloqueada.")}>Desbloquear</button>
                : <><input className="crm-search" placeholder="Motivo do bloqueio (ex.: falta de tinta)" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <button className="btn btn-sm btn-ghost" disabled={busy || !reason.trim()} onClick={() => act({ action: "update", task_id: t.id, patch: { blocked: true, block_reason: reason } }, () => "Etapa bloqueada. A administração foi avisada no Telegram.")}>⛔ Bloquear</button></>}
            </div>
          )}
          {d.materials.length > 0 && (
            <div className="esc-actions">
              <span>Material usado:</span>
              <select className="crm-search" value={mat.material_id} onChange={(e) => setMat({ ...mat, material_id: e.target.value })}>
                <option value="">Material…</option>{d.materials.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
              </select>
              <input className="crm-search prod-num" inputMode="decimal" placeholder="Qtd." value={mat.qty} onChange={(e) => setMat({ ...mat, qty: e.target.value })} />
              <button className="btn btn-sm btn-ghost" disabled={busy || !mat.material_id || !mat.qty} onClick={async () => { if (await act({ action: "consume", task_id: t.id, ...mat }, (j) => `Consumo registado. Stock restante: ${j.stock}.`)) setMat({ material_id: "", qty: "" }); }}>Registar</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Roteiros({ routes, busy, act }: { routes: Route[]; busy: boolean; act: (b: Record<string, unknown>, ok: (j: any) => string) => Promise<boolean> }) {
  const blank = { id: 0, name: "", steps: [{ label: "", department: "" as string | null }], active: true };
  const [f, setF] = useState<typeof blank | null>(null);
  const setStep = (i: number, k: "label" | "department", v: string) => f && setF({ ...f, steps: f.steps.map((s, j) => (j === i ? { ...s, [k]: v } : s)) });

  return (
    <section className="rh-panel">
      <h2>Roteiros de produção</h2>
      <p className="staff-note">Cada tipo de produto pode seguir um roteiro diferente. O roteiro pré-definido é usado nas encomendas novas; pode trocá-lo em cada encomenda antes de a produção começar, ou associar um roteiro a cada produto no Catálogo.</p>
      <ul className="prod-routes">
        {routes.map((r) => (
          <li key={r.id} className={r.active ? "" : "cat-off"}>
            <strong>{r.name}</strong>{r.is_default && <span className="pill pill-green">pré-definido</span>}{!r.active && <span className="pill">inactivo</span>}
            <small>{r.steps.map((s) => `${s.label}${s.department ? ` (${DEPT_LABEL[s.department]})` : ""}`).join(" → ")}</small>
            <span className="esc-actions">
              <button className="btn btn-sm btn-ghost" onClick={() => setF({ id: r.id, name: r.name, steps: r.steps.map((s) => ({ ...s })), active: r.active })}>Editar</button>
              {!r.is_default && r.active && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act({ action: "default_route", id: r.id }, () => `«${r.name}» é agora o pré-definido.`)}>Tornar pré-definido</button>}
            </span>
          </li>
        ))}
      </ul>
      {!f ? <button className="btn btn-sm btn-primary" onClick={() => setF({ ...blank })}>Novo roteiro</button> : (
        <div className="prod-route-form">
          <input className="crm-search" placeholder="Nome do roteiro (ex.: Bandeiras)" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          {f.steps.map((s, i) => (
            <div key={i} className="esc-actions">
              <b>{i + 1}.</b>
              <input className="crm-search" placeholder="Etapa (ex.: Impressão)" value={s.label} onChange={(e) => setStep(i, "label", e.target.value)} />
              <select className="crm-search" value={s.department ?? ""} onChange={(e) => setStep(i, "department", e.target.value)}>
                <option value="">Qualquer secção</option>{Object.entries(DEPT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <button className="btn btn-sm btn-ghost" aria-label="Subir" disabled={i === 0} onClick={() => { const st = [...f.steps]; [st[i - 1], st[i]] = [st[i], st[i - 1]]; setF({ ...f, steps: st }); }}>↑</button>
              <button className="btn btn-sm btn-ghost" aria-label="Remover" disabled={f.steps.length === 1} onClick={() => setF({ ...f, steps: f.steps.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <div className="esc-actions">
            <button className="btn btn-sm btn-ghost" disabled={f.steps.length >= 12} onClick={() => setF({ ...f, steps: [...f.steps, { label: "", department: "" }] })}>+ Etapa</button>
            <label><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activo</label>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => { if (await act({ action: "save_route", id: f.id || undefined, name: f.name, active: f.active, steps: f.steps.map((s) => ({ label: s.label, department: s.department || null })) }, () => "Roteiro guardado.")) setF(null); }}>Guardar roteiro</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setF(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </section>
  );
}
