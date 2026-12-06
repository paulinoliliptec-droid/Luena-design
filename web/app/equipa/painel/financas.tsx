"use client";
// Finanças (só administração): comprovativos do agente (automáticos), lançamentos manuais, facturas,
// extracto bancário, clientes com pagamentos pendentes e dívidas a investidores (autofinanciamento).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseStatement, type StatementRow } from "@/lib/statement";

type Entry = {
  id: number; direction: "entrada" | "saida"; status: string; source: string; amount_kz: number; occurred_on: string; due_date: string | null;
  category: string | null; description: string | null; products: string | null; counterparty: string | null; proof_id: number | null;
  invoice_number: string | null; bank_ref: string | null; document_path: string | null; note: string | null; created_at: string;
};
type Investor = { id: number; name: string; phone: string | null; active: boolean; aportado_kz: number; retorno_kz: number; reembolsado_kz: number; em_divida_kz: number; proximo_prazo: string | null };
type Move = { id: number; investor_id: number; kind: string; amount_kz: number; occurred_on: string; due_date: string | null; note: string | null };

const kz = (n: number | null | undefined) => `${Number(n ?? 0) < 0 ? "-" : ""}${String(Math.round(Math.abs(Number(n ?? 0)))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const dt = (s: string | null) => (s ? s.slice(0, 10).split("-").reverse().join("/") : "—");
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const STATUS: Record<string, string> = { por_validar: "Por validar", pendente: "Pendente", confirmado: "Confirmado", rejeitado: "Rejeitado", anulado: "Anulado" };
const SOURCE: Record<string, string> = { comprovativo: "Comprovativo (agente)", manual: "Manual", extracto: "Extracto", factura: "Factura" };
const CATS_IN = ["Vendas", "Sinal / adiantamento", "Investidor", "Outros"];
const CATS_OUT = ["Compras", "Salários", "Renda", "Energia e água", "Transporte", "Manutenção de máquinas", "Impostos", "Reembolso a investidor", "Outros"];
const KIND: Record<string, string> = { aporte: "Aporte (recebido)", retorno: "Retorno combinado", reembolso: "Reembolso (pago)" };
const pill = (s: string) => (s === "confirmado" ? "pill pill-green" : s === "rejeitado" || s === "anulado" ? "pill" : "pill pill-amber");

async function sha(text: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function Financas({ sb, me }: { sb: SupabaseClient; me: { email: string } }) {
  const [view, setView] = useState<"resumo" | "movimentos" | "pendentes" | "extracto" | "investidores">("resumo");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const { data } = await sb.from("finance_entries").select("*").order("occurred_on", { ascending: false }).order("id", { ascending: false }).limit(1000);
    setEntries((data as Entry[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  const say = (ok: boolean, text: string) => { setMsg({ ok, text }); if (ok) load(); };
  async function openDoc(e: Entry) {
    if (!e.document_path) return;
    const bucket = e.source === "comprovativo" ? "comprovativos" : "financas";
    const { data } = await sb.storage.from(bucket).createSignedUrl(e.document_path, 300);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }
  async function setStatus(e: Entry, status: string) {
    const { error } = await sb.from("finance_entries").update({ status, updated_at: new Date().toISOString(), ...(status === "confirmado" && e.status === "pendente" ? { occurred_on: today() } : {}) }).eq("id", e.id);
    say(!error, error ? "Não foi possível actualizar." : `Movimento #${e.id}: ${STATUS[status]}.`);
  }

  if (!entries) return <p className="staff-note">A carregar…</p>;
  return (
    <div className="rh">
      <div className="crm-status">
        {([["resumo", "Resumo"], ["movimentos", "Movimentos"], ["pendentes", "A receber e a pagar"], ["extracto", "Extracto bancário"], ["investidores", "Investidores"]] as const).map(([v, l]) => (
          <button key={v} className={`btn btn-sm ${view === v ? "btn-primary" : "btn-ghost"}`} onClick={() => { setView(v); setMsg(null); }}>{l}</button>
        ))}
      </div>
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
      {view === "resumo" && <Resumo entries={entries} sb={sb} go={setView} />}
      {view === "movimentos" && <Movimentos entries={entries} sb={sb} me={me} say={say} openDoc={openDoc} setStatus={setStatus} />}
      {view === "pendentes" && <Pendentes entries={entries} openDoc={openDoc} setStatus={setStatus} />}
      {view === "extracto" && <Extracto sb={sb} me={me} say={say} />}
      {view === "investidores" && <Investidores sb={sb} me={me} />}
    </div>
  );
}

