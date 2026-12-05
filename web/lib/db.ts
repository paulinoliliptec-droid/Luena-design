import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AppConfig } from "./env";

// Cliente com service role: só no servidor. As tabelas têm RLS sem políticas.
export function db(cfg: AppConfig): SupabaseClient {
  return createClient(cfg.supabaseUrl, cfg.supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
