// Relatórios para a administração no Telegram: dia (17h, seg.–sáb.), semana (sábado) e mês (dia 1, mês anterior).
// Saem directamente (não passam pela fila do fora de horário) para quem tem «Relatórios» no Telegram.
import { marginView, type MarginRow } from "./cost-calc.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { opsEnabled, plainText, routeStaff } from "./ops-channel.ts";

export type Period = "dia" | "semana" | "mes";
const DAY = 86_400_000;
const LUANDA = 3_600_000;

/** Intervalo em UTC para o período, em hora de Luanda. Dia de segunda inclui o domingo. */
export function periodRange(p: Period, now = new Date()): { from: Date; to: Date; label: string } {
  const l = new Date(now.getTime() + LUANDA);
  const midnight = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) - LUANDA;
  const fmt = (t: number) => new Date(t + LUANDA).toISOString().slice(0, 10).split("-").reverse().join("/");
  if (p === "dia") {
    const from = l.getUTCDay() === 1 ? midnight - DAY : midnight;
    return { from: new Date(from), to: now, label: l.getUTCDay() === 1 ? `domingo e segunda, ${fmt(from)} a ${fmt(midnight)}` : fmt(midnight) };
  }
  if (p === "semana") {
    const back = (l.getUTCDay() + 6) % 7; // dias desde segunda
    const from = midnight - back * DAY;
    return { from: new Date(from), to: now, label: `semana de ${fmt(from)} a ${fmt(midnight)}` };
  }
  const first = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), 1) - LUANDA;
  const prev = new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth() - 1, 1));
  const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  return { from: new Date(prev.getTime() - LUANDA), to: new Date(first), label: `${MESES[prev.getUTCMonth()]} de ${prev.getUTCFullYear()}` };
}

