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

test("robot result.json -> read-back (real log of DASH-WIP-189)", () => {
  const log = [
    "06:54:43 PACT job code A003862",
    "06:55:07 rows by stage: {\"Stage 1\": [[\"WP0085\", \"1\", \"CI\", \"Chilli\", \"Paneer\", \"Momos\", \"(32\", \"Gms/5C\", \"578.469300\", \"7472\", \"7,472.000000\", \"7,472.000000\", \"Pcs\"]]}",
    "06:55:29 Batch Allocation = Batch 1",
    "06:55:36 Narration typed, box shows 'Entered by AI - DASH-WIP-189'",
    "06:55:36 lot dates: Mfg 12/12/2026, Expiry 18/12/2026 (+6 days)",
    "06:55:39 Qty typed: 100",
    "06:55:42 PACT pop-up after Qty: Generate Batch Numbers | Save Close | @Add Batch | Batch Number | Manufactu... | Expiry Date | Quantity | 1 | WP0085248 | 12/12/2026 | 11/12/2027 | 7,472.0000 | 0.00 | 2 | 3 | Added: Batch Numbers 7,472.0000 of 100.0000 for Chilli Paneer Momos (32 Gms/500 Gms) WIP",
    "06:55:43 lot window already lists ['WP0085248']: using the latest, WP0085248 ((7472.0, 100.0))",
  ];
  const res = { ref: "DASH-WIP-189", mode: "save", writes: ["link info ok", "lot WP0085248 qty 100", "post"], log };
  const s = P.slipFromResult(res, row());
  assert.deepEqual(s, { product: "Chilli Paneer Momos (32 Gms/500 Gms) WIP", code: "WP0085", uom: "Pcs", qty: "100", lot: "WP0085248",
    mfg: "12/12/2026", exp: "11/12/2027", batch_alloc: "Batch 1", narration: "Entered by AI - DASH-WIP-189" });   // reused lot keeps PACT's dates
  assert.equal(P.buildWipPrintData(row(), s).ready, true);
  assert.equal(P.slipFromResult({ ...res, writes: ["link info ok"] }, row()), null);              // that run did not post
  assert.equal(P.slipFromResult({ ...res, ref: "DASH-WIP-1" }, row()), null);
  assert.equal(P.slipFromResult({ ...res, mode: "check" }, row()), null);
  const fresh = P.slipFromResult({ ...res, log: log.slice(0, 6).concat("06:55:42 PACT pop-up after Qty: Generate Batch Numbers | Save Close") }, row());
  assert.equal(fresh.mfg, "12/12/2026"); assert.equal(fresh.exp, "18/12/2026");                  // new lot: the dates the robot typed
  assert.equal(fresh.product, "CHILLI PANEER MOMOS (32 GMS/500 GMS)");                           // no PACT name in the log: job name
  const noLot = P.slipFromResult({ ...res, writes: ["link info ok", "post"] }, row());
  assert.equal(noLot.lot, ""); assert.equal(noLot.mfg, ""); assert.equal(noLot.qty, "100");
  const cut = P.slipFromResult({ ...res, log: [log[6].replace("Generate", "G".repeat(600))] }, row());
  assert.equal(cut.product, "CHILLI PANEER MOMOS (32 GMS/500 GMS)");                             // cut log line is not trusted for the name
});

test("each slip prints on its own screen (owner 2026-12-25)", () => {
  const t = Date.parse("2026-12-25T06:00:00Z"), tvs = { name: "TVS RP 3230", maker: "TVS", connected: true };
  const d = (o = {}) => ({ id: "x", name: "Cold Section", active: true, last_seen: "2026-12-25T05:59:30Z", printers: [tvs], ...o });
  assert.equal(P.slipScreenProblem("x", d(), t), "");
  assert.match(P.slipScreenProblem(null, null, t), /not entered on a registered screen/);
  assert.match(P.slipScreenProblem("x", null, t), /no longer registered/);
  assert.match(P.slipScreenProblem("x", d({ active: false }), t), /no longer registered/);
  assert.match(P.slipScreenProblem("x", d({ last_seen: "2026-12-25T05:50:00Z" }), t), /Cold Section is offline/);
  assert.match(P.slipScreenProblem("x", d({ printers: [{ ...tvs, connected: false }, { name: "TSC TE244", maker: "TSC", connected: true }] }), t), /no slip printer is connected to Cold Section/);
  assert.equal(P.sentId(P.sentNote(12, "MIS Section")), 12);
  assert.equal(P.sentScreen(P.sentNote(12, "MIS Section")), "MIS Section");
  assert.equal(P.sentId("reprint requested"), null);
  const r = (o) => ({ id: 1, status: "queued", note: null, created_at: "2026-12-25T05:59:00Z", updated_at: "2026-12-25T05:59:00Z", ...o });
  assert.equal(P.slipOutcome(r(), "S", t).state, "wait");
  assert.equal(P.slipOutcome(r({ created_at: "2026-12-25T05:50:00Z" }), "S", t).state, "withdraw");
  assert.equal(P.slipOutcome(r({ status: "sending" }), "S", t).state, "wait");
  assert.equal(P.slipOutcome(r({ status: "printed" }), "S", t).state, "printed");
  assert.match(P.slipOutcome(r({ status: "failed", note: "paper out" }), "S", t).note, /on S: paper out/);
  assert.equal(P.slipOutcome(null, "S", t).state, "failed");
});
