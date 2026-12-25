'use strict';
/**
 * Sukhna usage report: reads ONE PACT report, "DASH Usage Vouchers Created", through PACT's web version.
 * Strictly read-only. It is separate from every robot: its own Chrome profile, its own window, its own files.
 *
 *   node pact-fetch.js login                opens a Chrome window on PACT's login page with this tool's own
 *                                           profile. The owner logs in ONCE there with "Remember Me" ticked.
 *                                           This script never types, reads or stores a password.
 *   node pact-fetch.js fetch YYYY-MM-DD     reads the vouchers created on that date (Factory location) and
 *                                           writes <stateDir>/pact-vouchers/<date>.json
 *
 * Safety: every request of the page goes through the dashboard's existing read-only guard
 * (pact-worker/lib/pact-web-guard.js, used as it is, not changed). On top of it this script allows only
 * the definition and the rows of report id `pactReportId` and the location list its filter panel needs.
 * Anything else, and every save / post call, is stopped before it leaves this PC. Nothing is clicked
 * except: Log in (remembered login), BI, List of Reports, the report, its date boxes, Factory, OK.
 */
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./run');

const log = (...a) => console.error(new Date().toISOString(), ...a);
const ddmmyyyy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };

function setup() {
  const cfg = loadConfig();
  const worker = cfg.pactWorkerDir || 'C:/Users/Admin/Documents/GitHub/Sukhna-Foods-Operations-Dashboard/pact-worker';
  const env = {};
  for (const l of fs.readFileSync(cfg.envFile, 'utf8').split(/\r?\n/)) { const m = /^([A-Z_0-9]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2].trim(); }
  if (!env.PACT_URL) throw new Error('PACT_URL missing in the env file');
  const { chromium } = require(path.join(worker, 'node_modules', 'playwright'));
  const guard = require(path.join(worker, 'lib', 'pact-web-guard.js'));
  const url = env.PACT_URL.replace(/#.*$/, '').replace(/\/?$/, '/');
  return {
    cfg, chromium, guard, url, host: new URL(url).host,
    profileDir: cfg.pactProfileDir || path.join(cfg.stateDir, '..', 'chrome-profile'),
    reportId: String(cfg.pactReportId || '10283'), title: cfg.pactReportTitle || 'DASH Usage Vouchers Created',
    location: cfg.pactLocationName || 'Factory',
  };
}

/** What this script adds to the existing guard: its own report (definition + rows) and the location list. */
function extraAllowed(req, s) {
  const u = req.url(), m = req.method();
  const p = s.guard.apiPath(u) || '';
  const q = (k) => { try { return new URL(u).searchParams.get(k); } catch { return null; } };
  if (m === 'GET' && /^Report\/GetReport$/i.test(p)) return new RegExp(`^\\[0,${s.reportId},`).test(q('param') || '');
  if (m === 'GET' && /^Common\/GetCostCenterGridViewList$/i.test(p)) return q('CostCenterID') === '50002';
  if (m === 'POST' && /^Report\/ReportDataSet$/i.test(p)) {
    let b = {}; try { b = JSON.parse(req.postData() || '{}'); } catch { /* not JSON */ }
    return (b.QueryCode === 'RPT022' && String(b.p2) === s.reportId) || (b.QueryCode === 'RPT010' && String(b.p1) === s.reportId);
  }
  if (m === 'POST' && /^Common\/GetCostCenterSummary$/i.test(p)) {
    const body = req.postData() || '';
    return /50002/.test(body) && !/save|delete|update/i.test(body);       // the location tree of the filter panel
  }
  return false;
}

async function open(s, visible) {
  fs.mkdirSync(s.profileDir, { recursive: true });
  const context = await s.chromium.launchPersistentContext(s.profileDir, {
    channel: 'chrome', headless: false, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', ignoreHTTPSErrors: true,
    args: visible ? [] : ['--window-position=-4000,0'],                    // off-screen (a minimized window freezes its tab)
  });
  const state = { blocked: [], rows: null };
  await context.route('**/*', async (route) => {
    const req = route.request();
    let host = ''; try { host = new URL(req.url()).host; } catch { /* about:blank */ }
    const c = s.guard.classify(req, s.host, null);
    const mine = c === 'block' && host === s.host && extraAllowed(req, s);
    if (c === 'block' && !mine) {
      state.blocked.push(`${req.method()} ${s.guard.apiPath(req.url()) || req.url().split('?')[0]}`);
      return route.abort('blockedbyclient');
    }
    // the rows of our report: read here so a large answer is never lost, then handed on to the page unchanged
    if (mine && req.method() === 'POST' && /RPT022/.test(req.postData() || '')) {
      const resp = await route.fetch({ timeout: 300000 });
      const text = await resp.text();
      state.rows = text;
      return route.fulfill({ response: resp, body: text });
    }
    return route.continue();
  });
  context.on('page', (p) => p.on('websocket', (ws) => log('websocket seen (not used): ' + ws.url())));
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(30000);
  return { context, page, state };
}

/** Opens PACT. Already logged in -> ok. Login page with the remembered login filled -> press Log in. Else -> not logged in. */
async function enter(s, sess) {
  const { page } = sess;
  const home = page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 60000 }).catch(() => null);
  await page.goto(s.url, { waitUntil: 'domcontentloaded' });
  const btn = page.getByRole('button', { name: /^\s*(log in|select)\s*$/i }).first();
  const first = await Promise.race([home.then((r) => (r ? 'home' : 'none')), btn.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'form').catch(() => 'none')]);
  if (first === 'home') return true;
  if (first !== 'form') throw new Error('PACT did not open (no login page, no home page)');
  await page.waitForTimeout(2500);                                         // let PACT fill its remembered login
  const filled = await page.evaluate(() => {
    const i = [...document.querySelectorAll('input')].filter((x) => x.offsetParent !== null && /text|password/i.test(x.type || 'text'));
    return i.length >= 2 && i.every((x) => (x.value || '').length > 0);    // only "is something there": the values are never read out
  });
  if (!filled) return false;
  const again = page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 60000 }).catch(() => null);
  await btn.click();
  return !!(await again);
}

