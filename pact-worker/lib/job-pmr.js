// Job + PMR automation for PACT web - READ-ONLY stage.
//
// Status 2026-11-30: built against the LIVE company with every write blocked by
// lib/pact-web-guard.js. Implemented and runnable: login (one session for the whole run),
// step timing, reading the Jobs list, finding a Job by exact name (duplicate check) and listing
// Jobs that still have a pending PMR. Filling the Job / PMR forms is NOT implemented yet: those
// selectors must be captured from the real forms in a session approved by the PACT admin and
// the owner, and Save / Post need a separate approval per product and date.
//
// Selectors used here all come from the real PACT web pages captured on 2026-11-30
// (Home tiles "Jobs" and "Production Material Request"; data from the Jobs list and the PMR
// Link list is read from PACT's own responses, Common/GetCostCenterSummary and
// Document/GetLinkDetails, which the screens load anyway).

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { installGuard } = require('./pact-web-guard');

// ---------- step timer ----------
function makeTimer(log) {
  const t0 = Date.now();
  const steps = [];
  async function step(name, fn) {
    const s = Date.now();
    try {
      const r = await fn();
      const ms = Date.now() - s; steps.push({ name, ms, ok: true });
      log(`  ok   ${name} (${(ms / 1000).toFixed(1)}s)`);
      return r;
    } catch (e) {
      const ms = Date.now() - s; steps.push({ name, ms, ok: false, error: String(e.message).split('\n')[0] });
      log(`  FAIL ${name} (${(ms / 1000).toFixed(1)}s): ${String(e.message).split('\n')[0]}`);
      throw e;
    }
  }
  return { step, steps, total: () => Date.now() - t0 };
}

// ---------- session ----------
// One browser + one logged-in page for the whole run (no per-job login).
// Un-minimize the shared Chrome window(s) over the raw DevTools socket (no Playwright attach needed).
// Returns a function that minimizes them again, or null when nothing was minimized.
async function showChromeWindow(cdp, log = console.log) {
  try {
    const base = cdp.replace(/\/+$/, '');
    const v = await (await fetch(base + '/json/version')).json();
    const list = await (await fetch(base + '/json/list')).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    let id = 0; const pend = {};
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) pend[d.id](d.result || {}); };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; setTimeout(() => rej(new Error('socket timeout')), 10000); });
    const shown = new Set();
    for (const t of list.filter((x) => x.type === 'page')) {
      const w = await send('Browser.getWindowForTarget', { targetId: t.id });
      if (w.windowId && !shown.has(w.windowId) && w.bounds && w.bounds.windowState === 'minimized') {
        await send('Browser.setWindowBounds', { windowId: w.windowId, bounds: { windowState: 'normal' } });
        shown.add(w.windowId);
      }
    }
    if (!shown.size) { ws.close(); return null; }
    log('  Chrome window was minimized: shown for this run');
    await new Promise((r) => setTimeout(r, 1500));
    return async () => {
      for (const windowId of shown) await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }).catch(() => {});
      ws.close();
    };
  } catch (e) { log('  could not check the Chrome window state: ' + String(e.message || e).split(String.fromCharCode(10))[0]); return null; }
}

