// Observabilidade: regista erros do servidor (agrupados) e consumo de serviços pagos.
// Nunca lança excepções nem bloqueia o pedido; os valores sensíveis não são guardados.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null | undefined;
function sb(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  client = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  return client;
}

const SECRETS = /(sb_secret_[\w-]+|eyJ[\w-]{20,}\.[\w-]+\.[\w-]+|bot\d+:[\w-]{30,}|sk[-_][\w-]{20,}|LLM[_|][\w|-]{20,}|Bearer\s+[\w.-]{16,})/g;
export const scrub = (s: string) => s.replace(SECRETS, "[segredo]");

export function logError(source: string, err: unknown, detail?: Record<string, unknown>): void {
  const s = sb();
  if (!s) return;
  const message = scrub(err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(0, 2000);
  const d = detail ? JSON.parse(scrub(JSON.stringify(detail)).slice(0, 4000) || "{}") : null;
  void s.rpc("log_app_error", { p_source: source, p_message: message, p_detail: d }).then(() => undefined, () => undefined);
}

export function logUsage(service: string, opts: { units?: number; usd?: number | null; ok?: boolean; ref?: string | null } = {}): void {
  const s = sb();
  if (!s) return;
  void s.from("usage_events").insert({ service, units: opts.units ?? 1, usd: opts.usd ?? null, ok: opts.ok ?? true, ref: opts.ref ?? null }).then(() => undefined, () => undefined);
}

let hooked = false;
/** Copia cada console.error do servidor para a tabela app_errors (o registo da Vercel continua igual). */
export function hookConsoleErrors(): void {
  if (hooked) return;
  hooked = true;
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    orig(...args);
    try {
      const first = args[0];
      const source = typeof first === "string" && /^[\w./ -]{2,40}:/.test(first) ? first.split(":")[0] : "servidor";
      const text = args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      logError(source, text);
    } catch { /* nunca falhar por causa do registo */ }
  };
}
