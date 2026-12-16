// FG print program (owner 2026-12-11): after the FG robot posts a receipt in PACT, print the product
// stickers (4 x 4 in, count = the dashboard "Stickers" box or the challan qty), THEN the receipt slip
// (80 mm), as one set. Stickers = PACT's own FG Label PDF (owner 2026-12-11). See README.txt.
// When the slip has its own printer (receipt printer on the print bridge, owner 2026-12-12) the slip and the
// stickers are two separate jobs sent at the same time, and the slip is printed once per challan, never again.
//   node fg_print_agent.js               run (only one PC prints: others wait on standby)
//   node fg_print_agent.js --check       dashboard, print key and both printers reachable? prints nothing
//   node fg_print_agent.js --test-page   one TEST sticker + one TEST slip (no challan, nothing in PACT)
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

/** Pure, tested. Slip lines (48 columns) -> TSPL for ONE label of the sticker printer (203 dpi), for
 *  Print settings "Slip prints on: label printer" (owner 2026-12-12: USB print bridge to the TSC printer).
 *  Font "3" (16 x 24 dots) when 48 letters fit the label width, else "2" (12 x 20), else "1" (8 x 12). */
function slipTspl(lines, settings) {
  const W = Number(settings.sticker_w_mm) || 101.6, H = Number(settings.sticker_h_mm) || 101.6;
  const wd = Math.round(W * DOTS_PER_MM), hd = Math.round(H * DOTS_PER_MM), margin = 16;
  const fonts = [['3', 16, 24], ['2', 12, 20], ['1', 8, 12]];
  const [font, cw, ch] = fonts.find((f) => 48 * f[1] + 2 * margin <= wd) || fonts[2];
  const lh = ch + 6;
  const c = ['SIZE ' + W + ' mm,' + H + ' mm', 'GAP 3 mm,0 mm', 'DIRECTION 1', 'REFERENCE 0,0', 'CLS'];
  let y = margin;
  for (const l of lines) {
    const t = ascii(l.text).replace(/"/g, "'");
    if (t.trim()) {
      if (y + ch > hd - margin) break;                         // never run off the label
      const txt = l.center ? t.trim() : t;
      const x = l.center ? Math.max(margin, Math.round((wd - txt.length * cw) / 2)) : margin;
      c.push('TEXT ' + x + ',' + y + ',"' + font + '",0,1,1,"' + txt + '"');
      if (l.bold) c.push('TEXT ' + (x + 1) + ',' + y + ',"' + font + '",0,1,1,"' + txt + '"');
    }
    y += lh;
  }
  c.push('PRINT 1,1');
  return Buffer.from(c.join('\r\n') + '\r\n', 'latin1');
}
/** Pure, tested. The slip in the printer language of Print settings (receipt = ESC/POS, label = TSPL). */
const slipBytes = (lines, settings) => (settings && settings.slip_format === 'label' ? slipTspl(lines, settings) : slipEscPos(lines));

// Owner 2026-12-14 (photo of PACT's own slip): "i want take same font and style WIP and FG slip". On the
// receipt printer the slip is drawn as a picture in a normal font (slip_picture.js + slip-picture.ps1, next
// to this file) from the same checked values. If it cannot be drawn, the text slip above is printed as
// before. A file named slip-text.txt next to this program switches the picture off (old slip, no restart).
// Stickers are not touched.
let SP = null;
for (const f of ['./slip_picture.js', '../wip-print/slip_picture.js']) {      // installed copy, else the one in the repo
  if (SP) break;
  try { SP = require(f); } catch (e) { SP = null; }
}
const pictureOff = () => { try { return fs.existsSync(path.join(HERE, 'slip-text.txt')); } catch (e) { return false; } };
async function pictureSlip(job) {
  if (!SP) return { ok: false, error: 'slip_picture.js is not next to this program' };
  if (pictureOff()) return { ok: false, off: true };
  if (!job || !job.values) return { ok: false, error: 'no values' };
  return SP.slipPictureBytes(SP.fgItems(job.values));
}
/** The bytes of the one slip: the picture slip on a receipt printer, else (or when it cannot be drawn) the text slip. */
async function slipBytesFor(job, settings, picture = pictureSlip) {
  if (!(settings && settings.slip_format === 'label')) {
    let p;
    try { p = await picture(job); } catch (e) { p = { ok: false, error: e.message }; }
    if (p && p.ok && p.bytes && p.bytes.length) return p.bytes;
    if (!(p && p.off) && job && job.values) log((job.ref || 'slip') + ' picture slip not drawn (' + ((p && p.error) || 'not drawn') + '): the text slip is printed instead');
  }
  return slipBytes(job.slip, settings);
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
/** Pure, tested. Owner 2026-12-16 "change automatic if i connect": the sticker printer in Print settings is
 *  not plugged in (TSC TE210 swapped for a TSC TE244) -> the one other TSC printer Windows sees as connected.
 *  Not a TSC name, the set one connected, or zero / two other TSCs connected -> the set name, as before. */
function pickConnected(wanted, present) {
  const w = String(wanted || '').trim();
  if (!/^TSC/i.test(w)) return w;
  const list = (present || []).map((x) => String(x).trim()).filter(Boolean);
  if (list.some((x) => x.toLowerCase() === w.toLowerCase())) return w;
  const tsc = list.filter((x) => /^TSC/i.test(x));
  return tsc.length === 1 ? tsc[0] : w;
}
function connectedPrinters() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command',
      "Get-PnpDevice -Class PrintQueue -PresentOnly -ErrorAction SilentlyContinue | ForEach-Object { $_.FriendlyName }"],
      { timeout: 20000, windowsHide: true }, (err, out) => resolve(err ? [] : String(out || '').split(/\r?\n/).filter(Boolean)));
  });
}
async function sendSticker(t, bytes) {
  if (!t.name) return sendIp(t.ip, bytes);
  const name = pickConnected(t.name, await connectedPrinters());
  if (name !== t.name) log('sticker printer ' + t.name + ' is not connected: using ' + name + ' (connected)');
  return sendWindows(name, bytes);
}
const send = (t, bytes) => (t.name ? sendWindows(t.name, bytes) : sendIp(t.ip, bytes));

