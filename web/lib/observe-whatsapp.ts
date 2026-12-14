// Saúde do WhatsApp para a página Observabilidade: avisos à equipa (ops_wa_messages) e ao cliente (orders.notifications).
// Só leitura, no servidor (ops_wa_messages não tem acesso pelo browser). Os números saem sempre mascarados.
import type { SupabaseClient } from "@supabase/supabase-js";

export type WaFailure = { at: string; onde: "equipa" | "cliente"; modelo: string | null; estado: string; motivo: string | null; destino: string | null };
export type WaHealth = {
  dias: number;
  equipa: { total: number; enviados: number; falhas: number; porEstado: Record<string, number> };
  clientes: { total: number; enviados: number; falhas: number; saltados: number };
  falhas: WaFailure[];
};

const OK_STATES = new Set(["enviado", "entregue", "lido", "respondido", "em_fila", "duplicado", "a_enviar"]);

type Note = { at?: string; ok?: boolean; state?: string | null; error?: string | null; template?: string | null; kind?: string };

/** Resume as linhas (puro, testado). Saltados de propósito (modo test, opt-out, modelo inactivo, agrupado) não são falhas. */
export function summarize(
  ops: { created_at: string; template: string; status: string; error: string | null; number_masked: string | null }[],
  orders: { code: string; notifications: Note[] | null }[],
  since: string, dias: number,
): WaHealth {
  const porEstado: Record<string, number> = {};
  const falhas: WaFailure[] = [];
  let enviados = 0;
  for (const m of ops) {
    porEstado[m.status] = (porEstado[m.status] ?? 0) + 1;
    if (OK_STATES.has(m.status)) enviados++;
    else falhas.push({ at: m.created_at, onde: "equipa", modelo: m.template, estado: m.status, motivo: m.error, destino: m.number_masked });
  }
  let cTotal = 0, cOk = 0, cFail = 0, cSkip = 0;
  for (const o of orders) for (const n of o.notifications ?? []) {
    if (!n?.at || n.at < since || !String(n.kind ?? "").startsWith("wa_")) continue;
    cTotal++;
    if (n.ok) cOk++;
    else if (n.state === "falhado" || n.state === "incerto") {
      cFail++;
      falhas.push({ at: n.at, onde: "cliente", modelo: n.template ?? null, estado: n.state, motivo: n.error ?? null, destino: `encomenda ${o.code}` });
    } else cSkip++;
  }
  falhas.sort((a, b) => (a.at < b.at ? 1 : -1));
  return {
    dias,
    equipa: { total: ops.length, enviados, falhas: ops.length - enviados, porEstado },
    clientes: { total: cTotal, enviados: cOk, falhas: cFail, saltados: cSkip },
    falhas: falhas.slice(0, 30),
  };
}

export async function whatsappHealth(supa: SupabaseClient, dias = 30): Promise<WaHealth> {
  const since = new Date(Date.now() - dias * 86_400_000).toISOString();
  const [ops, ord] = await Promise.all([
    supa.from("ops_wa_messages").select("created_at, template, status, error, number_masked").gte("created_at", since).order("created_at", { ascending: false }).limit(2000),
    supa.from("orders").select("code, notifications").gte("updated_at", since).limit(2000),
  ]);
  return summarize((ops.data ?? []) as any, (ord.data ?? []) as any, since, dias);
}
