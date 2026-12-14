import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "./observe-whatsapp.ts";
import { opsFailureMessage } from "./ops-channel.ts";
import { TG_IDEMPOTENT, tgCause, tgHarmless } from "./payments.ts";

const since = "2026-12-01T00:00:00Z";

test("observabilidade WhatsApp: equipa conta enviados e lista falhas com motivo", () => {
  const h = summarize([
    { created_at: "2026-12-14T10:09:27Z", template: "luena_ops_comprovativo", status: "pendente", error: "Meta HTTP 401 ao verificar o modelo", number_masked: "+351•••411" },
    { created_at: "2026-12-14T10:46:31Z", template: "luena_ops_comprovativo", status: "enviado", error: null, number_masked: "+351•••411" },
  ], [], since, 30);
  assert.equal(h.equipa.total, 2); assert.equal(h.equipa.enviados, 1); assert.equal(h.equipa.falhas, 1);
  assert.equal(h.falhas[0].motivo, "Meta HTTP 401 ao verificar o modelo");
  assert.equal(h.falhas[0].onde, "equipa");
});

test("observabilidade WhatsApp: clientes — saltados de propósito não são falhas", () => {
  const h = summarize([], [{ code: "LD-1", notifications: [
    { at: "2026-12-14T10:48:27Z", ok: true, kind: "wa_pagamento", state: "enviado", template: "luena_pagamento_confirmado" },
    { at: "2026-12-14T11:00:00Z", ok: false, kind: "wa_pronta", state: null, error: "modelo_inactivo" },
    { at: "2026-12-14T11:05:00Z", ok: false, kind: "wa_etapa:2", state: "falhado", error: "HTTP 400", template: "luena_etapa_concluida" },
    { at: "2026-11-01T00:00:00Z", ok: false, kind: "wa_pronta", state: "falhado", error: "antigo" },
  ] }], since, 30);
  assert.deepEqual(h.clientes, { total: 3, enviados: 1, falhas: 1, saltados: 1 });
  assert.equal(h.falhas.length, 1); assert.equal(h.falhas[0].destino, "encomenda LD-1");
});

test("falha WhatsApp equipa: mensagem agrupável (sem fbtrace)", () => {
  const m = opsFailureMessage("luena_ops_comprovativo", "bloqueado", "Meta HTTP 401 ao verificar o modelo (code 190/463; OAuthException; fbtrace AbC123)");
  assert.equal(m, "luena_ops_comprovativo → bloqueado: Meta HTTP 401 ao verificar o modelo (code 190/463; OAuthException)");
});

test("telegram: só repete métodos idempotentes; «not modified» não é erro; motivo legível", () => {
  assert.ok(TG_IDEMPOTENT.has("editMessageReplyMarkup"));
  assert.ok(!TG_IDEMPOTENT.has("sendMessage"));
  assert.ok(tgHarmless("Bad Request: message is not modified: specified new message content and reply markup are exactly the same"));
  assert.ok(!tgHarmless("Bad Request: chat not found"));
  const e = new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
  assert.equal(tgCause(e), "ECONNRESET read ECONNRESET");
  assert.equal(tgCause(Object.assign(new Error("x"), { name: "TimeoutError" })), "timeout 15 s");
});
