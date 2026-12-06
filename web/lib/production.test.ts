import { test } from "node:test";
import assert from "node:assert/strict";
import { addWorkingDays, canAct, cleanSteps, cleanTaskPatch, currentTask, parseTaskCallback, staffMayAct, taskMinutes, tgMayAct } from "./production.ts";

test("prazo em dias úteis salta fins-de-semana e feriados", () => {
  assert.equal(addWorkingDays("2026-12-04", 1), "2026-12-07"); // sexta → segunda
  assert.equal(addWorkingDays("2026-12-07", 6), "2026-12-15");
  assert.equal(addWorkingDays("2026-12-21", 6, new Set(["2026-12-25"])), "2026-12-30");
});

test("roteiro: passos válidos e inválidos", () => {
  assert.deepEqual(cleanSteps([{ label: " Desenho ", department: "operacoes" }, { label: "QC" }]), [{ label: "Desenho", department: "operacoes" }, { label: "QC", department: null }]);
  assert.equal(cleanSteps([]), null);
  assert.equal(cleanSteps([{ label: "", department: "operacoes" }]), null);
  assert.equal(cleanSteps([{ label: "X", department: "inventada" }]), null);
});

const T = (id: number, seq: number, status: "pendente" | "em_curso" | "concluida") => ({ id, seq, status });
test("só a etapa actual avança, por ordem", () => {
  const ts = [T(1, 1, "concluida"), T(2, 2, "pendente"), T(3, 3, "pendente")];
  assert.equal(currentTask(ts)?.id, 2);
  assert.equal(canAct(ts, 2, "start"), true);
  assert.equal(canAct(ts, 3, "start"), false);
  assert.equal(canAct(ts, 2, "done"), true);
  const running = [T(1, 1, "em_curso"), T(2, 2, "pendente")];
  assert.equal(canAct(running, 1, "start"), false);
  assert.equal(canAct(running, 1, "done"), true);
  assert.equal(currentTask([T(1, 1, "concluida")]), null);
});

test("botões do Telegram das etapas", () => {
  assert.deepEqual(parseTaskCallback("tsk:start:12"), { action: "start", id: 12 });
  assert.deepEqual(parseTaskCallback("tsk:done:7"), { action: "done", id: 7 });
  assert.equal(parseTaskCallback("tsk:drop:7"), null);
  assert.equal(parseTaskCallback("ord:prod:7"), null);
});

test("permissões: secção certa, admin, ou sem secção", () => {
  const prod = { status: "approved", notify_payments: false, notify_production: true, department: "corte_costura" };
  assert.equal(tgMayAct(prod, "corte_costura"), true);
  assert.equal(tgMayAct(prod, "impressao_estampagem"), false);
  assert.equal(tgMayAct({ ...prod, department: null }, "impressao_estampagem"), true);
  assert.equal(tgMayAct({ ...prod, notify_production: false }, "corte_costura"), false);
  assert.equal(tgMayAct({ ...prod, notify_production: false, notify_payments: true }, "operacoes"), true);
  assert.equal(tgMayAct({ ...prod, status: "pending" }, "corte_costura"), false);
  assert.equal(staffMayAct({ role: "employee", department: "brindes" }, "brindes"), true);
  assert.equal(staffMayAct({ role: "employee", department: "brindes" }, "operacoes"), false);
  assert.equal(staffMayAct({ role: "admin", department: null }, "operacoes"), true);
});

test("tempo da etapa", () => {
  assert.equal(taskMinutes({ started_at: "2026-12-07T08:00:00Z", finished_at: "2026-12-07T09:30:00Z" }), 90);
  assert.equal(taskMinutes({ started_at: null, finished_at: "2026-12-07T09:30:00Z" }), null);
});

test("alterações à etapa: validação", () => {
  assert.deepEqual(cleanTaskPatch({ qty_done: "40", qty_rejected: 2 }), { qty_done: 40, qty_rejected: 2 });
  assert.equal(cleanTaskPatch({ qty_done: -1 }), null);
  assert.equal(cleanTaskPatch({ qty_done: 1.5 }), null);
  assert.equal(cleanTaskPatch({ blocked: true }), null); // bloquear exige motivo
  assert.deepEqual(cleanTaskPatch({ blocked: true, block_reason: "Falta tinta" }), { blocked: true, block_reason: "Falta tinta" });
  assert.deepEqual(cleanTaskPatch({ blocked: false }), { blocked: false, block_reason: null });
  assert.equal(cleanTaskPatch({ assigned_to: "x" }), null);
  assert.equal(cleanTaskPatch({}), null);
});

test("roteiro pelo produto citado no pedido", async () => {
  const { routeForSummary } = await import("./production.ts");
  const prods = [{ name: "Camisola de Natal", route_id: 1 }, { name: "Camisola de Natal criança", route_id: 2 }, { name: "Caneca", route_id: 3 }];
  assert.equal(routeForSummary("20 x camisola de natal criança, tamanhos 4-8", prods), 2);
  assert.equal(routeForSummary("Canecas personalizadas", prods), 3);
  assert.equal(routeForSummary("bandeiras", prods), null);
  assert.equal(routeForSummary(null, prods), null);
});
