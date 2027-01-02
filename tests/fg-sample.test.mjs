// node --test tests/fg-sample.test.mjs
// FG sample stickers before the Batch 1 quantity (owner 2026-12-26: "keep the FG Batch 1 quantity input locked. Enable
// the Sample Stickers button. Allow the operator to print two sample stickers. After successful sample printing,
// automatically unlock the FG Batch 1 quantity input. No separate approval is required." and "They must not create
// any challan, voucher, production receipt, stock movement or inventory entry in PACT.").
// The rules (fg-sample.ts), the server part (fg-sample-server.ts) on a made-up database and file store, and the FG
// page's own lines. Nothing here talks to Supabase, PACT or a printer.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as R from "../src/lib/fg-sample.ts";

const ROOT = new URL("../", import.meta.url).href;
registerHooks({ resolve: (s, c, n) => {
  if (s.startsWith("@/")) return n(new URL("src/" + s.slice(2) + ".ts", ROOT).href, c);
  try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; }
} });

const JOB = "Created by AI - ALOO SAMOSA (125 GMS) 26-12-2026 3.5BATCH";
const SCREEN = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const TODAY = new Date().toISOString().slice(0, 10);
const RECEIPTS = [
  { job_name: "Created by AI - ALOO SAMOSA (125 GMS) 20-12-2026 2BATCH", batch_no: 1, product_code: "FG0101", product_name: "Aloo Samosa (125 Gms)",
    entries: [{ doc: "FGRN-26-27/9100", qty: 40, date: "2026-12-20" }, { doc: "FGRN-26-27/9105", qty: 12, date: "2026-12-20" }] },
  { job_name: "Created by AI - ALOO SAMOSA (125 GMS) 24-12-2026 2BATCH", batch_no: 2, product_code: "FG0101", product_name: "ALOO SAMOSA (125 GMS)",
    entries: [{ doc: "FGRN-26-27/9300", qty: 55, date: "2026-12-24" }, { doc: "FGRN-26-27/9290", qty: 5, date: "2026-12-24" }, { doc: "FGRN-26-27/9400", qty: 0, date: "2026-12-25" }] },
  { job_name: "Created by AI - VEG MOMOS (1 KG) 25-12-2026 4BATCH", batch_no: 1, product_code: "FG0202", product_name: "Veg Momos (1 Kg)",
    entries: [{ doc: "FGRN-26-27/9500", qty: 30, date: "2026-12-25" }] },
];

// ---------------------------------------------------------------- the rules

test("the switch is on only for a clear on", () => {
  for (const v of ["on", "ON", " on "]) assert.equal(R.sampleOn(v), true, v);
  for (const v of [undefined, null, "", "off", "1", "true", "yes", "onn"]) assert.equal(R.sampleOn(v), false, String(v));
});

