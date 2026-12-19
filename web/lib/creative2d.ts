// Criativo 2D para impressão (spec A). O portal gera a arte plana SEM texto com o Muse (a partir das
// referências do cliente e do pedido, nunca do mockup) e o serviço Cloud Run «luena-criativo-2d»
// vectoriza, compõe o texto em contornos e exporta PNG 300 DPI, SVG, PDF e EPS (RGB e/ou CMYK).
// O serviço não guarda segredos: entra com o token OIDC da Vercel e só toca no storage por URLs assinados.
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateMockup, museConfigured, type Ref } from "./muse.ts";
import { tgCall } from "./payments.ts";

export const CRIATIVO2D_URL = process.env.CRIATIVO2D_URL || "https://luena-criativo-2d-200231340524.europe-west1.run.app";
export const BUCKET = "impressao";
export const STALE_MIN = 20;

export type ColorMode = "rgb" | "cmyk" | "ambos";
export type PrintSize = { key: string; label: string; w: number; h: number };
export type TextMode = "reto" | "arco" | "arco_baixo" | "vertical";
export type TextLine = { text: string; font?: "blackops" | "stardos" | "anton"; x?: number; y?: number; height?: number; mode?: TextMode; arc_deg?: number; color?: string };
export type Settings = { sizes: PrintSize[]; default_colors: number };

export const DEFAULT_SIZES: PrintSize[] = [
  { key: "regata_frente", label: "Regata / jersey — frente", w: 60, h: 80 },
  { key: "tshirt_adulto", label: "T-shirt adulto — frente ou costas", w: 50, h: 70 },
];

export function parseSettings(v: unknown): Settings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const sizes = Array.isArray(o.sizes) ? (o.sizes as Record<string, unknown>[]).map((s) => ({
    key: String(s.key ?? ""), label: String(s.label ?? s.key ?? ""), w: Number(s.w), h: Number(s.h),
  })).filter((s) => s.key && s.w > 0 && s.h > 0 && s.w <= 300 && s.h <= 300) : [];
  const dc = Number(o.default_colors);
  return { sizes: sizes.length ? sizes : DEFAULT_SIZES, default_colors: dc >= 2 && dc <= 32 ? Math.round(dc) : 8 };
}

