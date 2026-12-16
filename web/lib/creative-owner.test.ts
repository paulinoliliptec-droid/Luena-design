import { test } from "node:test";
import assert from "node:assert/strict";
import { creativeBelongs } from "./creative-owner.ts";

test("criativo: mesma conversa ou mesmo número do cliente", () => {
  const c = { el_conversation_id: "conv_A", customer_ref: "+244946070970" };
  assert.equal(creativeBelongs(c, "conv_A", null), true);
  // cliente volta numa conversa nova (caso Edgar Pombal, criativo 13)
  assert.equal(creativeBelongs(c, "conv_B", "244946070970"), true);
  assert.equal(creativeBelongs(c, "conv_B", "+244 946 070 970"), true);
  assert.equal(creativeBelongs(c, "conv_B", "946070970"), true);
  // outro número numa conversa diferente: recusado
  assert.equal(creativeBelongs(c, "conv_B", "244900000000"), false);
  assert.equal(creativeBelongs(c, "conv_B", null), false);
  // sem conversa registada ou sem conversa no pedido: aceita (comportamento antigo)
  assert.equal(creativeBelongs({ el_conversation_id: null, customer_ref: null }, "conv_B", null), true);
  assert.equal(creativeBelongs(c, null, null), true);
});