// ---------------- Resumo ----------------
function Resumo({ entries, sb, go }: { entries: Entry[]; sb: SupabaseClient; go: (v: "pendentes" | "investidores" | "movimentos") => void }) {
  const [debt, setDebt] = useState<number | null>(null);
  useEffect(() => { sb.from("finance_investor_balance").select("em_divida_kz").then(({ data }) => setDebt((data ?? []).reduce((s, r) => s + Number(r.em_divida_kz), 0))); }, [sb]);
  const month = today().slice(0, 7);
  const sum = (f: (e: Entry) => boolean) => entries.filter(f).reduce((s, e) => s + Number(e.amount_kz), 0);
  const inM = sum((e) => e.direction === "entrada" && e.status === "confirmado" && e.occurred_on.startsWith(month));
  const outM = sum((e) => e.direction === "saida" && e.status === "confirmado" && e.occurred_on.startsWith(month));
  const receber = sum((e) => e.direction === "entrada" && e.status === "pendente");
  const pagar = sum((e) => e.direction === "saida" && e.status === "pendente");
  const porValidar = entries.filter((e) => e.status === "por_validar");
  const atrasados = entries.filter((e) => e.status === "pendente" && e.due_date && e.due_date < today());
  const recent = entries.filter((e) => e.source === "comprovativo").slice(0, 8);
  return (
    <>
      <div className="kpi-grid">
        <div className="kpi kpi-static"><span>Entradas do mês</span><strong>{kz(inM)}</strong></div>
        <div className="kpi kpi-static"><span>Saídas do mês</span><strong>{kz(outM)}</strong></div>
        <div className="kpi kpi-static"><span>Resultado do mês</span><strong>{kz(inM - outM)}</strong></div>
        <button className="kpi" onClick={() => go("pendentes")}><span>A receber de clientes</span><strong>{kz(receber)}</strong></button>
        <button className="kpi" onClick={() => go("pendentes")}><span>A pagar</span><strong>{kz(pagar)}</strong></button>
        <button className={`kpi ${debt ? "kpi-alert" : ""}`} onClick={() => go("investidores")}><span>Em dívida a investidores</span><strong>{debt === null ? "…" : kz(debt)}</strong></button>
      </div>
      {atrasados.length > 0 && <p className="crm-alert">⏰ {atrasados.length} {atrasados.length === 1 ? "pagamento está" : "pagamentos estão"} fora do prazo. Veja em «A receber e a pagar».</p>}
      {porValidar.length > 0 && <p className="crm-alert">🧾 {porValidar.length} {porValidar.length === 1 ? "comprovativo à espera" : "comprovativos à espera"} de validação ({kz(porValidar.reduce((s, e) => s + Number(e.amount_kz), 0))}). Valide no Telegram ou em Pagamentos.</p>}
      <section className="rh-panel">
        <h2>Últimos comprovativos do agente</h2>
        {recent.length === 0 ? <p className="staff-note">Os comprovativos enviados pelos clientes no WhatsApp aparecem aqui automaticamente, com o valor e os produtos pagos.</p> : (
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Data</th><th>Cliente</th><th>Produtos</th><th>Valor</th><th>Estado</th></tr></thead>
            <tbody>{recent.map((e) => <tr key={e.id}><td>{dt(e.occurred_on)}</td><td>{e.counterparty ?? "—"}</td><td className="fin-desc">{e.products ?? "—"}</td><td>{kz(e.amount_kz)}</td><td><span className={pill(e.status)}>{STATUS[e.status]}</span></td></tr>)}</tbody>
          </table></div>
        )}
        <button className="btn btn-sm btn-ghost" onClick={() => go("movimentos")}>Ver todos os movimentos</button>
      </section>
    </>
  );
}

