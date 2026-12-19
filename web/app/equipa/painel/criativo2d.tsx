"use client";
// Botão «Gerar criativo 2D» (spec A): escolha RGB / CMYK / Ambos, tamanho de impressão, textos em vector;
// versões com estado (a gerar → pronto / erro), pré-verificação, downloads e «regenerar só o texto».
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type TextLine = { text: string; font: string; mode: string; x?: number; y: number; height: number; arc_deg?: number; color: string };
type Size = { key: string; label: string; w: number; h: number };
type Job = {
  id: number; status: "a_gerar" | "pronto" | "erro"; color_mode: string; size_key: string; width_cm: number; height_cm: number; colors: number;
  texts: TextLine[]; files: Record<string, string>; preflight: any; error: string | null; requested_by: string | null; created_at: string; from_job_id: number | null; art_path: string | null;
};
const LABEL: Record<string, string> = { png_rgb: "PNG 300 DPI (RGB)", tif_cmyk: "TIFF 300 DPI (CMYK)", svg: "SVG (camadas)", pdf_rgb: "PDF (RGB)", pdf_cmyk: "PDF (CMYK)", eps_rgb: "EPS (RGB)", eps_cmyk: "EPS (CMYK)" };
const ORDER = ["png_rgb", "tif_cmyk", "svg", "pdf_rgb", "pdf_cmyk", "eps_rgb", "eps_cmyk"];
const POS: Record<string, Partial<TextLine>> = {
  "Topo (arco)": { mode: "arco", y: 0.15, x: 0.5 }, "Topo (recto)": { mode: "reto", y: 0.12, x: 0.5 }, "Centro": { mode: "reto", y: 0.5, x: 0.5 },
  "Base (recto)": { mode: "reto", y: 0.88, x: 0.5 }, "Base (arco)": { mode: "arco_baixo", y: 0.86, x: 0.5 },
  "Lateral esquerda": { mode: "vertical", y: 0.5, x: 0.07 }, "Lateral direita": { mode: "vertical", y: 0.5, x: 0.93 },
};
const posOf = (t: TextLine) => Object.entries(POS).find(([, p]) => p.mode === t.mode && Math.abs((p.y ?? 0) - t.y) < 0.05 && Math.abs((p.x ?? 0.5) - (t.x ?? 0.5)) < 0.05)?.[0] ?? "Centro";
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function Criativo2D({ sb, creativeId }: { sb: SupabaseClient; creativeId: number }) {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [sizes, setSizes] = useState<Size[]>([]);
  const [mode, setMode] = useState("ambos");
  const [sizeKey, setSizeKey] = useState("");
  const [colors, setColors] = useState(8);
  const [texts, setTexts] = useState<TextLine[]>([]);
  const [fromJob, setFromJob] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const loaded = useRef(false);

  const api = useCallback(async (init?: RequestInit, q = "") => {
    const { data } = await sb.auth.getSession();
    const r = await fetch(`/api/criativos/2d${q}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
    return { ok: r.ok, j: await r.json().catch(() => ({})) };
  }, [sb]);

  const load = useCallback(async () => {
    const { ok, j } = await api(undefined, `?creativeId=${creativeId}`);
    if (!ok) { setMsg(j.error ?? "Não foi possível carregar."); return; }
    setJobs(j.jobs); setUrls(j.urls); setSizes(j.settings.sizes);
    if (!loaded.current) {
      loaded.current = true;
      setSizeKey(j.settings.sizes[0]?.key ?? ""); setColors(j.settings.default_colors);
      setTexts(j.jobs[0]?.texts?.length ? j.jobs[0].texts : j.suggested);
    }
  }, [api, creativeId]);

  useEffect(() => { if (open) load(); }, [open, load]);
  useEffect(() => {
    if (!open || !jobs.some((x) => x.status === "a_gerar")) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [open, jobs, load]);

  async function generate(onlyText: boolean) {
    setBusy(true); setMsg(null);
    const base = onlyText ? jobs.find((x) => x.id === fromJob) : null;
    const { ok, j } = await api({ method: "POST", body: JSON.stringify({
      creativeId, colorMode: mode, sizeKey: base?.size_key ?? sizeKey, colors, texts, fromJobId: onlyText ? fromJob : null,
    }) });
    setBusy(false);
    if (!ok) { setMsg(j.error ?? "Falhou."); return; }
    setMsg(onlyText ? "A refazer o texto sobre a mesma arte…" : "A gerar a arte e os ficheiros (1 a 3 minutos)…");
    load();
  }
  const upd = (i: number, p: Partial<TextLine>) => setTexts((ts) => ts.map((t, k) => (k === i ? { ...t, ...p } : t)));

  if (!open) return <button className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>Gerar criativo 2D</button>;
  const withArt = jobs.filter((x) => x.art_path);
  return (
    <div className="c2d">
      <p className="staff-note">Ficheiro de impressão plano, gerado das referências do cliente e do pedido (não do mockup): <b>pode diferir da proposta aprovada</b>. O texto entra em vector, com a ortografia exacta que escrever abaixo.</p>
      <div className="c2d-row">
        <label>Cor <select value={mode} onChange={(e) => setMode(e.target.value)}><option value="ambos">Ambos</option><option value="rgb">RGB</option><option value="cmyk">CMYK</option></select></label>
        <label>Tamanho <select value={sizeKey} onChange={(e) => setSizeKey(e.target.value)}>{sizes.map((s) => <option key={s.key} value={s.key}>{s.label} ({s.w}×{s.h} cm)</option>)}</select></label>
        <label>Cores da arte <input type="number" min={2} max={16} value={colors} onChange={(e) => setColors(Number(e.target.value))} style={{ width: 60 }} /></label>
      </div>
      <div className="c2d-texts">
        {texts.map((t, i) => (
          <div key={i} className="c2d-row">
            <input value={t.text} onChange={(e) => upd(i, { text: e.target.value })} placeholder="Texto exacto" maxLength={60} />
            <select value={posOf(t)} onChange={(e) => upd(i, POS[e.target.value])}>{Object.keys(POS).map((k) => <option key={k}>{k}</option>)}</select>
            <select value={t.font} onChange={(e) => upd(i, { font: e.target.value })}><option value="blackops">Stencil militar</option><option value="stardos">Stencil clássico</option><option value="anton">Condensada</option></select>
            <select value={String(t.height)} onChange={(e) => upd(i, { height: Number(e.target.value) })}>
              {[0.03, 0.045, 0.06, 0.08, 0.1, 0.13].map((h) => <option key={h} value={h}>{h <= 0.035 ? "Pequeno" : h <= 0.05 ? "Médio-" : h <= 0.065 ? "Médio" : h <= 0.085 ? "Grande" : h <= 0.11 ? "Maior" : "Enorme"}</option>)}
            </select>
            <input type="color" value={t.color} onChange={(e) => upd(i, { color: e.target.value })} title="Cor do texto" />
            <button className="btn btn-sm btn-ghost" onClick={() => setTexts((ts) => ts.filter((_, k) => k !== i))}>Tirar</button>
          </div>
        ))}
        {texts.length < 8 && <button className="btn btn-sm btn-ghost" onClick={() => setTexts((ts) => [...ts, { text: "", font: "blackops", mode: "reto", x: 0.5, y: 0.5, height: 0.06, color: "#ffffff" }])}>+ Texto</button>}
      </div>
      <div className="esc-actions">
        <button className="btn btn-sm btn-primary" disabled={busy || !sizeKey} onClick={() => generate(false)}>Gerar (arte nova + texto)</button>
        {withArt.length > 0 && <>
          <select value={fromJob ?? ""} onChange={(e) => setFromJob(e.target.value ? Number(e.target.value) : null)}>
            <option value="">— usar a arte da versão… —</option>{withArt.map((x) => <option key={x.id} value={x.id}>v{x.id} ({x.size_key})</option>)}
          </select>
          <button className="btn btn-sm btn-ghost" disabled={busy || !fromJob} onClick={() => generate(true)}>Regenerar só o texto</button>
        </>}
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>Fechar</button>
      </div>
      {msg && <p className="staff-note">{msg}</p>}
      <ul className="c2d-jobs">
        {jobs.map((x) => (
          <li key={x.id}>
            <strong>v{x.id}</strong> · {x.size_key} ({x.width_cm}×{x.height_cm} cm) · {x.color_mode.toUpperCase()} · {when(x.created_at)}
            {x.from_job_id ? ` · só texto (arte da v${x.from_job_id})` : ""}
            {" "}<span className={`pill ${x.status === "pronto" ? (x.preflight?.ok ? "pill-green" : "pill-red") : x.status === "erro" ? "pill-red" : ""}`}>
              {x.status === "a_gerar" ? "A gerar…" : x.status === "erro" ? "Erro" : x.preflight?.ok ? "Pronto" : "Pronto, ver avisos"}</span>
            {x.status === "erro" && <p className="staff-note">{x.error}</p>}
            {x.status === "pronto" && (
              <div className="c2d-done">
                {x.files.preview && urls[`view:${x.files.preview}`] && <a href={urls[`view:${x.files.preview}`]} target="_blank" rel="noopener"><img src={urls[`view:${x.files.preview}`]} alt={`v${x.id}`} style={{ maxWidth: 160, maxHeight: 200 }} /></a>}
                <div>
                  {x.preflight && <ul className="staff-note">
                    <li>{x.preflight.dpi_ok ? "✅" : "❌"} {x.preflight.dpi} DPI · {x.preflight.px?.[0]}×{x.preflight.px?.[1]} px</li>
                    <li>🎨 {x.preflight.colors} cores{x.preflight.icc ? ` · CMYK (${x.preflight.icc})` : ""}</li>
                    <li>{x.preflight.text_ok ? "✅" : "❌"} texto igual ao pedido · {x.preflight.raster_in_svg ? "❌ imagem no SVG" : "✅ SVG só vectorial"} ({x.preflight.svg_mb} MB)</li>
                    {(x.preflight.warnings ?? []).map((w: string, k: number) => <li key={k}>⚠️ {w}</li>)}
                  </ul>}
                  <div className="esc-actions">
                    {ORDER.filter((k) => x.files[k] && urls[x.files[k]]).map((k) => <a key={k} className="btn btn-sm btn-ghost" href={urls[x.files[k]]}>{LABEL[k]}</a>)}
                  </div>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
