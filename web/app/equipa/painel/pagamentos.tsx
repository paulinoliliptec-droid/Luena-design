"use client";
// Comprovativos de pagamento recebidos pelo agente no WhatsApp. O admin vê o ficheiro e valida ou rejeita
// (o mesmo que os botões do Telegram). Ao validar, a produção é avisada no Telegram.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Proof = {
  id: number; customer_name: string | null; customer_ref: string | null; customer_id: string | null;
  amount_kz: number | null; reference: string | null; bank: string | null; paid_on: string | null; order_summary: string | null;
  department: string | null; status: "pendente" | "validado" | "rejeitado"; reviewed_by: string | null; reviewed_at: string | null;
  review_note: string | null; storage_paths: string[]; created_at: string;
  dest_iban: string | null; dest_name: string | null; iban_ok: boolean | null; name_ok: boolean | null;
};
const chk = (ok: boolean | null) => ok === true ? <span className="pill pill-green">confere</span> : ok === false ? <span className="pill pill-red">NÃO CONFERE</span> : <span className="pill">não legível</span>;
const DEPT: Record<string, string> = { administracao: "Administração", operacoes: "Operações", brindes: "Brindes", impressao_estampagem: "Impressão e estampagem", corte_costura: "Corte e costura" };
const ST: Record<Proof["status"], { l: string; c: string }> = {
  pendente: { l: "Por validar", c: "pill-red" }, validado: { l: "Validado", c: "pill-green" }, rejeitado: { l: "Rejeitado", c: "" },
};
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const when = (s: string | null) => (s ? new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" }) : "—");

export function Pagamentos({ sb, openCustomer }: { sb: SupabaseClient; openCustomer: (id: string) => void }) {
  const [filter, setFilter] = useState<"pendente" | "todos">("pendente");
  const [list, setList] = useState<Proof[] | null>(null);
  const [sel, setSel] = useState<Proof | null>(null);
  const [urls, setUrls] = useState<{ path: string; url: string; pdf: boolean }[]>([]);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    let q = sb.from("payment_proofs").select("*").order("created_at", { ascending: false }).limit(100);
    if (filter === "pendente") q = q.eq("status", "pendente");
    const { data } = await q;
    setList((data as Proof[]) ?? []);
  }, [sb, filter]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    setUrls([]); setNote(""); setMsg(null);
    if (!sel?.storage_paths.length) return;
    Promise.all(sel.storage_paths.map(async (path) => {
      const { data } = await sb.storage.from("comprovativos").createSignedUrl(path, 600);
      return data ? { path, url: data.signedUrl, pdf: path.endsWith(".pdf") } : null;
    })).then((r) => setUrls(r.filter(Boolean) as { path: string; url: string; pdf: boolean }[]));
  }, [sb, sel]);

  async function decide(action: "approve" | "reject") {
    if (!sel) return;
    if (action === "reject" && !note.trim()) { setMsg({ ok: false, text: "Indique o motivo da rejeição." }); return; }
    setBusy(true);
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/pagamentos", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ id: sel.id, action, note }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: action === "approve" ? `Pagamento validado. Produção avisada no Telegram (${j.productionNotified ?? 0}).` : "Comprovativo rejeitado." } : { ok: false, text: j.error ?? "Não foi possível." });
    await load();
    const { data: fresh } = await sb.from("payment_proofs").select("*").eq("id", sel.id).maybeSingle();
    if (fresh) setSel(fresh as Proof);
  }

  return (
    <div className="crm-split">
      <aside className="crm-list">
        <div className="crm-filters">
          <button className={filter === "pendente" ? "on" : ""} onClick={() => setFilter("pendente")}>Por validar</button>
          <button className={filter === "todos" ? "on" : ""} onClick={() => setFilter("todos")}>Todos</button>
        </div>
        {list === null ? <p className="staff-intro rh-pad">A carregar…</p> : list.length === 0 ? (
          <p className="staff-intro rh-pad">{filter === "pendente" ? "Nenhum comprovativo à espera de validação." : "Ainda não chegaram comprovativos."}</p>
        ) : (
          <ul className="crm-rows">
            {list.map((p) => (
              <li key={p.id}>
                <button className={`crm-row ${sel?.id === p.id ? "sel" : ""}`} onClick={() => setSel(p)}>
                  <span className="ch">#{p.id}</span>
                  <span className="crm-row-main"><strong>{p.customer_name ?? p.customer_ref ?? "Cliente"}</strong><small>{when(p.created_at)}</small></span>
                  <span className="crm-row-side"><strong>{(p.iban_ok === false || p.name_ok === false) ? "⚠️ " : ""}{kz(p.amount_kz)}</strong><span className={`pill ${ST[p.status].c}`}>{ST[p.status].l}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <section className="crm-detail">
        {!sel ? <p className="staff-intro">Escolha um comprovativo. Antes de validar, confirme na conta BAI se o valor entrou.</p> : (
          <div className="pay-detail">
            <header className="pay-head">
              <h2>Comprovativo #{sel.id}</h2>
              <span className={`pill ${ST[sel.status].c}`}>{ST[sel.status].l}</span>
            </header>
            {(sel.iban_ok === false || sel.name_ok === false) && <p className="auth-error pay-alert">Atenção: o destino deste comprovativo não é a conta da Luena Design (BAI, 0040 0000 6111 5727 10149). Não valide sem confirmar.</p>}
            <dl className="pay-dl">
              <dt>Valor</dt><dd><strong>{kz(sel.amount_kz)}</strong></dd>
              <dt>IBAN destino</dt><dd>{sel.dest_iban ?? "—"} {chk(sel.iban_ok)}</dd>
              <dt>Titular destino</dt><dd>{sel.dest_name ?? "—"} {chk(sel.name_ok)}</dd>
              <dt>Cliente</dt><dd>{sel.customer_name ?? "—"}{sel.customer_id && <button className="link-btn" onClick={() => openCustomer(sel.customer_id!)}>abrir ficha</button>}</dd>
              <dt>WhatsApp</dt><dd>{sel.customer_ref ? <a href={`https://wa.me/${sel.customer_ref.replace(/\D/g, "")}`} target="_blank" rel="noopener">{sel.customer_ref}</a> : "—"}</dd>
              <dt>Banco</dt><dd>{sel.bank ?? "—"}</dd>
              <dt>Referência</dt><dd>{sel.reference ?? "—"}</dd>
              <dt>Data</dt><dd>{sel.paid_on ?? "—"}</dd>
              <dt>Secção</dt><dd>{sel.department ? DEPT[sel.department] : "—"}</dd>
              <dt>Pedido</dt><dd>{sel.order_summary ?? "—"}</dd>
              <dt>Recebido</dt><dd>{when(sel.created_at)}</dd>
              {sel.reviewed_by && (<><dt>Decisão</dt><dd>{ST[sel.status].l} por {sel.reviewed_by} · {when(sel.reviewed_at)}{sel.review_note ? ` — ${sel.review_note}` : ""}</dd></>)}
            </dl>
            <div className="pay-files">
              {urls.length === 0 && <p className="staff-note">{sel.storage_paths.length ? "A carregar o ficheiro…" : "Ficheiro não guardado (veja a imagem na conversa do agente)."}</p>}
              {urls.map((u) => u.pdf
                ? <a key={u.path} className="btn btn-sm btn-ghost" href={u.url} target="_blank" rel="noopener">Abrir PDF do comprovativo</a>
                : <a key={u.path} href={u.url} target="_blank" rel="noopener"><img src={u.url} alt={`Comprovativo ${sel.id}`} className="pay-img" /></a>)}
            </div>
            {sel.status === "pendente" && (
              <div className="pay-actions">
                <input className="crm-search" placeholder="Nota (obrigatória para rejeitar)" value={note} onChange={(e) => setNote(e.target.value)} />
                <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => decide("approve")}>✅ Validar pagamento</button>
                <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => decide("reject")}>❌ Rejeitar</button>
              </div>
            )}
            {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
          </div>
        )}
      </section>
    </div>
  );
}