// ---------------- Movimentos (lista + novo lançamento / factura) ----------------
function Movimentos({ entries, sb, me, say, openDoc, setStatus }: { entries: Entry[]; sb: SupabaseClient; me: { email: string }; say: (ok: boolean, t: string) => void; openDoc: (e: Entry) => void; setStatus: (e: Entry, s: string) => void }) {
  const [q, setQ] = useState("");
  const [dir, setDir] = useState("");
  const [src, setSrc] = useState("");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [form, setForm] = useState<null | { direction: "entrada" | "saida" }>(null);
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => entries.filter((e) =>
    (!dir || e.direction === dir) && (!src || e.source === src) && (!month || e.occurred_on.startsWith(month)) &&
    (!q || `${e.description} ${e.products} ${e.counterparty} ${e.invoice_number} ${e.bank_ref}`.toLowerCase().includes(q.toLowerCase()))), [entries, q, dir, src, month]);
  const tot = list.filter((e) => e.status === "confirmado").reduce((s, e) => s + (e.direction === "entrada" ? 1 : -1) * Number(e.amount_kz), 0);

  async function save(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const amount = Number(String(f.get("amount") ?? "").replace(/\./g, "").replace(",", "."));
    if (!(amount > 0)) { say(false, "Indique um valor maior que zero."); return; }
    setBusy(true);
    let document_path: string | null = null;
    const file = f.get("file");
    if (file instanceof File && file.size > 0) {
      if (file.size > 10 * 1024 * 1024) { setBusy(false); say(false, "O ficheiro tem mais de 10 MB."); return; }
      const path = `facturas/${today()}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
      const up = await sb.storage.from("financas").upload(path, file, { contentType: file.type || undefined });
      if (up.error) { setBusy(false); say(false, "Não foi possível carregar o ficheiro."); return; }
      document_path = path;
    }
    const paid = f.get("paid") === "on";
    const { error } = await sb.from("finance_entries").insert({
      direction: form!.direction, amount_kz: amount, status: paid ? "confirmado" : "pendente",
      source: document_path || f.get("invoice_number") ? "factura" : "manual",
      occurred_on: String(f.get("occurred_on") || today()), due_date: paid ? null : String(f.get("due_date") || "") || null,
      category: String(f.get("category") || "") || null, counterparty: String(f.get("counterparty") || "").trim() || null,
      description: String(f.get("description") || "").trim() || null, products: String(f.get("products") || "").trim() || null,
      invoice_number: String(f.get("invoice_number") || "").trim() || null, document_path, created_by: me.email,
    });
    setBusy(false);
    if (!error) setForm(null);
    say(!error, error ? "Não foi possível guardar." : paid ? "Movimento registado." : "Registado como pendente (aparece em «A receber e a pagar»).");
  }

  return (
    <section className="rh-panel">
      <div className="esc-actions">
        <button className="btn btn-sm btn-primary" onClick={() => setForm({ direction: "entrada" })}>+ Entrada</button>
        <button className="btn btn-sm btn-primary" onClick={() => setForm({ direction: "saida" })}>+ Saída / despesa</button>
        <small>Para facturas, junte o ficheiro (PDF ou foto) e o número da factura.</small>
      </div>
      {form && (
        <form className="fin-form" onSubmit={save}>
          <h3>{form.direction === "entrada" ? "Nova entrada" : "Nova saída / despesa"}</h3>
          <label>Valor (Kz)<input name="amount" inputMode="decimal" required placeholder="13000" /></label>
          <label>Data<input name="occurred_on" type="date" defaultValue={today()} /></label>
          <label>Categoria<select name="category">{(form.direction === "entrada" ? CATS_IN : CATS_OUT).map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>{form.direction === "entrada" ? "Cliente" : "Fornecedor / a quem"}<input name="counterparty" /></label>
          <label className="fin-wide">Descrição<input name="description" placeholder={form.direction === "entrada" ? "Ex.: 30 T-shirts festa escola" : "Ex.: tinteiros sublimação"} /></label>
          {form.direction === "entrada" && <label className="fin-wide">Produtos pagos<input name="products" /></label>}
          <label>N.º da factura<input name="invoice_number" /></label>
          <label>Ficheiro (factura/recibo)<input name="file" type="file" accept="application/pdf,image/*" /></label>
          <label className="fin-check"><input name="paid" type="checkbox" defaultChecked /> Já {form.direction === "entrada" ? "recebido" : "pago"}</label>
          <label>Prazo (se ainda não {form.direction === "entrada" ? "recebido" : "pago"})<input name="due_date" type="date" /></label>
          <div className="esc-actions fin-wide"><button className="btn btn-sm btn-primary" disabled={busy}>{busy ? "A guardar…" : "Guardar"}</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setForm(null)}>Cancelar</button></div>
        </form>
      )}
      <div className="esc-actions">
        <input placeholder="Procurar (cliente, produto, factura…)" value={q} onChange={(e) => setQ(e.target.value)} />
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mês" />
        <select value={dir} onChange={(e) => setDir(e.target.value)}><option value="">Entradas e saídas</option><option value="entrada">Só entradas</option><option value="saida">Só saídas</option></select>
        <select value={src} onChange={(e) => setSrc(e.target.value)}><option value="">Todas as origens</option>{Object.entries(SOURCE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {month && <button className="btn btn-sm btn-ghost" onClick={() => setMonth("")}>Todos os meses</button>}
      </div>
      <p className="staff-note">{list.length} movimentos · saldo confirmado do filtro: <strong>{kz(tot)}</strong></p>
      <div className="rh-scroll"><table className="rh-table">
        <thead><tr><th>Data</th><th>Tipo</th><th>Descrição</th><th>Cliente / fornecedor</th><th>Valor</th><th>Estado</th><th>Origem</th><th></th></tr></thead>
        <tbody>{list.map((e) => (
          <tr key={e.id} className={e.status === "anulado" || e.status === "rejeitado" ? "cat-off" : ""}>
            <td>{dt(e.occurred_on)}</td>
            <td>{e.direction === "entrada" ? "⬇️ Entrada" : "⬆️ Saída"}{e.category ? <small><br />{e.category}</small> : null}</td>
            <td className="fin-desc">{e.description ?? "—"}{e.products ? <small><br />{e.products}</small> : null}{e.invoice_number ? <small><br />Factura {e.invoice_number}</small> : null}</td>
            <td>{e.counterparty ?? "—"}</td>
            <td className={e.direction === "entrada" ? "fin-in" : "fin-out"}>{e.direction === "saida" ? "-" : ""}{kz(e.amount_kz)}</td>
            <td><span className={pill(e.status)}>{STATUS[e.status]}</span>{e.due_date && e.status === "pendente" ? <small><br />até {dt(e.due_date)}</small> : null}</td>
            <td><small>{SOURCE[e.source]}</small></td>
            <td className="fin-actions">
              {e.document_path && <button className="btn btn-sm btn-ghost" onClick={() => openDoc(e)}>Ficheiro</button>}
              {e.status === "pendente" && <button className="btn btn-sm" onClick={() => setStatus(e, "confirmado")}>{e.direction === "entrada" ? "Recebido" : "Pago"}</button>}
              {e.source !== "comprovativo" && e.status !== "anulado" && <button className="btn btn-sm btn-ghost" onClick={() => confirm("Anular este movimento?") && setStatus(e, "anulado")}>Anular</button>}
            </td>
          </tr>
        ))}</tbody>
      </table></div>
      {list.length === 0 && <p className="staff-note">Sem movimentos neste filtro.</p>}
    </section>
  );
}

// ---------------- A receber e a pagar ----------------
function Pendentes({ entries, openDoc, setStatus }: { entries: Entry[]; openDoc: (e: Entry) => void; setStatus: (e: Entry, s: string) => void }) {
  const open = entries.filter((e) => e.status === "pendente").sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
  const byClient = new Map<string, Entry[]>();
  for (const e of open.filter((x) => x.direction === "entrada")) byClient.set(e.counterparty ?? "Sem nome", [...(byClient.get(e.counterparty ?? "Sem nome") ?? []), e]);
  const pagar = open.filter((e) => e.direction === "saida");
  const late = (e: Entry) => e.due_date && e.due_date < today();
  const Row = ({ e }: { e: Entry }) => (
    <tr className={late(e) ? "fin-late" : ""}>
      <td>{e.description ?? "—"}{e.products ? <small><br />{e.products}</small> : null}</td><td>{kz(e.amount_kz)}</td>
      <td>{dt(e.due_date)}{late(e) ? <small><br />em atraso</small> : null}</td>
      <td className="fin-actions">{e.document_path && <button className="btn btn-sm btn-ghost" onClick={() => openDoc(e)}>Ficheiro</button>}<button className="btn btn-sm" onClick={() => setStatus(e, "confirmado")}>{e.direction === "entrada" ? "Recebido" : "Pago"}</button></td>
    </tr>
  );
  return (
    <>
      <section className="rh-panel">
        <h2>Clientes com pagamentos pendentes</h2>
        {byClient.size === 0 ? <p className="staff-note">Nenhum. Para registar um valor em dívida, crie uma entrada em «Movimentos» e desmarque «Já recebido».</p> : [...byClient].map(([name, list]) => (
          <div key={name} className="fin-group">
            <h3>{name} · <span className="fin-in">{kz(list.reduce((s, e) => s + Number(e.amount_kz), 0))}</span></h3>
            <div className="rh-scroll"><table className="rh-table"><thead><tr><th>Descrição</th><th>Valor</th><th>Prazo</th><th></th></tr></thead><tbody>{list.map((e) => <Row key={e.id} e={e} />)}</tbody></table></div>
          </div>
        ))}
      </section>
      <section className="rh-panel">
        <h2>A pagar (fornecedores e despesas)</h2>
        {pagar.length === 0 ? <p className="staff-note">Nada por pagar.</p> : (
          <div className="rh-scroll"><table className="rh-table"><thead><tr><th>Descrição</th><th>Valor</th><th>Prazo</th><th></th></tr></thead><tbody>{pagar.map((e) => <Row key={e.id} e={e} />)}</tbody></table></div>
        )}
      </section>
    </>
  );
}

// ---------------- Extracto bancário (CSV) ----------------
function Extracto({ sb, me, say }: { sb: SupabaseClient; me: { email: string }; say: (ok: boolean, t: string) => void }) {
  const [rows, setRows] = useState<(StatementRow & { hash: string; dup: boolean })[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function read(f: File) {
    setFile(f); setRows(null); setInfo(null);
    if (!/\.(csv|txt)$/i.test(f.name)) { setInfo("Use o extracto em CSV (no BAI Directo: exportar movimentos → CSV/Excel e guardar como CSV)."); return; }
    const p = parseStatement(await f.text());
    if (p.error) { setInfo(p.error); return; }
    const withHash = await Promise.all(p.rows.map(async (r) => ({ ...r, hash: await sha(`${r.date}|${r.description}|${r.amount}|${r.ref ?? ""}`), dup: false })));
    const { data } = await sb.from("finance_entries").select("import_hash").in("import_hash", withHash.map((r) => r.hash));
    const seen = new Set((data ?? []).map((d) => d.import_hash));
    setRows(withHash.map((r) => ({ ...r, dup: seen.has(r.hash) })));
    setInfo(`${p.rows.length} movimentos lidos${p.skipped ? `, ${p.skipped} linhas ignoradas (saldos, totais)` : ""}.`);
  }
  async function importar() {
    if (!rows || !file) return;
    const novos = rows.filter((r) => !r.dup);
    if (!novos.length) { say(false, "Todos estes movimentos já tinham sido importados."); return; }
    setBusy(true);
    const path = `extractos/${today()}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
    await sb.storage.from("financas").upload(path, file, { contentType: "text/csv" });
    const { error } = await sb.from("finance_entries").insert(novos.map((r) => ({
      direction: r.amount >= 0 ? "entrada" : "saida", status: "confirmado", source: "extracto", amount_kz: Math.abs(r.amount),
      occurred_on: r.date, description: r.description, bank_ref: r.ref, import_hash: r.hash, document_path: path,
      category: r.amount >= 0 ? null : null, created_by: me.email,
    })));
    setBusy(false);
    if (!error) { setRows(null); setFile(null); }
    say(!error, error ? "Não foi possível importar (alguns movimentos podem já existir)." : `${novos.length} movimentos importados do extracto.`);
  }
  return (
    <section className="rh-panel">
      <h2>Importar extracto bancário</h2>
      <p className="staff-note">Carregue o extracto em CSV. Os movimentos já importados são reconhecidos e não se repetem. Os créditos entram como entradas e os débitos como saídas. Os comprovativos do agente continuam separados (origem «Comprovativo»): compare-os com as linhas do extracto.</p>
      <input type="file" accept=".csv,.txt,text/csv" onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
      {info && <p className="staff-note">{info}</p>}
      {rows && rows.length > 0 && (
        <>
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Data</th><th>Descrição</th><th>Ref.</th><th>Valor</th><th></th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.hash} className={r.dup ? "cat-off" : ""}><td>{dt(r.date)}</td><td className="fin-desc">{r.description}</td><td>{r.ref ?? "—"}</td><td className={r.amount >= 0 ? "fin-in" : "fin-out"}>{kz(r.amount)}</td><td>{r.dup ? <small>já importado</small> : null}</td></tr>)}</tbody>
          </table></div>
          <button className="btn btn-sm btn-primary" onClick={importar} disabled={busy}>{busy ? "A importar…" : `Importar ${rows.filter((r) => !r.dup).length} movimentos`}</button>
        </>
      )}
    </section>
  );
}

