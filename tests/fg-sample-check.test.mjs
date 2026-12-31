// node --test tests/fg-sample-check.test.mjs
// FG sample stickers after posting (owner 2026-12-30): "if the operator enters 192 units: post exactly 192 in PACT, then
// print 2 sample stickers from the same newly created FG receipt, wait for approval, then print all 192 production
// stickers (total 194). OFF: post 192, print 192 directly." Pure rules, then the server part on a made-up database
// and file store. Nothing here talks to Supabase, PACT or a printer.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as C from "../src/lib/fg-sample-check.ts";

const ROOT = new URL("../", import.meta.url).href;
registerHooks({ resolve: (s, c, n) => {
  if (s.startsWith("@/")) return n(new URL("src/" + s.slice(2) + ".ts", ROOT).href, c);
  try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; }
} });

const te = new TextEncoder(), td = new TextDecoder("latin1");
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
// a picture whose bytes look like commands and line ends: must be skipped by its length
const pic = (k) => { const w = 4, h = 6, b = new Uint8Array(w * h); const fake = te.encode("\nCLS\r\nPRINT 1,1\r\n"); for (let i = 0; i < b.length; i++) b[i] = fake[(i + k) % fake.length]; return cat(te.encode(`BITMAP 10,20,${w},${h},0,`), b, te.encode("\r\n")); };
const head = te.encode("SIZE 100 mm,100 mm\r\nGAP 3 mm,0\r\nDIRECTION 0,0\r\n");
const label = (k) => cat(te.encode("CLS\r\n"), pic(k), te.encode(`TEXT 5,5,"1",0,1,1,"L${k}"\r\nPRINT 1,1\r\n`));
const job = (n, h = head) => cat(h, ...Array.from({ length: n }, (_, k) => label(k)));
const count = (b) => (td.decode(b).match(/TEXT 5,5,"1",0,1,1,"L\d+"/g) || []).length;

