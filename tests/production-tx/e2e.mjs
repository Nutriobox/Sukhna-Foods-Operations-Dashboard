// Browser run of the real Production Tracking page against the in-memory store (no real database, keys, robot,
// PACT or mail). Starts its own Next dev server on a spare port and stops it at the end.
//   node tests/production-tx/e2e.mjs [only=S1,S5] [shots=<folder>]
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { makeStore } from "./fake-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const nextBin = require.resolve("next/dist/bin/next");
const arg = (k) => (process.argv.find((a) => a.startsWith(k + "=")) || "").slice(k.length + 1);
const only = arg("only") ? arg("only").split(",") : null, shots = arg("shots");
const STORE_PORT = 54399, PORT = 3111, BASE = `http://localhost:${PORT}`;
const MIS = "24cbff2b-5270-4c5c-91b2-4738b2671895", COLD = "911d2096-2405-43e9-bc19-c84346ae85c7", MOMO = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f";
const THIRD = "0c5f83de-0000-4000-8000-000000000001";   // a third listed screen (stands for Momo Area once it is listed)
const TODAY = (() => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- the stand-in database, served over HTTP for the Next server ---- */
let store = makeStore();
const seed = () => {
  store = makeStore();
  store.table("screen_servers").push({ device_id: MIS, server: "sukhna-dev-1-ls" }, { device_id: COLD, server: "sukhna-dev-2-ls" });
  store.table("print_devices").push({ id: MIS, name: "MIS Screen" }, { id: COLD, name: "Cold Section" }, { id: MOMO, name: "Momo Area" }, { id: THIRD, name: "Third Screen" });
};
seed();
const dbServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const r = store.handle(req.method, req.url, req.headers, body);
    res.writeHead(r.status, { "content-type": "application/json" }); res.end(r.body || "");
  });
}).listen(STORE_PORT, "127.0.0.1");

