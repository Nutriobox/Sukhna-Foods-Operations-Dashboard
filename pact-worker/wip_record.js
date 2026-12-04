#!/usr/bin/env node
// Watch-only recorder (owner 2026-12-04): the owner enters one RFP by hand in the PACT Chrome window
// (start-pact-chrome.bat, port 9222) and this script writes down what they did, so the robot can
// copy the real steps instead of guesses.
//   node wip_record.js            (stop with Ctrl+C, or it stops by itself after 30 minutes)
// It only watches: it clicks nothing, types nothing, blocks nothing and never closes Chrome.
// Recorded: clicks (element text), values typed into boxes (never password boxes), dialogs that
// open (with a screenshot), and PACT API calls (path + short query; no headers, no login calls).
// Output: run-output/record-<time>/steps.jsonl + screenshots.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const CDP = process.env.WIP_CHROME_CDP || 'http://127.0.0.1:9222';
const outDir = path.join(__dirname, 'run-output', 'record-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(outDir, { recursive: true });
const out = fs.createWriteStream(path.join(outDir, 'steps.jsonl'), { flags: 'a' });
const t0 = Date.now();
let shotNo = 0;
function rec(o) {
  const line = JSON.stringify({ t: ((Date.now() - t0) / 1000).toFixed(1), ...o });
  out.write(line + '\n');
  console.log(line.length > 300 ? line.slice(0, 300) + '…' : line);
}

// Runs inside the PACT page. Reports through console.debug so it survives without page bindings.
const PAGE_SCRIPT = `(() => {
  if (window.__wipRec) return; window.__wipRec = true;
  const send = (o) => console.debug('__WIPREC__' + JSON.stringify(o));
  const txt = (el) => ((el && (el.innerText || el.value || el.getAttribute('title') || el.getAttribute('aria-label'))) || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const where = (el) => {
    const d = el.closest('modal-container, [role=dialog], .modal');
    const h = d && d.querySelector('h1,h2,h3,h4,h5,.modal-title');
    return h ? txt(h) : '';
  };
  const label = (el) => {
    if (el.id) { const l = document.querySelector('label[for="' + el.id + '"]'); if (l) return txt(l); }
    let p = el.parentElement;
    for (let i = 0; p && i < 4; i++, p = p.parentElement) {
      const l = p.querySelector('label'); if (l && p.querySelectorAll('input,select,textarea').length <= 2) return txt(l);
    }
    const cell = el.closest('.slick-cell');
    if (cell) { const m = cell.className.match(/\\bl(\\d+)\\b/); const hs = document.querySelectorAll('.slick-header-column');
      if (m && hs[+m[1]]) return 'grid:' + txt(hs[+m[1]]); }
    return el.getAttribute('placeholder') || el.name || el.id || '';
  };
  const desc = (el) => ({ tag: el.tagName.toLowerCase(), id: el.id || undefined, cls: (el.className && el.className.baseVal === undefined ? String(el.className) : '').slice(0, 80) || undefined, text: txt(el), dialog: where(el) || undefined });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button,a,[role=button],input,select,label,.slick-cell,li,span,div') || e.target;
    send({ ev: 'click', ...desc(el), field: (el.matches('input,select,textarea') ? label(el) : undefined) });
  }, true);
  const val = (e) => {
    const el = e.target; if (!el.matches || !el.matches('input,select,textarea')) return;
    const secret = el.type === 'password' || /pass/i.test(el.name + el.id + (el.placeholder || ''));
    send({ ev: e.type, field: label(el), type: el.type, value: secret ? '(hidden)' : String(el.value).slice(0, 120), dialog: where(el) || undefined });
  };
  document.addEventListener('change', val, true);
  document.addEventListener('blur', val, true);
  document.addEventListener('keydown', (e) => { if (['Tab', 'Enter', 'Escape', 'F2', 'F9'].includes(e.key) || e.ctrlKey || e.altKey) send({ ev: 'key', key: (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + e.key, field: e.target && e.target.matches && e.target.matches('input,select,textarea') ? label(e.target) : undefined }); }, true);
  const seen = new Set();
  new MutationObserver(() => {
    document.querySelectorAll('modal-container, [role=dialog], .modal, .swal2-popup').forEach((d) => {
      const vis = d.offsetParent !== null || getComputedStyle(d).position === 'fixed';
      const h = d.querySelector('h1,h2,h3,h4,h5,.modal-title,.swal2-title');
      const title = h ? txt(h) : txt(d).slice(0, 60);
      const key = title + '|' + (vis ? 1 : 0);
      if (vis && !seen.has(title)) { seen.add(title); send({ ev: 'dialog-open', title, text: txt(d).slice(0, 80) }); }
      if (!vis) seen.delete(title);
    });
    for (const t of [...seen]) { if (![...document.querySelectorAll('modal-container, [role=dialog], .modal, .swal2-popup')].some((d) => d.offsetParent !== null && d.innerText.includes(t))) { seen.delete(t); send({ ev: 'dialog-close', title: t }); } }
  }).observe(document.body, { childList: true, subtree: true });
  send({ ev: 'recorder-ready', url: location.href });
})();`;

const SKIP_API = /PactRequestToken|Login|Logout|Authenticate|Token/i;
function apiLine(req) {
  const m = req.url().match(/\/api\/([^?]+)(?:\?(.*))?$/i);
  if (!m) return null;
  const p = m[1];
  if (SKIP_API.test(p)) return { ev: 'api', method: req.method(), path: p };
  let q = m[2] || '';
  try { q = decodeURIComponent(q); } catch (e) {}
  const o = { ev: 'api', method: req.method(), path: p, query: q.slice(0, 400) || undefined };
  const body = req.postData();
  if (body) {
    o.bodyLen = body.length;
    try { const j = JSON.parse(body); if (j && typeof j.al === 'string') o.bodyStart = Buffer.from(j.al, 'base64').toString('utf8').slice(0, 300); } catch (e) {}
  }
  return o;
}

async function watch(page) {
  if (page.__wipRec) return; page.__wipRec = true;
  page.on('console', async (msg) => {
    const s = msg.text();
    if (!s.startsWith('__WIPREC__')) return;
    let o; try { o = JSON.parse(s.slice(10)); } catch (e) { return; }
    rec(o);
    if (o.ev === 'dialog-open' || o.ev === 'dialog-close') {
      await page.waitForTimeout(600);
      const f = path.join(outDir, String(++shotNo).padStart(3, '0') + '-' + o.ev + '.png');
      await page.screenshot({ path: f }).catch(() => {});
      rec({ ev: 'screenshot', file: path.basename(f), for: o.title });
    }
  });
  page.on('request', (r) => { const o = apiLine(r); if (o) rec(o); });
  page.on('response', (r) => { if (/\/api\//i.test(r.url()) && r.status() >= 400) rec({ ev: 'api-error', status: r.status(), path: (r.url().match(/\/api\/([^?]+)/) || [])[1] }); });
  page.on('load', () => page.evaluate(PAGE_SCRIPT).catch(() => {}));
  await page.evaluate(PAGE_SCRIPT).catch((e) => rec({ ev: 'note', text: 'could not watch a tab: ' + e.message }));
}

async function main() {
  let browser;
  try { browser = await chromium.connectOverCDP(CDP, { timeout: 30000 }); }
  catch (e) { console.error('PACT Chrome window not found on ' + CDP + '. Open it with start-pact-chrome.bat first.'); process.exit(1); }
  const ctx = browser.contexts()[0];
  for (const p of ctx.pages()) if (/PACTALLUSUREWEB/i.test(p.url())) await watch(p);
  ctx.on('page', (p) => p.waitForLoadState('domcontentloaded').then(() => /PACTALLUSUREWEB/i.test(p.url()) && watch(p)).catch(() => {}));
  rec({ ev: 'start', note: 'recording; enter the RFP by hand in the PACT window. Ctrl+C to stop.', out: outDir });
  const stop = () => { rec({ ev: 'stop' }); out.end(() => process.exit(0)); };   // never browser.close(): that shuts the owner's Chrome
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  setTimeout(stop, 30 * 60 * 1000);
  // a plain marker file lets the session stop the recorder cleanly
  setInterval(() => { if (fs.existsSync(path.join(outDir, 'STOP'))) stop(); }, 1000);
}

main();
