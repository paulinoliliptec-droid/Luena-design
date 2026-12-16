import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { emailCustomerText, mapConversation, verifyElevenLabsSignature } from "./conversations.ts";

const secret = "wsec_teste";
const body = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "c1" } });
const sign = (t: number, b = body, s = secret) => `t=${t},v0=${createHmac("sha256", s).update(`${t}.${b}`).digest("hex")}`;

test("assinatura válida é aceite", () => {
  const now = 1_800_000_000;
  assert.equal(verifyElevenLabsSignature(body, sign(now), secret, now), true);
});

test("assinatura errada, corpo alterado, segredo errado ou timestamp antigo são recusados", () => {
  const now = 1_800_000_000;
  assert.equal(verifyElevenLabsSignature(body + " ", sign(now), secret, now), false);
  assert.equal(verifyElevenLabsSignature(body, sign(now, body, "outro"), secret, now), false);
  assert.equal(verifyElevenLabsSignature(body, sign(now - 31 * 60), secret, now), false);
  assert.equal(verifyElevenLabsSignature(body, null, secret, now), false);
  assert.equal(verifyElevenLabsSignature(body, "v0=abc", secret, now), false);
});

test("conversa WhatsApp é mapeada com telefone e dados do pedido", () => {
  const c = mapConversation({
    conversation_id: "conv_1",
    metadata: { start_time_unix_secs: 1_800_000_000, call_duration_secs: 120, whatsapp: { whatsapp_user_id: "244939398301" } },
    transcript: [{ role: "user", message: "Quero 20 camisolas", time_in_call_secs: 0 }, { role: "agent", message: "Claro!", time_in_call_secs: 2 }],
    analysis: {
      transcript_summary: "Cliente quer 20 camisolas.", call_summary_title: "Camisolas Natal",
      data_collection_results: {
        nome_cliente: { value: "Ana" }, produto: { value: "Camisolas sublimação" }, quantidade: { value: 20 },
        valor_estimado_kz: { value: 260000 }, pedido_confirmado: { value: true }, precisa_humano: { value: false },
      },
    },
  })!;
  assert.equal(c.channel, "whatsapp");
  assert.equal(c.customer_phone, "+244939398301");
  assert.equal(c.customer_name, "Ana");
  assert.equal(c.quantity, 20);
  assert.equal(c.estimated_value_kz, 260000);
  assert.equal(c.order_confirmed, true);
  assert.equal(c.transcript.length, 2);
});

test("conversa de email é detectada e o remetente extraído", () => {
  const msg = "[CANAL: EMAIL]\nCaixa: comercial@luenadesign.com\nRemetente: Ana <ana@gmail.com>\nAssunto: x\n<<<\nQuero orçamento\n>>>";
  const c = mapConversation({ conversation_id: "conv_2", transcript: [{ role: "user", message: msg }], analysis: {} })!;
  assert.equal(c.channel, "email");
  assert.equal(c.customer_email, "ana@gmail.com");
  assert.equal(emailCustomerText(msg), "Quero orçamento");
});

test("payload sem conversation_id é ignorado", () => {
  assert.equal(mapConversation({}), null);
});

import { formatAlert, shouldNotify } from "./telegram.ts";

test("aviso Telegram: só para pedido confirmado ou consultor, com HTML escapado", () => {
  const c = mapConversation({
    conversation_id: "conv_3",
    metadata: { whatsapp: { whatsapp_user_id: "244939398301" } },
    transcript: [{ role: "user", message: "Quero falar com alguém" }],
    analysis: { transcript_summary: "Cliente <b>irritado</b>", data_collection_results: { precisa_humano: { value: true }, motivo_humano: { value: "reclamação" } } },
  })!;
  assert.equal(shouldNotify(c), true);
  const t = formatAlert(c, "https://luena-design.vercel.app/equipa/painel");
  assert.ok(t.includes("precisa de consultor"));
  assert.ok(t.includes("&lt;b&gt;irritado&lt;/b&gt;"));
  assert.ok(t.includes("https://wa.me/244939398301"));
  assert.equal(shouldNotify({ transcript: [{ role: "agent", message: "Olá", t: 0 }] }), false);
  const normal = mapConversation({ conversation_id: "conv_4", transcript: [{ role: "user", message: "Bom dia" }], analysis: {} })!;
  assert.equal(shouldNotify(normal), true);
  assert.ok(formatAlert(normal, "https://x").includes("Nova conversa com o agente"));
});

import { alertKind, wantsAlert } from "./telegram.ts";

test("cada destinatário recebe só os tipos de aviso escolhidos", () => {
  const funcionario = { notify_conversations: false, notify_orders: true, notify_handoff: false };
  assert.equal(alertKind({ order_confirmed: true, needs_human: true }), "order");
  assert.equal(alertKind({ order_confirmed: false, needs_human: true }), "handoff");
  assert.equal(alertKind({ order_confirmed: false, needs_human: false }), "conversation");
  assert.equal(wantsAlert(funcionario, "order"), true);
  assert.equal(wantsAlert(funcionario, "handoff"), false);
  assert.equal(wantsAlert(funcionario, "conversation"), false);
});

test("escalada automática: só quando o agente prometeu seguimento e não há escalada", async () => {
  const { needsAutoEscalation } = await import("./conversations.ts");
  const base = { needs_human: true, customer_phone: "+244923000000", channel: "whatsapp", summary: "Cliente quer 50 uniformes de futebol 11." } as any;
  assert.equal(needsAutoEscalation(base, false), true);
  assert.equal(needsAutoEscalation(base, true), false);
  assert.equal(needsAutoEscalation({ ...base, needs_human: false }, false), false);
  assert.equal(needsAutoEscalation({ ...base, customer_phone: null }, false), false);
  assert.equal(needsAutoEscalation({ ...base, channel: "email" }, false), false);
  assert.equal(needsAutoEscalation({ ...base, summary: "O utilizador enviou um código do Instagram." }, false), false);
});
