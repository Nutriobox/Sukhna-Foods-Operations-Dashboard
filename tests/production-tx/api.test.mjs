// The submit / retry / status / MIS routes against the in-memory store (no real database, keys or mail):
//   node --import ./tests/production-tx/alias.mjs --test tests/production-tx/api.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { makeStore } from "./fake-store.mjs";

const MIS = "24cbff2b-5270-4c5c-91b2-4738b2671895", COLD = "911d2096-2405-43e9-bc19-c84346ae85c7", MOMO = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f";
Object.assign(process.env, {
  SUPABASE_URL: "http://fake.local", SUPABASE_SERVICE_KEY: "test-key-not-real", WIP_PACT_QUEUE: "on", FG_PACT_QUEUE: "on", SP_PACT_QUEUE: "on",
  PRODUCTION_TX_MODE: "on", PRODUCTION_TX_SCREENS: `${MIS},${COLD}`,
});
let store = makeStore(), mails = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("http://fake.local")) {
    const r = store.handle(init.method || "GET", u.slice("http://fake.local".length), init.headers || {}, init.body || "");
    return new Response(r.status === 204 || r.status === 201 && !r.body ? null : r.body, { status: r.status, headers: { "content-type": "application/json" } });
  }
  if (u.startsWith("https://api.resend.com/")) { mails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
  throw new Error("test: unexpected fetch " + u);
};
const fg = await import("../../src/app/api/fg-inbox/route.ts");
const sp = await import("../../src/app/api/sp-inbox/route.ts");
const wip = await import("../../src/app/api/wip-inbox/route.ts");
const tx = await import("../../src/app/api/production-tx/route.ts");

