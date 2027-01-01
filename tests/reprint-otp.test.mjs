// node --test tests/reprint-otp.test.mjs
// Email code (OTP) before a sticker reprint (owner 2026-12-26, "Email OTP Verification for Sticker Reprinting").
// The rules (reprint-otp.ts), then the server part (reprint-otp-server.ts) against a made-up database and a made-up
// mail service: nothing here talks to Supabase or sends a mail.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import * as O from "../src/lib/reprint-otp.ts";

const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const FACTS = { kind: "fg_receipt", ref: "FGRN-26-27/9302", product: "Veg Momos (1 Kg) *Frozen*", batch: "Batch 3", qty: 10, device_id: "11111111-1111-4111-8111-111111111111" };
const SCREEN = "22222222-2222-4222-8222-222222222222";

// ---------------------------------------------------------------- the rules

test("the switch is on only for a clear yes; the MIS address must be one plain address", () => {
  for (const v of ["on", "ON", " on ", "1", "true", "yes"]) assert.equal(O.otpOn(v), true, v);
  for (const v of [undefined, null, "", "off", "0", "no", "watch", "onn"]) assert.equal(O.otpOn(v), false, String(v));
  assert.equal(O.otpTo(" MIS@Example.com "), "mis@example.com");
  for (const v of [undefined, "", "mis", "a@b", "a@b.com, c@d.com", "a b@c.com", "<a@b.com>"]) assert.equal(O.otpTo(v), "", String(v));
  assert.equal(O.otpMask("mis@example.com"), "m**@example.com");
  assert.equal(O.otpMask("production@example.com"), "p******@example.com");
  assert.deepEqual(O.otpRecipients("mis@example.com"), ["mis@example.com", "quality@sukhnafoods.com"]);
  assert.deepEqual(O.otpRecipients("quality@sukhnafoods.com"), ["quality@sukhnafoods.com"], "never twice");
  assert.deepEqual(O.otpRecipients(""), [], "no main address = refused as before");
});

test("a code is 6 digits; anything else typed is not a code", () => {
  for (let i = 0; i < 200; i++) assert.match(O.newOtp(), /^\d{6}$/);
  assert.equal(O.otpShape(" 012 345 "), "012345");
  for (const v of [undefined, "", "12345", "1234567", "12a456", "１２３４５６"]) assert.equal(O.otpShape(v), null, String(v));
});

test("a code belongs to one request: voucher, product, batch, quantity and screen", () => {
  const b = O.otpBind(FACTS);
  assert.match(b, /^[0-9a-f]{64}$/);
  assert.equal(O.otpBind({ ...FACTS }), b);
  assert.equal(O.otpBind({ ...FACTS, ref: "fgrn-26-27/9302" }), b, "letter case of the voucher does not matter");
  for (const ch of [{ qty: 11 }, { qty: 9 }, { ref: "FGRN-26-27/9303" }, { product: "Veg Momos (500 g)" }, { batch: "Batch 4" }, { device_id: SCREEN }, { kind: "fg_challan" }, { doc: "FGRN-26-27/1" }]) {
    assert.notEqual(O.otpBind({ ...FACTS, ...ch }), b, JSON.stringify(ch));
  }
});

test("what is stored is not the code, and is different for every row and request", () => {
  const b = O.otpBind(FACTS), h = O.otpHash("secret", "id-1", b, "123456");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(!h.includes("123456"));
  assert.notEqual(O.otpHash("secret", "id-2", b, "123456"), h);
  assert.notEqual(O.otpHash("secret", "id-1", O.otpBind({ ...FACTS, qty: 11 }), "123456"), h);
  assert.notEqual(O.otpHash("other", "id-1", b, "123456"), h);
  assert.notEqual(O.otpHash("secret", "id-1", b, "123457"), h);
  assert.equal(O.sameHash(h, h), true);
  assert.equal(O.sameHash(h, ""), false);
  assert.equal(O.sameHash("", ""), false);
});