async function cmdLogin(s) {
  const sess = await open(s, true);
  try {
    if (await enter(s, sess)) { console.log('PACT is logged in for the usage report. You can close this window.'); return; }
    console.log('Log in to PACT in the Chrome window that opened, with "Remember Me" ticked. Waiting up to 10 minutes...');
    const ok = await sess.page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 600000 }).catch(() => null);
    console.log(ok ? 'Logged in. The daily report can now read PACT by itself.' : 'No login seen. Nothing was changed.');
  } finally { await sess.context.close().catch(() => {}); }
}

/** { Tables, Columns } -> unique vouchers [{ doc, created, narr }] (column order = the report's own order). */
function reduce(text) {
  const j = JSON.parse(text);
  const cols = (j.Columns && j.Columns[0] || []).filter((c) => !/Ver$/.test(c));
  const rows = j.Tables && j.Tables[0];
  if (!Array.isArray(rows) || cols.length < 7) throw new Error('the report answer has no rows table');
  const seen = new Map();
  for (const r of rows) {
    const doc = String(r[cols[0]] == null ? '' : r[cols[0]]).trim();
    if (!/\/\d+$/.test(doc)) continue;
    const created = String(r[cols[2]] == null ? '' : r[cols[2]]);
    const narr = r[cols[3]] == null ? '' : String(r[cols[3]]).trim();
    const e = seen.get(doc);
    if (!e) seen.set(doc, { doc, created, narr });
    else if (narr && !e.narr) e.narr = narr;
  }
  return { lines: rows.length, vouchers: [...seen.values()] };
}