const h = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const kz = (n: number) => `${n < 0 ? "-" : ""}${String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;
const usd = (n: number) => `${n.toFixed(2).replace(".", ",")} USD`;
const sum = (rows: { [k: string]: unknown }[] | null, k: string) => (rows ?? []).reduce((s, r) => s + Number(r[k] ?? 0), 0);

/** Margem real das encomendas entregues no período, comparada com a estimada quando existe. */
export function marginLine(rows: MarginRow[]): string | null {
  if (!rows.length) return null;
  const v = rows.map(marginView);
  const real = v.reduce((s, x) => s + (x.realMargin ?? 0), 0);
  const rev = rows.reduce((s, r) => s + Number(r.real_revenue_kz ?? 0), 0);
  const both = v.filter((x) => x.deviation != null);
  const dev = both.reduce((s, x) => s + x.deviation!, 0);
  return `Margem real das entregues: <b>${kz(real)}</b>${rev > 0 ? ` (${Math.round((real / rev) * 100)}%)` : ""}${both.length ? ` · ${dev >= 0 ? "+" : ""}${kz(dev)} face ao estimado (${both.length})` : ""}`;
}

export async function buildReport(supa: SupabaseClient, p: Period, now = new Date()): Promise<string> {
  const { from, to, label } = periodRange(p, now);
  const f = from.toISOString(), t = to.toISOString();
  const todayIso = new Date(now.getTime() + LUANDA).toISOString().slice(0, 10);
  const fromDay = new Date(from.getTime() + LUANDA).toISOString().slice(0, 10), toDay = new Date(to.getTime() + LUANDA - 1).toISOString().slice(0, 10);
  const [conv, proofsNew, proofsOk, ordersNew, ordersReady, ordersDone, ordersLate, tasks, blocked, finIn, finOut, receber, pagar, esc, escOpen, creat, purchTransit, purchLate, mats, errs, muse, att, staff, debt, waiting, margins] = await Promise.all([
    supa.from("agent_conversations").select("order_confirmed, needs_human, usage").gte("started_at", f).lt("started_at", t),
    supa.from("payment_proofs").select("amount_kz").gte("created_at", f).lt("created_at", t),
    supa.from("payment_proofs").select("amount_kz").eq("status", "validado").gte("reviewed_at", f).lt("reviewed_at", t),
    supa.from("orders").select("id", { count: "exact", head: true }).gte("paid_at", f).lt("paid_at", t),
    supa.from("orders").select("id", { count: "exact", head: true }).gte("ready_at", f).lt("ready_at", t),
    supa.from("orders").select("id", { count: "exact", head: true }).gte("delivered_at", f).lt("delivered_at", t),
    supa.from("orders").select("code").lt("due_date", todayIso).in("status", ["pagamento_validado", "em_producao"]),
    supa.from("production_tasks").select("id", { count: "exact", head: true }).eq("status", "concluida").gte("finished_at", f).lt("finished_at", t),
    supa.from("production_tasks").select("label, block_reason").eq("blocked", true).neq("status", "concluida"),
    supa.from("finance_entries").select("amount_kz").eq("direction", "entrada").eq("status", "confirmado").gte("occurred_on", fromDay).lte("occurred_on", toDay),
    supa.from("finance_entries").select("amount_kz").eq("direction", "saida").eq("status", "confirmado").gte("occurred_on", fromDay).lte("occurred_on", toDay),
    supa.from("finance_entries").select("amount_kz, due_date").eq("direction", "entrada").eq("status", "pendente"),
    supa.from("finance_entries").select("amount_kz, due_date").eq("direction", "saida").eq("status", "pendente"),
    supa.from("escalations").select("id", { count: "exact", head: true }).gte("created_at", f).lt("created_at", t),
    supa.from("escalations").select("id", { count: "exact", head: true }).neq("status", "resolvida"),
    supa.from("creative_requests").select("status").gte("created_at", f).lt("created_at", t),
    supa.from("purchases").select("total_kz").eq("status", "em_transito"),
    supa.from("purchases").select("id", { count: "exact", head: true }).in("status", ["encomendada", "em_transito"]).lt("expected_on", todayIso),
    supa.from("materials").select("name, stock_qty, min_stock").eq("active", true).gt("min_stock", 0),
    supa.from("app_errors").select("source, message, count, first_at").gte("last_at", f),
    supa.from("usage_events").select("ok").eq("service", "muse_image").gte("created_at", f).lt("created_at", t),
    supa.from("attendance_events").select("user_id").eq("kind", "in").eq("voided", false).gte("at", f).lt("at", t),
    supa.from("staff_profiles").select("user_id", { count: "exact", head: true }).eq("active", true),
    supa.from("finance_investor_balance").select("em_divida_kz"),
    supa.from("orders").select("status").in("status", ["provisoria", "aguarda_pagamento"]),
    supa.from("order_margins").select("est_revenue_kz, est_cost_kz, real_revenue_kz, real_cost_kz, closed_at").gte("closed_at", f).lt("closed_at", t),
  ]);

  const c = conv.data ?? [];
  const credits = c.reduce((s, r: any) => s + Number(r.usage?.credits ?? 0), 0);
  const cost = c.reduce((s, r: any) => s + Number(r.usage?.usd ?? 0), 0);
  const tokens = c.reduce((s, r: any) => s + Number(r.usage?.tokens_in ?? 0) + Number(r.usage?.tokens_cached ?? 0) + Number(r.usage?.tokens_out ?? 0), 0);
  const toolErr = c.reduce((s, r: any) => s + Number(r.usage?.tool_errors ?? 0), 0);
  const inK = sum(finIn.data, "amount_kz"), outK = sum(finOut.data, "amount_kz");
  const late = (rows: any[] | null) => (rows ?? []).filter((r) => r.due_date && r.due_date < todayIso).length;
  const low = (mats.data ?? []).filter((m) => Number(m.stock_qty) <= Number(m.min_stock));
  const present = new Set((att.data ?? []).map((a) => a.user_id)).size;
  const errRows = errs.data ?? [];
  const title = p === "dia" ? "📊 Relatório do dia" : p === "semana" ? "📅 Relatório da semana" : "🗓️ Relatório do mês";

  const lines = [
    `<b>${title}</b> · ${label}`,
    "",
    "<b>💬 Vendas</b>",
    `Conversas: ${c.length} · pedidos confirmados: ${c.filter((r: any) => r.order_confirmed).length} · passadas a pessoa: ${c.filter((r: any) => r.needs_human).length}`,
    `Comprovativos recebidos: ${proofsNew.data?.length ?? 0} (${kz(sum(proofsNew.data, "amount_kz"))}) · validados: ${proofsOk.data?.length ?? 0} (${kz(sum(proofsOk.data, "amount_kz"))})`,
    `Casos para consultor: ${esc.count ?? 0} novos · ${escOpen.count ?? 0} por resolver`,
    `Criativos pedidos: ${creat.data?.length ?? 0}${creat.data?.length ? ` (aprovados: ${creat.data.filter((x) => x.status === "aprovado").length})` : ""}`,
    "",
    "<b>🧵 Encomendas e produção</b>",
    `Provisórias por validar: ${(waiting.data ?? []).filter((o) => o.status === "provisoria").length} · a aguardar pagamento: ${(waiting.data ?? []).filter((o) => o.status === "aguarda_pagamento").length}`,
    `Pagas (entraram em produção): ${ordersNew.count ?? 0} · prontas: ${ordersReady.count ?? 0} · entregues: ${ordersDone.count ?? 0} · etapas concluídas: ${tasks.count ?? 0}`,
    marginLine(margins.data ?? []),
    (ordersLate.data?.length ?? 0) > 0 ? `⚠️ Fora do prazo: ${h(ordersLate.data!.map((o) => o.code).join(", "))}` : "Nenhuma encomenda fora do prazo.",
    (blocked.data?.length ?? 0) > 0 ? `⛔ Etapas bloqueadas: ${h(blocked.data!.map((b) => `${b.label}${b.block_reason ? ` (${b.block_reason})` : ""}`).join("; ").slice(0, 400))}` : null,
    "",
    "<b>💰 Finanças</b>",
    `Entradas: ${kz(inK)} · saídas: ${kz(outK)} · resultado: <b>${kz(inK - outK)}</b>`,
    `A receber de clientes: ${kz(sum(receber.data, "amount_kz"))}${late(receber.data) ? ` (${late(receber.data)} em atraso)` : ""} · a pagar: ${kz(sum(pagar.data, "amount_kz"))}${late(pagar.data) ? ` (${late(pagar.data)} em atraso)` : ""}`,
    sum(debt.data, "em_divida_kz") > 0 ? `Em dívida a investidores: ${kz(sum(debt.data, "em_divida_kz"))}` : null,
    "",
    "<b>📦 Logística</b>",
    `Compras em trânsito: ${purchTransit.data?.length ?? 0} (${kz(sum(purchTransit.data, "total_kz"))})${purchLate.count ? ` · atrasadas: ${purchLate.count}` : ""}`,
    low.length ? `📉 Stock abaixo do mínimo: ${h(low.map((m) => m.name).join(", ").slice(0, 300))}` : "Stock acima do mínimo em todos os materiais.",
    "",
    "<b>👥 Equipa</b>",
    p === "dia" ? `Marcaram entrada: ${present} de ${staff.count ?? 0}` : `Pessoas que marcaram ponto: ${present} de ${staff.count ?? 0}`,
    "",
    "<b>🛠️ Sistema e custos</b>",
    `Agente: ${credits.toLocaleString("pt-PT")} créditos ElevenLabs · ${usd(cost)} · ${tokens.toLocaleString("pt-PT")} tokens${toolErr ? ` · ${toolErr} erros de ferramentas` : ""}`,
    `Imagens Muse: ${muse.data?.length ?? 0}${(muse.data ?? []).some((m) => !m.ok) ? ` (${muse.data!.filter((m) => !m.ok).length} falharam)` : ""}`,
    errRows.length ? `⚠️ Erros: ${errRows.length} tipos, ${errRows.reduce((s, e) => s + e.count, 0)} ocorrências. Ver Observabilidade no portal.` : "Sem erros registados.",
  ];
  return lines.filter((x) => x !== null).join("\n");
}

/** Números principais para o modelo WhatsApp luena_ops_relatorio. */
export async function reportFigures(supa: SupabaseClient, p: Period, now = new Date()): Promise<{ label: string; registered: number; inProduction: number; received: number }> {
  const { from, to, label } = periodRange(p, now);
  const fromDay = new Date(from.getTime() + LUANDA).toISOString().slice(0, 10), toDay = new Date(to.getTime() + LUANDA - 1).toISOString().slice(0, 10);
  // {{3}} do modelo diz «foram registadas N encomendas»: conta as encomendas criadas no período (não as pagas).
  const [registered, prod, fin] = await Promise.all([
    supa.from("orders").select("id", { count: "exact", head: true }).gte("created_at", from.toISOString()).lt("created_at", to.toISOString()),
    supa.from("orders").select("id", { count: "exact", head: true }).in("status", ["pagamento_validado", "em_producao"]),
    supa.from("finance_entries").select("amount_kz").eq("direction", "entrada").eq("status", "confirmado").gte("occurred_on", fromDay).lte("occurred_on", toDay),
  ]);
  return { label, registered: registered.count ?? 0, inProduction: prod.count ?? 0, received: sum(fin.data, "amount_kz") };
}

export async function sendReport(supa: SupabaseClient, p: Period): Promise<{ sent: number; text: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const text = await buildReport(supa, p);
  if (!token) return { sent: 0, text };
  const { data } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_reports", true);
  // Quem tem o WhatsApp como canal recebe o modelo luena_ops_relatorio (números principais + link para o relatório completo).
  const fig = opsEnabled() ? await reportFigures(supa, p).catch(() => null) : null;
  const chats = fig ? await routeStaff(supa, (data ?? []).map((r) => r.chat_id), {
    kind: "relatorio", flags: ["notify_reports"], key: `relatorio:${p}:${fig.label}`, summary: plainText(text),
    params: () => [p === "dia" ? "diário" : p === "semana" ? "semanal" : "mensal", fig.label, String(fig.registered), String(fig.inProduction), kz(fig.received)],
  }) : (data ?? []).map((r) => r.chat_id);
  let sent = 0;
  for (const r of chats.map((chat_id) => ({ chat_id }))) {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ chat_id: r.chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: "Abrir o portal", url: "https://luena-design.vercel.app/equipa/painel" }]] } }),
    }).catch(() => null);
    if (res?.ok) sent++; else console.error("relatorio: falhou o envio para", r.chat_id);
  }
  return { sent, text };
}
