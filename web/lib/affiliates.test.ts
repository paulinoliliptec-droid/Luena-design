// Testes das regras do programa de afiliados (spec Luena C).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  codeInMessage, commissionFor, isPreExisting, isSelfReferral, maskName, mayMessage, newCode, normalizeCode,
  normalizeIban, normalizePhone, parseSettings, validEmail, withinWindow,
} from "./affiliates.ts";

test("afiliados: código LUE com 4 dígitos", () => {
  assert.equal(newCode(() => 7), "LUE-0007");
  assert.equal(normalizeCode("lue 4821"), "LUE-4821");
  assert.equal(normalizeCode("LUE-48211"), null);
});

test("afiliados: código lido da mensagem pré-preenchida", () => {
  assert.equal(codeInMessage("Olá! Vim pela recomendação LUE-4821."), "LUE-4821");
  assert.equal(codeInMessage("olá, vim pelo lue 0042"), "LUE-0042");
  assert.equal(codeInMessage("Olá, quero 20 camisolas"), null);
});

test("afiliados: 1 % antes do desconto (decisão do Garcia)", () => {
  // 375 000 pagos, sem desconto → 3 750 (exemplo da spec)
  assert.deepEqual(commissionFor(375_000, 1), { base_kz: 375_000, amount_kz: 3_750 });
  // Orçamento de 400 000 com 25 000 de desconto, pago 375 000 → base 400 000 → 4 000
  assert.deepEqual(commissionFor(375_000, 1, { total_kz: 375_000, discount_kz: 25_000 }), { base_kz: 400_000, amount_kz: 4_000 });
  // Pagamento parcial (metade) → base proporcional
  assert.deepEqual(commissionFor(187_500, 1, { total_kz: 375_000, discount_kz: 25_000 }), { base_kz: 200_000, amount_kz: 2_000 });
  // Modo «pago» ignora o desconto
  assert.deepEqual(commissionFor(375_000, 1, { total_kz: 375_000, discount_kz: 25_000 }, "pago"), { base_kz: 375_000, amount_kz: 3_750 });
  // Taxa por afiliado
  assert.equal(commissionFor(100_000, 2.5).amount_kz, 2_500);
});

test("afiliados: auto-indicação bloqueada", () => {
  assert.equal(isSelfReferral("+244 923 456 789", "244923456789"), true);
  assert.equal(isSelfReferral("923456789", "244923456780"), false);
  assert.equal(isSelfReferral(null, "244923456789"), false);
});

test("afiliados: cliente que já existia não conta", () => {
  assert.equal(isPreExisting("2026-12-01T10:00:00Z", "2026-12-19T10:00:00Z"), true);
  assert.equal(isPreExisting("2026-12-19T10:03:00Z", "2026-12-19T10:00:00Z"), false); // criado nesta conversa
  assert.equal(isPreExisting("2026-12-19T09:55:00Z", "2026-12-19T10:00:00Z"), false); // margem de 10 min
});

test("afiliados: sem janela por omissão; com janela corta", () => {
  assert.equal(withinWindow("2025-01-01T00:00:00Z", "2026-12-19T00:00:00Z", null), true);
  assert.equal(withinWindow("2026-10-01T00:00:00Z", "2026-12-19T00:00:00Z", 60), false);
});

test("afiliados: privacidade, só primeiro nome e inicial", () => {
  assert.equal(maskName("maria da graça santos"), "Maria S.");
  assert.equal(maskName("Ana"), "Ana");
  assert.equal(maskName(null), "Cliente");
});

test("afiliados: validação do registo", () => {
  assert.equal(normalizePhone("+244 923 456 789"), "244923456789");
  assert.equal(normalizePhone("923456789"), "244923456789");
  assert.equal(normalizePhone("351961767411"), null);
  assert.equal(validEmail(" Ana@Exemplo.ao "), "ana@exemplo.ao");
  assert.equal(validEmail("ana@"), null);
  assert.equal(normalizeIban("AO06 0040 0000 6111 5727 1014 9"), "AO06004000006111572710149");
  assert.equal(normalizeIban("PT50 0000"), null);
});

test("afiliados: definições começam desligadas e sem mínimo inventado", () => {
  const s = parseSettings(undefined);
  assert.equal(s.enabled, false);
  assert.equal(s.rate_pct, 1);
  assert.equal(s.min_payout_kz, null);
  assert.equal(s.attribution_window_days, null);
  assert.equal(s.pay_within_working_days, 5);
});

test("afiliados: nenhuma mensagem fora da lista de testes", () => {
  assert.equal(mayMessage("244923456789", {}), false);
  assert.equal(mayMessage("244923456789", { AFFILIATE_WA_TEST_ALLOWLIST: "923456789" }), true);
  assert.equal(mayMessage("244911111111", { AFFILIATE_WA_TEST_ALLOWLIST: "923456789" }), false);
  assert.equal(mayMessage("244911111111", { AFFILIATE_WA_LIVE: "1" }), true);
});

test("pedido de pagamento: sem mínimo, precisa de saldo, dados e 24 h entre pedidos", async () => {
  const { payoutRequestError } = await import("./affiliates.ts");
  const now = new Date("2026-12-19T12:00:00Z");
  const base = { availableKz: 1500, iban: "AO06000000000000000000000", mcx: null, lastRequestedAt: null, minPayoutKz: null, now };
  assert.equal(payoutRequestError(base), null);
  assert.equal(payoutRequestError({ ...base, availableKz: 1 }), null); // sem valor mínimo
  assert.match(payoutRequestError({ ...base, availableKz: 0 })!, /Ainda não tem/);
  assert.match(payoutRequestError({ ...base, iban: null })!, /IBAN/);
  assert.match(payoutRequestError({ ...base, lastRequestedAt: "2026-12-19T02:00:00Z" })!, /Já pediu/);
  assert.equal(payoutRequestError({ ...base, lastRequestedAt: "2026-12-18T11:00:00Z" }), null);
  assert.match(payoutRequestError({ ...base, minPayoutKz: 5000 })!, /mínimo/);
});