test("big (1 sticker a label): 192 typed -> sample = the first 2 labels, the job itself is not changed", () => {
  const s = C.sampleOf(job(192), "big", 192);
  assert.equal(s.ok, true);
  assert.deepEqual([s.labels, s.sampleLabels, s.sampleStickers, s.stickers], [192, 2, 2, 192]);
  assert.equal(count(s.sample), 2);
  assert.match(td.decode(s.sample), /^SIZE 100 mm[\s\S]*"L0"[\s\S]*"L1"/);
  assert.doesNotMatch(td.decode(s.sample), /"L2"/);
});
test("small two across (2 stickers a label): 192 stickers in 96 labels -> sample = 1 label = 2 stickers", () => {
  const s = C.sampleOf(job(96, te.encode("SIZE 100 mm,50 mm\r\n")), "small", 192);
  assert.deepEqual([s.sampleLabels, s.sampleStickers, s.stickers], [1, 2, 192]);
  // odd count: 49 stickers in 25 labels -> still 2 a label
  assert.equal(C.perLabel(25, 49, "small"), 2);
  // a small roll printing one sticker a label (labels = stickers) -> 2 labels
  const one = C.sampleOf(job(42), "small", 42);
  assert.deepEqual([one.sampleLabels, one.sampleStickers], [2, 2]);
  // count unknown: the 25-26 Dec rule (small 2 a label, big 1)
  assert.equal(C.perLabel(10, null, "small"), 2); assert.equal(C.perLabel(10, null, "big"), 1);
});
test("1 sticker typed: the sample is that 1 sticker; the job still prints in full after approval", () => {
  const s = C.sampleOf(job(1), "big", 1);
  assert.deepEqual([s.sampleLabels, s.sampleStickers, s.stickers], [1, 1, 1]);
});
test("a job not understood is never split", () => {
  assert.equal(C.sampleOf(te.encode("hello"), "big", 5).ok, false);
  assert.equal(C.sampleOf(cat(head, te.encode("CLS\r\nTEXT 1,1,\"1\",0,1,1,\"x\"\r\nPRINT 1,20\r\n")), "big", 20).ok, false);
  assert.equal(C.sampleOf(cat(head, te.encode("CLS\r\nBITMAP 1,1,100,100,0,abc")), "big", 1).ok, false);
});
test("which jobs may get a sample: a challan's own first sticker job only", () => {
  const j = (o) => ({ ref: "DASH-FG-12", size: "big", status: "queued", attempts: 0, note: null, ...o });
  assert.equal(C.inScope(j({})), true);
  assert.equal(C.inScope(j({ size: "small" })), true);
  for (const o of [{ ref: "DASH-FG-12-SLIP" }, { size: "slip" }, { ref: "DASH-SP-40" }, { ref: "SSP-4591" }, { ref: "FGRN-9205" }, { ref: "DASH-WIP-5" },
    { status: "sending" }, { attempts: 1 }, { note: "reprint requested on the FG page" }, { note: C.sampleNote(5) }, { note: C.fullNote(5) }])
    assert.equal(C.inScope(j(o)), false, JSON.stringify(o));
});
test("switch per screen, and 'web' for a browser with no screen", () => {
  const D = "911d2096-2405-43e9-bc19-c84346ae85c7";
  assert.equal(C.switchKey(D.toUpperCase()), D); assert.equal(C.switchKey(""), "web"); assert.equal(C.switchKey("x"), "web");
  const s = C.setOn({ devices: { junk: true, web: true } }, D, true);
  assert.deepEqual(s, { devices: { web: true, [D]: true } });
  assert.equal(C.isOn(C.setOn(s, D, false), D), false);
  assert.equal(C.txOnOf({ on: true }), true); assert.equal(C.txOnOf({ on: "yes" }), false); assert.equal(C.txOnOf({}), false);
  assert.equal(C.txPath("DASH-FG-9"), "_print/fgsample/tx/DASH-FG-9.json"); assert.equal(C.txPath("../x"), null);
});
test("notes round-trip; a reason cannot break them; what the page shows", () => {
  const h = C.noteOf({ state: "held", sample: "_print/jobs/a/x-sample.prn", n: "2+192" });
  assert.deepEqual(C.readNote(h), { state: "held", by: "", why: "", sample: "_print/jobs/a/x-sample.prn", n: "2+192" });
  const r = C.readNote(C.noteOf({ ...C.readNote(h), state: "rejected", by: "Rahul", why: "date wrong|sample=evil\nx" }));
  assert.deepEqual([r.state, r.by, r.why, r.sample], ["rejected", "Rahul", "date wrong sample=evil x", "_print/jobs/a/x-sample.prn"]);
  assert.equal(C.readNote("VERIFY held"), null); assert.equal(C.readNote("reprint requested"), null);
  assert.equal(C.heldIdOf(C.sampleNote(281)), 281); assert.equal(C.heldIdOf(C.fullNote(7)), 7);
  assert.deepEqual(C.countsOf("2+192"), { sample: 2, all: 192 });
  const P = { status: "printed" }, Q = { status: "queued" }, F = { status: "failed" };
  assert.equal(C.viewOf("held", null, null), "sample_printing");
  assert.equal(C.viewOf("held", Q, null), "sample_printing");
  assert.equal(C.viewOf("held", F, null), "sample_failed");
  assert.equal(C.viewOf("held", P, null), "awaiting");
  assert.equal(C.viewOf("rejected", P, null), "rejected");
  assert.equal(C.viewOf("approved", P, null), "full_printing");
  assert.equal(C.viewOf("approved", P, F), "full_failed");
  assert.equal(C.viewOf("approved", P, P), "done");
  assert.equal(C.viewOf("nosplit", null, null), "nosplit");
  assert.equal(C.viewOf("nosplit", null, P), "done");
});

// ---------------------------------------------------------------- the server part, on a made-up database and file store

process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_KEY = "service-key-for-tests";
const S = await import("../src/lib/fg-sample-check-server.ts");

