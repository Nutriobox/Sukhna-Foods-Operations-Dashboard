import test from "node:test";
import assert from "node:assert/strict";
import { shelfLife, expiryFor } from "../src/lib/shelfLife.ts";
const L = (doc_date, mfg_date, exp_date) => ({ doc_date, mfg_date, exp_date });
const own = (n, exp) => Array.from({ length: n }, () => L("2026-09-01", "2026-09-01", exp));
const pack = (n, exp) => Array.from({ length: n }, () => L("2026-12-01", "2026-09-01", exp));

test("usual: booked in on the day made; typed: dates from packs; each only when past purchases agree", () => {
  assert.deepEqual(shelfLife([...own(3, "2026-09-08"), ...pack(4, "2026-11-30"), ...pack(1, "2026-12-30")]), { usual: 7, typed: 90 });
  assert.deepEqual(shelfLife([...own(2, "2026-09-08"), ...pack(2, "2026-11-30")]), {});             // too few
  assert.deepEqual(shelfLife([...pack(3, "2026-11-30"), ...pack(3, "2026-12-30")]), {});             // packs vary
  assert.deepEqual(shelfLife([...own(3, null), ...own(3, "2026-08-01")]), {});                       // no or impossible expiry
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
