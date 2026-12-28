// reports_read.js — READ-ONLY dump of PACT BI reports for the WIP / FG pages, one login.
//
//   process_flow  10247 Process Flow Report                    (jobs list, last PFR_DAYS days)
//   wip           10207 List of Receipt From Production - WIP  (Punched WIP, last RCPT_DAYS days)
//   fg            10208 List of FG Receipt From Productions     (Punched FG,  last RCPT_DAYS days)
//   mat_return    10210 List of Material Return to Stores       (returns,     last RETURN_DAYS days)
//
// Path in PACT (same clicks as a person, captured 2026-12-03): BI > List of Reports, type the
// report name in the list's search box, double-click it, set Doc Date From / To in the filter
// panel, OK. The row data arrives as POST Report/ReportDataSet, QueryCode RPT022, p2 = report id.
// Every request goes through lib/pact-web-guard.js (exact read-only allowlist). Nothing is saved:
// the guard aborts any call that is not on the list, and this script never clicks Save/Post.
//
// Output: ONE JSON object on STDOUT (logs on STDERR), for reports_sync.py:
//   { ok, source:"pact", reports: { <kind>: { ok, id, from, to, lines, rows:[...] } | { ok:false, error } },
//     blocked:[...], login:[...] }
// ok is true when at least one report was read. Each report is independent: one failing does
// not stop the others.
// Run on the worker:  node --env-file=/opt/pact-worker/.env reports_read.js [process_flow] [wip] [fg]
// Env (optional): PFR_DAYS (default 5), RCPT_DAYS (default 9), RETURN_DAYS (default 31),
//                 REPORT_WAIT_MS (default 240000), HEADED=1.

const path = require('path');
const fs = require('fs');
const J = require('./lib/job-pmr');
const PF = require('./lib/process-flow');
const R = require('./lib/pact-reports');

const PFR_DAYS = Number(process.env.PFR_DAYS || 5);
const RCPT_DAYS = Number(process.env.RCPT_DAYS || 9);
const RETURN_DAYS = Number(process.env.RETURN_DAYS || 31);
const DAYS = { process_flow: PFR_DAYS, mat_return: RETURN_DAYS };
const WAIT_MS = Number(process.env.REPORT_WAIT_MS || 240000);
// 2026-12-28 (owner: "fix the PACT read timeout with in 15 second"): almost every failed read died in the PACT
// login, waiting 45 s for the home screen after Select. A good login reaches it in about 2 s (4 of 4 timed that
// day), so wait 15 s, then load the login page again and log in once more (up to 3 tries).
const LOGIN_WAIT_MS = Number(process.env.REPORT_LOGIN_WAIT_MS || 15000);
const LOGIN_TRIES = Number(process.env.REPORT_LOGIN_TRIES || 3);
const log = (...a) => console.error(...a);
const body = (req) => { try { return JSON.parse(req.postData() || '{}'); } catch { return {}; } };

const ddmmyyyy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };

// BI > List of Reports (left rail "BI", then the "List of Reports" link).
async function openReportList(page) {
  // Exact menu elements (captured 2026-12-03): left rail app-sidemenu "span.PACTtxt" = "BI",
  // then the submenu link "ul.Submenu_Ul a.link" = "List of Reports".
  const listLink = page.locator('ul.Submenu_Ul a.link').filter({ hasText: /^\s*List of Reports\s*$/ }).filter({ visible: true }).first();
  if (!(await listLink.count())) {
    await page.locator('app-sidemenu span.PACTtxt').filter({ hasText: /^\s*BI\s*$/ }).first().click();
    await listLink.waitFor({ state: 'visible', timeout: 20000 });
  }
  // First time the list loads (GetCostCenterSummary); later the open list tab is just shown again.
  const loaded = page.waitForResponse((r) => /\/api\/Common\/GetCostCenterSummary/i.test(r.url()), { timeout: 15000 }).catch(() => null);
  await listLink.click();
  await loaded;
  await page.getByPlaceholder('Search...').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 30000 });
}

// The report's filter panel also loads lookup lists (document types, locations) that the guard
// does not allow; PACT then shows "Failed to execute 'send' on 'XMLHttpRequest' ... /api/<path>".
// Close such a dialog with Escape ONLY when it names a call this run's guard blocked (same rule as
// job-pmr.js closeBlockedCallErrors); any other PACT error stops this report.
async function closeGuardDialogs(sess, waitMs = 5000) {
  const { page, guard, log: lg } = sess;
  const msg = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true });
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (await msg.count()) {
      const text = (await msg.first().innerText().catch(() => '')) || '';
      const p = (text.match(/\/api\/([A-Za-z_\/]+)/) || [])[1];
      if (!p || !guard.blocked.some((b) => b.path === p)) throw new Error(`PACT error dialog not caused by the guard: ${text.slice(0, 160)}`);
      await page.keyboard.press('Escape');
      await msg.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      lg(`  closed PACT error dialog for blocked ${p}`);
      continue;
    }
    await page.waitForTimeout(250);
  }
}

