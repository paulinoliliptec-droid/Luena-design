import { staffFromRequest } from "@/lib/staff-auth";
import { actOnTask, changeRoute, cleanSteps, cleanTaskPatch, createTasks, currentTask, mayAssign, notifyTask, staffMayAct, updateTask, visibleOrdersFor, type Task } from "@/lib/production";
import { addMovement, parseQty } from "@/lib/costs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Produção por secção. Toda a equipa usa; o servidor filtra por secção (o RLS das tabelas é só admin).
// Funcionários e responsáveis vêem as etapas da sua secção; o admin vê tudo e gere roteiros.

async function deptOf(supa: any, userId: string): Promise<string | null> {
  const { data } = await supa.from("staff_profiles").select("department").eq("user_id", userId).maybeSingle();
  return data?.department ?? null;
}

export async function GET(req: Request) {
  const ctx = await staffFromRequest(req);
  if (ctx instanceof Response) return ctx;
  const { supa, profile } = ctx;
  const isAdmin = profile.role === "admin";
  const dept = await deptOf(supa, profile.user_id);
  const history = new URL(req.url).searchParams.get("history") === "1";

  let oq = supa.from("orders").select("id, code, customer_name, summary, status, due_date, quantity, route_id, created_at, delivery_method").order("created_at", { ascending: false }).limit(150);
  oq = history ? oq.in("status", ["pronta", "entregue"]) : oq.in("status", ["pagamento_validado", "em_producao"]);
  const { data: orders } = await oq;
  const ids = (orders ?? []).map((o) => o.id);
  const { data: tasks } = ids.length ? await supa.from("production_tasks").select("*").in("order_id", ids).order("seq") : { data: [] as Task[] };

  // Fotografias das etapas: URLs assinados válidos por 1 hora (o bucket é privado).
  const allPaths = ((tasks ?? []) as (Task & { photo_paths?: string[] })[]).flatMap((t) => t.photo_paths ?? []);
  const signed = new Map<string, string>();
  if (allPaths.length) {
    const { data: urls } = await supa.storage.from("producao").createSignedUrls(allPaths, 3600);
    for (const u of urls ?? []) if (u.path && u.signedUrl) signed.set(u.path, u.signedUrl);
  }
  for (const t of (tasks ?? []) as (Task & { photo_paths?: string[]; photos?: { path: string; url: string }[] })[]) {
    t.photos = (t.photo_paths ?? []).filter((p) => signed.has(p)).map((p) => ({ path: p, url: signed.get(p)! }));
  }
  const byOrder = new Map<number, Task[]>();
  for (const t of (tasks ?? []) as Task[]) byOrder.set(t.order_id, [...(byOrder.get(t.order_id) ?? []), t]);
  const list = visibleOrdersFor({ role: profile.role, department: dept }, (orders ?? []).map((o) => {
    const ts = byOrder.get(o.id) ?? [];
    const cur = currentTask(ts);
    return { ...o, tasks: ts, current_task_id: cur?.id ?? null };
  }));
  // Para quem não é admin, o resumo do pedido fica; contactos do cliente não são enviados.

  const [{ data: routes }, { data: materials }, { data: staff }] = await Promise.all([
    supa.from("production_routes").select("id, name, steps, is_default, active").order("id"),
    supa.from("materials").select("id, name, unit, category").eq("active", true).order("name"),
    isAdmin || profile.role === "section_lead"
      ? (isAdmin ? supa.from("staff_profiles").select("user_id, full_name, email, department").eq("active", true)
        : supa.from("staff_profiles").select("user_id, full_name, email, department").eq("active", true).eq("department", dept ?? "—"))
      : Promise.resolve({ data: [] }),
  ]);
  return Response.json({ role: profile.role, department: dept, orders: list, routes: routes ?? [], materials: materials ?? [], staff: staff ?? [] });
}

