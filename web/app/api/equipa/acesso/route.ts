import { serviceClient } from "@/lib/staff-auth";
import { findActiveLink } from "@/lib/access-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Público: valida um link de acesso (check) ou define a palavra-passe e gasta o link (set).
export async function POST(req: Request) {
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* vazio */ }
  const link = await findActiveLink(supa, String(body.token ?? ""));
  if (!link) return Response.json({ error: "Link inválido ou já usado." }, { status: 404 });
  if (body.action === "check") return Response.json({ ok: true, email: link.email });

  const pw = String(body.password ?? "");
  if (pw.length < 10 || pw.length > 72) return Response.json({ error: "A palavra-passe deve ter entre 10 e 72 caracteres." }, { status: 400 });
  // Marca primeiro como usado (só um pedido ganha), depois muda a palavra-passe.
  const { data: claimed } = await supa.from("staff_access_links").update({ used_at: new Date().toISOString() }).eq("id", link.id).is("used_at", null).select("id").maybeSingle();
  if (!claimed) return Response.json({ error: "Link inválido ou já usado." }, { status: 404 });
  const { error } = await supa.auth.admin.updateUserById(link.user_id, { password: pw, email_confirm: true });
  if (error) {
    await supa.from("staff_access_links").update({ used_at: null }).eq("id", link.id);
    return Response.json({ error: "Não foi possível guardar. Tente de novo." }, { status: 500 });
  }
  await supa.from("audit_logs").insert({ actor: link.email, action: "staff.access_link_used", target: link.email, details: {} });
  return Response.json({ ok: true, email: link.email });
}
