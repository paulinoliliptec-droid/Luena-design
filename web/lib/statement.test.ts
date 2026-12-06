import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, parseDate, parseStatement } from "./statement.ts";

test("valores em formatos angolanos/portugueses", () => {
  assert.equal(parseAmount("1.234,56"), 1234.56);
  assert.equal(parseAmount("-13 000,00 Kz"), -13000);
  assert.equal(parseAmount("1234.5"), 1234.5);
  assert.equal(parseAmount("(500,00)"), -500);
  assert.equal(parseAmount(""), null);
});
test("datas", () => {
  assert.equal(parseDate("05/12/2026"), "2026-12-05");
  assert.equal(parseDate("2026-12-05 10:00"), "2026-12-05");
  assert.equal(parseDate("5-1-26"), "2026-01-05");
});
test("extracto com Débito/Crédito e linhas de topo", () => {
  const csv = "Extracto BAI;;;;\nConta: 0040...;;;;\nData Mov.;Data Valor;Descritivo;Débito;Crédito;Saldo\n01/12/2026;01/12/2026;TRF RECEBIDA JOAO;;26.000,00;126.000,00\n02/12/2026;02/12/2026;COMPRA TECIDO;15.500,00;;110.500,00\nSaldo final;;;;;\n";
  const r = parseStatement(csv);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.rows.map((x) => [x.date, x.description, x.amount]), [["2026-12-01", "TRF RECEBIDA JOAO", 26000], ["2026-12-02", "COMPRA TECIDO", -15500]]);
  assert.equal(r.skipped, 1);
});
test("extracto com uma coluna de montante e vírgulas", () => {
  const r = parseStatement('Data,Descrição,Montante\n2026-12-03,"Pagamento, cliente X",13000.00\n2026-12-04,Renda,-50000\n');
  assert.deepEqual(r.rows.map((x) => x.amount), [13000, -50000]);
  assert.equal(r.rows[0].description, "Pagamento, cliente X");
});
test("sem cabeçalho reconhecível", () => {
  assert.ok(parseStatement("a;b\n1;2\n").error);
});