const TODAY = new Date().toISOString().slice(0, 10);
const uuid = () => crypto.randomUUID();
const call = async (mod, body) => { const r = await mod.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const ask = async (q) => { const r = await tx.GET(new Request("http://x/api/production-tx?" + q)); return r.json(); };
const line = (over = {}) => ({ item_code: "JOB-A", item_name: "Job A 26-12-2026", batch: 1, challan_wip: 10, at: new Date().toISOString(), client_key: uuid(), device_id: MIS, ...over });
const submit = (mod, kind, entries) => call(mod, { date: TODAY, kind, entries });
function fresh(env = {}) {
  store = makeStore(); mails = [];
  store.table("screen_servers").push({ device_id: MIS, server: "sukhna-dev-1-ls" }, { device_id: COLD, server: "sukhna-dev-2-ls" });
  store.table("print_devices").push({ id: MIS, name: "MIS Screen" }, { id: COLD, name: "Cold Section" });
  Object.assign(process.env, { PRODUCTION_TX_MODE: "on", PRODUCTION_TX_SCREENS: `${MIS},${COLD}`, ...env });
  for (const k of ["PRODUCTION_TX_MODE_FG", "PRODUCTION_TX_MODE_SP", "PRODUCTION_TX_MODE_WIP", "RESEND_API_KEY", "RESEND_FROM", "PRODUCTION_TX_OTP_TO", "STICKER_REPRINT_OTP_TO"]) if (!(k in env)) delete process.env[k];
}
const count = (t) => store.table(t).length;
const age = (key, seconds, col = "submitted_at") => { const r = store.table("production_transactions").find((x) => x.client_key === key); r[col] = new Date(Date.parse(r[col]) - seconds * 1000).toISOString(); return r; };

test("Submit from a listed screen: one challan, one queue row on its own server, one record", async () => {
  fresh();
  const e = line();
  const r = await submit(fg, "fg", [e]);
  assert.deepEqual([r.status, r.body.ok, r.body.saved, r.body.queued, r.body.items[0].ref], [200, true, true, true, "DASH-FG-1"]);
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue"), count("production_transactions")], [1, 1, 1]);
  const t = store.table("production_transactions")[0];
  assert.deepEqual([t.client_key, t.module, t.device_id, t.server, t.entry_id, t.ref], [e.client_key, "fg", MIS, "sukhna-dev-1-ls", 1, "DASH-FG-1"]);
  assert.equal(store.table("fg_pact_queue")[0].server, "sukhna-dev-1-ls");
});

test("the answer was lost and the same Submit is sent again: the SAME challan comes back, nothing is saved twice", async () => {
  fresh();
  const e = line();
  const a = await submit(fg, "fg", [e]);
  for (let i = 0; i < 3; i++) {
    const b = await submit(fg, "fg", [e]);
    assert.deepEqual(b.body.items, a.body.items);
  }
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue"), count("production_transactions"), count("fg_print_jobs")], [1, 1, 1, 1]);
});

test("the same Submit again after the robot started: the queue row is not touched (same queue, same server, same status)", async () => {
  fresh();
  const e = line({ device_id: COLD });
  await submit(sp, "sp", [e]);
  store.robot("sp_pact_queue", 1, "processing");
  const before = JSON.stringify(store.table("sp_pact_queue")[0]);
  const again = await submit(sp, "sp", [{ ...e }]);
  assert.equal(again.body.items[0].id, 1);
  assert.equal(JSON.stringify(store.table("sp_pact_queue")[0]), before);
  assert.equal(store.table("sp_pact_queue")[0].server, "sukhna-dev-2-ls");
  assert.equal(count("wip_challan_entries"), 1);
});

test("a key belongs to one challan line for ever", async () => {
  fresh();
  const e = line();
  await submit(fg, "fg", [e]);
  const r = await submit(fg, "fg", [{ ...e, challan_wip: 11 }]);
  assert.deepEqual([r.status, r.body.error], [409, "key_mismatch"]);
  assert.equal(count("wip_challan_entries"), 1);
});

test("two requests with the same key at the same moment: one saves, the other is told to wait", async () => {
  fresh();
  const e = line();
  const [a, b] = await Promise.all([submit(fg, "fg", [e]), submit(fg, "fg", [{ ...e }])]);
  const ok = [a, b].filter((r) => r.body.saved), wait = [a, b].filter((r) => r.body.error === "in_progress");
  assert.equal(count("wip_challan_entries"), 1);
  assert.equal(ok.length + wait.length, 2);
  assert.ok(ok.length >= 1);
});

test("the first request died after taking the key: inside a minute 'wait', after it the next request saves it once", async () => {
  fresh();
  const e = line(), now = new Date().toISOString();
  store.table("production_transactions").push({ id: 1, client_key: e.client_key, module: "fg", device_id: MIS, server: "sukhna-dev-1-ls", production_date: TODAY, job_key: "JOB-A", batch: 1, qty: 10, client_at: e.at, entry_id: null, ref: null, submitted_at: now, created_at: now });
  const a = await submit(fg, "fg", [e]);
  assert.deepEqual([a.status, a.body.error], [409, "in_progress"]);
  assert.equal(count("wip_challan_entries"), 0);
  age(e.client_key, 90, "created_at");
  const b = await submit(fg, "fg", [e]);
  assert.equal(b.body.saved, true);
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions"), store.table("production_transactions")[0].entry_id], [1, 1, 1]);
});

test("the challan was saved but its tie to the key was lost: it is found again, not saved again", async () => {
  fresh();
  const e = line(), now = new Date().toISOString();
  store.table("wip_challan_entries").push({ id: 77, production_date: TODAY, kind: "fg", job_key: "JOB-A", job_name: "Job A", batch: 1, qty: 10, client_at: e.at, pact_qty: null });
  store.table("production_transactions").push({ id: 1, client_key: e.client_key, module: "fg", device_id: MIS, server: null, production_date: TODAY, job_key: "JOB-A", batch: 1, qty: 10, client_at: e.at, entry_id: null, ref: null, submitted_at: now, created_at: now });
  const r = await submit(fg, "fg", [e]);
  assert.equal(r.body.items[0].id, 77);
  assert.deepEqual([count("wip_challan_entries"), store.table("production_transactions")[0].entry_id], [1, 77]);
});

test("server interruption: the database is down, then back: the challan is saved once", async () => {
  fresh();
  const e = line();
  store.down(true);
  const a = await submit(fg, "fg", [e]);
  assert.equal(a.body.saved, false);                                    // as before: "not connected", the screen keeps it
  store.down(false);
  const b = await submit(fg, "fg", [e]);
  assert.equal(b.body.saved, true);
  const c = await submit(fg, "fg", [e]);
  assert.equal(c.body.items[0].id, b.body.items[0].id);
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue")], [1, 1]);
});

test("the database fails between taking the key and saving the challan: sent again, it is saved once", async () => {
  fresh();
  const e = line();
  const real = store.handle;
  store.handle = (m, u, h, b) => (m === "POST" && u.startsWith("/rest/v1/wip_challan_entries") ? { status: 503, body: "{}" } : real(m, u, h, b));
  const a = await submit(fg, "fg", [e]);
  assert.equal(a.body.saved, false);
  store.handle = real;
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions")], [0, 1]);
  const b = await submit(fg, "fg", [e]);
  assert.equal(b.body.error, "in_progress");                            // inside the first minute: the first request may still be running
  age(e.client_key, 61, "created_at");
  const c = await submit(fg, "fg", [e]);
  assert.equal(c.body.saved, true);
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions"), count("fg_pact_queue")], [1, 1, 1]);
});

test("an identical challan while the first is still open is refused; once the first is posted a second one is a real second challan", async () => {
  fresh();
  await submit(fg, "fg", [line()]);
  const twin = await submit(fg, "fg", [line()]);
  assert.deepEqual([twin.status, twin.body.error, twin.body.dup, twin.body.refs], [409, "duplicate_open", ["JOB-A|1"], ["DASH-FG-1"]]);
  assert.equal(count("wip_challan_entries"), 1);
  const other = await submit(fg, "fg", [line({ challan_wip: 12 })]);    // another quantity is another challan
  assert.equal(other.body.saved, true);
  store.robot("fg_pact_queue", 1, "done", { pact_doc: "FGRN-26-27/9400" });
  const second = await submit(fg, "fg", [line()]);
  assert.equal(second.body.saved, true);
  assert.equal(count("wip_challan_entries"), 3);
});

test("an identical challan is also refused while the first one's PACT result is not known", async () => {
  fresh();
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT: no FG receipt number read after Post" });
  const twin = await submit(fg, "fg", [line()]);
  assert.equal(twin.body.error, "duplicate_open");
  store.robot("fg_pact_queue", 1, "failed", { note: "Search window did not open: check PACT, then press Retry" });
  assert.equal((await submit(fg, "fg", [line()])).body.saved, true);     // a clear failure: typing it again is allowed, as before
});

test("watch mode: the key is honoured, nothing is refused, what would be refused is written down", async () => {
  fresh({ PRODUCTION_TX_MODE: "watch" });
  const e = line();
  await submit(fg, "fg", [e]); await submit(fg, "fg", [e]);
  assert.equal(count("wip_challan_entries"), 1);
  const twin = await submit(fg, "fg", [line()]);
  assert.equal(twin.body.saved, true);
  assert.match(store.table("production_transactions")[1].watch_note, /would refuse/);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  const r = await call(fg, { action: "retry", entry_id: 1 });
  assert.equal(r.body.status, "pending");                                // not refused in watch mode
  assert.match(store.table("production_transactions")[0].watch_note, /would refuse/);
  assert.equal((await ask(`kind=fg&device=${MIS}`)).mode, "watch");
});

test("Momo Area, a plain browser, no key, or the switch off: exactly as before (and no record)", async () => {
  fresh();
  const momo = line({ device_id: MOMO });
  await submit(wip, "wip", [momo]); await submit(wip, "wip", [momo]);
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions")], [2, 0]);   // the old behaviour, untouched
  const { client_key, ...nokey } = line();
  await submit(fg, "fg", [nokey]);
  const { device_id, ...nodev } = line();
  await submit(fg, "fg", [nodev]);
  assert.equal(count("production_transactions"), 0);
  fresh({ PRODUCTION_TX_MODE: "off" });
  const e = line();
  await submit(fg, "fg", [e]); await submit(fg, "fg", [e]);
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions")], [2, 0]);
  assert.equal((await ask(`kind=fg&device=${MIS}`)).mode, "off");
  fresh({ PRODUCTION_TX_MODE: "on", PRODUCTION_TX_MODE_SP: "off" });
  await submit(sp, "sp", [line({ device_id: COLD })]);
  assert.equal(count("production_transactions"), 0);
});

test("the record table is not there (SQL not run): the challan is saved as before", async () => {
  fresh();
  const real = store.handle;
  store.handle = (m, u, h, b) => (u.startsWith("/rest/v1/production_transactions") ? { status: 404, body: '{"message":"relation does not exist"}' } : real(m, u, h, b));
  const r = await submit(fg, "fg", [line()]);
  assert.deepEqual([r.body.saved, r.body.queued, count("wip_challan_entries"), count("fg_pact_queue")], [true, true, 1, 1]);
  const s = await call(fg, { action: "retry", entry_id: 1 });
  assert.equal(s.body.ok, true);
});

test("MIS Screen and Cold Section stay apart: each challan keeps the server of its own screen, also through Retry", async () => {
  fresh();
  await submit(sp, "sp", [line({ device_id: MIS, item_code: "J1" })]);
  await submit(sp, "sp", [line({ device_id: COLD, item_code: "J2" })]);
  assert.deepEqual(store.table("sp_pact_queue").map((q) => q.server), ["sukhna-dev-1-ls", "sukhna-dev-2-ls"]);
  store.robot("sp_pact_queue", 1, "failed", { note: "nothing saved" }); store.robot("sp_pact_queue", 2, "failed", { note: "nothing saved" });
  await call(sp, { action: "retry", entry_id: 1 }); await call(sp, { action: "retry", entry_id: 2 });
  assert.deepEqual(store.table("sp_pact_queue").map((q) => [q.status, q.server]), [["pending", "sukhna-dev-1-ls"], ["pending", "sukhna-dev-2-ls"]]);
});

test("a challan that was saved but never queued: Send puts it in the line of ITS server, not of nobody", async () => {
  fresh();
  await submit(fg, "fg", [line({ device_id: COLD })]);
  store.t.fg_pact_queue.length = 0;                                      // the queue write had failed
  const r = await call(fg, { action: "retry", entry_id: 1 });
  assert.equal(r.body.status, "pending");
  assert.equal(store.table("fg_pact_queue")[0].server, "sukhna-dev-2-ls");
});

test("Retry: blocked while the PACT result is not known; allowed as before on a clear failure; never touches a row in work", async () => {
  fresh();
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT: PACT asked 'x' after Post" });
  const before = JSON.stringify(store.table("fg_pact_queue")[0]);
  const r = await call(fg, { action: "retry", entry_id: 1 });
  assert.deepEqual([r.status, r.body.error, r.body.view], [409, "blocked", "uncertain"]);
  assert.equal(JSON.stringify(store.table("fg_pact_queue")[0]), before);
  store.robot("fg_pact_queue", 1, "failed", { note: "a PACT pop-up is already open; close it first: check PACT, then press Retry" });
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.status, "pending");
  store.robot("fg_pact_queue", 1, "processing");
  const p = await call(fg, { action: "retry", entry_id: 1 });
  assert.deepEqual([p.body.status, p.body.unchanged], ["processing", true]);
  // WIP and Secondary: the same rule
  await submit(wip, "wip", [line()]); await submit(sp, "sp", [line({ device_id: COLD })]);
  store.robot("wip_pact_queue", 2, "failed", { note: "robot stopped mid-way: check PACT for this challan before pressing Retry" });
  store.robot("sp_pact_queue", 3, "failed", { note: "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry" });
  assert.equal((await call(wip, { action: "retry", entry_id: 2 })).body.error, "blocked");
  assert.equal((await call(sp, { action: "retry", entry_id: 3 })).body.error, "blocked");
});

