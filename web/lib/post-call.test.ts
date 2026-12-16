import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptLink, forwardText, parsePickCallback, reportReminderDue, payReminderDue, pendingReportsText } from "./post-call.ts";

test("pós-chamada: link de aceite abre o WhatsApp da Luena com o texto", () => {
  const l = acceptLink(12, "244944692292");
  assert.ok(l.startsWith("https://wa.me/244944692292?text="));
  assert.match(decodeURIComponent(l.split("text=")[1]), /Aceito o orçamento n\.º 12/);
});

test("pós-chamada: mensagem pronta a reencaminhar", () => {
  const t = forwardText({ id: 12, customer_name: "Edgar Pombal", product: "The Runner", quantity: 30, total_kz: 360000, valid_until: "2026-12-23", deadline_text: "28/12" } as any, "244944692292");
  assert.match(t, /Edgar/);
  assert.match(t, /360\.000 Kz/);
  assert.match(t, /23\/12\/2026/);
  assert.match(t, /wa\.me\/244944692292/);
});

test("pós-chamada: botões de escolha do cliente", () => {
  assert.deepEqual(parsePickCallback("pick:rel:5:7"), { kind: "rel", pending: 5, target: 7 });
  assert.deepEqual(parsePickCallback("pick:prf:9:12"), { kind: "prf", pending: 9, target: 12 });
  assert.equal(parsePickCallback("pick:xx:1:2"), null);
  assert.equal(parsePickCallback(null), null);
});

test("pós-chamada: lembrete do relato 3 h depois do «Eu trato»", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const e = { status: "em_contacto", taken_at: "2026-12-17T08:30:00Z", reminded_at: null };
  assert.equal(reportReminderDue(e, now), true);
  assert.equal(reportReminderDue({ ...e, taken_at: "2026-12-17T10:00:00Z" }, now), false);
  assert.equal(reportReminderDue({ ...e, reminded_at: "2026-12-17T10:00:00Z" }, now), false);
  assert.equal(reportReminderDue({ ...e, reminded_at: "2026-12-17T08:00:00Z" }, now), true);
  assert.equal(reportReminderDue({ ...e, status: "resolvida" }, now), false);
});

test("pós-chamada: lembrete do pagamento 2 dias depois do aceite", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const q = { status: "aceite", accepted_at: "2026-12-17T09:00:00Z", pay_reminded_at: null };
  assert.equal(payReminderDue(q, "aguarda_pagamento", now), true);
  assert.equal(payReminderDue(q, "pagamento_validado", now), false);
  assert.equal(payReminderDue({ ...q, accepted_at: "2026-12-18T13:00:00Z" }, "aguarda_pagamento", now), false);
  assert.equal(payReminderDue({ ...q, pay_reminded_at: "2026-12-18T12:00:00Z" }, "aguarda_pagamento", now), false);
});

test("pós-chamada: secção das chamadas por relatar", () => {
  assert.equal(pendingReportsText([]), null);
  const t = pendingReportsText([{ id: 7, customer_name: "Edgar", taken_by: "Ana (Telegram)", taken_at: "2026-12-16T08:00:00Z" }])!;
  assert.match(t, /Chamadas por relatar \(1\)/);
  assert.match(t, /#7 Edgar/);
  assert.match(t, /Ana/);
});
