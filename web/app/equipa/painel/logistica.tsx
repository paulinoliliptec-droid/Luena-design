"use client";
// Logística (só administração): fornecedores (máquinas, consumíveis), compras e compras em trânsito.
// Ao receber uma compra: entrada no stock dos itens ligados a materiais e saída nas Finanças (pendente se não paga).
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Supplier = { id: number; name: string; kind: string; contact_name: string | null; phone: string | null; email: string | null; nif: string | null; country: string | null; note: string | null; active: boolean };
type Purchase = { id: number; supplier_id: number | null; status: string; description: string | null; ordered_on: string; expected_on: string | null; received_on: string | null; total_kz: number; paid: boolean; tracking: string | null; invoice_path: string | null; note: string | null };
type Item = { id: number; purchase_id: number; material_id: number | null; description: string; qty: number; unit_cost_kz: number };
type Material = { id: number; name: string; unit: string };

const kz = (n: number | null | undefined) => `${String(Math.round(Number(n ?? 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const dt = (s: string | null) => (s ? s.slice(0, 10).split("-").reverse().join("/") : "—");
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const KIND: Record<string, string> = { maquinas: "Máquinas", consumiveis: "Consumíveis", servicos: "Serviços / manutenção", outro: "Outro" };
const STATUS: Record<string, string> = { encomendada: "Encomendada", em_transito: "Em trânsito", recebida: "Recebida", cancelada: "Cancelada" };
const num = (v: FormDataEntryValue | null) => Number(String(v ?? "").replace(/\./g, "").replace(",", "."));

export function Logistica({ sb, me, goStock }: { sb: SupabaseClient; me: { email: string }; goStock: () => void }) {
  const [view, setView] = useState<"compras" | "fornecedores">("compras");
  const [sups, setSups] = useState<Supplier[] | null>(null);
  const [purch, setPurch] = useState<Purchase[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [mats, setMats] = useState<Material[]>([]);
  const [editSup, setEditSup] = useState<Partial<Supplier> | null>(null);
  const [newPurch, setNewPurch] = useState(false);
  const [lines, setLines] = useState<{ material_id: string; description: string; qty: string; unit_cost_kz: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    const [s, p, i, m] = await Promise.all([
      sb.from("suppliers").select("*").order("name"),
      sb.from("purchases").select("*").order("ordered_on", { ascending: false }).limit(300),
      sb.from("purchase_items").select("*"),
      sb.from("materials").select("id, name, unit").eq("active", true).order("name"),
    ]);
    setSups((s.data as Supplier[]) ?? []); setPurch((p.data as Purchase[]) ?? []); setItems((i.data as Item[]) ?? []); setMats((m.data as Material[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);
  const say = (ok: boolean, text: string) => { setMsg({ ok, text }); load(); };

  async function saveSup(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const row = Object.fromEntries(["name", "kind", "contact_name", "phone", "email", "nif", "country", "note"].map((k) => [k, String(f.get(k) ?? "").trim() || null]));
    const payload = { ...row, active: f.get("active") === "on" };
    const { error } = editSup?.id ? await sb.from("suppliers").update(payload).eq("id", editSup.id) : await sb.from("suppliers").insert(payload);
    if (!error) setEditSup(null);
    say(!error, error ? "Não foi possível guardar." : "Fornecedor guardado.");
  }

  async function savePurchase(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const its = lines.filter((l) => l.description.trim() || l.material_id).map((l) => {
      const m = mats.find((x) => String(x.id) === l.material_id);
      return { material_id: m ? m.id : null, description: l.description.trim() || m?.name || "Item", qty: num(l.qty), unit_cost_kz: num(l.unit_cost_kz) || 0 };
    });
    if (its.some((i) => !(i.qty > 0))) { say(false, "Cada item precisa de quantidade."); return; }
    const total = num(f.get("total_kz")) || its.reduce((s, i) => s + i.qty * i.unit_cost_kz, 0);
    let invoice_path: string | null = null;
    const file = f.get("file");
    if (file instanceof File && file.size > 0) {
      const path = `compras/${today()}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
      const up = await sb.storage.from("financas").upload(path, file, { contentType: file.type || undefined });
      if (!up.error) invoice_path = path;
    }
    const { data, error } = await sb.from("purchases").insert({
      supplier_id: Number(f.get("supplier_id")) || null, status: String(f.get("status")), description: String(f.get("description") || "").trim() || null,
      ordered_on: String(f.get("ordered_on") || today()), expected_on: String(f.get("expected_on") || "") || null, total_kz: total,
      paid: f.get("paid") === "on", tracking: String(f.get("tracking") || "").trim() || null, invoice_path, created_by: me.email,
    }).select("id").single();
    if (!error && its.length) await sb.from("purchase_items").insert(its.map((i) => ({ ...i, purchase_id: data.id })));
    if (!error) { setNewPurch(false); setLines([]); }
    say(!error, error ? "Não foi possível guardar a compra." : `Compra #${data?.id} registada.`);
  }

  async function setStatus(p: Purchase, status: string) {
    if (status === "recebida") {
      const { error } = await sb.rpc("receive_purchase", { p_id: p.id, p_actor: me.email });
      say(!error, error ? `Não foi possível: ${error.message}` : `Compra #${p.id} recebida: stock actualizado${p.total_kz > 0 ? ` e ${p.paid ? "saída registada" : "valor a pagar registado"} nas Finanças` : ""}.`);
      return;
    }
    const { error } = await sb.from("purchases").update({ status, updated_at: new Date().toISOString() }).eq("id", p.id);
    say(!error, error ? "Não foi possível." : `Compra #${p.id}: ${STATUS[status]}.`);
  }
  async function openInvoice(path: string) {
    const { data } = await sb.storage.from("financas").createSignedUrl(path, 300);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  if (!sups) return <p className="staff-note">A carregar…</p>;
  const supName = (id: number | null) => sups.find((s) => s.id === id)?.name ?? "—";
  const transit = purch.filter((p) => p.status === "em_transito");
  const pending = purch.filter((p) => p.status === "encomendada");
  const late = purch.filter((p) => (p.status === "em_transito" || p.status === "encomendada") && p.expected_on && p.expected_on < today());
  const visible = purch.filter((p) => showDone || p.status === "encomendada" || p.status === "em_transito");

  return (
    <div className="rh">
      <div className="crm-status">
        <button className={`btn btn-sm ${view === "compras" ? "btn-primary" : "btn-ghost"}`} onClick={() => setView("compras")}>Compras</button>
        <button className={`btn btn-sm ${view === "fornecedores" ? "btn-primary" : "btn-ghost"}`} onClick={() => setView("fornecedores")}>Fornecedores</button>
        <button className="btn btn-sm btn-ghost" onClick={goStock}>Stock e materiais →</button>
      </div>
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}

      {view === "compras" && (
        <>
          <div className="kpi-grid">
            <div className="kpi kpi-static"><span>Encomendadas</span><strong>{pending.length}</strong></div>
            <div className="kpi kpi-static"><span>Em trânsito</span><strong>{transit.length} · {kz(transit.reduce((s, p) => s + Number(p.total_kz), 0))}</strong></div>
            <div className={`kpi kpi-static ${late.length ? "kpi-alert" : ""}`}><span>Atrasadas</span><strong>{late.length}</strong></div>
          </div>
          <section className="rh-panel">
            <div className="esc-actions">
              <button className="btn btn-sm btn-primary" onClick={() => { setNewPurch(!newPurch); setLines([{ material_id: "", description: "", qty: "", unit_cost_kz: "" }]); }}>{newPurch ? "Cancelar" : "+ Nova compra"}</button>
              <label><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Mostrar recebidas e canceladas</label>
            </div>
            {newPurch && (
              <form className="fin-form" onSubmit={savePurchase}>
                <label>Fornecedor<select name="supplier_id" defaultValue=""><option value="">—</option>{sups.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                <label>Estado<select name="status" defaultValue="encomendada"><option value="encomendada">Encomendada</option><option value="em_transito">Em trânsito</option></select></label>
                <label>Data da encomenda<input name="ordered_on" type="date" defaultValue={today()} /></label>
                <label>Chegada prevista<input name="expected_on" type="date" /></label>
                <label className="fin-wide">Descrição<input name="description" placeholder="Ex.: tinteiros e papel de sublimação" /></label>
                <label>N.º de envio / contentor<input name="tracking" /></label>
                <label>Factura / proforma<input name="file" type="file" accept="application/pdf,image/*" /></label>
                <div className="fin-wide fin-lines">
                  <strong>Itens (os ligados a um material entram no stock ao receber)</strong>
                  {lines.map((l, i) => (
                    <div key={i} className="fin-line">
                      <select value={l.material_id} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, material_id: e.target.value } : x)))}><option value="">Material (opcional)…</option>{mats.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}</select>
                      <input placeholder="Descrição" value={l.description} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                      <input placeholder="Qtd." inputMode="decimal" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                      <input placeholder="Custo unit. Kz" inputMode="decimal" value={l.unit_cost_kz} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, unit_cost_kz: e.target.value } : x)))} />
                    </div>
                  ))}
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setLines([...lines, { material_id: "", description: "", qty: "", unit_cost_kz: "" }])}>+ Item</button>
                </div>
                <label>Total (Kz) — vazio = soma dos itens<input name="total_kz" inputMode="decimal" /></label>
                <label className="fin-check"><input name="paid" type="checkbox" /> Já paga</label>
                <div className="esc-actions fin-wide"><button className="btn btn-sm btn-primary">Guardar compra</button></div>
              </form>
            )}
            <div className="rh-scroll"><table className="rh-table">
              <thead><tr><th>#</th><th>Fornecedor</th><th>Descrição / itens</th><th>Encomenda</th><th>Prevista</th><th>Total</th><th>Estado</th><th></th></tr></thead>
              <tbody>{visible.map((p) => {
                const its = items.filter((i) => i.purchase_id === p.id);
                const isLate = (p.status === "em_transito" || p.status === "encomendada") && p.expected_on && p.expected_on < today();
                return (
                  <tr key={p.id} className={isLate ? "fin-late" : p.status === "cancelada" ? "cat-off" : ""}>
                    <td>{p.id}</td><td>{supName(p.supplier_id)}</td>
                    <td className="fin-desc">{p.description ?? "—"}{its.length ? <small><br />{its.map((i) => `${i.qty}× ${i.description}`).join(", ")}</small> : null}{p.tracking ? <small><br />Envio: {p.tracking}</small> : null}</td>
                    <td>{dt(p.ordered_on)}</td><td>{dt(p.expected_on)}{isLate ? <small><br />atrasada</small> : null}</td>
                    <td>{kz(p.total_kz)}<small><br />{p.paid ? "paga" : "por pagar"}</small></td>
                    <td><span className={p.status === "recebida" ? "pill pill-green" : p.status === "cancelada" ? "pill" : "pill pill-amber"}>{STATUS[p.status]}</span>{p.received_on ? <small><br />{dt(p.received_on)}</small> : null}</td>
                    <td className="fin-actions">
                      {p.invoice_path && <button className="btn btn-sm btn-ghost" onClick={() => openInvoice(p.invoice_path!)}>Factura</button>}
                      {p.status === "encomendada" && <button className="btn btn-sm" onClick={() => setStatus(p, "em_transito")}>Em trânsito</button>}
                      {(p.status === "encomendada" || p.status === "em_transito") && <button className="btn btn-sm btn-primary" onClick={() => confirm(`Confirmar a recepção da compra #${p.id}? Os itens ligados a materiais entram no stock.`) && setStatus(p, "recebida")}>Recebida</button>}
                      {(p.status === "encomendada" || p.status === "em_transito") && <button className="btn btn-sm btn-ghost" onClick={() => confirm("Cancelar esta compra?") && setStatus(p, "cancelada")}>Cancelar</button>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table></div>
            {visible.length === 0 && <p className="staff-note">Sem compras em curso.</p>}
          </section>
        </>
      )}

      {view === "fornecedores" && (
        <section className="rh-panel">
          <div className="esc-actions"><button className="btn btn-sm btn-primary" onClick={() => setEditSup({ kind: "consumiveis", active: true, country: "Angola" })}>+ Fornecedor</button></div>
          {editSup && (
            <form className="fin-form" onSubmit={saveSup} key={editSup.id ?? "novo"}>
              <label>Nome<input name="name" required defaultValue={editSup.name ?? ""} /></label>
              <label>Tipo<select name="kind" defaultValue={editSup.kind}>{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label>Pessoa de contacto<input name="contact_name" defaultValue={editSup.contact_name ?? ""} /></label>
              <label>Telefone<input name="phone" defaultValue={editSup.phone ?? ""} /></label>
              <label>Email<input name="email" type="email" defaultValue={editSup.email ?? ""} /></label>
              <label>NIF<input name="nif" defaultValue={editSup.nif ?? ""} /></label>
              <label>País<input name="country" defaultValue={editSup.country ?? ""} /></label>
              <label className="fin-wide">Notas (o que fornece, condições, prazos)<input name="note" defaultValue={editSup.note ?? ""} /></label>
              <label className="fin-check"><input name="active" type="checkbox" defaultChecked={editSup.active !== false} /> Activo</label>
              <div className="esc-actions fin-wide"><button className="btn btn-sm btn-primary">Guardar</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditSup(null)}>Cancelar</button></div>
            </form>
          )}
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Fornecedor</th><th>Tipo</th><th>Contacto</th><th>Compras</th><th></th></tr></thead>
            <tbody>{sups.map((s) => {
              const ps = purch.filter((p) => p.supplier_id === s.id && p.status !== "cancelada");
              return (
                <tr key={s.id} className={s.active ? "" : "cat-off"}>
                  <td><strong>{s.name}</strong>{s.note ? <small><br />{s.note}</small> : null}</td><td>{KIND[s.kind]}</td>
                  <td>{[s.contact_name, s.phone, s.email].filter(Boolean).join(" · ") || "—"}</td>
                  <td>{ps.length} · {kz(ps.reduce((t, p) => t + Number(p.total_kz), 0))}</td>
                  <td><button className="btn btn-sm btn-ghost" onClick={() => setEditSup({ ...s })}>Editar</button></td>
                </tr>
              );
            })}</tbody>
          </table></div>
          {sups.length === 0 && <p className="staff-note">Registe os fornecedores de máquinas (impressoras, prensas, máquinas de costura) e de consumíveis (tinteiros, papel, tecido, linhas).</p>}
        </section>
      )}
    </div>
  );
}
