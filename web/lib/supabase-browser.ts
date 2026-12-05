"use client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Cliente do browser: só usa a chave pública (publishable). Os dados ficam protegidos por RLS.
let client: SupabaseClient | null = null;

export function supabaseBrowser(): SupabaseClient {
  if (!client) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) throw new Error("Configuração do Supabase em falta");
    client = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
  }
  return client;
}
