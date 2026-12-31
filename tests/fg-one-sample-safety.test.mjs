// node --test tests/fg-one-sample-safety.test.mjs
// Owner 31 Dec 2026 safety fixes, through the real /api/fg-inbox POST on a made-up database + file store:
//  1. Batch 1 with no FG yet is refused by the server until its test label is verified (whatever page sent it).
//  2. The one-time 1-unit deduction can never happen twice, even when two screens submit at the same moment.
// Nothing here talks to Supabase, PACT or a printer.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const ROOT = new URL("../", import.meta.url).href;
registerHooks({ resolve: (s, c, n) => {
  if (s.startsWith("@/")) return n(new URL("src/" + s.slice(2) + ".ts", ROOT).href, c);
  try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; }
} });
process.env.SUPABASE_URL = "https://fake.supabase.test"; process.env.SUPABASE_SERVICE_KEY = "fake-key";
process.env.FG_PACT_QUEUE = "on";

const files = new Map(); let db; let nextId;
const reset = () => { files.clear(); nextId = 2000; db = { wip_challan_entries: [], fg_pact_queue: [], fg_print_jobs: [], print_requests: [] }; };
reset();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), m = init.method || "GET";
  const ok = (b, st = 200) => new Response(typeof b === "string" ? b : JSON.stringify(b), { status: st, headers: { "content-type": "application/json" } });
  if (u.hostname !== "fake.supabase.test") return ok({}, 404);
  if (u.pathname.startsWith("/storage/v1/object/fg-robot/")) {
    const p = u.pathname.slice("/storage/v1/object/fg-robot/".length);
    if (m === "POST") {
      await sleep(5);   // both screens are "in flight" together
      if (files.has(p) && init.headers?.["x-upsert"] !== "true") return ok({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, 400);
      files.set(p, init.body); return ok({});
    }
    return files.has(p) ? ok(files.get(p)) : ok({ statusCode: "404", error: "not_found" }, 400);
  }
  const t = u.pathname.split("/").pop(); const tbl = db[t] || (db[t] = []);
  const f = (r) => [...u.searchParams].every(([k, v]) => /^eq\./.test(v) ? String(r[k]) === decodeURIComponent(v.slice(3))
    : /^lt\./.test(v) ? Number(r[k]) < Number(v.slice(3)) : /^in\.\(/.test(v) ? v.slice(4, -1).split(",").includes(String(r[k])) : true);
  if (m === "GET") { await sleep(1); return ok(tbl.filter(f)); }
  if (m === "PATCH") { tbl.filter(f).forEach((r) => Object.assign(r, JSON.parse(init.body))); return ok([]); }
  if (m === "POST") {
    const body = JSON.parse(init.body), list = Array.isArray(body) ? body : [body];
    const out = list.map((r) => { const row = { id: t === "wip_challan_entries" ? nextId++ : tbl.length + 1, created_at: new Date().toISOString(), ...r }; tbl.push(row); return row; });
    return ok(out, 201);
  }
  return ok([]);
};
const O = await import("../src/lib/fg-one-sample.ts");
const { POST } = await import("../src/app/api/fg-inbox/route.ts");
const send = (entries) => POST(new Request("http://x/api/fg-inbox", { method: "POST", body: JSON.stringify({ date: "2026-12-31", kind: "fg", entries }) })).then(async (r) => ({ status: r.status, body: await r.json() }));
const line = (o) => ({ item_code: "A004521", item_name: "Jamun (test)", batch: 1, challan_wip: 10, pact_qty: 0, at: new Date().toISOString(), ...o });
const docFile = (b = 1) => O.osPath("A004521", b);
const verify = () => { const d = JSON.parse(files.get(docFile())); files.set(docFile(), JSON.stringify(O.verifiedDoc(d, "mis", null, "t"))); };
const done = (id) => db.fg_pact_queue.filter((q) => q.entry_id === id).forEach((q) => { q.status = "done"; q.pact_doc = "9500"; });
// Batch 1 with a real quantity the robot posted (so Batch 2 may take one)
const confirmBatch1 = () => { db.wip_challan_entries.push({ id: 900, kind: "fg", job_key: "A004521", batch: 1, qty: 40 }); db.fg_pact_queue.push({ entry_id: 900, status: "done", qty: 40, pact_doc: "9490", note: null }); };
const posted = () => db.wip_challan_entries.map((e) => Number(e.qty));

test("fix 1: Batch 1 with no FG takes no quantity before the test label (an old page or any other sender)", async () => {
  reset();
  const r = await send([line({ challan_wip: 192, client_key: "a1" })]);
  assert.equal(r.status, 409); assert.equal(r.body.error, "sample_required");
  assert.equal(db.wip_challan_entries.length, 0, "nothing saved"); assert.equal(db.fg_pact_queue.length, 0, "nothing queued for PACT");
});

test("fix 1: the test label itself is taken; quantity still refused until MIS verifies", async () => {
  reset();
  const s = await send([line({ challan_wip: 1, one_sample: "sample", client_key: "s1" })]);
  assert.equal(s.status, 200); assert.deepEqual(posted(), [1]);
  const r = await send([line({ challan_wip: 192, client_key: "a2" })]);
  assert.equal(r.body.error, "sample_not_verified"); assert.deepEqual(posted(), [1]);
});

test("fix 1 leaves the rest as before: Batch 2, a batch already in PACT, a batch with earlier challans", async () => {
  reset(); confirmBatch1();   // owner 31 Dec: Batch 2 opens once Batch 1 has a real quantity in PACT (tests/fg-batch-gate.test.mjs)
  assert.equal((await send([line({ batch: 2, challan_wip: 40, client_key: "b2" })])).status, 200);
  assert.equal((await send([line({ challan_wip: 40, pact_qty: 120, client_key: "p1" })])).status, 200, "Punched FG > 0 in PACT");
  reset(); db.wip_challan_entries.push({ id: 1, kind: "fg", job_key: "A004521", batch: 1, qty: 42 });
  assert.equal((await send([line({ challan_wip: 40, client_key: "c1" })])).status, 200, "Batch 1 already has a challan of ours");
  reset();
  assert.equal((await send([line({ batch: 2, challan_wip: 1, one_sample: "sample", client_key: "x" })])).body.error, "sample_qty", "no test label on Batch 2");
});

test("fix 2: two screens send the first quantity at the same moment: the unit is taken off once", async () => {
  reset();
  await send([line({ challan_wip: 1, one_sample: "sample", client_key: "s1" })]); done(2000); verify();
  const [a, b] = await Promise.all([send([line({ challan_wip: 192, client_key: "scrA" })]), send([line({ challan_wip: 100, client_key: "scrB" })])]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const q = posted().slice(1).sort((x, y) => x - y);
  const deducted = (q.includes(191) ? 1 : 0) + (q.includes(99) ? 1 : 0);
  assert.equal(deducted, 1, "exactly one of the two lost 1 unit: " + q.join(","));
  assert.equal(posted().reduce((s, n) => s + n, 0), 1 + 192 + 100 - 1, "PACT total = typed total (the test unit counted once)");
  const reprints = (a.body.one_sample || []).concat(b.body.one_sample || []).filter((x) => x.reprint !== null).length;
  assert.equal(reprints, 1, "the test label reprints once");
});

test("fix 2: the same first quantity sent again (answer lost): the same deduction, never a second one", async () => {
  reset();
  await send([line({ challan_wip: 1, one_sample: "sample", client_key: "s1" })]); done(2000); verify();
  const r1 = await send([line({ challan_wip: 192, client_key: "same" })]);
  const r2 = await send([line({ challan_wip: 192, client_key: "same" })]);
  assert.equal(r1.body.items[0].qty, 191); assert.equal(r2.body.items[0].qty, 191);
  const later = await send([line({ challan_wip: 50, client_key: "later" })]);
  assert.equal(later.body.items[0].qty, 50, "later quantities in full");
});

test("fix 2: two screens press Print Test Label at the same moment: only one 1-unit challan", async () => {
  reset();
  const [a, b] = await Promise.all([send([line({ challan_wip: 1, one_sample: "sample", client_key: "tA" })]), send([line({ challan_wip: 1, one_sample: "sample", client_key: "tB" })])]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.deepEqual(posted(), [1]);
});

test("cleanup: a test label record whose challan was removed (the preview test) no longer counts", async () => {
  reset();
  files.set(docFile(), JSON.stringify(O.sampleDoc("A004521", 1, "DASH-FG-1314", 1314, "2026-12-31", null, "t")));
  files.set(docFile(2), JSON.stringify(O.sampleDoc("A004521", 2, "DASH-FG-1315", 1315, "2026-12-31", null, "t")));
  assert.equal((await send([line({ challan_wip: 192, client_key: "q" })])).body.error, "sample_required", "Batch 1 asks for a fresh test label");
  assert.equal((await send([line({ challan_wip: 1, one_sample: "sample", client_key: "n1" })])).status, 200, "a new test label is taken");
  confirmBatch1();
  assert.equal((await send([line({ batch: 2, challan_wip: 30, client_key: "b2" })])).status, 200, "Batch 2 works as normal");
});
