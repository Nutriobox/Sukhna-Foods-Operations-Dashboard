// node --test tests/production-tx.test.mjs   (Node 22.18+ / 23.6+ runs the .ts file directly)
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../src/lib/production-tx.ts";

const MIS = "24cbff2b-5270-4c5c-91b2-4738b2671895", COLD = "911d2096-2405-43e9-bc19-c84346ae85c7", MOMO = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f";
const T0 = Date.parse("2026-12-26T10:00:00Z");
const tx = (over = {}) => ({ submitted_at: new Date(T0).toISOString(), entry_id: 900, resolution: null, ...over });
const at = (s) => T0 + s * 1000;

test("the switch: off unless set; a module's own setting wins", () => {
  assert.equal(T.txModeOf({}, "fg"), "off");
  assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: "on" }, "fg"), "on");
  assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: " Watch " }, "wip"), "watch");
  assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: "on", PRODUCTION_TX_MODE_SP: "off" }, "sp"), "off");
  assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: "off", PRODUCTION_TX_MODE_FG: "on" }, "fg"), "on");
  for (const bad of ["yes", "1", "true", "", undefined]) assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: bad }, "fg"), "off");
  assert.equal(T.txModeOf({ PRODUCTION_TX_MODE: "on" }, "dispatch"), "off");
});

test("only listed screens: MIS Screen and Cold Section in, Momo Area and a plain browser out", () => {
  const env = { PRODUCTION_TX_MODE: "on", PRODUCTION_TX_SCREENS: `${MIS}, ${COLD.toUpperCase()} junk` };
  assert.deepEqual(T.txScreens(env), [MIS, COLD]);
  assert.equal(T.txFor(env, "fg", MIS), "on");
  assert.equal(T.txFor(env, "sp", COLD), "on");
  assert.equal(T.txFor(env, "wip", MOMO), "off");
  for (const none of [null, undefined, "", "abc"]) assert.equal(T.txFor(env, "fg", none), "off");
  assert.equal(T.txFor({ PRODUCTION_TX_MODE: "on" }, "fg", MIS), "off");                    // no list = no screen
  assert.equal(T.txFor({ ...env, PRODUCTION_TX_MODE: "watch" }, "fg", MIS), "watch");
});

test("a key is an id or nothing", () => {
  assert.equal(T.keyOf(MIS.toUpperCase()), MIS);
  for (const bad of [null, 5, {}, "x", MIS + "0"]) assert.equal(T.keyOf(bad), null);
});

test("result not known: only the robot's own two kinds of note", () => {
  for (const n of [
    "POSTED? check PACT: PACT asked 'x' after Post",
    "RuntimeError: POSTED? check PACT: no number read",
    "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry",
    "robot stopped mid-way: check PACT for this challan before pressing Retry",
  ]) assert.equal(T.uncertainNote(n), true, n);
  for (const n of [
    "Search window did not open after clicking Pending List: check PACT, then press Retry",
    "PACT already has 44 of 44 received for this batch (item FG0623): nothing left to receive; nothing saved. Press Sync from PACT; do not Retry",
    "fg_desktop.NotPosted: NOT posted: PACT kept the consumption window open 48 s after Ok (did not take it) (Cancel pressed, nothing saved)",
    "RuntimeError: line rate still 0 after the UnitCost click (x); PACT would refuse Post (x)",
    "Cleared from the robot queue", "retry requested", "", null, undefined,
  ]) assert.equal(T.uncertainNote(n), false, String(n));
});

test("inside 5 minutes: Processing, with where it is", () => {
  assert.deepEqual(T.txView(tx({ entry_id: null }), null, at(10)), { view: "processing", sub: "not_saved", blocked: false, age_s: 10, stuck: false, holds: true });
  assert.equal(T.txView(tx(), null, at(10)).sub, "not_queued");
  assert.equal(T.txView(tx(), { status: "pending" }, at(120)).sub, "in_line");
  const w = T.txView(tx(), { status: "processing", started_at: new Date(at(30)).toISOString() }, at(299));
  assert.deepEqual([w.view, w.sub, w.blocked], ["processing", "working", false]);
});

