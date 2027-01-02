// WIP print program (owner 2026-12-12): after the WIP robot posts a receipt in PACT, print ONE slip for
// the challan through the printer set on the WIP page (Print settings): the USB print bridge
// (an address, raw port 9100) or a Windows printer name. See README.txt.
//   node wip_print_agent.js               run (only one PC prints: others wait on standby)
//   node wip_print_agent.js --check       dashboard, print key and printer reachable? prints nothing
//   node wip_print_agent.js --test-page   one TEST slip (no challan, nothing in PACT)
//   node wip_print_agent.js --test-page --ip 192.168.1.119 [--format label|receipt]   same, before the
//                                         settings are saved on the dashboard (needs no key)
//
// It only talks to the dashboard (/api/wip-print with the x-print-agent-key header):
//   GET  ?agent=jobs  -> posted challans whose print is pending, with the checked values and slip lines
//   POST result       -> printed | failed (reason). The WIP page then shows Printed / Print failed + Reprint.
// It never posts anything in PACT and never changes the PACT queue. A challan whose values do not match
// what was posted (problems) is not printed: it is marked failed with the reason.
// Print key: the same FG_PRINT_AGENT_KEY as the FG print program (.env.local here, or the FG print
// program's own .env.local in C:\pact-fg-print). The key is never logged.
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HERE = __dirname;
const LOG = path.join(HERE, 'logs', 'wip_print_agent.log');
const POLL_MS = 3000;
const ENV_FILES = [path.join(HERE, '.env.local'), 'C:\\pact-fg-print\\.env.local'];

function envVal(name) {
  if (process.env[name]) return process.env[name];
  for (const f of ENV_FILES) {
    try {
      const m = fs.readFileSync(f, 'utf8').match(new RegExp('^' + name + '=(.*)$', 'm'));
      if (m && m[1].trim()) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch (e) { /* next */ }
  }
  return '';
}
function log(msg) {
  const line = new Date().toISOString() + ' ' + msg + '\n';
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, line); } catch (e) { /* ignore */ }
}
const ascii = (s) => String(s == null ? '' : s).replace(/[^\x20-\x7e]/g, '?');

/** Pure, tested. Slip lines (48 columns) -> ESC/POS bytes (80 mm receipt printers), cut at the end. */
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

/** Pure, tested. Slip lines (48 columns) -> TSPL for ONE label (TSC label printers, 203 dpi).
 *  Font "3" (16 x 24 dots) when 48 letters fit the label width, else font "2" (12 x 20), else "1" (8 x 12). */