// Open one report from the list, set the date range, run it, and return the parsed RPT022 body.
// Same steps as J.login (user name + password, Select, home ribbon, close the guard's dialogs, home tiles),
// with a 15 s wait per try instead of one 45 s wait. Nothing is typed or clicked beyond the login form.
async function loginFast(sess, kind) {
  if (sess.shared || sess.profileDir) return J.login(sess);
  const { page } = sess;
  const url = process.env.PACT_URL;
  const user = process.env.PACT_USER;
  const pass = process.env.PACT_PASSWORD || process.env.PACT_PASS;
  if (!url || !user || !pass) throw new Error('PACT_URL / PACT_USER / PACT_PASSWORD must be set in the env file');
  const loginUrl = url.includes('#') ? url : url.replace(/\/?$/, '/#/login');
  let home = false;
  const onRes = (r) => { if (/\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200) home = true; };
  page.on('response', onRes);
  try {
    for (let t = 1; t <= LOGIN_TRIES; t++) {
      home = false;
      if (t > 1) await page.goto('about:blank').catch(() => {});
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
      await page.getByRole('textbox', { name: 'Enter User Name' }).fill(user);
      await page.getByRole('textbox', { name: 'Password' }).fill(pass);
      await page.getByRole('button', { name: 'Select' }).click();
      const t0 = Date.now();
      while (!home && Date.now() - t0 < LOGIN_WAIT_MS) await page.waitForTimeout(250);
      if (home) {
        if (t > 1) log(`  ${kind}: PACT login ok on try ${t}`);
        await J.closeBlockedCallErrors(sess);
        await page.getByRole('link', { name: 'Production Material Request', exact: true }).filter({ visible: true }).first().waitFor({ state: 'visible' });
        return;
      }
      const seen = ((await page.evaluate(() => document.body.innerText).catch(() => '')) || '').replace(/\s+/g, ' ').split(user).join('<user>').slice(0, 300);
      log(`  ${kind}: PACT login try ${t}: no home screen in ${LOGIN_WAIT_MS / 1000}s; screen: ${JSON.stringify(seen)}`);
    }
    throw new Error(`PACT login: no home screen after ${LOGIN_TRIES} tries (${LOGIN_WAIT_MS / 1000}s each)`);
  } finally { page.off('response', onRes); }
}

// Owner 2026-12-28 ("Yes, add logout"): press PACT's own Signout before the browser closes, so this login's
// licence seat is free again. Never fails a read: any problem here is only logged.
async function signOut(sess, kind) {
  const { page } = sess;
  try {
    const link = page.getByText('Signout', { exact: true }).filter({ visible: true }).first();
    if (!(await link.count())) { log(`  ${kind}: sign-out skipped (no Signout on screen)`); return; }
    const before = sess.guard.blocked.length;
    const done = page.waitForResponse((r) => /\/api\/Admin\/GetAccessRights/i.test(r.url()), { timeout: 8000 }).then((r) => r.status()).catch(() => null);
    await link.click({ timeout: 5000 });
    const status = await done;
    const blocked = sess.guard.blocked.slice(before).map((b) => b.method + ' ' + b.path);
    log(`  ${kind}: signed out of PACT (${status === null ? 'no answer' : 'answer ' + status}${blocked.length ? '; guard blocked ' + blocked.join(', ') : ''})`);
  } catch (e) { log(`  ${kind}: sign-out failed: ` + String(e && e.message ? e.message : e).split('\n')[0].slice(0, 120)); }
}