export async function POST(req: Request) {
  const ctx = await staffFromRequest(req);
  if (ctx instanceof Response) return ctx;
  const { supa, profile, user } = ctx;
  const isAdmin = profile.role === "admin";
  const dept = await deptOf(supa, profile.user_id);
  const actor = `${profile.full_name ?? user.email ?? "equipa"} (portal)`;
  const origin = new URL(req.url).origin;
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const bad = (m: string, s = 400) => Response.json({ error: m }, { status: s });

  // Etapas: iniciar / concluir / alterar / registar material
  if (["start", "done", "update", "consume"].includes(b.action)) {
    const taskId = Number(b.task_id);
    if (!Number.isSafeInteger(taskId)) return bad("etapa inválida");
    const { data: t } = await supa.from("production_tasks").select("id, order_id, department, assigned_to").eq("id", taskId).maybeSingle();
    if (!t) return bad("etapa não encontrada", 404);
    if (!staffMayAct({ role: profile.role, department: dept }, t.department)) return bad("Esta etapa é de outra secção.", 403);

    if (b.action === "start" || b.action === "done") {
      const r = await actOnTask(supa, taskId, b.action, actor, origin, user.id);
      return r.ok ? Response.json({ ok: true, next: r.next?.label ?? null, ready: r.orderReady, code: r.code }) : bad(r.reason, 409);
    }
    if (b.action === "update") {
      const patch = cleanTaskPatch(b.patch ?? {});
      if (!patch) return bad("dados inválidos (bloquear exige motivo)");
      // Atribuir responsável: só responsável de secção ou admin (spec §3).
      if ("assigned_to" in patch && !isAdmin && profile.role !== "section_lead") return bad("Só o responsável de secção pode atribuir.", 403);
      if (patch.assigned_to && !isAdmin) {
        const { data: p } = await supa.from("staff_profiles").select("department").eq("user_id", patch.assigned_to).maybeSingle();
        if (!p || !mayAssign({ role: profile.role, department: dept }, p.department)) return bad("Essa pessoa não é da sua secção.", 403);
      }
      const r = await updateTask(supa, taskId, patch, actor);
      return r.ok ? Response.json({ ok: true }) : bad(r.reason, 409);
    }
    // consume
    const qty = parseQty(b.qty);
    const materialId = Number(b.material_id);
    if (!qty || !Number.isSafeInteger(materialId)) return bad("quantidade ou material inválido");
    const r = await addMovement(supa, { material_id: materialId, kind: "consumo", qty, order_id: t.order_id, task_id: taskId, note: typeof b.note === "string" ? b.note.slice(0, 300) : null }, actor);
    return r.ok ? Response.json({ ok: true, stock: r.stock }) : bad(r.reason, 409);
  }

  if (!isAdmin) return bad("Proibido", 403);

  // Admin: trocar roteiro, gerar etapas, quantidade da encomenda, gerir roteiros.
  if (b.action === "route") {
    const r = await changeRoute(supa, Number(b.order_id), Number(b.route_id));
    if (!r.ok) return bad(r.reason, 409);
    await supa.from("audit_logs").insert({ actor, action: "order.route", target: String(b.order_id), details: { route_id: b.route_id } });
    return Response.json({ ok: true });
  }
  if (b.action === "generate") {
    const { data: o } = await supa.from("orders").select("id, created_at, quantity, paid_at, status").eq("id", Number(b.order_id)).maybeSingle();
    if (!o) return bad("encomenda não encontrada", 404);
    if (o.status !== "pagamento_validado" && o.status !== "em_producao") return bad("Só encomendas com pagamento validado entram em produção.", 409);
    const { count } = await supa.from("production_tasks").select("id", { count: "exact", head: true }).eq("order_id", o.id);
    if (count) return bad("A encomenda já tem etapas.", 409);
    const tasks = await createTasks(supa, o as any, b.route_id ? Number(b.route_id) : null);
    const first = currentTask(tasks);
    const notified = first ? await notifyTask(supa, o.id, first) : 0;
    return Response.json({ ok: true, notified });
  }
  if (b.action === "quantity") {
    const q = Number(b.quantity);
    if (!Number.isInteger(q) || q < 1 || q > 1_000_000) return bad("quantidade inválida");
    await supa.from("orders").update({ quantity: q }).eq("id", Number(b.order_id));
    await supa.from("production_tasks").update({ qty_planned: q }).eq("order_id", Number(b.order_id)).is("qty_planned", null);
    await supa.from("audit_logs").insert({ actor, action: "order.quantity", target: String(b.order_id), details: { quantity: q } });
    return Response.json({ ok: true });
  }
  if (b.action === "save_route") {
    const steps = cleanSteps(b.steps);
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
    if (!steps || !name) return bad("roteiro inválido: nome e pelo menos uma etapa");
    const row = { name, steps, active: b.active !== false, updated_by: actor, updated_at: new Date().toISOString() };
    const { error } = b.id ? await supa.from("production_routes").update(row).eq("id", Number(b.id)) : await supa.from("production_routes").insert(row);
    if (error) return bad(/unique|duplicate/i.test(error.message) ? "Já existe um roteiro com esse nome." : "Não foi possível guardar.", 409);
    await supa.from("audit_logs").insert({ actor, action: "route.save", target: name, details: { steps } });
    return Response.json({ ok: true });
  }
  if (b.action === "default_route") {
    const id = Number(b.id);
    await supa.from("production_routes").update({ is_default: false }).eq("is_default", true);
    await supa.from("production_routes").update({ is_default: true, active: true }).eq("id", id);
    await supa.from("audit_logs").insert({ actor, action: "route.default", target: String(id), details: {} });
    return Response.json({ ok: true });
  }
  return bad("acção desconhecida");
}
