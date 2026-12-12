// Produção por secção (Fase 2/3): cada encomenda segue um roteiro de etapas; cada etapa pertence a uma secção.
// Quem é da secção inicia e conclui a etapa no portal ou nos botões do Telegram; a seguinte é avisada.
// Quando a última etapa termina, a encomenda passa a «pronta» (fluxo já existente: a equipa liga ao cliente).
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEPT_LABEL, tgCall } from "./payments.ts";
import { setOrderStatus, trackingUrl, type Order } from "./orders.ts";
import { firstName, notifyCustomer, notifyLine, staffChatsFor } from "./customer-notify.ts";
import { plainText, routeStaff } from "./ops-channel.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const DEPARTMENTS = Object.keys(DEPT_LABEL);
export const DUE_WORKING_DAYS = 6; // prazo: 4 a 6 dias úteis após o pagamento

export type RouteStep = { label: string; department: string | null };
export type Route = { id: number; name: string; steps: RouteStep[]; is_default: boolean; active: boolean };
export type Task = {
  id: number; order_id: number; seq: number; label: string; department: string | null;
  status: "pendente" | "em_curso" | "concluida"; started_at: string | null; finished_at: string | null;
  started_by: string | null; finished_by: string | null; note: string | null; tg_messages: { chat_id: number; message_id: number }[];
  assigned_to: string | null; qty_planned: number | null; qty_done: number | null; qty_rejected: number | null;
  blocked: boolean; block_reason: string | null;
};

// ---------------- Funções puras (testadas) ----------------

/** Valida e limpa os passos de um roteiro escritos pelo admin. */
export function cleanSteps(raw: unknown): RouteStep[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12) return null;
  const out: RouteStep[] = [];
  for (const s of raw) {
    const label = typeof s?.label === "string" ? s.label.trim().slice(0, 60) : "";
    const dep = typeof s?.department === "string" && s.department ? s.department : null;
    if (!label || (dep && !DEPARTMENTS.includes(dep))) return null;
    out.push({ label, department: dep });
  }
  return out;
}

/** Soma dias úteis (seg–sex, sem feriados da empresa) a uma data YYYY-MM-DD. */
export function addWorkingDays(startIso: string, days: number, holidays: Set<string> = new Set()): string {
  const d = new Date(`${startIso}T12:00:00Z`);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    const iso = d.toISOString().slice(0, 10);
    if (wd !== 0 && wd !== 6 && !holidays.has(iso)) left--;
  }
  return d.toISOString().slice(0, 10);
}

/** Roteiro do produto do catálogo mencionado no resumo do pedido (o nome mais comprido que aparecer). */
export function routeForSummary(summary: string | null, products: { name: string; route_id: number | null }[]): number | null {
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const text = norm(summary ?? "");
  if (!text) return null;
  const hit = products.filter((p) => p.route_id && p.name.trim().length >= 3 && text.includes(norm(p.name.trim())))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return hit?.route_id ?? null;
}

/** Data de hoje em Luanda (UTC+1). */
export const luandaDate = (at: Date = new Date()) => new Date(at.getTime() + 3_600_000).toISOString().slice(0, 10);

/** A etapa que pode avançar agora: a em curso, ou a primeira pendente depois das concluídas. */
export function currentTask<T extends Pick<Task, "seq" | "status">>(tasks: T[]): T | null {
  const sorted = [...tasks].sort((a, b) => a.seq - b.seq);
  return sorted.find((t) => t.status === "em_curso") ?? sorted.find((t) => t.status === "pendente") ?? null;
}

/** Pode esta etapa ser iniciada/concluída? Só a etapa actual, por ordem. */
export function canAct(tasks: Pick<Task, "id" | "seq" | "status">[], taskId: number, action: "start" | "done"): boolean {
  const cur = currentTask(tasks);
  if (!cur || cur.id !== taskId) return false;
  return action === "start" ? cur.status === "pendente" : true; // concluir directamente também é permitido
}

export function parseTaskCallback(data: unknown): { action: "start" | "done"; id: number } | null {
  if (typeof data !== "string") return null;
  const m = /^tsk:(start|done):(\d{1,12})$/.exec(data);
  return m ? { action: m[1] as "start" | "done", id: Number(m[2]) } : null;
}

