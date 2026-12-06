"use client";
// Materiais e custos (só administração): stock com custo médio, entradas e ajustes, e custo/margem por encomenda.
// O stock muda só por movimentos (a base de dados recalcula stock e custo médio).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { orderCosts, marginView, COST_CATEGORIES } from "@/lib/cost-calc";
import { staffApi } from "./producao";

type Material = { id: number; name: string; category: string | null; unit: string; unit_cost_kz: number; stock_qty: number; min_stock: number; supplier: string | null; active: boolean };
type Mov = { id: number; material_id: number; kind: string; qty: number; unit_cost_kz: number | null; order_id: number | null; note: string | null; actor: string | null; created_at: string };
const kz = (n: number | null | undefined) => `${String(Math.round(Number(n ?? 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const nf = (n: number) => Number(n).toLocaleString("pt-PT", { maximumFractionDigits: 3 });
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });
const KIND: Record<string, string> = { entrada: "Entrada", consumo: "Consumo", ajuste: "Ajuste" };

export function Materiais({ sb }: { sb: SupabaseClient }) {
  const [mats, setMats] = useState<Material[] | null>(null);
  const [movs, setMovs] = useState<Mov[]>([]);
  const [orders, setOrders] = useState<{ id: number; code: string; customer_name: string | null }[]>([]);
  const [edit, setEdit] = useState<Partial<Material> & { initial_stock?: string } | null>(null);
  const [mv, setMv] = useState({ material_id: "", kind: "entrada", qty: "", unit_cost_kz: "", note: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showOff, setShowOff] = useState(false);

  const load = useCallback(async () => {
    const [m, v, o] = await Promise.all([
      sb.from("materials").select("*").order("name"),
      sb.from("material_movements").select("*").order("created_at", { ascending: false }).limit(60),
      sb.from("orders").select("id, code, customer_name").order("created_at", { ascending: false }).limit(150),
    ]);
    setMats((m.data as Material[]) ?? []); setMovs((v.data as Mov[]) ?? []); setOrders(o.data ?? []);
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function send(body: Record<string, unknown>, ok: string): Promise<boolean> {
    const r = await staffApi(sb, "/api/materiais", body);
    setMsg(r.ok ? { ok: true, text: ok } : { ok: false, text: r.data.error ?? "Não foi possível." });
    load();
    return r.ok;
  }

  if (!mats) return <p className="staff-note">A carregar…</p>;
  const visible = mats.filter((m) => showOff || m.active);
  const low = mats.filter((m) => m.active && m.min_stock > 0 && Number(m.stock_qty) <= Number(m.min_stock));
  const value = mats.filter((m) => m.active).reduce((s, m) => s + Math.max(0, Number(m.stock_qty)) * Number(m.unit_cost_kz), 0);
  const matName = (id: number) => mats.find((m) => m.id === id);
  const orderCode = (id: number | null) => (id ? orders.find((o) => o.id === id)?.code ?? `#${id}` : null);

  return (
    <div className="rh">
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
      <div className="kpi-grid">
        <div className="kpi kpi-static"><span>Materiais activos</span><strong>{mats.filter((m) => m.active).length}</strong></div>
        <div className={`kpi kpi-static ${low.length ? "kpi-alert" : ""}`}><span>Abaixo do mínimo</span><strong>{low.length}</strong></div>
        <div className="kpi kpi-static"><span>Valor em stock (custo médio)</span><strong>{kz(value)}</strong></div>
      </div>

      <section className="rh-panel">
        <h2>Stock</h2>
        {low.length > 0 && <p className="crm-alert">📉 Abaixo do mínimo: {low.map((m) => `${m.name} (${nf(m.stock_qty)} ${m.unit})`).join(", ")}. Quem tem «Stock» no Telegram é avisado quando um material passa o mínimo.</p>}
        {visible.length === 0 ? <p className="staff-note">Ainda não há materiais. Comece por registar os que mais usa (tecido de sublimação, papel, tinteiros, linhas…).</p> : (
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Material</th><th>Categoria</th><th>Stock</th><th>Mínimo</th><th>Custo médio</th><th>Valor</th><th>Fornecedor</th><th></th></tr></thead>
            <tbody>{visible.map((m) => {
              const isLow = m.active && m.min_stock > 0 && Number(m.stock_qty) <= Number(m.min_stock);
              return (
                <tr key={m.id} className={m.active ? "" : "cat-off"}>
                  <td><strong>{m.name}</strong></td><td>{m.category ?? "—"}</td>
                  <td><span className={isLow ? "pill pill-red" : ""}>{nf(m.stock_qty)} {m.unit}</span></td>
                  <td>{nf(m.min_stock)}</td><td>{kz(m.unit_cost_kz)}/{m.unit}</td><td>{kz(Math.max(0, m.stock_qty) * m.unit_cost_kz)}</td><td>{m.supplier ?? "—"}</td>
                  <td><button className="btn btn-sm btn-ghost" onClick={() => setEdit({ ...m })}>Editar</button></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        <div className="esc-actions">
          <button className="btn btn-sm btn-primary" onClick={() => setEdit({ unit: "un", min_stock: 0, active: true })}>Novo material</button>
          <label><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Mostrar inactivos</label>
        </div>
        {edit && (
          <div className="rh-form-grid prod-route-form">
            <label>Nome<input className="crm-search" value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label>Categoria<input className="crm-search" placeholder="Tecido, tinta, papel…" value={edit.category ?? ""} onChange={(e) => setEdit({ ...edit, category: e.target.value })} /></label>
            <label>Unidade<input className="crm-search" placeholder="m, kg, un, rolo" value={edit.unit ?? ""} onChange={(e) => setEdit({ ...edit, unit: e.target.value })} /></label>
            <label>Stock mínimo<input className="crm-search" inputMode="decimal" value={String(edit.min_stock ?? "")} onChange={(e) => setEdit({ ...edit, min_stock: e.target.value as any })} /></label>
            <label>Fornecedor<input className="crm-search" value={edit.supplier ?? ""} onChange={(e) => setEdit({ ...edit, supplier: e.target.value })} /></label>
            {!edit.id && <>
              <label>Custo unitário (Kz)<input className="crm-search" inputMode="decimal" value={String(edit.unit_cost_kz ?? "")} onChange={(e) => setEdit({ ...edit, unit_cost_kz: e.target.value as any })} /></label>
              <label>Stock inicial<input className="crm-search" inputMode="decimal" value={edit.initial_stock ?? ""} onChange={(e) => setEdit({ ...edit, initial_stock: e.target.value })} /></label>
            </>}
            <label><input type="checkbox" checked={edit.active !== false} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Activo</label>
            <div className="esc-actions">
              <button className="btn btn-sm btn-primary" onClick={async () => { if (await send({ action: "save_material", ...edit }, "Material guardado.")) setEdit(null); }}>Guardar</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setEdit(null)}>Cancelar</button>
            </div>
            {edit.id && <p className="staff-note">O stock e o custo médio mudam só por entradas, consumos e ajustes (fica tudo no histórico).</p>}
          </div>
        )}
      </section>

      <section className="rh-panel">
        <h2>Entrada ou ajuste de stock</h2>
        <div className="esc-actions">
          <select className="crm-search" value={mv.material_id} onChange={(e) => setMv({ ...mv, material_id: e.target.value })}>
            <option value="">Material…</option>{mats.filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
          </select>
          <select className="crm-search" value={mv.kind} onChange={(e) => setMv({ ...mv, kind: e.target.value })}>
            <option value="entrada">Entrada (compra)</option><option value="ajuste">Ajuste (inventário, perda)</option>
          </select>
          <input className="crm-search prod-num" inputMode="decimal" placeholder={mv.kind === "ajuste" ? "± Qtd." : "Qtd."} value={mv.qty} onChange={(e) => setMv({ ...mv, qty: e.target.value })} />
          {mv.kind === "entrada" && <input className="crm-search prod-num" inputMode="decimal" placeholder="Custo/un (Kz)" value={mv.unit_cost_kz} onChange={(e) => setMv({ ...mv, unit_cost_kz: e.target.value })} />}
          <input className="crm-search" placeholder={mv.kind === "ajuste" ? "Motivo (obrigatório)" : "Nota (fornecedor, factura…)"} value={mv.note} onChange={(e) => setMv({ ...mv, note: e.target.value })} />
          <button className="btn btn-sm btn-primary" disabled={!mv.material_id || !mv.qty} onClick={async () => { if (await send({ action: "movement", ...mv }, "Movimento registado.")) setMv({ ...mv, qty: "", unit_cost_kz: "", note: "" }); }}>Registar</button>
        </div>
        <p className="staff-note">Os consumos registam-se na Produção, em cada etapa, e ficam ligados à encomenda.</p>
        <div className="rh-scroll"><table className="rh-table">
          <thead><tr><th>Data</th><th>Material</th><th>Tipo</th><th>Qtd.</th><th>Custo/un</th><th>Encomenda</th><th>Nota</th><th>Por</th></tr></thead>
          <tbody>{movs.map((v) => { const m = matName(v.material_id); return (
            <tr key={v.id}><td>{when(v.created_at)}</td><td>{m?.name ?? v.material_id}</td><td>{KIND[v.kind]}</td>
              <td>{v.kind === "consumo" ? "−" : v.qty > 0 ? "+" : ""}{nf(v.qty)} {m?.unit}</td><td>{v.unit_cost_kz != null ? kz(v.unit_cost_kz) : "—"}</td>
              <td>{orderCode(v.order_id) ?? "—"}</td><td>{v.note ?? ""}</td><td>{v.actor ?? ""}</td></tr>
          ); })}</tbody>
        </table></div>
      </section>

      <CustoEncomenda sb={sb} orders={orders} mats={mats} send={send} />
    </div>
  );
}

function CustoEncomenda({ sb, orders, mats, send }: { sb: SupabaseClient; orders: { id: number; code: string; customer_name: string | null }[]; mats: Material[]; send: (b: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const [id, setId] = useState<number | null>(null);
  const [data, setData] = useState<any>(null);
  const [c, setC] = useState({ label: "", amount_kz: "", category: "outro" });
  const [prod, setProd] = useState({ product_id: "", quantity: "" });

  const load = useCallback(async () => {
    if (!id) { setData(null); return; }
    const [o, mv, oc, ts, st, mg, cat] = await Promise.all([
      sb.from("orders").select("code, paid_kz, delivery_fee_kz, status, quantity, product_id").eq("id", id).single(),
      sb.from("material_movements").select("material_id, qty, unit_cost_kz, kind").eq("order_id", id).eq("kind", "consumo"),
      sb.from("order_costs").select("*").eq("order_id", id).order("created_at"),
      sb.from("production_tasks").select("label, started_at, finished_at, finished_by_user, started_by_user, finished_by").eq("order_id", id).order("seq"),
      sb.from("staff_profiles").select("user_id, base_salary_kz"),
      sb.from("order_margins").select("*").eq("order_id", id).maybeSingle(),
      sb.from("catalog_products").select("id, name").order("name"),
    ]);
    setProd({ product_id: o.data?.product_id ? String(o.data.product_id) : "", quantity: o.data?.quantity ? String(o.data.quantity) : "" });
    setData({ margin: mg.data, products: cat.data ?? [], order: o.data, movs: mv.data ?? [], others: oc.data ?? [], tasks: ts.data ?? [], salaries: new Map((st.data ?? []).map((s) => [s.user_id, s.base_salary_kz])) });
  }, [sb, id]);
  useEffect(() => { load(); }, [load]);

  const sum = useMemo(() => {
    if (!data?.order) return null;
    const labour = data.tasks.map((t: any) => ({
      minutes: t.started_at && t.finished_at ? (Date.parse(t.finished_at) - Date.parse(t.started_at)) / 60000 : null,
      baseSalaryKz: data.salaries.get(t.finished_by_user ?? t.started_by_user) ?? null,
    }));
    return orderCosts({ paidKz: data.order.paid_kz, deliveryFeeKz: data.order.delivery_fee_kz, materials: data.movs, others: data.others, labour });
  }, [data]);

  return (
    <section className="rh-panel">
      <h2>Custo e margem por encomenda</h2>
      <select className="crm-search" value={id ?? ""} onChange={(e) => setId(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Escolha a encomenda…</option>{orders.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name ?? "—"}</option>)}
      </select>
      {data?.order && sum && (
        <>
          <div className="kpi-grid">
            <div className="kpi kpi-static"><span>Receita (pago + entrega)</span><strong>{kz(sum.revenue)}</strong></div>
            <div className="kpi kpi-static"><span>Materiais</span><strong>{kz(sum.materials)}</strong></div>
            <div className="kpi kpi-static"><span title="Tempo das etapas × custo/hora do salário base de quem as fez">Mão-de-obra (estimada)</span><strong>{kz(sum.labour)}</strong></div>
            <div className="kpi kpi-static"><span>Outros custos</span><strong>{kz(sum.others)}</strong></div>
            <div className={`kpi kpi-static ${sum.margin < 0 ? "kpi-alert" : ""}`}><span>Margem até agora</span><strong>{kz(sum.margin)}{sum.marginPct != null ? ` · ${sum.marginPct}%` : ""}</strong></div>
          </div>
          {(() => {
            const mv = marginView(data.margin);
            return (
              <div className="kpi-grid">
                <div className="kpi kpi-static"><span title="Receita prevista − custo previsto por unidade (Catálogo) × quantidade, antes da produção">Margem estimada</span>
                  <strong>{mv.estMargin != null ? `${kz(mv.estMargin)}${mv.estPct != null ? ` · ${mv.estPct}%` : ""}` : "—"}</strong>
                  <small>{mv.estMargin != null ? `custo previsto ${kz(data.margin.est_cost_kz)}` : "falta o produto ou o custo previsto no Catálogo"}</small></div>
                <div className={`kpi kpi-static ${mv.realMargin != null && mv.realMargin < 0 ? "kpi-alert" : "kpi-navy"}`}><span title="Fechada no momento da entrega, com os custos efectivos">Margem real</span>
                  <strong>{mv.realMargin != null ? `${kz(mv.realMargin)}${mv.realPct != null ? ` · ${mv.realPct}%` : ""}` : "—"}</strong>
                  <small>{mv.closed ? `fechada a ${new Date(data.margin.closed_at).toLocaleDateString("pt-PT")}` : "fecha-se quando a encomenda é entregue"}</small></div>
                <div className={`kpi kpi-static ${mv.deviation != null && mv.deviation < 0 ? "kpi-alert" : ""}`}><span>Diferença real − estimada</span>
                  <strong>{mv.deviation != null ? kz(mv.deviation) : "—"}</strong><small>{mv.deviation != null ? (mv.deviation < 0 ? "custou mais do que o previsto" : "dentro ou melhor do que o previsto") : ""}</small></div>
              </div>
            );
          })()}
          <div className="esc-actions">
            <span>Produto do catálogo:</span>
            <select className="crm-search" value={prod.product_id} onChange={(e) => setProd({ ...prod, product_id: e.target.value })}>
              <option value="">—</option>{data.products.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input className="crm-search prod-num" inputMode="numeric" placeholder="Qtd." value={prod.quantity} onChange={(e) => setProd({ ...prod, quantity: e.target.value })} />
            <button className="btn btn-sm btn-ghost" onClick={async () => { if (await send({ action: "order_product", order_id: id, ...prod }, "Produto guardado. A estimativa foi recalculada.")) load(); }}>Guardar</button>
            {data.order.status === "entregue" && <button className="btn btn-sm btn-ghost" onClick={async () => { if (await send({ action: "close_margin", order_id: id }, "Margem real recalculada com os custos actuais.")) load(); }}>Recalcular margem real</button>}
          </div>
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Custo</th><th>Detalhe</th><th>Valor</th></tr></thead>
            <tbody>
              {data.movs.map((m: any, i: number) => { const mt = mats.find((x) => x.id === m.material_id); return <tr key={`m${i}`}><td>Material</td><td>{mt?.name} · {nf(m.qty)} {mt?.unit} × {kz(m.unit_cost_kz)}</td><td>{kz(m.qty * (m.unit_cost_kz ?? 0))}</td></tr>; })}
              {data.others.map((o: any) => <tr key={`o${o.id}`}><td>{(COST_CATEGORIES as Record<string, string>)[o.category] ?? "Outro"}</td><td>{o.label} <small>({o.actor})</small></td><td>{kz(o.amount_kz)}</td></tr>)}
              {data.tasks.filter((t: any) => t.started_at && t.finished_at).map((t: any, i: number) => <tr key={`t${i}`}><td>Mão-de-obra</td><td>{t.label} · {Math.round((Date.parse(t.finished_at) - Date.parse(t.started_at)) / 60000)} min · {t.finished_by ?? ""}</td><td>—</td></tr>)}
            </tbody>
          </table></div>
          <div className="esc-actions">
            <select className="crm-search" value={c.category} onChange={(e) => setC({ ...c, category: e.target.value })}>
              {Object.entries(COST_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input className="crm-search" placeholder="Descrição (ex.: táxi para entrega, 3 h extra do Paulo)" value={c.label} onChange={(e) => setC({ ...c, label: e.target.value })} />
            <input className="crm-search prod-num" inputMode="decimal" placeholder="Valor (Kz)" value={c.amount_kz} onChange={(e) => setC({ ...c, amount_kz: e.target.value })} />
            <button className="btn btn-sm btn-primary" disabled={!c.label || !c.amount_kz} onClick={async () => { if (await send({ action: "order_cost", order_id: id, ...c }, "Custo registado.")) { setC({ label: "", amount_kz: "", category: "outro" }); load(); } }}>Adicionar</button>
          </div>
          <p className="staff-note"><b>Estimada</b>: prevista antes da produção, com o custo por unidade do Catálogo; deixa de mudar quando a produção começa. <b>Real</b>: fechada na entrega com os custos registados; se juntar custos depois, carregue em «Recalcular margem real». A mão-de-obra é calculada assim: tempo de cada etapa (do «Iniciar» ao «Concluir») × salário base ÷ 176 h. Só conta etapas marcadas no portal; as do Telegram entram sem custo de pessoa.</p>
        </>
      )}
    </section>
  );
}
