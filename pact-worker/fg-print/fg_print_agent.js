// FG print program (owner 2026-12-11): after the FG robot posts a receipt in PACT, print the product
// stickers (4 x 4 in, count = the dashboard "Stickers" box or the challan qty), THEN the receipt slip
// (80 mm), as one set. NOT INSTALLED YET: owner 2026-12-11 "do not install anything on the office PC
// ... until I say so". See README.txt in this folder.
//
// It only talks to the dashboard (/api/fg-print with the x-print-agent-key header):
//   GET  ?agent=jobs  -> posted challans whose print is pending, with the checked values, the sticker
//                        layout (mm) and the slip lines, plus the print settings (printer names / IPs)
//   POST result       -> printed | failed (reason). The dashboard then shows Printed / Print failed + Reprint.
// It never posts anything in PACT and never changes the PACT queue. A challan whose values do not
// match what was posted (problems) is not printed: it is marked failed with the reason.
//
// Printers come from the dashboard's Print settings: a Windows printer name (sent RAW through the
// Windows queue by raw-print.ps1) or an IP address (raw TCP port 9100). Stickers = TSPL (TSC label
// printers), slip = ESC/POS (80 mm receipt printers).
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HERE = __dirname;
const LOG = path.join(HERE, 'logs', 'fg_print_agent.log');
const POLL_MS = 3000;
const DOTS_PER_MM = 8;   // 203 dpi

function envVal(name) {
  if (process.env[name]) return process.env[name];
  try {
    const m = fs.readFileSync(path.join(HERE, '.env.local'), 'utf8').match(new RegExp('^' + name + '=(.*)$', 'm'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch (e) { return ''; }
}
function log(msg) {
  const line = new Date().toISOString() + ' ' + msg + '\n';
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, line); } catch (e) { /* ignore */ }
}

const ascii = (s) => String(s == null ? '' : s).replace(/[^\x20-\x7e]/g, '?');

/** Pure, tested. Sticker layout (mm, from /api/fg-print) -> TSPL for `count` identical stickers. */
function stickerTspl(items, settings, count) {
  const d = (mm) => Math.round(mm * DOTS_PER_MM);
  const c = [`SIZE ${settings.sticker_w_mm} mm,${settings.sticker_h_mm} mm`, 'GAP 3 mm,0 mm', 'DIRECTION 1', 'REFERENCE 0,0', 'CLS'];
  for (const it of items) {
    if (it.kind === 'text') {
      // "3" = 16 x 24 dots (values), "1" = 8 x 12 dots (captions). Font "2" (12 dots wide) made the long
      // "Date of Manufacturing :" caption run under the QR code (owner's photo 2026-12-11).
      const font = it.pt >= 8.5 ? '3' : '1';
      const h = font === '3' ? 24 : 12;
      const x = d(it.x), y = Math.max(0, d(it.y) - h);       // layout y = baseline; TSPL y = top
      const t = ascii(it.text).replace(/"/g, "'");
      c.push(`TEXT ${x},${y},"${font}",0,1,1,"${t}"`);
      if (it.bold) c.push(`TEXT ${x + 1},${y},"${font}",0,1,1,"${t}"`);
    } else if (it.kind === 'qr') {
      const cell = Math.max(2, Math.floor(d(it.size) / 33));  // up to QR version 4 (33 modules) fits the box
      c.push(`QRCODE ${d(it.x)},${d(it.y)},M,${cell},A,0,"${ascii(it.value).replace(/"/g, "'")}"`);
    }
  }
  c.push(`PRINT 1,${count}`);                                // the same sticker, `count` copies
  return Buffer.from(c.join('\r\n') + '\r\n', 'latin1');
}

/** Pure, tested. Slip lines (48 columns, from /api/fg-print) -> ESC/POS bytes, cut at the end. */
function slipEscPos(lines) {
  const ESC = 0x1b, GS = 0x1d, b = [];
  const raw = (...x) => b.push(Buffer.from(x));
  raw(ESC, 0x40);
  for (const l of lines) {
    raw(ESC, 0x61, l.center ? 1 : 0);
    if (l.bold) raw(ESC, 0x45, 1);
    if (l.big) raw(GS, 0x21, 0x01);
    b.push(Buffer.from(ascii(l.text) + '\n', 'latin1'));
    if (l.big) raw(GS, 0x21, 0);
    if (l.bold) raw(ESC, 0x45, 0);
  }
  raw(ESC, 0x61, 0);
  raw(ESC, 0x64, 4);
  raw(GS, 0x56, 66, 0);
  return Buffer.concat(b);
}

/** Pure, tested. Settings -> where to send stickers / slip, or an error when neither name nor IP is set. */
function target(settings, what) {
  const name = String(settings[what + '_printer'] || '').trim(), ip = String(settings[what + '_printer_ip'] || '').trim();
  if (name) return { name };
  if (ip) return { ip };
  return { error: (what === 'sticker' ? 'Sticker' : 'Slip') + ' printer is not set: fill in Print settings on the FG page' };
}

function sendIp(ip, bytes) {
  return new Promise((resolve) => {
    const s = net.connect(9100, ip); let done = false;
    const fin = (r) => { if (done) return; done = true; s.destroy(); resolve(r); };
    s.setTimeout(10000, () => fin({ ok: false, error: 'printer ' + ip + ' did not answer (switched off or not on the network?)' }));
    s.on('error', (e) => fin({ ok: false, error: 'printer ' + ip + ' not reachable (' + e.code + ')' }));
    s.on('connect', () => s.write(bytes, () => s.end()));
    s.on('close', () => fin({ ok: true }));
  });
}
function sendWindows(name, bytes) {
  return new Promise((resolve) => {
    const f = path.join(os.tmpdir(), 'fg-print-' + process.pid + '-' + Date.now() + '.prn');
    fs.writeFileSync(f, bytes);
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'raw-print.ps1'), '-Printer', name, '-File', f],
      { timeout: 60000, windowsHide: true }, (err, out, errOut) => {
        try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
        const msg = String(out || '').trim();
        if (/^OK/.test(msg)) return resolve({ ok: true });
        resolve({ ok: false, error: name + ': ' + (msg.replace(/^ERR /, '') || (errOut || (err && err.message) || 'failed').trim().split('\n')[0]) });
      });
  });
}
const send = (t, bytes) => (t.name ? sendWindows(t.name, bytes) : sendIp(t.ip, bytes));

