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
