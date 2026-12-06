import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, ipHash, isBlocked, TRACK_MAX_FAILS } from "./track-limit.ts";

test("rastreio: hash do IP, IP dos cabeçalhos e bloqueio", () => {
  const h = ipHash("1.2.3.4", "s");
  assert.equal(h.length, 32);
  assert.notEqual(h, ipHash("1.2.3.4", "outro"));
  assert.ok(!h.includes("1.2.3.4"));
  const hdr = (m: Record<string, string>) => ({ get: (n: string) => m[n] ?? null });
  assert.equal(clientIp(hdr({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
  assert.equal(clientIp(hdr({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1" })), "9.9.9.9");
  assert.equal(isBlocked(TRACK_MAX_FAILS - 1), false);
  assert.equal(isBlocked(TRACK_MAX_FAILS), true);
});