test("verdict: right code once, inside 5 minutes, for the same request only", () => {
  const now = Date.parse("2026-12-26T10:00:00Z"), b = O.otpBind(FACTS), good = O.otpHash("s", "id", b, "111111"), bad = O.otpHash("s", "id", b, "222222");
  const row = { id: "id", bind: b, code_hash: good, expires_at: new Date(now + 60000).toISOString(), attempts: 0, used_at: null, created_at: new Date(now).toISOString() };
  assert.equal(O.otpVerdict(row, b, good, now), "ok");
  assert.equal(O.otpVerdict(row, b, bad, now), "wrong");
  assert.equal(O.otpVerdict(null, b, good, now), "mismatch");
  assert.equal(O.otpVerdict(row, O.otpBind({ ...FACTS, qty: 11 }), good, now), "mismatch");
  assert.equal(O.otpVerdict({ ...row, used_at: new Date(now).toISOString() }, b, good, now), "used");
  assert.equal(O.otpVerdict({ ...row, attempts: O.OTP_MAX_TRIES }, b, good, now), "blocked");
  assert.equal(O.otpVerdict({ ...row, expires_at: new Date(now).toISOString() }, b, good, now), "expired", "at the last second it is over");
  assert.equal(O.otpVerdict({ ...row, expires_at: "not a time" }, b, good, now), "expired");
  assert.equal(O.OTP_MINUTES, 5);
});

test("one mail per request in 30 seconds", () => {
  const now = Date.parse("2026-12-26T10:00:00Z");
  assert.equal(O.otpWaitS(null, now), 0);
  assert.equal(O.otpWaitS(new Date(now - 5000).toISOString(), now), 25);
  assert.equal(O.otpWaitS(new Date(now - 30000).toISOString(), now), 0);
});

test("the mail says exactly what the code lets print; names with < > cannot break it", () => {
  const m = O.otpMail({ ...FACTS, kind: "fg_challan", ref: "DASH-FG-840", doc: "FGRN-26-27/9302", product: "Paneer <b>Momos</b>" }, "MIS Section", "Ravi", "654321", new Date("2026-12-26T09:05:00Z"));
  assert.match(m.subject, /DASH-FG-840 \(FGRN-26-27\/9302\)/);
  assert.match(m.subject, /10 stickers/);
  for (const part of ["654321", "DASH-FG-840 (FGRN-26-27/9302)", "Batch 3", "MIS Section", "Ravi", "5 minutes", "02:35 pm"]) assert.ok(m.html.toLowerCase().includes(part.toLowerCase()), part);
  assert.ok(!m.html.includes("<b>Momos</b>"));
  assert.equal(O.otpWhat(FACTS, "Cold Section"), "FGRN-26-27/9302 · 10 stickers · Cold Section");
});

// ---------------------------------------------------------------- the server part, on a made-up database

process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_KEY = "service-key-for-tests";
const ROOT = new URL("../", import.meta.url).href;
register("data:text/javascript," + encodeURIComponent(
  `export function resolve(s, c, n){ return s.startsWith("@/") ? n(new URL("src/" + s.slice(2) + ".ts", ${JSON.stringify(ROOT)}).href, c) : n(s, c); }`));
const S = await import("../src/lib/reprint-otp-server.ts");

