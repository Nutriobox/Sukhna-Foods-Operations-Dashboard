// node --test tests/printer-calibrate.test.mjs   ("Calibrate Printer" of the FG and Secondary Packing pages)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { CALIBRATE_TSPL, answerFor, calPrinters, calScreens, canChoose, choiceFits, cleanChoice, cleanLabels, cleanNames, cleanPick, cleanUse, isStickerRef, modelOf, printerForJob, screenPrinters, screenTells, serialOf, setLabel, setName, setUse } from "../src/lib/printer-calibrate.ts";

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

const MIS = (rows) => scr("m", [{ name: "TVS RP 3230", connected: true, maker: "TVS", detail: "USB 2aaf:6004" },
  ...rows.map(([model, serial]) => ({ name: "TSC " + model, connected: true, maker: "TSC", detail: "USB 1203:027" + (model === "TE210" ? 4 : 2) + " " + (serial ? "serial " + serial : "serial not read (is the printer switched on?)") })), BR]);

test("a screen whose app reads the serials: all three printers placed by themselves, several on one screen allowed", () => {
  const got = cal([MIS([["TE244", S1], ["TE210", S2], ["TE244", S3]]), scr("cold", [TSC, BR])]);
  assert.deepEqual(got.printers.map((p) => [p.name, p.device_id, p.can, p.told]), [["TSC 1", "m", true, true], ["TSC 2", "m", true, true], ["TSC 3", "m", true, true]]);
  assert.deepEqual(got.unnamed.map((u) => [u.device_id, u.fits]), [["cold", []]]);   // all three are placed: nothing left to choose there
  assert.equal(serialOf({ detail: "USB 1203:0272 serial TEAT26160179" }), S1);
  assert.equal(serialOf({ detail: "USB 1203:0272 serial not read (is the printer switched on?)" }), "");
  assert.equal(serialOf({ detail: "USB 1203:0272" }), "");
  assert.equal(screenTells(MIS([["TE244", ""]]).printers), true); assert.equal(screenTells([TSC, BR]), false);
});

test("serial screen: an unread printer is shown with the reason; one that told a serial not in our list is listed and can be calibrated", () => {
  const got = cal([MIS([["TE244", S1], ["TE244", ""], ["TE244", "TEAT0000001"]])]);
  assert.equal(got.printers[0].can, true); assert.equal(got.printers[2].key, "");
  assert.deepEqual(got.unnamed.map((u) => [u.fits.length, /not read/.test(u.why)]), [[0, true]]);
  assert.deepEqual([got.printers.length, got.printers[3].serial, got.printers[3].name, got.printers[3].can, got.printers[3].told, got.printers[3].device_id], [4, "TEAT0000001", "TSC TE244", true, true, "m"]);
  assert.equal(cal([MIS([["TE244", S1]])], { "m|TSC TE244|USB 1203:0272 serial TEAT26160179": S3 }).printers[0].told, true);   // a saved name cannot overrule the printer
  const two = cal([MIS([["TE244", S1]]), { ...MIS([["TE244", S1]]), id: "x", name: "X" }]);
  assert.equal(two.printers[0].device_id, "m"); assert.match(two.unnamed[0].why, /also says serial/);
});