test("the product of a job is its name without the prefix, the date and the batch count", () => {
  assert.equal(R.productOfJob(JOB), "ALOO SAMOSA (125 GMS)");
  assert.equal(R.productOfJob("created by ai -  Veg  Momos (1 Kg) *Frozen* 01-01-2027 10BATCH"), "VEG MOMOS (1 KG) *FROZEN*");
  assert.equal(R.productOfJob("PANEER TIKKA"), "PANEER TIKKA");
  // 2 Jan 2027: job names with the date written with slashes ("02/01/2027") cut the same way
  assert.equal(R.productOfJob("Created by AI - ORIGINAL VEG MOMOS(32 GMS/500 GMS) 02/01/2027 3BATCH"), "ORIGINAL VEG MOMOS(32 GMS/500 GMS)");
  assert.equal(R.productOfJob("MUTTON ROGAN JOSH (1 KG) 30/09/26 Batch - 2.5"), "MUTTON ROGAN JOSH (1 KG)");
  assert.equal(R.productOfJob("PIZZA BASE (150 GMS/4 PCS) 26-06-2026 Batch - 2"), "PIZZA BASE (150 GMS/4 PCS)");   // a size with a slash stays
  assert.equal(R.productOfJob("CHICKEN FRIED FOR CHICKEN 65 - 16-04-2026 - 2 Batches"), "CHICKEN FRIED FOR CHICKEN 65 -");   // "65 - 16" is no date (as before)
  // names typed by hand in PACT (real ones): the same cut as the jobs list makes
  assert.equal(R.productOfJob("MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS) 23-12-2026 Batch - 3"), "MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS)");
  assert.equal(R.productOfJob("SHAHI PANEER GRAVY - APNI MANDI (1 KG) 24-12-2026 2-batch"), "SHAHI PANEER GRAVY - APNI MANDI (1 KG)");
  assert.equal(R.productOfJob("PANEER BHURJI SAMOSA - APNI MANDI  24-12-2026 1-batch"), "PANEER BHURJI SAMOSA - APNI MANDI");
  assert.equal(R.productLike("MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS)"), "MUTTON*GALOUTI*SUKHAN*40*GMS*480*GMS");
  for (const v of ["", "-", "( )", "A B"]) assert.equal(R.productLike(v), "", "too little to search by: " + v);
  assert.equal(R.productOfJob(""), "");
});

test("the sample is the newest posted receipt of the same product, by date and then by number", () => {
  const hit = R.pickReceipt(RECEIPTS, R.productOfJob(JOB));
  assert.deepEqual({ doc: hit.doc, no: hit.no, qty: hit.qty, code: hit.code, batch: hit.batch }, { doc: "FGRN-26-27/9300", no: 9300, qty: 55, code: "FG0101", batch: 2 });
  assert.equal(R.receiptRef(hit), "FGRN-9300");
  assert.equal(R.pickReceipt(RECEIPTS, "VEG MOMOS (1 KG)").doc, "FGRN-26-27/9500");
  assert.equal(R.pickReceipt(RECEIPTS, "PANEER TIKKA"), null, "another product's receipt is never taken");
  assert.equal(R.pickReceipt(RECEIPTS, ""), null);
  assert.equal(R.pickReceipt(null, "ALOO SAMOSA (125 GMS)"), null);
  // a job name typed by hand differs from the item's name: the earlier jobs with the same job product say what it makes
  const hand = [{ job_name: "MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS) 20-12-2026 Batch - 2", batch_no: 1, product_code: "FG0284", product_name: "Mutton Galouti (40 Gms/480 Gms)",
      entries: [{ doc: "FGRN-26-27/9001", qty: 20, date: "2026-12-20" }] },
    { job_name: "SOMETHING ELSE 24-12-2026 1-batch", batch_no: 1, product_code: "FG0999", product_name: "Mutton Galouti - Sukhan -(40 Gms/480 Gms)",
      entries: [{ doc: "FGRN-26-27/9350", qty: 9, date: "2026-12-24" }] }];
  const g = R.pickReceipt(hand, R.productOfJob("MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS) 26-12-2026 Batch - 3"));
  assert.deepEqual([g.doc, g.code, g.name], ["FGRN-26-27/9001", "FG0284", "Mutton Galouti (40 Gms/480 Gms)"], "the same job product wins over a newer receipt found by item name only");
  assert.equal(R.pickReceipt(hand.slice(1), "MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS)").doc, "FGRN-26-27/9350", "with no such job, the item of exactly that name");
  // a receipt the robot could not open or check is left out: no number, no item code, no quantity
  const odd = [{ job_name: JOB, batch_no: 1, product_code: "", product_name: "ALOO SAMOSA (125 GMS)", entries: [{ doc: "FGRN-26-27/9999", qty: 5, date: "2026-12-26" }] },
    { job_name: JOB, batch_no: 1, product_code: "FG0101", product_name: "ALOO SAMOSA (125 GMS)", entries: [{ doc: "DRAFT", qty: 5, date: "2026-12-26" }, { doc: "FGRN-26-27/9998", qty: -1, date: "2026-12-26" }] }];
  assert.equal(R.pickReceipt(odd, "ALOO SAMOSA (125 GMS)"), null);
});

