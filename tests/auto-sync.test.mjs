// node --test tests/auto-sync.test.mjs   (automatic sync WIP -> FG -> Secondary Packing, owner 2026-12-25)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { WATCH, needPactRead, needRegularRead, newest, postedFgFor, postedLot, postedOk, words } from "../src/lib/auto-sync.ts";
import { insideFgLot, words as lotWords } from "../src/lib/sp-fg-lot.ts";

const CARTON = "Created by AI - POHA - APNI MANDI (400 GMS/16 PACK) 24-12-2026 18-CART";
const FG = "Created by AI - POHA - APNI MANDI (400 GMS) 24-12-2026 6BATCH";
const row = (o = {}) => ({ job_name: FG, batch: 1, status: "done", pact_doc: "26-27/9240", pact_qty: 48, finished_at: "2026-12-24T11:12:37+00:00", kind: "fg", ...o });

test("the word rule is the report's own rule", () => {
  for (const n of [CARTON, FG, "ALOO TIKKI CHAT WALI - APNI MANDI (125 GMS/500 GMS) 24-12-2026 0.6-bat", ""]) assert.deepEqual(words(n), lotWords(n));
});

test("a posted FG challan: done + PACT's document number + PACT's quantity, nothing less", () => {
  assert.equal(postedOk(row()), true);
  assert.equal(postedOk(row({ pact_doc: "FGRN-26-27/9240" })), true);
  for (const bad of [{ status: "failed" }, { status: "pending" }, { status: "processing" }, { pact_doc: null }, { pact_doc: "" }, { pact_doc: "saved" },
    { pact_qty: null }, { pact_qty: 0 }, { batch: null }, { batch: "x" }, { batch: 0 }, { kind: "wip" }]) assert.equal(postedOk(row(bad)), false, JSON.stringify(bad));
});

test("FG passed for the carton batch: same date, same batch number, same product words", () => {
  const p = postedFgFor(CARTON, 1, [row()]);
  assert.deepEqual(p, [{ doc: "FGRN-26-27/9240", qty: 48, at: "2026-12-24T11:12:37+00:00", job_name: FG }]);
  assert.equal(postedFgFor(CARTON, 2, [row()]), null, "another batch number");
  assert.equal(postedFgFor(CARTON.replace("24-12", "25-12"), 1, [row()]), null, "another date");
  assert.equal(postedFgFor("Created by AI - UPMA - APNI MANDI (400 GMS/16 PACK) 24-12-2026 18-CART", 1, [row()]), null, "another product");
  assert.equal(postedFgFor(CARTON, 1, [row({ status: "failed", pact_doc: null })]), null, "not posted");
  assert.equal(postedFgFor(CARTON, 1, [row({ job_name: CARTON })]), null, "a carton job is never the inside FG");
  assert.equal(postedFgFor("POHA no date", 1, [row()]), null);
  assert.equal(postedFgFor(CARTON, 1, []), null);
});

test("two FG jobs that both fit: nothing is guessed; two challans of one job: both listed", () => {
  const other = row({ job_name: "Created by AI - POHA - APNI MANDI (1 KG) 24-12-2026 2BATCH", pact_doc: "26-27/9241" });
  assert.equal(postedFgFor(CARTON, 1, [row(), other]), null);
  const two = postedFgFor(CARTON, 1, [row(), row({ pact_doc: "26-27/9250", pact_qty: 12 })]);
  assert.deepEqual(two.map((x) => x.doc), ["FGRN-26-27/9240", "FGRN-26-27/9250"]);
});

test("the answer never carries a lot or a product code, and the page reads it as FG passed", () => {
  const L = postedLot(postedFgFor(CARTON, 1, [row()]));
  assert.equal(L.status, "none"); assert.deepEqual(L.lots, []); assert.equal(L.fg_code, null); assert.deepEqual(L.fgrn, ["FGRN-26-27/9240"]);
  assert.match(L.note, /FGRN-26-27\/9240 posted in PACT by the FG robot/);
  // the page's own rule (public/wip/index.html spFgPassed)
  const src = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
  const fn = src.match(/function spFgPassed\(b\)\{[^\n]*\}/)[0];
  const spFgPassed = vm.runInNewContext("(" + fn.replace("function spFgPassed", "function") + ")");
  assert.equal(spFgPassed({ sp_fg_lot: L }), true);
  assert.equal(spFgPassed({ sp_fg_lot: insideFgLot(CARTON, 1, [], []) }), false);
});

