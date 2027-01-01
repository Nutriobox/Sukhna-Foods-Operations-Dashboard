// node --test tests/fg-one-sample.test.mjs
// FG one-time test label per batch (owner 31 Dec 2026): Punched FG = 0 -> 1 unit posted + 1 sticker + MIS code;
// first quantity X posts X - 1 and reprints the test label once; later quantities in full. Pure rules, then the
// server part on a made-up file store and database. Nothing here talks to Supabase, PACT or a printer.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const ROOT = new URL("../", import.meta.url).href;
registerHooks({ resolve: (s, c, n) => {
  if (s.startsWith("@/")) return n(new URL("src/" + s.slice(2) + ".ts", ROOT).href, c);
  try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; }
} });
process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.SUPABASE_URL = "https://fake.supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fake-key";
const O = await import("../src/lib/fg-one-sample.ts");

const base = O.sampleDoc("A004464", 2, "DASH-FG-1300", 1300, "2026-12-31", "dev-1", "2026-12-31T05:00:00Z");

test("sample: exactly 1 unit, only once per batch", () => {
  assert.deepEqual(O.planLine(null, 1, true, "k1"), { kind: "sample" });
  assert.deepEqual(O.planLine(null, 2, true, "k1"), { kind: "refuse", error: "sample_qty" });
  assert.equal(O.planLine(base, 1, true, "k1").kind, "sample_again");
  assert.deepEqual(O.planLine(O.verifiedDoc(base, "mis", "x", "t"), 1, true, null), { kind: "refuse", error: "sample_exists" });
});

test("nothing typed is taken before the code", () => {
  assert.deepEqual(O.planLine(base, 192, false, "k2"), { kind: "refuse", error: "sample_not_verified" });
});

test("first quantity 192 -> post 191 + reprint once; repeat of the same line = same deduction, no second reprint", () => {
  const v = O.verifiedDoc(base, "mis", "otp1", "t");
  assert.deepEqual(O.planLine(v, 192, false, "k3"), { kind: "first", post: 191, reprint: true });
  const a = O.adjustedDoc(v, 192, "k3", "t2");
  assert.deepEqual(O.planLine(a, 192, false, "k3"), { kind: "first", post: 191, reprint: true });   // reprint not yet queued
  assert.deepEqual(O.planLine({ ...a, reprint_at: "t3" }, 192, false, "k3"), { kind: "first", post: 191, reprint: false });
  // later submissions: in full, never deducted again
  assert.deepEqual(O.planLine({ ...a, reprint_at: "t3" }, 50, false, "k4"), { kind: "normal" });
  assert.deepEqual(O.planLine({ ...a, reprint_at: "t3" }, 192, false, "k5"), { kind: "normal" });
});

test("first quantity of 1 never makes a zero entry", () => {
  const v = O.verifiedDoc(base, "mis", null, "t");
  assert.deepEqual(O.planLine(v, 1, false, "k"), { kind: "refuse", error: "first_is_one" });
});

test("no record = as before (batches already in PACT, old challans like DASH-FG-1225)", () => {
  assert.deepEqual(O.planLine(null, 42, false, "k"), { kind: "normal" });
});

test("file names and views", () => {
  assert.equal(O.osPath("A 1/2", 3), "_print/fgsample/one/4120312f32-3.json");
  assert.equal(O.docOf({ ...base, state: "bad" }), null);
  assert.equal(O.docOf(base).ref, "DASH-FG-1300");
  assert.equal(O.viewOf(null, null, false, false), "none");
  assert.equal(O.viewOf(base, { status: "pending" }, false, false), "posting");
  assert.equal(O.viewOf(base, { status: "failed" }, false, false), "post_failed");
  assert.equal(O.viewOf(base, { status: "done" }, false, false), "printing");
  assert.equal(O.viewOf(base, { status: "done" }, false, true), "print_failed");
  assert.equal(O.viewOf(base, { status: "done" }, true, false), "ready");
});

// ---- server part on a fake store ----
const files = new Map(); const db = { fg_pact_queue: [], fg_print_jobs: [], print_requests: [] }; const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), m = init.method || "GET"; calls.push(m + " " + u.pathname);
  const ok = (b, st = 200) => new Response(typeof b === "string" ? b : JSON.stringify(b), { status: st });
  if (u.pathname.startsWith("/storage/v1/object/fg-robot/")) {
    const p = u.pathname.slice("/storage/v1/object/fg-robot/".length);
    if (m === "POST") { files.set(p, init.body); return ok({}); }
    return files.has(p) ? ok(files.get(p)) : ok('{"error":"not_found"}', 404);
  }
  const t = u.pathname.split("/").pop();
  const f = (r) => [...u.searchParams].every(([k, v]) => k === "select" || k === "order" || k === "limit" || !/^eq\./.test(v) || String(r[k]) === decodeURIComponent(v.slice(3)));
  if (m === "GET") return ok(db[t].filter(f));
  if (m === "PATCH") { db[t].filter(f).forEach((r) => Object.assign(r, JSON.parse(init.body))); return ok(""); }
  if (m === "POST") { db[t].push({ id: db[t].length + 1, ...JSON.parse(init.body) }); return ok(""); }
  return ok("", 400);
};
const S = await import("../src/lib/fg-one-sample-server.ts");

