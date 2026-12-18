"use client";
// CRM do administrador: conversas do agente, clientes e pipeline. Acesso garantido por RLS (só admin).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Conv = {
  id: string; channel: string; customer_id: string | null; customer_phone: string | null; customer_email: string | null;
  customer_name: string | null; started_at: string | null; title: string | null; summary: string | null;
  transcript: { role: string; message: string }[]; product: string | null; quantity: number | null; deadline: string | null;
  location: string | null; estimated_value_kz: number | null; order_confirmed: boolean; needs_human: boolean;
  handoff_reason: string | null; status: string;
};
type Customer = {
  id: string; name: string | null; phone: string | null; email: string | null; company: string | null; location: string | null;
  source: string; stage: string; notes: string | null; last_contact_at: string | null; created_at: string;
};
type Deal = { id: string; customer_id: string; title: string; product: string | null; quantity: number | null; value_kz: number | null; stage: string; created_at: string };
type Activity = { id: number; kind: string; body: string; author_email: string | null; created_at: string };

export const STAGES: { v: string; l: string }[] = [
  { v: "novo", l: "Novo" }, { v: "qualificado", l: "Qualificado" }, { v: "proposta", l: "Proposta" },
  { v: "negociacao", l: "Negociação" }, { v: "ganho", l: "Ganho" }, { v: "perdido", l: "Perdido" },
];
const STATUS: Record<string, string> = { novo: "Por tratar", em_tratamento: "Em tratamento", tratado: "Tratado", arquivado: "Arquivado" };
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const when = (s: string | null) => (s ? new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" }) : "—");
const waLink = (phone: string | null) => (phone ? `https://wa.me/${phone.replace(/\D/g, "")}` : null);
const customerText = (c: Conv, m: { role: string; message: string }) => {
  if (c.channel !== "email" || m.role !== "user") return m.message;
  const x = /<<<\n([\s\S]*?)\n>>>/.exec(m.message);
  return x ? x[1].trim() : m.message;
};

// ---------------- Resumo ----------------
export function Overview({ sb, go }: { sb: SupabaseClient; go: (t: string) => void }) {
  const [k, setK] = useState<{ open: number; human: number; confirmed: number; customers: number; pipeline: number } | null>(null);
  useEffect(() => {
    (async () => {
      const c = (q: any) => q.then((r: any) => r.count ?? 0);
      const [open, human, confirmed, customers, deals] = await Promise.all([
        c(sb.from("agent_conversations").select("id", { count: "exact", head: true }).eq("status", "novo")),
        c(sb.from("agent_conversations").select("id", { count: "exact", head: true }).eq("needs_human", true).in("status", ["novo", "em_tratamento"])),
        c(sb.from("agent_conversations").select("id", { count: "exact", head: true }).eq("order_confirmed", true)),
        c(sb.from("crm_customers").select("id", { count: "exact", head: true })),
        sb.from("crm_deals").select("value_kz").not("stage", "in", "(ganho,perdido)").then((r) => r.data ?? []),
      ]);
      setK({ open, human, confirmed, customers, pipeline: (deals as { value_kz: number | null }[]).reduce((s, d) => s + Number(d.value_kz ?? 0), 0) });
    })();
  }, [sb]);
  if (!k) return <p className="staff-intro">A carregar indicadores…</p>;
  return (
    <div className="kpi-grid">
      <button className="kpi" onClick={() => go("conversas")}><span>Conversas por tratar</span><strong>{k.open}</strong></button>
      <button className="kpi kpi-alert" onClick={() => go("conversas")}><span>Precisam de consultor</span><strong>{k.human}</strong></button>
      <button className="kpi" onClick={() => go("conversas")}><span>Pedidos confirmados pelo agente</span><strong>{k.confirmed}</strong></button>
      <button className="kpi" onClick={() => go("clientes")}><span>Clientes</span><strong>{k.customers}</strong></button>
      <button className="kpi" onClick={() => go("pipeline")}><span>Pipeline em aberto</span><strong>{kz(k.pipeline)}</strong></button>
    </div>
  );
}

// ---------------- Conversas ----------------
export function Conversations({ sb, me, openCustomer }: { sb: SupabaseClient; me: { id: string; email: string }; openCustomer: (id: string) => void }) {
  const [filter, setFilter] = useState<"abertas" | "humano" | "confirmados" | "todas">("abertas");
  const [rows, setRows] = useState<Conv[] | null>(null);
  const [sel, setSel] = useState<Conv | null>(null);

  const load = useCallback(async () => {
    let q = sb.from("agent_conversations").select("*").order("started_at", { ascending: false, nullsFirst: false }).limit(100);
    if (filter === "abertas") q = q.in("status", ["novo", "em_tratamento"]);
    if (filter === "humano") q = q.eq("needs_human", true).in("status", ["novo", "em_tratamento"]);
    if (filter === "confirmados") q = q.eq("order_confirmed", true);
    const { data } = await q;
    setRows((data as Conv[]) ?? []);
  }, [sb, filter]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(c: Conv, status: string) {
    await sb.from("agent_conversations").update({ status, handled_by: me.id, handled_at: new Date().toISOString() }).eq("id", c.id);
    if (c.customer_id) {
      await sb.from("crm_activities").insert({ customer_id: c.customer_id, conversation_id: c.id, author_id: me.id, author_email: me.email, kind: "sistema", body: `Conversa marcada como «${STATUS[status]}».` });
    }
    setSel({ ...c, status });
    load();
  }

  return (
    <div className="crm-split">
      <section className="crm-list">
        <div className="crm-filters" role="tablist">
          {([["abertas", "Por tratar"], ["humano", "Precisam de consultor"], ["confirmados", "Pedidos confirmados"], ["todas", "Todas"]] as const).map(([v, l]) => (
            <button key={v} role="tab" aria-selected={filter === v} className={filter === v ? "on" : ""} onClick={() => setFilter(v)}>{l}</button>
          ))}
        </div>
        {rows === null && <p className="staff-intro">A carregar…</p>}
        {rows?.length === 0 && <p className="staff-intro">Sem conversas neste filtro. As conversas do agente aparecem aqui alguns minutos depois de terminarem.</p>}
        <ul className="crm-rows">
          {rows?.map((c) => (
            <li key={c.id}>
              <button className={`crm-row ${sel?.id === c.id ? "sel" : ""}`} onClick={() => setSel(c)}>
                <span className={`ch ch-${c.channel}`}>{c.channel === "whatsapp" ? "WhatsApp" : c.channel === "email" ? "Email" : "Agente"}</span>
                <span className="crm-row-main">
                  <strong>{c.customer_name || c.customer_phone || c.customer_email || "Cliente"}</strong>
                  <small>{c.title || c.summary?.slice(0, 80) || "Conversa"}</small>
                </span>
                <span className="crm-row-side">
                  {c.needs_human && <span className="pill pill-red">Consultor</span>}
                  {c.order_confirmed && <span className="pill pill-green">Pedido</span>}
                  <small>{when(c.started_at)}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="crm-detail">
        {!sel && <p className="staff-intro">Escolha uma conversa para ver os detalhes.</p>}
        {sel && (
          <>
            <header className="crm-detail-head">
              <div>
                <h2>{sel.customer_name || sel.customer_phone || sel.customer_email || "Cliente"}</h2>
                <p className="muted">{sel.customer_phone ?? sel.customer_email ?? ""} · {when(sel.started_at)} · {STATUS[sel.status]}</p>
              </div>
              <div className="crm-actions">
                {waLink(sel.customer_phone) && <a className="btn btn-sm btn-wa" href={waLink(sel.customer_phone)!} target="_blank" rel="noopener">Responder no WhatsApp</a>}
                {sel.customer_email && <a className="btn btn-sm btn-ghost" href={`mailto:${sel.customer_email}`}>Responder por email</a>}
                {sel.customer_id && <button className="btn btn-sm btn-ghost" onClick={() => openCustomer(sel.customer_id!)}>Ficha do cliente</button>}
              </div>
            </header>
            {sel.needs_human && <p className="crm-alert">Precisa de consultor{sel.handoff_reason ? `: ${sel.handoff_reason}` : ""}</p>}
            <dl className="crm-facts">
              <div><dt>Produto</dt><dd>{sel.product ?? "—"}</dd></div>
              <div><dt>Quantidade</dt><dd>{sel.quantity ?? "—"}</dd></div>
              <div><dt>Prazo</dt><dd>{sel.deadline ?? "—"}</dd></div>
              <div><dt>Local</dt><dd>{sel.location ?? "—"}</dd></div>
              <div><dt>Valor estimado</dt><dd>{kz(sel.estimated_value_kz)}</dd></div>
              <div><dt>Pedido confirmado</dt><dd>{sel.order_confirmed ? "Sim" : "Não"}</dd></div>
            </dl>
            {sel.summary && <p className="crm-summary">{sel.summary}</p>}
            <div className="crm-status">
              {["novo", "em_tratamento", "tratado", "arquivado"].map((s) => (
                <button key={s} className={sel.status === s ? "on" : ""} onClick={() => setStatus(sel, s)}>{STATUS[s]}</button>
              ))}
            </div>
            <div className="chat">
              {sel.transcript.map((m, i) => (
                <div key={i} className={`bubble ${m.role === "agent" ? "agent" : "user"}`}>{customerText(sel, m)}</div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

// ---------------- Clientes ----------------
export function Customers({ sb, me, focusId }: { sb: SupabaseClient; me: { id: string; email: string }; focusId: string | null }) {
  const [rows, setRows] = useState<Customer[] | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Customer | null>(null);
  const [acts, setActs] = useState<Activity[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const { data } = await sb.from("crm_customers").select("*").order("last_contact_at", { ascending: false, nullsFirst: false }).limit(300);
    setRows((data as Customer[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  const open = useCallback(async (c: Customer) => {
    setSel(c);
    const [a, d] = await Promise.all([
      sb.from("crm_activities").select("id, kind, body, author_email, created_at").eq("customer_id", c.id).order("created_at", { ascending: false }).limit(100),
      sb.from("crm_deals").select("*").eq("customer_id", c.id).order("created_at", { ascending: false }),
    ]);
    setActs((a.data as Activity[]) ?? []);
    setDeals((d.data as Deal[]) ?? []);
  }, [sb]);

  useEffect(() => {
    if (focusId && rows) { const c = rows.find((r) => r.id === focusId); if (c) open(c); }
  }, [focusId, rows, open]);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return rows ?? [];
    return (rows ?? []).filter((c) => [c.name, c.phone, c.email, c.company, c.location].some((v) => v?.toLowerCase().includes(t)));
  }, [rows, q]);

  async function save(c: Customer, patch: Partial<Customer>) {
    const { data } = await sb.from("crm_customers").update(patch).eq("id", c.id).select().single();
    if (patch.stage && patch.stage !== c.stage) {
      await sb.from("crm_activities").insert({ customer_id: c.id, author_id: me.id, author_email: me.email, kind: "etapa", body: `Etapa: ${STAGES.find((s) => s.v === c.stage)?.l} → ${STAGES.find((s) => s.v === patch.stage)?.l}` });
    }
    if (data) { setSel(data as Customer); open(data as Customer); }
    load();
  }

  async function addNote(kind: string) {
    if (!sel || !note.trim()) return;
    await sb.from("crm_activities").insert({ customer_id: sel.id, author_id: me.id, author_email: me.email, kind, body: note.trim().slice(0, 4000) });
    setNote("");
    await sb.from("crm_customers").update({ last_contact_at: new Date().toISOString() }).eq("id", sel.id);
    open(sel);
  }

  async function addDeal() {
    if (!sel) return;
    const title = prompt("Título do negócio (ex.: 50 camisolas Natal)");
    if (!title) return;
    const value = prompt("Valor estimado em Kz (opcional)");
    await sb.from("crm_deals").insert({ customer_id: sel.id, title: title.slice(0, 200), value_kz: value ? Number(value.replace(/\D/g, "")) || null : null, owner_id: me.id });
    open(sel);
  }

  async function createCustomer(form: FormData) {
    const name = String(form.get("name") || "").trim();
    const phoneRaw = String(form.get("phone") || "").replace(/[^\d+]/g, "");
    const phone = phoneRaw ? (phoneRaw.startsWith("+") ? phoneRaw : `+244${phoneRaw.replace(/^244/, "")}`) : null;
    const email = String(form.get("email") || "").trim().toLowerCase() || null;
    if (!name && !phone && !email) return;
    const { data, error } = await sb.from("crm_customers").insert({ name: name || null, phone, email, source: "manual", owner_id: me.id }).select().single();
    if (error) { alert(error.code === "23505" ? "Já existe um cliente com esse telefone ou email." : "Não foi possível criar o cliente."); return; }
    setCreating(false);
    await load();
    open(data as Customer);
  }

  return (
    <div className="crm-split">
      <section className="crm-list">
        <div className="crm-toolbar">
          <input className="crm-search" placeholder="Procurar nome, telefone, email…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Procurar clientes" />
          <button className="btn btn-sm btn-primary" onClick={() => setCreating(true)}>Novo cliente</button>
        </div>
        {creating && (
          <form className="crm-new" action={createCustomer}>
            <input name="name" placeholder="Nome" />
            <input name="phone" placeholder="Telefone (ex.: 923 000 000)" />
            <input name="email" type="email" placeholder="Email" />
            <div className="crm-new-actions"><button className="btn btn-sm btn-primary" type="submit">Criar</button><button className="btn btn-sm btn-ghost" type="button" onClick={() => setCreating(false)}>Cancelar</button></div>
          </form>
        )}
        {rows === null && <p className="staff-intro">A carregar…</p>}
        {rows?.length === 0 && <p className="staff-intro">Ainda sem clientes. São criados automaticamente a partir das conversas do agente.</p>}
        <ul className="crm-rows">
          {filtered.map((c) => (
            <li key={c.id}>
              <button className={`crm-row ${sel?.id === c.id ? "sel" : ""}`} onClick={() => open(c)}>
                <span className={`ch ch-${c.source}`}>{c.source === "whatsapp" ? "WhatsApp" : c.source === "email" ? "Email" : "Manual"}</span>
                <span className="crm-row-main"><strong>{c.name || c.phone || c.email}</strong><small>{c.phone ?? c.email ?? ""}</small></span>
                <span className="crm-row-side"><span className={`pill stage-${c.stage}`}>{STAGES.find((s) => s.v === c.stage)?.l}</span><small>{when(c.last_contact_at)}</small></span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="crm-detail">
        {!sel && <p className="staff-intro">Escolha um cliente para ver a ficha.</p>}
        {sel && (
          <>
            <header className="crm-detail-head">
              <div>
                <h2>{sel.name || "Cliente sem nome"}</h2>
                <p className="muted">Cliente desde {new Date(sel.created_at).toLocaleDateString("pt-PT")}</p>
              </div>
              <div className="crm-actions">
                {waLink(sel.phone) && <a className="btn btn-sm btn-wa" href={waLink(sel.phone)!} target="_blank" rel="noopener">WhatsApp</a>}
                {sel.email && <a className="btn btn-sm btn-ghost" href={`mailto:${sel.email}`}>Email</a>}
              </div>
            </header>
            <form className="crm-form" key={sel.id} onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              save(sel, { name: String(f.get("name") || "") || null, company: String(f.get("company") || "") || null, location: String(f.get("location") || "") || null, email: String(f.get("email") || "").toLowerCase() || null, notes: String(f.get("notes") || "") || null });
            }}>
              <label>Nome<input name="name" defaultValue={sel.name ?? ""} /></label>
              <label>Empresa<input name="company" defaultValue={sel.company ?? ""} /></label>
              <label>Telefone<input value={sel.phone ?? ""} disabled /></label>
              <label>Email<input name="email" type="email" defaultValue={sel.email ?? ""} /></label>
              <label>Localidade<input name="location" defaultValue={sel.location ?? ""} /></label>
              <label>Etapa
                <select value={sel.stage} onChange={(e) => save(sel, { stage: e.target.value })}>
                  {STAGES.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}
                </select>
              </label>
              <label className="wide">Notas internas<textarea name="notes" rows={2} defaultValue={sel.notes ?? ""} /></label>
              <div className="wide"><button className="btn btn-sm btn-primary" type="submit">Guardar ficha</button></div>
            </form>

            <h3 className="crm-h3">Negócios <button className="btn btn-sm btn-ghost" onClick={addDeal}>+ Negócio</button></h3>
            {deals.length === 0 ? <p className="muted">Sem negócios.</p> : (
              <ul className="deal-list">{deals.map((d) => <li key={d.id}><strong>{d.title}</strong><span>{kz(d.value_kz)}</span><span className={`pill stage-${d.stage}`}>{STAGES.find((s) => s.v === d.stage)?.l}</span></li>)}</ul>
            )}

            <h3 className="crm-h3">Histórico</h3>
            <div className="crm-note">
              <textarea rows={2} placeholder="Escrever nota, resumo de chamada…" value={note} onChange={(e) => setNote(e.target.value)} />
              <div><button className="btn btn-sm btn-primary" onClick={() => addNote("nota")}>Nota</button><button className="btn btn-sm btn-ghost" onClick={() => addNote("chamada")}>Chamada</button></div>
            </div>
            <ul className="timeline">
              {acts.map((a) => <li key={a.id}><span className={`tl-kind k-${a.kind}`}>{a.kind}</span><p>{a.body}</p><small>{a.author_email ?? ""} · {when(a.created_at)}</small></li>)}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

// ---------------- Pipeline ----------------
export function Pipeline({ sb, me, openCustomer }: { sb: SupabaseClient; me: { id: string; email: string }; openCustomer: (id: string) => void }) {
  const [deals, setDeals] = useState<(Deal & { crm_customers: { name: string | null; phone: string | null } | null })[] | null>(null);
  const load = useCallback(async () => {
    const { data } = await sb.from("crm_deals").select("*, crm_customers(name, phone)").order("created_at", { ascending: false }).limit(300);
    setDeals((data as any) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function move(d: Deal, stage: string) {
    await sb.from("crm_deals").update({ stage }).eq("id", d.id);
    await sb.from("crm_activities").insert({ customer_id: d.customer_id, deal_id: d.id, author_id: me.id, author_email: me.email, kind: "etapa", body: `Negócio «${d.title}»: ${STAGES.find((s) => s.v === d.stage)?.l} → ${STAGES.find((s) => s.v === stage)?.l}` });
    load();
  }

  if (deals === null) return <p className="staff-intro">A carregar…</p>;
  return (
    <div className="kanban">
      {STAGES.map((s) => {
        const col = deals.filter((d) => d.stage === s.v);
        const total = col.reduce((t, d) => t + Number(d.value_kz ?? 0), 0);
        return (
          <section key={s.v} className={`kcol stage-${s.v}`}>
            <header><strong>{s.l}</strong><small>{col.length} · {kz(total)}</small></header>
            {col.map((d) => (
              <article key={d.id} className="kcard">
                <button className="kcard-title" onClick={() => openCustomer(d.customer_id)}>{d.title}</button>
                <small>{d.crm_customers?.name || d.crm_customers?.phone || "Cliente"}</small>
                <strong>{kz(d.value_kz)}</strong>
                <select value={d.stage} onChange={(e) => move(d, e.target.value)} aria-label="Mudar etapa">
                  {STAGES.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
                </select>
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}

// ---------------- Telegram (destinatários dos avisos) ----------------
type Recipient = {
  chat_id: number; name: string | null; username: string | null; status: "pending" | "approved" | "blocked";
  notify_conversations: boolean; notify_orders: boolean; notify_handoff: boolean; notify_payments: boolean; notify_production: boolean; notify_stock: boolean; notify_reports: boolean;
  department: string | null; last_seen_at: string | null;
  whatsapp_number: string | null; preferred_channel: "auto" | "telegram" | "whatsapp"; wa_authorized?: boolean;
};
const TG_FLAGS = ["notify_conversations", "notify_orders", "notify_handoff", "notify_payments", "notify_production", "notify_stock", "notify_reports"] as const;
const TG_DEPTS: Record<string, string> = { administracao: "Administração", operacoes: "Operações", brindes: "Brindes", impressao_estampagem: "Impressão e estampagem", corte_costura: "Corte e costura" };
const RSTATUS: Record<string, string> = { pending: "Pendente", approved: "Autorizado", blocked: "Bloqueado" };

export function TelegramRecipients({ sb }: { sb: SupabaseClient }) {
  const [rows, setRows] = useState<Recipient[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await sb.from("telegram_recipients").select("*").order("status").order("created_at", { ascending: false });
    setRows((data as Recipient[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function call(body: Record<string, unknown>) {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/telegram/recipients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify(body),
    });
    return r.ok ? r.json() : null;
  }

  async function refresh() {
    setBusy(true); setMsg(null);
    const r = await call({ action: "refresh" });
    setBusy(false);
    setMsg(r ? (r.added ? `${r.added} pedido(s) novo(s).` : "Sem pedidos novos.") : "Não foi possível actualizar.");
    load();
  }
  async function setStatus(r: Recipient, action: "approve" | "block") {
    setBusy(true);
    await call({ action, chat_id: r.chat_id });
    setBusy(false);
    load();
  }
  async function setDept(r: Recipient, department: string) {
    await sb.from("telegram_recipients").update({ department: department || null }).eq("chat_id", r.chat_id);
    load();
  }
  async function setupWebhook() {
    setBusy(true); setMsg(null);
    const r = await call({ action: "setup_webhook" });
    setBusy(false);
    setMsg(r?.ok ? "Botões do Telegram ligados: validar/rejeitar comprovativos e pedidos /start chegam em tempo real." : "Não foi possível ligar o webhook do Telegram.");
  }
  async function opsCall(body: Record<string, unknown>) {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/ops/recipients", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setMsg(j.error ?? "Não foi possível guardar.");
    return r.ok;
  }
  async function setWa(r: Recipient, value: string) {
    if ((r.whatsapp_number ?? "") === value.trim()) return;
    if (await opsCall({ action: "set_telegram_person", chat_id: r.chat_id, whatsapp_number: value.trim() || null })) setMsg(null);
    load();
  }
  async function setWaAuth(r: Recipient, value: boolean) {
    if (await opsCall({ action: "set_telegram_person", chat_id: r.chat_id, wa_authorized: value })) setMsg(null);
    load();
  }
  async function setPref(r: Recipient, value: string) {
    await opsCall({ action: "set_telegram_person", chat_id: r.chat_id, preferred_channel: value });
    load();
  }
  async function toggle(r: Recipient, field: (typeof TG_FLAGS)[number]) {
    await sb.from("telegram_recipients").update({ [field]: !r[field] }).eq("chat_id", r.chat_id);
    load();
  }

  return (
    <div className="tg">
      <div className="tg-head">
        <p className="staff-intro">
          Para receber avisos, a pessoa abre <a href="https://t.me/LuenaD_bot" target="_blank" rel="noopener">t.me/LuenaD_bot</a> e carrega em <b>Start</b>.
          Depois aparece aqui como pendente: autorize e escolha o que recebe. Ninguém recebe nada sem autorização.
        </p>
        <div className="tg-actions"><button className="btn btn-sm btn-ghost" onClick={setupWebhook} disabled={busy}>Ligar botões do Telegram</button><button className="btn btn-sm btn-primary" onClick={refresh} disabled={busy}>{busy ? "A actualizar…" : "Actualizar pedidos"}</button></div>
      </div>
      {msg && <p className="staff-note">{msg}</p>}
      {rows === null ? <p className="staff-intro">A carregar…</p> : (
        <table className="tg-table">
          <thead><tr><th>Pessoa</th><th>Estado</th><th>Conversas</th><th>Pedidos</th><th>Consultor</th><th title="Recebe comprovativos e pode validar/rejeitar">Pagamentos</th><th title="Recebe as etapas de produção da sua secção (Iniciar/Concluir)">Produção</th><th title="Recebe avisos de stock abaixo do mínimo">Stock</th><th title="Recebe o relatório do dia (17h), da semana (sábado) e do mês (dia 1)">Relatórios</th><th>Secção</th><th title="Número WhatsApp no formato +244…">WhatsApp</th><th title="Autoriza este número a receber avisos da equipa pelo WhatsApp">Autorizado WhatsApp</th><th title="Por onde recebe os avisos">Canal</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.chat_id} className={`tg-${r.status}`}>
                <td><strong>{r.name ?? "Sem nome"}</strong>{r.username && <small> @{r.username}</small>}</td>
                <td><span className={`pill ${r.status === "approved" ? "pill-green" : r.status === "blocked" ? "" : "pill-red"}`}>{RSTATUS[r.status]}</span></td>
                {TG_FLAGS.map((f) => (
                  <td key={f}><input type="checkbox" checked={!!r[f]} disabled={r.status !== "approved"} onChange={() => toggle(r, f)} aria-label={f} /></td>
                ))}
                <td><select value={r.department ?? ""} disabled={r.status !== "approved"} onChange={(e) => setDept(r, e.target.value)} aria-label="Secção">
                  <option value="">Todas</option>{Object.entries(TG_DEPTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></td>
                <td><input defaultValue={r.whatsapp_number ?? ""} placeholder="+244…" disabled={r.status !== "approved"} onBlur={(e) => setWa(r, e.target.value)} aria-label="Número WhatsApp" style={{ width: 130 }} /></td>
                <td><input type="checkbox" checked={!!r.wa_authorized} disabled={r.status !== "approved" || !r.whatsapp_number} onChange={() => setWaAuth(r, !r.wa_authorized)} aria-label="Autorizado WhatsApp" /></td>
                <td><select value={r.preferred_channel ?? "auto"} disabled={r.status !== "approved"} onChange={(e) => setPref(r, e.target.value)} aria-label="Canal">
                  <option value="auto">Automático</option><option value="telegram">Telegram</option><option value="whatsapp" disabled={!r.whatsapp_number}>WhatsApp</option>
                </select></td>
                <td className="tg-actions">
                  {r.status !== "approved" && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => setStatus(r, "approve")}>Autorizar</button>}
                  {r.status !== "blocked" && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setStatus(r, "block")}>{r.status === "pending" ? "Recusar" : "Desligar"}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <WhatsAppOps sb={sb} />
    </div>
  );
}

// ---------------- WhatsApp das operações (2.º canal) ----------------
type WaPerson = { id: number; name: string; whatsapp_number: string; status: "approved" | "blocked"; department: string | null; wa_authorized?: boolean } & Record<(typeof WA_FLAGS)[number], boolean>;
const WA_FLAGS = ["notify_orders", "notify_handoff", "notify_payments", "notify_production", "notify_stock", "notify_reports"] as const;
const WA_FLAG_LABEL: Record<(typeof WA_FLAGS)[number], string> = { notify_orders: "Pedidos", notify_handoff: "Consultor", notify_payments: "Pagamentos", notify_production: "Produção", notify_stock: "Stock", notify_reports: "Relatórios" };
const MSG_STATUS: Record<string, string> = { pendente: "Pendente", incerto: "Incerto (não reenviar)", bloqueado: "Bloqueado", falhado: "Falhou", em_fila: "Na fila (fora do horário)" };

function WhatsAppOps({ sb }: { sb: SupabaseClient }) {
  const [d, setD] = useState<{ enabled: boolean; global: "telegram" | "whatsapp"; people: WaPerson[]; messages: any[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [name, setName] = useState(""); const [num, setNum] = useState("");
  const auth = async () => `Bearer ${(await sb.auth.getSession()).data.session?.access_token ?? ""}`;
  const load = useCallback(async () => {
    const r = await fetch("/api/ops/recipients", { headers: { Authorization: await auth() } });
    if (r.ok) setD(await r.json());
  }, [sb]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  async function post(body: Record<string, unknown>) {
    const r = await fetch("/api/ops/recipients", { method: "POST", headers: { "Content-Type": "application/json", Authorization: await auth() }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? null : j.error ?? "Não foi possível guardar.");
    load();
    return r.ok;
  }
  if (!d) return null;
  return (
    <div className="tg" style={{ marginTop: 24 }}>
      <h3>WhatsApp das operações</h3>
      <p className="staff-intro">
        {d.enabled ? "Ligado." : <b>Desligado (WHATSAPP_OPS_ENABLED). Pode preparar tudo: só tem efeito quando for ligado.</b>}{" "}
        Os avisos à equipa pelo WhatsApp são modelos aprovados pela Meta com um botão que abre o portal para a acção (concluir etapa, validar pagamento…).
        As permissões são as mesmas do Telegram. Só recebem pelo WhatsApp os números com a caixa «Autorizado» marcada (número novo ou alterado volta a precisar de autorização). Se o WhatsApp falhar, o aviso vai pelo Telegram; quem não tem Telegram fica na lista de pendentes e a administração é avisada.
      </p>
      <label>Canal por omissão para todos (quem está em «Automático»):{" "}
        <select value={d.global} onChange={(e) => post({ action: "set_global", value: e.target.value })}>
          <option value="telegram">Telegram</option><option value="whatsapp">WhatsApp para todos (quem tiver número)</option>
        </select>
      </label>
      {msg && <p className="auth-error" role="alert">{msg}</p>}
      <h4 style={{ marginTop: 16 }}>Pessoas só com WhatsApp (sem Telegram)</h4>
      <table className="tg-table">
        <thead><tr><th>Pessoa</th><th>Número</th><th title="Autoriza este número a receber avisos da equipa pelo WhatsApp">Autorizado</th>{WA_FLAGS.map((f) => <th key={f}>{WA_FLAG_LABEL[f]}</th>)}<th>Secção</th><th></th></tr></thead>
        <tbody>
          {d.people.map((p) => (
            <tr key={p.id} className={`tg-${p.status}`}>
              <td><strong>{p.name}</strong></td>
              <td>{p.whatsapp_number}</td>
              <td><input type="checkbox" checked={!!p.wa_authorized} disabled={p.status !== "approved"} onChange={() => post({ action: "update_wa_person", id: p.id, wa_authorized: !p.wa_authorized })} aria-label="Autorizado WhatsApp" /></td>
              {WA_FLAGS.map((f) => <td key={f}><input type="checkbox" checked={!!p[f]} disabled={p.status !== "approved"} onChange={() => post({ action: "update_wa_person", id: p.id, [f]: !p[f] })} aria-label={WA_FLAG_LABEL[f]} /></td>)}
              <td><select value={p.department ?? ""} disabled={p.status !== "approved"} onChange={(e) => post({ action: "update_wa_person", id: p.id, department: e.target.value || null })} aria-label="Secção">
                <option value="">Todas</option>{Object.entries(TG_DEPTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></td>
              <td className="tg-actions"><button className="btn btn-sm btn-ghost" onClick={() => post({ action: "update_wa_person", id: p.id, status: p.status === "approved" ? "blocked" : "approved" })}>{p.status === "approved" ? "Desligar" : "Ligar"}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="tg-actions" style={{ marginTop: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await post({ action: "add_wa_person", name, whatsapp_number: num })) { setName(""); setNum(""); } }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome" required aria-label="Nome" />
        <input value={num} onChange={(e) => setNum(e.target.value)} placeholder="+244 9XX XXX XXX" required aria-label="Número WhatsApp" />
        <button className="btn btn-sm btn-primary" type="submit">Adicionar</button>
      </form>
      {d.messages.length > 0 && (
        <>
          <h4 style={{ marginTop: 16 }}>Avisos WhatsApp por resolver</h4>
          {d.messages.some((m) => m.status === "pendente" || m.status === "bloqueado") && (
            <div className="tg-actions"><button className="btn btn-sm btn-primary" onClick={() => { const ids = d.messages.filter((m) => m.status === "pendente" || m.status === "bloqueado").map((m) => m.id); if (confirm(`Reenviar ${ids.length} aviso(s) pelo WhatsApp?`)) post({ action: "resend_messages", ids }); }}>Reenviar todos os da lista</button></div>
          )}
          <table className="tg-table">
            <thead><tr><th>Quando</th><th>Pessoa</th><th>Aviso</th><th>Estado</th><th>Motivo</th><th></th></tr></thead>
            <tbody>
              {d.messages.map((m) => (
                <tr key={m.id}>
                  <td>{new Date(m.created_at).toLocaleString("pt-PT", { timeZone: "Africa/Luanda" })}</td>
                  <td>{m.recipient_name ?? "—"} <small>{m.number_masked}</small></td>
                  <td>{m.template}</td>
                  <td>{MSG_STATUS[m.status] ?? m.status}</td>
                  <td><small>{m.error ?? "—"}</small></td>
                  <td className="tg-actions">
                    {(m.status === "pendente" || m.status === "bloqueado") && <button className="btn btn-sm btn-ghost" title="Volta à fila e sai em poucos minutos (em horário útil)" onClick={() => post({ action: "resend_messages", ids: [m.id] })}>Reenviar</button>}
                    {(m.status === "pendente" || m.status === "incerto") && <button className="btn btn-sm btn-ghost" onClick={() => post({ action: "resolve_message", id: m.id })}>Tratado</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