const db = { rows: [], mails: [], calls: 0, mailOk: true, table: true };
const val = (row, col) => row[col];
function match(row, col, cond) {
  const i = cond.indexOf("."), op = cond.slice(0, i), v = cond.slice(i + 1), have = val(row, col);
  if (op === "is") return v === "null" ? have === null || have === undefined : false;
  if (op === "in") return v.slice(1, -1).split(",").includes(String(have));
  const num = typeof have === "number", a = num ? have : String(have ?? ""), b = num ? Number(v) : v;
  return op === "eq" ? a === b : op === "neq" ? a !== b : op === "lt" ? a < b : op === "gt" ? a > b : op === "gte" ? a >= b : false;
}
globalThis.fetch = async (url, init = {}) => {
  db.calls++;
  const u = new URL(String(url)), method = init.method || "GET";
  const reply = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  if (u.host === "api.resend.com") { if (!db.mailOk) return reply({ message: "no" }, 500); db.mails.push(JSON.parse(init.body)); return reply({ id: "mail" }); }
  const table = u.pathname.replace("/rest/v1/", "");
  if (table === "print_devices") return reply([{ id: FACTS.device_id, name: "MIS Section" }, { id: SCREEN, name: "Cold Section" }].filter((d) => match(d, "id", u.searchParams.get("id"))));
  if (table !== O.OTP_TABLE || !db.table) return reply({ message: "no such table" }, 404);
  if (method === "POST") { db.rows.push({ used_at: null, result: null, ...JSON.parse(init.body) }); return reply(null, 201); }
  const skip = new Set(["select", "order", "limit"]);
  let hit = db.rows.filter((r) => [...u.searchParams].every(([k, v]) => skip.has(k) || match(r, k, v)));
  if (method === "PATCH") {
    for (const r of hit) Object.assign(r, JSON.parse(init.body));
    return String(init.headers?.Prefer || "").includes("representation") ? reply(hit) : reply(null, 204);
  }
  if (u.searchParams.get("order") === "created_at.desc") hit = [...hit].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return reply(hit.slice(0, Number(u.searchParams.get("limit") || 1000)));
};
function fresh(on = true) {
  db.rows = []; db.mails = []; db.calls = 0; db.mailOk = true; db.table = true;
  process.env.STICKER_REPRINT_OTP = on ? "on" : "";
  process.env.STICKER_REPRINT_OTP_TO = "mis@example.com";
  process.env.RESEND_API_KEY = "mail-key"; process.env.RESEND_FROM = "Sukhna <no-reply@example.com>";
}
const out = async (step) => ("stop" in step ? { status: step.stop.status, ...(await step.stop.json()) } : { pass: step.pass });
const ask = (f = FACTS, extra = {}) => S.otpStep(f, { otp: "send", origin: SCREEN, operator: "Ravi", ...extra }).then(out);
const mailedCode = () => /letter-spacing:4px[^>]*>(\d{6})</.exec(db.mails.at(-1).html)[1];
const wrongOf = (c) => (c === "000000" ? "000001" : "000000");

test("switch off: nothing is asked, nothing is stored, the reprint passes as before", async () => {
  fresh(false);
  assert.deepEqual(await ask(), { status: 200, ok: true, otp: "off" });
  assert.deepEqual(await out(await S.otpStep(FACTS, {})), { pass: null });
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id: "x", otp_code: "123456" })), { pass: null });
  assert.equal(db.calls, 0, "no database call and no mail");
  await S.otpDone(null, true);
  assert.equal(db.calls, 0);
});

test("switch on: a reprint without a code is refused", async () => {
  fresh();
  for (const b of [{}, { otp_id: "not-an-id", otp_code: "123456" }, { otp_id: crypto.randomUUID(), otp_code: "12345" }, { otp: "check" }]) {
    const r = await out(await S.otpStep(FACTS, b));
    assert.equal(r.ok, false); assert.equal(r.error, "otp_needed"); assert.equal(r.status, 403);
  }
  const r = await out(await S.otpStep(FACTS, { otp_id: crypto.randomUUID(), otp_code: "123456" }));
  assert.equal(r.error, "otp_mismatch", "a code id that does not exist");
  assert.equal(db.mails.length, 0);
});

test("switch on but not set up (no MIS address, no mail key, no table): refused, never passed", async () => {
  fresh(); process.env.STICKER_REPRINT_OTP_TO = "";
  assert.equal((await ask()).error, "otp_setup");
  fresh(); delete process.env.RESEND_API_KEY;
  assert.equal((await ask()).error, "otp_setup");
  fresh(); db.table = false;
  assert.equal((await ask()).error, "otp_setup");
  const r = await out(await S.otpStep(FACTS, { otp_id: crypto.randomUUID(), otp_code: "123456" }));
  assert.equal(r.error, "otp_setup"); assert.equal(r.ok, false);
});