test("status for the waiting screen: Processing, then Timed Out by the server's clock (written once, with the reason), then the real result", async () => {
  fresh();
  const e = line({ device_id: COLD });
  await submit(sp, "sp", [e]);
  let s = await ask(`kind=sp&device=${COLD}&keys=${e.client_key}`);
  assert.deepEqual([s.mode, s.limit_s, s.items[e.client_key].view, s.items[e.client_key].sub, s.items[e.client_key].server], ["on", 300, "processing", "in_line", "sukhna-dev-2-ls"]);
  store.robot("sp_pact_queue", 1, "processing");
  age(e.client_key, 301);
  const queueBefore = JSON.stringify(store.table("sp_pact_queue")[0]);
  s = await ask(`kind=sp&device=${COLD}&keys=${e.client_key}`);
  assert.deepEqual([s.items[e.client_key].view, s.items[e.client_key].sub, s.items[e.client_key].blocked], ["timed_out", "working", false]);
  const t = store.table("production_transactions")[0];
  assert.match(t.timeout_reason, /still entering it in PACT 5 min after Submit.*nothing was stopped/);
  assert.equal(JSON.stringify(store.table("sp_pact_queue")[0]), queueBefore);        // the timeout changes nothing on the robot's row
  const stamp = t.timed_out_at;
  await call(tx, { action: "timeout", kind: "sp", device: COLD, keys: [e.client_key], reason: "screen wait ended" });
  await ask(`kind=sp&device=${COLD}&date=${TODAY}`);
  assert.equal(store.table("production_transactions")[0].timed_out_at, stamp);       // written once
  store.robot("sp_pact_queue", 1, "done", { pact_doc: "26-27/4634" });                // the robot finished in the background
  s = await ask(`kind=sp&device=${COLD}&date=${TODAY}`);
  assert.deepEqual([s.items["1"].view, s.items["1"].pact_doc, s.items["1"].timed_out_at], ["completed", "26-27/4634", stamp]);
  assert.deepEqual([count("wip_challan_entries"), count("sp_pact_queue")], [1, 1]);
});

