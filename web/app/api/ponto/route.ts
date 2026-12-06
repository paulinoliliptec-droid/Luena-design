import { distanceM, staffFromRequest } from "@/lib/staff-auth";
import { luandaParts } from "@/lib/attendance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Marcação de ponto pelo próprio funcionário. A hora é sempre a do servidor (o telemóvel não a pode alterar).
// Se COMPANY_LAT/COMPANY_LNG estiverem definidos, só aceita marcações perto da empresa (salvo trabalho externo autorizado).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req);
  if (ctx instanceof Response) return ctx;
  const { supa, user, profile } = ctx;

  let body: { kind?: string; lat?: unknown; lng?: unknown; accuracy?: unknown } = {};
  try { body = await req.json(); } catch { /* vazio */ }
  const kind = body.kind === "in" || body.kind === "out" ? body.kind : null;
  if (!kind) return Response.json({ error: "Tipo de marcação inválido." }, { status: 400 });
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const lat = num(body.lat), lng = num(body.lng), accuracy = num(body.accuracy);
  if (lat !== null && (lat < -90 || lat > 90)) return Response.json({ error: "Localização inválida." }, { status: 400 });
  if (lng !== null && (lng < -180 || lng > 180)) return Response.json({ error: "Localização inválida." }, { status: 400 });

  const cLat = Number(process.env.COMPANY_LAT), cLng = Number(process.env.COMPANY_LNG);
  const radius = Number(process.env.PONTO_RADIUS_M) || 300;
  if (process.env.COMPANY_LAT && process.env.COMPANY_LNG && Number.isFinite(cLat) && Number.isFinite(cLng) && !profile.remote_allowed) {
    if (lat === null || lng === null) return Response.json({ error: "Active a localização do telemóvel para marcar o ponto." }, { status: 400 });
    const d = distanceM(lat, lng, cLat, cLng) - Math.min(accuracy ?? 0, 100);
    if (d > radius) return Response.json({ error: "Só pode marcar o ponto nas instalações da Luena Design." }, { status: 403 });
  }

  const now = new Date();
  const today = luandaParts(now.toISOString()).day;
  const { data: last } = await supa.from("attendance_events").select("kind, at")
    .eq("user_id", user.id).eq("voided", false).order("at", { ascending: false }).limit(1).maybeSingle();
  if (last) {
    if (now.getTime() - new Date(last.at).getTime() < 60_000) return Response.json({ error: "Acabou de marcar. Aguarde um minuto." }, { status: 429 });
    const sameDay = luandaParts(last.at).day === today;
    if (kind === "in" && last.kind === "in" && sameDay) return Response.json({ error: "Já tem a entrada registada hoje." }, { status: 409 });
    if (kind === "out" && (last.kind === "out" || !sameDay)) return Response.json({ error: "Não tem uma entrada aberta hoje." }, { status: 409 });
  } else if (kind === "out") {
    return Response.json({ error: "Não tem uma entrada aberta hoje." }, { status: 409 });
  }

  const { data, error } = await supa.from("attendance_events").insert({
    user_id: user.id, kind, at: now.toISOString(), source: "portal", lat, lng, accuracy_m: accuracy,
    device: (req.headers.get("user-agent") ?? "").slice(0, 200), created_by: user.id,
  }).select("id, kind, at").single();
  if (error) return Response.json({ error: "Não foi possível registar." }, { status: 500 });
  return Response.json({ ok: true, event: data });
}