/* ---- the dashboard, from this folder, with test settings only ---- */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/SUPABASE|RESEND|PACT|VERCEL|OTP|PRODUCTION_|AGENT_KEY|SECRET/i.test(k)));
Object.assign(env, {
  SUPABASE_URL: `http://127.0.0.1:${STORE_PORT}`, SUPABASE_SERVICE_KEY: "test-key-not-real", NEXT_TELEMETRY_DISABLED: "1",
  WIP_PACT_QUEUE: "on", FG_PACT_QUEUE: "on", SP_PACT_QUEUE: "on", PRODUCTION_TX_MODE: "on", PRODUCTION_TX_SCREENS: `${MIS},${COLD},${THIRD}`,
});
const next = spawn(process.execPath, [nextBin, "dev", "-p", String(PORT)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let nextLog = ""; next.stdout.on("data", (d) => (nextLog += d)); next.stderr.on("data", (d) => (nextLog += d));
const stopAll = () => { try { execFileSync("taskkill", ["/PID", String(next.pid), "/T", "/F"], { stdio: "ignore" }); } catch { try { next.kill(); } catch {} } dbServer.close(); };
process.on("exit", stopAll);

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/api/production-tx?kind=wip&device=${MIS}`); if (r.ok && (await r.json()).mode === "on") return; } catch {}
    await sleep(1000);
  }
  throw new Error("dashboard did not start:\n" + nextLog.slice(-2000));
}

/* ---- helpers ---- */
const JOBS = { source: "pact", last_synced: new Date().toISOString(), jobs: [{ date: TODAY, code: "WB-TEST", jobs: [
  { code: "TJ-1", name: "Test Gravy A 26-12-2026", batch: "Batch 1", issue_to_production: true, stock_production: true, punched_wip: 50, wip_posted: 50 },
  { code: "TJ-1", name: "Test Gravy A 26-12-2026", batch: "Batch 2", issue_to_production: true, stock_production: true, punched_wip: 50, wip_posted: 50 },
  { code: "TJ-2", name: "Test Gravy A 20 Carton Sec 26-12-2026", batch: "Batch 1", issue_to_production: true, stock_production: true },
] }] };
const results = [];
let browser;
async function screen(device = MIS, name = "MIS Screen", { clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.route("**/api/wip-jobs*", (r) => r.fulfill({ json: JOBS }));
  await ctx.addInitScript(() => { window.print = () => {}; });
  ctx.dev = device; ctx.devName = name; ctx.useClock = clock;
  return ctx;
}
async function openPage(ctx, kind = "wip") {
  const page = await ctx.newPage();
  if (ctx.useClock) await page.clock.install();
  page.on("dialog", (d) => d.accept().catch(() => {}));
  page.on("pageerror", (e) => console.log("   [page error]", String(e).slice(0, 300)));
  await page.goto(`${BASE}/wip/index.html?device=${ctx.dev}&device_name=${encodeURIComponent(ctx.devName)}#${kind === "wip" ? "" : kind + "&"}date=${TODAY}`);
  return page;
}
async function ready(page) {
  await page.waitForSelector("#jchal-0", { state: "attached", timeout: 60000 });
  await page.waitForFunction(() => typeof wipQueueOn === "function" && wipQueueOn() && !document.getElementById("wipLock"), null, { timeout: 30000 }).catch(() => {});
  // the page learns the mode with its first status question (kept in the browser from then on)
  const mode = await page.waitForFunction(() => typeof TX === "object" && TX.mode[WK], null, { timeout: 20000 }).then((h) => h.jsonValue()).catch(() => null);
  if (!mode) console.log("   [note] the page never learnt the mode: " + JSON.stringify(await page.evaluate(() => ({ WK, mode: TX.mode, dev: fgDevice(), sample: wipIsSample, q: wipQueueOn() }))));
}
async function typeSubmit(page, i, qty) {
  await page.evaluate(() => { if (WK !== "wip") window.pickPrinter = function (o, cb) { cb(""); }; });
  await page.evaluate(([i, qty]) => {
    var card = document.querySelector("#wipItems .jcard.jr-0"); if (card && card.classList.contains("shut")) wipCardToggle(0);
    var el = document.getElementById("jchal-" + i); el.value = String(qty); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
  }, [i, qty]);
  await page.evaluate(() => { var b = document.querySelector("#wipItems .jcard.jr-0 .jsub"); if (b) b.click(); else wipJobSubmitPrint(0); });
}
const lock = (page) => page.evaluate(() => {
  const el = document.getElementById("wipLock"), note = document.getElementById("txNote"), g = (id) => (document.getElementById(id) || {}).textContent || "";
  return { open: !!el, word: g("tx-word"), title: el ? (el.querySelector("h4") || {}).textContent || "" : "", left: g("tx-left"), stage: g("tx-stage"), text: el ? el.textContent.replace(/\s+/g, " ").slice(0, 300) : "", note: note ? note.textContent.replace(/\s+/g, " ").slice(0, 400) : "" };
}).catch(() => ({ open: false, word: "", title: "", left: "", stage: "", text: "", note: "(page closed)" }));
async function until(page, what, test, ms = 30000) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { last = await lock(page); if (test(last)) return last; await sleep(300); }
  throw new Error(`waited ${ms / 1000}s for "${what}"; last: ${JSON.stringify(last)}`);
}
const n = (t) => store.table(t).length;
const recs = () => store.table("production_transactions").filter((x) => x.job_key !== "#screen-turn");
const hide = (page, on) => page.evaluate((on) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => on }); document.dispatchEvent(new Event("visibilitychange")); }, on);
const direct = (page, api, kind, dev, over = {}) => page.evaluate(([api, kind, dev, over]) => fetch(api, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: new Date().toLocaleDateString("en-CA"), kind, entries: [Object.assign({ item_code: "TJ-1", item_name: "x", batch: 2, challan_wip: 3, at: new Date().toISOString(), client_key: crypto.randomUUID(), device_id: dev }, over)] }) }).then((r) => r.json()).catch(() => null), [api, kind, dev, over]);
const counts = (q = "wip_pact_queue") => `challans ${n("wip_challan_entries")}, queue rows ${n(q)}, records ${recs().length}`;
const lastEntry = () => store.table("wip_challan_entries").at(-1);
async function shot(page, name) { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name + ".png") }).catch(() => {}); } }
async function run(id, title, fn) {
  if (only && !only.includes(id)) return;
  seed();
  const seen = [];
  const say = (s) => { seen.push(s); console.log("   " + s); };
  console.log(`\n${id}  ${title}`);
  try { await fn(say); results.push({ id, title, ok: true, seen }); console.log(`   PASS`); }
  catch (e) { results.push({ id, title, ok: false, seen, error: String(e.message || e) }); console.log(`   FAIL: ${String(e.message || e).slice(0, 700)}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error("expected: " + msg); };


// makes the wait kept on this screen (and its challans) look `ms` older, as if the screen stayed off that long
async function ageLocal(page, ms) {
  await page.evaluate((ms) => {
    const rec = JSON.parse(localStorage.getItem("sukhna_tx_wait_v1")); if (!rec) return;
    const old = rec.at, at = new Date(Date.parse(rec.at) - ms).toISOString();
    rec.t0 = Number(rec.t0) - ms; rec.at = at; localStorage.setItem("sukhna_tx_wait_v1", JSON.stringify(rec));
    const ls = rec.kind === "fg" ? "sukhna_fg_jobs_v1" : rec.kind === "sp" ? "sukhna_sp_jobs_v1" : "sukhna_wip_jobs_v2";
    const all = JSON.parse(localStorage.getItem(ls) || "{}");
    Object.values(all).forEach((day) => Object.values(day).forEach((list) => list.forEach((e) => { if (e.at === old) e.at = at; })));
    localStorage.setItem(ls, JSON.stringify(all));
  }, ms);
}
const ageRecord = (ms) => store.table("production_transactions").forEach((t) => { t.submitted_at = new Date(Date.parse(t.submitted_at) - ms).toISOString(); });

/* ---- the scenarios ---- */
await waitUp();
browser = await chromium.launch({ headless: true, executablePath: path.join(process.env.LOCALAPPDATA, "ms-playwright", "chromium-1255", "chrome-win64", "chrome.exe") });

await run("S1", "Normal Submit: Processing with a clock, robot posts, Completed, screen unlocks", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 5);
  const a = await until(page, "Processing", (l) => l.word === "Processing" && /^\d:\d\d$/.test(l.left));
  say(`wait box: "${a.word}" · ${a.left} since Submit · ${a.stage}`); await shot(page, "S1-processing");
  await until(page, "saved", () => n("wip_pact_queue") === 1);
  store.robot("wip_pact_queue", lastEntry().id, "processing");
  const b = await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  say(`wait box: ${b.stage}`);
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9001", note: "saved" });
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text));
  say(`ended: "${c.title}" · ${c.text.slice(0, 120)}`); await shot(page, "S1-completed");
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1 && recs().length === 1, "one challan, one queue row, one record");
  await ctx.close();
});

await run("S2", "The server saved it but its answer never reached the screen: sent again by itself, still ONE challan", async (say) => {
  const ctx = await screen(); let drop = true;
  await ctx.route("**/api/wip-inbox", async (r) => { if (r.request().method() === "POST" && drop) { drop = false; await r.fetch().catch(() => {}); await r.abort("connectionreset"); } else await r.continue(); });
  const page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 6);
  await until(page, "wait box", (l) => !!l.word);
  await until(page, "record known + queued", () => recs().length === 1 && n("wip_pact_queue") === 1, 20000);
  const a = await until(page, "Processing after the re-send", (l) => l.word === "Processing" && /robot/.test(l.stage), 30000);
  say(`after the lost answer: "${a.word}" · ${a.stage}`);
  say(counts()); expect(n("wip_challan_entries") === 1, "exactly one challan after the re-send");
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9002" });
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text));
  say(`ended: "${c.title}"`); say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "still one challan and one queue row");
  await ctx.close();
});

await run("S3", "Power failure / app closed while the robot works: same screen reopens, Resuming, shows the real result, posts nothing again", async (say) => {
  const ctx = await screen(); let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 7);
  await until(page, "Processing", (l) => l.word === "Processing");
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await page.close(); say("screen went off while the robot was entering it");
  await sleep(2000); store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9003" }); say("robot finished in the background");
  page = await openPage(ctx);
  const seen = []; const t0 = Date.now();
  while (Date.now() - t0 < 20000) { const l = await lock(page); const s = l.word || l.title; if (s && seen.at(-1) !== s) seen.push(s); if (/Completed/.test(l.title)) break; await sleep(100); }
  const c = await lock(page); say(`on reopening: ${seen.join(" → ")}`); say(`box: ${c.text.slice(0, 170)}`); await shot(page, "S3-completed-on-reopen");
  expect(/Completed/.test(c.title) && /while this screen was away/.test(c.text) && /not sent again/.test(c.text), "Completed, away, not sent again");
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "one challan, one queue row");
  await ctx.close();
});

await run("S4", "Screen crashed before the challan left it: reopened inside 5 minutes, it is sent once and carries on", async (say) => {
  const ctx = await screen(); let block = true;
  await ctx.route("**/api/wip-inbox", async (r) => { if (r.request().method() === "POST" && block) await r.abort("internetdisconnected"); else await r.continue(); });
  let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 8);
  await until(page, "wait box", (l) => !!l.word);
  await page.close(); say(`screen crashed; server has ${n("wip_challan_entries")} challans`);
  expect(n("wip_challan_entries") === 0, "nothing reached the server before the crash");
  block = false; page = await openPage(ctx);
  const a = await until(page, "Resuming", (l) => l.word === "Resuming" || l.word === "Processing", 15000); say(`on reopening: "${a.word}" · ${a.stage}`);
  await until(page, "saved once", () => n("wip_pact_queue") === 1, 30000);
  const b = await until(page, "Processing", (l) => l.word === "Processing" && /robot/.test(l.stage), 20000); say(`then: "${b.word}" · ${b.left} left · ${b.stage}`);
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9004" });
  const c = await until(page, "Completed", (l) => /Completed/.test(l.title)); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1 && recs().length === 1, "one challan");
  await ctx.close();
});

await run("S5", "Internet drops at Submit and comes back: Paused, then Resuming, then Processing; one challan", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await ctx.setOffline(true);
  await typeSubmit(page, 0, 9);
  const a = await until(page, "Paused", (l) => l.word === "Paused", 30000); say(`offline: "${a.word}" · ${a.title} · ${a.stage}`); await shot(page, "S5-paused");
  expect(n("wip_challan_entries") === 0, "nothing saved while offline");
  await ctx.setOffline(false); say("internet back");
  const seen = []; const t0 = Date.now();
  while (Date.now() - t0 < 40000) { const l = await lock(page); if (l.word && seen.at(-1) !== l.word) seen.push(l.word); if (l.word === "Processing" && n("wip_pact_queue") === 1) break; await sleep(150); }
  say(`then: ${seen.join(" → ")}`); expect(seen.includes("Resuming") && seen.at(-1) === "Processing", "Resuming then Processing");
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9005" });
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text)); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1, "one challan");
  await ctx.close();
});

await run("S6", "Offline for more than 5 minutes before the challan left the screen: stays locked (Paused); when the internet is back it is NOT sent by itself, a person presses Send", async (say) => {
  const ctx = await screen(MIS, "MIS Screen", { clock: true }), page = await openPage(ctx); await ready(page);
  await ctx.setOffline(true);
  await typeSubmit(page, 0, 11);
  await until(page, "Paused", (l) => l.word === "Paused", 30000);
  await page.clock.fastForward("05:10"); say("5 minutes 10 seconds pass with no internet");
  await sleep(3000);
  const a = await lock(page); say(`still: "${a.word}" · ${a.title} · clock ${a.left}`); await shot(page, "S6-still-paused");
  expect(a.open && a.word === "Paused" && (await page.evaluate(() => wipLockBusy)) === true, "still locked and Paused after 5 minutes offline");
  expect(n("wip_challan_entries") === 0, "nothing was sent");
  await ctx.setOffline(false); say("internet back");
  await page.clock.fastForward("00:10");
  const b = await until(page, "not-sent bar", (l) => /Timed out|never sent/.test(l.note) && !l.open, 30000); say(`bar: ${b.note.slice(0, 230)}`); await shot(page, "S6-not-sent");
  expect(/kept on this screen|never sent/.test(b.note), "says it is kept on this screen, not sent");
  expect((await page.evaluate(() => wipLockBusy)) === false, "screen free: nothing of it is with the robot"); say("the server never had it: box closed, screen free");
  await sleep(3000); expect(n("wip_challan_entries") === 0, "NOT sent by itself after the internet is back");
  await page.reload(); await ready(page); await sleep(4000);
  expect(n("wip_challan_entries") === 0, "not sent by a reload either"); say("page reopened: still not sent by itself");
  const c = await until(page, "never sent bar", (l) => /never sent/.test(l.note), 20000); say(`bar: ${c.note.slice(0, 200)}`);
  await page.evaluate(() => { [...document.querySelectorAll("#txNote .btn")].find((b) => /Send now/.test(b.textContent)).click(); });
  await until(page, "sent", () => n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, 20000);
  say("a person pressed Send now: " + counts()); expect(recs().length === 1, "one record");
  await ctx.close();
});

await run("S7", "5 minutes pass while the robot is still entering it: the screen STAYS locked, robot not interrupted, unlocks only on the real result", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 12);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  const before = JSON.stringify(store.table("wip_pact_queue")[0]);
  await ageLocal(page, 330000); ageRecord(330000); say("5 minutes 30 seconds since Submit, robot still working");
  const a = await until(page, "longer than 5 minutes", (l) => l.open && /Taking longer than 5 minutes/.test(l.text), 20000); say(`box: "${a.word}" · clock ${a.left} · ${a.text.slice(0, 200)}`); await shot(page, "S7-still-locked-after-5-min");
  await sleep(8000);
  const b = await lock(page); expect(b.open && b.word === "Processing" && (await page.evaluate(() => wipLockBusy)) === true && !/Timed out/.test(b.note), "still locked, no Timed Out bar"); say("8 seconds later: still locked");
  expect(JSON.stringify(store.table("wip_pact_queue")[0]) === before, "robot row untouched"); say("robot's queue row: unchanged");
  await until(page, "5-minute mark written", () => !!recs()[0].timed_out_at, 15000); say(`5-minute mark on the record: ${recs()[0].timeout_reason}`);
  const again = await page.evaluate((dev) => fetch("/api/wip-inbox", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: new Date().toLocaleDateString("en-CA"), kind: "wip", entries: [{ item_code: "TJ-1", item_name: "x", batch: 2, challan_wip: 3, at: new Date().toISOString(), client_key: crypto.randomUUID(), device_id: dev }] }) }).then((r) => r.json()), MIS);
  say(`a second challan sent straight to the server: ${again.error}`); expect(again.error === "screen_busy" && n("wip_challan_entries") === 1, "server refuses a second command");
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9007" }); say("robot finished");
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text), 30000); say(`ended: "${c.title}"`); await shot(page, "S7-completed");
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "one challan");
  await ctx.close();
});

await run("S8", "Robot does not know if PACT took it: the screen stays locked, no Retry, MIS check from the box; unlocks when MIS has decided", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 13);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id;
  store.robot("wip_pact_queue", id, "failed", { note: "POSTED? check PACT: PACT asked 'Do you want to save?' after Post" });
  const a = await until(page, "result not known", (l) => /result not known/i.test(l.title) && /MIS check/.test(l.text)); say(`box: "${a.title}" · ${a.text.slice(0, 220)}`); await shot(page, "S8-result-not-known-locked");
  await sleep(5000); const still = await lock(page); expect(still.open && (await page.evaluate(() => wipLockBusy)) === true, "still locked"); say("5 seconds later: still locked");
  const retry = await page.evaluate((id) => fetch("/api/wip-inbox", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "retry", entry_id: id }) }).then((r) => r.json()), id);
  say(`a Retry sent straight to the server: ${JSON.stringify(retry)}`); expect(retry.error === "blocked", "server refuses Retry");
  const again = await page.evaluate((dev) => fetch("/api/fg-inbox", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: new Date().toLocaleDateString("en-CA"), kind: "fg", entries: [{ item_code: "TJ-1", item_name: "x", batch: 2, challan_wip: 3, at: new Date().toISOString(), client_key: crypto.randomUUID(), device_id: dev }] }) }).then((r) => r.json()), MIS);
  say(`a new FG challan sent straight to the server: ${again.error}`); expect(again.error === "screen_busy", "server refuses a new command while the result is not known");
  expect(store.table("wip_pact_queue")[0].status === "failed", "queue row untouched");
  await page.evaluate(() => { [...document.querySelectorAll("#wipLock button")].find((b) => b.textContent === "MIS check").click(); });
  await page.waitForSelector("#txRes"); await shot(page, "S8-mis-check-box");
  await page.evaluate(() => { [...document.querySelectorAll("#txRes button")].find((b) => /NOT in PACT/.test(b.textContent)).click(); });
  await page.waitForFunction(() => /not set up/.test((document.getElementById("tr-err") || {}).textContent || ""), null, { timeout: 15000 });
  say("MIS check opens from the locked box; without the mail set up in this test the server refuses (the code step is covered by the route tests)");
  await page.evaluate(() => txResEnd());
  recs()[0].resolution = "not_posted"; say("MIS decides (as the route tests do with the code): NOT in PACT");
  const c = await until(page, "failed box", (l) => l.open && !l.word && /PACT submission failed/.test(l.title), 20000); say(`box: "${c.title}" (OK closes it; Retry is allowed again)`);
  await ctx.close();
});

await run("S9", "A second screen types the same job, batch and quantity while the first is still open: refused", async (say) => {
  const c1 = await screen(MIS, "MIS Screen"), p1 = await openPage(c1); await ready(p1);
  await typeSubmit(p1, 0, 14); await until(p1, "queued", () => n("wip_pact_queue") === 1);
  const c2 = await screen(COLD, "Cold Section"), p2 = await openPage(c2); await ready(p2);
  await typeSubmit(p2, 0, 14);
  const a = await until(p2, "Not submitted", (l) => /Not submitted/.test(l.title), 30000); say(`second screen: "${a.title}" · ${a.text.slice(0, 190)}`); await shot(p2, "S9-duplicate-refused");
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "still one challan");
  await c1.close(); await c2.close();
});

await run("S10", "Server interruption: the database is down at Submit, comes back; Paused then carries on; one challan", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  store.down(true);
  await typeSubmit(page, 0, 15);
  const a = await until(page, "Paused", (l) => l.word === "Paused", 30000); say(`database down: "${a.word}" · ${a.stage}`);
  await sleep(4000); expect(n("wip_challan_entries") === 0, "nothing saved while down");
  store.down(false); say("database back");
  await until(page, "saved", () => n("wip_pact_queue") === 1, 40000);
  const b = await until(page, "Processing", (l) => l.word === "Processing" && /robot/.test(l.stage), 20000); say(`then: "${b.word}" · ${b.stage}`);
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9010" });
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text)); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1 && recs().length === 1, "one challan");
  await ctx.close();
});

await run("S11", "Server interruption while the robot works (status cannot be read): Paused, then the real result", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 16); await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  store.down(true); const a = await until(page, "Paused", (l) => l.word === "Paused", 30000); say(`status not readable: "${a.word}" · ${a.stage}`);
  store.t.wip_pact_queue[0].status = "done"; store.t.wip_pact_queue[0].pact_doc = "RFP-26-27/9011"; say("robot finished meanwhile");
  store.down(false);
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text), 30000); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1, "one challan");
  await ctx.close();
});

await run("S12", "Momo Area (not listed): the page and the server behave as before, no record is made", async (say) => {
  const ctx = await screen(MOMO, "Momo Area"), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 17);
  const a = await until(page, "old wait box", (l) => l.open && /Submitting/.test(l.title)); say(`wait box: "${a.title}" · status word shown: ${a.word ? "yes" : "no"} · ${a.text.slice(0, 110)}`);
  expect(!a.word, "no new status word on an unlisted screen");
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9012" });
  const c = await until(page, "Done", (l) => l.open && /Done|Printing/.test(l.title + l.text)); say(`ended: "${c.title}"`);
  say(counts()); expect(recs().length === 0, "no record for an unlisted screen");
  await ctx.close();
});

await run("S13", "FG receipt from Cold Section: same wait box; queue row and record carry sukhna-dev-2-ls", async (say) => {
  const ctx = await screen(COLD, "Cold Section"), page = await openPage(ctx, "fg"); await ready(page);
  await typeSubmit(page, 0, 3);
  const a = await until(page, "Processing", (l) => l.word === "Processing", 30000); say(`wait box: "${a.word}" · ${a.left} left`);
  await until(page, "queued", () => n("fg_pact_queue") === 1, 20000);
  const q = store.table("fg_pact_queue")[0], t = store.table("production_transactions")[0];
  say(`queue row server: ${q.server}; record server: ${t.server}; screen: Cold Section`); expect(q.server === "sukhna-dev-2-ls" && t.server === "sukhna-dev-2-ls", "Cold Section -> sukhna-dev-2-ls");
  store.robot("fg_pact_queue", q.entry_id, "done", { pact_doc: "FGRN-26-27/9500" });
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing|Posted|Done/.test(l.title + l.text), 30000); say(`ended: "${c.title}" · ${c.text.slice(0, 140)}`); await shot(page, "S13-fg-completed");
  say(counts("fg_pact_queue")); expect(n("wip_challan_entries") === 1 && n("fg_pact_queue") === 1, "one challan");
  await ctx.close();
});

await run("S14", "Secondary from Cold Section, a post that takes longer than 5 minutes: stays locked the whole time, robot left alone, unlocks when it is posted", async (say) => {
  const ctx = await screen(COLD, "Cold Section"), page = await openPage(ctx, "sp"); await ready(page);
  await typeSubmit(page, 0, 2);
  const a = await until(page, "Processing", (l) => l.word === "Processing", 30000); say(`wait box: "${a.word}" · ${a.left}`);
  await until(page, "queued", () => n("sp_pact_queue") === 1, 20000);
  const q = store.table("sp_pact_queue")[0]; say(`queue row server: ${q.server}`); expect(q.server === "sukhna-dev-2-ls", "Cold Section -> sukhna-dev-2-ls");
  store.robot("sp_pact_queue", q.entry_id, "processing");
  await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  const before = JSON.stringify(store.table("sp_pact_queue")[0]);
  await ageLocal(page, 400000); ageRecord(400000); say("6 minutes 40 seconds since Submit, the robot is still in PACT");
  const b = await until(page, "longer than 5 minutes", (l) => l.open && /Taking longer than 5 minutes/.test(l.text), 20000); say(`box: "${b.word}" · clock ${b.left}`); await shot(page, "S14-sp-still-locked");
  expect((await page.evaluate(() => wipLockBusy)) === true && !/Timed out/.test(b.note), "screen still locked");
  expect(JSON.stringify(store.table("sp_pact_queue")[0]) === before, "robot row untouched"); say("robot's queue row: unchanged (same line, same server)");
  store.robot("sp_pact_queue", q.entry_id, "done", { pact_doc: "26-27/4700" }); say("robot finished at about 6 min 48 s");
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing|Posted|Done/.test(l.title + l.text), 30000); say(`ended: "${c.title}"`); await shot(page, "S14-sp-completed");
  say(counts("sp_pact_queue")); expect(n("wip_challan_entries") === 1 && n("sp_pact_queue") === 1, "one challan, one queue row");
  await ctx.close();
});

await run("S15", "Screen off for 6 minutes while the robot posted it: on reopening it asks the server first and says Completed (not 'not sent')", async (say) => {
  const ctx = await screen(); let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 21);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  await ageLocal(page, 360000); await page.close(); ageRecord(360000);
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9015" }); say("screen off 6 minutes; robot posted it meanwhile");
  page = await openPage(ctx);
  const c = await until(page, "Completed", (l) => /Completed/.test(l.title) || /Timed out/.test(l.note), 20000); say(`on reopening: "${c.title || c.note.slice(0, 120)}" · ${c.text.slice(0, 120)}`);
  expect(/Completed/.test(c.title) && !/did not reach|kept on this screen|never sent|Not sent yet/i.test(c.text + c.note), "Completed, never 'not sent'");
  await sleep(3000); const notSent = await page.evaluate(() => /Not sent yet/.test(document.querySelector("#wipItems").textContent)); expect(!notSent, "no 'Not sent yet' copy");
  say(counts()); expect(n("wip_challan_entries") === 1, "one challan");
  await ctx.close();
});

await run("S16", "Screen off for 6 minutes, robot not done yet: on reopening the lock is back with the true place (robot line), then the real result", async (say) => {
  const ctx = await screen(); let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 22);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  await ageLocal(page, 360000); await page.close(); ageRecord(360000); say("screen off 6 minutes; challan still in the robot line");
  const before = JSON.stringify(store.table("wip_pact_queue")[0]);
  page = await openPage(ctx);
  const c = await until(page, "lock back", (l) => l.open && /Waiting for the PACT robot/.test(l.stage) && /Taking longer than 5 minutes/.test(l.text), 20000); say(`on reopening: "${c.word}" · clock ${c.left} · ${c.stage}`); await shot(page, "S16-reopened-late-in-line");
  expect(!/Timed out|never sent|kept on this screen/.test(c.note + c.text), "no 'not sent' wording");
  expect(JSON.stringify(store.table("wip_pact_queue")[0]) === before, "nothing was sent again by reopening");
  store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9016" });
  const d = await until(page, "Completed", (l) => /Completed/.test(l.title), 20000); say(`then: "${d.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1, "one challan");
  await ctx.close();
});

await run("S17", "Challan never left the screen, screen off for 6 minutes: on reopening it is NOT sent by itself; a person must press Send", async (say) => {
  const ctx = await screen(); let block = true;
  await ctx.route("**/api/wip-inbox", async (r) => { if (r.request().method() === "POST" && block) await r.abort("internetdisconnected"); else await r.continue(); });
  let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 23);
  await until(page, "wait box", (l) => !!l.word);
  await ageLocal(page, 360000); await page.close(); block = false; say("screen off 6 minutes before the challan reached the server; internet back");
  page = await openPage(ctx);
  const c = await until(page, "Timed out bar", (l) => /Timed out|never sent/.test(l.note) && !l.open, 20000); say(`bar: ${c.note.slice(0, 220)}`);
  await sleep(6000); expect(n("wip_challan_entries") === 0, "not sent by itself"); say("after 6 s: nothing sent by itself");
  await page.reload(); await ready(page);
  await until(page, "never sent bar", (l) => /never sent/.test(l.note), 20000);
  await page.evaluate(() => { [...document.querySelectorAll("#txNote .btn")].find((b) => /Send now/.test(b.textContent)).click(); });
  await until(page, "sent", () => n("wip_challan_entries") === 1, 20000); say("person pressed Send now: " + counts());
  await ctx.close();
});

