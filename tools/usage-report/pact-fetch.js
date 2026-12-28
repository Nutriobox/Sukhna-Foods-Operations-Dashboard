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
  // On a server without the dashboard checkout: Playwright from this folder's own node_modules and an unchanged copy
  // of the guard (cfg.playwrightDir / cfg.pactGuardFile). On the office PC both come from the checkout, as before.
  const pwDir = cfg.playwrightDir || path.join(worker, 'node_modules', 'playwright');
  const env = {};
  for (const l of fs.readFileSync(cfg.envFile, 'utf8').split(/\r?\n/)) { const m = /^([A-Z_0-9]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2].trim(); }
  if (!env.PACT_URL) throw new Error('PACT_URL missing in the env file');
  const { chromium } = require(fs.existsSync(pwDir) ? pwDir : 'playwright');
  const guard = require(cfg.pactGuardFile || path.join(worker, 'lib', 'pact-web-guard.js'));
  const url = env.PACT_URL.replace(/#.*$/, '').replace(/\/?$/, '/');
  return {
    cfg, chromium, guard, url, host: new URL(url).host,
    profileDir: cfg.pactProfileDir || path.join(cfg.stateDir, '..', 'chrome-profile'),
    reportId: String(cfg.pactReportId || '10283'), title: cfg.pactReportTitle || 'DASH Usage Vouchers Created',
    location: cfg.pactLocationName || 'Factory',
    // server (owner 28 Dec): no window at all, so nothing ever takes the screen from PACT or a robot
    headless: !!cfg.pactHeadless, channel: cfg.pactBrowserChannel === undefined ? 'chrome' : cfg.pactBrowserChannel,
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
    channel: s.channel || undefined, headless: !visible && s.headless, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', ignoreHTTPSErrors: true,
    args: visible || s.headless ? [] : ['--window-position=-4000,0'],      // off-screen (a minimized window freezes its tab)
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
  const isHome = (r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200;
  // what PACT answers while logging in: path and status only, never a body
  const seen = [];
  const onResp = async (r) => {
    const p = s.guard.apiPath(r.url()); if (!p || seen.length >= 80) return;
    let note = '';
    if (/GetClientUserDetails/i.test(p)) {
      // shape of PACT's answer only: field names, and short plain texts that look like a message (never tokens or long values)
      try { const j = await r.json(); const flat = (o, d = 0) => (o && typeof o === 'object' && d < 3 ? Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v, d + 1) : [[k, v]])) : []);
        note = ' {' + flat(j).slice(0, 25).map(([k, v]) => (/msg|message|status|error|result|valid|success/i.test(k) && String(v).length < 80 ? `${k}:${v}` : k)).join(',') + '}'; } catch { note = ' {not json}'; }
    }
    seen.push(`${r.request().method()[0]} ${p}=${r.status()}${note}`);
  };
  page.on('response', onResp);
  try {
    const home = page.waitForResponse(isHome, { timeout: 60000 }).catch(() => null);
    await page.goto(s.url, { waitUntil: 'load' });
    const btn = page.getByRole('button', { name: /^\s*(log in|select)\s*$/i }).first();
    const first = await Promise.race([home.then((r) => (r ? 'home' : 'none')), btn.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'form').catch(() => 'none')]);
    if (first === 'home') return true;
    if (first !== 'form') { log('PACT calls while opening: ' + (seen.join(', ') || 'none')); throw new Error('PACT did not open (no login page, no home page)'); }
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(4000);                                       // let PACT fill its remembered login
    const filled = await page.evaluate(() => {
      const i = [...document.querySelectorAll('input')].filter((x) => x.offsetParent !== null && /text|password/i.test(x.type || 'text'));
      return i.length >= 2 && i.every((x) => (x.value || '').length > 0);  // only "is something there": the values are never read out
    });
    if (!filled) {
      const fields = await page.evaluate(() => [...document.querySelectorAll('input')].filter((x) => x.offsetParent !== null).map((x) => `${x.type || 'text'}:${(x.value || '').length > 0 ? 'filled' : 'empty'}`).join(', '));
      log('login page fields: ' + fields);
      return false;
    }
    // PACT sometimes ignores the first press (also seen by the WIP robot): press Log in up to 3 times, 30 s apart
    for (let n = 1; n <= 3; n++) {
      const again = page.waitForResponse(isHome, { timeout: 30000 }).catch(() => null);
      if (!(await btn.isVisible().catch(() => false))) { if (await again) return true; continue; }
      await btn.click().catch(() => {});
      if (await again) return true;
      const msg = await page.locator('.toast-message, .alert, .error, .validation-message').filter({ visible: true }).first().innerText({ timeout: 500 }).catch(() => '');
      log(`Log in press ${n} did not reach the home page${msg ? ' (PACT says: ' + msg.slice(0, 120) + ')' : ''}; PACT answered: ${seen.join(', ') || 'nothing'}`);
    }
    throw new Error('PACT did not open its home page after the remembered login (3 tries)');
  } finally { page.off('response', onResp); }
}

