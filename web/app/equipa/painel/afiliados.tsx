"use client";
// Portal → Vendas → Afiliados: definições do programa, afiliados, pedidos manuais e comissões a pagar.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Settings = { enabled: boolean; rate_pct: number; pay_within_working_days: number; hold_days: number; attribution_window_days: number | null; min_payout_kz: number | null };
type Aff = { id: number; code: string; name: string; email: string; phone: string; status: string; rate_pct: number | null; iban: string | null; mcx_express: string | null; created_at: string; payout_requested_at: string | null };
type Claim = { id: number; affiliate_id: number; claim_phone: string | null; created_at: string; affiliates: { code: string; name: string } | null };
type Comm = { id: number; affiliate_id: number; customer_id: string | null; amount_kz: number; base_kz: number; rate_pct: number; status: string; pay_by: string | null; paid_at: string | null; payment_ref: string | null; created_at: string; affiliates: { code: string; name: string; iban: string | null; mcx_express: string | null } | null };

const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const d = (s: string | null) => (s ? new Date(s).toLocaleDateString("pt-PT") : "—");
const ST: Record<string, string> = { por_verificar: "Por confirmar", activo: "Activo", suspenso: "Suspenso", pendente: "Pendente", disponivel: "A pagar", paga: "Paga", anulada: "Anulada" };