async function readReport(sess, kind, fromIso, toIso) {
  const { page } = sess;
  const spec = R.REPORTS[kind];
  let best = null, bestLen = -1, pending = 0, seen = 0;
  const onResp = async (r) => {
    if (!/\/api\/Report\/ReportDataSet/i.test(r.url())) return;
    const b = body(r.request());
    if (b.QueryCode !== 'RPT022' || String(b.p2) !== spec.id) return;
    pending++;
    try {
      const txt = await r.text();
      seen++;
      if (txt.length > bestLen) { bestLen = txt.length; best = txt; }
      log(`  ${kind}: RPT022 ${txt.length} bytes`);
    } catch (e) { seen++; log(`  ${kind}: RPT022 body unreadable via Playwright (` + String(e.message).split('\n')[0].slice(0, 80) + '), using CDP copy'); }
    finally { pending--; }
  };
  page.on('response', onResp);
  try {
    await openReportList(page);
    const search = page.getByPlaceholder('Search...').filter({ visible: true }).first();
    await search.fill(spec.title);
    await search.press('Enter');                       // filters the list in the browser (no call)
    const def = page.waitForResponse((r) => /\/api\/Report\/GetReport/i.test(r.url()), { timeout: 45000 });
    await page.getByText(spec.title, { exact: true }).filter({ visible: true }).first().dblclick();
    await def;
    const blockedDef = sess.guard.blocked.filter((b) => /Report\/(ReportDataSet|GetReport)/.test(b.path));
    if (blockedDef.length) throw new Error('guard blocked the report definition (' + blockedDef.map((b) => b.method + ' ' + b.path).join(', ') + ')');

    await closeGuardDialogs(sess);
    // Filter panel: "From Value" / "To Value" date boxes (input.date_input, dd/mm/yyyy), then OK.
    const dates = page.locator('input.date_input').filter({ visible: true });
    await dates.nth(1).waitFor({ state: 'visible', timeout: 30000 });
    for (const [i, iso] of [[0, fromIso], [1, toIso]]) {
      const box = dates.nth(i);
      await box.click({ clickCount: 3 });
      await box.fill(ddmmyyyy(iso));
      await box.dispatchEvent('change');
    }
    await page.getByText('Caption', { exact: true }).filter({ visible: true }).first().click().catch(() => {});   // close the date picker
    const got = [await dates.nth(0).inputValue(), await dates.nth(1).inputValue()];
    if (got[0] !== ddmmyyyy(fromIso) || got[1] !== ddmmyyyy(toIso)) throw new Error(`date filter not set (From ${got[0]}, To ${got[1]})`);
    await page.getByRole('button', { name: 'OK', exact: true }).filter({ visible: true }).first().click();

    const t0 = Date.now();
    while (Date.now() - t0 < WAIT_MS && seen === 0) await page.waitForTimeout(1000);
    while (pending > 0 && Date.now() - t0 < WAIT_MS + 60000) await page.waitForTimeout(1000);
    if (!best) {   // large bodies: Playwright's buffer evicts them; take the copy kept by our CDP session
      for (let i = 0; i < 30 && !(sess.cdpBodies || []).some((b) => b.id === spec.id); i++) await page.waitForTimeout(1000);
      for (const b of (sess.cdpBodies || [])) if (b.id === spec.id && b.text.length > bestLen) { bestLen = b.text.length; best = b.text; }
      if (best) log(`  ${kind}: RPT022 ${best.length} bytes (CDP)`);
    }
    if (!best) throw new Error(`no ${spec.title} data within ${WAIT_MS / 1000}s`);
    return JSON.parse(best);
  } finally { page.off('response', onResp); }
}