await run("S18", "Switch on but the SQL not run yet: a listed screen submits exactly the old way (no Paused, no 5-minute box)", async (say) => {
  const real = store.handle;
  store.handle = (m, u, h, b) => (u.startsWith("/rest/v1/production_transactions") ? { status: 404, body: '{"code":"PGRST205","message":"table not found"}' } : real(m, u, h, b));
  try {
    const ctx = await screen(), page = await openPage(ctx); await ready(page);
    await page.evaluate(() => { localStorage.removeItem("sukhna_tx_mode_v1"); });
    await page.reload(); await ready(page); await sleep(1500);
    await typeSubmit(page, 0, 24);
    const seen = []; const t0 = Date.now();
    while (Date.now() - t0 < 15000 && n("wip_pact_queue") < 1) { const l = await lock(page); const x = l.word || l.title; if (x && seen.at(-1) !== x) seen.push(x); await sleep(150); }
    await sleep(2500); const l2 = await lock(page); const x2 = l2.word || l2.title; if (x2 && seen.at(-1) !== x2) seen.push(x2);
    say(`boxes seen: ${seen.join(" → ")}`); expect(!seen.includes("Paused"), "never Paused");
    store.robot("wip_pact_queue", lastEntry().id, "done", { pact_doc: "RFP-26-27/9018" });
    const c = await until(page, "Done", (l) => l.open && !l.word && /Printing|Done|Completed/.test(l.title + l.text), 30000); say(`ended: "${c.title}"`);
    say(counts()); expect(n("wip_challan_entries") === 1 && recs().length === 0, "saved the old way");
    await ctx.close();
  } finally { store.handle = real; }
});