async function openSession({ outDir, log = console.log, headless = true, trace = true, profile = null }) {
  fs.mkdirSync(outDir, { recursive: true });
  // Local Chrome mode (owner 2026-12-04: "use PACT Chrome, not the AWS server"): a visible Google
  // Chrome window on the owner's PC with its own saved profile (WIP_CHROME_PROFILE). The owner logs
  // in there once with "Remember me"; the robot reuses that login and never types a password.
  const profileDir = process.env.WIP_CHROME_PROFILE || '';
  // Shared-window mode (owner 2026-12-04: "where I submit, log in PACT in the same Chrome and use
  // Playwright"): attach to the owner's already-open Chrome (started by start-pact-chrome.bat with a
  // local debugging port) and work in ONE new tab there. That tab shares the owner's PACT login, so
  // nothing is re-typed. The guard is installed on the robot's tab only; the owner's tabs are untouched.
  const cdp = process.env.WIP_CHROME_CDP || '';
  if (cdp) {
    // A minimized window freezes its tabs and connectOverCDP then hangs (2026-12-04), so un-minimize
    // first over Chrome's raw debugging socket; closeSession minimizes it again afterwards.
    const restoreMin = await showChromeWindow(cdp, log);
    // WIP page switch "PACT robot window" (owner 2026-12-04), passed by wip_agent.py:
    //   '1' Show: the robot works in its OWN window on screen (a bit slower, to follow), and leaves it
    //       open when PACT stops the entry, so the owner can see the problem and finish by hand.
    //   '0' Hide: its own window kept off-screen (not minimized: a minimized window freezes the tab).
    //   ''  old behaviour: a tab in the PACT window.
    const mode = process.env.WIP_SHOW_WINDOW === '1' ? 'show' : process.env.WIP_SHOW_WINDOW === '0' ? 'hide' : '';
    const browser = await chromium.connectOverCDP(cdp, { timeout: 60000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error('the shared Chrome window has no profile open: run start-pact-chrome.bat');
    let page;
    if (mode) {
      const bcdp = await browser.newBrowserCDPSession();
      const opened = context.waitForEvent('page', { timeout: 20000 });
      const { targetId } = await bcdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: mode === 'hide' });
      page = await opened;
      try {
        const { windowId } = await bcdp.send('Browser.getWindowForTarget', { targetId });
        const bounds = mode === 'show' ? { left: 20, top: 10, width: 1480, height: 1020, windowState: 'normal' }
                                       : { left: -4000, top: 0, width: 1480, height: 1020, windowState: 'normal' };
        await bcdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        await bcdp.send('Browser.setWindowBounds', { windowId, bounds: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height } });
        log('  robot window: ' + (mode === 'show' ? 'shown on screen' : 'off-screen'));
      } catch (e) { log('  robot window placement failed: ' + String(e.message).split(String.fromCharCode(10))[0]); }
    } else {
      page = await context.newPage();
    }
    // Same screen size the robot was built and tested with (SlickGrid only draws the columns that
    // fit, so a smaller window shifts the Qty cell). Applies to the robot's tab only.
    await page.setViewportSize({ width: 1440, height: 900 });
    // The window may sit behind other windows (or was just un-minimized): the page then has no focus
    // and PACT's grid editor drops typed values (2026-12-04, Qty stayed 0). Make the robot's tab act
    // focused; this changes nothing for the owner's own tabs.
    try { const f = await context.newCDPSession(page); await f.send('Emulation.setFocusEmulationEnabled', { enabled: true }); }
    catch (e) { log('  focus emulation not available: ' + String(e.message).split(String.fromCharCode(10))[0]); }
    await page.bringToFront();
    const host = process.env.PACT_URL ? new URL(process.env.PACT_URL).host : null;
    const guard = await installGuard(page, { log, host, profile });
    page.setDefaultTimeout(30000);
    return { browser, context, page, guard, outDir, log, profileDir, shared: true, restoreMin, windowMode: mode };
  }
  let browser = null, context;
  // serviceWorkers 'block': a service worker could fetch outside context.route, so none may register.
  const ctxOpts = { ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' };
  if (profileDir) {
    context = await chromium.launchPersistentContext(profileDir, { ...ctxOpts, channel: 'chrome', headless: false });
  } else {
    browser = await chromium.launch({ headless });
    context = await browser.newContext(ctxOpts);
  }
  const host = process.env.PACT_URL ? new URL(process.env.PACT_URL).host : null;
  const guard = await installGuard(context, { log, host, profile });
  if (trace) await context.tracing.start({ screenshots: true, snapshots: true });
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(30000);
  return { browser, context, page, guard, outDir, log, profileDir };
}

// Local Chrome mode: open PACT with the saved profile. Already logged in -> done. Login form with
// the remembered user/password filled -> press Select. Empty form -> stop and ask the owner to log
// in once (node wip_local_login.js). The robot never types a password here.
// One retry: in the shared window the first try sometimes never reaches the home page although PACT
// accepted the login (2026-12-04, intermittent).
async function loginRemembered(sess) {
  try { return await loginRememberedOnce(sess); } catch (e) {
    if (/not logged in/.test(e.message)) throw e;
    sess.log('  login try 1 failed (' + e.message.slice(0, 80) + '); trying once more');
    return loginRememberedOnce(sess);
  }
}