test("PACT's report wins as soon as it lists the receipt", () => {
  const fgRows = [{ job_name: FG, batch_no: 1, product_code: "FGO704", product_name: "Poha", entries: [{ doc: "FGRN-26-27/9240" }] }];
  const stock = [{ batch: "FNO704/24122601", doc: "FGRN-26-27/9240", warehouse: "Ante", code: "FGO704", name: "Poha", units: "Gms", qty: 19200, mfg: "", exp: "" }];
  assert.equal(insideFgLot(CARTON, 1, fgRows, stock).status, "one");   // /api/sp-jobs only asks postedFgFor when this says no_fg
  assert.equal(insideFgLot(CARTON, 1, [], stock).status, "no_fg");
});

test("stamps: newest time whatever the spelling; each page watches its own parts", () => {
  assert.equal(newest("2026-12-25T05:00:00+00:00", "2026-12-25T10:31:00+05:30", null, ""), "2026-12-25T05:01:00.000Z");
  assert.equal(newest(), ""); assert.equal(newest("rubbish"), "");
  assert.deepEqual(WATCH, { wip: ["wip", "pact"], fg: ["wip", "fg", "pact"], sp: ["fg", "sp", "pact"] });
});

test("one PACT read after a robot post: not twice, not while one is open, not more often than every 2 minutes", () => {
  const NOW = Date.parse("2026-12-25T06:00:00Z"), ago = (s) => new Date(NOW - s * 1000).toISOString();
  assert.equal(needPactRead(ago(10), { status: "done", requested_at: ago(600) }, NOW), true);
  assert.equal(needPactRead(ago(10), { status: "done", requested_at: ago(5) }, NOW), false, "already asked after this post");
  assert.equal(needPactRead(ago(10), { status: "done", requested_at: ago(60) }, NOW), false, "2-minute limit");
  assert.equal(needPactRead(ago(10), { status: "queued", requested_at: ago(60) }, NOW), false);
  assert.equal(needPactRead(ago(10), { status: "running", requested_at: ago(60) }, NOW), false);
  assert.equal(needPactRead(ago(10), { status: "running", requested_at: ago(3600) }, NOW), true, "an abandoned request does not block");
  assert.equal(needPactRead(ago(900), { status: "done", requested_at: ago(600) }, NOW), false, "the read after it was already asked");
  assert.equal(needPactRead("", { status: "done", requested_at: ago(600) }, NOW), false);
  assert.equal(needPactRead(ago(8 * 3600), null, NOW), false, "an old post never starts a read");
  assert.equal(needPactRead(ago(10), null, NOW), true);
});

