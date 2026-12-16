import { serviceClient } from "@/lib/staff-auth";
import { toolAuthorized } from "@/lib/tool-auth";
import { resolveCustomerPhone } from "@/lib/payments";
import { normalizePhone } from "@/lib/memory";
import { respondQuote } from "@/lib/quote-apply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Ferramenta do agente «responder_orcamento»: o cliente aceita ou recusa o orçamento aprovado pela equipa.
// Aceite → encomenda directamente a aguardar pagamento (o preço já foi aprovado por um autorizado).
// O número vem SEMPRE de system__caller_id / system__conversation_id, nunca do modelo.
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim().slice(0, max) : null);

export async function POST(req: Request) {
  if (!toolAuthorized(req)) return new Response("Não autorizado", { status: 401 });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const decisao = str(b.decisao, 20)?.toLowerCase();
  if (decisao !== "aceitar" && decisao !== "recusar") return Response.json({ ok: false, message: "decisao tem de ser «aceitar» ou «recusar»." }, { status: 400 });
  const conv = str(b.conversation_id, 80);
  const supa = serviceClient();
  if (!supa) return Response.json({ ok: false, message: "Sistema indisponível: escala para um consultor." }, { status: 503 });
  try {
    const phone = normalizePhone(await resolveCustomerPhone(str(b.caller_id, 64), conv && /^[\w-]+$/.test(conv) ? conv : null));
    if (!phone) return Response.json({ ok: false, estado: "sem_numero", message: "Não identifiquei o número do cliente. Escala para um consultor." });
    return Response.json(await respondQuote(supa, phone, decisao === "aceitar", str(b.motivo, 300), new URL(req.url).origin));
  } catch (e) {
    console.error("orcamento:", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, estado: "erro", message: "Houve um erro a registar. Escala para um consultor (escalar_consultor)." });
  }
}
