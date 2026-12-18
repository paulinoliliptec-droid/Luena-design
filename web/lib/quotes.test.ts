import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptDecision, approvalAudience, canTransition, missingFields, nextQuestion, officialDecision, parseQuoteCallback,
  proofReplyTarget, quoteNotifyMode, quoteParams, quoteSendBlock, replyTarget, reportGate, validUntil,
} from "./quotes.ts";
import { heuristicParse, normalizeParsed, parseKzSpoken } from "./quote-parse.ts";

test("orçamento: campos em falta", () => {
  assert.deepEqual(missingFields({}), ["resultado"]);
  assert.deepEqual(missingFields({ resultado: "perdido" }), []);
  assert.deepEqual(missingFields({ resultado: "ganho", product: "x" }), ["quantity", "total_kz"]);
  assert.deepEqual(missingFields({ resultado: "pendente", product: "x", quantity: 3, total_kz: 0 }), []);
});

test("orçamento: quem torna o preço oficial (≥ 1 milhão só o Elísio)", () => {
  assert.equal(officialDecision({ total_kz: 999_999 }, { chat: 1, can_price: true }), "oficial");
  assert.equal(officialDecision({ total_kz: 1_000_000 }, { chat: 1, can_price: true }), "so_elisio");
  assert.equal(officialDecision({ total_kz: 1_000_000 }, { chat: 7390413873, can_price: true }), "oficial");
  assert.equal(officialDecision({ total_kz: 50_000 }, { chat: 1, can_price: false }), "por_aprovar");
  assert.deepEqual(approvalAudience(2_000_000, [{ chat_id: 1, can_price: true }]), [7390413873]);
  assert.deepEqual(approvalAudience(20_000, [{ chat_id: 1, can_price: true }, { chat_id: 2, can_price: false }]), [1]);
});

test("orçamento: transições e decisão do aceite", () => {
  assert.equal(canTransition("aceite", "oficial"), false);
  assert.equal(canTransition("enviado", "aceite"), true);
  assert.equal(canTransition("rascunho", "perdido"), true);
  assert.equal(acceptDecision({ status: "enviado", valid_until: "2026-12-23", order_id: null }, "2026-12-20"), "criar");
  assert.equal(acceptDecision({ status: "enviado", valid_until: "2026-12-23", order_id: 5 }, "2026-12-20"), "ja_aceite");
  assert.equal(acceptDecision({ status: "oficial", valid_until: "2026-12-19", order_id: null }, "2026-12-20"), "expirado");
  assert.equal(acceptDecision({ status: "por_aprovar", valid_until: null, order_id: null }, "2026-12-20"), "indisponivel");
});

test("orçamento: validade de 7 dias contada em Luanda", () => {
  assert.equal(validUntil(new Date("2026-12-16T23:30:00Z")), "2026-12-24");
  assert.equal(validUntil(new Date("2026-12-16T10:00:00Z")), "2026-12-23");
});