test("sticker printer per size: saved per screen, only for serial screens; jobs name their printer", () => {
  assert.deepEqual(cleanUse({ m: { big: S1, small: "a b", x: S2 }, n: { small: 4 }, o: [] }), { m: { big: S1 } });
  assert.deepEqual(setUse({ m: { big: S1 } }, "m", "small", S3), { m: { big: S1, small: S3 } });
  assert.deepEqual(setUse({ m: { big: S1 } }, "m", "big", ""), {});
  const p = cal([MIS([["TE244", S1], ["TE210", S2]]), scr("cold", [TSC, BR])]).printers;
  assert.deepEqual(calScreens(p, { m: { small: S2 }, cold: { big: S1 } }), [{ device_id: "m", name: "Screen m", serials: [S1, S2], big: "", small: S2 }]);
  const use = { m: { big: S1, small: S2 } };
  assert.equal(printerForJob({ ref: "DASH-FG-700", size: "big", device_id: "m" }, use), S1);
  assert.equal(printerForJob({ ref: "SI x", size: "small", device_id: "m" }, use), S2);
  assert.equal(printerForJob({ ref: "DASH-FG-700-SLIP", size: "slip", device_id: "m" }, use), "");
  assert.equal(printerForJob({ ref: "DASH-FG-700", size: "big", device_id: "cold" }, use), "");
  assert.equal(printerForJob({ ref: "CALIBRATE-123@" + S3, size: "big", device_id: "m" }, use), S3);   // a calibration goes to its own printer
  assert.equal(printerForJob({ ref: "CALIBRATE-123", size: "big", device_id: "m" }, {}), "");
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
  for (const t of ["TSC 1", "TSC 3", "TE244", S1, S3]) assert.ok(p.html().includes(t), t);
  for (const t of ["TSC 2", "TE210", S2, "Not connected"]) assert.ok(!p.html().includes(t), t);   // not plugged in anywhere = not shown
  p.w.calSend(); p.w.calPick(5); p.w.calSend(); await tick(); assert.deepEqual(p.posts(), []);   // nothing selected
  p.w.calPick(1); p.w.calSend(); p.w.calSend(); await tick();
  assert.deepEqual(p.posts(), [{ action: "calibrate", serial: S3, key: "k3" }]);                  // pressed twice = sent once
  assert.match(p.html(), /Sending to <b>TSC 3/);
  st = "done"; await p.next(); assert.match(p.html(), /Success:/); assert.equal(p.timers.length, 0);
});

test("dialog: this screen's own printer is selected first; a refused one cannot be selected", async () => {
  const p = await page(() => LIST([T(1, { device_id: "d2", screen: "Scr 2", can: false, why: "This screen has 4" }), T(2), T(3)]), "d2"), sel = () => /aria-label="(TSC \d)[^>]* checked/.exec(p.html())[1];
  assert.equal(sel(), "TSC 2"); assert.match(p.html(), /Scr 2 \(this screen\)/); assert.match(p.html(), /This screen has 4/);
  p.w.calPick(0); assert.equal(sel(), "TSC 2");
  assert.ok(!p.html().includes("TSC 3"));   // connected to another screen: not shown on this one
});

