import { timingSafeEqual } from "node:crypto";
import { serviceClient } from "@/lib/staff-auth";
import { holderMatches, ibanMatches, parseKz, registerProof, DEPT_LABEL } from "@/lib/payments";

import { agentHoursNote } from "@/lib/off-hours";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Ferramenta do agente ElevenLabs «registar_comprovativo»: chamada durante a conversa quando o cliente envia
// o comprovativo no WhatsApp. Autenticada com o cabeçalho X-Luena-Tool-Secret (segredo guardado no ElevenLabs).
function authorized(req: Request): boolean {
  const secret = process.env.AGENT_TOOL_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("x-luena-tool-secret") ?? "");
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export async function POST(req: Request) {
  if (!authorized(req)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });

  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const conversationId = str(b.conversation_id, 80);
  const fileIds = Array.isArray(b.file_ids) ? b.file_ids.filter((x): x is string => typeof x === "string" && /^[\w-]{1,80}$/.test(x)) : [];
  if (!conversationId || !/^[\w-]+$/.test(conversationId)) return Response.json({ ok: false, message: "Falta o identificador da conversa." }, { status: 400 });

  // Sem ficheiro anexado não há comprovativo: o agente pede ao cliente para o enviar (evita avisos falsos).
  if (fileIds.length === 0) {
    return Response.json({ ok: false, message: "Ainda não recebi o ficheiro do comprovativo. Pede ao cliente para enviar a foto ou o PDF da transferência nesta conversa do WhatsApp." });
  }

  // Limite por conversa (evita abuso): no máximo 5 comprovativos.
  const { count } = await supa.from("payment_proofs").select("id", { count: "exact", head: true }).eq("el_conversation_id", conversationId);
  if ((count ?? 0) >= 5) return Response.json({ ok: false, message: "Já recebemos vários comprovativos nesta conversa; um consultor vai rever." });

  const dept = str(b.seccao, 40);
  try {
    const r = await registerProof(supa, {
      conversationId, fileIds,
      callerId: str(b.caller_id, 64),
      customerName: str(b.nome_cliente, 120),
      amount: parseKz(b.valor_kz),
      reference: str(b.referencia, 80),
      bank: str(b.banco, 60),
      paidOn: str(b.data_pagamento, 40),
      orderSummary: str(b.resumo_pedido, 1000),
      department: dept && DEPT_LABEL[dept] ? dept : null,
      destIban: str(b.iban_destino, 60),
      destName: str(b.titular_destino, 120),
      deliveryMethod: b.entrega === "domicilio" ? "domicilio" : b.entrega === "levantamento" ? "levantamento" : null,
      deliveryAddress: b.entrega === "domicilio" ? str(b.morada_entrega, 300) : null,
    }, `${new URL(req.url).origin}/equipa/painel`);
    const wrongDest = ibanMatches(b.iban_destino) === false || holderMatches(b.titular_destino) === false;
    return Response.json({
      ok: true,
      aviso_horario: await agentHoursNote(supa),
      message: wrongDest && !r.duplicate
        ? `Comprovativo registado (n.º ${r.id}), mas o destino não parece ser a conta da Luena Design (BAI, 0040 0000 6111 5727 10149). Avisa o cliente com simpatia que um consultor vai verificar, e repete os dados correctos da conta.`
        : r.duplicate
        ? "Este comprovativo já estava registado. A equipa está a validar."
        : `Comprovativo registado (n.º ${r.id}). A equipa vai confirmar o pagamento e, depois de validado, a produção começa.`,
    });
  } catch (e) {
    console.error("comprovativo:", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, message: "Não consegui registar agora; um consultor vai confirmar manualmente." }, { status: 500 });
  }
}