const SCREEN = "d0abeb26-bd90-4842-98bd-8ba1ffce3e34";
const db = { files: {}, prints: [], queue: [], pjobs: [], nextId: 100, down: "" };
const unq = (v) => decodeURIComponent(String(v || "")).replace(/^"|"$/g, "");
function match(row, k, v) {
  const m = /^(eq|neq|gt|lt|gte|like|in)\.(.*)$/s.exec(v);
  if (!m) return true;
  const [, op, raw] = m, x = row[k] == null ? "" : String(row[k]);
  if (op === "eq") return x === unq(raw);
  if (op === "neq") return x !== unq(raw);
  if (op === "gt") return Number(x) > Number(raw);
  if (op === "lt") return Number(x) < Number(raw);
  if (op === "gte") return x >= unq(raw);
  if (op === "like") { const re = new RegExp("^" + unq(raw).split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "s"); return re.test(x); }
  if (op === "in") return raw.replace(/^\(|\)$/g, "").split(",").map(unq).includes(x);
  return true;
}
const filt = (list, q) => {
  let out = list.filter((r) => [...q.entries()].every(([k, v]) => ["select", "order", "limit"].includes(k) || match(r, k, v)));
  if ((q.get("order") || "").endsWith(".desc")) out = out.slice().reverse();
  if (q.get("limit")) out = out.slice(0, Number(q.get("limit")));
  return out;
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)), method = init.method || "GET";
  const reply = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  if (db.down && u.pathname.includes(db.down)) return reply({ message: "down" }, 500);
  if (u.pathname.startsWith("/storage/v1/object/fg-robot/")) {
    const path = decodeURIComponent(u.pathname.slice("/storage/v1/object/fg-robot/".length));
    if (method === "POST") { db.files[path] = init.body instanceof Uint8Array || Buffer.isBuffer(init.body) ? new Uint8Array(init.body) : JSON.parse(init.body); return reply({ Key: path }); }
    if (!(path in db.files)) return reply({ error: "not_found", message: "Object not found" }, 400);
    const f = db.files[path];
    return f instanceof Uint8Array ? new Response(f) : reply(f);
  }
  const table = u.pathname.replace("/rest/v1/", ""), q = u.searchParams;
  const list = table === "print_requests" ? db.prints : table === "fg_pact_queue" ? db.queue : table === "fg_print_jobs" ? db.pjobs : null;
  if (!list) return reply({ message: "no such table " + table }, 404);
  if (method === "GET") return reply(filt(list, q));
  if (method === "POST") { const b = JSON.parse(init.body); list.push({ id: db.nextId++, attempts: 0, created_at: new Date().toISOString(), ...b }); return reply("", 201); }
  if (method === "PATCH") { const hit = filt(list, q); for (const r of hit) Object.assign(r, JSON.parse(init.body)); return reply(hit); }
  return reply({ message: "bad" }, 400);
};
const FILE = `_print/jobs/${SCREEN}/DASH-FG-50-small-20261230-101010.prn`;
function fresh(n = 96, stickers = 192) {
  db.files = { [FILE]: job(n, te.encode("SIZE 100 mm,50 mm\r\n")) }; db.prints = []; db.down = ""; db.nextId = 100;
  db.queue = [{ ref: "DASH-FG-50", entry_id: 9050, qty: String(stickers) }]; db.pjobs = [{ entry_id: 9050, small_stickers: stickers, stickers: null }];
  db.prints.push({ id: 99, device_id: SCREEN, kind: "fg", ref: "DASH-FG-50", entry_id: 9050, size: "small", file_path: FILE, bytes: db.files[FILE].length,
    copies: 1, status: "queued", note: null, attempts: 0, created_at: "2026-12-30T10:10:10Z", updated_at: "2026-12-30T10:10:10Z" });
  return db.prints[0];
}
const screenSays = (id, ok, note) => { const r = db.prints.find((x) => x.id === id); r.status = ok ? "printed" : "failed"; r.note = ok ? null : note; };
const queued = () => db.prints.filter((x) => x.status === "queued");

test("ON: the job is held, 2 samples of the same file print first; Approve prints ALL 192 (2 + 192 = 194)", async () => {
  const orig = fresh();
  assert.equal(await S.noteTx("DASH-FG-50", true, SCREEN), true);
  assert.equal(await S.txOn("DASH-FG-50"), true);
  assert.equal(await S.firstJob(orig), true);
  await S.holdForSample({ ...orig });
  const held = db.prints.find((x) => x.id === 99);
  assert.equal(held.status, "cancelled");
  assert.match(held.note, /^FGSAMPLE held\|sample=.*-sample\.prn\|n=2\+192$/);
  const [smp] = queued();
  assert.equal(smp.file_path, FILE.replace(".prn", "-sample.prn"));
  assert.deepEqual([smp.device_id, smp.size, smp.ref, smp.entry_id, smp.note], [SCREEN, "small", "DASH-FG-50", 9050, "FGSAMPLE sample of #99"]);
  assert.equal(count(db.files[smp.file_path]), 1);   // 1 label of 2 stickers
  // before the sample printed: no approval, and Reprint waits
  assert.deepEqual(await S.approve(99, "Rahul"), { ok: false, error: "sample_not_printed" });
  assert.equal(await S.awaitingSample("DASH-FG-50"), true);
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "sample_printing");
  screenSays(smp.id, true);   // the screen's answer also clears the note
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "awaiting");
  assert.deepEqual(await S.approve(99, "Rahul"), { ok: true, state: "approved" });
  assert.deepEqual(await S.approve(99, "Rahul"), { ok: true, state: "approved" });   // pressed twice: printed once
  const full = queued();
  assert.equal(full.length, 1);
  assert.equal(full[0].file_path, FILE);   // the whole job, exactly as the robot made it (192 stickers)
  assert.equal(full[0].bytes, db.files[FILE].length);
  assert.equal(full[0].note, "FGSAMPLE full of #99");
  assert.match(db.prints.find((x) => x.id === 99).note, /^FGSAMPLE approved by Rahul\|/);
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "full_printing");
  assert.equal(await S.awaitingSample("DASH-FG-50"), false);
  screenSays(full[0].id, true);
  const v = (await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50");
  assert.deepEqual([v.view, v.n], ["done", "2+192"]);
  // stickers printed in all: 2 (sample) + 192 (the whole job)
  const printedFiles = db.prints.filter((x) => x.status === "printed").map((x) => x.file_path);
  assert.deepEqual(printedFiles, [FILE.replace(".prn", "-sample.prn"), FILE]);
});

