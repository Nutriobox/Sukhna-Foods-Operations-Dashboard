// node --test tests/printer-calibrate.test.mjs   ("Calibrate Printer" of the FG and Secondary Packing pages)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { CALIBRATE_TSPL, answerFor, calPrinters, cleanRoles, setRole } from "../src/lib/printer-calibrate.ts";

const NOW = Date.parse("2026-12-24T10:00:00Z"), at = (s) => new Date(NOW - s * 1000).toISOString();
const BR = { name: "Sukhna Print Bridge", connected: true, maker: "", detail: "running" };
const TSC = { name: "TSC TE244", connected: true, maker: "TSC", detail: "USB 1203:0272" };
const TVS = { name: "TVS RP 3230", connected: true, maker: "TVS", detail: "USB 2aaf:0001" };
const scr = (id, printers, o = {}) => ({ id, name: "Screen " + id, kind: "android", last_seen: at(20), printers, ...o });
const cal = (list, roles = {}) => calPrinters(list, roles, NOW, 120);

test("the command measures the roll by itself: no size, no gap, nothing printed", () => {
  assert.equal(CALIBRATE_TSPL.trim(), "GAPDETECT");
});

test("list: only sticker printers connected now, on screens online now", () => {
  const got = cal([scr("a", [TVS, TSC, BR]), scr("b", [TSC, BR], { last_seen: at(500) }), scr("c", [TVS, BR]),
    scr("d", [{ ...TSC, connected: false }, BR]), scr("e", null), scr("f", [TSC, BR], { last_seen: null })]);
  assert.deepEqual(got.map((p) => [p.device_id, p.name, p.can, p.role]), [["a", "TSC TE244", true, null]]);
});

test("a screen with several sticker printers, or without its bridge, is refused with the reason", () => {
  const four = cal([scr("a", [TSC, TSC, TSC, TSC, BR])]);
  assert.equal(four.length, 4); assert.ok(four.every((p) => !p.can && /4 sticker printers/.test(p.why)));
  assert.equal(new Set(four.map((p) => p.key)).size, 4);
  assert.match(cal([scr("a", [TSC, { ...BR, connected: false }])])[0].why, /Bridge is not running/);
  assert.equal(cal([scr("w", [{ name: "TSC TE210", connected: true, maker: "TSC", detail: "ready on USB002" }], { kind: "windows" })])[0].can, true);
});

test("roles: known names only, one printer per role on a screen, look-alikes get none", () => {
  assert.deepEqual(cleanRoles({ a: "Small Red", b: "Blue", c: 5 }), { a: "Small Red" });
  assert.deepEqual(cleanRoles([1]), {});
  const s = scr("a", [TSC, BR]), k = cal([s])[0].key;
  assert.equal(cal([s], { [k]: "Big Green" })[0].role, "Big Green");
  assert.ok(cal([scr("a", [TSC, TSC, BR])], { [k]: "Big Green" }).every((p) => p.role === null));
  assert.deepEqual(setRole({ "a|1": "Big Red", "b|1": "Big Red" }, "a|2", "Big Red"), { "b|1": "Big Red", "a|2": "Big Red" });
  assert.deepEqual(setRole({ "a|1": "Big Red" }, "a|1", ""), {});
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
const P = (k, o = {}) => ({ key: k, device_id: k, screen: "Scr " + k, name: "TSC TE244", detail: "", role: null, can: true, why: "", ...o });
const LIST = (...p) => ({ ok: true, roles: ["Small Red", "Big Red", "Small Green", "Big Green"], printers: p });

test("dialog: lists printers with roles, sends to the chosen one only, says success", async () => {
  let st = "waiting";
  const p = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? { ok: true, status: st, note: "" } : LIST(P("a", { role: "Small Red" }), P("b", { role: "Big Green" }))));
  assert.match(p.html(), /Small Red/); assert.match(p.html(), /Big Green/);
  p.w.calSend(); await tick(); assert.deepEqual(p.posts(), []);            // nothing chosen, nothing sent
  p.w.calPick(1); p.w.calSend(); p.w.calSend(); await tick();
  assert.deepEqual(p.posts(), [{ action: "calibrate", key: "b" }]);         // pressed twice = sent once
  assert.match(p.html(), /Sending to <b>Big Green/);
  st = "done"; await p.next(); assert.match(p.html(), /Success:/); assert.equal(p.timers.length, 0);
});

test("dialog: this screen's own printer is chosen first; a refused one cannot be chosen", async () => {
  const p = await page(() => LIST(P("a"), P("b"), P("c", { can: false, why: "This screen has 4" })), "b");
  assert.match(p.html(), /value="1" checked/); assert.match(p.html(), /Scr b \(this screen\)/); assert.match(p.html(), /This screen has 4/);
  p.w.calPick(2); assert.match(p.html(), /value="1" checked/);
});

test("dialog: every failure is shown, and Calibrate works again after it", async () => {
  for (const [post, status, want] of [[{ ok: false, error: "busy" }, null, /already running/], ["down", null, /not reached/],
    [{ ok: true, id: 7 }, { ok: true, status: "failed", note: "no TSC label <printer>" }, /Failed:.*no TSC label &lt;printer&gt;/]]) {
    const p = await page((u, b) => (b ? post : /id=7/.test(u) ? status : LIST(P("a"))));
    p.w.calSend(); await tick();
    assert.match(p.html(), want); assert.doesNotMatch(p.html(), /Working/); assert.doesNotMatch(p.html(), /Success/);
  }
  const q = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? "down" : LIST(P("a"))));
  q.w.calSend(); await tick(); for (let i = 0; i < 50 && q.timers.length; i++) await q.next();
  assert.match(q.html(), /Not confirmed:/);
});

test("dialog: no printer, list not readable, role saved, closed while working", async () => {
  assert.match((await page(() => LIST())).html(), /No sticker printer is connected/);
  assert.match((await page(() => "down")).html(), /could not be read/);
  const p = await page((u, b) => (b ? { ok: true } : LIST(P("a"))));
  p.w.calRole(0, "Big Red"); await tick(); assert.deepEqual(p.posts(), [{ action: "role", key: "a", role: "Big Red" }]);
  const q = await page((u, b) => (b ? { ok: true, id: 7 } : /id=7/.test(u) ? { ok: true, status: "waiting" } : LIST(P("a"))));
  q.w.calSend(); await tick(); q.w.calClose(); assert.equal(q.html(), null); await q.next(); assert.equal(q.html(), null);
});

test("page: one button beside Settings, shown for FG and Secondary only; the two old buttons are gone", () => {
  const html = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8"), bar = readFileSync(new URL("../public/wip/fg-robot.js", import.meta.url), "utf8");
  assert.equal(html.match(/>Calibrate Printer<\/button>/g).length, 1);
  assert.match(html, /id="wipSetBtn"[^\n]*\n\s*<button type="button" id="calBtn" style="display:none"/);
  assert.match(html, /getElementById\('calBtn'\)\.style\.display = \(WK === 'fg' \|\| WK === 'sp'\) && live/);
  assert.doesNotMatch(bar, /calibrate/i);
});