test("the screen's own reason is kept when it reports the timeout first", async () => {
  fresh();
  const e = line();
  await submit(fg, "fg", [e]);
  age(e.client_key, 400);
  const r = await call(tx, { action: "timeout", kind: "fg", device: MIS, keys: [e.client_key], reason: "no answer from the server for 5 min (screen offline?)" });
  assert.equal(r.body.noted, 1);
  assert.match(store.table("production_transactions")[0].timeout_reason, /still waiting in the robot queue 5 min after Submit \| screen: no answer from the server/);
  assert.equal((await call(tx, { action: "timeout", kind: "fg", device: MOMO, keys: [e.client_key], reason: "x" })).body.noted, 0);
});

test("a screen that is not listed gets 'off' and no data", async () => {
  fresh();
  await submit(fg, "fg", [line()]);
  const s = await ask(`kind=fg&device=${MOMO}&date=${TODAY}`);
  assert.deepEqual([s.mode, s.items], ["off", undefined]);
  assert.equal((await ask("kind=dispatch")).error, "bad_kind");
});

test("MIS check: only with the mailed code; 'not posted' frees Retry once; the next unknown result is blocked again", async () => {
  fresh({ RESEND_API_KEY: "test", RESEND_FROM: "test@example.test", PRODUCTION_TX_OTP_TO: "mis@example.test" });
  await submit(fg, "fg", [line()]);
  const base = { action: "resolve", kind: "fg", entry_id: 1, origin: MIS, operator: "Ravi" };
  store.robot("fg_pact_queue", 1, "failed", { note: "Search window did not open: check PACT, then press Retry" });
  assert.deepEqual((await call(tx, { ...base, verdict: "not_posted", otp: "send" })).body, { ok: false, error: "not_needed", view: "failed" });
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT: no FG receipt number read after Post" });
  assert.equal((await call(tx, { ...base, verdict: "posted", otp: "send" })).body.error, "doc_needed");
  assert.equal((await call(tx, { ...base, verdict: "not_posted" })).body.error, "otp_needed");          // no code, no decision
  const sent = await call(tx, { ...base, verdict: "not_posted", otp: "send" });
  assert.deepEqual([sent.body.ok, sent.body.to, mails.length], [true, "m**@example.test", 1]);
  assert.deepEqual(mails[0].to, ["mis@example.test"]);
  assert.match(mails[0].subject, /DASH-FG-1 is NOT posted/);
  const code = /monospace">(\d{6})</.exec(mails[0].html)[1];
  assert.ok(!JSON.stringify(store.table("production_tx_codes")).includes(code));                         // only a hash is stored
  const wrong = await call(tx, { ...base, verdict: "not_posted", otp_id: sent.body.otp_id, otp_code: code === "000000" ? "000001" : "000000" });
  assert.deepEqual([wrong.status, wrong.body.error, wrong.body.left], [403, "otp_wrong", 4]);
  assert.equal((await call(tx, { ...base, verdict: "posted", pact_doc: "FGRN-1", otp_id: sent.body.otp_id, otp_code: code })).body.error, "otp_mismatch");   // a code is for ONE decision
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.error, "blocked");
  const ok = await call(tx, { ...base, verdict: "not_posted", otp_id: sent.body.otp_id, otp_code: code });
  assert.deepEqual(ok.body, { ok: true, entry_id: 1, resolution: "not_posted" });
  assert.equal(store.table("fg_pact_queue")[0].status, "failed");                                        // the decision sends nothing: a person presses Retry
  assert.equal((await call(tx, { ...base, verdict: "not_posted", otp_id: sent.body.otp_id, otp_code: code })).body.error, "not_needed");   // used: it no longer needs one
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.status, "pending");
  assert.equal(store.table("production_transactions")[0].resolution, null);                              // used up by that Retry
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT: PACT asked 'x' after Post" });
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.error, "blocked");
});

