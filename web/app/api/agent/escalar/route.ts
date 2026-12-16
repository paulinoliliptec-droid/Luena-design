import { timingSafeEqual } from "node:crypto";
import { serviceClient } from "@/lib/staff-auth";
import { DEPT_LABEL } from "@/lib/payments";
import { REASONS, registerEscalation } from "@/lib/escalations";

import { agentHoursNote } from "@/lib/off-hours";
import { leadSignalsFromTool } from "@/lib/leads";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Ferramenta do agente «escalar_consultor»: casos que o agente não sabe ou não deve resolver sozinho.
function authorized(req: Request): boolean {
  const secret = process.env.AGENT_TOOL_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("x-luena-tool-secret") ?? "");
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim().slice(0, max) : null);

export async function POST(req: Request) {
  if (!authorized(req)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }

  const question = str(b.questao, 2000);
  if (!question) return Response.json({ ok: false, message: "Falta a questão do cliente: resume o que ele precisa e volta a chamar." }, { status: 400 });
  const conversationId = str(b.conversation_id, 80);
  const reason = str(b.motivo, 40);
  const dept = str(b.seccao, 40);
  try {
    const r = await registerEscalation(supa, {
      conversationId: conversationId && /^[\w-]+$/.test(conversationId) ? conversationId : null,
      callerId: str(b.caller_id, 64),
      customerName: str(b.nome_cliente, 120),
      question,
      reason: reason && REASONS[reason] ? reason : "outro",
      urgency: b.urgencia === "urgente" ? "urgente" : "normal",
      department: dept && DEPT_LABEL[dept] ? dept : null,
      signals: leadSignalsFromTool(b),
    });
    const ask = r.missing.length ? `Antes, pergunta ao cliente ${r.missing.map((m) => (m === "quantidade" ? "quantas peças quer" : "para quando precisa")).join(" e ")}; quando responder, chama escalar_consultor outra vez com esses dados.` : "";
    const message = r.temperature === "quente"
      ? (r.duplicate ? "Este caso já foi passado a um consultor, que vai entrar em contacto em breve."
        : "Caso passado a um consultor da Luena Design. Diz ao cliente que um consultor vai ligar-lhe ou responder por este número em breve, e pergunta se prefere ser contactado por chamada ou por mensagem.")
      : r.temperature === "morno"
        ? `Pedido passado à equipa. ${ask} Diz ao cliente que um consultor vai entrar em contacto por este número; não prometas que é imediato.`
        : `Pedido registado. Responde com simpatia, ajuda no que puderes e diz que a equipa vê o pedido e responde por este número no dia útil seguinte. Não prometas chamada. ${ask}`.trim();
    return Response.json({
      ok: true,
      aviso_horario: await agentHoursNote(supa),
      message,
    });
  } catch (e) {
    console.error("escalar:", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, message: "Não consegui passar o caso agora; diz ao cliente que a equipa vai responder por este número." }, { status: 500 });
  }
}
