// node --test tests/printer-calibrate.test.mjs   ("Calibrate Printer" of the FG and Secondary Packing pages)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { CALIBRATE_TSPL, answerFor, calPrinters, cleanNames, modelOf, setName } from "../src/lib/printer-calibrate.ts";

const NOW = Date.parse("2026-12-24T10:00:00Z"), at = (s) => new Date(NOW - s * 1000).toISOString();
const BR = { name: "Sukhna Print Bridge", connected: true, maker: "", detail: "running" };
const TSC = { name: "TSC TE244", connected: true, maker: "TSC", detail: "USB 1203:0272" };
const TVS = { name: "TVS RP 3230", connected: true, maker: "TVS", detail: "USB 2aaf:0001" };
const scr = (id, printers, o = {}) => ({ id, name: "Screen " + id, kind: "android", last_seen: at(20), printers, ...o });
const cal = (list, names = {}) => calPrinters(list, names, NOW, 120);
const S1 = "TEAT26160179", S2 = "TEAT26240463", S3 = "TEAT26164491";

test("the command measures the roll by itself: no size, no gap, nothing printed", () => {
  assert.equal(CALIBRATE_TSPL.trim(), "GAPDETECT");
});

test("our three printers are always listed; connected ones nobody named yet are asked about, by model", () => {
  const got = cal([scr("a", [TVS, TSC, BR]), scr("b", [TSC, BR], { last_seen: at(500) }), scr("c", [TVS, BR]),
    scr("d", [{ ...TSC, connected: false }, BR]), scr("e", null), scr("f", [TSC, BR], { last_seen: null })]);
  assert.deepEqual(got.printers.map((p) => [p.name, p.model, p.serial, p.key, p.can]), [["TSC 1", "TE244", S1, "", false], ["TSC 2", "TE210", S2, "", false], ["TSC 3", "TE244", S3, "", false]]);
  assert.deepEqual(got.unnamed.map((u) => [u.device_id, u.model, u.fits]), [["a", "TE244", [S1, S3]]]);
  assert.equal(modelOf({ name: "TSC printer", detail: "USB 1203:0274" }), "TE210");
  assert.equal(modelOf({ name: "TSC TE244 (Copy 1)", detail: "ready on USB003" }), "TE244");
  assert.equal(modelOf({ name: "TSC printer" }), "");
});

test("a named printer is connected at its screen and can be calibrated; the other TE244 is then the only choice left", () => {
  const a = scr("a", [TSC, BR]), k = cal([a]).unnamed[0].key, got = cal([a, scr("z", [TSC, BR])], { [k]: S1 });
  assert.deepEqual(got.printers.map((p) => [p.name, p.device_id, p.can]), [["TSC 1", "a", true], ["TSC 2", "", false], ["TSC 3", "", false]]);
  assert.deepEqual(got.unnamed.map((u) => [u.device_id, u.fits]), [["z", [S3]]]);
  const other = cal([scr("a", [{ ...TSC, name: "TSC TE244", detail: "USB 1203:0274" }, BR])], { [k]: S2 });   // a name saved for another place
  assert.equal(other.printers[1].key, "");
});

test("a saved name does not count when the model does not fit", () => {
  const w = scr("w", [{ name: "TSC TE210", connected: true, maker: "TSC", detail: "ready on USB002" }], { kind: "windows" }), k = cal([w]).unnamed[0].key;
  assert.equal(cal([w], { [k]: S1 }).printers[0].key, ""); assert.equal(cal([w], { [k]: S2 }).printers[1].can, true);
});

test("a screen with several sticker printers, or without its bridge, is refused with the reason", () => {
  const four = cal([scr("a", [TSC, TSC, TSC, TSC, BR])]).unnamed;
  assert.equal(four.length, 4); assert.ok(four.every((u) => !u.fits.length && /4 sticker printers/.test(u.why)));
  const a = scr("a", [TSC, { ...BR, connected: false }]), p = cal([a], { [cal([a]).unnamed[0].key]: S3 }).printers[2];
  assert.equal(p.can, false); assert.match(p.why, /Bridge is not running/);
});

test("names: our serials only, one printer in one place", () => {
  assert.deepEqual(cleanNames({ a: S1, b: "TEAT0", c: 5 }), { a: S1 }); assert.deepEqual(cleanNames([1]), {});
  assert.deepEqual(setName({ x: S1, y: S3 }, "z", S1), { y: S3, z: S1 });
  assert.deepEqual(setName({ x: S1, y: S3 }, "x", ""), { y: S3 });
});

test("answers: printed = done; failed keeps the reason; too late = withdrawn", () => {
  const r = (status, s, note = null) => answerFor({ status, note, created_at: at(s) }, NOW);
  assert.deepEqual(r("printed", 5), { status: "done", note: "", withdraw: false });
  assert.equal(r("failed", 5, "no TSC").note, "no TSC");
  assert.equal(r("queued", 59).status, "waiting"); assert.equal(r("sending", 59).status, "waiting");
  assert.deepEqual([r("queued", 61).status, r("queued", 61).withdraw], ["failed", true]);
  assert.match(r("queued", 61).note, /nothing was sent/); assert.match(r("sending", 61).note, /Look at the printer/);
});