/* ---- owner 2026-12-28: "Persistent Full-Screen Lock and Backend Command Protection" ---- */
await run("L1", "Refresh while the robot works, with NOTHING remembered on the screen: the lock comes back from the server, nothing is sent again", async (say) => {
  const ctx = await screen(); let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 31);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  const before = JSON.stringify(store.table("wip_pact_queue")[0]);
  await page.evaluate(() => { localStorage.removeItem("sukhna_tx_wait_v1"); localStorage.removeItem("sukhna_wip_jobs_v2"); }); say("the screen forgets its own note of the wait (as after a cleared app)");
  await page.reload(); say("browser refreshed");
  const a = await until(page, "lock back", (l) => l.open && /entering it now/.test(l.stage), 25000); say(`after refresh: "${a.word}" · clock ${a.left} · ${a.stage}`); await shot(page, "L1-lock-back-after-refresh");
  expect((await page.evaluate(() => wipLockBusy)) === true, "screen locked again");
  await page.close(); say("browser tab closed");
  page = await openPage(ctx); say("tab opened again");
  const b = await until(page, "lock back again", (l) => l.open && /entering it now/.test(l.stage), 25000); say(`after reopen: "${b.word}" · ${b.stage}`);
  expect(JSON.stringify(store.table("wip_pact_queue")[0]) === before && n("wip_challan_entries") === 1, "the command was not started again"); say("robot's queue row unchanged; " + counts());
  store.table("wip_print_jobs").push({ entry_id: id, status: "printed", ref: "DASH-WIP-" + id });
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9101" });
  const c = await until(page, "Completed", (l) => /Completed/.test(l.title), 20000); say(`ended: "${c.title}" · ${c.text.slice(0, 260)}`); await shot(page, "L1-completed");
  expect(/not sent again/.test(c.text), "says it was not sent again");
  await page.evaluate(() => wipLockHide()); await sleep(1500);
  expect((await page.evaluate(() => wipLockBusy)) === false && !(await lock(page)).open, "unlocked after OK");
  await page.reload(); await ready(page); await sleep(4000);
  expect(!(await lock(page)).open, "no lock after the command is finished"); say("after the result: a refresh shows no lock");
  await ctx.close();
});