test("5 minutes over and not finished: Timed Out; the robot row is not judged", () => {
  for (const q of [null, { status: "pending" }, { status: "processing", started_at: new Date(at(250)).toISOString() }]) {
    const v = T.txView(tx(), q, at(300));
    assert.equal(v.view, "timed_out");
    assert.equal(v.blocked, false);            // nothing to retry on a row that is still in line or being entered
    assert.equal(v.stuck, false);
  }
  assert.equal(T.txView(tx(), { status: "pending" }, at(299)).view, "processing");
});

test("the robot's own result always wins, also after a timeout", () => {
  assert.equal(T.txView(tx(), { status: "done", pact_doc: "FGRN-26-27/9302" }, at(20)).view, "completed");
  assert.equal(T.txView(tx(), { status: "done" }, at(4000)).view, "completed");
  assert.equal(T.txView(tx({ resolution: "not_posted" }), { status: "done" }, at(4000)).view, "completed");
});

test("failed with a clear reason: Failed, Retry as before", () => {
  const v = T.txView(tx(), { status: "failed", note: "Search window did not open: check PACT, then press Retry" }, at(900));
  assert.deepEqual([v.view, v.blocked], ["failed", false]);
});

test("failed and the result is not known: blocked until MIS decides", () => {
  const q = { status: "failed", note: "POSTED? check PACT: no FG receipt number read after Post" };
  assert.deepEqual([T.txView(tx(), q, at(60)).view, T.txView(tx(), q, at(60)).blocked], ["uncertain", true]);
  assert.equal(T.txCanResolve(T.txView(tx(), q, at(60))), true);
  // MIS: not in PACT -> a normal failed challan again (Retry by a person)
  assert.deepEqual([T.txView(tx({ resolution: "not_posted" }), q, at(60)).view, T.txView(tx({ resolution: "not_posted" }), q, at(60)).blocked], ["failed", false]);
  // MIS: it is in PACT -> never sent again
  const p = T.txView(tx({ resolution: "posted" }), q, at(60));
  assert.deepEqual([p.view, p.blocked], ["confirmed_posted", true]);
  assert.equal(T.txCanResolve(p), false);
});

test("a row left on processing: MIS may decide only after 20 minutes, never while a run could be saving", () => {
  const started = new Date(at(30)).toISOString();
  const early = T.txView(tx(), { status: "processing", started_at: started }, at(30 + 19 * 60));
  assert.deepEqual([early.view, early.stuck, T.txCanResolve(early)], ["timed_out", false, false]);
  const late = T.txView(tx(), { status: "processing", started_at: started }, at(30 + 21 * 60));
  assert.deepEqual([late.view, late.stuck, T.txCanResolve(late)], ["timed_out", true, true]);
  assert.equal(T.txCanResolve(T.txView(tx(), { status: "pending" }, at(9000))), false);     // in line: it will post by itself
  assert.equal(T.txCanResolve(T.txView(tx(), { status: "failed", note: "nothing saved" }, at(9000))), false);
});

test("an identical new challan is a duplicate only while the first is open", () => {
  const open = (q, res = null, s = 60) => T.txStillOpen(T.txView(tx({ resolution: res }), q, at(s)));
  assert.equal(open({ status: "pending" }), true);
  assert.equal(open({ status: "processing" }, null, 900), true);
  assert.equal(open({ status: "failed", note: "POSTED? check PACT" }), true);
  assert.equal(open({ status: "done" }), false);                                           // posted: a second challan is a real second one
  assert.equal(open({ status: "failed", note: "nothing saved" }), false);
  assert.equal(open({ status: "failed", note: "POSTED? check PACT" }, "posted"), false);
});

