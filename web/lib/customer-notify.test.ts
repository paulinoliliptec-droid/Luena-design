import { test } from "node:test";
import assert from "node:assert/strict";
import { agentContext, isGenericName, isTestCustomer, staffChatsFor, alreadySent, buildParams, firstName, gate, isStopRequest, notifyLine, notifyMode, paramsFor, stageTooSoon, STAGE_MIN_GAP_MS, waState } from "./customer-notify.ts";

const facts = { nome: "Garcia", codigo: "LD-ABC234", link: "https://luena.example/encomenda/LD-ABC234", etapa: "Estampagem", progresso: "3 de 5", entrega: "Pode levantar na Luena Design.", valor: "56.000 Kz" };

test("interruptor: desligado por omissão, só test/live ligam", () => {
  assert.equal(notifyMode({}), "off");
  assert.equal(notifyMode({ WHATSAPP_CLIENT_NOTIFY: "LIVE" }), "live");
  assert.equal(notifyMode({ WHATSAPP_CLIENT_NOTIFY: "test" }), "test");
  assert.equal(notifyMode({ WHATSAPP_CLIENT_NOTIFY: "sim" }), "off");
});

test("modo teste só deixa passar os números da lista", () => {
  const env = { WHATSAPP_CLIENT_NOTIFY: "test", WHATSAPP_TEST_NUMBERS: "+351 961 767 411" };
  assert.deepEqual(gate("+351961767411", env), { ok: true, user: "351961767411" });
  assert.deepEqual(gate("+244923000000", env), { ok: false, reason: "bloqueado_teste" });
  assert.deepEqual(gate("+244923000000", {}), { ok: false, reason: "desligado" });
  assert.deepEqual(gate(null, { WHATSAPP_CLIENT_NOTIFY: "live" }), { ok: false, reason: "cliente sem número WhatsApp" });
  assert.deepEqual(gate("+244923000000", { WHATSAPP_CLIENT_NOTIFY: "live" }), { ok: true, user: "244923000000" });
});

test("parâmetros posicionais pela ordem por omissão", () => {
  assert.deepEqual(paramsFor("ETAPA", facts, {}), ["Garcia", "LD-ABC234", "Estampagem", "3 de 5", facts.link]);
  assert.deepEqual(paramsFor("VALIDADA", facts, {}), ["Garcia", "LD-ABC234", "56.000 Kz"]); // luena_encomenda_validada
  assert.deepEqual(paramsFor("PAGAMENTO", facts, {}), ["Garcia", "56.000 Kz", "LD-ABC234", facts.link]); // luena_pagamento_confirmado
  assert.deepEqual(paramsFor("PRONTA", facts, {}), ["Garcia", "LD-ABC234"]); // luena_encomenda_pronta
  assert.equal(paramsFor("VALIDADA", { ...facts, valor: undefined }, {}), null); // sem valor não envia
});

test("ordem e nomes configuráveis por variável de ambiente", () => {
  assert.deepEqual(paramsFor("PAGAMENTO", facts, { WHATSAPP_TEMPLATE_PAGAMENTO_PARAMS: "codigo, nome" }), ["LD-ABC234", "Garcia"]);
  assert.deepEqual(buildParams("customer_name=nome,order_code=codigo", facts), [{ name: "customer_name", text: "Garcia" }, { name: "order_code", text: "LD-ABC234" }]);
});

test("especificação inválida ou valor em falta → não envia", () => {
  assert.equal(buildParams("nome,inventado", facts), null);
  assert.equal(buildParams("a=nome,codigo", facts), null); // mistura nomeados e posicionais
  assert.equal(buildParams("", facts), null);
  assert.equal(buildParams("nome,etapa", { ...facts, etapa: undefined }), null);
});

test("não repete um aviso já enviado com sucesso", () => {
  const list = [{ kind: "wa_etapa:7", at: "2026-12-11T10:00:00Z", ok: false }, { kind: "wa_pagamento", at: "2026-12-11T09:00:00Z", ok: true }];
  assert.equal(alreadySent(list, "wa_pagamento"), true);
  assert.equal(alreadySent(list, "wa_etapa:7"), false); // falhou: pode tentar quando a etapa for de novo accionada
  assert.equal(alreadySent(null, "wa_pronta"), false);
});