test("dialog: a screen with no sticker printer says so; a browser with no screen chosen sees every connected one", async () => {
  const none = await page(() => LIST([T(1), T(2, OFF), T(3)]), "d9");
  assert.match(none.html(), /No sticker printer is connected on this screen/); assert.doesNotMatch(none.html(), /TSC 1|TSC 3/);
  const all = await page(() => LIST([T(1), T(2, OFF), T(3)]));
  assert.match(all.html(), /TSC 1/); assert.match(all.html(), /TSC 3/); assert.doesNotMatch(all.html(), /No sticker printer/);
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

test("dialog: per-screen sticker printer choice is shown and saved", async () => {
  const scrs = [{ device_id: "d1", name: "Scr 1", serials: [S1, S2, S3], big: S1, small: "" }];
  const p = await page((u, b) => (b ? { ok: true } : { ...LIST([T(1, { told: true }), T(2, { told: true }), T(3, { told: true })]), screens: scrs }), "d1");
  assert.match(p.html(), /Stickers on Scr 1 \(this screen\)/); assert.match(p.html(), /Big 100 x 100 print on/);
  assert.match(p.html(), new RegExp('value="' + S1 + '" selected>TSC 1'));
  assert.doesNotMatch(p.html(), /Change<\/button>/);   // the printer said who it is: nothing to change by hand
  p.w.calUse(0, "small", S3); await tick();
  assert.deepEqual(p.posts(), [{ action: "use", device_id: "d1", size: "small", serial: S3 }]);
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

/* ---- naming a screen's printers and the popup before a sticker (owner 2026-12-24) ---- */
const DEV = "24cbff2b-5270-4c5c-91b2-4738b2671895";
const TSC_S = (usb, serial) => ({ ...TSC, detail: "USB " + usb + " serial " + serial });

test("only a screen whose app can send to one named printer is asked", () => {
  assert.equal(canChoose({ kind: "android", app_version: "android 1.1.0" }), true);   // what the app really sends
  assert.equal(canChoose({ kind: "android", app_version: "1.1.0" }), true);
  assert.equal(canChoose({ kind: "android", app_version: "2.0" }), true);
  for (const s of [{ kind: "android", app_version: "android 1.0.1" }, { kind: "android", app_version: "1.0.1" }, { kind: "windows", app_version: "1.1.0" }, { kind: "android", app_version: null }]) assert.equal(canChoose(s), false);
});

test("a screen's sticker printers: usual name, then the owner's; slip printers and the bridge are not listed", () => {
  const s = { id: DEV, printers: [TVS, BR, TSC_S("1203:0272", S1), TSC_S("1203:0274", S2)] };
  assert.deepEqual(screenPrinters(s, {}).map((p) => [p.name, p.serial, p.custom, p.can_name, p.why]), [["TSC 1", S1, false, true, ""], ["TSC 2", S2, false, true, ""]]);
  const named = setLabel({}, DEV, S1, "Small Red");
  assert.deepEqual(screenPrinters(s, named).map((p) => p.name), ["Small Red", "TSC 2"]);
  assert.deepEqual(screenPrinters({ id: "other", printers: s.printers }, named).map((p) => p.name), ["TSC 1", "TSC 2"]);
  assert.deepEqual(setLabel(named, DEV, S1, ""), {});
  assert.match(screenPrinters({ id: DEV, printers: [{ ...TSC, detail: "USB 1203:0272 not allowed yet: tap OK on the box on this screen" }] }, {})[0].why, /tap OK/);
});

test("a name given before the app told serials is kept by the USB number, only while one printer has that number", () => {
  const old = { id: DEV, printers: [{ ...TSC, name: "TSC printer" }, { ...TSC, name: "TSC printer", detail: "USB 1203:0274" }] };
  const named = setLabel({}, DEV, "1203:0272", "Big Red");
  assert.deepEqual(screenPrinters(old, named).map((p) => [p.name, p.key]), [["Big Red", "1203:0272"], ["TSC TE210", "1203:0274"]]);
  assert.equal(screenPrinters({ id: DEV, printers: [TSC_S("1203:0272", S3)] }, named)[0].name, "Big Red");
  const twins = screenPrinters({ id: DEV, printers: [TSC_S("1203:0272", S1), TSC_S("1203:0272", S3)] }, named);
  assert.deepEqual(twins.map((p) => p.name), ["TSC 1", "TSC 3"]);
  assert.deepEqual(screenPrinters({ id: DEV, printers: [TSC, TSC] }, {}).map((p) => p.can_name), [false, false]);
  assert.deepEqual(cleanLabels({ [DEV]: { [S1]: " <b>Big</b>  ", "": "x", y: "" }, z: 4 }), { [DEV]: { [S1]: "b Big /b" } });
});

test("the choice: only a proper screen and serial; only for a sticker job made after it", () => {
  assert.deepEqual(cleanPick({ device_id: DEV.toUpperCase(), serial: S1, extra: 1 }), { device_id: DEV, serial: S1 });
  for (const bad of [null, {}, { device_id: DEV }, { device_id: "x", serial: S1 }, { device_id: DEV, serial: "a b" }]) assert.equal(cleanPick(bad), null);
  assert.equal(cleanChoice({ device_id: DEV, serial: "", at: at(0) }), null);
  for (const r of ["DASH-FG-12", "DASH-SP-3", "FGRN-9207", "SSP-4609"]) assert.equal(isStickerRef(r), true, r);
  for (const r of ["DASH-FG-12-SLIP", "FGRN-26-27/9228-SLIP", "CALIBRATE-1@" + S1, "SI-1", "", null]) assert.equal(isStickerRef(r), false, String(r));
  const c = cleanChoice({ device_id: DEV, serial: S1, at: at(100) });
  assert.equal(choiceFits(c, { created_at: at(0) }), true);
  assert.equal(choiceFits(c, { created_at: at(3600) }), false);                       // a job from before the choice
  assert.equal(choiceFits(c, { created_at: new Date(NOW + 8 * 86400000).toISOString() }), false);
  assert.equal(choiceFits(c, {}), false);
});

test("PACT labels: the printer chosen on the page travels in the job's file name", async () => {
  const { printerPart, printerInPath } = await import("../src/lib/printer-calibrate.ts");
  const path = (p) => "_print/jobs/911d2096-2405-43e9-bc19-c84346ae85c7/si-1798199562480-0csi78" + p + ".prn";
  assert.equal(printerInPath(path(printerPart("TEAT26160236"))), "TEAT26160236");
  for (const bad of ["", undefined, null, 5, "../x", "a b", "x".repeat(60)]) { assert.equal(printerPart(bad), ""); assert.equal(printerInPath(path(printerPart(bad))), ""); }
  assert.equal(printerInPath("_print/jobs/x/DASH-FG-797-small-20261225-113941.prn"), "");
  assert.equal(printerInPath(null), "");
});