test("same challan = same date, job, batch and quantity", () => {
  const a = { production_date: "2026-12-26", job_key: "J|1", batch: 2, qty: 10 };
  assert.equal(T.sameChallan(a, { ...a, qty: "10.000" }), true);
  assert.equal(T.sameChallan(a, { ...a, qty: 10.5 }), false);
  assert.equal(T.sameChallan(a, { ...a, batch: 3 }), false);
  assert.equal(T.sameChallan(a, { ...a, job_key: "J|2" }), false);
  assert.equal(T.sameChallan(a, { ...a, production_date: "2026-12-25" }), false);
});

test("the timeout reason says where it was, and that nothing was stopped", () => {
  const r = (q, over) => T.timeoutReason(T.txView(tx(over), q, at(300)), q);
  assert.match(r(null, { entry_id: null }), /not saved on the server 5 min after Submit/);
  assert.match(r(null), /not in the robot queue/);
  assert.match(r({ status: "pending", note: "PACT is not open on the box" }), /still waiting in the robot queue 5 min after Submit \(PACT is not open on the box\)/);
  assert.match(r({ status: "processing", started_at: new Date(at(200)).toISOString() }), /still entering it in PACT.*nothing was stopped/);
});

test("what the page gets: the key, the challan, the server recorded at Submit", () => {
  const row = { client_key: MIS, module: "sp", device_id: COLD, server: "sukhna-dev-2-ls", production_date: "2026-12-26", job_key: "J", batch: 1, qty: 2,
    entry_id: 862, ref: "DASH-SP-862", submitted_at: new Date(T0).toISOString() };
  const it = T.txItem(row, { status: "done", pact_doc: "26-27/4634", note: "saved" }, at(335));
  assert.deepEqual([it.view, it.k, it.ref, it.server, it.pact_doc, it.age_s, it.can_resolve], ["completed", "J|1", "DASH-SP-862", "sukhna-dev-2-ls", "26-27/4634", 335, false]);
});

// owner 2026-12-28: "Persistent Full-Screen Lock and Backend Command Protection"
test("what keeps a screen locked: with the robot (any age), result not known; never a finished or a never-sent challan", () => {
  const holds = (t, q, s) => T.txView(t, q, at(s)).holds;
  assert.equal(holds(tx(), { status: "pending" }, 10), true);
  assert.equal(holds(tx(), { status: "pending" }, 4000), true);                       // more than an hour in the line: still locked
  assert.equal(holds(tx(), { status: "processing", started_at: new Date(at(30)).toISOString() }, 400), true);
  assert.equal(holds(tx(), { status: "failed", note: "POSTED? check PACT" }, 400), true);
  assert.equal(holds(tx({ resolution: "not_posted" }), { status: "failed", note: "POSTED? check PACT" }, 400), false);   // MIS decided
  assert.equal(holds(tx({ resolution: "posted" }), { status: "failed", note: "POSTED? check PACT" }, 400), false);
  assert.equal(holds(tx(), { status: "failed", note: "Search window did not open" }, 10), false);
  assert.equal(holds(tx(), { status: "done" }, 10), false);
  assert.equal(holds(tx(), null, 30), true);                                           // saved, not queued yet: the Submit may still be running
  assert.equal(holds(tx(), null, 61), false);                                          // never queued: waits for Send, the screen is free
  assert.equal(holds(tx({ entry_id: null }), null, 30), true);
  assert.equal(holds(tx({ entry_id: null }), null, 61), false);
});

test("a challan left in the robot's line for more than 20 minutes can be taken out by MIS; before that it can not", () => {
  const line = (mins) => T.txView(tx(), { status: "pending", updated_at: new Date(at(0)).toISOString() }, at(mins * 60));
  assert.deepEqual([line(19).stuck, T.txCanResolve(line(19))], [false, false]);
  assert.deepEqual([line(21).stuck, T.txCanResolve(line(21)), line(21).holds], [true, true, true]);
  // sent again later: the wait counts from when it went back into the line, not from an old run's start
  const again = T.txView(tx(), { status: "pending", started_at: new Date(at(0)).toISOString(), updated_at: new Date(at(3000)).toISOString() }, at(3060));
  assert.equal(again.stuck, false);
});
