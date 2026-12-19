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

test("shown unless hidden; Hide leaves one thin line; Show brings the same section back", async () => {
  for (const hash of ["", "#fg", "#date=2026-12-19"]) {
    const p = await page(hash, OK);
    const full = p.bar().innerHTML;
    assert.match(full, />Restart robot</); assert.match(full, />Update robot</); assert.match(full, />Roll back</); assert.match(full, />Hide</);
    p.window.fgRobotHide(true);
    assert.equal(p.bar().className, "rbslim");
    assert.doesNotMatch(p.bar().innerHTML, /Update robot|last seen/);
    assert.match(p.bar().innerHTML, />Show</);
    p.window.fgRobotHide(false);
    assert.equal(p.bar().className, "rbside");
    assert.equal(p.bar().innerHTML, full);
  }
});

test("remembered per page: hiding WIP does not hide FG, and it stays after a reload", async () => {
  const store = {};
  const p = await page("", OK, store);
  p.window.fgRobotHide(true);
  await p.go("#fg");
  assert.equal(p.bar().className, "rbside");
  assert.match(p.bar().innerHTML, />Restart robot</);
  await p.go("");
  assert.equal(p.bar().className, "rbslim");
  assert.equal((await page("", OK, store)).bar().className, "rbslim");
  assert.equal((await page("#fg", OK, store)).bar().className, "rbside");
});

test("hidden: the status is still read, and what stops posting shows in red", async () => {
  const p = await page("#fg", OK, { sukhna_robotbar_hidden_fg: "1" });
  assert.match(p.bar().innerHTML, /Online, posting ON/);
  const n = p.calls.length;
  for (const [a, why] of [[{ ...OK, online: false }, /class="bad">Offline/], [{ ...OK, status: { ...ST, armed: false } }, /class="bad">posting paused/],
    [{ ...OK, status: { ...ST, pact_open: false } }, /class="bad">PACT is not open/], [{ ok: false, error: "x" }, /class="bad">status not available/]]) {
    p.cur.answer = a; await p.poll(); assert.match(p.bar().innerHTML, why);
  }
  assert.equal(p.calls.length, n + 4);
});

test("hidden WIP line: the AWS robot being off is no problem while the office PC posts", async () => {
  const hid = { sukhna_robotbar_hidden_wip: "1" };
  const off = { ...OK, online: false };
  const office = (await page("", off, { ...hid })).bar().innerHTML;
  assert.match(office, /posted by the office PC robot/); assert.doesNotMatch(office, /class="bad"/);
  assert.match((await page("", { ...off, poster: "aws" }, { ...hid })).bar().innerHTML, /class="bad">Offline/);
  assert.match((await page("", { ...OK, poster: null }, { ...hid })).bar().innerHTML, /nobody posts/);
});

test("Hide / Show sends nothing to the robot; the buttons still send the same commands", async () => {
  const p = await page("", OK);
  p.window.fgRobotHide(true); p.window.fgRobotHide(false);
  assert.ok(p.calls.every((c) => c[1] === null));
  p.window.fgRobotCmd("restart"); await tick(); await tick(); await tick();
  p.window.wipHandover("aws"); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.calls.filter((c) => c[1]).map((c) => c[1]))),
    [{ cmd: "restart", module: "wip" }, { cmd: "handover", module: "wip", to: "aws" }]);
});

test("Secondary Packing and Material Return: full-width section as before, no Hide button", async () => {
  for (const h of ["#sp", "#mr"]) {
    const b = (await page(h, OK)).bar();
    assert.equal(b.className, ""); assert.doesNotMatch(b.innerHTML, />Hide<|class="br"/); assert.match(b.innerHTML, /last seen .* ago \(/);
  }
});