test("the full print failed: Approve again sends it once more", async () => {
  const orig = fresh(); await S.noteTx("DASH-FG-50", true, SCREEN); await S.holdForSample({ ...orig });
  screenSays(queued()[0].id, true); await S.approve(99, "A");
  screenSays(queued()[0].id, false, "printer TEAT stopped accepting data");
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "full_failed");
  assert.deepEqual(await S.approve(99, "A"), { ok: true, state: "approved" });
  assert.equal(queued().length, 1); assert.equal(queued()[0].file_path, FILE);
  assert.deepEqual(await S.approve(99, "A"), { ok: true, state: "approved" });
  assert.equal(queued().length, 1, "not sent twice while one is on its way");
});

test("sample failed or rejected: Print sample again; reject stops the 192", async () => {
  const orig = fresh(); await S.noteTx("DASH-FG-50", true, SCREEN); await S.holdForSample({ ...orig });
  screenSays(queued()[0].id, false, "no paper");
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "sample_failed");
  assert.deepEqual(await S.resample(99), { ok: true, state: "held" });
  assert.deepEqual(await S.resample(99), { ok: true, state: "held" });
  assert.equal(queued().length, 1, "one sample on its way, not two");
  screenSays(queued()[0].id, true);
  assert.deepEqual(await S.reject(99, "Rahul", "Mfg date wrong"), { ok: true, state: "rejected" });
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "rejected");
  assert.deepEqual(await S.approve(99, "Rahul"), { ok: false, error: "not_held" });
  assert.equal(queued().length, 0, "nothing more printed after a rejection");
  assert.equal(await S.awaitingSample("DASH-FG-50"), true);
  assert.deepEqual(await S.resample(99), { ok: true, state: "held" });
  screenSays(queued()[0].id, true);
  assert.deepEqual(await S.approve(99, "Rahul"), { ok: true, state: "approved" });
  assert.equal(queued()[0].file_path, FILE);
});

test("a job that cannot be split: held, nothing printed on a guess; Print all prints it once", async () => {
  fresh(); db.files[FILE] = te.encode("garbage"); const orig = db.prints[0];
  await S.noteTx("DASH-FG-50", true, SCREEN); await S.holdForSample({ ...orig });
  assert.match(db.prints[0].note, /^FGSAMPLE nosplit: /);
  assert.equal(queued().length, 0);
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "nosplit");
  assert.equal((await S.printAll(99, "Rahul")).ok, true);
  assert.equal((await S.printAll(99, "Rahul")).ok, true);
  assert.equal(queued().length, 1); assert.equal(queued()[0].file_path, FILE);
  screenSays(queued()[0].id, true);
  assert.equal((await S.samplesFor(["DASH-FG-50"])).get("DASH-FG-50").view, "done");
  assert.equal(await S.awaitingSample("DASH-FG-50"), false);
});

test("only one call takes a job; a later sticker job of the challan (reprint) is never held", async () => {
  const orig = fresh(); await S.noteTx("DASH-FG-50", true, SCREEN);
  await Promise.all([S.holdForSample({ ...orig }), S.holdForSample({ ...orig })]);
  assert.equal(queued().length, 1, "one sample only");
  assert.equal(await S.firstJob({ id: 500, ref: "DASH-FG-50" }), false);
});