/** Minutos entre início e fim de uma etapa (null se incompleta). */
export function taskMinutes(t: Pick<Task, "started_at" | "finished_at">): number | null {
  if (!t.started_at || !t.finished_at) return null;
  const m = (Date.parse(t.finished_at) - Date.parse(t.started_at)) / 60_000;
  return Number.isFinite(m) && m >= 0 ? Math.round(m) : null;
}

/** Quem pode mexer numa etapa no Telegram: admin (pagamentos) ou produção da secção (ou de todas). */
export function tgMayAct(who: { status: string; notify_payments: boolean; notify_production: boolean; department: string | null } | null, taskDept: string | null): boolean {
  if (!who || who.status !== "approved") return false;
  if (who.notify_payments) return true;
  return who.notify_production && (!who.department || !taskDept || who.department === taskDept);
}

/** Quem pode mexer numa etapa no portal: admin ou funcionário da secção da etapa (etapas sem secção: qualquer um). */
export function staffMayAct(p: { role: string; department: string | null }, taskDept: string | null): boolean {
  return p.role === "admin" || !taskDept || p.department === taskDept;
}

/** Encomendas que aparecem na Produção a cada pessoa: o admin vê todas; os outros só as que têm etapas da sua secção. */
export function visibleOrdersFor<O extends { tasks: { department: string | null }[] }>(p: { role: string; department: string | null }, orders: O[]): O[] {
  return p.role === "admin" ? orders : orders.filter((o) => o.tasks.some((t) => staffMayAct(p, t.department)));
}

/** Atribuir uma etapa a alguém: o admin a qualquer pessoa; o responsável de secção só a pessoas da sua secção; o funcionário nunca. */
export function mayAssign(p: { role: string; department: string | null }, targetDept: string | null): boolean {
  if (p.role === "admin") return true;
  return p.role === "section_lead" && Boolean(p.department) && targetDept === p.department;
}

// ---------------- Base de dados ----------------

async function holidays(supa: SupabaseClient): Promise<Set<string>> {
  const { data } = await supa.from("company_holidays").select("day");
  return new Set((data ?? []).map((h) => String(h.day)));
}

/** Cria as etapas da encomenda a partir de um roteiro (o pré-definido se não indicado) e fixa o prazo. */
export async function createTasks(supa: SupabaseClient, order: Pick<Order, "id" | "created_at"> & { quantity?: number | null; paid_at?: string | null }, routeId?: number | null): Promise<Task[]> {
  // Sem roteiro indicado: usa o do produto do catálogo citado no pedido (se tiver), senão o pré-definido.
  if (!routeId) {
    const { data: o } = await supa.from("orders").select("summary").eq("id", order.id).maybeSingle();
    const { data: prods } = await supa.from("catalog_products").select("name, route_id").not("route_id", "is", null);
    routeId = routeForSummary(o?.summary ?? null, (prods ?? []) as { name: string; route_id: number }[]);
  }
  let q = supa.from("production_routes").select("*").eq("active", true);
  q = routeId ? q.eq("id", routeId) : q.eq("is_default", true);
  const { data: route } = await q.maybeSingle();
  if (!route) return [];
  const steps = cleanSteps(route.steps) ?? [];
  const rows = steps.map((s, i) => ({ order_id: order.id, seq: i + 1, label: s.label, department: s.department, qty_planned: order.quantity ?? null }));
  const { data, error } = await supa.from("production_tasks").insert(rows).select("*");
  if (error) throw new Error(`production_tasks: ${error.message}`);
  // O prazo conta a partir do pagamento validado (a encomenda provisória pode ter sido criada dias antes).
  const due = addWorkingDays(luandaDate(new Date(order.paid_at ?? order.created_at)), DUE_WORKING_DAYS, await holidays(supa));
  await supa.from("orders").update({ route_id: route.id, due_date: due }).eq("id", order.id);
  return ((data ?? []) as Task[]).sort((a, b) => a.seq - b.seq);
}

/** Troca o roteiro de uma encomenda (só se nenhuma etapa começou). */
export async function changeRoute(supa: SupabaseClient, orderId: number, routeId: number): Promise<{ ok: true; tasks: Task[] } | { ok: false; reason: string }> {
  const { data: order } = await supa.from("orders").select("id, created_at, status, quantity, paid_at").eq("id", orderId).maybeSingle();
  if (!order) return { ok: false, reason: "Encomenda não encontrada." };
  const { data: tasks } = await supa.from("production_tasks").select("status").eq("order_id", orderId);
  if ((tasks ?? []).some((t) => t.status !== "pendente")) return { ok: false, reason: "Já há etapas iniciadas: não é possível trocar o roteiro." };
  await supa.from("production_tasks").delete().eq("order_id", orderId);
  return { ok: true, tasks: await createTasks(supa, order, routeId) };
}

