// node --test tests/slip-qty.test.mjs   (quantity typed for a slip, owner 2026-12-26)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { slipQty, slipQtyPath, slipQtyText, withSlipQty } from "../src/lib/slip-qty.ts";
import { slipLines } from "../src/lib/fg-print.ts";
import { wipSlipLines } from "../src/lib/wip-print.ts";

const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("nothing typed is not a quantity; a typed quantity is any number above 0", () => {
  for (const v of [undefined, null, "", "   "]) assert.equal(slipQty(v), undefined);
  assert.equal(slipQty(500), 500);
  assert.equal(slipQty("1000"), 1000);
  assert.equal(slipQty(" 12.5 "), 12.5);
  assert.equal(slipQty(0.125), 0.125);
  assert.equal(slipQty(99999999), 99999999);          // more than any voucher: allowed (owner: any quantity)
  for (const v of [0, "0", -5, "-5", "abc", "1e3", "5,000", "1.2345", 1.2345, 1e8, NaN, Infinity, true, {}, []]) assert.equal(slipQty(v), null, String(v));
});

test("the slip prints it with three decimals, like PACT", () => {
  assert.equal(slipQtyText(500), "500.000");
  assert.equal(slipQtyText(12.5), "12.500");
});

test("only the quantity of the slip values changes; nothing typed changes nothing", () => {
  const v = { fgrn: "FGRN-26-27/9205", product: "Egg Curry", qty: "1500.000", uom: "Pcs" };
  assert.equal(withSlipQty(v, undefined), v);
  assert.equal(withSlipQty(v, null), v);
  assert.deepEqual(withSlipQty(v, 500), { ...v, qty: "500.000" });
  assert.equal(v.qty, "1500.000");                      // the voucher's own values are not written over
});

test("FG slip: the Quantity line shows only the typed quantity, every other line is the same", () => {
  const v = { fgrn: "FGRN-26-27/9205", product: "Egg Curry", batch_alloc: "Batch 1", batch_no: "FN0618/15122601", qty: "1500.000", uom: "Pcs",
    date_time: "26/12/2026 10:00", mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qr: "" };
  const a = slipLines(v).map((l) => l.text), b = slipLines(withSlipQty(v, 500)).map((l) => l.text);
  assert.equal(a.length, b.length);
  const diff = a.map((t, i) => (t === b[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, 1);
  assert.match(a[diff[0]], /^Quantity\s+: 1500\.000$/);
  assert.match(b[diff[0]], /^Quantity\s+: 500\.000$/);
  assert.ok(!b.join("\n").includes("1500"));            // owner: only the typed quantity
});

test("WIP slip: the same, on its own slip", () => {
  const v = { rfp: "RFP-26-27/11134", product: "Chilli Paneer", code: "WP0081", batch_alloc: "Batch 2", lot: "", mfg: "", exp: "", qty: "960.000", uom: "Kg",
    date_time: "26/12/2026 10:00", ref: "DASH-WIP-767" };
  const a = wipSlipLines(v).map((l) => l.text), b = wipSlipLines(withSlipQty(v, 1000)).map((l) => l.text);
  const diff = a.map((t, i) => (t === b[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].includes("1000.000") && !b.join("\n").includes("960"));
});

test("one note file per challan, FG and WIP apart", () => {
  assert.equal(slipQtyPath("fg", 808), "_print/slip-qty/fg-808.json");
  assert.equal(slipQtyPath("wip", 767), "_print/slip-qty/wip-767.json");
});

test("the routes: stickers, checks, queues and PACT values never get the typed quantity", () => {
  const fg = src("src/app/api/fg-print/route.ts"), wip = src("src/app/api/wip-print/route.ts");
  // FG: the data the robot reads keeps PACT's own values and sticker; only `slip` carries the typed quantity
  assert.match(fg, /\.\.\.d\.data, sticker: stickerLayout\(d\.data\.values, s\), slip: slipLines\(withSlipQty\(d\.data\.values, typed\)\)/);
  assert.match(fg, /slipEscPos\(slipLines\(withSlipQty\(d\.data\.values, typed\)\)\)/);     // challan Reprint slip
  assert.match(fg, /queueSlip\(d\.device_id, values\.fgrn, withSlipQty\(values, typed\)/);    // receipt entered by hand
  assert.equal((fg.match(/withSlipQty\(/g) || []).length, 3);
  // WIP: asked after the PACT check, which stays on the voucher's quantity
  assert.match(wip, /const typed = d\.ready \? await readSlipQty\("wip", j\.entry_id\) : null;/);
  assert.equal((wip.match(/withSlipQty\(/g) || []).length, 1);
  // nothing in the slip-quantity code writes a table
  for (const f of ["src/lib/slip-qty.ts", "src/lib/slip-qty-server.ts"]) assert.ok(!/rest\/v1|sb\(/.test(src(f)), f);
  // a bad typed quantity stops Submit before anything is saved
  for (const f of ["src/app/api/fg-inbox/route.ts", "src/app/api/wip-inbox/route.ts"]) {
    const t = src(f);
    assert.ok(t.indexOf("slipQtys.includes(null)") > 0 && t.indexOf("slipQtys.includes(null)") < t.indexOf("await insertEntries(rows)"), f);
  }
});