test("OFF / no record: prints as before; record not readable: asked again, never guessed", async () => {
  fresh();
  assert.equal(await S.txOn("DASH-FG-50"), false);
  assert.equal(await S.noteTx("DASH-FG-50", false, SCREEN), true);
  assert.equal(await S.txOn("DASH-FG-50"), false);
  db.down = "/storage/";
  assert.equal(await S.txOn("DASH-FG-50"), undefined);
  assert.equal(await S.readSettings(), undefined);
  db.down = "";
  assert.deepEqual(await S.readSettings(), {});
});

// ---------------------------------------------------------------- the hooks in the routes and the FG page

const src = (p) => readFileSync(new URL(p, ROOT), "utf8");
test("screen jobs endpoint: held only when the challan's own record says ON and it is the first job", () => {
  const r = src("src/app/api/print-devices/route.ts");
  assert.match(r, /if \(fgSampleInScope\(j\)\) \{[\s\S]*fgSampleTxOn\(String\(j\.ref\)\)[\s\S]*fgSampleFirst\(j\)[\s\S]*if \(on === undefined \|\| first === undefined\) continue;[\s\S]*if \(on && first\) \{ await holdForSample/);
});
test("Submit writes ON before the challan is queued; Reprint waits for the sample check", () => {
  const i = src("src/app/api/fg-inbox/route.ts");
  assert.ok(i.indexOf("noteSampleTx(") > 0 && i.indexOf("noteSampleTx(") < i.indexOf("const queued = fgQueueOn()"), "noted before queueing");
  const p = src("src/app/api/fg-print/route.ts");
  assert.match(p, /if \(await awaitingSample\(q\.ref\)\) return json\(\{ ok: false, error: "awaiting_sample" \}\);/);
  assert.ok(p.indexOf("awaitingSample(q.ref)") < p.indexOf("otpStep({ kind: \"fg_challan\", ref: q.ref"), "before any code is asked or anything written");
});
test("the existing 'Sample first' step is kept as it was (owner 2026-12-30, second word)", () => {
  assert.match(src("src/lib/fg-sample-server.ts"), /export const samplesOn = \(\): boolean => sampleOn\(process\.env\.FG_SAMPLE_FIRST\) && fgQueueOn\(\);/);
});
test("Batch 1 sample step switch: OFF per screen, not listed = ON as before", () => {
  const D = "d0abeb26-bd90-4842-98bd-8ba1ffce3e34";
  assert.equal(C.FIRST_OFF_FILE, "_print/fgsample/first-off.json");
  const off = C.setOn({}, D, true);   // listed = OFF
  assert.equal(!C.isOn({}, D), true, "nothing stored: ON");
  assert.equal(!C.isOn(off, D), false);
  assert.equal(!C.isOn(off, "web"), true, "other screens stay ON");
  const p = src("src/app/api/fg-print/route.ts");
  assert.match(p, /fgSampleSetOn\(v, key, body\.on !== true\)/);
  const h = src("public/wip/index.html");
  assert.match(h, /function fgSmFirstOn\(\)\{ return fgSmpOn !== false; \}/);
  // owner 31 Dec 2026: replaced by the one-time 1-unit test label per batch (tests/fg-one-sample.test.mjs): no challan is held any more
  assert.match(h, /function fgSmpForSubmit\(\)\{ return false; \}/);
  assert.match(h, /if \(smpNow && t\.r\.smpElig\) ent\.sample = true;/);
  assert.match(h, /sample: \(smpNow && t\.r\.smpElig\) \|\| undefined/);
  assert.match(h, /if \(!anySwitch\) return false;/);
});
test("Sample ON keeps the screen locked until printed: no Close in sample boxes; the lock comes back by itself", () => {
  const h = src("public/wip/index.html");
  const box = h.slice(h.indexOf("function fgSmpBox("), h.indexOf("function fgSmpAct("));
  assert.doesNotMatch(box, /fgStEnd\(\)/, "no Close / OK in the sample boxes");
  assert.match(h, /buttons: slow && !smpRun \?/);
  assert.match(h, /if \(cb\) cb\(\); fgSmpGuard\(date\); \}\);/);
  const g = h.slice(h.indexOf("function fgSmpGuard("), h.indexOf("function fgSmpGuard(") + 900);
  assert.match(g, /if \(WK !== 'fg' \|\| wipIsSample \|\| fgSt \|\| wipLockBusy\) return;/);
  assert.match(g, /v\.view !== 'done' && String\(v\.device_id \|\| ''\)\.toLowerCase\(\) === dev/);
});
