import { serviceClient } from "@/lib/staff-auth";
import { createCreative } from "@/lib/creatives";
import { toolAuthorized } from "@/lib/tool-auth";

import { agentHoursNote } from "@/lib/off-hours";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 150;

// Ferramenta do agente «pedir_criativo»: gera a proposta visual com o Muse; se falhar, regista e avisa a equipa.
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim().slice(0, max) : null);

export async function POST(req: Request) {
  if (!toolAuthorized(req)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return Response.json({ ok: false, message: "Pedido registado. A equipa vai preparar a proposta e enviá-la em breve." });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const brief = str(b.descricao, 1500);
  if (!brief) return Response.json({ ok: false, message: "Falta a descrição do que o cliente quer (cores, texto, posição, nomes/números)." }, { status: 400 });
  const conv = str(b.conversation_id, 80);
  try {
    const r = await createCreative(supa, {
      conversationId: conv && /^[\w-]+$/.test(conv) ? conv : null,
      fileIds: Array.isArray(b.file_ids) ? b.file_ids.filter((x): x is string => typeof x === "string" && /^[\w-]{1,80}$/.test(x)) : [],
      callerId: str(b.caller_id, 64), customerName: str(b.nome_cliente, 120), product: str(b.produto, 120), brief,
    }, new URL(req.url).origin);
    const aviso_horario = await agentHoursNote(supa);
    return Response.json(r.generated
      ? { ok: true, aviso_horario, pedido_id: r.id, imagem_url: r.imageUrl, message: `Proposta pronta (pedido ${r.id}). Envia a imagem ao cliente (imagem_url) e pergunta se aprova ou se quer alterações. Diz que é uma proposta visual e que a equipa prepara o ficheiro final.` }
      : { ok: true, aviso_horario, pedido_id: r.id, imagem_url: null, message: `Pedido de criativo registado (n.º ${r.id}). Diz ao cliente apenas que o pedido foi registado e que a equipa vai preparar a proposta e enviá-la em breve.` });
  } catch (e) {
    console.error("criativo:", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, message: "Pedido registado. A equipa vai preparar a proposta e enviá-la em breve." });
  }
}