/** One set: stickers first, then the slip. Slip is not printed when the stickers failed. */
async function printSet(job, settings) {
  if (!job.ready) return { ok: false, error: 'not printed: ' + (job.problems || []).join('; ') };
  const st = target(settings, 'sticker'), sl = target(settings, 'slip');
  if (st.error) return { ok: false, error: st.error };
  if (sl.error) return { ok: false, error: sl.error };
  // FG_PRINT_STICKERS=0 on this PC: slip only.
  if (envVal('FG_PRINT_STICKERS') === '0') {
    const b = await send(sl, slipEscPos(job.slip));
    return b.ok ? { ok: true, slipOnly: true } : { ok: false, error: 'slip NOT printed (stickers are off): ' + b.error };
  }
  // Owner 2026-12-11 "print sticker through PACT, same as PACT; do not recreate the sticker": the stickers
  // are PACT's own FG Label, which the robot saved as a PDF right after the post. No PDF = nothing printed.
  if (!job.pact_label) return { ok: false, error: 'stickers: PACT sticker not made (' + (job.pact_label_error || 'no PDF') + '); nothing printed' };
  const prn = await pactLabelTspl(job, settings);
  if (prn.error) return { ok: false, error: 'stickers: ' + prn.error + '; nothing printed' };
  const a = await send(st, prn.bytes);
  if (!a.ok) return { ok: false, error: 'stickers: ' + a.error };
  const b = await send(sl, slipEscPos(job.slip));
  if (!b.ok) return { ok: false, error: job.count + ' stickers printed, slip NOT printed: ' + b.error };
  return { ok: true };
}

/** PACT's FG Label PDF from the dashboard -> TSPL bytes, `job.count` copies (pdf2tspl.py, pyenv). */
async function pactLabelTspl(job, settings) {
  const base = (envVal('DASHBOARD_URL') || 'https://opsdashboard.sukhnafoods.com').replace(/\/$/, '');
  let r;
  try {
    r = await fetch(base + '/api/fg-print?agent=label&entry_id=' + job.entry_id, { headers: { 'x-print-agent-key': envVal('FG_PRINT_AGENT_KEY') } });
  } catch (e) { return { error: 'PACT sticker PDF not downloaded (' + e.message + ')' }; }
  if (!r.ok || !/pdf/.test(r.headers.get('content-type') || '')) return { error: 'PACT sticker PDF not available (' + r.status + ')' };
  const stamp = process.pid + '-' + Date.now();
  const pdf = path.join(os.tmpdir(), 'fg-label-' + stamp + '.pdf'), prn = path.join(os.tmpdir(), 'fg-label-' + stamp + '.prn');
  fs.writeFileSync(pdf, Buffer.from(await r.arrayBuffer()));
  const py = path.join(HERE, 'pyenv', 'Scripts', 'python.exe');
  return new Promise((resolve) => {
    execFile(py, [path.join(HERE, 'pdf2tspl.py'), pdf, String(job.count), String(settings.sticker_w_mm || 101.6), String(settings.sticker_h_mm || 101.6), prn],
      { timeout: 120000, windowsHide: true }, (err, out, errOut) => {
        let bytes = null;
        try { if (/^OK/m.test(String(out || ''))) bytes = fs.readFileSync(prn); } catch (e) { /* below */ }
        for (const f of [pdf, prn]) { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }
        resolve(bytes ? { bytes } : { error: 'PACT sticker PDF not converted: ' + String(errOut || (err && err.message) || out || 'failed').trim().split('\n').pop() });
      });
  });
}

async function api(method, query, body) {
  const base = (envVal('DASHBOARD_URL') || 'https://opsdashboard.sukhnafoods.com').replace(/\/$/, '');
  const r = await fetch(base + '/api/fg-print' + query, {
    method, headers: { 'content-type': 'application/json', 'x-print-agent-key': envVal('FG_PRINT_AGENT_KEY') },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

async function tick() {
  const d = await api('GET', '?agent=jobs');
  if (!d || !d.ok) { log('jobs not read: ' + ((d && d.error) || 'no answer')); return; }
  for (const job of d.jobs || []) {
    const r = await printSet(job, d.settings || {});
    log(job.ref + ' ' + (r.ok ? (r.slipOnly ? 'printed slip only (stickers off)' : 'printed ' + job.count + ' stickers + slip') : 'FAILED ' + r.error));
    await api('POST', '', { action: 'result', entry_id: job.entry_id, ok: r.ok, error: r.error || null });
  }
}

async function main() {
  if (!envVal('FG_PRINT_AGENT_KEY')) { console.error('FG_PRINT_AGENT_KEY missing (.env.local next to this file)'); process.exit(1); }
  log('FG print program started');
  for (;;) {
    try { await tick(); } catch (e) { log('error: ' + e.message); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (require.main === module) main();
module.exports = { stickerTspl, slipEscPos, target, printSet, pactLabelTspl };