async function loginRememberedOnce(sess) {
  const { page } = sess;
  const url = process.env.PACT_URL;
  if (!url) throw new Error('PACT_URL must be set in the env file');
  const home = page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 45000 });
  home.catch(() => {});
  await page.goto(url.replace(/#.*$/, '').replace(/\/?$/, '/'), { waitUntil: 'domcontentloaded' });
  const userBox = page.getByRole('textbox', { name: 'Enter User Name' });
  const first = await Promise.race([
    home.then(() => 'home'),
    userBox.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'form'),
  ]).catch(() => 'none');
  if (first === 'form') {
    await page.waitForTimeout(1500);   // let PACT / Chrome fill the remembered login
    const u = (await userBox.inputValue().catch(() => '')).trim();
    if (!u) throw new Error(sess.shared ? 'PACT is not logged in in the shared Chrome window: log in there once (tick Remember me)' : 'PACT is not logged in on this PC: run "node wip_local_login.js", log in once with Remember me');
    await page.getByRole('button', { name: 'Select' }).click();
    await home.catch(() => { throw new Error('PACT login with the remembered password failed: run "node wip_local_login.js" and log in again'); });
  } else if (first !== 'home') throw new Error('PACT did not open (no login form, no home page)');
  await closeBlockedCallErrors(sess);
  await pmrTile(page).waitFor({ state: 'visible' });
}

async function login(sess) {
  if (sess.shared || sess.profileDir) return loginRemembered(sess);
  const { page } = sess;
  const url = process.env.PACT_URL;
  const user = process.env.PACT_USER;
  const pass = process.env.PACT_PASSWORD || process.env.PACT_PASS;
  if (!url || !user || !pass) throw new Error('PACT_URL / PACT_USER / PACT_PASSWORD must be set in the env file');
  await page.goto(url.includes('#') ? url : url.replace(/\/?$/, '/#/login'), { waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox', { name: 'Enter User Name' }).fill(user);
  await page.getByRole('textbox', { name: 'Password' }).fill(pass);
  const home = page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 45000 });
  await page.getByRole('button', { name: 'Select' }).click();
  await home;                                                     // ribbon loaded = logged in
  await closeBlockedCallErrors(sess);
  await pmrTile(page).waitFor({ state: 'visible' });
}

// The PMR tile on Home > Flows. Same locator the read-only exploration clicked successfully on
// 2026-11-30 (getByText(..., exact) does NOT match it: the tile label wraps; run 1 failed on that).
const pmrTile = (page) => page.getByRole('link', { name: 'Production Material Request', exact: true }).filter({ visible: true }).first();

// WHY: the guard blocks the Home dashboard widgets (ESS/GetQueryData, Report/ReportDataSet).
// PACT then shows an "Error!" dialog: "Failed to execute 'send' on 'XMLHttpRequest': Failed to load
// '.../api/ESS/GetQueryData'" (seen in run 1, 2026-11-30 12:36 IST), which covers the tiles.
// Close it with Escape, and ONLY when the dialog names a request this run's guard blocked;
// any other PACT error stops the run.
async function closeBlockedCallErrors(sess, { waitMs = 4000 } = {}) {
  const { page, guard, log } = sess;
  const msg = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true });
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (await msg.count()) {
      const text = (await msg.first().innerText().catch(() => '')) || '';
      const path = (text.match(/\/api\/([A-Za-z_\/]+)/) || [])[1];
      if (!path || !guard.blocked.some((b) => b.path === path)) throw new Error(`PACT error dialog not caused by the guard: ${text.slice(0, 160)}`);
      await page.keyboard.press('Escape');
      await msg.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => { throw new Error('could not close the PACT error dialog with Escape'); });
      log(`  closed PACT error dialog for blocked ${path}`);
      continue;
    }
    await page.waitForTimeout(250);
  }
}

