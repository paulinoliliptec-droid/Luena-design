"use client";
// Encomendas (criadas quando o pagamento é validado). O cliente acompanha em /encomenda/CÓDIGO.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Order = {
  id: number; code: string; customer_name: string | null; customer_ref: string | null; customer_id: string | null; summary: string | null;
  status: string; delivery_method: "levantamento" | "domicilio"; delivery_address: string | null; delivery_fee_kz: number | null;
  paid_kz: number | null; created_at: string;
};
const ST: Record<string, { l: string; c: string }> = {
  pagamento_validado: { l: "Pagamento confirmado", c: "" }, em_producao: { l: "Em produção", c: "" },
  pronta: { l: "Pronta — ligar ao cliente", c: "pill-red" }, entregue: { l: "Entregue", c: "pill-green" }, cancelada: { l: "Cancelada", c: "" },
};
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function Encomendas({ sb, openCustomer }: { sb: SupabaseClient; openCustomer: (id: string) => void }) {
  const [list, setList] = useState<Order[] | null>(null);
  const [filter, setFilter] = useState<"abertas" | "todas">("abertas");
  const [fee, setFee] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const load = useCallback(async () => {
    let q = sb.from("orders").select("*").order("created_at", { ascending: false }).limit(200);
    if (filter === "abertas") q = q.not("status", "in", "(entregue,cancelada)");
    const { data } = await q;
    setList((data as Order[]) ?? []);
  }, [sb, filter]);
  useEffect(() => { load(); }, [load]);

  async function call(body: Record<string, unknown>, ok: string) {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/encomendas", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: ok } : { ok: false, text: j.error ?? "Não foi possível." });
    load();
  }
  const paidLink = (o: Order) => {
    const d = (o.customer_ref ?? "").replace(/\D/g, "");
    if (d.length < 9) return null;
    const name = (o.customer_name ?? "").split(" ")[0];
    const t = `Olá${name ? ` ${name}` : ""}! A Luena Design confirmou o seu pagamento. A sua encomenda ${o.code} já está em produção (prazo normal: 4 a 6 dias úteis). Pode acompanhar aqui: ${origin}/encomenda/${o.code}`;
    return `https://wa.me/${d}?text=${encodeURIComponent(t)}`;
  };

  return (
    <div className="rh">
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
      <div className="crm-filters esc-filters">
        <button className={filter === "abertas" ? "on" : ""} onClick={() => setFilter("abertas")}>Em curso</button>
        <button className={filter === "todas" ? "on" : ""} onClick={() => setFilter("todas")}>Todas</button>
      </div>
      {list === null ? <p className="staff-note">A carregar…</p> : list.length === 0 ? <p className="staff-note">Sem encomendas {filter === "abertas" ? "em curso" : "ainda"}. Nascem quando um comprovativo é validado.</p> : (
        <ul className="esc-list">
          {list.map((o) => {
            const phone = o.customer_ref && /^\+\d+$/.test(o.customer_ref) ? o.customer_ref : null;
            const wa = paidLink(o);
            return (
              <li key={o.id} className={`esc-item ${o.status === "pronta" ? "esc-urgent" : ""}`}>
                <header>
                  <strong>{o.code} · {o.customer_name ?? "Cliente"}</strong>
                  <span className={`pill ${ST[o.status]?.c ?? ""}`}>{ST[o.status]?.l ?? o.status}</span>
                  <small>{when(o.created_at)} · pago {kz(o.paid_kz)} · {o.delivery_method === "domicilio" ? "🚚 domicílio" : "🏬 levantamento"}</small>
                </header>
                {o.summary && <p className="esc-q">{o.summary}</p>}
                {o.delivery_method === "domicilio" && (
                  <div className="esc-actions">
                    <span>Morada: <b>{o.delivery_address ?? "por confirmar"}</b> · Taxa: <b>{kz(o.delivery_fee_kz)}</b></span>
                    <input className="crm-search" type="number" min={0} placeholder="Taxa de entrega (Kz)" value={fee[o.code] ?? ""} onChange={(e) => setFee({ ...fee, [o.code]: e.target.value })} />
                    <button className="btn btn-sm btn-ghost" onClick={() => call({ action: "fee", code: o.code, fee: Number(fee[o.code]) }, `Taxa de ${o.code} guardada.`)}>Guardar taxa</button>
                  </div>
                )}
                <div className="esc-actions">
                  {o.status === "pagamento_validado" && <button className="btn btn-sm btn-ghost" onClick={() => call({ id: o.id, status: "em_producao" }, `${o.code}: em produção.`)}>🧵 Em produção</button>}
                  {(o.status === "pagamento_validado" || o.status === "em_producao") && <button className="btn btn-sm btn-primary" onClick={() => call({ id: o.id, status: "pronta" }, `${o.code}: pronta. Ligue ao cliente.`)}>📦 Pronta</button>}
                  {o.status === "pronta" && <button className="btn btn-sm btn-primary" onClick={() => call({ id: o.id, status: "entregue" }, `${o.code}: entregue.`)}>✅ Entregue / levantada</button>}
                  {phone && <a className="btn btn-sm btn-ghost" href={`tel:${phone}`}>📞 {phone}</a>}
                  {wa && o.status === "pagamento_validado" && <a className="btn btn-sm btn-ghost" href={wa} target="_blank" rel="noopener">📲 Enviar código ao cliente</a>}
                  <a className="btn btn-sm btn-ghost" href={`/encomenda/${o.code}`} target="_blank" rel="noopener">🔎 Página do cliente</a>
                  {o.customer_id && <button className="btn btn-sm btn-ghost" onClick={() => openCustomer(o.customer_id!)}>Ficha</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