function slipTspl(lines, settings) {
  const W = Number(settings.label_w_mm) || 101.6, H = Number(settings.label_h_mm) || 101.6;
  const wd = Math.round(W * 8), hd = Math.round(H * 8), margin = 16;
  const fonts = [['3', 16, 24], ['2', 12, 20], ['1', 8, 12]];
  const [font, cw, ch] = fonts.find((f) => 48 * f[1] + 2 * margin <= wd) || fonts[2];
  const lh = ch + 6;
  const c = ['SIZE ' + W + ' mm,' + H + ' mm', 'GAP 3 mm,0 mm', 'DIRECTION 1', 'REFERENCE 0,0', 'CLS'];
  let y = margin;
  for (const l of lines) {
    const t = ascii(l.text).replace(/"/g, "'");
    if (t.trim()) {
      if (y + ch > hd - margin) break;                         // never run off the label
      const x = l.center ? Math.max(margin, Math.round((wd - t.trim().length * cw) / 2)) : margin;
      const txt = l.center ? t.trim() : t;
      c.push('TEXT ' + x + ',' + y + ',"' + font + '",0,1,1,"' + txt + '"');
      if (l.bold) c.push('TEXT ' + (x + 1) + ',' + y + ',"' + font + '",0,1,1,"' + txt + '"');
    }
    y += lh;
  }
  c.push('PRINT 1,1');
  return Buffer.from(c.join('\r\n') + '\r\n', 'latin1');
}

/** Pure, tested. Settings -> where to send, or an error when neither a name nor an address is set. */
function target(settings) {
  const name = String(settings.printer || '').trim(), ip = String(settings.printer_ip || '').trim();
  if (name) return { name };
  if (ip) return { ip };
  return { error: 'WIP printer is not set: fill in Print settings on the WIP page' };
}
const bytesFor = (lines, settings) => (settings.format === 'receipt' ? slipEscPos(lines) : slipTspl(lines, settings));

// Owner 2026-12-14 (photo of PACT's own slip): "i want take same font and style WIP and FG slip". On the
// receipt printer the slip is drawn as a picture in a normal font (slip_picture.js + slip-picture.ps1, next
// to this file) from the same checked values. If it cannot be drawn, the text slip above is printed as
// before. A file named slip-text.txt next to this program switches the picture off (old slip, no restart).
let SP = null;
try { SP = require('./slip_picture.js'); } catch (e) { SP = null; }
const pictureOn = () => { try { return fs.existsSync(path.join(HERE, 'slip-picture.txt')); } catch (e) { return false; } };
const pictureOff = () => { try { return fs.existsSync(path.join(HERE, 'slip-text.txt')); } catch (e) { return false; } };
async function pictureSlip(job) {
  if (!SP) return { ok: false, error: 'slip_picture.js is not next to this program' };
  if (pictureOff()) return { ok: false, off: true };
  if (!job || !job.values) return { ok: false, error: 'no values' };
  return SP.slipPictureBytes(SP.wipItems(job.values));
}
/** The bytes of one slip: the picture slip on a receipt printer, else (or when it cannot be drawn) the text slip. */
async function slipBytesFor(job, settings, picture = pictureSlip) {
  if (settings && settings.format === 'receipt') {
    let p;
    try { p = await picture(job); } catch (e) { p = { ok: false, error: e.message }; }
    if (p && p.ok && p.bytes && p.bytes.length) return { bytes: p.bytes, picture: true };
    return { bytes: bytesFor(job.slip, settings), picture: false, why: p && p.off ? '' : (p && p.error) || 'not drawn' };
  }
  return { bytes: bytesFor(job.slip, settings), picture: false, why: '' };
}

function sendIp(ip, bytes) {
  return new Promise((resolve) => {
    const s = net.connect(9100, ip); let done = false;
    const fin = (r) => { if (done) return; done = true; s.destroy(); resolve(r); };
    s.setTimeout(10000, () => fin({ ok: false, error: 'printer ' + ip + ' did not answer (print bridge off, or not on the network?)' }));
    s.on('error', (e) => fin({ ok: false, error: 'printer ' + ip + ' not reachable (' + e.code + ')' }));
    s.on('connect', () => s.write(bytes, () => s.end()));
    s.on('close', () => fin({ ok: true }));
  });
}
function sendWindows(name, bytes) {
  return new Promise((resolve) => {
    const f = path.join(os.tmpdir(), 'wip-print-' + process.pid + '-' + Date.now() + '.prn');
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

/** One challan = one slip. Not ready (values differ from PACT) = nothing printed. */
async function printJob(job, settings, sender = send, picture = pictureSlip, toScreen = (b) => api('POST', '', b)) {
  if (!job.ready) return { ok: false, error: 'not printed: ' + (job.problems || []).join('; ') };
  // Owner 2026-12-25: the slip goes to the screen the challan was entered on, through that screen's own app
  // (the dashboard puts it in its print queue). The common printer address is not used and not a fallback.
  if (job.screen) {
    // Owner 2 Jan 2027: one WIP slip template on every screen. The dashboard sends the slip's printer bytes ready
    // (job.escpos, the same text slip as for a receipt entered in PACT); they are passed on as they are. The picture
    // slip is drawn only when the dashboard sent none, or while a file named slip-picture.txt is next to this program.
    const ready = !pictureOn() && typeof job.escpos === 'string' && job.escpos.length > 20 ? Buffer.from(job.escpos, 'base64') : null;
    const s = ready && ready.length > 10 && ready[0] === 0x1b ? { bytes: ready, picture: false, why: '' } : await slipBytesFor(job, { format: 'receipt' }, picture);
    if (s.why) log((job.ref || 'slip') + ' picture slip not drawn (' + s.why + '): the text slip is printed instead');
    const d = await toScreen({ action: 'slip', entry_id: job.entry_id, b64: s.bytes.toString('base64') });
    return d && d.ok ? { ok: true, sent: job.screen } : { ok: false, sent: job.screen, error: (d && d.error) || 'no answer' };
  }
  const t = target(settings);
  if (t.error) return { ok: false, error: t.error };
  const b = await slipBytesFor(job, settings, picture);
  if (b.why) log((job.ref || 'slip') + ' picture slip not drawn (' + b.why + '): the text slip is printed instead');
  const r = await sender(t, b.bytes);
  return r.ok ? { ok: true } : { ok: false, error: 'slip NOT printed: ' + r.error };
}

async function api(method, query, body) {
  const base = (envVal('DASHBOARD_URL') || 'https://opsdashboard.sukhnafoods.com').replace(/\/$/, '');
  const r = await fetch(base + '/api/wip-print' + query, {
    method, headers: { 'content-type': 'application/json', 'x-print-agent-key': envVal('FG_PRINT_AGENT_KEY') },
    body: body ? JSON.stringify(body) : undefined,
  });
  try { return await r.json(); } catch (e) { return { ok: false, error: 'the dashboard has no WIP print page yet (HTTP ' + r.status + ')' }; }
}

const PC = (envVal('WIP_PRINT_PC') || os.hostname() || 'unnamed PC').trim();
let lastState;

async function tick() {
  const d = await api('GET', '?agent=jobs&screens=1&pc=' + encodeURIComponent(PC));
  if (!d || !d.ok) { const e = 'jobs not read: ' + ((d && d.error) || 'no answer'); if (e !== lastState) log(e); lastState = e; return; }
  const state = d.standby ? 'STANDBY: the WIP print program on ' + d.active_pc + ' is printing; this PC (' + PC + ') prints nothing until that one has been off for 90 s'
    : d.off ? 'ACTIVE on ' + PC + ', but WIP print is switched OFF in Print settings: nothing is printed'
      : 'ACTIVE: this PC (' + PC + ') is the WIP print PC';
  if (state !== lastState) { log(state); lastState = state; }
  for (const job of d.jobs || []) {
    const r = await printJob(job, d.settings || {});
    if (r.sent) {   // printed / failed comes from the screen itself; not taken by the dashboard = asked again in 3 s
      log(job.ref + (r.ok ? ' sent to ' + r.sent + ' (' + job.values.rfp + ', qty ' + job.values.qty + ')' : ' NOT sent to ' + r.sent + ': ' + r.error));
      continue;
    }
    log(job.ref + ' ' + (r.ok ? 'printed (' + job.values.rfp + ', qty ' + job.values.qty + ')' : 'FAILED ' + r.error));
    await api('POST', '', { action: 'result', entry_id: job.entry_id, ok: r.ok, error: r.error || null });
  }
}

const reach = (ip) => new Promise((res) => {
  const s = net.connect({ host: ip, port: 9100 });
  const done = (v) => { s.destroy(); res(v); };
  s.setTimeout(5000, () => done(false)); s.on('connect', () => done(true)); s.on('error', () => done(false));
});

/** --check : dashboard, key and printer reachable? Prints nothing, takes no print lease. */
async function check() {
  const d = await api('GET', '?agent=jobs&check=1');
  if (!d || !d.ok) {
    console.log(d && (d.error === 'forbidden' || d.error === 'agent_key_not_set_on_server')
      ? 'Print key: REFUSED (' + d.error + ') - FG_PRINT_AGENT_KEY in .env.local must be the same text as in Vercel'
      : 'Dashboard: NOT reached (' + ((d && d.error) || 'no answer') + ')');
    return false;
  }
  console.log('Dashboard: OK\nPrint key: accepted');
  const s = d.settings, t = target(s);
  console.log('WIP print: ' + (s.enabled ? 'ON' : 'OFF (nothing prints by itself until it is turned on in Print settings)') + ', format ' + s.format);
  if (t.error) { console.log(t.error); return false; }
  if (t.name) { console.log('Printer: Windows printer "' + t.name + '"'); return true; }
  const ok = await reach(t.ip);
  console.log('Printer ' + t.ip + ':9100 ' + (ok ? 'reachable' : 'NOT reachable (print bridge off, wrong address or not on this network)'));
  return ok;
}

function testLines() {
  const when = new Date().toLocaleString('en-IN');
  const rule = { text: '-'.repeat(48) };
  return [{ text: 'TEST SLIP', bold: true, center: true, big: true }, { text: 'Sukhna WIP print program', center: true }, rule,
    { text: 'PC              : ' + PC }, { text: 'Time            : ' + when }, rule,
    { text: 'Voucher No      : RFP-00-00/00000 (TEST)' }, { text: 'Product Name    : TEST PRODUCT - NOT A RECEIPT', bold: true },
    { text: 'Batch Allocation: Batch 0' }, { text: 'Lot No          : TEST000000' }, { text: 'Mfg Date        : 01/01/2000' },
    { text: 'Expiry Date     : 07/01/2000' }, { text: 'Quantity        : 0.000', bold: true }, { text: 'UOM             : Pcs' }, rule,
    { text: 'Nothing was posted in PACT.', center: true }];
}
const TEST_VALUES = { rfp: 'RFP-00-00/00000 (TEST)', product: 'TEST PRODUCT - NOT A RECEIPT', code: 'TEST', batch_alloc: 'Batch 0', lot: '', qty: '0.000', uom: 'Pcs',
  date_time: '01/01/2000 00:00:00', ref: 'TEST SLIP - nothing was posted in PACT' };
/** --test-page : ONE test slip. No challan, nothing in PACT. */
async function testPage() {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
  let s;
  if (arg('--ip') || arg('--printer')) {
    s = { printer: arg('--printer'), printer_ip: arg('--ip'), format: arg('--format') === 'receipt' ? 'receipt' : 'label',
      label_w_mm: Number(arg('--w')) || 101.6, label_h_mm: Number(arg('--h')) || 101.6 };
  } else {
    const d = await api('GET', '?settings=1');
    if (!d || !d.ok) { console.log('Dashboard not reached; nothing printed'); return false; }
    s = d.settings;
  }
  const t = target(s);
  if (t.error) { console.log(t.error); return false; }
  const b = await slipBytesFor({ slip: testLines(), values: TEST_VALUES }, s);
  if (b.why) console.log('Picture slip not drawn (' + b.why + '): sending the text slip');
  const r = await send(t, b.bytes);
  console.log('Test slip (' + s.format + (b.picture ? ', picture' : ', text') + ') to ' + (t.name || t.ip) + ': ' + (r.ok ? 'sent' : 'NOT printed: ' + r.error));
  return r.ok;
}

async function main() {
  if (process.argv.includes('--test-page')) process.exit((await testPage()) ? 0 : 1);
  if (!envVal('FG_PRINT_AGENT_KEY')) { console.error('FG_PRINT_AGENT_KEY missing (.env.local next to this file, or in C:\\pact-fg-print)'); process.exit(1); }
  if (process.argv.includes('--check')) process.exit((await check()) ? 0 : 1);
  log('WIP print program started on ' + PC);
  for (;;) {
    try { await tick(); } catch (e) { const m = 'error: ' + e.message; if (m !== lastState) log(m); lastState = m; }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (require.main === module) main();
module.exports = { slipEscPos, slipTspl, target, printJob, bytesFor, testLines, slipBytesFor, pictureSlip };