const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
async function page(answers, mine = "") {
  const calls = [], timers = []; let el = null, now = NOW;
  const document = { createElement: () => ({ innerHTML: "", remove() { el = null; } }), body: { appendChild: (x) => { el = x; } }, getElementById: () => el };
  const ctx = { window: {}, document, localStorage: { getItem: () => JSON.stringify({ id: mine }) }, setTimeout: (f, ms) => timers.push([f, ms]), Date: { now: () => now }, encodeURIComponent,
    fetch: async (url, o) => { const b = o && o.body ? JSON.parse(o.body) : null; calls.push([url, b]);
      const a = answers(url, b); if (a === "down") throw new Error("down"); return { json: async () => a }; } };
  vm.createContext(ctx); vm.runInContext(readFileSync(new URL("../public/wip/calibrate.js", import.meta.url), "utf8"), ctx);
  ctx.window.calOpen(); await tick();
  return { w: ctx.window, calls, html: () => (el ? el.innerHTML : null), posts: () => calls.filter((c) => c[1]).map((c) => ({ ...c[1] })),
    next: async (ms = 2000) => { now += ms; const t = timers.shift(); if (t) t[0](); await tick(); }, timers };
}
const T = (n, o = {}) => ({ serial: [S1, S2, S3][n - 1], name: "TSC " + n, model: n === 2 ? "TE210" : "TE244", key: "k" + n, device_id: "d" + n, screen: "Scr " + n, can: true, why: "", ...o });
const OFF = { key: "", device_id: "", screen: "", can: false };
const LIST = (printers, unnamed = []) => ({ ok: true, printers, unnamed });

test("dialog: name, model and serial listed; select, then only that one is calibrated; success said", async () => {
  let st = "waiting";
  const p = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? { ok: true, status: st, note: "" } : LIST([T(1), T(2, OFF), T(3)])));
  for (const t of ["TSC 1", "TSC 2", "TSC 3", "TE244", "TE210", S1, S2, S3, "Not connected"]) assert.ok(p.html().includes(t), t);
  p.w.calSend(); p.w.calPick(1); p.w.calSend(); await tick(); assert.deepEqual(p.posts(), []);   // nothing selected / not connected
  p.w.calPick(2); p.w.calSend(); p.w.calSend(); await tick();
  assert.deepEqual(p.posts(), [{ action: "calibrate", serial: S3, key: "k3" }]);                  // pressed twice = sent once
  assert.match(p.html(), /Sending to <b>TSC 3/);
  st = "done"; await p.next(); assert.match(p.html(), /Success:/); assert.equal(p.timers.length, 0);
});

test("dialog: this screen's own printer is selected first; a refused one cannot be selected", async () => {
  const p = await page(() => LIST([T(1, { can: false, why: "This screen has 4" }), T(2), T(3)]), "d2"), sel = () => /aria-label="(TSC \d)[^>]* checked/.exec(p.html())[1];
  assert.equal(sel(), "TSC 2"); assert.match(p.html(), /Scr 2 \(this screen\)/); assert.match(p.html(), /This screen has 4/);
  p.w.calPick(0); assert.equal(sel(), "TSC 2"); p.w.calPick(2); assert.equal(sel(), "TSC 3");
});

test("dialog: a printer not named yet is asked about once, then selected; Change asks again", async () => {
  let named = false;
  const p = await page((u, b) => { if (b) { named = !!b.serial; return { ok: true }; }
    return named ? LIST([T(1), T(2, OFF), T(3, OFF)]) : LIST([T(1, OFF), T(2, OFF), T(3, OFF)], [{ key: "k1", device_id: "d1", screen: "Scr 1", model: "TE244", fits: [S1, S3], why: "" }]); });
  assert.match(p.html(), /Which one is it\?/); assert.doesNotMatch(p.html(), /checked/);
  p.w.calName(0, S1); await tick();
  assert.deepEqual(p.posts(), [{ action: "name", key: "k1", serial: S1 }]); assert.match(p.html(), /aria-label="TSC 1[^>]* checked/); assert.doesNotMatch(p.html(), /Which one/);
  p.w.calForget(0); await tick(); assert.deepEqual(p.posts()[1], { action: "name", key: "k1", serial: "" }); assert.match(p.html(), /Which one is it\?/);
});

test("dialog: every failure is shown, and Calibrate works again after it", async () => {
  for (const [post, status, want] of [[{ ok: false, error: "busy" }, null, /already running/], ["down", null, /not reached/],
    [{ ok: true, id: 7 }, { ok: true, status: "failed", note: "no TSC label <printer>" }, /Failed:.*no TSC label &lt;printer&gt;/]]) {
    const p = await page((u, b) => (b ? post : /id=7/.test(u) ? status : LIST([T(1)])), "d1");
    p.w.calSend(); await tick();
    assert.match(p.html(), want); assert.doesNotMatch(p.html(), /Working/); assert.doesNotMatch(p.html(), /Success/);
  }
  const q = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? "down" : LIST([T(1)])), "d1");
  q.w.calSend(); await tick(); for (let i = 0; i < 50 && q.timers.length; i++) await q.next();
  assert.match(q.html(), /Not confirmed:/);
});

test("dialog: list not readable, closed while working", async () => {
  assert.match((await page(() => "down")).html(), /could not be read/);
  const q = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? { ok: true, status: "waiting" } : LIST([T(1)])), "d1");
  q.w.calSend(); await tick(); q.w.calClose(); assert.equal(q.html(), null); await q.next(); assert.equal(q.html(), null);
});

test("page: one button beside Settings, shown for FG and Secondary only; the two old buttons are gone", () => {
  const html = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8"), bar = readFileSync(new URL("../public/wip/fg-robot.js", import.meta.url), "utf8");
  assert.equal(html.match(/>Calibrate Printer<\/button>/g).length, 1);
  assert.match(html, /id="wipSetBtn"[^\n]*\n\s*<button type="button" id="calBtn" style="display:none"/);
  assert.match(html, /getElementById\('calBtn'\)\.style\.display = \(WK === 'fg' \|\| WK === 'sp'\) && live/);
  assert.doesNotMatch(bar, /calibrate/i);
});