/** Textos prováveis do pedido: entre aspas («…», "…", “…”) e sequências de 2+ palavras em MAIÚSCULAS. */
export function suggestTexts(brief: string): string[] {
  const out: string[] = [];
  const push = (s: string) => { const t = s.trim().replace(/\s+/g, " "); if (t.length >= 2 && t.length <= 60 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t); };
  for (const m of brief.matchAll(/[«"“]([^»"”]{2,60})[»"”]/g)) push(m[1]);
  for (const m of brief.matchAll(/\b([A-ZÀ-Ý0-9][A-ZÀ-Ý0-9'’-]+(?:\s+[A-ZÀ-Ý0-9][A-ZÀ-Ý0-9'’-]+)+)\b/g)) push(m[1]);
  return out.slice(0, 6);
}

/** Disposição por omissão: 1.º em arco no topo, 2.º recto ao centro, 3.º em arco por baixo, os outros empilhados. */
export function defaultLayout(texts: string[]): TextLine[] {
  return texts.map((text, i): TextLine => {
    if (i === 0) return { text, mode: texts.length > 1 ? "arco" : "reto", y: texts.length > 1 ? 0.15 : 0.5, height: 0.06, color: "#ffffff", font: "blackops" };
    if (i === 1) return { text, mode: "reto", y: 0.5, height: 0.08, color: "#111111", font: "blackops" };
    if (i === 2) return { text, mode: "arco_baixo", y: 0.86, height: 0.045, color: "#ffffff", font: "blackops" };
    return { text, mode: "reto", y: Math.min(0.95, 0.6 + (i - 3) * 0.07), height: 0.035, color: "#ffffff", font: "anton" };
  });
}

const clamp = (n: unknown, lo: number, hi: number, d: number) => { const v = Number(n); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
export function cleanTexts(v: unknown): TextLine[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 8).map((t: any): TextLine => ({
    text: String(t?.text ?? "").replace(/[\u0000-\u001f]/g, "").slice(0, 60),
    font: ["blackops", "stardos", "anton"].includes(t?.font) ? t.font : "blackops",
    mode: ["reto", "arco", "arco_baixo", "vertical"].includes(t?.mode) ? t.mode : "reto",
    x: clamp(t?.x, 0, 1, 0.5), y: clamp(t?.y, 0, 1, 0.5), height: clamp(t?.height, 0.01, 0.4, 0.06),
    arc_deg: clamp(t?.arc_deg, 10, 300, 70),
    color: /^#[0-9a-f]{6}$/i.test(String(t?.color)) ? String(t.color).toLowerCase() : "#111111",
  })).filter((t) => t.text.trim());
}

export function fileKeys(mode: ColorMode): string[] {
  const rgb = ["png_rgb", "pdf_rgb", "eps_rgb"], cmyk = ["tif_cmyk", "pdf_cmyk", "eps_cmyk"];
  return ["preview", "svg", ...(mode === "cmyk" ? [] : rgb), ...(mode === "rgb" ? [] : cmyk)];
}
const EXT: Record<string, string> = { preview: "_preview.jpg", svg: ".svg", png_rgb: "_RGB.png", pdf_rgb: "_RGB.pdf", eps_rgb: "_RGB.eps", tif_cmyk: "_CMYK.tif", pdf_cmyk: "_CMYK.pdf", eps_cmyk: "_CMYK.eps" };
export const FILE_LABEL: Record<string, string> = { png_rgb: "PNG 300 DPI (RGB)", tif_cmyk: "TIFF 300 DPI (CMYK)", svg: "SVG com camadas", pdf_rgb: "PDF vectorial (RGB)", pdf_cmyk: "PDF vectorial (CMYK)", eps_rgb: "EPS (RGB)", eps_cmyk: "EPS (CMYK)", preview: "Pré-visualização" };

export function baseName(creativeId: number, sizeKey: string, jobId: number): string {
  return `pedido-${creativeId}_${sizeKey}_v${jobId}`.replace(/[^A-Za-z0-9_-]+/g, "-");
}

/** Instruções para o Muse: painel plano, sem texto (o texto entra depois, em vector). */
export function flatPrompt(productName: string, brief: string, w: number, h: number, colors: number, clientFiles: number): string {
  return [
    `Arte gráfica PLANA 2D para impressão por sublimação no painel de ${productName} (proporção ${w}:${h}, ${w > h ? "horizontal" : h > w ? "vertical" : "quadrada"}).`,
    "Vista frontal do desenho em si, a ocupar o painel inteiro até às margens: sem manequim, sem pessoa, sem peça de roupa, sem dobras, sem sombras, sem perspectiva, sem fundo de estúdio.",
    `Estilo vectorial com cores chapadas (no máximo ${colors} cores), contornos limpos, sem gradientes suaves nem texturas fotográficas.`,
    "SEM QUALQUER TEXTO: nada de letras, palavras, números ou logótipos com letras (o texto é acrescentado depois).",
    clientFiles > 0 ? `Usa as cores e os elementos gráficos (emblemas, símbolos) das imagens enviadas pelo cliente (${clientFiles}), sem as letras.` : "",
    `Pedido do cliente: ${brief}`,
  ].filter(Boolean).join(" ");
}

async function loadRef(supa: SupabaseClient, bucket: string, path: string): Promise<Ref | null> {
  const { data } = await supa.storage.from(bucket).download(path);
  if (!data) return null;
  return { bytes: await data.arrayBuffer(), mime: data.type || "image/jpeg", name: path.split("/").pop() ?? "ref" };
}

export type StartInput = { creativeId: number; colorMode: ColorMode; sizeKey: string; colors: number; texts: TextLine[]; fromJobId: number | null; actor: string };

/** Cria o trabalho (estado a_gerar). A geração corre depois em runJob (fora do pedido HTTP). */
export async function createJob(supa: SupabaseClient, input: StartInput, settings: Settings): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const size = settings.sizes.find((s) => s.key === input.sizeKey);
  if (!size) return { ok: false, error: "tamanho de impressão desconhecido" };
  const { data: c } = await supa.from("creative_requests").select("id").eq("id", input.creativeId).maybeSingle();
  if (!c) return { ok: false, error: "pedido de criativo não encontrado" };
  let artPath: string | null = null;
  if (input.fromJobId) {
    const { data: prev } = await supa.from("creative_2d_jobs").select("art_path, creative_id").eq("id", input.fromJobId).maybeSingle();
    if (!prev?.art_path || prev.creative_id !== input.creativeId) return { ok: false, error: "versão anterior sem arte guardada" };
    artPath = prev.art_path;
  } else if (!museConfigured()) return { ok: false, error: "Muse Image não configurado" };
  const token = crypto.randomUUID() + crypto.randomUUID();
  const { data, error } = await supa.from("creative_2d_jobs").insert({
    creative_id: input.creativeId, color_mode: input.colorMode, size_key: size.key, width_cm: size.w, height_cm: size.h,
    colors: input.colors, texts: input.texts, art_path: artPath, from_job_id: input.fromJobId, requested_by: input.actor, callback_token: token,
  }).select("id").single();
  if (error || !data) return { ok: false, error: error?.message ?? "não foi possível criar o trabalho" };
  return { ok: true, id: data.id };
}