// Each report gets its own PACT login and browser: after one report the List of Reports tab
// state (second list tab, unfiltered search) made the next double-click miss, and a fresh
// session also keeps one report's failure from touching the others.
async function readOne(kind, from, to, outDir) {
  const sess = await J.openSession({ outDir, log, headless: process.env.HEADED !== '1', trace: false });
  let failed = true;
  try {
    // Large report bodies (Process Flow) were evicted from Chromium's default response buffer
    // before they could be read; give the inspector room for them.
    const cdp = await sess.context.newCDPSession(sess.page);
    await cdp.send('Network.enable', { maxTotalBufferSize: 300 * 1024 * 1024, maxResourceBufferSize: 150 * 1024 * 1024 });
    // Keep our own copy of RPT022 report bodies, read through this session's larger buffer.
    const wanted = new Map();
    sess.cdpBodies = [];
    cdp.on('Network.requestWillBeSent', (e) => {
      if (!/\/api\/Report\/ReportDataSet/i.test(e.request.url)) return;
      try { const b = JSON.parse(e.request.postData || '{}'); if (b.QueryCode === 'RPT022' && b.p2) wanted.set(e.requestId, String(b.p2)); } catch {}
    });
    cdp.on('Network.loadingFinished', async (e) => {
      const id = wanted.get(e.requestId); if (!id) return;
      wanted.delete(e.requestId);
      try {
        const r = await cdp.send('Network.getResponseBody', { requestId: e.requestId });
        sess.cdpBodies.push({ id, text: r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body });
      } catch (er) { log('  CDP body unreadable: ' + String(er.message).split('\n')[0].slice(0, 120)); }
    });
    // Diagnostics: name + query of any API call that failed (guard-blocked), never bodies.
    sess.page.on('requestfailed', (r) => {
      if (!/\/api\//i.test(r.url())) return;
      const [p, qs] = r.url().split('/api/')[1].split('?');
      let b = ''; try { const j = JSON.parse(r.postData() || '{}'); b = j.QueryCode ? ' QC=' + j.QueryCode + ' p1=' + String(j.p1 || '').slice(0, 20) + ' p2=' + String(j.p2 || '').slice(0, 20) : ''; } catch {}
      log('  failed ' + r.method() + ' ' + p + (qs ? ' ?' + decodeURIComponent(qs).slice(0, 200) : '') + b);
    });
    await loginFast(sess, kind);
    const t = Date.now();
    try {
      const payload = await readReport(sess, kind, from, to);
      // Debug (PFR_RAW_DUMP=1): first 400 raw rows with every column, to check column positions.
      if (process.env.PFR_RAW_DUMP && payload && payload.Columns) {
        const cols = payload.Columns[0].filter((c) => !/Ver$/.test(c));
        const rows = (payload.Tables[0] || []).slice(0, 400).map((r) => cols.map((c) => r[c]));
        fs.writeFileSync(path.join(outDir, `raw-${kind}.json`), JSON.stringify({ n: cols.length, rows }), 'utf8');
      }
      const res = R.parseReport(kind, payload, { fromIso: from, toIso: to });
      log(`  ${kind}: ok ${res.rows.length} rows from ${res.lines} lines (${((Date.now() - t) / 1000).toFixed(0)}s)`);
      const rep = { ok: true, id: R.REPORTS[kind].id, from, to, lines: res.lines, skipped: res.skipped, rows: res.rows };
      if (res.dry) { rep.dry = res.dry; log(`  ${kind}: dry store ${res.dry.length} item rows`); }
      if (res.dry_error) { rep.dry_error = res.dry_error; log(`  ${kind}: dry store FAIL ${res.dry_error}`); }
      // Process Flow: also keep the full report, one CSV per production date (owner 2026-12-04:
      // "create a date folder and save it"); reports_sync.py uploads them to the date folders.
      if (kind === 'process_flow') {
        try {
          rep.files = {};
          for (const [d, text] of Object.entries(R.dateCsvs(PF.findRows(payload), from, to))) {
            const f = path.join(outDir, `process-flow-${d}.csv`);
            fs.writeFileSync(f, text, 'utf8');
            rep.files[d] = f;
          }
          log(`  ${kind}: saved ${Object.keys(rep.files).length} date file(s)`);
        }
        catch (e) { log(`  ${kind}: could not save date files: ` + String(e.message).split('\n')[0]); }
      }
      failed = false;
      return { rep, sess };
    } catch (e) {
      const error = String(e && e.message ? e.message : e).split('\n')[0];
      log(`  ${kind}: FAIL ${error}`);
      const seen = await sess.page.locator('span.page-title, span.PACTTabItemTitle').filter({ visible: true }).allInnerTexts().catch(() => []);
      log(`  ${kind}: screen shows ${JSON.stringify(seen.slice(0, 8))}`);
      const ui = await sess.page.evaluate(() => {
        const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
        const inputs = [...document.querySelectorAll('input')].filter(vis).map((e) => `${e.className.split(' ')[0] || '-'}#${e.id || ''}`).slice(0, 25);
        const btns = [...document.querySelectorAll('button')].filter(vis).map((e) => e.innerText.trim()).filter(Boolean).slice(0, 25);
        return { inputs, btns, text: document.body.innerText.replace(/\s+/g, ' ').slice(-900) };
      }).catch((er) => ({ err: String(er.message).split('\n')[0] }));
      log(`  ${kind}: ui ${JSON.stringify(ui)}`);
      await sess.page.screenshot({ path: path.join(outDir, `fail-${kind}.png`) }).catch(() => {});
      return { rep: { ok: false, id: R.REPORTS[kind].id, from, to, error }, sess };
    }
  } finally {
    await signOut(sess, kind);
    await J.closeSession(sess, { failed }).catch(() => {});
  }
}

(async () => {
  const want = process.argv.slice(2).filter((k) => R.REPORTS[k]);
  const kinds = want.length ? want : ['process_flow', 'wip', 'fg'];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = process.env.PMR_WEB_OUT || path.join(__dirname, 'run-output', 'reports-' + stamp);
  const to = PF.istDay(0);
  const reports = {};
  const blocked = [], login = [];
  for (const kind of kinds) {
    const from = PF.istDay(-(DAYS[kind] || RCPT_DAYS));
    try {
      const { rep, sess } = await readOne(kind, from, to, outDir);
      reports[kind] = rep;
      blocked.push(...sess.guard.blocked.map((b) => ({ ...b, report: kind })));
      login.push(...sess.guard.login);
    } catch (e) {   // session / login failure
      reports[kind] = { ok: false, id: R.REPORTS[kind].id, from, to, error: String(e && e.message ? e.message : e).split('\n')[0] };
      log(`  ${kind}: FAIL (session) ${reports[kind].error}`);
    }
  }
  const ok = Object.values(reports).some((r) => r.ok);
  // Exit only after the pipe has taken all of it (an immediate exit cut the JSON at 64 KB).
  process.stdout.write(JSON.stringify({ ok, source: 'pact', reports, blocked, login }), () => process.exit(ok ? 0 : 1));
})();