await run("L2", "Second command while locked, page lock bypassed: the server refuses it (WIP, FG, Secondary, no-key request); a second tab of the same screen locks too", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 32);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const got = [];
  for (const [api, kind] of [["/api/wip-inbox", "wip"], ["/api/fg-inbox", "fg"], ["/api/sp-inbox", "sp"]]) got.push((await direct(page, api, kind, MIS)).error);
  got.push((await direct(page, "/api/wip-inbox", "wip", MIS, { client_key: undefined })).error);
  say(`sent straight to the server while locked (WIP, FG, Secondary, no key): ${got.join(", ")}`);
  expect(got.every((e) => e === "screen_busy"), "all refused with screen_busy");
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1 && n("fg_pact_queue") === 0 && n("sp_pact_queue") === 0, "nothing new saved or queued");
  const tab = await openPage(ctx, "fg"); say("a second tab of the same screen is opened on the FG page");
  const a = await until(tab, "second tab locked", (l) => l.open && !!l.word, 30000); say(`second tab: "${a.word}" · ${a.stage}`); await shot(tab, "L2-second-tab-locked");
  const other = await direct(page, "/api/wip-inbox", "wip", COLD); say(`the same request as Cold Section: ${other.saved ? "saved" : other.error}`); expect(other.saved === true, "another screen is not held");
  await ctx.close();
});

