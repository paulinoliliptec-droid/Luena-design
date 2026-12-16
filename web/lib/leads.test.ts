import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLead, hotLimit } from "./leads.ts";

const base = { quantity: null, deadline: null, valueKz: null };

test("leads: passam sempre", () => {
  assert.equal(classifyLead({ ...base, reason: "reclamacao" }).temperature, "quente");
  assert.equal(classifyLead({ ...base, reason: "encomenda_existente" }).temperature, "quente");
  assert.equal(classifyLead({ ...base, reason: "valor_alto" }).temperature, "quente");
  assert.equal(classifyLead({ ...base, urgent: true }).temperature, "quente");
});

test("leads: quente com quantidade e sinal, ou valor acima do limite", () => {
  assert.equal(classifyLead({ ...base, quantity: 30, deadline: "28/12" }).temperature, "quente");
  assert.equal(classifyLead({ ...base, quantity: 5, wantsInvoice: true }).temperature, "quente");
  assert.equal(classifyLead({ ...base, quantity: 5, designApproved: true }).temperature, "quente");
  assert.equal(classifyLead({ ...base, valueKz: 120000 }, 100000).temperature, "quente");
  assert.match(classifyLead({ ...base, quantity: 30, deadline: "28/12" }).why, /30/);
});

test("leads: morno diz o que falta", () => {
  const r = classifyLead({ ...base, quantity: 2 });
  assert.equal(r.temperature, "morno");
  assert.deepEqual(r.missing, ["prazo"]);
  const s = classifyLead({ ...base, deadline: "sábado" });
  assert.equal(s.temperature, "morno");
  assert.deepEqual(s.missing, ["quantidade"]);
  assert.equal(classifyLead({ ...base, quantity: 3, valueKz: 50000 }, 100000).temperature, "morno");
});

test("leads: frio", () => {
  assert.equal(classifyLead(base).temperature, "frio");
  assert.equal(classifyLead({ ...base, quantity: 0 }).temperature, "frio");
  assert.equal(classifyLead({ ...base, quantity: 50, deadline: "x", outOfScope: true }).temperature, "frio");
  assert.equal(classifyLead({ ...base, reason: "pedido_humano" }).temperature, "frio");
});

test("leads: limite por omissão", () => {
  delete process.env.LEAD_HOT_KZ;
  assert.equal(hotLimit(), 100000);
  process.env.LEAD_HOT_KZ = "250000";
  assert.equal(hotLimit(), 250000);
  process.env.LEAD_HOT_KZ = "abc";
  assert.equal(hotLimit(), 100000);
  delete process.env.LEAD_HOT_KZ;
});

import { leadSignalsFromTool } from "./leads.ts";
test("leads: sinais da ferramenta", () => {
  const s = leadSignalsFromTool({ quantidade: "30", prazo: "28/12", valor_estimado_kz: "360.000", sinais: ["desenho_aprovado", "PEDE_PROFORMA"] });
  assert.deepEqual([s.quantity, s.deadline, s.valueKz, s.designApproved, s.wantsInvoice, s.outOfScope], [30, "28/12", 360000, true, true, false]);
  const e = leadSignalsFromTool({ quantidade: 0, prazo: "null", sinais: "fora_ambito" });
  assert.deepEqual([e.quantity, e.deadline, e.outOfScope], [null, null, true]);
  assert.equal(leadSignalsFromTool({}).quantity, null);
});

test("leads: pedido confirmado conta como sinal", () => {
  const r = classifyLead({ quantity: 12, deadline: null, valueKz: 50000, orderConfirmed: true }, 100000);
  assert.equal(r.temperature, "quente");
  assert.match(r.why, /confirmou/);
});

import { warmLeadsText } from "./leads.ts";
test("leads: lista diária", () => {
  assert.equal(warmLeadsText([]), null);
  const t = warmLeadsText([{ id: 4, customer_name: "Ana <x>", customer_ref: "+244900000001", question: "5 uniformes", temperature_reason: "5 un.", created_at: "2026-12-16" }])!;
  assert.match(t, /Leads mornos \(1\)/);
  assert.match(t, /#4 Ana &lt;x&gt;/);
  assert.match(t, /\+244900000001/);
});
