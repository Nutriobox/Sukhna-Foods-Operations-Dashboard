// Secondary Packing one-time test carton (owner 1 Jan 2027), tested end to end on the REAL routes
// (/api/sp-inbox and /api/print-devices) with an in-memory stand-in for the database and the file store:
// nothing here reaches the live site, PACT or a robot.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const alias = registerHooks({ resolve(spec, ctx, next) {
  if (spec === "next/server") return next("next/server.js", ctx);
  if (/^\.\.?\/[^.]*$/.test(spec) && !/node_modules/.test(ctx.parentURL || "")) return next(spec + ".ts", ctx);
  return spec.startsWith("@/") ? next(new URL("../src/" + spec.slice(2) + ".ts", import.meta.url).href, ctx) : next(spec, ctx);
} });
process.env.SUPABASE_URL = "http://db.test"; process.env.SUPABASE_SERVICE_KEY = "k"; process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
process.env.SP_PACT_QUEUE = "on";
delete process.env.STICKER_REPRINT_OTP; delete process.env.PRODUCTION_TX_MODE; delete process.env.SP_STICKER_DOUBLE;

const label = (i) => `SIZE 101.6 mm,100 mm\r\nCLS\r\nTEXT 10,10,"3",0,1,1,"CARTON ${i}"\r\nPRINT 1,1\r\n`;
const prn = (n) => new TextEncoder().encode(Array.from({ length: n }, (_, i) => label(i)).join(""));
const stickersIn = (bytes) => { const t = new TextDecoder().decode(bytes); return (t.match(/\nPRINT 1,1\r\n/g) || []).length + 2 * (t.match(/\nPRINT 1,2\r\n/g) || []).length; };

/** A tiny PostgREST + Storage stand-in: tables with eq / in / gt / not.is.null filters, order, limit; storage with create-only files. */
function fakeDb() {
  const T = { wip_challan_entries: [], sp_pact_queue: [], print_requests: [], print_devices: [], screen_servers: [] }, files = new Map();
  let id = 100;
  const J = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const match = (row, q) => {
    for (const [k, v] of q) {
      if (["select", "order", "limit", "on_conflict", "token_hash"].includes(k)) continue;
      const val = row[k];
      if (v.startsWith("eq.")) { if (String(val) !== decodeURIComponent(v.slice(3))) return false; }
      else if (v.startsWith("gt.")) { if (!(Number(val) > Number(v.slice(3)))) return false; }
      else if (v.startsWith("in.(")) { if (!v.slice(4, -1).split(",").map(decodeURIComponent).includes(String(val))) return false; }
      else if (v === "not.is.null") { if (val === null || val === undefined) return false; }
    }
    return true;
  };
  const fetchFake = async (url, o = {}) => {
    const u = new URL(String(url)), m = (o.method || "GET").toUpperCase(), path = decodeURIComponent(u.pathname);
    if (path.startsWith("/storage/v1/object/sign/")) return J({ signedURL: "/signed/" + path.split("/fg-robot/")[1] });
    if (path.startsWith("/storage/v1/object/fg-robot/")) {
      const p = path.split("/fg-robot/")[1];
      if (m === "POST") {
        if (files.has(p) && (o.headers || {})["x-upsert"] === "false") return J({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, 400);
        const b = o.body; files.set(p, typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b)); return J({ Key: p });
      }
      return files.has(p) ? new Response(files.get(p)) : J({ error: "not_found", message: "Object not found" }, 400);
    }
    if (path.startsWith("/rest/v1/")) {
      const table = path.slice(9), q = [...u.searchParams.entries()];
      if (!T[table]) return J([]);
      if (m === "POST") {
        const list = [].concat(JSON.parse(o.body));
        const ignore = /ignore-duplicates/.test((o.headers || {}).Prefer || "");
        const out = [];
        for (const r of list) {
          if (table === "sp_pact_queue" && T[table].some((x) => x.entry_id === r.entry_id)) { if (ignore) continue; return J({ message: "duplicate" }, 409); }
          const row = { id: ++id, created_at: new Date().toISOString(), ...r }; T[table].push(row); out.push(row);
        }
        return J(out, 201);
      }
      let got = T[table].filter((r) => match(r, q));
      if (m === "PATCH") { const ch = JSON.parse(o.body); got.forEach((r) => Object.assign(r, ch)); return J(got); }
      const ord = u.searchParams.get("order");
      if (ord) { const [c, d] = ord.split("."); got = got.slice().sort((a, b) => (a[c] > b[c] ? 1 : -1) * (d === "desc" ? -1 : 1)); }
      const lim = Number(u.searchParams.get("limit")); if (lim) got = got.slice(0, lim);
      const sel = u.searchParams.get("select");
      if (sel && sel !== "*") { const cols = sel.split(","); got = got.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))); }
      return J(got);
    }
    return J({});
  };
  return { T, files, fetchFake };
}

