// Limite de tentativas no rastreio público: impede adivinhar códigos à força.
// Conta só as procuras falhadas por endereço (guardado como hash, nunca o IP em claro).
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const TRACK_WINDOW_MIN = 15;
export const TRACK_MAX_FAILS = 10;

export function ipHash(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex").slice(0, 32);
}
/** IP do visitante a partir dos cabeçalhos da Vercel (o primeiro de x-forwarded-for). */
export function clientIp(h: { get(n: string): string | null }): string {
  return (h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "desconhecido").trim();
}
export function isBlocked(fails: number): boolean {
  return fails >= TRACK_MAX_FAILS;
}
export async function recentFails(supa: SupabaseClient, hash: string): Promise<number> {
  const since = new Date(Date.now() - TRACK_WINDOW_MIN * 60_000).toISOString();
  const { count } = await supa.from("track_attempts").select("id", { count: "exact", head: true }).eq("ip_hash", hash).eq("ok", false).gte("at", since);
  return count ?? 0;
}
export async function recordAttempt(supa: SupabaseClient, hash: string, ok: boolean): Promise<void> {
  await supa.from("track_attempts").insert({ ip_hash: hash, ok });
}
