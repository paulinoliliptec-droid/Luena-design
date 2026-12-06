import { staffFromRequest } from "@/lib/staff-auth";
import { createAccessLink } from "@/lib/access-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLES = ["admin", "section_lead", "employee"];
const DEPTS = ["administracao", "operacoes", "brindes", "impressao_estampagem", "corte_costura"];

// Acções do admin sobre a equipa que precisam da chave de serviço (criar contas).
export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const { supa, user } = ctx;

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vazio */ }

  if (body.action === "invite") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const full_name = String(body.full_name ?? "").trim().slice(0, 120);
    const role = ROLES.includes(String(body.role)) ? String(body.role) : "employee";
    const department = DEPTS.includes(String(body.department)) ? String(body.department) : null;
    const job_title = String(body.job_title ?? "").trim().slice(0, 80) || null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !full_name) return Response.json({ error: "Nome e email válidos são obrigatórios." }, { status: 400 });

    const redirectTo = `${new URL(req.url).origin}/equipa/definir`;
    let userId: string | null = null;
    const inv = await supa.auth.admin.inviteUserByEmail(email, { redirectTo, data: { full_name } });
    if (inv.data.user) userId = inv.data.user.id;
    else {
      // Conta já existente: procura-a e envia um link de acesso normal.
      for (let page = 1; page <= 10 && !userId; page++) {
        const { data } = await supa.auth.admin.listUsers({ page, perPage: 200 });
        const found = data.users.find((u) => u.email?.toLowerCase() === email);
        if (found) userId = found.id;
        if (data.users.length < 200) break;
      }
      if (!userId) return Response.json({ error: "Não foi possível criar a conta." }, { status: 500 });
      await supa.auth.resetPasswordForEmail(email, { redirectTo });
    }

    const { data: existing } = await supa.from("staff_profiles").select("user_id").eq("user_id", userId).maybeSingle();
    if (existing) return Response.json({ error: "Esta pessoa já faz parte da equipa." }, { status: 409 });
    const { error } = await supa.from("staff_profiles").insert({
      user_id: userId, email, full_name, role, department, job_title, active: true,
      hired_on: new Date().toISOString().slice(0, 10),
    });
    if (error) return Response.json({ error: "Conta criada, mas falhou o perfil." }, { status: 500 });
    await supa.from("audit_logs").insert({ actor: user.email ?? user.id, action: "staff.invite", target: email, details: { role, department } });
    return Response.json({ ok: true, user_id: userId });
  }

  if (body.action === "access_link") {
    const { data: p } = await supa.from("staff_profiles").select("user_id, email").eq("user_id", String(body.user_id ?? "")).maybeSingle();
    if (!p?.email) return Response.json({ error: "Funcionário não encontrado." }, { status: 404 });
    const url = await createAccessLink(supa, p.user_id, p.email, user.email ?? user.id, new URL(req.url).origin);
    await supa.from("audit_logs").insert({ actor: user.email ?? user.id, action: "staff.access_link", target: p.email, details: {} });
    return Response.json({ ok: true, url });
  }

  return Response.json({ error: "acção desconhecida" }, { status: 400 });
}