test("MIS check 'posted': recorded with the PACT number, never sent again, the robot's row is left alone", async () => {
  fresh({ RESEND_API_KEY: "test", RESEND_FROM: "test@example.test", STICKER_REPRINT_OTP_TO: "mis@example.test" });
  await submit(sp, "sp", [line({ device_id: COLD })]);
  store.robot("sp_pact_queue", 1, "failed", { note: "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry" });
  const before = JSON.stringify(store.table("sp_pact_queue")[0]);
  const base = { action: "resolve", kind: "sp", entry_id: 1, origin: COLD, verdict: "posted", pact_doc: "SSP-26-27/4640" };
  const sent = await call(tx, { ...base, otp: "send" });
  const code = /monospace">(\d{6})</.exec(mails[0].html)[1];
  assert.equal((await call(tx, { ...base, otp_id: sent.body.otp_id, otp_code: code })).body.resolution, "posted");
  assert.equal(JSON.stringify(store.table("sp_pact_queue")[0]), before);
  const r = await call(sp, { action: "retry", entry_id: 1 });
  assert.deepEqual([r.status, r.body.error, r.body.view], [409, "blocked", "confirmed_posted"]);
  const s = await ask(`kind=sp&device=${COLD}&date=${TODAY}`);
  assert.deepEqual([s.items["1"].view, s.items["1"].pact_doc], ["confirmed_posted", "SSP-26-27/4640"]);
  assert.equal((await call(tx, { ...base, otp_id: sent.body.otp_id, otp_code: code })).body.error, "not_needed");
});

