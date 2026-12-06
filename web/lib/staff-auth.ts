// Autenticação das rotas do portal: valida o token Supabase do funcionário e devolve o perfil.
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";

export type StaffProfile = {
  user_id: string; email: string | null; full_name: string | null; role: string; active: boolean;
  remote_allowed: boolean;
};
export type StaffCtx = { supa: SupabaseClient; user: User; profile: StaffProfile };

export function serviceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Devolve o contexto do funcionário activo, ou uma Response de erro para devolver tal como está. */
export async function staffFromRequest(req: Request, opts: { admin?: boolean } = {}): Promise<StaffCtx | Response> {
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return new Response("Não autorizado", { status: 401 });
  const { data: u } = await supa.auth.getUser(token);
  if (!u.user) return new Response("Não autorizado", { status: 401 });
  const { data: profile } = await supa.from("staff_profiles")
    .select("user_id, email, full_name, role, active, remote_allowed").eq("user_id", u.user.id).maybeSingle();
  if (!profile || !profile.active) return new Response("Proibido", { status: 403 });
  if (opts.admin && profile.role !== "admin") return new Response("Proibido", { status: 403 });
  return { supa, user: u.user, profile: profile as StaffProfile };
}

/** Distância em metros entre dois pontos (fórmula de haversine). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
