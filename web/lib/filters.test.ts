import { test } from "node:test";
import assert from "node:assert/strict";
import { replySubject, skipReason, stripQuoted, threadKey } from "./filters.ts";

const base = { ownDomain: "luenadesign.com", allowlist: [] as string[] };
const msg = (from: string, headers: Record<string, string> = {}, body = "Quero 20 camisolas") => ({
  fromAddress: from,
  headers: new Map(Object.entries(headers)),
  bodyText: body,
});

test("cliente normal é respondido", () => {
  assert.equal(skipReason(msg("cliente@gmail.com"), base), null);
});

test("emails da própria empresa não são respondidos (evita loops)", () => {
  assert.equal(skipReason(msg("geral@luenadesign.com"), base), "own_domain");
});

test("remetentes automáticos, respostas automáticas, listas e devoluções são ignorados", () => {
  assert.equal(skipReason(msg("no-reply@banco.ao"), base), "automated_sender");
  assert.equal(skipReason(msg("ana@empresa.ao", { "auto-submitted": "auto-replied" }), base), "auto_reply");
  assert.equal(skipReason(msg("ana@empresa.ao", { "list-unsubscribe": "<mailto:x>" }), base), "mailing_list");
  assert.equal(skipReason(msg("ana@empresa.ao", { precedence: "bulk" }), base), "mailing_list");
  assert.equal(skipReason(msg("ana@empresa.ao", { "content-type": "multipart/report; report-type=delivery-status" }), base), "bounce");
});

test("auto-submitted: no é um email normal", () => {
  assert.equal(skipReason(msg("ana@empresa.ao", { "auto-submitted": "no" }), base), null);
});

test("lista de teste restringe remetentes", () => {
  const opts = { ...base, allowlist: ["teste@gmail.com"] };
  assert.equal(skipReason(msg("outro@gmail.com"), opts), "not_in_allowlist");
  assert.equal(skipReason(msg("Teste@Gmail.com"), opts), null);
});

test("corpo só com citação conta como vazio", () => {
  assert.equal(skipReason(msg("ana@empresa.ao", {}, "> texto antigo\n> mais"), base), "empty_body");
});

test("stripQuoted remove a parte citada", () => {
  const body = "Sim, confirmo 20 unidades.\n\nEm sex., 5 de dez. de 2026, Luena escreveu:\n> Pode confirmar?";
  assert.equal(stripQuoted(body), "Sim, confirmo 20 unidades.");
  assert.equal(stripQuoted("Olá\n-- \nAssinatura"), "Olá");
});

test("assunto de resposta", () => {
  assert.equal(replySubject("Orçamento camisolas"), "Re: Orçamento camisolas");
  assert.equal(replySubject("RE: Orçamento"), "RE: Orçamento");
  assert.equal(replySubject(""), "Re: O seu pedido à Luena Design");
});

test("chave do fio", () => {
  assert.equal(threadKey("<c@x>", "<b@x>", "<a@x> <b@x>"), "<a@x>");
  assert.equal(threadKey("<c@x>", "<b@x>", undefined), "<b@x>");
  assert.equal(threadKey("<c@x>"), "<c@x>");
});