// ---------------- Investidores (autofinanciamento) ----------------
function Investidores({ sb, me }: { sb: SupabaseClient; me: { email: string } }) {
  const [list, setList] = useState<Investor[] | null>(null);
  const [moves, setMoves] = useState<Move[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    const [b, m] = await Promise.all([
      sb.from("finance_investor_balance").select("*").order("em_divida_kz", { ascending: false }),
      sb.from("finance_investor_moves").select("*").order("occurred_on", { ascending: false }),
    ]);
    setList((b.data as Investor[]) ?? []); setMoves((m.data as Move[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function addInvestor(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const { error } = await sb.from("finance_investors").insert({ name: String(f.get("name")).trim(), phone: String(f.get("phone") || "").trim() || null, note: String(f.get("note") || "").trim() || null });
    setMsg(error ? { ok: false, text: "Não foi possível guardar." } : { ok: true, text: "Investidor registado." });
    if (!error) setAdding(false);
    load();
  }
  async function addMove(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const amount = Number(String(f.get("amount") ?? "").replace(/\./g, "").replace(",", "."));
    if (!(amount > 0) || !sel) { setMsg({ ok: false, text: "Indique um valor maior que zero." }); return; }
    const kind = String(f.get("kind"));
    const inv = list?.find((i) => i.id === sel);
    const { error } = await sb.from("finance_investor_moves").insert({ investor_id: sel, kind, amount_kz: amount, occurred_on: String(f.get("occurred_on") || today()), due_date: String(f.get("due_date") || "") || null, note: String(f.get("note") || "").trim() || null, created_by: me.email });
    // O dinheiro que entra ou sai também fica nos movimentos da empresa.
    if (!error && kind !== "retorno") await sb.from("finance_entries").insert({ direction: kind === "aporte" ? "entrada" : "saida", status: "confirmado", source: "manual", amount_kz: amount, occurred_on: String(f.get("occurred_on") || today()), category: kind === "aporte" ? "Investidor" : "Reembolso a investidor", counterparty: inv?.name ?? null, description: kind === "aporte" ? "Aporte de investidor (autofinanciamento)" : "Reembolso a investidor", created_by: me.email });
    setMsg(error ? { ok: false, text: "Não foi possível guardar." } : { ok: true, text: "Movimento registado." });
    (ev.target as HTMLFormElement).reset();
    load();
  }
  if (!list) return <p className="staff-note">A carregar…</p>;
  const total = list.reduce((s, i) => s + Number(i.em_divida_kz), 0);
  const p = list.find((i) => i.id === sel);
  return (
    <section className="rh-panel">
      <h2>Investidores (autofinanciamento) · em dívida: {kz(total)}</h2>
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"}>{msg.text}</p>}
      <div className="rh-scroll"><table className="rh-table">
        <thead><tr><th>Investidor</th><th>Aportado</th><th>Retorno combinado</th><th>Reembolsado</th><th>Em dívida</th><th>Próximo prazo</th><th></th></tr></thead>
        <tbody>{list.map((i) => (
          <tr key={i.id} className={sel === i.id ? "fin-sel" : ""}>
            <td><strong>{i.name}</strong>{i.phone ? <small><br />{i.phone}</small> : null}</td><td>{kz(i.aportado_kz)}</td><td>{kz(i.retorno_kz)}</td><td>{kz(i.reembolsado_kz)}</td>
            <td><strong className={Number(i.em_divida_kz) > 0 ? "fin-out" : ""}>{kz(i.em_divida_kz)}</strong></td><td>{dt(i.proximo_prazo)}</td>
            <td><button className="btn btn-sm btn-ghost" onClick={() => setSel(sel === i.id ? null : i.id)}>{sel === i.id ? "Fechar" : "Movimentos"}</button></td>
          </tr>
        ))}</tbody>
      </table></div>
      {list.length === 0 && <p className="staff-note">Registe aqui quem financia a empresa e quanto lhe é devido.</p>}
      {!adding ? <button className="btn btn-sm btn-primary" onClick={() => setAdding(true)}>+ Investidor</button> : (
        <form className="fin-form" onSubmit={addInvestor}>
          <label>Nome<input name="name" required /></label><label>Telefone<input name="phone" /></label><label className="fin-wide">Notas (condições combinadas)<input name="note" /></label>
          <div className="esc-actions fin-wide"><button className="btn btn-sm btn-primary">Guardar</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdding(false)}>Cancelar</button></div>
        </form>
      )}
      {p && (
        <div className="fin-group">
          <h3>{p.name}</h3>
          <form className="fin-form" onSubmit={addMove}>
            <label>Tipo<select name="kind">{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>Valor (Kz)<input name="amount" inputMode="decimal" required /></label>
            <label>Data<input name="occurred_on" type="date" defaultValue={today()} /></label>
            <label>Prazo de devolução<input name="due_date" type="date" /></label>
            <label className="fin-wide">Nota<input name="note" /></label>
            <div className="esc-actions fin-wide"><button className="btn btn-sm btn-primary">Registar</button><small>Aportes e reembolsos entram também nos movimentos da empresa.</small></div>
          </form>
          <div className="rh-scroll"><table className="rh-table"><thead><tr><th>Data</th><th>Tipo</th><th>Valor</th><th>Prazo</th><th>Nota</th></tr></thead>
            <tbody>{moves.filter((m) => m.investor_id === p.id).map((m) => <tr key={m.id}><td>{dt(m.occurred_on)}</td><td>{KIND[m.kind]}</td><td>{kz(m.amount_kz)}</td><td>{dt(m.due_date)}</td><td>{m.note ?? ""}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
    </section>
  );
}
