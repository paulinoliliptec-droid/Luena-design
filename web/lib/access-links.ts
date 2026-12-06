// Links de acesso do portal: uso único e sem prazo (o Supabase só permite links até 24 h).
// Guarda-se apenas o hash SHA-256 do token; o token em claro só aparece uma vez, a quem o gera.
import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createAccessLink(supa: SupabaseClient, userId: string, email: string, by: string, origin: string) {
  // Um link novo anula os anteriores ainda por usar.
  await supa.from("staff_access_links").update({ revoked_at: new Date().toISOString() }).eq("user_id", userId).is("used_at", null).is("revoked_at", null);
  const token = randomBytes(32).toString("base64url");
  const { error } = await supa.from("staff_access_links").insert({ token_hash: hashToken(token), user_id: userId, email, created_by: by });
  if (error) throw new Error("não foi possível criar o link");
  return `${origin}/equipa/acesso/${token}`;
}

export async function findActiveLink(supa: SupabaseClient, token: string) {
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return null;
  const { data } = await supa.from("staff_access_links").select("id, user_id, email").eq("token_hash", hashToken(token)).is("used_at", null).is("revoked_at", null).maybeSingle();
  return data as { id: number; user_id: string; email: string } | null;
}