// ---- the page's 5-second check, run with a fake page ----
function page(kind = "fg") {
  const src = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
  const a = src.indexOf("var SYNC_MS = 5000"), b = src.indexOf("document.addEventListener('visibilitychange', function(){ if (!document.hidden) syncTick(); });");
  assert.ok(a > 0 && b > a);
  const calls = [], w = {
    WK: kind, wipIsSample: false, wipJobMode: false, wipCurrentDate: null, wipGroups: [1], wipServer: {}, blocked: "", answers: [], asked: 0,
    document: { hidden: false, getElementById: (id) => (id === "view-wip" ? { classList: { contains: () => true } } : id === "wipEntry" ? { style: { display: "none" } } : null), addEventListener() {} },
    setInterval() {}, setTimeout() { return 1; }, clearTimeout() {}, window: {}, wipAutoBlocked() { return w.blocked; }, wipLoadJobs() { calls.push("list"); }, wipRenderJobBatches(d) { calls.push("batches " + d); }, wipPfLink() {}, wipAutoMark() { calls.push("mark"); },
    fetch: () => { w.asked++; const v = w.answers.shift(); return Promise.resolve({ ok: !!v, json: () => Promise.resolve({ ok: true, v }) }); },
  };
  vm.createContext(w); vm.runInContext(src.slice(a, b), w);
  const tick = async (v) => { w.answers.push(v); w.syncTick(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };
  return { w, calls, tick };
}
const V = (o = {}) => ({ wip: "w1", fg: "f1", sp: "s1", pact: "p1", ...o });

test("page: nothing changed -> nothing is read again; a change in what the page shows -> one reload", async () => {
  const p = page("fg");
  await p.tick(V()); await p.tick(V()); await p.tick(V());
  assert.deepEqual(p.calls, []);
  await p.tick(V({ wip: "w2" }));                      // a WIP challan was entered: FG shows it
  assert.deepEqual(p.calls, ["list"]);
  await p.tick(V({ wip: "w2" })); assert.deepEqual(p.calls, ["list"], "not again for the same change");
  await p.tick(V({ wip: "w2", sp: "s2" })); assert.deepEqual(p.calls, ["list"], "Secondary's own change does not reload FG");
});

test("page: Secondary reloads when an FG challan changes; WIP does not", async () => {
  const sp = page("sp"); await sp.tick(V()); await sp.tick(V({ fg: "f2" })); assert.deepEqual(sp.calls, ["list"]);
  const wip = page("wip"); await wip.tick(V()); await wip.tick(V({ fg: "f2" })); assert.deepEqual(wip.calls, []);
  await wip.tick(V({ fg: "f2", pact: "p2" })); assert.deepEqual(wip.calls, ["list", "mark"]);
});

test("page: while a challan is typed the reload waits, then happens once", async () => {
  const p = page("fg"); await p.tick(V());
  p.w.blocked = "a typed challan is not submitted yet";
  await p.tick(V({ fg: "f2" })); await p.tick(V({ fg: "f2" })); assert.deepEqual(p.calls, []);
  p.w.blocked = ""; await p.tick(V({ fg: "f2" })); assert.deepEqual(p.calls, ["list"]);
  await p.tick(V({ fg: "f2" })); assert.deepEqual(p.calls, ["list"]);
});

test("page: an open date reloads its batches; hidden tab, sample mode and a failed answer do nothing", async () => {
  const p = page("fg"); p.w.document.getElementById = (id) => (id === "view-wip" ? { classList: { contains: () => true } } : id === "wipEntry" ? { style: { display: "" } } : null);
  p.w.wipJobMode = true; p.w.wipCurrentDate = "2026-12-25";
  await p.tick(V()); await p.tick(V({ pact: "p2" })); assert.deepEqual(p.calls, ["batches 2026-12-25"]);
  const q = page("fg"); await q.tick(V()); q.w.document.hidden = true; const n = q.w.asked; await q.tick(V({ fg: "f2" })); assert.equal(q.w.asked, n);
  q.w.document.hidden = false; q.w.answers.length = 0; await q.tick(null); assert.deepEqual(q.calls, []);
});

test("page: a change between two questions around a page switch is not lost", async () => {
  const p = page("wip"); await p.tick(V());
  p.w.WK = "sp";                                        // the person opens Secondary; an FG post lands at the same moment
  await p.tick(V({ fg: "f2" })); assert.deepEqual(p.calls, ["list"]);
});

test("PACT is read again by itself: 15 seconds after the last read ended, one at a time, working hours only", () => {
  const day = Date.parse("2026-12-25T08:00:00Z"), night = Date.parse("2026-12-25T19:00:00Z");   // 13:30 and 00:30 IST
  const ago = (t, s) => new Date(t - s * 1000).toISOString();
  assert.equal(needRegularRead(null, day), true);
  assert.equal(needRegularRead({ status: "done", requested_at: ago(day, 130), finished_at: ago(day, 20) }, day), true);
  assert.equal(needRegularRead({ status: "done", requested_at: ago(day, 130), finished_at: ago(day, 5) }, day), false, "15 seconds after the end");
  assert.equal(needRegularRead({ status: "error", requested_at: ago(day, 130), finished_at: ago(day, 5) }, day), false);
  assert.equal(needRegularRead({ status: "done", requested_at: ago(day, 10) }, day), false, "no end time: counted from the ask");
  assert.equal(needRegularRead({ status: "running", requested_at: ago(day, 600) }, day), false, "one at a time");
  assert.equal(needRegularRead({ status: "queued", requested_at: ago(day, 2400) }, day), true, "an abandoned request does not block");
  assert.equal(needRegularRead({ status: "done", requested_at: ago(night, 3600), finished_at: ago(night, 3500) }, night), false, "not at night");
});
