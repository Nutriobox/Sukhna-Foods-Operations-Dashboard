// PACT to Tally: reads PACT reports as they are into public.pact_tally_sources. PACT IS ONLY READ: any call that could save is refused.
//   node scripts/read-pact-report.js                      the list of all reports
//   node scripts/read-pact-report.js "Report name" ...    each report (exact name in the list)
// Env: PACT_URL, PACT_USER, PACT_PASS, SUPABASE_URL, SUPABASE_SERVICE_KEY, READ_FROM / READ_TO (YYYY-MM-DD, for reports with dates).
// The log is public (GitHub Actions): only names, counts and column captions go into it, never a value.
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');
const { login } = require('../src/lib/pact/login');

const NAMES = process.argv.slice(2), FROM = process.env.READ_FROM || '', TO = process.env.READ_TO || '';
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const short = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 120);
// Only calls known to read, and nothing whose name says it writes.
const WRITES = /\/api\/[^?]*(save|set[A-Z]|update|delete|insert|post[A-Z]|create|approve|cancel|suspend|import|upload|email|sms|lock|assign)/i;
const keep = async (name, kind, rows, data, period) => {
  const { error } = await sb.from('pact_tally_sources').upsert({ name, kind, rows, data, period: period || null, read_at: new Date().toISOString() });
  if (error) { console.log('not kept: ' + error.message.slice(0, 100)); process.exitCode = 1; }
};