test("orçamento: botões e perguntas", () => {
  assert.deepEqual(parseQuoteCallback("quo:res:5:ganho"), { action: "res", id: 5, value: "ganho" });
  assert.deepEqual(parseQuoteCallback("quo:ok:12"), { action: "ok", id: 12 });
  assert.equal(parseQuoteCallback("quo:x:5"), null);
  assert.equal(parseQuoteCallback(42), null);
  assert.equal(nextQuestion({ id: 1, resultado: "ganho", product: "a", quantity: 3 })?.field, "total_kz");
  assert.equal(nextQuestion({ id: 1, resultado: "ganho", product: "a", quantity: 3, total_kz: 10 })?.field, "deadline_text");
  assert.equal(nextQuestion({ id: 1, resultado: "ganho", product: "a", quantity: 3, total_kz: 10 }, ["deadline_text", "next_step"]), null);
  assert.equal(nextQuestion({ id: 1, resultado: "perdido" }), null);
  assert.match(nextQuestion({ id: 9 })!.text, /^Orçamento #9 — resultado/);
});

test("orçamento: a que mensagem o consultor respondeu", () => {
  assert.deepEqual(replyTarget("📞 Cliente precisa de um consultor #12\nCliente: X"), { kind: "escalation", id: 12 });
  assert.deepEqual(replyTarget("Orçamento #7 — total_kz\nPreço?"), { kind: "quote", id: 7, field: "total_kz" });
  assert.deepEqual(replyTarget("🧾 Orçamento #7 (escalada #3)"), { kind: "quote", id: 7 });
  assert.equal(replyTarget("olá"), null);
  assert.equal(reportGate("aberta"), "assumir_primeiro");
  assert.equal(reportGate("resolvida"), "ja_resolvida");
  assert.equal(reportGate("em_contacto"), "ok");
  assert.equal(reportGate(null), "nao_encontrada");
  assert.deepEqual(proofReplyTarget("O cliente aceitou o Orçamento #4 → LD-AB12CD. Se o comprovativo…"), { kind: "order", code: "LD-AB12CD" });
  assert.deepEqual(proofReplyTarget("🧾 Orçamento #4 (escalada #2)"), { kind: "quote", id: 4 });
  assert.equal(proofReplyTarget("x"), null);
});

test("orçamento: parâmetros do modelo e interruptor", () => {
  assert.deepEqual(
    quoteParams({ customer_name: "Edgar Pombal", product: "Camisolas", quantity: 30, total_kz: 360000, deadline_text: null, valid_until: "2026-12-23" }),
    ["Edgar", "Camisolas", "30", "360.000", "a combinar", "23/12/2026"]);
  assert.equal(quoteNotifyMode({}), "off");
  assert.equal(quoteNotifyMode({ WHATSAPP_QUOTE_NOTIFY: "live" }), "live");
  assert.equal(quoteNotifyMode({ WHATSAPP_QUOTE_NOTIFY: "xx" }), "off");
});

test("relato: valores ditos ou escritos de várias formas", () => {
  assert.equal(parseKzSpoken("360 mil"), 360000);
  assert.equal(parseKzSpoken("360.000 Kz"), 360000);
  assert.equal(parseKzSpoken("360000"), 360000);
  assert.equal(parseKzSpoken("1,2 milhões"), 1200000);
  assert.equal(parseKzSpoken("trezentos e sessenta mil"), 360000);
  assert.equal(parseKzSpoken("doze mil e quinhentos"), 12500);
  assert.equal(parseKzSpoken("um milhão e duzentos mil kwanzas"), 1200000);
  assert.equal(parseKzSpoken("abc"), null);
  assert.equal(parseKzSpoken(-5), null);
});

test("relato: normalização do JSON", () => {
  assert.deepEqual(normalizeParsed({ resultado: "Ganho", quantity: "30", total_kz: "360 mil" }), { resultado: "ganho", quantity: 30, total_kz: 360000, unit_kz: 12000 });
  assert.equal(normalizeParsed({ resultado: "talvez" }).resultado, undefined);
  assert.equal(normalizeParsed({ total_kz: -5 }).total_kz, undefined);
  assert.equal(normalizeParsed({ unit_kz: 12000, quantity: 5 }).total_kz, 60000);
  assert.equal(normalizeParsed({ foo: "bar" } as any).hasOwnProperty("foo"), false);
  assert.deepEqual(normalizeParsed(null), {});
});

test("relato: leitura simples sem IA", () => {
  const p = heuristicParse("Falei com o Edgar, 30 camisolas, 360 mil, entrega dia 29, aceitou e paga amanhã");
  assert.equal(p.total_kz, 360000);
  assert.equal(p.quantity, 30);
  assert.equal(p.resultado, "ganho");
  assert.equal(heuristicParse("cliente desistiu").resultado, "perdido");
});

test("quoteSendBlock: não reenvia nem repete falhas", () => {
  assert.equal(quoteSendBlock({ status: "oficial", sent_at: null, wa_result: null }), null);
  assert.equal(quoteSendBlock({ status: "oficial", sent_at: null, wa_result: { ok: false, skipped: "desligado" } }), null);
  assert.equal(quoteSendBlock({ status: "enviado", sent_at: "2026-12-18T10:00:00Z", wa_result: { ok: true } }), "ja_enviado");
  assert.equal(quoteSendBlock({ status: "oficial", sent_at: null, wa_result: { ok: false, error: "Meta 131026" } }), "falha_anterior");
});

test("quoteParams: ordem do modelo aprovado e valor sem Kz", () => {
  const p = quoteParams({ customer_name: "Garcia Monteiro", product: "T-shirt", quantity: 30, total_kz: 360000, deadline_text: "6 dias úteis", valid_until: "2026-12-25" });
  assert.deepEqual(p, ["Garcia", "T-shirt", "30", "360.000", "6 dias úteis", "25/12/2026"]);
});
