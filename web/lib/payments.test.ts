import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCallback, parseKz, phoneFromCaller, proofCaption, telegramWebhookSecret } from "./payments.ts";

test("valores em Kz em vários formatos", () => {
  assert.equal(parseKz("150.000 Kz"), 150000);
  assert.equal(parseKz("150.000,50"), 150000.5);
  assert.equal(parseKz("150,000"), 150000);
  assert.equal(parseKz("260000"), 260000);
  assert.equal(parseKz(13000), 13000);
  assert.equal(parseKz("1.250.000 AOA"), 1250000);
  assert.equal(parseKz("abc"), null);
  assert.equal(parseKz(-5), null);
  assert.equal(parseKz(""), null);
});

test("telefone do WhatsApp", () => {
  assert.equal(phoneFromCaller("244923456789"), "+244923456789");
  assert.equal(phoneFromCaller("+244 923 456 789"), "+244923456789");
  assert.equal(phoneFromCaller("AO.abcdef"), null); // BSUID não é telefone
  assert.equal(phoneFromCaller(null), null);
});

test("botões do Telegram: só o formato exacto é aceite", () => {
  assert.deepEqual(parseCallback("pay:ok:42"), { action: "ok", id: 42 });
  assert.deepEqual(parseCallback("pay:no:7"), { action: "no", id: 7 });
  assert.equal(parseCallback("pay:ok:42;drop"), null);
  assert.equal(parseCallback("pay:maybe:1"), null);
  assert.equal(parseCallback(undefined), null);
});

test("segredo do webhook é estável e não revela o token", () => {
  const a = telegramWebhookSecret("123:ABC"), b = telegramWebhookSecret("123:ABC");
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.ok(!a.includes("ABC"));
  assert.notEqual(a, telegramWebhookSecret("123:ABD"));
});

test("legenda escapa HTML do cliente e cabe no limite do Telegram", () => {
  const c = proofCaption({ id: 9, customer_name: "<b>Ana</b>", customer_ref: "+244900000000", amount_kz: 260000, reference: "REF1", bank: "BAI", paid_on: "06/12", order_summary: "x".repeat(2000), department: "corte_costura" });
  assert.ok(c.includes("&lt;b&gt;Ana&lt;/b&gt;"));
  assert.ok(c.includes("260.000 Kz"));
  assert.ok(c.includes("Corte e costura"));
  assert.ok(c.length <= 1024);
});

test("IBAN e titular de destino conferem com a conta oficial", async () => {
  const { ibanMatches, holderMatches } = await import("./payments.ts");
  assert.equal(ibanMatches("0040 0000 6111 5727 10149"), true);
  assert.equal(ibanMatches("AO06 0040 0000 6111 5727 1014 9"), true);
  assert.equal(ibanMatches("AO06.0040.0000.6111.5727.10149"), true);
  assert.equal(ibanMatches("0006 0000 1234 5678 90123"), false); // outra conta
  assert.equal(ibanMatches("0040 0000 6111 5727 10148"), false); // um dígito diferente
  assert.equal(ibanMatches("ilegível"), null);
  assert.equal(ibanMatches(null), null);
  assert.equal(holderMatches("LUENA DESIGN"), true);
  assert.equal(holderMatches("Luena Design, Lda"), true);
  assert.equal(holderMatches("Fama Design"), false);
  assert.equal(holderMatches(""), null);
});

test("escaladas: botões e texto do aviso", async () => {
  const { parseEscCallback, escalationText } = await import("./escalations.ts");
  assert.deepEqual(parseEscCallback("esc:take:5"), { action: "take", id: 5 });
  assert.deepEqual(parseEscCallback("esc:done:12"), { action: "done", id: 12 });
  assert.equal(parseEscCallback("esc:drop:1"), null);
  assert.equal(parseEscCallback("pay:ok:1"), null);
  const t = escalationText({ id: 3, customer_name: "<i>Ana</i>", customer_ref: "+244923000000", question: "Fazem bordado em bonés?", reason: "pergunta_complexa", urgency: "urgente", department: "brindes" });
  assert.ok(t.includes("URGENTE"));
  assert.ok(t.includes("+244923000000"));
  assert.ok(t.includes("wa.me/244923000000"));
  assert.ok(t.includes("&lt;i&gt;Ana"));
  assert.ok(t.includes("Brindes"));
});

test("encomendas: código, botões, taxa e textos", async () => {
  const o = await import("./orders.ts");
  for (let i = 0; i < 50; i++) assert.match(o.newOrderCode(), /^LD-[A-HJ-NP-Z2-9]{6}$/);
  assert.deepEqual(o.parseOrderCallback("ord:ready:7"), { action: "ready", id: 7 });
  assert.equal(o.parseOrderCallback("ord:delete:7"), null);
  assert.equal(o.parseFee("5000"), 5000);
  assert.equal(o.parseFee("5.000 Kz"), 5000);
  assert.equal(o.parseFee("5 000"), 5000);
  assert.equal(o.parseFee("cinco mil"), null);
  assert.equal(o.parseFee("-3"), null);
  assert.ok(o.readyDetails({ delivery_method: "levantamento", delivery_address: null, delivery_fee_kz: null }).includes("Clínica do Exército"));
  assert.ok(o.readyDetails({ delivery_method: "domicilio", delivery_address: "Talatona", delivery_fee_kz: 5000 }).includes("5.000 Kz"));
  const link = o.clientWaLink("+244923000000", o.paidMessage({ customer_name: "Ana Silva", code: "LD-ABC234" }, "https://x.app"));
  assert.ok(link?.startsWith("https://wa.me/244923000000?text="));
  assert.ok(decodeURIComponent(link!).includes("https://x.app/encomenda/LD-ABC234"));
  assert.equal(o.clientWaLink("AO.bsuid123", "x"), null);
});