test("send: one mail to MIS, the row is the log, the code itself is stored nowhere", async () => {
  fresh();
  const r = await ask();
  assert.equal(r.ok, true); assert.match(r.otp_id, /^[0-9a-f-]{36}$/); assert.equal(r.valid_s, 300); assert.equal(r.to, "m**@example.com and q******@sukhnafoods.com");
  assert.equal(r.what, "FGRN-26-27/9302 · 10 stickers · MIS Section");
  assert.equal(db.mails.length, 1); assert.deepEqual(db.mails[0].to, ["mis@example.com", "quality@sukhnafoods.com"]);   // owner 1 Jan 2027: same code to quality too
  const code = mailedCode(), row = db.rows[0];
  assert.equal(db.rows.length, 1);
  assert.ok(!JSON.stringify(row).includes(code), "the code is not in the database");
  assert.ok(!JSON.stringify(r).includes(code), "the code is not in the answer to the page");
  assert.deepEqual([row.kind, row.ref, row.product, row.batch, row.qty, row.screen, row.print_screen, row.operator, row.status, row.attempts, row.used_at],
    ["fg_receipt", "FGRN-26-27/9302", FACTS.product, "Batch 3", 10, "Cold Section", "MIS Section", "Ravi", "sent", 0, null]);
  assert.ok(Math.abs(Date.parse(row.expires_at) - Date.now() - 5 * 60000) < 5000, "5 minutes");
});

test("wrong code does not print and is counted; the right code checks, then is used once", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  let r = await out(await S.otpStep(FACTS, { otp: "check", otp_id, otp_code: wrongOf(code) }));
  assert.deepEqual([r.ok, r.error, r.left], [false, "otp_wrong", 4]);
  r = await out(await S.otpStep(FACTS, { otp_id, otp_code: wrongOf(code) }));
  assert.deepEqual([r.ok, r.error, r.left], [false, "otp_wrong", 3]);
  assert.equal(db.rows[0].attempts, 2); assert.equal(db.rows[0].used_at, null);
  r = await out(await S.otpStep(FACTS, { otp: "check", otp_id, otp_code: code }));
  assert.deepEqual(r, { status: 200, ok: true, otp: "right" });
  assert.equal(db.rows[0].used_at, null, "checking does not use the code up");
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id, otp_code: code })), { pass: otp_id });
  assert.equal(db.rows[0].status, "approved"); assert.ok(db.rows[0].used_at);
  await S.otpDone(otp_id, true, "sent to the FG robot");
  assert.equal(db.rows[0].result, "sent to the FG robot");
  for (const b of [{ otp_id, otp_code: code }, { otp: "check", otp_id, otp_code: code }]) assert.equal((await out(await S.otpStep(FACTS, b))).error, "otp_used");
});

test("the same code sent twice at the same moment prints once", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  const both = await Promise.all([S.otpStep(FACTS, { otp_id, otp_code: code }).then(out), S.otpStep(FACTS, { otp_id, otp_code: code }).then(out)]);
  assert.equal(both.filter((x) => x.pass === otp_id).length, 1);
  assert.equal(both.filter((x) => x.error === "otp_used").length, 1);
});

test("a changed quantity, voucher, batch or screen needs a new code", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  for (const ch of [{ qty: 11 }, { qty: 500 }, { ref: "FGRN-26-27/9303" }, { batch: "Batch 4" }, { product: "Other" }, { device_id: SCREEN }, { kind: "sp_voucher" }]) {
    const r = await out(await S.otpStep({ ...FACTS, ...ch }, { otp_id, otp_code: code }));
    assert.equal(r.error, "otp_mismatch", JSON.stringify(ch));
  }
  assert.equal(db.rows[0].used_at, null); assert.equal(db.rows[0].attempts, 0);
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id, otp_code: code })), { pass: otp_id }, "still good for the request it was made for");
});

test("after 5 minutes the right code is refused", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  db.rows[0].expires_at = new Date(Date.now() - 1000).toISOString();
  for (const b of [{ otp: "check", otp_id, otp_code: code }, { otp_id, otp_code: code }]) assert.equal((await out(await S.otpStep(FACTS, b))).error, "otp_expired");
  assert.equal(db.rows[0].status, "expired"); assert.equal(db.rows[0].used_at, null);
});

