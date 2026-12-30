// node --test tests/wip-screen-post.test.mjs   (WIP posted on the screen that entered it, owner 2026-12-30)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { SCREEN_POSTERS, screenOf, cleanReadback, docOk, screenTag } from "../src/lib/wip-screen-post-rules.ts";
import { slipFromResult } from "../src/lib/wip-print.ts";

const require = createRequire(import.meta.url);
const guard = require("../pact-worker/lib/pact-web-guard.js");   // the office robot's guard: the rules to match

// load /extension/pact-wip.js the way a PACT page would
const win = { postMessage() {} };
win.window = win;
vm.createContext(Object.assign(win, { location: { href: "https://opsdashboard.sukhnafoods.com/PACTALLUSUREWEB/index.html", origin: "https://opsdashboard.sukhnafoods.com" },
  URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), setInterval() {}, setTimeout }));
vm.runInContext(readFileSync(new URL("../public/extension/pact-wip.js", import.meta.url), "utf8"), win);
const T = win.sukhnaWipPost.__test;

const HOST = "140.245.255.130:8443";
const API = `http://${HOST}/PACTALLUSUREAPI/api/`;
const req = (method, path, body = "") => ({ method: () => method, url: () => API + path, postData: () => body });
const b64 = (s) => Buffer.from(s).toString("base64");

test("switch: only Momo Area posts its own challans", () => {
  assert.deepEqual(SCREEN_POSTERS, { "b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075": "Momo Area" });
  assert.equal(screenOf("b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075"), "Momo Area");
  assert.equal(screenOf("d0abeb26-bd90-4842-98bd-8ba1ffce3e34"), null);   // MIS Section stays with the office robot
});

test("screenOf: only listed ids, any case, never junk", () => {
  const P = { "b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075": "Momo Area" };
  assert.equal(screenOf("B7CD0AB9-CE0C-4E9E-AA5E-A85F5CB8E075", P), "Momo Area");
  assert.equal(screenOf("f0ef7e34-bcac-4ac3-8c72-1cec7a562551", P), null);
  for (const v of [null, undefined, "", "momo", "__proto__", 5]) assert.equal(screenOf(v, P), null);
  assert.equal(screenTag("Momo Area"), "screen:Momo Area");
});

test("lot window 'job' (Link Info) accepts and refuses what the office robot's guard does", () => {
  const win = { open: true, kind: "job", max: 1, used: 0, allowed: [], jobName: "X 30-12-2026 Batch - 1", date: "30/Dec/2026" };
  const cases = [
    [0, 0, "X 30-12-2026 Batch - 1", "30/Dec/2026", "30/Dec/2026"],
    [0, 0, "X 30-12-2026 Batch - 1", "31/Dec/2026", "05/Jan/2027"],   // entry a day late, expiry later
    [0, 0, "X 30-12-2026 Batch - 1", "29/Dec/2026", "29/Dec/2026"],   // before the job date: no
    [0, 0, "Y other job", "30/Dec/2026", "30/Dec/2026"],              // another job: no
    [0, 0, "X 30-12-2026 Batch - 1", "09/Jan/2027", "09/Jan/2027"],   // 10 days late: no
    [1, 0, "X 30-12-2026 Batch - 1", "30/Dec/2026", "30/Dec/2026"],   // not a new lot: no
  ];
  for (const a of cases) {
    const path = "Inventory/SetQuickBatch?param=" + encodeURIComponent(JSON.stringify(a));
    const robot = guard.lotWindowAllows(req("GET", path), HOST, { ...win, allowed: [] });
    assert.equal(T.lotWindowAllows("GET", API + path, { ...win, used: 0 }), robot, JSON.stringify(a));
  }
  // used up after one
  const path = "Inventory/SetQuickBatch?param=" + encodeURIComponent(JSON.stringify(cases[0]));
  assert.equal(T.lotWindowAllows("GET", API + path, { ...win, used: 1 }), false);
  assert.equal(T.lotWindowAllows("POST", API + path, { ...win }), false);
  assert.equal(T.lotWindowAllows("GET", API + path, null), false);
});

test("lot window 'batch' (Save & Add) = this lot no. + exact dates only", () => {
  const win = { open: true, kind: "batch", max: 1, used: 0, allowed: [], date: "30/Dec/2026", exp: "05/Jan/2027" };
  for (const a of [[0, true, "59", "30/Dec/2026", "05/Jan/2027"], [0, true, "59", "30/Dec/2026", "06/Jan/2027"], [0, true, "abc", "30/Dec/2026", "05/Jan/2027"], [0, false, "59", "30/Dec/2026", "05/Jan/2027"]]) {
    const path = "Inventory/SetQuickBatch?param=" + encodeURIComponent(JSON.stringify(a));
    assert.equal(T.lotWindowAllows("GET", API + path, { ...win }), guard.lotWindowAllows(req("GET", path), HOST, { ...win, allowed: [] }), JSON.stringify(a));
  }
});

