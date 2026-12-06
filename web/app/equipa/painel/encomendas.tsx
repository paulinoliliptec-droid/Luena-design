"use client";
// Encomendas: provisórias (proposta visual aprovada, a validar), a aguardar pagamento, e as pagas em produção.
// O cliente acompanha em /encomenda/CÓDIGO.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Order = {
  id: number; code: string; customer_name: string | null; customer_ref: string | null; customer_id: string | null; summary: string | null;
  status: string; delivery_method: "levantamento" | "domicilio"; delivery_address: string | null; delivery_fee_kz: number | null;
  paid_kz: number | null; created_at: string; estimate_kz: number | null; quantity: number | null; creative_id: number | null;
  validated_by: string | null; cancel_reason: string | null;
};
const ST: Record<string, { l: string; c: string }> = {
  provisoria: { l: "Provisória — validar", c: "pill-amber" }, aguarda_pagamento: { l: "A aguardar pagamento", c: "pill-amber" },
  pagamento_validado: { l: "Pagamento confirmado", c: "" }, em_producao: { l: "Em produção", c: "" },
  pronta: { l: "Pronta — ligar ao cliente", c: "pill-red" }, entregue: { l: "Entregue", c: "pill-green" }, cancelada: { l: "Cancelada", c: "" },
};
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function Encomendas({ sb, openCustomer }: { sb: SupabaseClient; openCustomer: (id: string) => void }) {
  const [list, setList] = useState<Order[] | null>(null);
  const [filter, setFilter] = useState<"abertas" | "todas">("abertas");
  const [fee, setFee] = useState<Record<string, string>>({});
  const [est, setEst] = useState<Record<number, string>>({});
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
    if (r.ok && j.wa) window.open(j.wa, "_blank", "noopener");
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
      {list === null ? <p className="staff-note">A carregar…</p> : list.length === 0 ? <p className="staff-note">Sem encomendas {filter === "abertas" ? "em curso" : "ainda"}. Nascem quando o cliente aprova uma proposta visual (provisórias) ou quando um comprovativo é validado.</p> : (
        <ul className="esc-list">
          {list.map((o) => {
            const phone = o.customer_ref && /^\+\d+$/.test(o.customer_ref) ? o.customer_ref : null;
            const wa = paidLink(o);
            return (
              <li key={o.id} className={`esc-item ${o.status === "pronta" ? "esc-urgent" : ""}`}>
                <header>
                  <strong>{o.code} · {o.customer_name ?? "Cliente"}</strong>
                  <span className={`pill ${ST[o.status]?.c ?? ""}`}>{ST[o.status]?.l ?? o.status}</span>
                  <small>{when(o.created_at)} · {o.paid_kz != null ? `pago ${kz(o.paid_kz)}` : o.estimate_kz != null ? `estimado ${kz(o.estimate_kz)}` : "valor por definir"}{o.quantity ? ` · ${o.quantity} un.` : ""} · {o.delivery_method === "domicilio" ? "🚚 domicílio" : "🏬 levantamento"}</small>
                </header>
                {o.summary && <p className="esc-q">{o.summary}</p>}
                {o.creative_id && <p className="staff-note">Proposta visual aprovada: Criativo #{o.creative_id} (separador Criativos).</p>}
                {o.status === "provisoria" && (
                  <div className="esc-actions">
                    <span>Confirme o preço, a quantidade e o prazo. Só depois o cliente recebe os dados de pagamento.</span>
                    <input className="crm-search" type="number" min={0} placeholder={`Valor final (Kz)${o.estimate_kz != null ? ` · estimado ${Math.round(o.estimate_kz)}` : ""}`} value={est[o.id] ?? ""} onChange={(e) => setEst({ ...est, [o.id]: e.target.value })} />
                    <button className="btn btn-sm btn-primary" onClick={() => call({ action: "validate", id: o.id, estimate: est[o.id] ?? "" }, `${o.code} validada. Abriu-se o WhatsApp com os dados de pagamento para o cliente.`)}>✅ Validar encomenda</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => { const reason = prompt("Motivo da recusa (o cliente não vê):"); if (reason !== null) call({ action: "reject", id: o.id, reason }, `${o.code} recusada.`); }}>❌ Recusar</button>
                  </div>
                )}
                {o.status === "aguarda_pagamento" && <p className="staff-note">Validada{o.validated_by ? ` por ${o.validated_by}` : ""}. Quando o comprovativo do cliente for validado, a encomenda entra em produção sozinha.</p>}
                {o.status === "cancelada" && o.cancel_reason && <p className="staff-note">Motivo: {o.cancel_reason}</p>}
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
