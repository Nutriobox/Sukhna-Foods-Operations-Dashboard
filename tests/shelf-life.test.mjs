import test from "node:test";
import assert from "node:assert/strict";
import { shelfLife, expiryFor } from "../src/lib/shelfLife.ts";
const L = (doc_date, mfg_date, exp_date) => ({ doc_date, mfg_date, exp_date });
const own = (n, exp) => Array.from({ length: n }, () => L("2026-09-01", "2026-09-01", exp));
const pack = (n, exp) => Array.from({ length: n }, () => L("2026-12-01", "2026-09-01", exp));

test("usual: booked in on the day made; typed: dates from packs; each only when past purchases agree", () => {
  assert.deepEqual(shelfLife([...own(3, "2026-09-08"), ...pack(4, "2026-11-30"), ...pack(1, "2026-12-30")]), { usual: 7, typed: 90, seen: [90] });
  assert.deepEqual(shelfLife([...own(2, "2026-09-08"), ...pack(2, "2026-11-30")]), {});             // too few
  assert.deepEqual(shelfLife([...pack(3, "2026-11-30"), ...pack(3, "2026-12-30")]), { seen: [90, 120] });             // packs vary
  assert.deepEqual(shelfLife([...own(3, null), ...own(3, "2026-08-01")]), { received: true });                       // no or impossible expiry
});
test("PACT's standard shelf life is not used for a date from a pack", () => {
  const t = "2026-12-24";
  assert.equal(expiryFor({ usual: 7 }, t, t), "2026-12-31");
  assert.equal(expiryFor({ usual: 7 }, "2026-12-01", t), "");
  assert.equal(expiryFor({ usual: 364, typed: 180 }, "2026-12-01", t), "2027-05-30");
});
test("no history or no manufactured date: blank", () => {
  assert.equal(expiryFor({}, "2026-12-24", "2026-12-24"), "");
  assert.equal(expiryFor(undefined, "2026-12-24", "2026-12-24"), "");
  assert.equal(expiryFor({ usual: 7 }, "", "2026-12-24"), "");
});

test("packaging: the last five entries agree, and all carry the receiving day", () => {
  const L = (d, n) => ({ doc_date: d, mfg_date: d, exp_date: new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10) });
  const bowl = [["2026-12-17", 364], ["2026-12-02", 364], ["2026-11-18", 364], ["2026-11-03", 364], ["2026-10-22", 365], ["2026-08-24", 122], ["2026-08-11", 201]].map(([d, n]) => L(d, n));
  assert.deepEqual(shelfLife(bowl), { usual: 364, received: true });
  assert.deepEqual(shelfLife(bowl.slice(3)), { received: true });   // lengths differ: no expiry is worked out
});