test("a job's record has one fixed place; a bad date or job has none", () => {
  assert.equal(R.sampleFile("2026-12-26", "JOB/12 A"), "_print/samples/2026-12-26/JOB_12_A.json");
  for (const [d, k] of [["26-12-2026", "J1"], ["2026-12-26", ""], ["2026-12-26", "x".repeat(201)], ["../x", "J1"]]) assert.equal(R.sampleFile(d, k), null);
});

const TRY = { id: "33333333-3333-4333-8333-333333333333", at: "2026-12-26T10:00:00.000Z", doc: "FGRN-26-27/9300", code: "FG0101", product: "ALOO SAMOSA (125 GMS)",
  layout: "FG Label", small: false, device_id: SCREEN, device_name: "MIS Section", by: "Ravi" };
const T0 = Date.parse(TRY.at), MIN = 60000;

test("a sample counts as printed only when the screen itself says printed", () => {
  assert.equal(R.tryNow(TRY, { status: "pending" }, null, T0 + MIN).state, "waiting");
  assert.equal(R.tryNow(TRY, { status: "pending", note: "The robot is opening receipt 9300 in PACT." }, null, T0 + MIN).step, "The robot is opening receipt 9300 in PACT.");
  assert.equal(R.tryNow(TRY, { status: "done" }, null, T0 + 3 * MIN).state, "waiting", "sent by the robot is not printed yet");
  assert.equal(R.tryNow(TRY, { status: "done" }, { status: "queued" }, T0 + 3 * MIN).state, "waiting");
  assert.equal(R.tryNow(TRY, { status: "done" }, { status: "sending" }, T0 + 3 * MIN).state, "waiting");
  assert.equal(R.tryNow(TRY, { status: "done" }, { status: "printed" }, T0 + 3 * MIN).state, "printed");
  assert.equal(R.tryNow(TRY, { status: "done" }, { status: "printed" }, T0 + 40 * MIN).state, "printed", "a late print still counts");
  const f = R.tryNow(TRY, { status: "done" }, { status: "failed", note: "printer is off" }, T0 + 3 * MIN);
  assert.equal(f.state, "failed"); assert.match(f.step, /MIS Section did not print it: printer is off/);
  assert.deepEqual(R.tryNow(TRY, { status: "failed", note: "receipt 9300 not on screen" }, null, T0 + 2 * MIN), { state: "failed", step: "receipt 9300 not on screen" });
  assert.equal(R.tryNow(TRY, { status: "pending" }, null, T0 + R.WAIT_MS + 1).state, "failed", "no answer for too long");
  assert.equal(R.tryNow(TRY, { status: "done" }, { status: "queued" }, T0 + R.WAIT_MS + 1).state, "failed");
  assert.equal(R.tryNow(TRY, null, null, T0 + 5000).state, "waiting", "the request file is being written");
  assert.equal(R.tryNow(TRY, null, null, T0 + 2 * MIN).state, "failed");
});

test("the quantity box opens after a printed sample, a recorded skip, or when PACT has no sticker to show", () => {
  const rec = () => ({ ...R.newRec("2026-12-26", "J1", JOB), tries: [TRY] });
  assert.deepEqual([R.viewOf(null, null).state, R.viewOf(null, null).open], ["new", false]);
  assert.equal(R.viewOf(rec(), { state: "waiting", step: "x" }).open, false);
  const failed = R.viewOf(rec(), { state: "failed", step: "printer is off" });
  assert.deepEqual([failed.open, failed.can_skip, failed.step], [false, true, "printer is off"]);
  assert.equal(R.viewOf(rec(), { state: "printed", step: "Printed" }).open, true);
  for (const how of ["printed", "skipped", "none"]) {
    const v = R.viewOf({ ...rec(), done: { how, at: "2026-12-26T10:05:00.000Z" } }, null);
    assert.deepEqual([v.state, v.open, v.can_skip], [how, true, false]);
  }
});

