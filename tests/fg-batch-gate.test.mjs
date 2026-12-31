// node --test tests/fg-batch-gate.test.mjs
// Owner 31 Dec 2026, FG batch-by-batch unlock: Batch 2 only after Batch 1 has a REAL quantity confirmed in PACT (the
// 1-unit test label, a typed number or a challan still with the robot do not count); Batch 3 after Batch 2; and so on.
// The pure rule, then the real /api/fg-inbox POST on a made-up database + file store.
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


const G = await import("../src/lib/fg-batch-gate.ts");
const F = (o) => ({ batch: 1, pactQty: 0, doneQty: 0, anyChallan: false, testPosted: false, ...o });

test("rule: the test label alone, a waiting challan or nothing at all keeps the next batch closed", () => {
  assert.deepEqual(G.batchGate(2, [F({ anyChallan: true, testPosted: true, pactQty: 1 })]), { ok: false, wait: 1 }, "only the test label");
  assert.deepEqual(G.batchGate(2, [F({ anyChallan: true })]), { ok: false, wait: 1 }, "challan still with the robot / failed");
  assert.deepEqual(G.batchGate(2, []), { ok: false, wait: 1 }, "Batch 1 has nothing");
  assert.deepEqual(G.batchGate(1, []), { ok: true }, "Batch 1 itself is not held by this rule");
});
test("rule: a confirmed real quantity opens the next batch; full completion not needed", () => {
  assert.deepEqual(G.batchGate(2, [F({ anyChallan: true, testPosted: true, doneQty: 5 })]), { ok: true });
  assert.deepEqual(G.batchGate(2, [F({ pactQty: 50 })]), { ok: true }, "entered in PACT by hand");
  assert.deepEqual(G.batchGate(2, [F({ pactQty: 2, testPosted: true, anyChallan: true })]), { ok: true }, "1 test + 1 real");
  assert.deepEqual(G.batchGate(3, [F({ doneQty: 5, anyChallan: true }), F({ batch: 2, anyChallan: true })]), { ok: false, wait: 2 }, "Batch 3 waits for Batch 2");
  assert.deepEqual(G.batchGate(3, [F({ doneQty: 5, anyChallan: true }), F({ batch: 2, doneQty: 3, anyChallan: true })]), { ok: true });
  assert.deepEqual(G.batchGate(3, [F({ doneQty: 5, anyChallan: true })]), { ok: true }, "a batch with nothing at all (not issued) is passed over");
});

const ch = (id, batch, qty, status) => { db.wip_challan_entries.push({ id, kind: "fg", job_key: "A004521", batch, qty }); if (status) db.fg_pact_queue.push({ entry_id: id, status, qty, pact_doc: status === "done" ? "95" + id : null, note: null }); };
const sampleRec = (entryId) => files.set(docFile(), JSON.stringify(O.verifiedDoc(O.sampleDoc("A004521", 1, "DASH-FG-" + entryId, entryId, "2026-12-31", null, "t"), "mis", null, "t")));

test("route: Batch 2 refused while Batch 1 has only its posted test label", async () => {
  reset(); ch(10, 1, 1, "done"); sampleRec(10);
  const r = await send([line({ batch: 2, challan_wip: 40, client_key: "b2" })]);
  assert.equal(r.status, 409); assert.equal(r.body.error, "batch_locked"); assert.equal(r.body.wait, 1);
  assert.equal(db.wip_challan_entries.length, 1, "nothing saved"); assert.equal(db.fg_pact_queue.length, 1, "nothing queued");
});
test("route: Batch 2 refused while Batch 1's quantity is still with the robot or failed", async () => {
  reset(); ch(10, 1, 1, "done"); sampleRec(10); ch(11, 1, 191, "processing");
  assert.equal((await send([line({ batch: 2, challan_wip: 40, client_key: "b2" })])).body.error, "batch_locked");
  db.fg_pact_queue.find((q) => q.entry_id === 11).status = "failed";
  assert.equal((await send([line({ batch: 2, challan_wip: 40, client_key: "b2b" })])).body.error, "batch_locked");
});
test("route: Batch 2 opens once Batch 1's real quantity is posted in PACT", async () => {
  reset(); ch(10, 1, 1, "done"); sampleRec(10); ch(11, 1, 191, "done");
  const r = await send([line({ batch: 2, challan_wip: 40, client_key: "b2" })]);
  assert.equal(r.status, 200); assert.equal(r.body.items[0].qty, 40, "Batch 2 posts in full (no test label, no deduction)");
});
test("route: Batch 1 entered in PACT by hand (receipts) opens Batch 2; only the test unit in PACT does not", async () => {
  reset(); db.pact_fg_receipts = [{ job_name: "Jamun (test)", batch_no: 1, qty: 1 }]; ch(10, 1, 1, "done"); sampleRec(10);
  assert.equal((await send([line({ batch: 2, challan_wip: 40, client_key: "b2" })])).body.error, "batch_locked", "1 in PACT = the test label");
  db.pact_fg_receipts[0].qty = 51;
  assert.equal((await send([line({ batch: 2, challan_wip: 40, client_key: "b2c" })])).status, 200);
});
test("route: Batch 3 waits for Batch 2; Batch 1 unchanged", async () => {
  reset(); ch(11, 1, 50, "done"); ch(12, 2, 30, "pending");
  assert.equal((await send([line({ batch: 3, challan_wip: 20, client_key: "b3" })])).body.wait, 2);
  db.fg_pact_queue.find((q) => q.entry_id === 12).status = "done";
  assert.equal((await send([line({ batch: 3, challan_wip: 20, client_key: "b3b" })])).status, 200);
  assert.equal((await send([line({ batch: 1, challan_wip: 20, pact_qty: 50, client_key: "b1" })])).status, 200, "Batch 1 as before");
});
test("page: FG uses the confirmed rule; WIP and Secondary keep their old next-batch rule", async () => {
  const { readFileSync } = await import("node:fs");
  const h = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
  assert.match(h, /var open = WK === 'fg' \? \(prev === undefined \|\| fgConfirmedOf\(prev\) > 0\)\r?\n        : \(prev === undefined\) \|\| wipJobPunched\(prev\) > 0 \|\| wipJobRows\[prev\]\.entries\.length > 0 \|\| wipJobTyped\(prev\) > 0;/);
});