test("catálogo: preço por quantidade e texto para o agente", async () => {
  const c = await import("./catalog.ts");
  const natal = { id: 1, name: "Camisola de Natal", category: "Sublimação", description: null, unit: "unidade", price_kz: 15000, bulk_min_qty: 11, bulk_price_kz: 13000, quote_only: false, agent_notes: null, active: true, sort: 10 };
  assert.equal(c.unitPrice(natal, 10), 15000);
  assert.equal(c.unitPrice(natal, 11), 13000);
  assert.equal(c.unitPrice({ ...natal, quote_only: true }, 50), null);
  assert.ok(c.priceLine(natal).includes("15.000 Kz por unidade"));
  assert.ok(c.priceLine(natal).includes("a partir de 11 unidades: 13.000 Kz"));
  const txt = c.catalogForAgent([natal, { ...natal, id: 2, name: "Bandeiras", quote_only: true, price_kz: null, bulk_min_qty: null, bulk_price_kz: null, sort: 5 }, { ...natal, id: 3, name: "Antigo", active: false }]);
  assert.ok(txt.indexOf("Bandeiras") < txt.indexOf("Camisola"));
  assert.ok(txt.includes("orçamento à medida"));
  assert.ok(!txt.includes("Antigo"));
});

test("criativos: instruções para o Muse e link público", async () => {
  const m = await import("./muse.ts");
  const p = m.buildPrompt("Camisola de Natal em sublimação total", "nome ANA nas costas, vermelho e verde", true, 1);
  assert.ok(p.includes("Camisola de Natal"));
  assert.ok(p.includes("primeira imagem"));
  assert.ok(p.includes("logótipo"));
  assert.ok(p.includes("nome ANA nas costas"));
  assert.ok(!m.buildPrompt("Polo", "bordado", false, 0).includes("primeira imagem"));
  const c = await import("./creatives.ts");
  assert.equal(c.proposalUrl("https://x.app", { public_token: "abc" }, 0), "https://x.app/c/abc/0");
});

test("muse: detecta o formato real da imagem", async () => {
  const m = await import("./muse.ts");
  const ab = (arr: number[]) => new Uint8Array(arr).buffer;
  assert.equal(m.sniffMime(ab([0xff, 0xd8, 0xff, 0xe1])), "image/jpeg");
  assert.equal(m.sniffMime(ab([0x89, 0x50, 0x4e, 0x47])), "image/png");
  assert.equal(m.sniffMime(ab([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])), "image/webp");
});

test("encomenda provisória: botões, resumo e mensagem de pagamento", async () => {
  const o = await import("./orders.ts");
  assert.deepEqual(o.parseOrderCallback("ord:val:12"), { action: "val", id: 12 });
  assert.deepEqual(o.parseOrderCallback("ord:rej:12"), { action: "rej", id: 12 });
  assert.equal(o.validationKeyboard({ id: 5 }).inline_keyboard[0][0].callback_data, "ord:val:5");
  const order = { id: 5, code: "LD-ABC234", customer_name: "Ana <b>", customer_ref: "+244923000000", summary: "Polos · 20 un.", quantity: 20, estimate_kz: 260000 } as any;
  const t = o.provisionalText(order, { product: "Polos", unitPrice: 13000, priceText: "13.000 Kz por unidade", creativeId: 9 });
  assert.ok(t.includes("LD-ABC234") && t.includes("Ana &lt;b&gt;") && t.includes("260.000 Kz") && t.includes("Criativo #9"));
  assert.ok(t.includes("não vai para produção"));
  const m = o.awaitingPaymentMessage(order, "https://x.app");
  assert.ok(m.includes("0040 0000 6111 5727 10149") && m.includes("260.000 Kz") && m.includes("https://x.app/encomenda/LD-ABC234"));
});

test("número do cliente nas conversas iniciadas por um modelo de saída", async () => {
  const { isOwnNumber, phoneFromConversation } = await import("./payments.ts");
  const env = { WHATSAPP_PHONE_NUMBER_ID: "1506694612521525" };
  assert.equal(isOwnNumber("1506694612521525", env), true); // caso real do comprovativo #7 (11/12/2026)
  assert.equal(isOwnNumber("+244 944 692 292", env), true);
  assert.equal(isOwnNumber("+351961767411", env), false);
  assert.equal(isOwnNumber(null, env), false);
  assert.equal(phoneFromConversation({ metadata: { whatsapp: { whatsapp_user_id: "351961767411" } } }), "+351961767411");
  assert.equal(phoneFromConversation({ metadata: { whatsapp: { recipient: { phone: "244923000000" } } } }), "+244923000000");
  assert.equal(phoneFromConversation({}), null);
});

test("escalada de valor alto: motivo existe e destinatários por omissão = Elísio", async () => {
  const { REASONS, highValueChats, HIGH_VALUE_DEFAULT_CHATS } = await import("./escalations.ts");
  assert.ok(REASONS.valor_alto);
  assert.deepEqual(highValueChats(null), HIGH_VALUE_DEFAULT_CHATS);
  assert.deepEqual(highValueChats([]), HIGH_VALUE_DEFAULT_CHATS);
  assert.deepEqual(highValueChats([123, "456", "x"]), [123, 456]);
});