async function closeSession(sess, { failed = false } = {}) {
  const { context, browser, outDir } = sess;
  if (sess.shared) {   // close only the robot's tab, then disconnect; the owner's Chrome stays open
    try { if (failed) await sess.page.screenshot({ path: path.join(outDir, 'failure.png'), fullPage: true }).catch(() => {}); }
    // NOT browser.close(): on a connectOverCDP browser that shuts down the owner's whole Chrome
    // (seen 2026-12-04). The caller ends with process.exit, which just drops the connection.
    finally {
      if (sess.windowMode === 'show' && failed) {
        // Show mode: leave the half-done entry on screen so the owner can see where PACT stopped and
        // finish/fix it by hand. The write guard ends with this process, so the owner's own Save works.
        sess.log('  robot window left open: PACT stopped this entry; fix it there or close the window');
      } else {
        if (sess.windowMode === 'show') await sess.page.waitForTimeout(3000).catch(() => {});   // let the owner see the result
        await sess.page.close().catch(() => {});
      }
      if (sess.restoreMin) await sess.restoreMin();
    }
    return;
  }
  try {
    if (failed) await sess.page.screenshot({ path: path.join(outDir, 'failure.png'), fullPage: true }).catch(() => {});
    await context.tracing.stop({ path: path.join(outDir, failed ? 'trace-failure.zip' : 'trace.zip') }).catch(() => {});
  } finally { await (browser ? browser.close() : context.close()).catch(() => {}); }
}

// ---------- navigation helpers (real tiles on the Home "Flows" page) ----------
async function goHome(page) {
  const flows = page.getByText('Flows', { exact: true }).first();
  if (await flows.isVisible().catch(() => false)) await flows.click();
  await pmrTile(page).waitFor({ state: 'visible' });
}

// Opens the Jobs list and returns every active Job row from PACT's own responses.
async function readJobsList(page) {
  const rows = [];
  const collect = async (r) => {
    if (!/\/api\/Common\/GetCostCenterSummary/i.test(r.url()) || r.status() !== 200) return;
    try { const j = await r.json(); for (const t of (j.Tables || [])) for (const x of t) if (x && 'NodeID' in x) rows.push(x); } catch {}
  };
  page.on('response', collect);
  try {
    const first = page.waitForResponse((r) => /\/api\/Common\/GetCostCenterSummary/i.test(r.url()), { timeout: 45000 });
    await page.getByText('Jobs', { exact: true }).filter({ visible: true }).first().click();
    await first;
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});   // remaining pages of the list
  } finally { page.off('response', collect); }
  const byNode = new Map();
  for (const x of rows) byNode.set(x.NodeID, x);
  return [...byNode.values()];
}

// Opens a NEW Production Material Request (nothing is saved: the guard blocks every write)
// and returns PACT's pending-link list (Jobs that still need a PMR).
async function readPendingPmrJobs(page) {
  const resp = page.waitForResponse((r) => /\/api\/Document\/GetLinkDetails/i.test(r.url()) && r.status() === 200, { timeout: 60000 });
  await pmrTile(page).click();
  const r = await resp;
  const bytes = (await r.body()).length;
  const j = await r.json();
  const list = (j.Tables && j.Tables[0]) || [];
  return { bytes, list };
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();

// Duplicate check: exact name (case/space-insensitive) among the Jobs list rows.
function findJobByName(jobs, name) {
  const n = norm(name);
  return jobs.filter((j) => !j.IsGroup && norm(j.Name) === n);
}

// Excel-style serial date (PACT CreatedDate) -> ISO date.
function serialToIso(v) {
  const n = Number(v); if (!isFinite(n) || n <= 0) return '';
  return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
}

// ---------- not implemented yet (needs approved capture of the real forms) ----------
function notYet(what) {
  return async () => { throw new Error(`${what} is not implemented yet: its selectors must be captured from the real form in an approved session (no guessed selectors).`); };
}
const fillJobForm = notYet('Filling the Add Jobs / Details > Output form');
const fillPmrForm = notYet('Filling the PMR form (Link Info, Batch, sizes)');

module.exports = {
  makeTimer, openSession, login, closeSession, goHome, closeBlockedCallErrors,
  readJobsList, readPendingPmrJobs, findJobByName, serialToIso, norm,
  fillJobForm, fillPmrForm,
};