test("post window = the save of a NEW receipt 40999 only, like the office robot", () => {
  const SAVE_HEAD = /^\[40999,0,"\d{2}-\d{2}\/","\d{1,7}",/;
  const win = { open: true, max: 3, used: 0, allowed: [] };
  const cases = [
    ["POST", "Document/SetTempInvDocument", JSON.stringify({ al: b64('[40999,0,"26-27/","12130",1]') })],     // new receipt: yes
    ["POST", "Document/SetTempInvDocument", JSON.stringify({ al: b64('[40999,812,"26-27/","10121",1]') })],   // edit of a saved one: no
    ["POST", "Document/SetTempInvDocument", JSON.stringify({ al: b64('[41043,0,"26-27/","9400",1]') })],      // FG voucher: no
    ["POST", "Document/DeleteDocument", JSON.stringify({ al: b64('[40999,0]') })],                            // delete: no
    ["POST", "Document/SaveSomething", '{"x":40999,"q":"cancel"}'],                                            // cancel word: no
    ["GET", "Document/SetTempInvDocument", ""],                                                               // not a POST: no
    ["POST", "Inventory/SetQuickBatch", '{"x":40999}'],                                                       // not Document/*: no
  ];
  for (const [m, p, body] of cases) {
    const robot = guard.postWindowAllows(req(m, p, body), HOST, { ...win, allowed: [], saveHead: SAVE_HEAD });
    assert.equal(T.postWindowAllows(m, API + p, body, { ...win }), robot, p + " " + body);
  }
  assert.equal(T.postWindowAllows("POST", API + cases[0][1], cases[0][2], { ...win, used: 3 }), false);   // at most 3
  assert.equal(T.postWindowAllows("POST", API + cases[0][1], cases[0][2], { ...win, open: false }), false);
});

test("RFP number read as the robot reads it", () => {
  assert.equal(T.findRfpNo("Saved as RFP-26-27/12123 [Posted]"), "26-27/12123");
  assert.equal(T.findRfpNo("nothing"), null);
  assert.equal(T.pactDate("2026-12-30"), "30/Dec/2026");
  assert.ok(docOk("RFP-26-27/12123"));
  for (const d of ["26-27/12123", "RFP-26-27/", "RFP-26-27/12123x", null]) assert.equal(docOk(d), false);
});

test("read-back: cleaned to the robot's shape; without 'post' it is refused", () => {
  assert.equal(cleanReadback({ writes: ["lot 59 qty 10"], log: [], slip: {} }), null);
  assert.equal(cleanReadback(null), null);
  const rb = cleanReadback({ writes: ["lot 59 qty 1344", "post", "x", "y", "z", "too many"], log: ["a\nb"], slip: { code: "WP0081", extra: "dropped" } });
  assert.deepEqual(rb.writes, ["lot 59 qty 1344", "post", "x", "y", "z"]);
  assert.equal(rb.log[0], "a b");
  assert.equal(rb.slip.code, "WP0081");
  assert.equal("extra" in rb.slip, false);
});

test("the slip printer builds the same slip from a screen's read-back as from the office robot's", () => {
  const q = { ref: "DASH-WIP-1178", job_name: "ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS 30-12-2026 2-BATCH", batch: 1, qty: 1344 };
  // the office robot's read-back for DASH-WIP-1178 (storage, 30 Dec 2026)
  const robot = { ok: true, mode: "save", saved: true, ref: q.ref, status: "done", doc: "RFP-26-27/12123", writes: ["post"],
    log: ['rows by stage: [["WP0081", "Pcs"]]', "Qty typed: 1344", "Batch Allocation = Batch 1", "Narration typed, box shows 'Entered by AI - DASH-WIP-1178'"] };
  // what the screen sends (pact-wip.js builds the same four lines)
  const screen = { ...robot, ...cleanReadback({ writes: ["post"], log: robot.log, slip: {} }) };
  assert.deepEqual(slipFromResult(screen, q), slipFromResult(robot, q));
  assert.equal(slipFromResult(screen, q).code, "WP0081");
  // a new lot: lot no., qty and the typed dates reach the slip
  const lot = { ...robot, writes: ["lot 61 qty 1344", "post"], log: [...robot.log.slice(0, 3), "lot dates: Mfg 30/12/2026, Expiry 05/01/2027", robot.log[3]] };
  const s = slipFromResult({ ...lot, ...cleanReadback(lot) }, q);
  assert.deepEqual([s.lot, s.mfg, s.exp, s.qty], ["61", "30/12/2026", "05/01/2027", "1344"]);
});