await run("L3", "Three screens: each is locked only by its own command; finishing one frees only that one", async (say) => {
  const A = await screen(MIS, "MIS Screen"), B = await screen(COLD, "Cold Section"), C = await screen(THIRD, "Third Screen");
  const pa = await openPage(A), pb = await openPage(B, "fg"), pc = await openPage(C, "sp");
  await Promise.all([ready(pa), ready(pb), ready(pc)]);
  await Promise.all([typeSubmit(pa, 0, 33), typeSubmit(pb, 0, 4), typeSubmit(pc, 0, 2)]);
  await until(pa, "all three queued", () => n("wip_pact_queue") === 1 && n("fg_pact_queue") === 1 && n("sp_pact_queue") === 1, 40000);
  const st = async () => [await lock(pa), await lock(pb), await lock(pc)].map((l) => (l.open && l.word ? "locked" : "free")).join(" / ");
  say(`MIS / Cold / Third after three Submits at the same time: ${await st()}`); expect((await st()) === "locked / locked / locked", "all three locked by their own command");
  say(`servers on the queue rows: WIP ${store.table("wip_pact_queue")[0].server}, FG ${store.table("fg_pact_queue")[0].server}, Secondary ${store.table("sp_pact_queue")[0].server}`);
  store.robot("fg_pact_queue", store.table("fg_pact_queue")[0].entry_id, "done", { pact_doc: "FGRN-26-27/9103" });
  await until(pb, "Cold done", (l) => l.open && !l.word && /Completed|Printing|Posted|Done/.test(l.title + l.text), 30000);
  await pb.evaluate(() => wipLockHide()); await sleep(7000);
  say(`after Cold Section's command is posted: ${await st()}`); expect((await st()) === "locked / free / locked", "only Cold Section is free");
  const again = await direct(pb, "/api/fg-inbox", "fg", COLD); expect(again.saved === true, "Cold Section can submit again"); say("Cold Section's next challan is taken; MIS and Third still refused: " + [(await direct(pa, "/api/wip-inbox", "wip", MIS)).error, (await direct(pc, "/api/sp-inbox", "sp", THIRD)).error].join(", "));
  await A.close(); await B.close(); await C.close();
});

