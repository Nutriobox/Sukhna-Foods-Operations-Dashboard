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
async function openSession({ outDir, log = console.log, headless = true, trace = true }) {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless });
  // serviceWorkers 'block': a service worker could fetch outside context.route, so none may register.
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const host = process.env.PACT_URL ? new URL(process.env.PACT_URL).host : null;
  const guard = await installGuard(context, { log, host });
  if (trace) await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  return { browser, context, page, guard, outDir, log };
}

async function login(sess) {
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
  try {
    if (failed) await sess.page.screenshot({ path: path.join(outDir, 'failure.png'), fullPage: true }).catch(() => {});
    await context.tracing.stop({ path: path.join(outDir, failed ? 'trace-failure.zip' : 'trace.zip') }).catch(() => {});
  } finally { await browser.close().catch(() => {}); }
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
  makeTimer, openSession, login, closeSession, goHome,
  readJobsList, readPendingPmrJobs, findJobByName, serialToIso, norm,
  fillJobForm, fillPmrForm,
};
