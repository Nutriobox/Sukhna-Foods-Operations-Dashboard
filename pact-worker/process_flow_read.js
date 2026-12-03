// process_flow_read.js — READ-ONLY dump of the PACT "Process Flow Report" (report 10247)
// for the WIP page: one row per (Job, Batch Allocation, Production Date) with the
// "Issue To Production" flag (Yes when that batch has any store Issue No).
//
// Path in PACT: BI > List of Report > Process Flow Report, date filter today-5 .. today.
// Every request goes through lib/pact-web-guard.js (exact read-only allowlist); the
// report's row data arrives as POST Report/ReportDataSet (QueryCode RPT022). The guard
// must allow the report definition calls (RPT010 + GetReport for id 10247) and RPT022,
// otherwise the report never opens and this exits non-zero (never "no rows").
//
// Output: ONE JSON object on STDOUT (logs on STDERR), for process_flow_sync.py:
//   { ok, source:"pact", from, to, raw_rows, rows:[{job_name,batch,production_date,issued,lines}],
//     blocked:[...], login:[...] }
// Run on the worker:  node --env-file=/opt/pact-worker/.env process_flow_read.js
// Env (optional): PFR_DAYS (default 5), PFR_WAIT_MS (default 240000), HEADED=1.

const path = require('path');
const J = require('./lib/job-pmr');
const PF = require('./lib/process-flow');

const DAYS = Number(process.env.PFR_DAYS || 5);
const WAIT_MS = Number(process.env.PFR_WAIT_MS || 240000);
const log = (...a) => console.error(...a);
const qc = (r) => { try { return JSON.parse(r.postData() || '{}').QueryCode || ''; } catch { return ''; } };

// dd/mm/yyyy and dd/Mon/yyyy forms of an ISO day; PACT date boxes accept one of them.
function pactDate(iso, style) {
  const [y, m, d] = iso.split('-');
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1];
  return style === 'mon' ? `${d}/${mon}/${y}` : `${d}/${m}/${y}`;
}

// Best effort: fill the report's From / To date boxes. The report screen was never seen
// open on the worker (guard blocked it), so this tries the common shapes and reports
// what it found. Rows are filtered to [from, to] afterwards regardless.
async function setDateRange(page, fromIso, toIso) {
  const boxes = page.locator('input[type="date"], input[placeholder*="date" i], input[id*="date" i], input[name*="date" i], input.datepicker, input[class*="date" i]').filter({ visible: true });
  const n = await boxes.count();
  if (n < 2) { log(`  date filter: found ${n} date box(es); leaving report defaults`); return false; }
  const vals = [fromIso, toIso];
  for (let i = 0; i < 2; i++) {
    const b = boxes.nth(i);
    const type = (await b.getAttribute('type')) || '';
    const cur = (await b.inputValue().catch(() => '')) || '';
    const v = type === 'date' ? vals[i] : pactDate(vals[i], /[A-Za-z]{3}/.test(cur) ? 'mon' : 'num');
    await b.fill(v);
    await b.press('Tab').catch(() => {});
  }
  log(`  date filter: set ${fromIso} .. ${toIso}`);
  return true;
}

(async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = process.env.PMR_WEB_OUT || path.join(__dirname, 'run-output', 'pfr-' + stamp);
  const to = PF.istDay(0), from = PF.istDay(-DAYS);
  let sess;
  try {
    sess = await J.openSession({ outDir, log, headless: process.env.HEADED !== '1', trace: false });
    const { page, guard } = sess;

    // Keep the LARGEST RPT022 body: PACT also polls a tiny RPT022 lookup every minute.
    let best = null, bestLen = 0, pending = 0;
    page.on('response', async (r) => {
      if (!/\/api\/Report\/ReportDataSet/i.test(r.url()) || qc(r.request()) !== 'RPT022') return;
      pending++;
      try {
        const txt = await r.text();
        if (txt.length > bestLen) { bestLen = txt.length; best = txt; log(`  RPT022 ${txt.length} bytes`); }
      } catch (e) { log('  RPT022 body unreadable: ' + String(e.message).split('\n')[0]); }
      finally { pending--; }
    });

    // Diagnostics: show the full query of any API call the guard blocks (no bodies).
    page.on('requestfailed', (r) => {
      if (!/\/api\//i.test(r.url())) return;
      log('  failed ' + r.method() + ' ' + r.url().split('/api/')[1].slice(0, 200) + (qc(r) ? ' QC=' + qc(r) : ''));
    });

    await J.login(sess);
    await page.getByText(/Process\s*Flow\s*Rep/i).filter({ visible: true }).first().click();
    await page.waitForTimeout(8000);
    const blockedDef = guard.blocked.filter((b) => /Report\/(ReportDataSet|GetReport)/.test(b.path));
    if (blockedDef.length) throw new Error('guard blocked the report definition (' + blockedDef.map((b) => b.method + ' ' + b.path).join(', ') + ')');

    // Diagnostics for the filter panel: what inputs/buttons are on screen.
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(outDir, 'pfr_open.png') }).catch(() => {});
    const seen = await page.locator('input, select, button, [title]').filter({ visible: true }).evaluateAll((els) => els.map((e) =>
      e.tagName.toLowerCase() + ':' + [e.getAttribute('type'), e.getAttribute('id'), e.getAttribute('placeholder'), e.getAttribute('title'), (e.innerText || '').trim().slice(0, 25), e.value].filter(Boolean).join('|')).slice(0, 120)).catch(() => []);
    log('  screen: ' + JSON.stringify(seen));

    await setDateRange(page, from, to);
    const btn = page.locator('[title="Refresh"], [aria-label="Refresh"], button:has-text("Refresh"), button:has-text("Filter"), [title="Filter"]').filter({ visible: true }).first();
    if (await btn.count()) await btn.click(); else log('  no Refresh/Filter button found; relying on auto-load');

    // Wait for a big RPT022 (the 5-day report is tens of MB and takes ~50 s), then for its body.
    const t0 = Date.now();
    while (Date.now() - t0 < WAIT_MS && bestLen < 50000) await page.waitForTimeout(2000);
    while (pending > 0 && Date.now() - t0 < WAIT_MS + 60000) await page.waitForTimeout(1000);
    if (!best || bestLen < 50000) throw new Error(`no Process Flow data within ${WAIT_MS / 1000}s (largest RPT022 = ${bestLen} bytes)`);

    const raw = PF.findRows(JSON.parse(best));
    if (!raw.length) throw new Error('RPT022 response had no JOB / Batch Allocation rows (columns changed?)');
    const rows = PF.aggregate(raw, { fromIso: from, toIso: to });
    process.stdout.write(JSON.stringify({ ok: true, source: 'pact', from, to, raw_rows: raw.length, rows, blocked: guard.blocked, login: guard.login }));
    await J.closeSession(sess, { failed: false });
    process.exit(0);
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e).split('\n')[0], blocked: sess ? sess.guard.blocked : [] }));
    if (sess) await J.closeSession(sess, { failed: true }).catch(() => {});
    process.exit(1);
  }
})();