await run("L4", "Display OFF and ON (page kept in memory): still locked, and the real result shows at once when the screen is on again", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 34);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await hide(page, true); say("display off"); await sleep(5000);
  expect((await lock(page)).open && (await page.evaluate(() => wipLockBusy)) === true, "locked while the display is off");
  await hide(page, false); say("display on");
  const a = await until(page, "robot entering", (l) => l.open && /entering it now/.test(l.stage), 10000); say(`still locked: "${a.word}" · ${a.stage}`);
  await hide(page, true); store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9104" }); say("display off; the robot finishes meanwhile"); await sleep(3000);
  await hide(page, false);
  const c = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing|Did the slip print/.test(l.title + l.text), 8000); say(`display on: "${c.title}" (the usual end of Submit & Print)`);
  say(counts()); expect(n("wip_challan_entries") === 1, "one challan");
  await ctx.close();
});

await run("L5", "Device restarted (browser closed completely, opened again with its kept data): the lock is back with the real status", async (say) => {
  let ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 35);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id, before = JSON.stringify(store.table("wip_pact_queue")[0]);
  const kept = await ctx.storageState(); await ctx.close(); say("device switched off (everything closed)");
  store.robot("wip_pact_queue", id, "processing"); await sleep(1500);
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: kept });
  await ctx.route("**/api/wip-jobs*", (r) => r.fulfill({ json: JOBS })); await ctx.addInitScript(() => { window.print = () => {}; });
  page = await ctx.newPage(); page.on("dialog", (d) => d.accept().catch(() => {}));
  await page.goto(`${BASE}/wip/index.html`); say("device on again, dashboard opened (plain address, no date)");
  const a = await until(page, "lock back", (l) => l.open && /entering it now/.test(l.stage), 25000); say(`after restart: "${a.word}" · clock ${a.left} · ${a.stage}`); await shot(page, "L5-lock-after-restart");
  expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "nothing sent again");
  store.robot("wip_pact_queue", id, "failed", { note: "Search window did not open: check PACT, then press Retry" });
  const c = await until(page, "failed box", (l) => l.open && !l.word && /PACT submission failed/.test(l.title), 20000); say(`robot failed with a clear reason: "${c.title}" · ${c.text.slice(0, 150)}`);
  await page.evaluate(() => wipLockHide()); await sleep(1000);
  expect((await page.evaluate(() => wipLockBusy)) === false, "unlocked after a clear failure");
  expect(before.length > 0, "x");
  await ctx.close();
});