async function cmdLogin(s) {
  const sess = await open(s, true);
  try {
    if (await enter(s, sess)) { console.log('PACT is logged in for the usage report. You can close this window.'); return; }
    // tick "Remember Me" for the owner (only that box; the user name and password are theirs to type)
    // PACT's login page holds the box twice (one copy hidden): tick every copy, and keep it ticked while waiting
    const boxes = sess.page.locator('input.login_checkbox#radio');
    const tick = async () => { for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check({ force: true }).catch(() => {}); };
    await tick();
    const box = boxes.filter({ visible: true }).first();
    const keep = setInterval(() => { tick().catch(() => {}); }, 2000);
    sess.keep = keep;
    console.log('Log in to PACT in the Chrome window that opened ("Remember Me" ticked: ' + (await box.isChecked().catch(() => false)) + '). Waiting up to 10 minutes...');
    const ok = await sess.page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 600000 }).catch(() => null);
    clearInterval(sess.keep);
    if (!ok) { console.log('No login seen. Nothing was changed.'); return; }
    await sess.page.waitForTimeout(6000);                                  // let PACT store its remembered login before the window closes
    if (sess.state.blocked.length) log('calls stopped by the guard during login: ' + [...new Set(sess.state.blocked)].join(', '));
    await sess.context.close().catch(() => {});
    // prove it: open PACT again by itself
    const again = await open(s, false);
    try { console.log((await enter(s, again)) ? 'Logged in and remembered. The daily report can now read PACT by itself.' : 'Logged in, but PACT did NOT remember the login: the daily read will not work yet.'); }
    finally { await again.context.close().catch(() => {}); }
  } finally { await sess.context.close().catch(() => {}); }
}

/**
 * PACT shows an "Error!" box when the guard stopped one of its background calls ("Failed to execute 'send' ...").
 * Only such a box is closed, with Cancel (never Ok); any other PACT error stops the run.
 */
async function closeNotices(page, waitMs = 0) {
  const t0 = Date.now();
  for (;;) {
    const box = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true }).first();
    if (await box.count()) {
      const cancel = page.getByRole('button', { name: /^\s*Cancel\s*$/ }).filter({ visible: true }).last();
      await cancel.click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'));
      await page.waitForTimeout(500);
      continue;
    }
    if (Date.now() - t0 >= waitMs) return;
    await page.waitForTimeout(500);
  }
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