test("etapas seguidas em menos de 2 minutos são agrupadas", () => {
  const now = Date.parse("2026-12-11T10:05:00Z");
  const recent = [{ kind: "wa_etapa:1", at: new Date(now - STAGE_MIN_GAP_MS + 1000).toISOString(), ok: true }];
  const old = [{ kind: "wa_etapa:1", at: new Date(now - STAGE_MIN_GAP_MS - 1000).toISOString(), ok: true }];
  assert.equal(stageTooSoon(recent, now), true);
  assert.equal(stageTooSoon(old, now), false);
  assert.equal(stageTooSoon([{ kind: "wa_pagamento", at: new Date(now).toISOString(), ok: true }], now), false);
});

test("linha para o Telegram da equipa", () => {
  assert.match(notifyLine({ ok: true }), /avisado/);
  assert.equal(notifyLine({ ok: false, skipped: "desligado", error: "desligado" }), "");
  assert.match(notifyLine({ ok: false, error: "HTTP 400" }), /NÃO avisado \(HTTP 400\)/);
  assert.equal(firstName("  Maria  José "), "Maria");
  assert.equal(firstName(null), "cliente");
});

test("o agente recebe sempre o contexto completo", () => {
  for (const m of ["VALIDADA", "PAGAMENTO", "ETAPA", "PRONTA", "ENTREGUE"] as const) {
    const c = agentContext(m, facts);
    for (const k of ["business", "customer_name", "order_code", "stage", "tracking_link", "outbound_reason", "next_step"]) assert.ok(c[k], `${m}: falta ${k}`);
    assert.equal(c.business, "luena");
    assert.equal(c.tracking_link, facts.link);
  }
  assert.match(agentContext("ETAPA", facts).stage, /Estampagem concluída \(3 de 5\)/);
});

test("pedido para parar", () => {
  for (const t of ["PARAR", "Stop", "parar avisos", "Não quero receber mais mensagens", "parem de enviar por favor", "Sair."]) assert.equal(isStopRequest(t), true, t);
  for (const t of ["Quero parar de usar camisolas brancas e passar a azuis, pode ser?", "Para quando fica pronta?", "Olá", "sim"]) assert.equal(isStopRequest(t), false, t);
});

test("estado do aviso a partir da conversa", () => {
  const om = (o: object) => ({ metadata: { whatsapp: { opening_message: o } } });
  assert.equal(waState(om({ sent_at_unix: 1 })), "enviado");
  assert.equal(waState(om({ sent_at_unix: 1, delivered_at_unix: 2 })), "entregue");
  assert.equal(waState(om({ sent_at_unix: 1, delivered_at_unix: 2, read_at_unix: 3 })), "lido");
  assert.equal(waState(om({ sent_at_unix: 1, delivered_at_unix: 2, read_at_unix: 3, replied_at_unix: 4 })), "respondido");
  assert.equal(waState({ status: "failed" }), "falhado");
  assert.equal(waState({}), null);
});

test("modelo inactivo e opt-out não aparecem como erro na equipa", () => {
  assert.equal(notifyLine({ ok: false, skipped: "modelo_inactivo" }), "");
  assert.match(notifyLine({ ok: false, skipped: "opt_out" }), /pediu para não receber/);
});

test("o modelo que pede pagamento só serve antes de pagar", () => {
  assert.match(agentContext("VALIDADA", facts).stage, /aguardar pagamento/);
  assert.match(agentContext("VALIDADA", facts).next_step, /dados de pagamento/);
  assert.doesNotMatch(agentContext("PAGAMENTO", facts).next_step, /dados de pagamento/);
});

test("nome genérico não serve para tratar o cliente", () => {
  for (const n of ["Cliente", "Cliente Teste Lda", "", null, "Sr.", "teste"]) assert.equal(isGenericName(n), true, String(n));
  for (const n of ["Garcia", "Maria José", "Tota Lda"]) assert.equal(isGenericName(n), false, n);
});

test("avisos do Telegram de clientes de teste só vão para os chats de teste", () => {
  const env = { WHATSAPP_TEST_NUMBERS: "351961767411", TELEGRAM_TEST_CHAT_IDS: "7295001539" };
  assert.equal(isTestCustomer("+351961767411", env), true);
  assert.deepEqual(staffChatsFor("+351961767411", [1196366816, 7390413873], env), [7295001539]);
  assert.deepEqual(staffChatsFor("+244923000000", [1196366816, 7390413873], env), [1196366816, 7390413873]);
  assert.deepEqual(staffChatsFor("+351961767411", [1196366816], { WHATSAPP_TEST_NUMBERS: "351961767411" }), [1196366816]); // sem chats de teste definidos, mantém
});
