import { staffFromRequest } from "@/lib/staff-auth";
import { staffMayAct } from "@/lib/production";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };
const MAX = 10 * 1024 * 1024;

// Fotografia de uma etapa de produção (prova do trabalho feito, defeito, material). Bucket privado «producao».
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req);
  if (ctx instanceof Response) return ctx;
  const { supa, profile, user } = ctx;
  const fd = await req.formData().catch(() => null);
  const taskId = Number(fd?.get("task_id"));
  const file = fd?.get("file");
  if (!Number.isSafeInteger(taskId) || !(file instanceof File)) return Response.json({ error: "Escolha uma fotografia." }, { status: 400 });
  const ext = EXT[file.type];
  if (!ext) return Response.json({ error: "Formato não aceite (use JPG, PNG, WEBP ou HEIC)." }, { status: 415 });
  if (file.size === 0 || file.size > MAX) return Response.json({ error: "A fotografia tem de ter até 10 MB." }, { status: 413 });

  const { data: task } = await supa.from("production_tasks").select("id, order_id, department, photo_paths").eq("id", taskId).maybeSingle();
  if (!task) return Response.json({ error: "Etapa não encontrada." }, { status: 404 });
  const { data: me } = await supa.from("staff_profiles").select("department").eq("user_id", profile.user_id).maybeSingle();
  if (!staffMayAct({ role: profile.role, department: me?.department ?? null }, task.department)) return Response.json({ error: "Esta etapa é de outra secção." }, { status: 403 });
  if ((task.photo_paths ?? []).length >= 20) return Response.json({ error: "Máximo de 20 fotografias por etapa." }, { status: 409 });

  const path = `encomendas/${task.order_id}/etapa-${task.id}-${Date.now()}.${ext}`;
  const up = await supa.storage.from("producao").upload(path, await file.arrayBuffer(), { contentType: file.type, upsert: false });
  if (up.error) return Response.json({ error: "Não foi possível guardar a fotografia." }, { status: 500 });
  const paths = [...(task.photo_paths ?? []), path];
  await supa.from("production_tasks").update({ photo_paths: paths }).eq("id", task.id);
  const actor = `${profile.full_name ?? user.email ?? "equipa"} (portal)`;
  await supa.from("production_task_log").insert({ task_id: task.id, action: "photo", details: { path }, actor });
  return Response.json({ ok: true, count: paths.length });
}