async function cmdFetch(s, date, to) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(date || '') || (to && !re.test(to)) || (to && to < date)) throw new Error('use: node pact-fetch.js fetch YYYY-MM-DD [YYYY-MM-DD]');
  to = to || date;
  const outDir = path.join(s.cfg.stateDir, 'pact-vouchers');
  fs.mkdirSync(outDir, { recursive: true });
  const sess = await open(s, process.env.HEADED === '1');
  const { page, state } = sess;
  let step = 'open PACT';
  try {
    if (!(await enter(s, sess))) throw new Error('PACT is not logged in for the usage report: run "node pact-fetch.js login" once and log in with Remember Me');
    step = 'open BI > List of Reports';
    await closeNotices(page, 6000);
    // BI > List of Reports (same clicks as the existing read-only sync)
    const listLink = page.locator('ul.Submenu_Ul a.link').filter({ hasText: /^\s*List of Reports\s*$/ }).filter({ visible: true }).first();
    if (!(await listLink.count())) {
      await page.locator('app-sidemenu span.PACTtxt').filter({ hasText: /^\s*BI\s*$/ }).first().click();
      await listLink.waitFor({ state: 'visible', timeout: 20000 });
    }
    await listLink.click();
    await closeNotices(page, 2000);
    step = 'find the report in the list';
    const search = page.getByPlaceholder('Search...').filter({ visible: true }).first();
    await search.waitFor({ state: 'visible', timeout: 30000 });
    await search.fill(s.title); await search.press('Enter');
    await page.getByText(s.title, { exact: true }).filter({ visible: true }).first().dblclick();
    await closeNotices(page, 4000);
    step = 'set the date filter';
    // filter panel: created From / To = the date, location = Factory only
    const dates = page.locator('input.date_input').filter({ visible: true });
    await dates.nth(1).waitFor({ state: 'visible', timeout: 45000 });
    // no click on the boxes: a click opens PACT's calendar, which then covers the second box
    for (const i of [0, 1]) { const box = dates.nth(i); await box.fill(ddmmyyyy(i === 0 ? date : to), { force: true }); await box.dispatchEvent('change'); await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(300); }
    await page.getByText('Caption', { exact: true }).filter({ visible: true }).first().click().catch(() => {});
    const got = [await dates.nth(0).inputValue(), await dates.nth(1).inputValue()];
    if (got[0] !== ddmmyyyy(date) || got[1] !== ddmmyyyy(to)) throw new Error(`date filter not set (From ${got[0]}, To ${got[1]})`);
    await closeNotices(page);
    step = 'select the location';
    // how many locations are selected: PACT writes it on the page as "CLEAR SELECTION (n)"; nothing selected = no such text
    const selected = () => page.evaluate(() => { const m = /CLEAR SELECTION\s*\((\d+)\)/.exec(document.body.innerText); return m ? +m[1] : 0; });
    const clickClear = () => page.evaluate(() => {
      const els = [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && /^\s*CLEAR SELECTION\s*\(\d+\)\s*$/.test(e.textContent || ''));
      if (els.length) els[els.length - 1].click();
      return els.length;
    });
    for (let n = 0; n < 3 && (await selected()) > 0; n++) { await clickClear(); await page.waitForTimeout(900); }
    if ((await selected()) > 0) {                                           // second way: Select All on, then off
      const all = page.getByLabel('Select All').first();
      await all.check({ force: true }).catch(() => {}); await page.waitForTimeout(600);
      await all.uncheck({ force: true }).catch(() => {}); await page.waitForTimeout(900);
    }
    if ((await selected()) !== 0) throw new Error(`could not clear the location selection (${await selected()} still selected)`);
    await page.getByText(s.location, { exact: true }).filter({ visible: true }).first().dblclick();
    await page.waitForTimeout(900);
    if ((await selected()) !== 1) throw new Error(`could not select only the ${s.location} location (${await selected()} selected)`);
    await closeNotices(page);
    step = 'run the report';
    await page.getByRole('button', { name: 'OK', exact: true }).filter({ visible: true }).first().click();
    const t0 = Date.now();
    while (!state.rows && Date.now() - t0 < 300000) await page.waitForTimeout(1000);
    if (!state.rows) throw new Error('no report rows within 5 minutes' + (state.blocked.length ? ` (stopped calls: ${[...new Set(state.blocked)].slice(0, 6).join(', ')})` : ''));
    const red = reduce(state.rows);
    const out = { date, to, fetchedAt: new Date().toISOString(), location: s.location, reportId: s.reportId, lines: red.lines, vouchers: red.vouchers };
    const file = path.join(outDir, `${date}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(out)); fs.renameSync(`${file}.tmp`, file);
    console.log(JSON.stringify({ ok: true, file, lines: red.lines, vouchers: red.vouchers.length, stopped: [...new Set(state.blocked)].length }));
  } catch (e) {
    await page.screenshot({ path: path.join(outDir, 'last-error.png') }).catch(() => {});
    throw new Error(`step "${step}": ${String((e && e.message) || e).split('\n')[0]}`);
  } finally {
    // leave PACT properly: a session that is only closed may keep a login seat busy for a while
    await page.getByText(/^\s*Signout\s*$/).filter({ visible: true }).first().click({ timeout: 4000 }).then(() => page.waitForTimeout(2500)).catch(() => {});
    if (state.blocked.length) log('calls stopped by the guard: ' + [...new Set(state.blocked)].join(', '));
    await sess.context.close().catch(() => {});
  }
}

if (require.main === module) {
  (async () => {
    const s = setup();
    const [cmd, arg] = process.argv.slice(2);
    if (cmd === 'login') return cmdLogin(s);
    if (cmd === 'fetch') return cmdFetch(s, arg, process.argv[4]);
    console.log('use: node pact-fetch.js login | fetch YYYY-MM-DD');
  })().catch((e) => { console.log(JSON.stringify({ ok: false, error: String((e && e.message) || e).split('\n')[0].slice(0, 300) })); process.exit(1); });
}
module.exports = { reduce, extraAllowed };