/** Owner 2026-12-12 (two printers on the print bridge: TSC = stickers, TVS = slip): "only ONE slip per challan.
 *  The slip must never repeat with the stickers ... two separate jobs. A big sticker run must not delay or
 *  repeat the slip." This file on the print PC remembers, per challan, that its slip is printed (and when the
 *  stickers came out but the slip did not), so a Reprint never prints a second slip. */
const LEDGER = path.join(HERE, 'logs', 'fg_slip_ledger.json');
function fileLedger(file = LEDGER) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; } };
  return {
    get: (id) => read()[String(id)] || {},
    set: (id, v) => {
      const all = read(); all[String(id)] = Object.assign({}, v, { at: new Date().toISOString() });
      const keys = Object.keys(all);
      for (const k of keys.slice(0, Math.max(0, keys.length - 3000))) delete all[k];     // keep the last 3000 challans
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(all)); fs.renameSync(file + '.tmp', file); }
      catch (e) { log('slip ledger not saved: ' + e.message); }
    },
  };
}

/** The slip is its own job when it goes to another printer than the stickers: a receipt-printer slip, or
 *  another address / name. On one and the same label printer the set stays as before: stickers, then slip. */
function slipIsSeparate(settings, st, sl) {
  return (settings && settings.slip_format) !== 'label' || (st.name || '') !== (sl.name || '') || (st.ip || '') !== (sl.ip || '');
}

/** One set. Same label printer for both: stickers first, then the slip (slip not printed when the stickers
 *  failed), as before. Slip on its own printer: the slip and the stickers are sent at the same time as two
 *  separate jobs, and the slip is printed once per challan, never again. `io` is for the tests. */