test("one sample at a time; go on without a sample only after a sample that failed", () => {
  const rec = (n = 1) => ({ ...R.newRec("2026-12-26", "J1", JOB), tries: Array(n).fill(TRY) });
  assert.equal(R.tryRefused(null, null), "");
  assert.equal(R.tryRefused(rec(), { state: "waiting", step: "" }), "waiting");
  assert.equal(R.tryRefused(rec(), { state: "failed", step: "" }), "");
  assert.equal(R.tryRefused(rec(), { state: "printed", step: "" }), "done");
  assert.equal(R.tryRefused({ ...rec(), done: { how: "skipped", at: "x" } }, null), "done");
  assert.equal(R.tryRefused(rec(R.MAX_TRIES), { state: "failed", step: "" }), "too_many");
  assert.equal(R.skipAllowed(null, null), false, "never before a sample was tried");
  assert.equal(R.skipAllowed(R.newRec("2026-12-26", "J1", JOB), null), false);
  assert.equal(R.skipAllowed(rec(), { state: "waiting", step: "" }), false);
  assert.equal(R.skipAllowed(rec(), { state: "printed", step: "" }), false);
  assert.equal(R.skipAllowed(rec(), { state: "failed", step: "" }), true);
});

test("a stored record that is not one is not used", () => {
  assert.equal(R.cleanRec(null), null); assert.equal(R.cleanRec([]), null); assert.equal(R.cleanRec({ date: "x", job_key: "J" }), null);
  const r = R.cleanRec({ date: "2026-12-26", job_key: "J1", tries: [TRY, { id: "no" }, null], done: { how: "approved" } });
  assert.equal(r.tries.length, 1); assert.equal(r.done, null);
});

// ---------------------------------------------------------------- the server part, on a made-up database and file store

process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_KEY = "service-key-for-tests";
const S = await import("../src/lib/fg-sample-server.ts");

const db = { files: {}, receipts: RECEIPTS, entries: [], prints: [], devices: [{ id: SCREEN, name: "MIS Section", active: true }], log: [], down: "" };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)), method = init.method || "GET";
  db.log.push(method + " " + u.pathname);
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  if (db.down && u.pathname.includes(db.down)) return reply({ message: "down" }, 500);
  if (u.pathname === "/storage/v1/object/list/fg-robot") {
    const p = JSON.parse(init.body).prefix;
    return reply(Object.keys(db.files).filter((k) => k.startsWith(p)).map((k) => ({ name: k.slice(p.length) })));
  }
  if (u.pathname.startsWith("/storage/v1/object/fg-robot/")) {
    const path = decodeURIComponent(u.pathname.slice("/storage/v1/object/fg-robot/".length));
    if (method === "POST") { db.files[path] = JSON.parse(init.body); return reply({ Key: path }); }
    return path in db.files ? reply(db.files[path]) : reply({ error: "not_found", message: "Object not found" }, 400);
  }
  assert.equal(method, "GET", "the database is only read: " + u.pathname);
  const table = u.pathname.replace("/rest/v1/", ""), q = u.searchParams, eq = (k) => (q.get(k) || "").replace(/^eq\./, "");
  if (table === "pact_fg_receipts") {
    const m = /^\(job_name\.ilike\.([A-Z0-9*]+),product_name\.ilike\.([A-Z0-9*]+)\)$/.exec(q.get("or") || "");
    assert.ok(m && m[1] === m[2], "the search holds only letters, digits and *: " + q.get("or"));
    const re = new RegExp("^" + m[1].split("*").join(".*") + "$", "i");
    return reply(db.receipts.filter((r) => re.test(r.product_name) || re.test(r.job_name)));
  }
  if (table === "wip_challan_entries") return reply(db.entries.filter((e) => e.kind === eq("kind") && e.production_date === eq("production_date") && e.job_key === eq("job_key") && String(e.batch) === eq("batch")));
  if (table === "print_devices") return reply(db.devices.filter((d) => d.id === eq("id") && d.active));
  if (table === "print_requests") return reply(db.prints.filter((p) => p.ref === eq("ref") && p.device_id === eq("device_id") && p.created_at >= (q.get("created_at") || "").replace(/^gte\./, "")).slice(-1));
  return reply({ message: "no such table " + table }, 404);
};
function fresh(on = true) {
  db.files = {}; db.entries = []; db.prints = []; db.log = []; db.down = ""; db.receipts = RECEIPTS;
  process.env.FG_SAMPLE_FIRST = on ? "on" : ""; process.env.FG_PACT_QUEUE = "on";
}
const ASK = { action: "sample", date: TODAY, job_key: "J1", job_name: JOB, batch: 1, device_id: SCREEN, layout: "AllSure Label", small: true, operator: "Ravi" };
const REC = `_print/samples/${TODAY}/J1.json`;
const reqFiles = () => Object.keys(db.files).filter((k) => k.startsWith("_robot/fg/receipt-prints/"));
const writes = () => db.log.filter((l) => l.startsWith("POST ") && !l.endsWith("/object/list/fg-robot"));