await run("L6", "Internet lost for more than 5 minutes while the robot works: stays locked (Paused); back online it shows the real status, nothing sent again", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 36);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id; store.robot("wip_pact_queue", id, "processing");
  await until(page, "robot entering", (l) => /entering it now/.test(l.stage));
  await ctx.setOffline(true);
  const a = await until(page, "Paused", (l) => l.word === "Paused", 30000); say(`internet lost: "${a.word}" · ${a.stage}`);
  await ageLocal(page, 420000); ageRecord(420000); say("7 minutes pass with no internet"); await sleep(7000);
  const b = await lock(page); say(`still: "${b.word}" · clock ${b.left}`); await shot(page, "L6-paused-after-7-min");
  expect(b.open && b.word === "Paused" && (await page.evaluate(() => wipLockBusy)) === true && !/Timed out/.test(b.note), "still locked and Paused");
  await ctx.setOffline(false); say("internet back");
  const c = await until(page, "real status", (l) => l.open && l.word !== "Paused" && /entering it now/.test(l.stage), 30000); say(`then: "${c.word}" · ${c.stage}`);
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9106" });
  const d = await until(page, "Completed", (l) => l.open && !l.word && /Completed|Printing/.test(l.title + l.text), 30000); say(`ended: "${d.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "one challan, one queue row");
  await ctx.close();
});

await run("L7", "Retry is a command too: same wait box, survives a refresh, and a new Submit is refused meanwhile", async (say) => {
  const ctx = await screen(); let page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 37);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id;
  store.robot("wip_pact_queue", id, "failed", { note: "Search window did not open: check PACT, then press Retry" });
  await until(page, "failed box", (l) => l.open && !l.word && /PACT submission failed/.test(l.title), 20000);
  await page.evaluate(() => wipLockHide());
  await page.waitForFunction(() => [...document.querySelectorAll("#wipItems button")].some((b) => b.textContent === "Retry"), null, { timeout: 20000 });
  await page.evaluate(() => { [...document.querySelectorAll("#wipItems button")].find((b) => b.textContent === "Retry").click(); }); say("Retry pressed on the failed challan");
  const a = await until(page, "wait box", (l) => l.open && l.word === "Processing" && /robot/.test(l.stage), 20000); say(`wait box: "${a.word}" · ${a.stage}`);
  expect(store.table("wip_pact_queue")[0].status === "pending", "back in the robot's line");
  await page.reload(); say("browser refreshed");
  const b = await until(page, "lock back", (l) => l.open && !!l.word && /robot/.test(l.stage), 25000); say(`after refresh: "${b.word}" · ${b.stage}`);
  const again = await direct(page, "/api/wip-inbox", "wip", MIS); say(`a new challan sent straight to the server: ${again.error}`); expect(again.error === "screen_busy", "refused while the Retry is with the robot");
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9107" });
  const c = await until(page, "Completed", (l) => /Completed/.test(l.title), 20000); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1 && store.table("wip_pact_queue")[0].attempts <= 1, "one challan, one queue row");
  await ctx.close();
});

await run("L8", "The server refuses a Submit because the screen is busy (lock bypassed in another tab): the typed challan is not kept, the real lock is shown", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  const first = await direct(page, "/api/fg-inbox", "fg", MIS, { item_code: "TJ-9", batch: 1 }); expect(first.saved === true, "a command of this screen is with the robot (sent from elsewhere)");
  say("this screen already has a command with the robot (DASH-FG-" + first.items[0].id + "), but this tab does not show it yet");
  await typeSubmit(page, 0, 38);
  const a = await until(page, "real lock", (l) => l.open && !!l.word && /Not submitted/.test(l.note), 30000); say(`bar: ${a.note.slice(0, 180)}`); say(`box: "${a.word}" · ${a.stage}`); await shot(page, "L8-refused-busy");
  expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 0, "the typed WIP challan was not saved or queued");
  const kept = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("sukhna_wip_jobs_v2") || "{}")).includes('"qty":38')); expect(!kept, "no copy kept on the screen to be sent later");
  store.robot("fg_pact_queue", first.items[0].id, "done", { pact_doc: "FGRN-26-27/9108" });
  await until(page, "Completed", (l) => /Completed/.test(l.title), 20000);
  await page.evaluate(() => wipLockHide()); await page.reload(); await ready(page); await sleep(5000);
  expect(n("wip_challan_entries") === 1, "the refused challan is never sent later by itself"); say("after the first one is posted and a refresh: the refused challan is not sent by itself; " + counts("fg_pact_queue"));
  await ctx.close();
});

await run("L9", "Edit of a posted WIP challan is a command too: the screen locks until the robot has changed it; a new Submit is refused meanwhile", async (say) => {
  const ctx = await screen(), page = await openPage(ctx); await ready(page);
  await typeSubmit(page, 0, 39);
  await until(page, "queued", () => n("wip_pact_queue") === 1);
  const id = lastEntry().id;
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9109" });
  await until(page, "slip question", (l) => l.open && !l.word && /Did the slip print|Completed/.test(l.title + l.text), 30000);
  await page.evaluate(() => wipLockHide()); await sleep(3500); await page.evaluate(() => wipLockHide());
  await page.waitForFunction(() => [...document.querySelectorAll("#wipItems button")].some((b) => b.textContent === "Edit"), null, { timeout: 20000 });
  await page.evaluate(() => { window.prompt = () => "41"; });
  expect(!(await lock(page)).open, "free after the challan is posted");
  await page.evaluate(() => { [...document.querySelectorAll("#wipItems button")].find((b) => b.textContent === "Edit").click(); }); say("Edit pressed on the posted challan, quantity 39 changed to 41 (the robot is to change PACT)");
  await until(page, "back in the line", () => store.table("wip_pact_queue")[0].status === "pending", 15000);
  const a = await until(page, "locked again", (l) => l.open && !!l.word && /robot/.test(l.stage), 30000); say(`box: "${a.word}" · ${a.stage}`); await shot(page, "L9-edit-locks");
  const again = await direct(page, "/api/fg-inbox", "fg", MIS); say(`a new challan sent straight to the server: ${again.error}`); expect(again.error === "screen_busy", "refused while the change is with the robot");
  store.robot("wip_pact_queue", id, "done", { pact_doc: "RFP-26-27/9109" });
  const c = await until(page, "Completed", (l) => /Completed/.test(l.title), 20000); say(`ended: "${c.title}"`);
  say(counts()); expect(n("wip_challan_entries") === 1 && n("wip_pact_queue") === 1, "one challan, one queue row");
  await ctx.close();
});

await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n==== ${results.length - bad.length} of ${results.length} scenarios passed ====`);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.id}  ${r.title}${r.ok ? "" : "\n      " + r.error.slice(0, 400)}`);
if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(results, null, 2));
if (arg("log")) fs.writeFileSync(arg("log"), nextLog + "\n---- store requests ----\n" + store.log.slice(-80).join("\n"));
stopAll();
process.exit(bad.length ? 1 : 0);
