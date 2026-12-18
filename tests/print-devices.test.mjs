// node --test tests/print-devices.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as D from "../src/lib/print-devices.ts";

test("token, hash and code", () => {
  const t = D.newToken();
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.notEqual(D.newToken(), t);
  assert.equal(D.hashToken(t), D.hashToken(t));
  assert.notEqual(D.hashToken(t), t);
  for (let i = 0; i < 50; i++) assert.match(D.newCode(), /^\d{6}$/);
});

test("device id and name", () => {
  assert.equal(D.deviceIdOf(""), null);
  assert.equal(D.deviceIdOf(undefined), null);
  assert.equal(D.deviceIdOf("3F2504E0-4F89-41D3-9A0C-0305E82C3301"), "3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  assert.equal(D.deviceIdOf("lenovo"), "bad");
  assert.equal(D.deviceIdOf("1;drop"), "bad");
  assert.equal(D.deviceNameOf("  Lenovo laptop "), "Lenovo laptop");
  assert.equal(D.deviceNameOf("x"), null);
  assert.equal(D.deviceNameOf("a\u0007b"), "a b");
});

test("printers: known fields, connected only when true", () => {
  const p = D.cleanPrinters([{ name: "TSC TE244", connected: true, detail: "USB001", junk: 1 }, { name: "TVS", connected: "yes" }, { detail: "no name" }]);
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], { name: "TSC TE244", connected: true, detail: "USB001", maker: "" });
  assert.equal(p[1].connected, false);
  assert.deepEqual(D.cleanPrinters("x"), []);
});

test("pairing code usable once, until it expires", () => {
  const now = Date.parse("2026-12-18T10:00:00Z");
  assert.equal(D.codeUsable({ expires_at: "2026-12-18T10:10:00Z", used_at: null }, now), true);
  assert.equal(D.codeUsable({ expires_at: "2026-12-18T09:59:00Z", used_at: null }, now), false);
  assert.equal(D.codeUsable({ expires_at: "2026-12-18T10:10:00Z", used_at: "2026-12-18T09:00:00Z" }, now), false);
  assert.equal(D.codeUsable(null, now), false);
});

test("jobs handed out: queued, and sending ones not reported for 10 min", () => {
  const now = Date.parse("2026-12-18T10:00:00Z");
  const r = [
    { id: 1, status: "queued", updated_at: "2026-12-18T09:59:00Z" },
    { id: 2, status: "sending", updated_at: "2026-12-18T09:58:00Z" },
    { id: 3, status: "sending", updated_at: "2026-12-18T09:40:00Z" },
    { id: 4, status: "printed", updated_at: "2026-12-18T09:00:00Z" },
  ];
  assert.deepEqual(D.jobsToSend(r, now).map((x) => x.id), [1, 3]);
});
