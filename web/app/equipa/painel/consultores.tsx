"use client";
// Consultores (números para onde o agente escala casos) e lista das escaladas. Só admin (RLS).
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Contact = { id: number; name: string; phone: string; department: string | null; active: boolean; notify_whatsapp: boolean };
type Esc = {
  id: number; customer_name: string | null; customer_ref: string | null; customer_id: string | null; question: string; reason: string | null;
  urgency: string | null; department: string | null; status: "aberta" | "em_contacto" | "resolvida"; taken_by: string | null;
  resolution_note: string | null; created_at: string; notifications: { telegram?: unknown[]; whatsapp?: { ok?: boolean; error?: string }[] };
};
const DEPT: Record<string, string> = { administracao: "Administração", operacoes: "Operações", brindes: "Brindes", impressao_estampagem: "Impressão e estampagem", corte_costura: "Corte e costura" };
const REASON: Record<string, string> = { pergunta_complexa: "Pergunta complexa", reclamacao: "Reclamação", negociacao: "Negociação", pedido_humano: "Pediu uma pessoa", encomenda_existente: "Estado de encomenda", outro: "Outro" };
const ST: Record<Esc["status"], { l: string; c: string }> = { aberta: { l: "Por atender", c: "pill-red" }, em_contacto: { l: "Em contacto", c: "" }, resolvida: { l: "Resolvida", c: "pill-green" } };
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function Consultores({ sb, openCustomer }: { sb: SupabaseClient; openCustomer: (id: string) => void }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [escs, setEscs] = useState<Esc[] | null>(null);
  const [filter, setFilter] = useState<"abertas" | "todas">("abertas");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    const [{ data: c }, { data: e }] = await Promise.all([
      sb.from("escalation_contacts").select("*").order("active", { ascending: false }).order("name"),
      (filter === "abertas" ? sb.from("escalations").select("*").neq("status", "resolvida") : sb.from("escalations").select("*"))
        .order("created_at", { ascending: false }).limit(100),
    ]);
    setContacts((c as Contact[]) ?? []);
    setEscs((e as Esc[]) ?? []);
  }, [sb, filter]);
  useEffect(() => { load(); }, [load]);

  async function addContact(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    let phone = String(f.get("phone") ?? "").replace(/[^\d+]/g, "");
    if (!phone.startsWith("+")) phone = phone.length === 9 ? `+244${phone}` : `+${phone}`;
    const { error } = await sb.from("escalation_contacts").insert({
      name: String(f.get("name") ?? "").trim(), phone, department: String(f.get("department") ?? "") || null,
    });
    setMsg(error ? { ok: false, text: error.message.includes("phone") ? "Número inválido ou repetido. Use o formato +244 9XX XXX XXX." : "Não foi possível guardar." } : { ok: true, text: "Consultor adicionado." });
    if (!error) ev.currentTarget.reset();
    load();
  }
  async function patch(c: Contact, p: Partial<Contact>) { await sb.from("escalation_contacts").update(p).eq("id", c.id); load(); }
  async function remove(c: Contact) { if (confirm(`Remover ${c.name}?`)) { await sb.from("escalation_contacts").delete().eq("id", c.id); load(); } }

  async function act(e: Esc, action: "take" | "done") {
    const { data } = await sb.auth.getSession();
    const r = await fetch("/api/escaladas", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ id: e.id, action, note: note[e.id] ?? "" }),
    });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: action === "take" ? `Escalada #${e.id} ficou consigo. Ligue ao cliente.` : `Escalada #${e.id} resolvida.` } : { ok: false, text: j.error ?? "Não foi possível." });
    load();
  }

  return (
    <div className="rh">
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}

      <section className="rh-panel">
        <h2>Pedidos de consultor</h2>
        <p className="staff-note">Quando o agente não sabe resolver, regista aqui o caso e avisa os consultores no Telegram e no WhatsApp para ligarem ao cliente.</p>
        <div className="crm-filters esc-filters">
          <button className={filter === "abertas" ? "on" : ""} onClick={() => setFilter("abertas")}>Por resolver</button>
          <button className={filter === "todas" ? "on" : ""} onClick={() => setFilter("todas")}>Todas</button>
        </div>
        {escs === null ? <p className="staff-note">A carregar…</p> : escs.length === 0 ? <p className="staff-note">Nenhum pedido {filter === "abertas" ? "por resolver" : "ainda"}.</p> : (
          <ul className="esc-list">
            {escs.map((e) => {
              const phone = e.customer_ref && /^\+\d+$/.test(e.customer_ref) ? e.customer_ref : null;
              const waFails = (e.notifications.whatsapp ?? []).filter((w) => !w.ok).length;
              return (
                <li key={e.id} className={`esc-item ${e.urgency === "urgente" ? "esc-urgent" : ""}`}>
                  <header>
                    <strong>#{e.id} · {e.customer_name ?? "Cliente"}</strong>
                    <span className={`pill ${ST[e.status].c}`}>{ST[e.status].l}</span>
                    {e.urgency === "urgente" && <span className="pill pill-red">Urgente</span>}
                    <small>{when(e.created_at)}{e.reason ? ` · ${REASON[e.reason] ?? e.reason}` : ""}{e.department ? ` · ${DEPT[e.department]}` : ""}</small>
                  </header>
                  <p className="esc-q">{e.question}</p>
                  <div className="esc-actions">
                    {phone && <a className="btn btn-sm btn-primary" href={`tel:${phone}`}>Ligar {phone}</a>}
                    {phone && <a className="btn btn-sm btn-ghost" href={`https://wa.me/${phone.replace(/\D/g, "")}`} target="_blank" rel="noopener">WhatsApp</a>}
                    {e.customer_id && <button className="btn btn-sm btn-ghost" onClick={() => openCustomer(e.customer_id!)}>Ficha</button>}
                    {e.status === "aberta" && <button className="btn btn-sm btn-ghost" onClick={() => act(e, "take")}>Eu trato</button>}
                    {e.status !== "resolvida" && (<>
                      <input className="crm-search" placeholder="Nota (opcional)" value={note[e.id] ?? ""} onChange={(ev) => setNote({ ...note, [e.id]: ev.target.value })} />
                      <button className="btn btn-sm btn-ghost" onClick={() => act(e, "done")}>Resolvido</button>
                    </>)}
                  </div>
                  <small className="staff-note">
                    {e.taken_by ? `Com: ${e.taken_by}. ` : ""}{e.resolution_note ? `Nota: ${e.resolution_note}. ` : ""}
                    Avisos: Telegram {(e.notifications.telegram ?? []).length} · WhatsApp {(e.notifications.whatsapp ?? []).length - waFails}{waFails ? ` (${waFails} por enviar: modelo WhatsApp ainda não aprovado/configurado)` : ""}
                  </small>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rh-panel">
        <h2>Consultores (números para escalar)</h2>
        <p className="staff-note">Estas pessoas recebem no WhatsApp os casos que o agente não sabe resolver, com a questão e o número do cliente. Escolha a secção para receberem só os assuntos dessa área, ou deixe «Todas».</p>
        <form className="rh-add" onSubmit={addContact}>
          <input name="name" placeholder="Nome" required />
          <input name="phone" placeholder="+244 9XX XXX XXX" required inputMode="tel" />
          <select name="department" defaultValue=""><option value="">Todas as secções</option>{Object.entries(DEPT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <button className="btn btn-sm btn-primary">Adicionar</button>
        </form>
        <table className="rh-table">
          <thead><tr><th>Nome</th><th>Número</th><th>Secção</th><th>WhatsApp</th><th>Activo</th><th></th></tr></thead>
          <tbody>
            {contacts.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td><td>{c.phone}</td>
                <td><select value={c.department ?? ""} onChange={(e) => patch(c, { department: e.target.value || null })}><option value="">Todas</option>{Object.entries(DEPT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                <td><input type="checkbox" checked={c.notify_whatsapp} onChange={() => patch(c, { notify_whatsapp: !c.notify_whatsapp })} aria-label="Avisar por WhatsApp" /></td>
                <td><input type="checkbox" checked={c.active} onChange={() => patch(c, { active: !c.active })} aria-label="Activo" /></td>
                <td><button className="link-btn" onClick={() => remove(c)}>remover</button></td>
              </tr>
            ))}
            {contacts.length === 0 && <tr><td colSpan={6} className="staff-note">Ainda não há consultores. Adicione o primeiro acima.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
