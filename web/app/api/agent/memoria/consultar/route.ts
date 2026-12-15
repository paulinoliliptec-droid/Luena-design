import { serviceClient } from "@/lib/staff-auth";
import { toolAuthorized } from "@/lib/tool-auth";
import { resolveCustomerPhone } from "@/lib/payments";
import { loadMemory, memoryAllowed, normalizePhone } from "@/lib/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Ferramenta do agente «consultar_memoria_cliente»: contexto de atendimentos anteriores deste número.
// O número vem SEMPRE de system__caller_id / system__conversation_id (variáveis do sistema), nunca do modelo.
// Nunca devolve erro ao agente: sem dados ou em falha → {encontrado:false}.
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim().slice(0, max) : null);

export async function POST(req: Request) {
  if (!toolAuthorized(req)) return new Response("Não autorizado", { status: 401 });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const conv = str(b.conversation_id, 80);
  const conversationId = conv && /^[\w-]+$/.test(conv) ? conv : null;
  const supa = serviceClient();
  if (!supa) return Response.json({ encontrado: false });
  try {
    const phone = normalizePhone(await resolveCustomerPhone(str(b.caller_id, 64), conversationId));
    if (!phone || !memoryAllowed(phone)) return Response.json({ encontrado: false });
    return Response.json(await loadMemory(supa, phone, conversationId, new URL(req.url).origin));
  } catch (e) {
    console.error("memoria:", e instanceof Error ? e.message : e);
    return Response.json({ encontrado: false });
  }
}