test("server: record round trip, status, and the one reprint", async () => {
  assert.equal(await S.readDoc("A004464", 2), null);
  assert.equal(await S.writeDoc(base), true);
  assert.equal((await S.readDoc("A004464", 2)).ref, "DASH-FG-1300");
  db.fg_pact_queue.push({ entry_id: 1300, status: "processing", pact_doc: null, note: null });
  assert.equal((await S.statusOf(base)).view, "posting");
  db.fg_pact_queue[0].status = "done"; db.fg_pact_queue[0].pact_doc = "9420";
  db.fg_print_jobs.push({ entry_id: 1300, ref: "DASH-FG-1300", status: "pending", note: null, reprints: 0 });
  db.print_requests.push({ id: 1, device_id: "d", kind: "sticker", ref: "DASH-FG-1300", entry_id: 1300, size: "big", file_path: "f.prn", bytes: 9, status: "failed", note: "paper out" });
  let st = await S.statusOf(base); assert.equal(st.view, "print_failed"); assert.equal(st.note, "paper out");
  db.print_requests[0].status = "printed";
  st = await S.statusOf(base); assert.equal(st.view, "ready"); assert.equal(st.pact_doc, "9420");
  const r = await S.reprintSample(O.adjustedDoc(O.verifiedDoc(base, "mis", null, "t"), 192, "k", "t2"));
  assert.equal(r.ok, true);
  assert.equal(db.fg_print_jobs[0].status, "pending"); assert.equal(db.fg_print_jobs[0].reprints, 1);
  assert.equal(db.print_requests.length, 2); assert.equal(db.print_requests[1].status, "queued"); assert.equal(db.print_requests[1].file_path, "f.prn");
  assert.ok(!calls.some((c) => /fg_pact_queue/.test(c) && /^(POST|PATCH)/.test(c)), "never posts in PACT");
});

test("server: the sample reprint is refused when the sample is not posted", async () => {
  const d = O.sampleDoc("X", 1, "DASH-FG-9", 9, "2026-12-31", null, "t");
  assert.deepEqual(await S.reprintSample(d), { ok: false, note: "sample not posted" });
});

test("page: the test label is asked on Batch 1 only (owner 31 Dec go-live word)", async () => {
  const { readFileSync } = await import("node:fs");
  const h = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
  assert.match(h, /function fgOsNeeds\(r, i\)\{ return r\.batch === 1 && wipJobPunched\(i\) === 0/);
});

test("page: the first quantity after a verified test label is checked as typed - 1 against the FG left (owner 31 Dec)", async () => {
  const { readFileSync } = await import("node:fs");
  const h = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
  // owner 1 Jan 2027: the same rule serves Secondary (fgOsOn = FG or Secondary); FG unchanged
  assert.match(h, /function fgOsFirstOff\(r\)\{ return fgOsOn\(\) && !wipIsSample && fgOsView\(r\) === 'verified' \? 1 : 0; \}/);
  assert.match(h, /function fgOsOn\(\)\{ return WK === 'fg' \|\| WK === 'sp'; \}/);
  assert.match(h, /return v - fgOsFirstOff\(r\) > Math\.round\(\(fg - \(wipJobPunched\(x\.i\) \|\| 0\)\) \* 100\) \/ 100 \+ 1e-9;/);
  // the rule as numbers: FG left 206 after the test unit; first quantity 207 fits (206 posted), 208 does not
  const fits = (typed, off, left) => !(typed - off > left + 1e-9);
  assert.equal(fits(207, 1, 206), true); assert.equal(fits(208, 1, 206), false);
  assert.equal(fits(207, 0, 206), false, "later quantities: as typed, as before");
});

test("robot sticker failure counts as failed until the job is asked again (owner 31 Dec, FGRN 9458)", () => {
  const bad = { ok: false, error: "receipt 9458 not opened by number" };
  assert.equal(O.robotFailed({ status: "pending", note: "" }, bad), "receipt 9458 not opened by number");
  assert.equal(O.robotFailed({ status: "pending", note: "reprint requested (test label sticker, automatic retry)" }, bad), null, "retry in progress");
  assert.equal(O.robotFailed({ status: "printed", note: "" }, bad), null);
  assert.equal(O.robotFailed({ status: "pending", note: "" }, { ok: true }), null);
  assert.equal(O.robotFailed({ status: "pending", note: "" }, null), null);
});

test("server: a failed robot sticker shows as print_failed and is asked again once by itself, never posted", async () => {
  const d = O.sampleDoc("A004501", 1, "DASH-FG-1355", 1355, "2026-12-31", null, "t");
  db.fg_pact_queue.push({ entry_id: 1355, status: "done", pact_doc: "9458", note: null });
  db.fg_print_jobs.push({ entry_id: 1355, ref: "DASH-FG-1355", status: "pending", note: "", reprints: 0 });
  files.set("DASH-FG-1355/report.json", JSON.stringify({ sticker: { ok: false, error: "Yes not read on 'Load Document?'" } }));
  await S.writeDoc(d);
  let st = await S.statusOf(d);
  assert.equal(st.view, "print_failed"); assert.match(st.note, /Load Document/);
  const before = calls.filter((c) => /fg_pact_queue/.test(c) && /^(POST|PATCH)/.test(c)).length;
  assert.equal(await S.autoRetrySticker(d), true);
  assert.equal(db.fg_print_jobs.find((j) => j.entry_id === 1355).note, "reprint requested (test label sticker, automatic retry)");
  const again = await S.readDoc("A004501", 1);
  assert.ok(again.auto_retry_at, "written before the retry");
  assert.equal(await S.autoRetrySticker(again), false, "only once");
  st = await S.statusOf(again);
  assert.equal(st.view, "printing", "retry in progress");
  assert.equal(calls.filter((c) => /fg_pact_queue/.test(c) && /^(POST|PATCH)/.test(c)).length, before, "nothing posted in PACT");
});