async function fail(supa: SupabaseClient, id: number, error: string) {
  await supa.from("creative_2d_jobs").update({ status: "erro", error: error.slice(0, 500), finished_at: new Date().toISOString() }).eq("id", id).eq("status", "a_gerar");
}

/** Arte (Muse, se for nova) → URLs assinados → pedido ao Cloud Run. Não lança: marca erro no trabalho. */
export async function runJob(supa: SupabaseClient, jobId: number, origin: string, oidcToken: string | null): Promise<void> {
  try {
    const { data: job } = await supa.from("creative_2d_jobs").select("*").eq("id", jobId).single();
    const { data: c } = await supa.from("creative_requests").select("id, brief, product_name, client_file_paths, feedback").eq("id", job.creative_id).single();
    if (!job || !c) return fail(supa, jobId, "trabalho ou pedido não encontrado");
    if (!oidcToken) return fail(supa, jobId, "sem token OIDC da Vercel (a geração só funciona no site publicado)");
    let artPath: string | null = job.art_path;
    if (!artPath) {
      const refs: Ref[] = [];
      for (const p of (c.client_file_paths as string[]).filter((p) => /\.(png|jpe?g|webp)$/i.test(p)).slice(0, 4)) {
        const r = await loadRef(supa, "criativos", p);
        if (r) refs.push(r);
      }
      const brief = c.feedback ? `${c.brief}. Alterações pedidas: ${c.feedback}` : c.brief;
      const res = await generateMockup(flatPrompt(c.product_name ?? "peça têxtil", brief, Number(job.width_cm), Number(job.height_cm), job.colors, refs.length), refs);
      if (!res.ok) return fail(supa, jobId, `arte (Muse): ${res.error}`);
      artPath = `2d/${c.id}/${jobId}/arte.${res.mime === "image/png" ? "png" : "jpg"}`;
      const up = await supa.storage.from(BUCKET).upload(artPath, res.png, { contentType: res.mime === "image/png" ? "image/png" : "image/jpeg", upsert: true });
      if (up.error) return fail(supa, jobId, `armazenamento da arte: ${up.error.message}`);
      await supa.from("creative_2d_jobs").update({ art_path: artPath }).eq("id", jobId);
    }
    const { data: art } = await supa.storage.from(BUCKET).createSignedUrl(artPath, 3600);
    if (!art?.signedUrl) return fail(supa, jobId, "não foi possível ler a arte");
    const base = baseName(c.id, job.size_key, jobId);
    const uploads: Record<string, string> = {}, files: Record<string, string> = {};
    for (const k of fileKeys(job.color_mode)) {
      const path = `2d/${c.id}/${jobId}/${base}${EXT[k]}`;
      const { data: u } = await supa.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
      if (!u?.signedUrl) return fail(supa, jobId, `não foi possível preparar o envio de ${k}`);
      uploads[k] = u.signedUrl; files[k] = path;
    }
    await supa.from("creative_2d_jobs").update({ files }).eq("id", jobId);
    const r = await fetch(`${CRIATIVO2D_URL}/render`, {
      method: "POST", signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${oidcToken}` },
      body: JSON.stringify({
        jobId, artUrl: art.signedUrl, widthCm: Number(job.width_cm), heightCm: Number(job.height_cm), colorMode: job.color_mode,
        colors: job.colors, texts: job.texts, baseName: base, uploads,
        callbackUrl: `${origin}/api/criativos/2d/pronto`, callbackToken: job.callback_token,
      }),
    });
    if (r.status !== 202) return fail(supa, jobId, `serviço de impressão: HTTP ${r.status} ${(await r.text()).slice(0, 160)}`);
  } catch (e) {
    await fail(supa, jobId, e instanceof Error ? e.message : "erro");
  }
}

export type Preflight = { ok: boolean; dpi: number; px: [number, number]; cm: [number, number]; dpi_ok: boolean; colors: number; svg_mb: number; text_ok: boolean; warnings: string[]; raster_in_svg: boolean; icc: string | null; sizes_mb?: Record<string, number> };

export function preflightLines(p: Preflight | null): string[] {
  if (!p) return [];
  return [
    `${p.dpi_ok ? "✅" : "❌"} ${p.dpi} DPI a ${p.cm[0]}×${p.cm[1]} cm (${p.px[0]}×${p.px[1]} px)`,
    `🎨 ${p.colors} cores${p.icc ? ` · CMYK com ${p.icc}` : ""}`,
    `${p.text_ok ? "✅" : "❌"} texto igual ao pedido`,
    `${p.raster_in_svg ? "❌ SVG com imagem embutida" : "✅ SVG só vectorial"} (${p.svg_mb} MB)`,
    ...p.warnings.map((w) => `⚠️ ${w}`),
  ];
}

/** Resposta do Cloud Run. Valida o código do trabalho, grava o resultado e avisa a produção no Telegram. */
export async function handleCallback(supa: SupabaseClient, body: any, bearer: string): Promise<{ status: number; msg: string }> {
  const id = Number(body?.jobId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, msg: "jobId" };
  const { data: job } = await supa.from("creative_2d_jobs").select("id, creative_id, status, callback_token, files, size_key, color_mode").eq("id", id).maybeSingle();
  if (!job || !job.callback_token || bearer.length !== job.callback_token.length) return { status: 401, msg: "não autorizado" };
  let diff = 0;
  for (let i = 0; i < bearer.length; i++) diff |= bearer.charCodeAt(i) ^ job.callback_token.charCodeAt(i);
  if (diff !== 0) return { status: 401, msg: "não autorizado" };
  if (job.status !== "a_gerar") return { status: 200, msg: "já tratado" };
  const uploaded: string[] = Array.isArray(body.uploaded) ? body.uploaded.map(String) : [];
  const files = Object.fromEntries(Object.entries((job.files ?? {}) as Record<string, string>).filter(([k]) => uploaded.includes(k)));
  const pf = (body.preflight ?? null) as Preflight | null;
  const ok = body.ok === true && files.preview && files.svg;
  await supa.from("creative_2d_jobs").update({
    status: ok ? "pronto" : "erro", files, preflight: pf, error: ok ? null : String(body.error ?? "falhou").slice(0, 500),
    finished_at: new Date().toISOString(), callback_token: null,
  }).eq("id", id);
  const { data: c } = await supa.from("creative_requests").select("customer_name, product_name").eq("id", job.creative_id).maybeSingle();
  const { data: rec } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_production", true);
  const text = ok
    ? [`🖨️ <b>Criativo 2D pronto</b> · pedido #${job.creative_id} (${c?.customer_name ?? "cliente"} · ${c?.product_name ?? "—"})`, `Tamanho: ${job.size_key} · cor: ${job.color_mode.toUpperCase()}`, ...preflightLines(pf), "Ficheiros no portal → Criativos."].join("\n")
    : `🔴 Criativo 2D do pedido #${job.creative_id} falhou: ${String(body.error ?? "erro").slice(0, 200)}`;
  for (const r of rec ?? []) await tgCall("sendMessage", { chat_id: r.chat_id, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true });
  await supa.from("audit_logs").insert({ actor: "criativo-2d", action: ok ? "creative2d.ready" : "creative2d.error", target: `creative_2d_jobs:${id}`, details: { preflight_ok: pf?.ok ?? null } });
  return { status: 200, msg: "ok" };
}

/** Trabalhos parados há mais de STALE_MIN minutos passam a erro (o serviço pode ter caído). */
export async function expireStale(supa: SupabaseClient, now = Date.now()) {
  const cutoff = new Date(now - STALE_MIN * 60_000).toISOString();
  await supa.from("creative_2d_jobs").update({ status: "erro", error: `sem resposta do serviço em ${STALE_MIN} min`, finished_at: new Date(now).toISOString(), callback_token: null })
    .eq("status", "a_gerar").lt("created_at", cutoff);
}