test("5 wrong codes close the code, even for the right one", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  const seen = [];
  for (let i = 0; i < 5; i++) seen.push((await out(await S.otpStep(FACTS, { otp: "check", otp_id, otp_code: wrongOf(code) }))).error);
  assert.deepEqual(seen, ["otp_wrong", "otp_wrong", "otp_wrong", "otp_wrong", "otp_blocked"]);
  assert.equal(db.rows[0].status, "blocked");
  assert.equal((await out(await S.otpStep(FACTS, { otp_id, otp_code: code }))).error, "otp_blocked");
  assert.equal(db.rows[0].used_at, null);
});

test("asked again inside 30 seconds: no second mail, the same code; later: a new code and the old one is dead", async () => {
  fresh();
  const a = await ask(), codeA = mailedCode();
  const again = await ask();
  assert.equal(again.otp_id, a.otp_id); assert.equal(again.same, true); assert.ok(again.again_in > 0 && again.again_in <= 30); assert.ok(again.valid_s <= 300 && again.valid_s > 290);
  assert.equal(db.mails.length, 1);
  db.rows[0].created_at = new Date(Date.now() - 31000).toISOString();
  const b = await ask(), codeB = mailedCode();
  assert.notEqual(b.otp_id, a.otp_id); assert.equal(db.mails.length, 2); assert.equal(db.rows.length, 2);
  assert.equal(db.rows[0].status, "replaced");
  assert.equal((await out(await S.otpStep(FACTS, { otp_id: a.otp_id, otp_code: codeA }))).error, "otp_expired");
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id: b.otp_id, otp_code: codeB })), { pass: b.otp_id });
  // every new reprint needs a fresh code: the used one does not come back
  db.rows[1].created_at = new Date(Date.now() - 31000).toISOString();
  const c = await ask();
  assert.notEqual(c.otp_id, b.otp_id); assert.equal(db.mails.length, 3);
});

test("a code closed by wrong tries is not handed out again inside the 30 seconds", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  for (let i = 0; i < 5; i++) await S.otpStep(FACTS, { otp: "check", otp_id, otp_code: wrongOf(code) });
  const r = await ask();
  assert.equal(r.error, "otp_wait"); assert.ok(r.wait_s > 0); assert.equal(db.mails.length, 1);
});

test("the mail could not be sent: no code is left open", async () => {
  fresh(); db.mailOk = false;
  const r = await ask();
  assert.deepEqual([r.ok, r.error], [false, "otp_mail"]);
  assert.equal(db.rows[0].status, "mail_failed");
  assert.ok(Date.parse(db.rows[0].expires_at) <= Date.now());
});

test("too many codes in 10 minutes (all screens together) are refused", async () => {
  fresh();
  for (let i = 0; i < O.OTP_BURST; i++) assert.equal((await ask({ ...FACTS, ref: `FGRN-26-27/${1000 + i}` })).ok, true);
  const r = await ask({ ...FACTS, ref: "FGRN-26-27/2000" });
  assert.deepEqual([r.ok, r.error], [false, "otp_busy"]);
  assert.equal(db.mails.length, O.OTP_BURST);
});

test("the server could not queue the reprint: the code is given back; queued: it stays used", async () => {
  fresh();
  const { otp_id } = await ask(), code = mailedCode();
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id, otp_code: code })), { pass: otp_id });
  await S.otpDone(otp_id, false);
  assert.deepEqual([db.rows[0].status, db.rows[0].used_at], ["sent", null]);
  assert.match(db.rows[0].result, /not sent/);
  assert.deepEqual(await out(await S.otpStep(FACTS, { otp_id, otp_code: code })), { pass: otp_id });
  await S.otpDone(otp_id, true);
  assert.equal((await out(await S.otpStep(FACTS, { otp_id, otp_code: code }))).error, "otp_used");
});

// ---------------------------------------------------------------- where it is wired in (and where it must not be)