function taskText(order: Pick<Order, "code" | "customer_name" | "summary" | "delivery_method"> & { due_date?: string | null }, task: Task, total: number, prevLabel?: string): string {
  return [
    `🏭 <b>${order.code} — etapa ${task.seq}/${total}: ${esc(task.label)}</b>`,
    task.department ? `Secção: ${esc(DEPT_LABEL[task.department] ?? task.department)}` : null,
    prevLabel ? `✅ «${esc(prevLabel)}» concluída. É a vez da sua secção.` : null,
    `Cliente: ${esc(order.customer_name ?? "—")}`,
    order.summary ? `\n${esc(order.summary.slice(0, 600))}` : null,
    order.due_date ? `\n📅 Prazo de entrega: <b>${order.due_date.split("-").reverse().join("/")}</b>` : null,
    `Carregue em «Iniciar» quando começar e em «Concluir» quando terminar.`,
  ].filter(Boolean).join("\n");
}
const startKb = (t: Task) => ({ inline_keyboard: [[{ text: `▶️ Iniciar ${t.label}`.slice(0, 60), callback_data: `tsk:start:${t.id}` }, { text: "✅ Concluir", callback_data: `tsk:done:${t.id}` }]] });
const doneKb = (t: Task) => ({ inline_keyboard: [[{ text: `✅ Concluir ${t.label}`.slice(0, 60), callback_data: `tsk:done:${t.id}` }]] });

/** Avisa no Telegram a secção da etapa (produção da secção ou de todas). Guarda as mensagens para actualizar os botões. */
export async function notifyTask(supa: SupabaseClient, orderId: number, task: Task, prevLabel?: string): Promise<number> {
  const [{ data: order }, { count }, { data: rec }] = await Promise.all([
    supa.from("orders").select("code, customer_name, customer_ref, summary, delivery_method, due_date").eq("id", orderId).maybeSingle(),
    supa.from("production_tasks").select("id", { count: "exact", head: true }).eq("order_id", orderId),
    supa.from("telegram_recipients").select("chat_id, department").eq("status", "approved").eq("notify_production", true),
  ]);
  if (!order) return 0;
  const text = taskText(order as any, task, count ?? task.seq, prevLabel);
  const total = count ?? task.seq;
  const due = (order as any).due_date ? String((order as any).due_date).split("-").reverse().join("/") : "por definir";
  const targets = (await routeStaff(supa, staffChatsFor((order as any).customer_ref, (rec ?? []).filter((r) => !task.department || !r.department || r.department === task.department).map((r) => r.chat_id)), {
    kind: "etapa", flags: ["notify_production"], department: task.department, customerRef: (order as any).customer_ref, key: `etapa:${task.id}`,
    target: { id: task.id, code: order.code }, summary: plainText(text),
    params: (nome) => [nome, order.code, task.label, `${task.seq} de ${total}`, due],
  })).map((chat_id) => ({ chat_id }));
  const sent = await Promise.all(targets.map((r) => tgCall("sendMessage", { chat_id: r.chat_id, text, parse_mode: "HTML", reply_markup: startKb(task) })));
  const msgs = sent.filter(Boolean).map((m: any) => ({ chat_id: m.chat.id, message_id: m.message_id }));
  if (msgs.length) await supa.from("production_tasks").update({ tg_messages: [...(task.tg_messages ?? []), ...msgs] }).eq("id", task.id);
  return msgs.length;
}

async function refreshButtons(task: Task, kb: unknown, note?: string) {
  await Promise.all((task.tg_messages ?? []).map((m) => note
    ? tgCall("sendMessage", { chat_id: m.chat_id, text: note, parse_mode: "HTML", reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } })
      .then(() => tgCall("editMessageReplyMarkup", { chat_id: m.chat_id, message_id: m.message_id, reply_markup: kb }))
    : tgCall("editMessageReplyMarkup", { chat_id: m.chat_id, message_id: m.message_id, reply_markup: kb })));
}