test("a row left on 'processing': MIS can free it only after 20 minutes; before that nobody can touch it", async () => {
  fresh({ RESEND_API_KEY: "test", RESEND_FROM: "test@example.test", PRODUCTION_TX_OTP_TO: "mis@example.test" });
  const e = line();
  await submit(fg, "fg", [e]);
  store.robot("fg_pact_queue", 1, "processing");
  age(e.client_key, 600);
  const base = { action: "resolve", kind: "fg", entry_id: 1, origin: MIS, verdict: "not_posted" };
  assert.equal((await call(tx, { ...base, otp: "send" })).body.error, "not_needed");                     // 10 minutes: a run could still be saving
  assert.equal(store.table("fg_pact_queue")[0].status, "processing");
  store.table("fg_pact_queue")[0].started_at = new Date(Date.now() - 21 * 60000).toISOString();
  age(e.client_key, 900);
  const sent = await call(tx, { ...base, otp: "send" });
  const code = /monospace">(\d{6})</.exec(mails[0].html)[1];
  assert.equal((await call(tx, { ...base, otp_id: sent.body.otp_id, otp_code: code })).body.ok, true);
  const q = store.table("fg_pact_queue")[0];
  assert.equal(q.status, "failed");
  assert.match(q.note, /MIS checked PACT: NOT posted/);
  assert.equal(q.server, "sukhna-dev-1-ls");
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.status, "pending");
});

test("MIS check without the mail set up: refused, never let through", async () => {
  fresh();
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  const r = await call(tx, { action: "resolve", kind: "fg", entry_id: 1, verdict: "not_posted", otp: "send" });
  assert.deepEqual([r.status, r.body.error], [503, "otp_setup"]);
  assert.equal(mails.length, 0);
  fresh({ PRODUCTION_TX_MODE: "watch", RESEND_API_KEY: "t", RESEND_FROM: "t@example.test", PRODUCTION_TX_OTP_TO: "mis@example.test" });
  assert.equal((await call(tx, { action: "resolve", kind: "fg", entry_id: 1, verdict: "not_posted", otp: "send" })).body.error, "disabled");
});

test("several lines in one Submit: each has its own key; sending the Submit again returns all of them once", async () => {
  fresh();
  const lines = [line({ batch: 1 }), line({ batch: 2 }), line({ batch: 3, challan_wip: 4 })];
  const a = await submit(wip, "wip", lines), b = await submit(wip, "wip", lines);
  assert.deepEqual(b.body.items.map((i) => i.id), a.body.items.map((i) => i.id));
  assert.deepEqual([count("wip_challan_entries"), count("wip_pact_queue"), count("production_transactions")], [3, 3, 3]);
  assert.equal(store.table("production_transactions")[0].server, null);                                  // WIP has no AWS server (office robot), as before
});