const KEY = "A009999", JOB = "Created by AI - TEST PARATHA - APNI MANDI (8 PKT/CARTON) 01-01-2027 30-CARTON SECONDARY", DATE = new Date().toISOString().slice(0, 10);
const DEVICE = "11111111-2222-3333-4444-555555555555";
let seq = 0;
const line = (qty, extra = {}) => ({ item_code: KEY, item_name: JOB, batch: 1, challan_wip: qty, pact_qty: 0, client_key: "ck-" + (++seq), device_id: DEVICE, ...extra });

async function withDb(fn) {
  const db = fakeDb(), old = globalThis.fetch;
  globalThis.fetch = db.fetchFake;
  try {
    const inbox = await import("../src/app/api/sp-inbox/route.ts");
    const devices = await import("../src/app/api/print-devices/route.ts");
    const post = async (body) => { const r = await inbox.POST(new Request("http://x/api/sp-inbox", { method: "POST", body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
    const get = async (qs) => (await inbox.GET(new Request("http://x/api/sp-inbox?" + qs))).json();
    const submit = (lines) => post({ date: DATE, kind: "sp", entries: [].concat(lines) });
    /** the robot posts a queued challan in PACT and hands PACT's stickers (one per carton) to the screen */
    const robotPosts = (entryId, sspNo, cartons) => {
      const q = db.T.sp_pact_queue.find((x) => x.entry_id === entryId);
      Object.assign(q, { status: "done", pact_doc: `26-27/${sspNo}`, pact_qty: cartons, finished_at: new Date().toISOString() });
      const file = `_print/jobs/${DEVICE}/DASH-SP-${entryId}-big-1.prn`;
      db.files.set(file, prn(cartons));
      db.T.print_requests.push({ id: 9000 + entryId, device_id: DEVICE, kind: "fg", ref: `DASH-SP-${entryId}`, entry_id: null, size: "big", file_path: file, bytes: 1, copies: 1, status: "queued",
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(), attempts: 0, note: null });
    };
    /** the screen collects its queued jobs: stickers that really print, per ref */
    db.T.print_devices.push({ id: DEVICE, name: "Cold Section", kind: "android", active: true, last_seen: new Date().toISOString(), printers: [], app_version: "android 1.1.0", token_hash: "x" });
    const screen = async () => {
      const r = await devices.GET(new Request("http://x/api/print-devices?jobs=1", { headers: { "x-device-token": "t".repeat(40) } }));
      const d = await r.json(), out = {};
      for (const j of d.jobs || []) {
        const p = j.url.split("/signed/")[1];
        const row = db.T.print_requests.find((x) => x.id === j.id);
        out[row.ref] = (out[row.ref] || 0) + stickersIn(db.files.get(p));
        row.status = "printed";
      }
      return out;
    };
    await fn({ db, post, get, submit, robotPosts, screen });
  } finally { globalThis.fetch = old; }
}

test("spec example: 30 cartons -> PACT 30 in total, 1 test sticker + 60 production stickers = 61", async () => {
  await withDb(async ({ db, post, get, submit, robotPosts, screen }) => {
    // 1. Punched 0: the quantity is refused until the test carton is verified (whatever page sends it)
    let r = await submit(line(30));
    assert.equal(r.status, 409); assert.equal(r.error, "sample_required");
    assert.equal(db.T.wip_challan_entries.length, 0);
    // 2. Print Test Label & Verify: 1 carton, queued for the robot, its sticker marked "print once"
    r = await submit(line(1, { one_sample: "sample" }));
    assert.equal(r.ok, true); const sampleId = r.items[0].id;
    assert.equal(db.T.sp_pact_queue.find((q) => q.entry_id === sampleId).qty, 1);
    assert.equal((await get(`onesample=1&keys=${KEY}|1`)).items[`${KEY}|1`].view, "posting");
    // a second test carton (other screen / second tap) is refused
    r = await submit(line(1, { one_sample: "sample" }));
    assert.equal(r.error, "sample_exists");
    // 3. MIS code before it is posted and printed: refused
    r = await post({ action: "onesample_verify", job_key: KEY, batch: 1, job_name: JOB });
    assert.equal(r.error, "not_ready");
    // the robot posts it (SSP 5001) and PACT's 1 sticker goes to the screen: it prints ONCE (not doubled)
    robotPosts(sampleId, 5001, 1);
    assert.deepEqual(await screen(), { [`DASH-SP-${sampleId}`]: 1 });
    assert.equal((await get(`onesample=1&keys=${KEY}|1`)).items[`${KEY}|1`].view, "ready");
    // 4. MIS code (switch off in this test = passes): verified, the box opens
    r = await post({ action: "onesample_verify", job_key: KEY, batch: 1, job_name: JOB });
    assert.equal(r.state, "verified");
    // 6. first quantity 30: PACT gets 29; the test carton's own sticker goes out again as a production reprint
    const first = line(30);
    r = await submit(first);
    assert.equal(r.ok, true); assert.equal(r.items[0].qty, 29); assert.equal(r.items[0].typed, 30);
    assert.equal(r.one_sample[0].reprint, true);
    const firstId = r.items[0].id;
    assert.equal(db.T.sp_pact_queue.find((q) => q.entry_id === firstId).qty, 29);
    robotPosts(firstId, 5002, 29);
    const printed = await screen();
    // 7. 58 stickers for the 29 cartons + 2 for the test carton (no code, no PACT entry)
    assert.deepEqual(printed, { "SSP-5001": 2, [`DASH-SP-${firstId}`]: 58 });
    const pact = db.T.sp_pact_queue.filter((q) => q.status === "done").reduce((s, q) => s + q.pact_qty, 0);
    assert.equal(pact, 30);
    assert.equal(1 + 2 + 58, 61);
    assert.equal(db.T.sp_pact_queue.length, 2);   // no PACT entry for the 2 production stickers of the test carton
    // the same Submit again (answer lost): refused, nothing new saved or deducted
    r = await submit({ ...first });
    assert.equal(r.error, "sample_first_saved");
    assert.equal(db.T.wip_challan_entries.length, 2);
    // later quantities: normal posting and doubling
    r = await submit({ ...line(5), pact_qty: 30 });
    assert.equal(r.items[0].qty, 5);
    robotPosts(r.items[0].id, 5003, 5);
    assert.deepEqual(await screen(), { [`DASH-SP-${r.items[0].id}`]: 10 });
    // the test carton's quantity can never be changed
    r = await post({ action: "update", entry_id: sampleId, qty: 3 });
    assert.equal(r.error, "sample_qty");
  });
});

test("two screens at once get one test carton and one deduction; a failed first save keeps the deduction", async () => {
  await withDb(async ({ db, post, submit, robotPosts, screen }) => {
    const [a, b] = await Promise.all([submit(line(1, { one_sample: "sample" })), submit(line(1, { one_sample: "sample" }))]);
    assert.equal([a, b].filter((x) => x.ok).length, 1);
    const sampleId = (a.ok ? a : b).items[0].id;
    robotPosts(sampleId, 6001, 1); await screen();
    assert.equal((await post({ action: "onesample_verify", job_key: KEY, batch: 1, job_name: JOB })).state, "verified");
    const [x, y] = await Promise.all([submit(line(12)), submit(line(12))]);
    // exactly ONE of the two takes the carton off; the other is told to wait, or (its challan saved later) posts in full
    const got = [x, y].map((v) => v.ok ? v.items[0].qty : v.error).sort();
    assert.ok(JSON.stringify(got) === JSON.stringify([11, 12]) || JSON.stringify(got) === JSON.stringify([11, "sample_busy"]), JSON.stringify(got));
    assert.equal(db.T.wip_challan_entries.filter((e) => e.qty === 11).length, 1);
  });
  // the first save failed after the deduction was claimed: the next Submit is still the first quantity (qty - 1)
  await withDb(async ({ db, post, submit, robotPosts, screen }) => {
    const s = await submit(line(1, { one_sample: "sample" }));
    robotPosts(s.items[0].id, 7001, 1); await screen();
    await post({ action: "onesample_verify", job_key: KEY, batch: 1, job_name: JOB });
    const oldFetch = globalThis.fetch;
    globalThis.fetch = async (u, o = {}) => (String(u).includes("/rest/v1/wip_challan_entries") && (o.method || "GET") === "POST") ? new Response("{}", { status: 500 }) : oldFetch(u, o);
    const f = await submit(line(20));
    globalThis.fetch = oldFetch;
    assert.notEqual(f.saved, true);
    assert.equal(db.T.wip_challan_entries.length, 1);
    const doc = JSON.parse(new TextDecoder().decode([...db.files.entries()].find(([p]) => /_print\/spsample\/one\/[0-9a-f]+-1\.json$/.test(p))[1]));
    doc.adjusted_at = new Date(Date.now() - 3 * 60 * 1000).toISOString();   // 3 minutes later
    db.files.set([...db.files.keys()].find((p) => /_print\/spsample\/one\/[0-9a-f]+-1\.json$/.test(p)), new TextEncoder().encode(JSON.stringify(doc)));
    const g = await submit(line(20));
    assert.equal(g.ok, true); assert.equal(g.items[0].qty, 19);
  });
});

test("jobs already started are as before: PACT has cartons, or a challan of ours exists", async () => {
  await withDb(async ({ db, submit }) => {
    let r = await submit({ ...line(8), pact_qty: 4 });
    assert.equal(r.ok, true); assert.equal(r.items[0].qty, 8);
    assert.equal(db.T.wip_challan_entries.length, 1);
    r = await submit(line(3));          // Punched still 0 on the page, but our challan exists: normal
    assert.equal(r.ok, true); assert.equal(r.items[0].qty, 3);
    r = await submit({ ...line(2), batch: 2 });   // other batches: never a test carton
    assert.equal(r.ok, true);
  });
});

test.after(() => alias.deregister());
