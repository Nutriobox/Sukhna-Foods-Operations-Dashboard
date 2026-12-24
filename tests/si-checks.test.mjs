import test from "node:test";
import assert from "node:assert/strict";
const { cleanOff, stampSeen, stampsOn, withSwitches, SI_CHECKS } = await import("../src/lib/siChecks.ts");

const checks = [{ key: "item", status: "pass", label: "Item math", detail: "" }, { key: "buyer", status: "fail", label: "Buyer mismatch", detail: "" }, { key: "totals", status: "pass", label: "Totals", detail: "" }];
const onExcept = (...off) => (k) => !off.includes(k);

test("a switched-off check never fails; the others still do", () => {
  assert.equal(withSwitches(checks, onExcept()).status, "ERROR");
  const v = withSwitches(checks, onExcept("buyer"));
  assert.equal(v.status, "OK");
  assert.deepEqual(v.checks.map((c) => c.status), ["pass", "na", "pass"]);
  assert.match(v.checks[1].label, /Buyer — switched off/);
  assert.equal(withSwitches(checks, onExcept("item")).status, "ERROR");
});
test("a stamp whose check is off counts as found", () => {
  const s = { ok: true, gateNo: true, storeChecked: false, verified: false };
  assert.equal(stampSeen(s, onExcept()).verified, false);
  assert.deepEqual(stampSeen(s, onExcept("storeChecked")), { ok: true, gateNo: true, storeChecked: true, verified: true });
  assert.equal(stampSeen({ gateNo: false, storeChecked: false }, onExcept("gateNo")).storeChecked, false);
  assert.equal(stampsOn(onExcept("gateNo", "storeChecked")), false);
});
test("only known keys are kept", () => {
  assert.deepEqual(cleanOff(["buyer", "nonsense", "buyer", 5]), ["buyer"]);
  assert.deepEqual(cleanOff(null), []);
  assert.equal(new Set(SI_CHECKS.map((c) => c.key)).size, SI_CHECKS.length);
});
