// node --test tests/robot-bar.test.mjs   (robot bar of the WIP / FG pages, run in a small fake page)
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const SRC = process.env.ROBOT_BAR_JS || new URL("../public/wip/fg-robot.js", import.meta.url);
const tick = () => new Promise((r) => setTimeout(r, 0));
const ST = { last_seen: "2026-12-19T05:38:00Z", armed: true, pact_open: true, version: { sha: "a35640f0000" }, latest: { sha: "6c579550000" },
  last_command: { id: "1", cmd: "restart", at: "2026-12-17T07:58:00Z", ok: true, result: "restarted" } };

export async function page(hash, answer, store = {}, src = SRC) {
  const byId = {}, calls = [], hosts = {};
  const mk = () => ({ style: {}, className: "", innerHTML: "", parentNode: null, focus() {}, insertBefore(c) { c.parentNode = this; byId[c.id] = c; } });
  for (const id of ["view-wip", "view-matreturn"]) hosts[id] = mk();
  const document = { readyState: "complete", hidden: false, createElement: mk, head: { appendChild(c) { byId[c.id] = c; } },
    getElementById: (id) => hosts[id] || byId[id] || null };
  const location = { hash }, listeners = {};
  const window = { confirm: () => true, prompt: () => "", addEventListener: (n, f) => { listeners[n] = f; } };
  const cur = { answer };
  const ctx = { window, document, location, console, setTimeout: (f) => { f(); }, setInterval: (f) => { ctx.poll = f; return 1; }, clearInterval() {},
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    fetch: async (url, opt) => { calls.push([url, opt && opt.body ? JSON.parse(opt.body) : null]);
      const m = /module=(\w+)/.exec(url); return { json: async () => ({ ...cur.answer, module: m ? m[1] : undefined }) }; } };
  vm.createContext(ctx); vm.runInContext(readFileSync(src, "utf8"), ctx);
  await tick(); await tick();
  return { window, calls, store, cur, location, bar: () => byId.fgRobotBar, poll: async () => { ctx.poll(); await tick(); await tick(); },
    go: async (h) => { location.hash = h; listeners.hashchange(); await tick(); await tick(); } };
}
const OK = { ok: true, online: true, status: ST, poster: "office" };

test("hidden for everyone: only the Robot button; click shows the whole section, Hide closes it", async () => {
  for (const hash of ["", "#fg", "#date=2026-12-19", "#fg&date=2026-12-17", "#sp", "#sp&date=2026-12-18"]) {
    const p = await page(hash, OK), small = p.bar().innerHTML;
    assert.equal(p.bar().className, "rbslim");
    assert.equal(small.match(/<button/g).length, 1); assert.match(small, /<\/span>Robot<\/button>$/);
    p.window.fgRobotHide(false);
    assert.equal(p.bar().className, "rbside");
    for (const b of ["Restart robot", "Update robot", "Roll back", "Hide"]) assert.ok(p.bar().innerHTML.includes(">" + b + "<"), b);
    await p.poll(); assert.equal(p.bar().className, "rbside");                 // a status read does not close it
    p.window.fgRobotHide(true);
    assert.equal(p.bar().innerHTML, small);
  }
});

test("opening it on WIP does not open it on FG; opened again, the page starts hidden", async () => {
  const p = await page("", OK);
  p.window.fgRobotHide(false);
  await p.go("#fg"); assert.equal(p.bar().className, "rbslim");
  assert.equal((await page("", OK, p.store)).bar().className, "rbslim");
  assert.deepEqual(p.store, {});
});

test("hidden: the status is still read, and what stops posting makes the button red", async () => {
  const p = await page("#fg", OK);
  assert.doesNotMatch(p.bar().innerHTML, /class="stop"/);
  const n = p.calls.length;
  for (const [a, why] of [[{ ...OK, online: false }, /class="stop".*Robot: Offline/], [{ ...OK, status: { ...ST, armed: false } }, /class="stop".*Robot: posting paused/],
    [{ ...OK, status: { ...ST, pact_open: false } }, /class="stop".*Robot: PACT is not open/], [{ ok: false, error: "x" }, /class="stop".*Robot: status not available/]]) {
    p.cur.answer = a; await p.poll(); assert.match(p.bar().innerHTML, why);
  }
  p.cur.answer = OK; await p.poll(); assert.doesNotMatch(p.bar().innerHTML, /class="stop"/);
  assert.equal(p.calls.length, n + 5);
});

test("WIP button: the AWS robot being off is no problem while the office PC posts", async () => {
  const off = { ...OK, online: false };
  assert.doesNotMatch((await page("", off)).bar().innerHTML, /class="stop"/);
  assert.match((await page("", { ...off, poster: "aws" })).bar().innerHTML, /class="stop".*Offline/);
  assert.match((await page("", { ...OK, poster: null })).bar().innerHTML, /class="stop".*nobody posts/);
});

test("Hide / Show sends nothing to the robot; the buttons still send the same commands", async () => {
  const p = await page("", OK);
  p.window.fgRobotHide(false); p.window.fgRobotHide(true); p.window.fgRobotHide(false);
  assert.ok(p.calls.every((c) => c[1] === null));
  p.window.fgRobotCmd("restart"); await tick(); await tick(); await tick();
  p.window.wipHandover("aws"); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.calls.filter((c) => c[1]).map((c) => c[1]))),
    [{ cmd: "restart", module: "wip" }, { cmd: "handover", module: "wip", to: "aws" }]);
});

test("Secondary Packing: posting paused on purpose is a calm label; a real problem is red", async () => {
  const off = { ...OK, status: { ...ST, armed: false } };
  const p = await page("#sp", off);
  assert.match(p.bar().innerHTML, /class="off".*Robot: posting paused</); assert.doesNotMatch(p.bar().innerHTML, /class="stop"/);
  for (const [a, why] of [[{ ...off, online: false }, /class="stop".*Offline/], [{ ...OK, status: { ...ST, armed: false, pact_open: false } }, /class="stop"/],
    [{ ...OK, status: { ...ST, pact_open: false } }, /class="stop".*PACT is not open/]]) { p.cur.answer = a; await p.poll(); assert.match(p.bar().innerHTML, why); }
  p.window.fgRobotHide(false); p.cur.answer = off; await p.poll();
  for (const b of ["Restart robot", "Update robot", "Test run (no save)", "Explore PACT (read-only)", "Roll back", "Hide"]) assert.ok(p.bar().innerHTML.includes(">" + b + "<"), b);
  assert.match((await page("#fg", off)).bar().innerHTML, /class="stop".*posting paused/);   // WIP / FG: still an alarm
});

test("Material Return: full-width section as before, no Robot or Hide button", async () => {
  const b = (await page("#mr", OK)).bar();
  assert.equal(b.className, ""); assert.doesNotMatch(b.innerHTML, />Hide<|class="br"|fgRobotToggle/); assert.match(b.innerHTML, /last seen .* ago \(/);
});