export function Afiliados({ sb, openCustomer }: { sb: SupabaseClient; openCustomer: (id: string) => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [affs, setAffs] = useState<Aff[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [comms, setComms] = useState<Comm[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [clicks, setClicks] = useState<Record<number, number>>({});

  const load = useCallback(async () => {
    const [st, a, c, k, cl] = await Promise.all([
      sb.from("app_settings").select("value").eq("key", "afiliados").maybeSingle(),
      sb.from("affiliates").select("id, code, name, email, phone, status, rate_pct, iban, mcx_express, created_at, payout_requested_at").order("id", { ascending: false }),
      sb.from("affiliate_customers").select("id, affiliate_id, claim_phone, created_at, affiliates(code, name)").eq("status", "por_aprovar").order("id"),
      sb.from("affiliate_commissions").select("id, affiliate_id, customer_id, amount_kz, base_kz, rate_pct, status, pay_by, paid_at, payment_ref, created_at, affiliates(code, name, iban, mcx_express)").order("id", { ascending: false }).limit(300),
      sb.from("affiliate_clicks").select("affiliate_id").limit(10000),
    ]);
    setS((st.data?.value as Settings) ?? null);
    setAffs((a.data as Aff[]) ?? []);
    setClaims((c.data as unknown as Claim[]) ?? []);
    setComms((k.data as unknown as Comm[]) ?? []);
    const n: Record<number, number> = {};
    for (const r of (cl.data ?? []) as { affiliate_id: number }[]) n[r.affiliate_id] = (n[r.affiliate_id] ?? 0) + 1;
    setClicks(n);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function call(body: Record<string, unknown>, ok?: (j: Record<string, string>) => string) {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/afiliados/admin", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, t: ok ? ok(j) : "Feito." } : { ok: false, t: j.error ?? "Não foi possível." });
    await load();
  }
  async function csv() {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/afiliados/admin", { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
    const url = URL.createObjectURL(await r.blob());
    Object.assign(document.createElement("a"), { href: url, download: "comissoes-afiliados.csv" }).click();
  }
  const linkMsg = (j: Record<string, string>) => `Link do painel (copie e envie ao afiliado): ${j.panel} · Link de partilha: ${j.link} · WhatsApp: ${j.whatsapp}`;
  const toPay = comms.filter((c) => c.status === "disponivel");
  const asked = new Map(affs.filter((a) => a.payout_requested_at).map((a) => [a.id, a.payout_requested_at as string]));

  return (
    <section className="panel">
      <h2>Afiliados</h2>
      {msg && <p className={msg.ok ? "ok" : "error"} style={{ wordBreak: "break-all" }}>{msg.t}</p>}

      {s && (
        <div className="card">
          <h3>Programa {s.enabled ? <span className="pill pill-green">ligado</span> : <span className="pill pill-red">desligado</span>}</h3>
          <p>Comissão {s.rate_pct} % antes do desconto · pagar em {s.pay_within_working_days} dias úteis · janela: {s.attribution_window_days ?? "sem limite"} · mínimo para levantar: {s.min_payout_kz == null ? "sem mínimo" : kz(s.min_payout_kz)}</p>
          <button className="btn btn-sm" onClick={() => { if (confirm(s.enabled ? "Desligar o programa? A página de registo fecha e deixam de se criar ligações e comissões." : "Ligar o programa? A página /afiliados abre ao público.")) call({ action: "definicoes", settings: { enabled: !s.enabled } }); }}>{s.enabled ? "Desligar" : "Ligar"}</button>{" "}
          <button className="btn btn-sm btn-ghost" onClick={() => { const v = prompt("Taxa global (%)", String(s.rate_pct)); if (v != null) call({ action: "definicoes", settings: { rate_pct: Number(v) } }); }}>Taxa</button>{" "}
          <button className="btn btn-sm btn-ghost" onClick={() => { const v = prompt("Valor mínimo para levantar (Kz). Vazio = sem mínimo.", s.min_payout_kz == null ? "" : String(s.min_payout_kz)); if (v != null) call({ action: "definicoes", settings: { min_payout_kz: v.trim() ? Number(v) : null } }); }}>Mínimo</button>{" "}
          <button className="btn btn-sm btn-ghost" onClick={() => { const v = prompt("Janela de atribuição em dias. Vazio = sem limite.", s.attribution_window_days == null ? "" : String(s.attribution_window_days)); if (v != null) call({ action: "definicoes", settings: { attribution_window_days: v.trim() ? Number(v) : null } }); }}>Janela</button>
        </div>
      )}

      <div className="card">
        <h3>Comissões a pagar ({toPay.length}) · {kz(toPay.reduce((a, c) => a + Number(c.amount_kz), 0))}</h3>
        {asked.size > 0 && <p className="error">💸 {asked.size} afiliado(s) pediram o pagamento: {affs.filter((a) => asked.has(a.id)).map((a) => `${a.name} (${a.code}) a ${d(a.payout_requested_at)}`).join(" · ")}</p>}
        <button className="btn btn-sm btn-ghost" onClick={csv}>Exportar CSV</button>
        <table><thead><tr><th>Afiliado</th><th>Comissão</th><th>Base</th><th>Pagar até</th><th>IBAN / Express</th><th></th></tr></thead>
          <tbody>{toPay.map((c) => (
            <tr key={c.id}>
              <td>{c.affiliates?.name} ({c.affiliates?.code}){asked.has(c.affiliate_id) && <> <span className="pill pill-red">pediu pagamento</span></>}</td><td><b>{kz(c.amount_kz)}</b></td><td>{kz(c.base_kz)} · {c.rate_pct} %</td><td>{d(c.pay_by)}</td>
              <td>{c.affiliates?.iban ?? "—"}<br />{c.affiliates?.mcx_express ?? "—"}</td>
              <td>
                <button className="btn btn-sm" onClick={() => { const ref = prompt("Referência da transferência"); if (ref) call({ action: "pagar", id: c.id, ref }, () => "Comissão marcada como paga."); }}>Paga</button>{" "}
                <button className="btn btn-sm btn-ghost" onClick={() => { const reason = prompt("Motivo da anulação (ex.: encomenda cancelada)"); if (reason) call({ action: "anular", id: c.id, reason }); }}>Anular</button>{" "}
                {c.customer_id && <button className="btn btn-sm btn-ghost" onClick={() => openCustomer(c.customer_id!)}>Cliente</button>}
              </td>
            </tr>))}
          </tbody>
        </table>
      </div>

      {claims.length > 0 && (
        <div className="card">
          <h3>Pedidos manuais por aprovar</h3>
          <ul>{claims.map((c) => (
            <li key={c.id}>{c.affiliates?.name} ({c.affiliates?.code}) diz que trouxe o cliente <b>{c.claim_phone}</b> · {d(c.created_at)}{" "}
              <button className="btn btn-sm" onClick={() => call({ action: "aprovar_reclamacao", id: c.id })}>Aprovar</button>{" "}
              <button className="btn btn-sm btn-ghost" onClick={() => call({ action: "rejeitar_reclamacao", id: c.id })}>Rejeitar</button>
            </li>))}
          </ul>
        </div>
      )}

      <div className="card">
        <h3>Afiliados ({affs.length})</h3>
        <table><thead><tr><th>Código</th><th>Nome</th><th>Contacto</th><th>Estado</th><th>Cliques</th><th>Taxa</th><th></th></tr></thead>
          <tbody>{affs.map((a) => (
            <tr key={a.id}>
              <td>{a.code}</td><td>{a.name}</td><td>{a.phone}<br />{a.email}</td><td>{ST[a.status] ?? a.status}</td><td>{clicks[a.id] ?? 0}</td><td>{a.rate_pct == null ? "global" : `${a.rate_pct} %`}</td>
              <td>
                {a.status !== "activo" && <button className="btn btn-sm" onClick={() => call({ action: "activar", id: a.id }, linkMsg)}>Activar</button>}
                {a.status === "activo" && <><button className="btn btn-sm btn-ghost" onClick={() => call({ action: "link", id: a.id }, linkMsg)}>Novo link do painel</button>{" "}
                  <button className="btn btn-sm btn-ghost" onClick={() => { if (confirm(`Suspender ${a.name}?`)) call({ action: "suspender", id: a.id }); }}>Suspender</button></>}{" "}
                <button className="btn btn-sm btn-ghost" onClick={() => { const v = prompt("Taxa só deste afiliado (%). Vazio = taxa global.", a.rate_pct == null ? "" : String(a.rate_pct)); if (v != null) call({ action: "taxa", id: a.id, rate_pct: v.trim() === "" ? null : Number(v) }); }}>Taxa</button>
              </td>
            </tr>))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
