import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMemory, isNoise, memoryAllowed, normalizePhone, sanitize, type MemoryInput } from "./memory.ts";
import { toolAuthorized } from "./tool-auth.ts";

const base: MemoryInput = { conversations: [], order: null, creative: null, escalation: null, crmName: null, optedOut: false, origin: "https://x.test" };

test("memória: número sem histórico → encontrado:false", () => {
  assert.deepEqual(buildMemory(base), { encontrado: false });
});

test("memória: telefone em formatos diferentes normaliza igual", () => {
  const want = "+244939398301";
  for (const v of ["+244939398301", "244939398301", "+244 939 398 301", "00244939398301", "939398301", "939-398-301"]) assert.equal(normalizePhone(v), want, v);
  assert.equal(normalizePhone("+351 961 767 411"), "+351961767411");
  assert.equal(normalizePhone("123"), null);
  assert.equal(normalizePhone(null), null);
});

test("memória: com resumo de conversa e proposta em aberto (round-trip dos dados)", () => {
  const m = buildMemory({
    ...base,
    conversations: [{ el_conversation_id: "c1", started_at: "2026-12-14T10:00:00Z", summary: "Cliente quer 12 regatas The Runner amarelas para o clube Kilamba Runners.", customer_name: "João" }],
    creative: { id: 7, status: "gerado", product_name: "The Runner — Jersey", brief: "MODELO: regata sem mangas. Amarela.", customer_name: "João Pessoa", created_at: "2026-12-14T10:05:00Z", el_conversation_id: "c1" },
  });
  assert.equal(m.encontrado, true);
  if (!m.encontrado) return;
  assert.equal(m.nome, "João Pessoa");
  assert.equal(m.estado, "proposta_enviada");
  assert.equal(m.pedido_id, 7);
  assert.match(m.resumo, /Kilamba Runners/);
  assert.match(m.resumo, /Proposta visual n\.º 7/);
  assert.equal(m.atualizado_em, "2026-12-14T10:05:00Z");
});

test("memória: o estado da encomenda é o actual e tem link; proposta aprovada fica de fora", () => {
  const m = buildMemory({
    ...base,
    order: { code: "LD-ABC123", status: "aguarda_pagamento", summary: "12 regatas", quantity: 12, estimate_kz: 144000, customer_name: "Ana", updated_at: "2026-12-15T09:00:00Z", created_at: "2026-12-14T11:00:00Z" },
    creative: { id: 7, status: "aprovado", product_name: "The Runner — Jersey", brief: null, customer_name: "Ana", created_at: "2026-12-14T10:05:00Z", el_conversation_id: null },
  });
  assert.equal(m.encontrado, true);
  if (!m.encontrado) return;
  assert.equal(m.estado, "aguarda_pagamento");
  assert.equal(m.encomenda_codigo, "LD-ABC123");
  assert.equal(m.encomenda_link, "https://x.test/encomenda/LD-ABC123");
  assert.equal(m.pedido_id, null);
  assert.doesNotMatch(m.resumo, /Proposta visual/);
});

test("memória: encomenda entregue/cancelada e escalada resolvida não contam", () => {
  const m = buildMemory({
    ...base,
    order: { code: "LD-OLD001", status: "entregue", summary: null, quantity: null, estimate_kz: null, customer_name: null, updated_at: null, created_at: "2026-12-01T00:00:00Z" },
    escalation: { reason: "outro", question: "x", status: "resolvida", created_at: "2026-12-02T00:00:00Z", customer_name: null },
  });
  assert.deepEqual(m, { encontrado: false });
});

test("memória: códigos automáticos (Instagram) são ignorados", () => {
  assert.equal(isNoise("O usuário forneceu um código do Instagram."), true);
  const m = buildMemory({ ...base, conversations: [{ el_conversation_id: "c", started_at: "2026-12-15T00:00:00Z", summary: "O usuário forneceu um código do Instagram.", customer_name: null }] });
  assert.deepEqual(m, { encontrado: false });
});

test("memória: dados bancários e códigos nunca voltam ao agente", () => {
  const s = sanitize("Pagou para AO06 0040 0000 6111 5727 1014 9 e o código de verificação 483920 chegou.");
  assert.doesNotMatch(s, /6111|483920/);
  assert.match(s, /\[dados bancários\]/);
  assert.match(s, /\[código\]/);
  assert.doesNotMatch(sanitize("0040 0000 6111 5727 10149"), /\d{4}/);
});

test("memória: escalada em aberto e pedido de não contacto aparecem", () => {
  const m = buildMemory({ ...base, optedOut: true, escalation: { reason: "outro", question: "Quer falar com o Elísio", status: "aberta", created_at: "2026-12-15T08:00:00Z", customer_name: "Rui" } });
  assert.equal(m.encontrado, true);
  if (!m.encontrado) return;
  assert.equal(m.consultor_em_aberto, true);
  assert.equal(m.pediu_para_nao_ser_contactado, true);
  assert.equal(m.nome, "Rui");
});

test("memória: header secreto errado ou em falta → não autorizado", () => {
  const prev = process.env.AGENT_TOOL_SECRET;
  process.env.AGENT_TOOL_SECRET = "segredo-certo";
  try {
    const req = (h?: string) => new Request("https://x.test/api/agent/memoria/consultar", { method: "POST", headers: h ? { "x-luena-tool-secret": h } : {} });
    assert.equal(toolAuthorized(req("errado")), false);
    assert.equal(toolAuthorized(req()), false);
    assert.equal(toolAuthorized(req("segredo-certo")), true);
  } finally {
    if (prev === undefined) delete process.env.AGENT_TOOL_SECRET; else process.env.AGENT_TOOL_SECRET = prev;
  }
});

test("memória: só números de teste até MEMORIA_CLIENTE=live", () => {
  const env = { WHATSAPP_TEST_NUMBERS: "351961767411" };
  assert.equal(memoryAllowed("+351961767411", env), true);
  assert.equal(memoryAllowed("+244939398301", env), false);
  assert.equal(memoryAllowed("+244939398301", { ...env, MEMORIA_CLIENTE: "live" }), true);
});

test("memória: orçamento aprovado pela equipa aparece e expira", () => {
  const quote = { id: 3, status: "oficial", product: "Abadás", quantity: 50, total_kz: 250000, deadline_text: "25/12", valid_until: "2026-12-23" };
  const m = buildMemory({ ...base, quote, today: "2026-12-20" });
  assert.equal(m.encontrado, true);
  if (!m.encontrado) return;
  assert.equal(m.orcamento?.valor_total, "250.000 Kz");
  assert.equal(m.orcamento?.estado, "oficial");
  assert.equal(m.orcamento?.valido_ate, "23/12/2026");
  assert.match(m.resumo, /Orçamento aprovado pela equipa \(n\.º 3\)/);
  assert.deepEqual(buildMemory({ ...base, quote, today: "2026-12-24" }), { encontrado: false });
  assert.deepEqual(buildMemory({ ...base, quote: { ...quote, status: "aceite" }, today: "2026-12-20" }), { encontrado: false });
});