test("switch off: nothing is locked, nothing is read or written", async () => {
  fresh(false);
  assert.deepEqual(await S.samplesFor(TODAY), { ok: true, on: false, items: {} });
  assert.deepEqual(await S.sampleOf(TODAY, "J1"), { ok: true, on: false });
  assert.deepEqual((await S.startSample(ASK)).body, { ok: false, error: "off" });
  assert.deepEqual((await S.skipSample(ASK)).body, { ok: false, error: "off" });
  assert.equal(db.log.length, 0);
  // also off while FG challans do not go to the robot at all (a preview site)
  fresh(); process.env.FG_PACT_QUEUE = "";
  assert.equal((await S.samplesFor(TODAY)).on, false); assert.equal(db.log.length, 0);
});

test("a sample asks the robot for 2 stickers of the product's last receipt, and nothing else", async () => {
  fresh();
  assert.deepEqual(await S.samplesFor(TODAY), { ok: true, on: true, items: {} });
  const a = await S.startSample({ ...ASK, printer: { device_id: SCREEN, serial: "TSC00123" } });
  assert.equal(a.status, 200); assert.deepEqual([a.body.ok, a.body.state, a.body.doc, a.body.device], [true, "waiting", "FGRN-26-27/9300", "MIS Section"]);
  const files = reqFiles(); assert.equal(files.length, 1);
  const req = db.files[files[0]];
  // exactly what the robot's receipt reprint step reads (fg_receipt_print.py clean_request), for 2 stickers
  assert.match(req.id, /^[0-9a-f-]{36}$/); assert.equal(files[0], `_robot/fg/receipt-prints/${req.id}.json`);
  assert.deepEqual({ status: req.status, what: req.what, doc: req.doc, code: req.code, qty: req.qty, device_id: req.device_id, count: req.count, layout: req.layout, small: req.small },
    { status: "pending", what: "stickers", doc: "FGRN-26-27/9300", code: "FG0101", qty: 55, device_id: SCREEN, count: 2, layout: "AllSure Label", small: true });
  assert.match(req.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  const rec = db.files[REC];
  assert.deepEqual([rec.tries.length, rec.tries[0].id, rec.tries[0].by, rec.done], [1, req.id, "Ravi", null]);
  // written: the record, the printer chosen in the popup, the robot's request file. No challan, no queue row, no print job.
  assert.deepEqual(new Set(writes().map((l) => l.replace(/^POST \/storage\/v1\/object\/fg-robot\//, "").replace(/[^/]+$/, ""))),
    new Set([`_print/samples/${TODAY}/`, "_print/choices/", "_robot/fg/receipt-prints/"]));
  assert.ok(writes().every((l) => l.startsWith("POST /storage/v1/object/fg-robot/")), "nothing is written to the database");
  assert.equal(writes().length, 3);
  const v = (await S.samplesFor(TODAY)).items.J1;
  assert.deepEqual([v.state, v.open, v.doc, v.layout, v.small], ["waiting", false, "FGRN-26-27/9300", "AllSure Label", true]);
});

test("the box opens by itself once the screen says the 2 stickers printed; no approval step", async () => {
  fresh();
  const id = (await S.startSample(ASK)).body.id, at = db.files[REC].tries[0].at;
  assert.deepEqual((await S.startSample(ASK)).body, { ok: false, error: "waiting" }, "one sample at a time, also from another screen");
  assert.equal(reqFiles().length, 1);
  db.files[`_robot/fg/receipt-prints/${id}.json`].status = "done";
  assert.equal((await S.sampleOf(TODAY, "J1")).item.open, false, "sent to the screen is not printed yet");
  db.prints.push({ ref: "FGRN-9300", device_id: OTHER, status: "printed", created_at: at });                       // another screen's job
  db.prints.push({ ref: "FGRN-9300", device_id: SCREEN, status: "printed", created_at: "2026-12-01T00:00:00.000Z" }); // an old reprint
  assert.equal((await S.sampleOf(TODAY, "J1")).item.open, false);
  db.prints.push({ ref: "FGRN-9300", device_id: SCREEN, status: "printed", created_at: new Date(Date.parse(at) + 90000).toISOString() });
  const v = (await S.sampleOf(TODAY, "J1")).item;
  assert.deepEqual([v.state, v.open], ["printed", true]);
  assert.equal(db.files[REC].done.how, "printed");
  assert.deepEqual([(await S.samplesFor(TODAY)).items.J1.open, (await S.startSample(ASK)).body.already], [true, true]);
  assert.equal(reqFiles().length, 1, "no second sample once it printed");
});

test("a sample that failed can be printed again, or passed over with the name written down", async () => {
  fresh();
  assert.deepEqual((await S.skipSample(ASK)).body, { ok: false, error: "not_tried" }, "no skip before a sample was tried");
  const id = (await S.startSample(ASK)).body.id;
  assert.deepEqual((await S.skipSample(ASK)).body, { ok: false, error: "waiting" });
  Object.assign(db.files[`_robot/fg/receipt-prints/${id}.json`], { status: "failed", note: "this screen has no printer for this sticker size" });
  const v = (await S.sampleOf(TODAY, "J1")).item;
  assert.deepEqual([v.state, v.open, v.can_skip, v.step], ["failed", false, true, "this screen has no printer for this sticker size"]);
  const again = await S.startSample(ASK);
  assert.equal(again.body.state, "waiting"); assert.equal(reqFiles().length, 2); assert.equal(db.files[REC].tries.length, 2);
  db.files[`_robot/fg/receipt-prints/${again.body.id}.json`].status = "failed";
  assert.deepEqual((await S.skipSample({ ...ASK, operator: "Ravi" })).body, { ok: true, state: "skipped" });
  const d = db.files[REC].done; assert.deepEqual([d.how, d.by], ["skipped", "Ravi"]);
  assert.equal((await S.samplesFor(TODAY)).items.J1.open, true);
});

test("only Batch 1, only before its first FG challan, only on a paired screen", async () => {
  fresh();
  for (const ch of [{ batch: 2 }, { batch: 3 }, { batch: "1a" }, { date: "2020-01-01" }, { job_key: "" }, { job_name: "" }])
    assert.deepEqual([(await S.startSample({ ...ASK, ...ch })).status, reqFiles().length], [400, 0], JSON.stringify(ch));
  assert.deepEqual((await S.startSample({ ...ASK, device_id: "" })).body, { ok: false, error: "no_screen" });
  assert.deepEqual((await S.startSample({ ...ASK, device_id: OTHER })).body, { ok: false, error: "no_screen" }, "a screen that is not paired");
  db.entries.push({ kind: "fg", production_date: TODAY, job_key: "J1", batch: 1 });
  assert.deepEqual((await S.startSample(ASK)).body, { ok: false, error: "not_needed" });
  db.entries = [{ kind: "wip", production_date: TODAY, job_key: "J1", batch: 1 }, { kind: "fg", production_date: TODAY, job_key: "J1", batch: 2 }];
  assert.equal((await S.startSample(ASK)).body.state, "waiting", "a WIP challan or a Batch 2 challan is not Batch 1's FG");
  assert.equal(reqFiles().length, 1);
});

test("a product PACT never received has no sticker to show: the box opens, nothing is asked of the robot", async () => {
  fresh();
  const a = await S.startSample({ ...ASK, job_key: "J9", job_name: "Created by AI - NEW ITEM (1 KG) 26-12-2026 1BATCH" });
  assert.deepEqual(a.body, { ok: true, state: "none" });
  assert.equal(reqFiles().length, 0);
  const v = (await S.samplesFor(TODAY)).items.J9;
  assert.deepEqual([v.state, v.open], ["none", true]);
});

test("when the store or the database cannot be read, nothing is guessed and nothing is asked of the robot", async () => {
  for (const part of ["/storage/v1/object/fg-robot/_print/samples", "pact_fg_receipts", "print_devices", "wip_challan_entries"]) {
    fresh(); db.down = part;
    assert.deepEqual([(await S.startSample(ASK)).status, reqFiles().length], [503, 0], part);
  }
  fresh(); await S.startSample(ASK); db.down = "/storage/v1/object/fg-robot/_robot";
  assert.deepEqual(await S.samplesFor(TODAY), { ok: false, on: true, error: "unavailable" });
  assert.deepEqual(await S.sampleOf(TODAY, "J1"), { ok: false, on: true, error: "unavailable" });
});

// ---------------------------------------------------------------- the FG page

const html = readFileSync(process.env.WIP_PAGE || new URL("../public/wip/index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fn = (name) => {
  const at = html.indexOf("\n  function " + name + "(");
  assert.ok(at >= 0, name + " not found");
  const end = html.indexOf("\n  }\n", at);
  const one = html.slice(at, html.indexOf("\n", at + 1));
  return /\}\s*(\/\/.*)?$/.test(one) && one.split("{").length === one.split("}").length ? one : html.slice(at, end + 4);
};
const needs = (WK, state, o = {}) => new Function("WK", "wipIsSample", "fgSm",
  "var fgSmpOn = " + JSON.stringify(o.sw ?? null) + ";\n" + fn("fgSmFirstOn") + fn("fgSmOf") + fn("fgSmNeeds") + "\nreturn fgSmNeeds('D', 'J1', bn, issued, inPact, punched, entries, ANY);".replace("ANY", o.any ? "true" : "false").replace("bn", o.bn ?? 1).replace("issued", o.issued ?? true)
    .replace("inPact", o.inPact ?? false).replace("punched", o.punched ?? null).replace("entries", JSON.stringify(o.entries ?? [])))(WK, !!o.demo, state);
const ON = { D: { on: true, items: {}, at: 1 } };

test("FG page: Batch 1 before any FG shows the Sample choice; nothing locks the quantity any more", () => {
  // owner 2026-12-30 (third word): samples print AFTER PACT posts Batch 1 (from that new receipt): no lock before the quantity
  for (const st of [ON, { D: { on: true, items: { J1: { state: "waiting", open: false } }, at: 1 } }, {}]) assert.equal(needs("fg", st), false, JSON.stringify(st));
  // where the Sample ON / OFF shows: Batch 1, WIP done, no FG yet (whatever the old sample record says)
  assert.equal(needs("fg", ON, { any: true }), true); assert.equal(needs("fg", {}, { any: true }), true);
  for (const bn of [2, 3, 4, 10]) assert.equal(needs("fg", ON, { bn, any: true }), false, "Batch " + bn + ": no sample choice");
  assert.equal(needs("fg", ON, { issued: false, any: true }), false, "WIP not done: the existing lock, no sample choice");
  assert.equal(needs("fg", ON, { inPact: true, any: true }), false); assert.equal(needs("fg", ON, { punched: 50, any: true }), false);
  assert.equal(needs("fg", ON, { entries: [{ qty: 5 }], any: true }), false, "after the first FG of Batch 1: no sample choice again");
  assert.equal(needs("fg", ON, { demo: true, any: true }), false);
});

test("WIP and Secondary pages: the sample step never applies", () => {
  for (const WK of ["wip", "sp"]) for (const st of [ON, { D: { on: true, items: { J1: { state: "failed", open: false } }, at: 1 } }]) assert.equal(needs(WK, st), false, WK);
  // every call of the new code sits behind the FG check
  assert.match(html, /if \(WK === 'fg' && !wipIsSample && fgSmFirst\(date, /);
  assert.match(html, /var smElig = false;/);   // owner 31 Dec 2026: the Batch 1 note is gone (one-time test label instead)
  assert.match(html, /var smWait = false;/);
  for (const name of ["fgSmApply", "fgSmGo", "fgSmSkip"]) assert.match(fn(name), /if \(WK !== 'fg' \|\| /, name);
  assert.match(html, /setInterval\(function\(\)\{\n    if \(WK !== 'fg' \|\| wipIsSample \|\| document\.hidden/);
});

test("FG page: a waiting Batch 1 keeps its box locked and the later batches open as they do today", () => {
  const gate = (rows) => {
    const els = rows.map(() => ({ disabled: false, placeholder: "", value: "" }));
    // owner 31 Dec 2026: FG next batch = Punched confirmed in PACT (fgConfirmedOf; tests/fg-batch-gate.test.mjs)
    new Function("wipJobRows", "document", "wipJobPunched", "wipJobTyped", "WK", "fgConfirmedOf", fn("wipJobGate") + "\nwipJobGate();")(
      rows, { getElementById: (id) => els[Number(id.replace("jchal-", ""))] }, (i) => rows[i].punched || 0, () => 0, "fg", (i) => rows[i].punched || 0);
    return els.map((e) => !e.disabled);
  };
  const row = (o) => ({ key: "J1", issued: true, entries: [], ...o });
  assert.deepEqual(gate([row({ sample: true }), row({}), row({})]), [false, false, false], "Batch 1 waits for its sample; Batch 2 waits for Batch 1, as today");
  assert.deepEqual(gate([row({}), row({}), row({})]), [true, false, false], "after the sample: exactly the existing rule");
  assert.deepEqual(gate([row({ punched: 50 }), row({}), row({})]), [true, true, false]);
  assert.deepEqual(gate([row({ issued: false }), row({})]), [false, true], "a locked batch still does not hold back the next one (owner 2026-12-05)");
  assert.deepEqual(gate([row({ sample: true }), row({ key: "J2" })]), [false, true], "another job is not held back");
});

test("FG page: the sample asks for 2 stickers through its own action and never through Submit & Print", () => {
  const send = fn("fgSmSend");
  assert.match(send, /action: 'sample', date: date, job_key: r\.key, job_name: r\.name, batch: 1,/);
  assert.doesNotMatch(send + fn("fgSmGo") + fn("fgSmSkip"), /wipJobSubmit|wipPostEntries|fg-inbox|wip-inbox|wip-entries|rpOtpGate/);
  for (const name of ["wipJobSubmitPrint", "wipJobSubmitGo", "wipJobSubmit", "wipPostEntries"]) assert.doesNotMatch(fn(name), /fgSm(Go|Send|Skip|Load|First|Of|Needs|Cell|Apply)\b|smWait/, name + " is not changed by the sample step");   // 2026-12-30: `.sample` is now the Sample stickers ON flag (fg-sample-check)
});
