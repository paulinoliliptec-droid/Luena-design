import { test } from "node:test";
import assert from "node:assert/strict";
import { mayDo, PROOF_URL_TTL_S, proofFileKinds } from "./ops-actions.ts";

const who = (o: Partial<{ status: string; notify_payments: boolean; notify_production: boolean; notify_handoff: boolean; notify_orders: boolean; department: string | null }>) =>
  ({ name: "X", status: "approved", notify_payments: false, notify_production: false, notify_handoff: false, notify_orders: false, department: null, ...o });

test("acções do link: etapas só para a produção da secção (ou administração)", () => {
  assert.equal(mayDo("tsk_done", who({ notify_production: true, department: "corte_costura" }), "corte_costura"), true);
  assert.equal(mayDo("tsk_done", who({ notify_production: true, department: "corte_costura" }), "impressao_estampagem"), false);
  assert.equal(mayDo("tsk_start", who({ notify_payments: true }), "impressao_estampagem"), true);
});

test("acções do link: pagamentos, validação, entregue e taxa só para quem valida pagamentos", () => {
  for (const a of ["pay_ok", "pay_no", "ord_val", "ord_rej", "ord_done", "fee"] as const) {
    assert.equal(mayDo(a, who({ notify_payments: true }), null), true);
    assert.equal(mayDo(a, who({ notify_production: true, notify_handoff: true }), null), false);
  }
});

test("acções do link: escaladas só para consultores", () => {
  assert.equal(mayDo("esc_take", who({ notify_handoff: true }), null), true);
  assert.equal(mayDo("esc_take", who({ notify_payments: true }), null), false);
});

test("acções do link: pessoa desligada ou sem registo não faz nada", () => {
  assert.equal(mayDo("pay_ok", who({ status: "blocked", notify_payments: true }), null), false);
  assert.equal(mayDo("pay_ok", null, null), false);
});

test("comprovativo na página da acção: links de 24 h e só caminhos seguros", () => {
  assert.equal(PROOF_URL_TTL_S, 86400);
  assert.deepEqual(proofFileKinds(["11/a.jpg", "11/b.PDF", "../x.jpg", "/etc/x", 3, ""]), [{ path: "11/a.jpg", pdf: false }, { path: "11/b.PDF", pdf: true }]);
  assert.deepEqual(proofFileKinds(null), []);
});