/* ---- the points of the independent review (26 Dec) ---- */
const sendCode = async (body) => { const s = await call(tx, { ...body, otp: "send" }); const m = mails.at(-1); return { id: s.body.otp_id, code: m && /monospace">(\d{6})</.exec(m.html)[1], res: s }; };
const MAIL = { RESEND_API_KEY: "test", RESEND_FROM: "test@example.test", PRODUCTION_TX_OTP_TO: "mis@example.test" };

test("review 1: Edit can not wipe 'result not known' (the note) and open Retry; from any screen or browser", async () => {
  fresh();
  await submit(fg, "fg", [line()]); await submit(sp, "sp", [line({ device_id: COLD })]); await submit(wip, "wip", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT: no FG receipt number read after Post" });
  store.robot("sp_pact_queue", 2, "failed", { note: "PACT robot stopped mid-run: check PACT on the AWS box" });
  store.robot("wip_pact_queue", 3, "failed", { note: "robot stopped mid-way: check PACT for this challan before pressing Retry" });
  for (const [mod, id, qty] of [[fg, 1, 10], [sp, 2, 10], [wip, 3, 10]]) {
    const r = await call(mod, { action: "update", entry_id: id, qty });     // the same quantity, as the review tried
    assert.deepEqual([r.status, r.body.error], [409, "blocked"]);
    assert.equal((await call(mod, { action: "retry", entry_id: id })).body.error, "blocked");
  }
  assert.match(store.table("fg_pact_queue")[0].note, /POSTED\?/);
  assert.deepEqual(store.table("wip_challan_entries").map((e) => e.qty), [10, 10, 10]);
  store.robot("fg_pact_queue", 1, "failed", { note: "Search window did not open: check PACT, then press Retry" });
  assert.equal((await call(fg, { action: "update", entry_id: 1, qty: 9 })).body.ok, true);   // a clear failure: Edit as before
  fresh({ PRODUCTION_TX_MODE: "watch" });
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  assert.equal((await call(fg, { action: "update", entry_id: 1, qty: 8 })).body.ok, true);
  assert.match(store.table("production_transactions")[0].watch_note, /Edit .* would refuse/);
});

test("review 4: the database does not answer when the key is looked up / taken: 'not connected', never a blind second save", async () => {
  fresh();
  const e = line();
  await submit(fg, "fg", [e]);                                              // saved; pretend the answer was lost
  const real = store.handle;
  store.handle = (m, u, h, b) => (m === "GET" && u.startsWith("/rest/v1/production_transactions") ? { status: 503, body: "{}" } : real(m, u, h, b));
  const a = await submit(fg, "fg", [e]);
  assert.deepEqual([a.body.saved, a.body.source], [false, "not_connected"]);
  store.handle = (m, u, h, b) => (m === "POST" && u.startsWith("/rest/v1/production_transactions") ? { status: 502, body: "{}" } : real(m, u, h, b));
  const b2 = await submit(fg, "fg", [line({ item_code: "JOB-B" })]);
  assert.deepEqual([b2.body.saved, b2.body.source], [false, "not_connected"]);
  store.handle = real;
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue")], [1, 1]);
  assert.equal((await submit(fg, "fg", [e])).body.items[0].id, 1);
  assert.equal(count("wip_challan_entries"), 1);
});

test("review 4c: saved the old way while the SQL was not run, then the same key comes back after it: taken over, not saved again", async () => {
  fresh();
  const e = line();
  const real = store.handle;
  store.handle = (m, u, h, b) => (u.startsWith("/rest/v1/production_transactions") ? { status: 404, body: '{"code":"PGRST205"}' } : real(m, u, h, b));
  await submit(fg, "fg", [e]);
  store.handle = real;
  assert.deepEqual([count("wip_challan_entries"), count("production_transactions")], [1, 0]);
  const r = await submit(fg, "fg", [e]);
  assert.equal(r.body.items[0].id, 1);
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue"), store.table("production_transactions")[0].entry_id], [1, 1, 1]);
});

test("review 3: switch on but the SQL not run: the status answer says so (the page waits the old way, no 5-minute Paused)", async () => {
  fresh();
  const real = store.handle;
  store.handle = (m, u, h, b) => (u.startsWith("/rest/v1/production_transactions") ? { status: 404, body: '{"code":"PGRST205"}' } : real(m, u, h, b));
  const s1 = await ask(`kind=fg&device=${MIS}&keys=${uuid()}`);
  assert.deepEqual([s1.ok, s1.mode, s1.missing, s1.items], [true, "on", true, {}]);
  store.handle = (m, u, h, b) => (u.startsWith("/rest/v1/production_transactions") ? { status: 503, body: "{}" } : real(m, u, h, b));
  const s2 = await ask(`kind=fg&device=${MIS}&keys=${uuid()}`);
  assert.deepEqual([s2.ok, s2.error], [false, "unavailable"]);              // no answer = Paused, as it should be
  store.handle = real;
});

test("review 6: switch turned off (or the screen taken off the list) while a screen still holds a sent challan: not saved twice", async () => {
  fresh();
  const e = line();
  await submit(fg, "fg", [e]);
  fresh.keep = true;
  process.env.PRODUCTION_TX_MODE = "off";
  const r = await submit(fg, "fg", [e, line({ item_code: "JOB-C" })]);
  assert.deepEqual(r.body.items.map((i) => i.id), [1, 2]);
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue"), count("production_transactions")], [2, 2, 1]);
  process.env.PRODUCTION_TX_MODE = "on"; process.env.PRODUCTION_TX_SCREENS = COLD;      // MIS Screen taken off the list
  await submit(fg, "fg", [e]);
  assert.equal(count("wip_challan_entries"), 2);
});

test("review 7: the MIS 'not posted' decision is used up only when the Retry really went into the robot's line", async () => {
  fresh(MAIL);
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  const base = { action: "resolve", kind: "fg", entry_id: 1, origin: MIS, verdict: "not_posted" };
  const c = await sendCode(base);
  assert.equal((await call(tx, { ...base, otp_id: c.id, otp_code: c.code })).body.ok, true);
  const real = store.handle;
  store.handle = (m, u, h, b) => (m === "PATCH" && u.startsWith("/rest/v1/fg_pact_queue") ? { status: 503, body: "{}" } : real(m, u, h, b));
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.ok, false);
  store.handle = real;
  assert.equal(store.table("production_transactions")[0].resolution, "not_posted");       // still there: no new code needed
  assert.equal((await call(fg, { action: "retry", entry_id: 1 })).body.status, "pending");
  assert.equal(store.table("production_transactions")[0].resolution, null);
});

test("review 8: guesses sent side by side can not share a try; the 5-try limit holds", async () => {
  fresh(MAIL);
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  const base = { action: "resolve", kind: "fg", entry_id: 1, origin: MIS, verdict: "not_posted" };
  const c = await sendCode(base);
  const wrong = String((Number(c.code) + 1) % 1000000).padStart(6, "0");
  const answers = await Promise.all(Array.from({ length: 12 }, () => call(tx, { ...base, otp_id: c.id, otp_code: wrong })));
  const counted = answers.filter((a) => a.body.error === "otp_wrong" || a.body.error === "otp_blocked").length;
  const row = store.table("production_tx_codes")[0];
  assert.ok(row.attempts <= 5 && counted <= 5, `attempts ${row.attempts}, counted ${counted}`);
  assert.equal(counted, row.attempts);
  for (let i = row.attempts; i < 5; i++) await call(tx, { ...base, otp_id: c.id, otp_code: wrong });
  assert.equal((await call(tx, { ...base, otp_id: c.id, otp_code: c.code })).body.error, "otp_blocked");   // even the right code, after 5
  assert.equal(store.table("production_transactions")[0].resolution ?? null, null);
});

test("review 8b: the gap between two code mails is per challan, whatever decision or PACT number is typed", async () => {
  fresh(MAIL);
  await submit(fg, "fg", [line()]);
  store.robot("fg_pact_queue", 1, "failed", { note: "POSTED? check PACT" });
  await sendCode({ action: "resolve", kind: "fg", entry_id: 1, origin: MIS, verdict: "not_posted" });
  const b = await call(tx, { action: "resolve", kind: "fg", entry_id: 1, origin: COLD, verdict: "posted", pact_doc: "FGRN-9", otp: "send" });
  assert.deepEqual([b.status, b.body.error], [429, "otp_wait"]);
  assert.equal(mails.length, 1);
});

test("review 10: two screens, two keys, the identical challan at the same moment: only one is saved", async () => {
  fresh();
  const [a, b] = await Promise.all([submit(fg, "fg", [line()]), submit(fg, "fg", [line({ device_id: COLD })])]);
  assert.equal(count("wip_challan_entries"), 1);
  assert.deepEqual([a, b].map((r) => r.body.saved === true || r.body.error).sort(), [true, "duplicate_open"].sort());
  assert.equal(count("production_transactions"), 1);                        // the refused one's key was given back
});

test("review 10b: a request held up over a minute between taking the key and saving: still one challan, one queue row", async () => {
  fresh();
  const e = line();
  const real = store.handle; let hold = null, release;
  store.handle = (m, u, h, b) => {
    if (m === "POST" && u.startsWith("/rest/v1/wip_challan_entries") && !hold) { hold = new Promise((r) => (release = r)); return hold.then(() => real(m, u, h, b)); }
    return real(m, u, h, b);
  };
  globalThis.fetch = ((f) => async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("http://fake.local")) {
      const r = await store.handle(init.method || "GET", u.slice("http://fake.local".length), init.headers || {}, init.body || "");
      return new Response(r.status === 204 || r.status === 201 && !r.body ? null : r.body, { status: r.status, headers: { "content-type": "application/json" } });
    }
    return f(url, init);
  })(globalThis.fetch);
  const first = submit(fg, "fg", [e]);
  while (!hold) await new Promise((r) => setTimeout(r, 5));
  age(e.client_key, 70, "created_at");                                     // the first request is now "dead" to the others
  const second = await submit(fg, "fg", [e]);
  assert.equal(second.body.saved, true);
  release(); const a = await first;
  store.handle = real;
  assert.equal(a.body.items[0].id, second.body.items[0].id);
  assert.deepEqual([count("wip_challan_entries"), count("fg_pact_queue")], [1, 1]);
});
