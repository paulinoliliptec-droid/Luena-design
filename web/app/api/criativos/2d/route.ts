// Criativo 2D (spec A): listar versões de um pedido e mandar gerar (só admin, como o separador Criativos).
import { after } from "next/server";
import { staffFromRequest } from "@/lib/staff-auth";
import { BUCKET, cleanTexts, createJob, defaultLayout, expireStale, parseSettings, runJob, suggestTexts, type ColorMode } from "@/lib/creative2d";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const creativeId = Number(new URL(req.url).searchParams.get("creativeId"));
  if (!Number.isInteger(creativeId) || creativeId <= 0) return Response.json({ error: "creativeId" }, { status: 400 });
  await expireStale(ctx.supa);
  const [{ data: c }, { data: jobs }, { data: s }] = await Promise.all([
    ctx.supa.from("creative_requests").select("brief").eq("id", creativeId).maybeSingle(),
    ctx.supa.from("creative_2d_jobs").select("id, status, color_mode, size_key, width_cm, height_cm, colors, texts, files, preflight, error, requested_by, created_at, finished_at, from_job_id, art_path").eq("creative_id", creativeId).order("id", { ascending: false }).limit(20),
    ctx.supa.from("app_settings").select("value").eq("key", "criativo2d").maybeSingle(),
  ]);
  const paths = (jobs ?? []).flatMap((j) => j.status === "pronto" ? Object.values((j.files ?? {}) as Record<string, string>) : []);
  const urls: Record<string, string> = {};
  if (paths.length) {
    const { data } = await ctx.supa.storage.from(BUCKET).createSignedUrls(paths, 3600, { download: true });
    for (const d of data ?? []) if (d.signedUrl && d.path) urls[d.path] = d.signedUrl;
    const prev = (jobs ?? []).flatMap((j) => j.files?.preview ? [j.files.preview as string] : []);
    const { data: pv } = prev.length ? await ctx.supa.storage.from(BUCKET).createSignedUrls(prev, 3600) : { data: [] };
    for (const d of pv ?? []) if (d.signedUrl && d.path) urls[`view:${d.path}`] = d.signedUrl;
  }
  const settings = parseSettings(s?.value);
  return Response.json({ jobs: jobs ?? [], urls, settings, suggested: defaultLayout(suggestTexts(c?.brief ?? "")) });
}

export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const { data: s } = await ctx.supa.from("app_settings").select("value").eq("key", "criativo2d").maybeSingle();
  const settings = parseSettings(s?.value);
  const colorMode = (["rgb", "cmyk", "ambos"].includes(String(b.colorMode)) ? b.colorMode : "ambos") as ColorMode;
  const colors = Math.round(Math.min(16, Math.max(2, Number(b.colors) || settings.default_colors)));
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"} (portal)`;
  const r = await createJob(ctx.supa, {
    creativeId: Number(b.creativeId), colorMode, sizeKey: String(b.sizeKey ?? ""), colors, texts: cleanTexts(b.texts),
    fromJobId: b.fromJobId ? Number(b.fromJobId) : null, actor,
  }, settings);
  if (!r.ok) return Response.json({ error: r.error }, { status: 400 });
  const oidc = req.headers.get("x-vercel-oidc-token") ?? process.env.VERCEL_OIDC_TOKEN ?? null;
  const origin = new URL(req.url).origin;
  await ctx.supa.from("audit_logs").insert({ actor, action: "creative2d.request", target: `creative_2d_jobs:${r.id}`, details: { creativeId: b.creativeId, colorMode, sizeKey: b.sizeKey, fromJobId: b.fromJobId ?? null } });
  after(() => runJob(ctx.supa, r.id, origin, oidc));
  return Response.json({ ok: true, id: r.id });
}
