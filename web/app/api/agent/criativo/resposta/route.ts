import { serviceClient } from "@/lib/staff-auth";
import { answerCreative } from "@/lib/creatives";
import { toolAuthorized } from "@/lib/tool-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 150;

// Ferramenta do agente «responder_criativo»: o cliente aprovou a proposta ou pediu alterações.
export async function POST(req: Request) {
  if (!toolAuthorized(req)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return Response.json({ ok: false, message: "Resposta registada; a equipa dá seguimento." });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const id = Number(b.pedido_id);
  if (!Number.isSafeInteger(id) || (b.decisao !== "aprovado" && b.decisao !== "alteracoes")) return Response.json({ ok: false, message: "Indica o pedido_id e a decisão (aprovado ou alteracoes)." }, { status: 400 });
  const notes = typeof b.notas === "string" ? b.notas.trim().slice(0, 800) || null : null;
  const conv = typeof b.conversation_id === "string" ? b.conversation_id : null;
  const qn = Number(typeof b.quantidade === "string" ? b.quantidade.replace(/\D/g, "") : b.quantidade);
  const qty = Number.isSafeInteger(qn) && qn > 0 && qn <= 1_000_000 ? qn : null;
  const r = await answerCreative(supa, id, conv, b.decisao === "aprovado", notes, new URL(req.url).origin, qty, typeof b.caller_id === "string" ? b.caller_id : null);
  return Response.json({ ok: r.ok, message: r.message, imagem_url: r.imageUrl ?? null, encomenda: r.orderCode ?? null });
}