async function cmdFetch(s, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('use: node pact-fetch.js fetch YYYY-MM-DD');
  const outDir = path.join(s.cfg.stateDir, 'pact-vouchers');
  fs.mkdirSync(outDir, { recursive: true });
  const sess = await open(s, process.env.HEADED === '1');
  const { page, state } = sess;
  try {
    if (!(await enter(s, sess))) throw new Error('PACT is not logged in for the usage report: run "node pact-fetch.js login" once and log in with Remember Me');
    // BI > List of Reports (same clicks as the existing read-only sync)
    const listLink = page.locator('ul.Submenu_Ul a.link').filter({ hasText: /^\s*List of Reports\s*$/ }).filter({ visible: true }).first();
    if (!(await listLink.count())) {
      await page.locator('app-sidemenu span.PACTtxt').filter({ hasText: /^\s*BI\s*$/ }).first().click();
      await listLink.waitFor({ state: 'visible', timeout: 20000 });
    }
    await listLink.click();
    const search = page.getByPlaceholder('Search...').filter({ visible: true }).first();
    await search.waitFor({ state: 'visible', timeout: 30000 });
    await search.fill(s.title); await search.press('Enter');
    await page.getByText(s.title, { exact: true }).filter({ visible: true }).first().dblclick();
    // filter panel: created From / To = the date, location = Factory only
    const dates = page.locator('input.date_input').filter({ visible: true });
    await dates.nth(1).waitFor({ state: 'visible', timeout: 45000 });
    for (const i of [0, 1]) { const box = dates.nth(i); await box.click({ clickCount: 3 }); await box.fill(ddmmyyyy(date)); await box.dispatchEvent('change'); }
    await page.getByText('Caption', { exact: true }).filter({ visible: true }).first().click().catch(() => {});
    const got = [await dates.nth(0).inputValue(), await dates.nth(1).inputValue()];
    if (got[0] !== ddmmyyyy(date) || got[1] !== ddmmyyyy(date)) throw new Error(`date filter not set (From ${got[0]}, To ${got[1]})`);
    const clear = page.getByText(/^\s*CLEAR SELECTION/).filter({ visible: true }).first();
    if (await clear.count()) { await clear.click(); await page.waitForTimeout(500); }
    await page.getByText(s.location, { exact: true }).filter({ visible: true }).first().dblclick();
    await page.getByText(/^\s*CLEAR SELECTION\s*\(1\)/).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => { throw new Error(`could not select only the ${s.location} location`); });
    await page.getByRole('button', { name: 'OK', exact: true }).filter({ visible: true }).first().click();
    const t0 = Date.now();
    while (!state.rows && Date.now() - t0 < 300000) await page.waitForTimeout(1000);
    if (!state.rows) throw new Error('no report rows within 5 minutes' + (state.blocked.length ? ` (stopped calls: ${[...new Set(state.blocked)].slice(0, 6).join(', ')})` : ''));
    const red = reduce(state.rows);
    const out = { date, fetchedAt: new Date().toISOString(), location: s.location, reportId: s.reportId, lines: red.lines, vouchers: red.vouchers };
    const file = path.join(outDir, `${date}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(out)); fs.renameSync(`${file}.tmp`, file);
    console.log(JSON.stringify({ ok: true, file, lines: red.lines, vouchers: red.vouchers.length, stopped: [...new Set(state.blocked)].length }));
  } finally {
    if (state.blocked.length) log('calls stopped by the guard: ' + [...new Set(state.blocked)].join(', '));
    await sess.context.close().catch(() => {});
  }
}

if (require.main === module) {
  (async () => {
    const s = setup();
    const [cmd, arg] = process.argv.slice(2);
    if (cmd === 'login') return cmdLogin(s);
    if (cmd === 'fetch') return cmdFetch(s, arg);
    console.log('use: node pact-fetch.js login | fetch YYYY-MM-DD');
  })().catch((e) => { console.log(JSON.stringify({ ok: false, error: String((e && e.message) || e).split('\n')[0].slice(0, 300) })); process.exit(1); });
}
module.exports = { reduce, extraAllowed };