async function printSet(job, settings, io = {}) {
  const sendTo = io.send || send, makeLabel = io.label || pactLabelTspl, picture = io.picture || pictureSlip;
  if (!job.ready) return { ok: false, error: 'not printed: ' + (job.problems || []).join('; ') };
  const st = target(settings, 'sticker'), sl = target(settings, 'slip');
  if (st.error) return { ok: false, error: st.error };
  if (sl.error) return { ok: false, error: sl.error };
  // FG_PRINT_STICKERS=0 on this PC: slip only.
  if (envVal('FG_PRINT_STICKERS') === '0') {
    const b = await sendTo(sl, await slipBytesFor(job, settings, picture));
    return b.ok ? { ok: true, slipOnly: true } : { ok: false, error: 'slip NOT printed (stickers are off): ' + b.error };
  }
  // Owner 2026-12-11 "print sticker through PACT, same as PACT; do not recreate the sticker": the stickers
  // are PACT's own FG Label, which the robot saved as a PDF right after the post. No PDF = nothing printed.
  if (!job.pact_label) return { ok: false, error: 'stickers: PACT sticker not made (' + (job.pact_label_error || 'no PDF') + '); nothing printed' };
  if (!slipIsSeparate(settings, st, sl)) {
    const prn = await makeLabel(job, settings);
    if (prn.error) return { ok: false, error: 'stickers: ' + prn.error + '; nothing printed' };
    const a = await sendTo(st, prn.bytes);
    if (!a.ok) return { ok: false, error: 'stickers: ' + a.error };
    const b = await sendTo(sl, slipBytes(job.slip, settings));
    if (!b.ok) return { ok: false, error: job.count + ' stickers printed, slip NOT printed: ' + b.error };
    return { ok: true };
  }
  const ledger = io.ledger || fileLedger(), mark = ledger.get(job.entry_id);
  const slipJob = mark.slip
    ? Promise.resolve({ ok: true, already: true })
    : slipBytesFor(job, settings, picture).then((bytes) => sendTo(sl, bytes)).then((r) => { if (r.ok) ledger.set(job.entry_id, { slip: true }); return r; });
  const stickerJob = mark.slip_owed                         // last time the stickers came out and only the slip failed
    ? Promise.resolve({ ok: true, already: true })
    : Promise.resolve(makeLabel(job, settings)).then((prn) => (prn.error ? { ok: false, error: prn.error } : sendTo(st, prn.bytes)));
  const [b, a] = await Promise.all([slipJob, stickerJob]);
  if (a.ok && b.ok) return { ok: true, slipAlready: !!b.already, stickersAlready: !!a.already };
  if (a.ok) {
    ledger.set(job.entry_id, { slip_owed: true });
    return { ok: false, error: job.count + ' stickers printed, slip NOT printed: ' + b.error + ' (Reprint prints the slip only)' };
  }
  if (b.ok) return { ok: false, error: 'slip printed, stickers NOT printed: ' + a.error + ' (Reprint prints the stickers only)' };
  return { ok: false, error: 'stickers: ' + a.error + '; slip NOT printed: ' + b.error };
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
    execFile(py, [path.join(HERE, 'pdf2tspl.py'), pdf, String(job.count), String(settings.sticker_w_mm || 101.6), String(settings.sticker_h_mm || 101.6), prn,
      String((job.values && job.values.batch_no) || '')],             // the sticker must carry this challan's lot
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

const PC = (envVal('FG_PRINT_PC') || os.hostname() || 'unnamed PC').trim();
let lastStandby;   // undefined: the first answer is always logged (ACTIVE or STANDBY)

async function tick() {
  const d = await api('GET', '?agent=jobs&pc=' + encodeURIComponent(PC));
  if (!d || !d.ok) { log('jobs not read: ' + ((d && d.error) || 'no answer')); return; }
  // Owner 2026-12-12 (mini PC): only one print program prints; this one waits while another PC is active
  const sb = d.standby ? d.active_pc : null;
  if (sb !== lastStandby) {
    log(sb ? 'STANDBY: the print program on ' + sb + ' is printing; this PC (' + PC + ') prints nothing until that one has been off for 90 s'
           : 'ACTIVE: this PC (' + PC + ') is the FG print PC');
    lastStandby = sb;
  }
  for (const job of d.jobs || []) {
    const r = await printSet(job, d.settings || {});
    log(job.ref + ' ' + (r.ok ? (r.slipOnly ? 'printed slip only (stickers off)' : r.stickersAlready ? 'printed the slip (stickers were printed before)'
      : 'printed ' + job.count + ' stickers' + (r.slipAlready ? ' (slip was printed before, not repeated)' : ' + slip')) : 'FAILED ' + r.error));
    await api('POST', '', { action: 'result', entry_id: job.entry_id, ok: r.ok, error: r.error || null });
  }
}

/** node fg_print_agent.js --check : can this PC reach the dashboard and both printers (port 9100)? Prints nothing. */
async function checkPrinters() {
  const d = await api('GET', '?settings=1');
  if (!d || !d.ok) { console.log('Dashboard: NOT reached (' + ((d && d.error) || 'no answer') + ')'); return false; }
  console.log('Dashboard: OK');
  let all = true;
  for (const [what, ip] of [['Sticker printer', d.settings.sticker_printer_ip], ['Slip printer', d.settings.slip_printer_ip]]) {
    if (!ip) { console.log(what + ': no IP in the dashboard Print settings'); all = false; continue; }
    const ok = await new Promise((res) => {
      const s = net.connect({ host: ip, port: 9100 });
      const done = (v) => { s.destroy(); res(v); };
      s.setTimeout(5000, () => done(false)); s.on('connect', () => done(true)); s.on('error', () => done(false));
    });
    console.log(what + ' ' + ip + ':9100 ' + (ok ? 'reachable' : 'NOT reachable (switched off, wrong IP or not on this network)'));
    all = all && ok;
  }
  // key check without taking the print lease: entry 0 is refused as bad_input only after the key passed
  const k = await api('GET', '?agent=label&entry_id=0');
  const keyOk = !!(k && k.error === 'bad_input');
  console.log('Print key: ' + (keyOk ? 'accepted' : 'REFUSED (' + ((k && k.error) || 'no answer') + ') - check FG_PRINT_AGENT_KEY in .env.local'));
  return all && keyOk;
}

/** node fg_print_agent.js --test-page : ONE test sticker + ONE short test slip. No challan, nothing in PACT. */
async function testPage() {
  // --ip A.B.C.D [--slip-format label]: test a printer / print bridge before it is saved in Print settings
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
  let d;
  if (arg('--ip')) d = { ok: true, settings: { sticker_printer_ip: arg('--ip'), slip_printer_ip: arg('--ip'), slip_format: arg('--slip-format') === 'label' ? 'label' : 'receipt' } };
  else d = await api('GET', '?settings=1');
  if (!d || !d.ok) { console.log('Dashboard not reached; nothing printed'); return false; }
  const s = d.settings, when = new Date().toLocaleString('en-IN');
  const st = target(s, 'sticker'), sl = target(s, 'slip');
  if (st.error || sl.error) { console.log(st.error || sl.error); return false; }
  const W = s.sticker_w_mm || 101.6, H = s.sticker_h_mm || 101.6;
  const tspl = Buffer.from('SIZE ' + W + ' mm,' + H + ' mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\n'
    + 'BOX 16,16,' + (Math.round(W * 8) - 16) + ',' + (Math.round(H * 8) - 16) + ',4\r\n'
    + 'TEXT 60,80,"3",0,2,2,"TEST STICKER"\r\nTEXT 60,200,"2",0,1,1,"Sukhna FG print program"\r\n'
    + 'TEXT 60,250,"2",0,1,1,"PC: ' + PC.replace(/"/g, '') + '"\r\nTEXT 60,300,"2",0,1,1,"' + when + '"\r\n'
    + 'TEXT 60,380,"2",0,1,1,"Not a product label"\r\nPRINT 1,1\r\n', 'latin1');
  const a = await sendSticker(st, tspl);
  console.log('Test sticker: ' + (a.ok ? 'sent' : 'NOT printed: ' + a.error));
  const slip = s.slip_format === 'label'
    ? slipTspl([{ text: 'TEST SLIP', bold: true, center: true }, { text: 'Sukhna FG print program', center: true }, { text: '-'.repeat(48) },
      { text: 'PC              : ' + PC }, { text: 'Time            : ' + when }, { text: 'Voucher No      : FGRN-00-00/0000 (TEST)' },
      { text: 'Product Name    : TEST PRODUCT', bold: true }, { text: 'Quantity        : 0.000', bold: true }, { text: '-'.repeat(48) },
      { text: 'Not a receipt. Nothing was posted in PACT.', center: true }], s)
    : await slipBytesFor({ ref: 'TEST', values: { fgrn: 'FGRN-00-00/0000 (TEST)', product: 'TEST PRODUCT - NOT A RECEIPT', batch_alloc: 'Batch 0', batch_no: 'TEST', qty: '0.000', uom: 'Container', date_time: when },
      slip: [{ text: 'TEST SLIP - Sukhna FG print program', bold: true, center: true }, { text: 'PC: ' + PC }, { text: when }, { text: 'Not a receipt. Nothing was posted in PACT.' }] }, s);
  const b = await send(sl, slip);
  console.log('Test slip: ' + (b.ok ? 'sent' : 'NOT printed: ' + b.error));
  return a.ok && b.ok;
}

async function main() {
  if (process.argv.includes('--test-page') && process.argv.includes('--ip')) process.exit((await testPage()) ? 0 : 1);   // needs no key
  if (!envVal('FG_PRINT_AGENT_KEY')) { console.error('FG_PRINT_AGENT_KEY missing (.env.local next to this file)'); process.exit(1); }
  if (process.argv.includes('--check')) process.exit((await checkPrinters()) ? 0 : 1);
  if (process.argv.includes('--test-page')) process.exit((await testPage()) ? 0 : 1);
  log('FG print program started on ' + PC);
  for (;;) {
    try { await tick(); } catch (e) { log('error: ' + e.message); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (require.main === module) main();
module.exports = { pickConnected, stickerTspl, slipEscPos, slipTspl, slipBytes, target, printSet, pactLabelTspl, slipIsSeparate, fileLedger, slipBytesFor, pictureSlip };
