import { serviceClient } from "@/lib/staff-auth";
import { findActionLink } from "@/lib/ops-channel";
import { runAction, type ActionId } from "@/lib/ops-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ACTIONS = new Set<ActionId>(["tsk_start", "tsk_done", "pay_ok", "pay_no", "ord_val", "ord_rej", "esc_take", "esc_done", "ord_done", "fee"]);

// Formulário da página /equipa/a/<token> (botão do modelo WhatsApp). O token é o que autoriza; a acção só se faz por POST.
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = String(form?.get("token") ?? "");
  const action = String(form?.get("action") ?? "") as ActionId;
  const back = (msg: string, ok: boolean) => Response.redirect(new URL(`/equipa/a/${encodeURIComponent(token)}?${ok ? "ok" : "erro"}=${encodeURIComponent(msg)}`, req.url), 303);
  const supa = serviceClient();
  if (!supa) return new Response("configuração em falta", { status: 503 });
  const link = await findActionLink(supa, token);
  if (!link) return new Response("Link inválido ou expirado.", { status: 404 });
  if (!ACTIONS.has(action)) return back("Acção desconhecida.", false);
  try {
    const r = await runAction(supa, link, action, new URL(req.url).origin, form?.get("fee") ? String(form.get("fee")) : null);
    return back(r.message, r.ok);
  } catch (e) {
    console.error("ops acção:", e instanceof Error ? e.message : e);
    return back("Não foi possível concluir a acção. Tente no portal.", false);
  }
}
