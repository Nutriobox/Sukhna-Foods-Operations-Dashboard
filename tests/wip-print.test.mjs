// node --test tests/wip-print.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/lib/wip-print.ts";

const NOW = "2026-12-12T08:00:00.000Z";
const row = (o = {}) => ({
  ref: "DASH-WIP-189", entry_id: 189, production_date: "2026-12-12",
  job_name: "CHILLI PANEER MOMOS (32 GMS/500 GMS) 12-12-2026 Batch - 2", batch: 1, qty: 100,
  status: "done", pact_doc: "RFP-26-27/10728", finished_at: "2026-12-12T06:58:30+00:00", note: "saved as RFP-26-27/10728 (desktop robot)", ...o,
});
const slip = (o = {}) => ({ product: "Chilli Paneer Momos (32 Gms/500 Gms) WIP", code: "WP0085", uom: "Pcs", qty: "100", batch_alloc: "Batch 1",
  lot: "WP0085248", mfg: "12/12/2026", exp: "11/12/2027", narration: "Entered by AI - DASH-WIP-189", ...o });

test("settings: printer is a setting; turning on stamps enabled_at once", () => {
  const off = P.cleanWipSettings({}, null, NOW);
  assert.equal(off.settings.enabled, false);
  assert.deepEqual(off.errors, []);
  assert.ok(P.cleanWipSettings({ enabled: true }, off.settings, NOW).errors.length);            // on without a printer
  const on = P.cleanWipSettings({ enabled: true, printer_ip: "192.168.1.119" }, off.settings, NOW);
  assert.deepEqual(on.errors, []);
  assert.equal(on.settings.enabled_at, NOW);
  const again = P.cleanWipSettings({ enabled: true, printer_ip: "192.168.1.119", format: "receipt" }, on.settings, "2026-12-13T00:00:00.000Z");
  assert.equal(again.settings.enabled_at, NOW);                                                  // kept
  assert.equal(again.settings.format, "receipt");
  assert.equal(P.cleanWipSettings(on.settings, null, "2027-01-01T00:00:00.000Z").settings.enabled_at, NOW);   // re-read from storage
  assert.ok(P.cleanWipSettings({ printer_ip: "192.168.1.999" }, null, NOW).errors.length);
  assert.equal(P.cleanWipSettings({ enabled: false, printer: "TSC TE244" }, on.settings, NOW).settings.enabled_at, null);
});

test("posted challan with a matching read-back is ready; values come from PACT + the queue", () => {
  const d = P.buildWipPrintData(row(), slip());
  assert.equal(d.ready, true);
  assert.deepEqual(d.problems, []);
  assert.equal(d.values.rfp, "RFP-26-27/10728");
  assert.equal(d.values.qty, "100.000");
  assert.equal(d.values.lot, "WP0085248");
  assert.equal(d.values.date_time, "12/12/2026 12:28:30");
  assert.equal(P.rfpOf("26-27/10716"), "RFP-26-27/10716");
});

test("never ready: not posted, number unknown, by hand, no read-back, qty / batch / narration differ", () => {
  assert.equal(P.buildWipPrintData(row({ status: "failed", pact_doc: null }), null).posted, false);
  assert.equal(P.buildWipPrintData(row({ pact_doc: null }), slip()).ready, false);
  assert.equal(P.buildWipPrintData(row({ note: "entered by hand RFP-26-27/1" }), slip()).posted, false);
  assert.match(P.buildWipPrintData(row(), null).problems[0], /read-back/);
  assert.match(P.buildWipPrintData(row(), slip({ qty: "7,472" })).problems[0], /quantity differs/);
  assert.match(P.buildWipPrintData(row(), slip({ batch_alloc: "Batch 2" })).problems[0], /batch differs/);
  assert.match(P.buildWipPrintData(row(), slip({ narration: "Entered by AI - DASH-WIP-18" })).problems[0], /narration/);
  assert.equal(P.buildWipPrintData(row({ qty: 10 }), slip({ qty: "10.000000", lot: "", mfg: "", exp: "" })).ready, true);   // no lot: fine
});