test("routes: the three sticker reprints ask for the code before they write; slips and Submit never do", () => {
  const fg = src("src/app/api/fg-print/route.ts"), sp = src("src/app/api/sp-reprint/route.ts");
  assert.equal(fg.split("await otpStep(").length - 1, 3);   // + owner 31 Dec: MIS verifies the 1-unit test label (onesample_verify)
  assert.ok(fg.slice(fg.indexOf(`body?.action === "onesample_verify"`)).indexOf(`st.view !== "ready"`) < fg.slice(fg.indexOf(`body?.action === "onesample_verify"`)).indexOf("await otpStep("), "code only after post + print");
  assert.equal(sp.split("await otpStep(").length - 1, 1);
  const part = (s, from, to) => { const a = s.indexOf(from), b = s.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, from); return s.slice(a, b); };
  const receipt = part(fg, `body?.action === "reprint_receipt"`, `body?.action === "receipt_slip"`);
  assert.ok(receipt.indexOf(`if (what === "stickers") {`) < receipt.indexOf("await otpStep("), "only in the stickers branch of a receipt");
  assert.ok(receipt.indexOf("await otpStep(") < receipt.indexOf("noteChoice(") && receipt.indexOf("await otpStep(") < receipt.indexOf("putJson("));
  assert.ok(!part(receipt, `if (what === "slip") {`, `let otpPass`).includes("otp"));
  const challan = fg.slice(fg.indexOf(`body?.action === "reprint") {`));
  assert.ok(challan.indexOf("await otpStep(") < challan.indexOf("noteChoice(") && challan.indexOf("await otpStep(") < challan.indexOf(`method: "PATCH"`));
  for (const [from, to] of [[`body?.action === "receipt_slip"`, `body?.action === "result"`], [`body?.action === "stickers"`, `body?.action === "reprint_slip"`], [`body?.action === "reprint_slip"`, `body?.action === "reprint") {`]]) {
    assert.ok(!part(fg, from, to).toLowerCase().includes("otp"), from);
  }
  const post = sp.slice(sp.indexOf("export async function POST"));
  assert.ok(post.indexOf("robot_offline") < post.indexOf("await otpStep(") && post.indexOf("await otpStep(") < post.indexOf("noteChoice(") && post.indexOf("await otpStep(") < post.indexOf("putJson("));
  assert.ok(!src("src/app/api/wip-print/route.ts").toLowerCase().includes("otp"), "WIP print route is not touched");
});

test("page: the code box is asked by the three sticker reprints only", () => {
  const page = src("public/wip/index.html");
  assert.equal(page.split("rpOtpGate('").length - 1, 3);   // fgOsVerify (test label check) asks through fgOsUrl() (owner 1 Jan 2027: FG and Secondary)
  assert.equal(page.split("rpOtpGate(fgOsUrl(),").length - 1, 1);
  assert.ok(page.includes("function fgOsUrl(){ return WK === 'sp' ? '/api/sp-inbox' : '/api/fg-print'; }"));
  const fn = (name) => { const a = page.indexOf(`function ${name}(`); assert.ok(a >= 0, name); return page.slice(a, page.indexOf("\n  function ", a + 10)); };
  assert.ok(fn("fgReprintGo").includes("rpOtpGate('/api/fg-print'"));
  assert.ok(fn("fgRcptSend").includes("rpOtpGate('/api/fg-print'"));
  assert.ok(fn("spRpSend").includes("rpOtpGate('/api/sp-reprint'"));
  assert.ok(fn("fgOsVerify").includes("rpOtpGate(fgOsUrl(), body"));
  assert.ok(fn("fgRcptSend").indexOf("if (what !== 'stickers'){ fgRcptSendGo(x, what, body, dev); return; }") < fn("fgRcptSend").indexOf("rpOtpGate("), "a receipt slip leaves before the code");
  for (const name of ["fgReprintSlip", "fgReprintSlipGo", "wipReprint", "wipReprintGo", "wipRcptSend", "wipRcptOpen", "wipLockShow"]) assert.ok(!fn(name).includes("rpOtp"), name);
  assert.ok(!/otp_code[^\n]*localStorage|localStorage[^\n]*otp_code/.test(page), "a typed code is not kept on the screen");
});
