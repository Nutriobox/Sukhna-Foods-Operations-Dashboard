// Once a day after the 4:00 AM run: waits until the run is finished, opens the live page in the background with the Playwright that is already
// installed on this PC, and compares what the page shows with what the server says. Looks only: it never signs in, approves, saves or posts.
'use strict';
const fs = require('fs'), path = require('path');
const { LOGS, config, lock, logger } = require('./lib'), log = logger('daily-check'), wait = ms => new Promise(r => setTimeout(r, ms));
/** The Playwright that installed the browsers on this PC (ms-playwright\.links holds its folder), else one beside this script. */
function playwright() {
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.LOCALAPPDATA || '', 'ms-playwright'), dirs = [];
  try { for (const f of fs.readdirSync(path.join(base, '.links'))) dirs.push(fs.readFileSync(path.join(base, '.links', f), 'utf8').trim()); } catch { /* none */ }
  for (const d of [...dirs, 'playwright-core', 'playwright']) { try { const p = require(d); if (p.chromium && fs.existsSync(p.chromium.executablePath())) return { p, from: d }; } catch { /* next */ } }
  throw new Error('No Playwright with an installed Chromium was found on this PC.');
}
(async () => {
  if (!lock('daily-check')) { log('Already running.'); return; }
  const cfg = config(), base = new URL(cfg.dashboardUrl).origin, now = process.argv.includes('--now'), items = [], t0 = Date.now(), api = async p => { const r = await fetch(base + '/api/pact-tally/' + p, { signal: AbortSignal.timeout(60000) }), j = await r.json(); if (!r.ok || j.ok === false) throw new Error(j.error || 'The server answered ' + r.status); return j; };
  /** A failed check is tried once more after a minute: the server or the internet can be slow for a moment. */
  const check = async (name, fn) => { for (let i = 1; ; i++) { try { const note = await fn(); items.push({ name, ok: true, note: (String(note || '') + (i > 1 ? ' (second try)' : '')).slice(0, 200) }); return; } catch (e) { const why = String(e.message || e).split('\n')[0].slice(0, 200); if (i > 1) { items.push({ name, ok: false, note: why }); return; } log('Trying again in a minute: ' + name + ': ' + why); await wait(60000); } } };
  const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); let run = null;
  for (let i = 0; i < (now ? 1 : 120); i++) { try { run = (await api('daily')).run; if (run && run.day >= day && run.status !== 'running') break; } catch (e) { if (i % 15 === 0) log('Waiting: ' + e.message); } if (!now) await wait(60000); }   // up to two hours
  let br, page;
  try {
    const { p, from } = playwright(); log('Playwright from ' + (path.isAbsolute(from) ? path.dirname(path.dirname(from)) : from)); br = await p.chromium.launch({ headless: true }); page = await (await br.newContext({ viewport: { width: 1360, height: 900 }, timezoneId: 'Asia/Kolkata', locale: 'en-IN' })).newPage(); page.setDefaultTimeout(60000); const errs = []; page.on('pageerror', e => errs.push(e.message));
    const shot = n => page.screenshot({ path: path.join(LOGS, n + '.png') }).catch(() => undefined), ist = d => new Date(Date.now() + 5.5 * 3600000 - d * 86400000).toISOString().slice(0, 10), to = ist(0), from2 = ist(7);
    await check('The daily run is finished', async () => { if (!run) throw new Error('No daily run was found.'); if (run.status === 'running') throw new Error('It is still running: ' + run.steps.filter(s => s.status !== 'done').map(s => s.name + (s.error ? ' (' + s.error + ')' : '')).join(', ')); return run.day + ' ' + run.status; });
    for (const [reg, label] of [['sales', 'Sales Invoice'], ['outward', 'Stock Outward']]) await check(label + ' list: page and server agree', async () => {
      const d = await api(`records?register=${reg}&from=${from2}&to=${to}`); await page.goto(`${base}/pact-to-tally?register=${reg}&from=${from2}&to=${to}`); const all = page.getByRole('button', { name: /Total Records/ }); await all.waitFor(); const n = +(await all.innerText()).replace(/\D/g, ''), g = +(await page.locator('.p2t-tiles button.green').innerText()).replace(/\D/g, '');
      const green = d.rows.filter(r => r.green).length; if (Math.abs(n - d.rows.length) > 2 || Math.abs(g - green) > 2) throw new Error(`The page shows ${n} records and ${g} in Tally, the server has ${d.rows.length} and ${green}.`); await shot('page-' + reg); return `${n} records, ${g} in Tally`; });
    await check('Connections', async () => { const s = page.locator('.p2t-conn'); await s.getByText('Connected').first().waitFor(); const n = await s.locator('.connected').count(); if (n !== 3) throw new Error((await s.innerText()).replace(/\s+/g, ' ')); return 'PACT, connector and Tally'; });
    await check('Icons open their details', async () => { const b = page.getByRole('button', { name: /^Tally Push of / }).first(); if (!(await b.count())) return 'No record in these days'; await b.click(); const x = page.getByRole('dialog', { name: /^Tally Push of / }); await x.getByText('Current status').waitFor(); await page.keyboard.press('Escape'); await x.waitFor({ state: 'detached' }); return ''; });
    await check('Daily report', async () => { await page.goto(base + '/pact-to-tally/report'); await page.getByRole('heading', { name: 'Daily report' }).waitFor(); await page.getByText('Synchronise Tally ledgers').waitFor(); await shot('page-report'); return ''; });
    await check('No error on the pages', async () => { if (errs.length) throw new Error(errs[0]); return ''; });
    const bad = items.filter(x => !x.ok); if (bad.length) await page.screenshot({ path: path.join(LOGS, 'failed-' + new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.png'), fullPage: true }).catch(() => undefined);
  } catch (e) { items.push({ name: 'Start the browser', ok: false, note: e.message.split('\n')[0] }); if (page) await page.screenshot({ path: path.join(LOGS, 'failed-start.png') }).catch(() => undefined); }
  finally { if (br) await br.close().catch(() => undefined); }
  const old = fs.readdirSync(LOGS).filter(f => /^failed-2/.test(f)).sort().slice(0, -20); for (const f of old) fs.unlinkSync(path.join(LOGS, f));   // the last 20 are enough
  const ok = items.every(x => x.ok); for (const x of items) log((x.ok ? 'OK     ' : 'FAILED ') + x.name + (x.note ? ': ' + x.note : '')); let sent = false;
  for (let i = 0; i < 3 && !sent; i++) { try { const r = await fetch(base + '/api/pact-tally/connector', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'content-type': 'application/json', 'x-connector-token': cfg.token }, body: JSON.stringify({ action: 'browser_check', ok, items, seconds: Math.round((Date.now() - t0) / 1000) }) }); sent = r.ok; if (!r.ok) log('The report was not updated: ' + r.status); } catch (e) { log('The report was not updated: ' + e.message); } if (!sent) await wait(20000); }
  log(ok ? 'All checks passed.' : 'Some checks failed. See the picture in the logs folder.'); process.exitCode = ok ? 0 : 1;
})().catch(e => { log('Problem: ' + e.message); process.exitCode = 1; });