test("slip lines: 48 columns, lot dates only with a lot", () => {
  const withLot = P.wipSlipLines(P.buildWipPrintData(row(), slip()).values);
  assert.ok(withLot.every((l) => l.text.length <= P.SLIP_COLS));
  const text = withLot.map((l) => l.text).join("\n");
  for (const t of ["RFP-26-27/10728", "Receipts From Production - WIP", "DASH-WIP-189", "Chilli Paneer Momos", "Batch 1", "WP0085248", "12/12/2026", "11/12/2027", "100.000", "Pcs"]) assert.ok(text.includes(t), t);
  const noLot = P.wipSlipLines(P.buildWipPrintData(row(), slip({ lot: "", mfg: "", exp: "" })).values).map((l) => l.text).join("\n");
  assert.ok(!noLot.includes("Mfg Date"));
});

test("auto print only for robot posts after WIP print was turned on", () => {
  const s = P.cleanWipSettings({ enabled: true, printer_ip: "192.168.1.119" }, P.WIP_DEFAULT_SETTINGS, "2026-12-12T06:00:00.000Z").settings;
  assert.equal(P.autoPrintable(row(), s), true);
  assert.equal(P.autoPrintable(row({ finished_at: "2026-12-12T05:00:00+00:00" }), s), false);   // older
  assert.equal(P.autoPrintable(row({ pact_doc: null }), s), false);
  assert.equal(P.autoPrintable(row({ status: "failed" }), s), false);
  assert.equal(P.autoPrintable(row(), { ...s, enabled: false }), false);
});

test("robot result.json -> read-back (real shape of DASH-WIP-189)", () => {
  const res = { ref: "DASH-WIP-189", mode: "save", writes: ["link info ok", "lot WP0085248 qty 100", "post"],
    item: ["WP0085", "1", "CI", "Chilli", "Paneer", "Momos", "(32", "Gms/5C", "578.469300", "7472", "7,472.000000", "7,472.000000", "Pcs"],
    qty_typed: "100", batch_allocation: "Batch 1", narration: "Entered by AI - DASH-WIP-189",
    lot_window: ["Generate Batch Numbers", "Batch Number", "1", "WP0085248", "12/12/2026", "11/12/2027", "7,472.0000", "Added: Batch Numbers 7,472.0000 of 100.0000 for Chilli Paneer Momos (32 Gms/500 Gms) WIP"] };
  const s = P.slipFromResult(res, row());
  assert.deepEqual(s, { product: "Chilli Paneer Momos (32 Gms/500 Gms) WIP", code: "WP0085", uom: "Pcs", qty: "100", lot: "WP0085248",
    mfg: "12/12/2026", exp: "11/12/2027", batch_alloc: "Batch 1", narration: "Entered by AI - DASH-WIP-189" });
  assert.equal(P.buildWipPrintData(row(), s).ready, true);
  assert.equal(P.slipFromResult({ ...res, writes: ["link info ok"] }, row()), null);              // that run did not post
  assert.equal(P.slipFromResult({ ...res, ref: "DASH-WIP-1" }, row()), null);
  assert.equal(P.slipFromResult({ ...res, mode: "check" }, row()), null);
  const typed = P.slipFromResult({ ...res, lot_dates: { mfg: "12/12/2026", exp: "18/12/2026" } }, row());
  assert.equal(typed.exp, "18/12/2026");                                                         // dates the robot typed win
  const noLot = P.slipFromResult({ ...res, writes: ["link info ok", "post"], lot_window: null }, row());
  assert.equal(noLot.lot, ""); assert.equal(noLot.qty, "100"); assert.equal(noLot.product, "CHILLI PANEER MOMOS (32 GMS/500 GMS)");
});