/** Inicia ou conclui uma etapa. Faz avançar a encomenda e avisa a secção seguinte. */
export async function actOnTask(supa: SupabaseClient, taskId: number, action: "start" | "done", actor: string, origin: string, actorUser?: string | null):
  Promise<{ ok: true; task: Task; next: Task | null; orderReady: boolean; code: string } | { ok: false; reason: string }> {
  const { data: t } = await supa.from("production_tasks").select("*").eq("id", taskId).maybeSingle();
  if (!t) return { ok: false, reason: "Etapa não encontrada." };
  const task = t as Task;
  const { data: all } = await supa.from("production_tasks").select("*").eq("order_id", task.order_id).order("seq");
  const tasks = (all ?? []) as Task[];
  const { data: order } = await supa.from("orders").select("id, code, status").eq("id", task.order_id).maybeSingle();
  if (!order) return { ok: false, reason: "Encomenda não encontrada." };
  if (order.status === "entregue" || order.status === "cancelada") return { ok: false, reason: `A encomenda ${order.code} já está fechada.` };
  if (task.blocked) return { ok: false, reason: `«${task.label}» está bloqueada${task.block_reason ? `: ${task.block_reason}` : ""}. Desbloqueie primeiro.` };
  if (task.status === "concluida") return { ok: false, reason: `«${task.label}» já foi concluída por ${task.finished_by ?? "—"}.` };
  if (action === "start" && task.status === "em_curso") return { ok: false, reason: `«${task.label}» já foi iniciada por ${task.started_by ?? "—"}.` };
  if (!canAct(tasks, task.id, action)) {
    const cur = currentTask(tasks);
    return { ok: false, reason: cur ? `Ainda falta concluir «${cur.label}» (etapa ${cur.seq}).` : "Sem etapas por fazer." };
  }

  const now = new Date().toISOString();
  const who = actor.slice(0, 120);
  const patch: Record<string, unknown> = action === "start"
    ? { status: "em_curso", started_at: now, started_by: who, started_by_user: actorUser ?? null }
    : { status: "concluida", finished_at: now, finished_by: who, finished_by_user: actorUser ?? null, ...(task.started_at ? {} : { started_at: now, started_by: who, started_by_user: actorUser ?? null }) };
  // Actualização condicional: se duas pessoas carregarem ao mesmo tempo, só uma ganha.
  const { data: upd } = await supa.from("production_tasks").update(patch).eq("id", task.id).eq("status", task.status).select("*").maybeSingle();
  if (!upd) return { ok: false, reason: "Outra pessoa acabou de actualizar esta etapa." };
  const done = upd as Task;
  await logTask(supa, task.id, action, {}, who, order.code);

  // A primeira etapa a mexer põe a encomenda «em produção».
  if (order.status === "pagamento_validado") await setOrderStatus(supa, order.id, "em_producao", who, origin);

  if (action === "start") {
    await refreshButtons(done, doneKb(done));
    return { ok: true, task: done, next: null, orderReady: false, code: order.code };
  }

  const next = tasks.filter((x) => x.seq > done.seq && x.status !== "concluida").sort((a, b) => a.seq - b.seq)[0] ?? null;
  // Cliente: aviso por cada etapa concluída (a última dá lugar ao aviso «pronta», enviado por setOrderStatus).
  let clientLine = "";
  if (next) {
    const { data: full } = await supa.from("orders").select("id, code, customer_id, customer_ref, customer_name, notifications").eq("id", order.id).maybeSingle();
    if (full) {
      const wa = await notifyCustomer(supa, full, "ETAPA", `wa_etapa:${done.id}`, {
        nome: firstName(full.customer_name), codigo: full.code, link: trackingUrl(origin, full.code),
        etapa: done.label, progresso: `${done.seq} de ${tasks.length}`,
      }, { throttleStage: true });
      clientLine = notifyLine(wa);
    }
  }
  await refreshButtons(done, { inline_keyboard: [] }, `✅ <b>${esc(done.label)}</b> concluída por ${esc(who)}.${clientLine ? `\n${clientLine}` : ""}`);
  if (next) {
    await notifyTask(supa, order.id, next, done.label);
    return { ok: true, task: done, next, orderReady: false, code: order.code };
  }
  const r = await setOrderStatus(supa, order.id, "pronta", who, origin);
  return { ok: true, task: done, next: null, orderReady: r.ok, code: order.code };
}

/** Depois de criar a encomenda: gera as etapas e avisa a secção da primeira. Devolve quantas pessoas foram avisadas. */
export async function startProduction(supa: SupabaseClient, order: Order): Promise<{ tasks: Task[]; notified: number }> {
  const { data: existing } = await supa.from("production_tasks").select("*").eq("order_id", order.id).order("seq");
  const tasks = existing && existing.length ? (existing as Task[]) : await createTasks(supa, order);
  const first = currentTask(tasks);
  return { tasks, notified: first ? await notifyTask(supa, order.id, first) : 0 };
}