async function visit(NAMES, browser) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1680, height: 1050 } }), page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  let got = [], refused = 0; const said = new Set();
  await page.route(/\/api\//i, async (route) => {
    const r = route.request(), u = r.url();
    if (WRITES.test(u.split('?')[0]) || !/^(GET|POST|OPTIONS)$/.test(r.method())) { refused++; const w = u.split('?')[0].split('/api/')[1]; if (!said.has(w)) { said.add(w); console.log('refused ' + w); } return (/deleteAttachments$/.test(w) ? route.fulfill({ status: 200, contentType: 'application/json', body: '""' }) : route.abort()).catch(() => {}); }
    if (!/\/api\/(Report\/(ReportDataSet|GetReport)|Common\/GetCostCenterSummary)/i.test(u)) return route.continue().catch(() => {});
    try {
      const resp = await route.fetch({ timeout: 280000 }), body = await resp.text();
      got.push({ path: u.split('/api/')[1].split('?')[0], ask: (r.postData() || '').slice(0, 300), body });
      await route.fulfill({ response: resp, body });
    } catch { await route.continue().catch(() => {}); }
  });
  const json = (t) => { try { let j = JSON.parse(t); if (typeof j === 'string') j = JSON.parse(j); return j; } catch { return null; } };
  // PACT shows "Failed to execute 'send' ..." for a call refused here: that box is closed, as the worker does.
  const calm = async () => {
    for (let i = 0; i < 6; i++) {
      const box = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true });
      if (!(await box.count())) { await page.waitForTimeout(700); if (!(await box.count())) return; }
      await page.keyboard.press('Escape'); await page.waitForTimeout(600);
    }
  };
  const openList = async () => {
    await calm();
    const link = page.getByText(/^\s*List of Reports\s*$/i).filter({ visible: true }).first();
    const ways = [page.getByRole('listitem', { name: 'BI' }).locator('i').first(), page.locator('app-sidemenu span.PACTtxt').filter({ hasText: /^\s*BI\s*$/ }).first(), page.getByText('BI', { exact: true }).filter({ visible: true }).first()];
    for (const [i, w] of ways.entries()) {
      if (await link.count()) break;
      await w.click({ timeout: 6000 }).catch(() => console.log('BI: way ' + i + ' not clickable'));
      for (let t = 0; t < 12 && !(await link.count()); t++) await page.waitForTimeout(500);
      if (!(await link.count())) await keep('(menu ' + i + ')', 'screen', 0, { html: await page.evaluate(() => (document.querySelector('app-sidemenu') || document.body).outerHTML.slice(0, 60000)), png: (await page.screenshot({ type: 'jpeg', quality: 40 })).toString('base64') });
    }
    await link.click({ timeout: 4000 }).catch(async () => {
      console.log('List of Reports: clicked in the page');
      await page.evaluate(() => { const l = [...document.querySelectorAll('a, li, span')].filter((x) => /^\s*List of Reports\s*$/i.test(x.textContent || '')); const e = l.find((x) => x.tagName === 'A') || l[l.length - 1]; if (e) e.click(); });
    });
    await page.getByPlaceholder('Search...').filter({ visible: true }).first().waitFor({ timeout: 30000 }); await page.waitForTimeout(3000);
  };
  const run = async (name) => {
    got = [];
    const search = page.getByPlaceholder('Search...').filter({ visible: true }).first();
    await search.fill(name); await search.press('Enter'); await page.waitForTimeout(1500);
    await page.getByText(name, { exact: true }).filter({ visible: true }).first().dblclick();
    await page.waitForTimeout(6000); await calm();
    await page.getByText('Select All', { exact: true }).filter({ visible: true }).first().click({ timeout: 2500 }).catch(() => {});
    const dates = page.locator('input.date_input').filter({ visible: true }), n = await dates.count();
    if (n >= 2 && FROM && TO) for (const [i, d] of [[0, FROM], [1, TO]]) {
      const b = dates.nth(i); await b.click({ clickCount: 3 }); await b.fill(d.split('-').reverse().join('/')); await b.dispatchEvent('change'); await page.keyboard.press('Tab');
    }
    const before = got.length;
    await page.getByRole('button', { name: 'OK', exact: true }).filter({ visible: true }).first().click({ timeout: 6000 }).catch(() => {});
    const big = () => got.filter((g) => /ReportDataSet/i.test(g.path)).sort((a, b) => b.body.length - a.body.length)[0];
    for (let i = 0; i < 110 && !(big() && big().body.length > 3000 && got.length > before); i++) await page.waitForTimeout(1000);
    await page.waitForTimeout(3000);
    const b = big(), j = b && json(b.body), rows = j && Array.isArray(j.Tables) ? Math.max(0, ...j.Tables.map((t) => (Array.isArray(t) ? t.length : 0))) : 0;
    const defs = got.filter((g) => g !== b && g.body.length < 3e6).map((g) => ({ path: g.path, ask: g.ask, body: json(g.body) }));
    console.log(`"${name}": ${rows} rows, dates on form ${n}`);
    await keep(process.env.READ_KEEP === 'period' && n >= 2 ? `${name} ${FROM}` : name, 'report', rows, { data: j, defs }, n >= 2 ? `${FROM} to ${TO}` : '');
  };
  try {
    await login(page); await page.waitForTimeout(2500);
    await openList();
    if (!NAMES.length) {
      const all = got.filter((g) => /GetCostCenterSummary/i.test(g.path)).map((g) => json(g.body));
      await keep('(all reports)', 'list', all.length, all);
      console.log('report list kept, answers: ' + all.length);
    }
    for (const name of NAMES) {
      try { await run(name); }
      catch (e) { console.log(`"${name}": not read, ${short(e)}`); process.exitCode = 1; }
    }
    console.log('refused calls: ' + refused);
  } catch (e) {
    console.log('on screen: ' + (await page.evaluate(() => [...document.querySelectorAll('span.PACTtxt, a.link, span.page-title, .modal-title')].filter((x) => x.getClientRects().length).map((x) => x.innerText.trim().slice(0, 30)).slice(0, 30).join(' | ')).catch(() => '?')));
    await keep('(screen)', 'screen', 0, { png: (await page.screenshot({ scale: 'css', type: 'jpeg', quality: 40 })).toString('base64'), text: await page.evaluate(() => document.body.innerText.slice(0, 3000)) }).catch(() => {});
    throw e;
  } finally {
    await page.getByText('Signout', { exact: true }).filter({ visible: true }).first().click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(2000); await ctx.close().catch(() => {});
  }
}

// One login for each report: PACT's menu does not open a second time in the same window.
(async () => {
  if (!process.env.PACT_PASSWORD) process.env.PACT_PASSWORD = process.env.PACT_PASS;
  const browser = await chromium.launch({ args: ['--window-size=1680,1050'] });
  try {
    for (const one of NAMES.length ? NAMES.map((n) => [n]) : [[]]) await visit(one, browser).catch((e) => { console.log((one[0] ? `"${one[0]}": ` : 'FATAL ') + short(e)); process.exitCode = 1; });
  } finally { await browser.close().catch(() => {}); }
})().catch((e) => { console.log('FATAL ' + short(e)); process.exit(1); });
