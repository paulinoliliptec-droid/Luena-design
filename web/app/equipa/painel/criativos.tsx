"use client";
// Pedidos de criativo: propostas geradas (Muse), ficheiros do cliente e estado da aprovação.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Criativo2D } from "./criativo2d";

type C = {
  id: number; customer_name: string | null; customer_ref: string | null; customer_id: string | null; product_name: string | null; brief: string;
  client_file_paths: string[]; generated_paths: string[]; status: string; attempts: number; last_error: string | null; feedback: string | null;
  designer: string | null; created_at: string;
};
const ST: Record<string, { l: string; c: string }> = {
  gerado: { l: "Proposta enviada ao cliente", c: "" }, registado: { l: "Preparar proposta (manual)", c: "pill-red" },
  alteracoes: { l: "Cliente pediu alterações", c: "pill-red" }, aprovado: { l: "Aprovado — preparar ficheiro", c: "pill-green" },
  em_design: { l: "Em design", c: "" }, concluido: { l: "Ficheiro pronto", c: "pill-green" },
};
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function Criativos({ sb, me, openCustomer }: { sb: SupabaseClient; me: { email: string }; openCustomer: (id: string) => void }) {
  const [list, setList] = useState<C[] | null>(null);
  const [filter, setFilter] = useState<"abertos" | "todos">("abertos");
  const [urls, setUrls] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    let q = sb.from("creative_requests").select("*").order("created_at", { ascending: false }).limit(100);
    if (filter === "abertos") q = q.neq("status", "concluido");
    const { data } = await q;
    const rows = (data as C[]) ?? [];
    setList(rows);
    const paths = rows.flatMap((r) => [...r.generated_paths, ...r.client_file_paths]);
    if (paths.length) {
      const { data: signed } = await sb.storage.from("criativos").createSignedUrls(paths, 3600);
      setUrls(Object.fromEntries((signed ?? []).filter((s) => s.signedUrl).map((s) => [s.path, s.signedUrl])));
    }
  }, [sb, filter]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(c: C, status: string) {
    await sb.from("creative_requests").update({ status, designer: status === "em_design" ? me.email : c.designer }).eq("id", c.id);
    load();
  }

  return (
    <div className="rh">
      <p className="staff-intro">Quando o cliente pede uma peça personalizada, o agente gera uma proposta visual (Muse Image) e envia-a no WhatsApp. Se a geração falhar, o pedido aparece aqui como «Preparar proposta». Depois da aprovação, «Gerar criativo 2D» prepara o ficheiro de impressão (PNG 300 DPI, SVG, PDF e EPS, em RGB e/ou CMYK), que abre e se edita no Illustrator.</p>
      <div className="crm-filters esc-filters">
        <button className={filter === "abertos" ? "on" : ""} onClick={() => setFilter("abertos")}>Em curso</button>
        <button className={filter === "todos" ? "on" : ""} onClick={() => setFilter("todos")}>Todos</button>
      </div>
      {list === null ? <p className="staff-note">A carregar…</p> : list.length === 0 ? <p className="staff-note">Sem pedidos de criativo.</p> : (
        <ul className="esc-list">
          {list.map((c) => {
            const phone = c.customer_ref && /^\+\d+$/.test(c.customer_ref) ? c.customer_ref : null;
            return (
              <li key={c.id} className={`esc-item ${c.status === "registado" || c.status === "alteracoes" ? "esc-urgent" : ""}`}>
                <header>
                  <strong>#{c.id} · {c.customer_name ?? "Cliente"} · {c.product_name ?? "—"}</strong>
                  <span className={`pill ${ST[c.status]?.c ?? ""}`}>{ST[c.status]?.l ?? c.status}</span>
                  <small>{when(c.created_at)} · {c.attempts} geração(ões)</small>
                </header>
                <p className="esc-q">{c.brief}</p>
                {c.feedback && <p className="staff-note">Alterações pedidas: {c.feedback}</p>}
                {c.last_error && c.status === "registado" && <p className="staff-note">Motivo da falha automática: {c.last_error}</p>}
                <div className="cr-files">
                  {c.generated_paths.map((p, i) => urls[p] && <a key={p} href={urls[p]} target="_blank" rel="noopener" title={`Proposta ${i + 1}`}><img src={urls[p]} alt={`Proposta ${i + 1}`} /><span>Proposta {i + 1}</span></a>)}
                  {c.client_file_paths.map((p, i) => urls[p] && (/\.(png|jpe?g|webp|svg)$/i.test(p)
                    ? <a key={p} href={urls[p]} target="_blank" rel="noopener" title="Ficheiro do cliente"><img src={urls[p]} alt={`Cliente ${i + 1}`} /><span>Cliente {i + 1}</span></a>
                    : <a key={p} className="btn btn-sm btn-ghost" href={urls[p]} target="_blank" rel="noopener">Ficheiro do cliente {i + 1}</a>))}
                </div>
                <div className="esc-actions">
                  {phone && <a className="btn btn-sm btn-ghost" href={`https://wa.me/${phone.replace(/\D/g, "")}`} target="_blank" rel="noopener">WhatsApp do cliente</a>}
                  {phone && <a className="btn btn-sm btn-ghost" href={`tel:${phone}`}>Ligar</a>}
                  {c.customer_id && <button className="btn btn-sm btn-ghost" onClick={() => openCustomer(c.customer_id!)}>Ficha</button>}
                  {c.status === "aprovado" && <button className="btn btn-sm btn-primary" onClick={() => setStatus(c, "em_design")}>Comecei o ficheiro (Illustrator)</button>}
                  {(c.status === "em_design" || c.status === "aprovado") && <button className="btn btn-sm btn-ghost" onClick={() => setStatus(c, "concluido")}>Ficheiro pronto</button>}
                  {(c.status === "registado" || c.status === "alteracoes") && <button className="btn btn-sm btn-ghost" onClick={() => setStatus(c, "gerado")}>Já enviei a proposta ao cliente</button>}
                  {(c.status === "gerado" || c.status === "registado" || c.status === "alteracoes") && <button className="btn btn-sm btn-ghost" onClick={() => setStatus(c, "aprovado")}>Cliente aprovou</button>}
                </div>
                <div className="esc-actions"><Criativo2D sb={sb} creativeId={c.id} /></div>
                {c.designer && <small className="staff-note">Designer: {c.designer}</small>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