async function logTask(supa: SupabaseClient, taskId: number, action: string, details: Record<string, unknown>, actor: string, code?: string) {
  await supa.from("production_task_log").insert({ task_id: taskId, action, details, actor });
  await supa.from("audit_logs").insert({ actor, action: `task.${action}`, target: code ?? String(taskId), details: { task: taskId, ...details } });
}

export type TaskPatch = {
  assigned_to?: string | null; qty_planned?: number | null; qty_done?: number | null; qty_rejected?: number | null;
  note?: string | null; blocked?: boolean; block_reason?: string | null; reason?: string | null;
};

/** Valida o que o portal pode alterar numa etapa (quantidades inteiras ≥ 0, textos curtos). */
export function cleanTaskPatch(raw: Record<string, unknown>): TaskPatch | null {
  const out: TaskPatch = {};
  const int = (v: unknown) => (v === null || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 1_000_000 ? Number(v) : undefined);
  for (const k of ["qty_planned", "qty_done", "qty_rejected"] as const) {
    if (k in raw) { const v = int(raw[k]); if (v === undefined) return null; out[k] = v; }
  }
  if ("assigned_to" in raw) {
    const v = raw.assigned_to;
    if (v !== null && v !== "" && (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v))) return null;
    out.assigned_to = v ? String(v) : null;
  }
  if ("note" in raw) out.note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim().slice(0, 1000) : null;
  if ("blocked" in raw) {
    out.blocked = raw.blocked === true;
    out.block_reason = out.blocked ? (typeof raw.block_reason === "string" ? raw.block_reason.trim().slice(0, 300) : "") || null : null;
    if (out.blocked && !out.block_reason) return null; // bloquear exige motivo
  }
  if ("reason" in raw) out.reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, 300) || null : null;
  return Object.keys(out).length ? out : null;
}

/** Actualiza responsável, quantidades, notas ou bloqueio de uma etapa. Fica registado com o motivo. */
export async function updateTask(supa: SupabaseClient, taskId: number, patch: TaskPatch, actor: string): Promise<{ ok: true; task: Task } | { ok: false; reason: string }> {
  const { data: t } = await supa.from("production_tasks").select("*").eq("id", taskId).maybeSingle();
  if (!t) return { ok: false, reason: "Etapa não encontrada." };
  const { reason, ...fields } = patch;
  const { data: upd, error } = await supa.from("production_tasks").update(fields).eq("id", taskId).select("*").maybeSingle();
  if (error || !upd) return { ok: false, reason: "Não foi possível guardar." };
  const { data: order } = await supa.from("orders").select("code, customer_ref").eq("id", t.order_id).maybeSingle();
  const changes: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if ((t as Record<string, unknown>)[k] !== v) changes[k] = { de: (t as Record<string, unknown>)[k], para: v };
  await logTask(supa, taskId, fields.blocked === true && !t.blocked ? "block" : fields.blocked === false && t.blocked ? "unblock" : "update", { ...changes, motivo: reason ?? null }, actor, order?.code);

  // Bloqueio: avisa a administração no Telegram (só aviso, sem acções).
  if (fields.blocked === true && !t.blocked) {
    const { data: allAdmins } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
    const text = `⛔ <b>${esc(order?.code ?? "Encomenda")} — etapa «${esc(t.label)}» bloqueada</b>\nPor: ${esc(actor)}\nMotivo: ${esc(fields.block_reason ?? "—")}`;
    const admins = (await routeStaff(supa, staffChatsFor(order?.customer_ref, (allAdmins ?? []).map((a) => a.chat_id)), {
      kind: "alerta", flags: ["notify_payments"], customerRef: order?.customer_ref, key: `bloqueio:${taskId}:${Date.now()}`,
      target: { id: taskId, code: order?.code ?? null }, summary: plainText(text),
      params: () => ["etapa bloqueada", `${order?.code ?? "Encomenda"}, «${t.label}» bloqueada por ${actor}: ${fields.block_reason ?? "sem motivo"}`],
    })).map((chat_id) => ({ chat_id }));
    await Promise.all((admins ?? []).map((a) => tgCall("sendMessage", { chat_id: a.chat_id, text, parse_mode: "HTML" })));
  }
  return { ok: true, task: upd as Task };
}
