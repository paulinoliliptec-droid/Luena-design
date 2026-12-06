"use client";
// Catálogo e preços: o admin cria/edita produtos; o agente usa sempre estes valores.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type P = {
  id?: number; name: string; category: string | null; description: string | null; unit: string;
  price_kz: number | null; bulk_min_qty: number | null; bulk_price_kz: number | null; quote_only: boolean;
  agent_notes: string | null; active: boolean; sort: number; route_id?: number | null; updated_at?: string; updated_by?: string | null; reference_paths?: string[];
};
type S = { id: number; product_id: number; effective_on: string; price_kz: number | null; bulk_price_kz: number | null; bulk_min_qty: number | null; created_by: string | null };
const todayLuanda = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
type H = { effective_on?: string | null; id: number; product_name: string; old_price_kz: number | null; new_price_kz: number | null; old_bulk_price_kz: number | null; new_bulk_price_kz: number | null; changed_by: string | null; changed_at: string };
const kz = (n: number | null) => (n == null ? "—" : `${String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`);
const EMPTY: P = { name: "", category: "", description: "", unit: "unidade", price_kz: null, bulk_min_qty: null, bulk_price_kz: null, quote_only: false, agent_notes: "", active: true, sort: 100 };

export function Catalogo({ sb }: { sb: SupabaseClient }) {
  const [list, setList] = useState<P[] | null>(null);
  const [hist, setHist] = useState<H[]>([]);
  const [edit, setEdit] = useState<P | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sched, setSched] = useState<S[]>([]);
  const [effective, setEffective] = useState("");
  const [costs, setCosts] = useState<Map<number, number>>(new Map());
  const [unitCost, setUnitCost] = useState("");
  const [routes, setRoutes] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => { sb.from("production_routes").select("id, name").eq("active", true).order("id").then(({ data }) => setRoutes(data ?? [])); }, [sb]);

  const load = useCallback(async () => {
    const [{ data: p }, { data: h }, { data: sc }] = await Promise.all([
      sb.from("catalog_products").select("*").order("active", { ascending: false }).order("sort").order("name"),
      sb.from("catalog_price_history").select("*").order("changed_at", { ascending: false }).limit(15),
      sb.from("catalog_price_schedule").select("*").is("applied_at", null).is("cancelled_at", null).order("effective_on"),
    ]);
    const { data: cs } = await sb.from("catalog_product_costs").select("product_id, unit_cost_kz");
    setCosts(new Map((cs ?? []).map((x) => [x.product_id as number, Number(x.unit_cost_kz)])));
    setSched((sc as S[]) ?? []);
    setList((p as P[]) ?? []);
    setHist((h as H[]) ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function save(p: P) {
    setBusy(true); setMsg(null);
    const { data } = await sb.auth.getSession();
    // Preço com data futura: guarda o resto já e agenda o preço novo para essa data (aplicado à meia-noite de Luanda).
    const orig = p.id ? list?.find((x) => x.id === p.id) : undefined;
    const priceChanged = orig && (orig.price_kz !== p.price_kz || orig.bulk_price_kz !== p.bulk_price_kz || orig.bulk_min_qty !== p.bulk_min_qty);
    if (orig && priceChanged && effective && effective > todayLuanda()) {
      const { error } = await sb.from("catalog_price_schedule").insert({
        product_id: orig.id, effective_on: effective, price_kz: p.quote_only ? null : p.price_kz, bulk_price_kz: p.quote_only ? null : p.bulk_price_kz,
        bulk_min_qty: p.quote_only ? null : p.bulk_min_qty, created_by: data.session?.user.email ?? "admin",
      });
      if (error) { setBusy(false); setMsg({ ok: false, text: "Não foi possível agendar o preço." }); return; }
      p = { ...p, price_kz: orig.price_kz, bulk_price_kz: orig.bulk_price_kz, bulk_min_qty: orig.bulk_min_qty, quote_only: orig.quote_only };
    }
    const r = await fetch("/api/catalogo", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ product: p }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    const scheduled = orig && priceChanged && effective && effective > todayLuanda();
    // Custo previsto por unidade (só administração; o agente nunca o vê). Vazio = apaga.
    const savedId = j.product?.id as number | undefined;
    if (r.ok && savedId) {
      const uc = unitCost.trim() === "" ? null : Number(unitCost.replace(",", "."));
      if (uc == null) { if (costs.has(savedId)) await sb.from("catalog_product_costs").delete().eq("product_id", savedId); }
      else if (Number.isFinite(uc) && uc >= 0 && uc !== costs.get(savedId)) await sb.from("catalog_product_costs").upsert({ product_id: savedId, unit_cost_kz: uc, updated_by: data.session?.user.email ?? "admin", updated_at: new Date().toISOString() });
    }
    if (r.ok) { setMsg({ ok: true, text: scheduled ? `«${j.product.name}» guardado. O preço novo entra em vigor a ${effective.split("-").reverse().join("/")}; até lá o agente usa o preço actual.` : `«${j.product.name}» guardado. O agente já usa estes valores.` }); setEdit(null); setEffective(""); load(); }
    else setMsg({ ok: false, text: j.error ?? "Não foi possível guardar." });
  }

  const set = (k: keyof P, v: unknown) => edit && setEdit({ ...edit, [k]: v });
  const numOrNull = (v: string) => (v === "" ? null : Number(v));

  return (
    <div className="rh">
      <p className="staff-intro">Os preços aqui são os que o agente dá aos clientes, em tempo real. Produtos em «orçamento à medida» não têm preço: o agente recolhe os dados e a equipa prepara o orçamento.</p>
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}

      {edit ? (
        <section className="rh-panel">
          <h2>{edit.id ? `Editar «${edit.name}»` : "Novo produto"}</h2>
          <div className="rh-form">
            <div className="rh-form-grid">
              <label>Nome<input value={edit.name} onChange={(e) => set("name", e.target.value)} /></label>
              <label>Categoria<input value={edit.category ?? ""} onChange={(e) => set("category", e.target.value)} placeholder="ex.: Sublimação" /></label>
              <label>Unidade<input value={edit.unit} onChange={(e) => set("unit", e.target.value)} placeholder="unidade, metro, par…" /></label>
              <label>Ordem na lista<input type="number" value={edit.sort} onChange={(e) => set("sort", Number(e.target.value))} /></label>
            </div>
            <label className="rh-check"><input type="checkbox" checked={edit.quote_only} onChange={(e) => set("quote_only", e.target.checked)} />Orçamento à medida (sem preço fixo)</label>
            {!edit.quote_only && (
              <div className="rh-form-grid">
                <label>Preço por unidade (Kz)<input type="number" min={0} value={edit.price_kz ?? ""} onChange={(e) => set("price_kz", numOrNull(e.target.value))} /></label>
                <label>Preço de quantidade a partir de (unid.)<input type="number" min={2} value={edit.bulk_min_qty ?? ""} onChange={(e) => set("bulk_min_qty", numOrNull(e.target.value))} placeholder="ex.: 11" /></label>
                <label>Preço de quantidade (Kz)<input type="number" min={0} value={edit.bulk_price_kz ?? ""} onChange={(e) => set("bulk_price_kz", numOrNull(e.target.value))} /></label>
                {edit.id ? <label>Entra em vigor<input type="date" min={todayLuanda()} value={effective} onChange={(e) => setEffective(e.target.value)} /><small>Vazio ou hoje = já. Data futura = o preço muda nesse dia à meia-noite.</small></label> : null}
              </div>
            )}
            <label>Custo previsto por unidade (Kz) — só a administração vê<input inputMode="decimal" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="materiais + mão-de-obra por peça, ex.: 6500" /><small>Serve para a margem estimada de cada encomenda. O agente e os clientes nunca vêem este valor.</small></label>
            <label>Descrição (o agente pode dizer ao cliente)<input value={edit.description ?? ""} onChange={(e) => set("description", e.target.value)} /></label>
            <label>Notas para o agente (o que perguntar, limitações)<input value={edit.agent_notes ?? ""} onChange={(e) => set("agent_notes", e.target.value)} /></label>
            <label>Roteiro de produção (etapas por que passa)<select value={edit.route_id ?? ""} onChange={(e) => setEdit({ ...edit, route_id: e.target.value ? Number(e.target.value) : null })}><option value="">O pré-definido</option>{routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            {edit.id ? <Referencias sb={sb} productId={edit.id} paths={edit.reference_paths ?? []} onChange={(paths) => { setEdit({ ...edit, reference_paths: paths }); load(); }} /> : <p className="staff-note">Guarde o produto primeiro para poder juntar imagens de referência.</p>}
            <label className="rh-check"><input type="checkbox" checked={edit.active} onChange={(e) => set("active", e.target.checked)} />Activo (o agente oferece este produto)</label>
            <div className="rh-actions">
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => save(edit)}>{busy ? "A guardar…" : "Guardar"}</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setEdit(null)}>Cancelar</button>
            </div>
          </div>
        </section>
      ) : (
        <div><button className="btn btn-sm btn-primary" onClick={() => { setEdit({ ...EMPTY }); setUnitCost(""); }}>+ Novo produto</button></div>
      )}

      <section className="rh-panel">
        <h2>Produtos</h2>
        {list === null ? <p className="staff-note">A carregar…</p> : (
          <div className="rh-scroll">
            <table className="rh-table">
              <thead><tr><th>Produto</th><th>Preço</th><th>Preço de quantidade</th><th>Custo previsto</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id} className={p.active ? "" : "cat-off"}>
                    <td><strong>{p.name}</strong>{p.category ? <small> · {p.category}</small> : null}</td>
                    <td>{p.quote_only ? <span className="pill">orçamento à medida</span> : `${kz(p.price_kz)} / ${p.unit}`}</td>
                    <td>{p.bulk_min_qty ? `${kz(p.bulk_price_kz)} a partir de ${p.bulk_min_qty}` : "—"}</td>
                    <td>{costs.has(p.id!) ? <>{kz(costs.get(p.id!)!)}{p.price_kz ? <small> · margem {Math.round(((p.price_kz - costs.get(p.id!)!) / p.price_kz) * 100)}%</small> : null}</> : "—"}</td>
                    <td>{p.active ? <span className="pill pill-green">activo</span> : <span className="pill">desactivado</span>}</td>
                    <td><button className="link-btn" onClick={() => { setEdit({ ...p }); setUnitCost(costs.has(p.id!) ? String(costs.get(p.id!)) : ""); }}>editar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {sched.length > 0 && (
        <section className="rh-panel">
          <h2>Preços agendados</h2>
          <ul className="rh-events">
            {sched.map((x) => (
              <li key={x.id}>
                A partir de <b>{x.effective_on.split("-").reverse().join("/")}</b> · <b>{list?.find((p) => p.id === x.product_id)?.name ?? `#${x.product_id}`}</b>: {x.price_kz == null ? "orçamento à medida" : kz(x.price_kz)}{x.bulk_min_qty ? ` (a partir de ${x.bulk_min_qty}: ${kz(x.bulk_price_kz)})` : ""}
                <small> · {x.created_by ?? "—"}</small>{" "}
                <button className="link-btn" onClick={async () => { await sb.from("catalog_price_schedule").update({ cancelled_at: new Date().toISOString() }).eq("id", x.id); load(); }}>cancelar</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rh-panel">
        <h2>Histórico de preços</h2>
        {hist.length === 0 ? <p className="staff-note">Sem alterações.</p> : (
          <ul className="rh-events">
            {hist.map((h) => (
              <li key={h.id}>
                {new Date(h.changed_at).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })} · <b>{h.product_name}</b>: {h.old_price_kz == null && h.old_bulk_price_kz == null ? `criado com ${kz(h.new_price_kz)}` : `${kz(h.old_price_kz)} → ${kz(h.new_price_kz)}`}
                {(h.old_bulk_price_kz != null || h.new_bulk_price_kz != null) && h.old_price_kz != null ? ` (quantidade: ${kz(h.old_bulk_price_kz)} → ${kz(h.new_bulk_price_kz)})` : ""}
                <small> · {h.changed_by ?? "—"}{h.effective_on ? ` · em vigor desde ${h.effective_on.split("-").reverse().join("/")}` : ""}</small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// Imagens de referência do produto (base para o Muse gerar propostas personalizadas).
function Referencias({ sb, productId, paths, onChange }: { sb: SupabaseClient; productId: number; paths: string[]; onChange: (p: string[]) => void }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [sched, setSched] = useState<S[]>([]);
  const [effective, setEffective] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!paths.length) { setUrls({}); return; }
    sb.storage.from("criativos").createSignedUrls(paths, 3600).then(({ data }) => setUrls(Object.fromEntries((data ?? []).map((d) => [d.path, d.signedUrl]))));
  }, [sb, paths]);
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setErr(null);
    const added: string[] = [];
    for (const f of Array.from(files).slice(0, 6)) {
      if (!/^image\/(png|jpeg|webp)$/.test(f.type) || f.size > 15 * 1024 * 1024) { setErr("Use imagens PNG, JPG ou WEBP até 15 MB."); continue; }
      const path = `referencias/${productId}/${Date.now()}-${added.length}.${f.type.split("/")[1].replace("jpeg", "jpg")}`;
      const { error } = await sb.storage.from("criativos").upload(path, f, { contentType: f.type });
      if (!error) added.push(path); else setErr("Não foi possível carregar uma das imagens.");
    }
    const next = [...paths, ...added];
    await sb.from("catalog_products").update({ reference_paths: next }).eq("id", productId);
    setBusy(false);
    onChange(next);
  }
  async function remove(path: string) {
    await sb.storage.from("criativos").remove([path]);
    const next = paths.filter((p) => p !== path);
    await sb.from("catalog_products").update({ reference_paths: next }).eq("id", productId);
    onChange(next);
  }
  return (
    <fieldset className="rh-days cr-refs">
      <legend>Imagens de referência (a primeira é a base das propostas)</legend>
      <div className="cr-files">
        {paths.map((p, i) => <figure key={p}>{urls[p] && <img src={urls[p]} alt={`Referência ${i + 1}`} />}<button type="button" className="link-btn" onClick={() => remove(p)}>remover</button></figure>)}
      </div>
      <label className="btn btn-sm btn-ghost">{busy ? "A carregar…" : "+ Juntar imagens"}<input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => upload(e.target.files)} /></label>
      {err && <p className="auth-error">{err}</p>}
    </fieldset>
  );
}
