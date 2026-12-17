// FG printer status reporter (owner 2026-12-17: "On the FG page, please show which printer is connected ...
// each showing Connected or Not connected, and the last print time ... Do not change how FG posts or prints.")
//
// Runs on the FG print PC next to fg_print_agent.js, as its own program: it PRINTS NOTHING and never touches the
// print program, the print queue or PACT. Every minute it:
//   * asks Windows about the TSC printers and the printer names in the FG Print settings
//     (Win32_Printer: a USB printer that is unplugged or switched off shows WorkOffline = "Use Printer Offline");
//   * for a printer set by IP address, opens a connection to port 9100 and closes it at once (sends nothing),
//     at most every 2 minutes;
//   * sends what it saw to the dashboard (/api/fg-print action "printers", same key as the print program).
// The FG page shows it as "Printers: Sticker ... Connected / Not connected · last print ...".
//
//   node printer_status.js          run forever (one copy only)
//   node printer_status.js --once   one look, printed here and sent
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

const HERE = __dirname;
const EVERY_MS = 60 * 1000;
const IP_EVERY_MS = 2 * 60 * 1000;

function envVal(name) {
  if (process.env[name]) return process.env[name];
  try {
    const m = fs.readFileSync(path.join(HERE, '.env.local'), 'utf8').match(new RegExp('^' + name + '\\s*=\\s*(.*)$', 'm'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch (e) { return ''; }
}
function log(msg) {
  const line = new Date().toISOString() + ' ' + msg;
  console.log(line);
  try { fs.mkdirSync(path.join(HERE, 'logs'), { recursive: true }); fs.appendFileSync(path.join(HERE, 'logs', 'printer_status.log'), line + '\n'); } catch (e) { /* ignore */ }
}
const PC = (envVal('FG_PRINT_PC') || os.hostname() || 'unnamed PC').trim();
const BASE = (envVal('DASHBOARD_URL') || 'https://opsdashboard.sukhnafoods.com').replace(/\/$/, '');

async function api(method, query, body) {
  const r = await fetch(BASE + '/api/fg-print' + query, {
    method, headers: { 'content-type': 'application/json', 'x-print-agent-key': envVal('FG_PRINT_AGENT_KEY') },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

/** Windows printers: [{ name, port, offline }] for every TSC printer plus the given names. */
function windowsPrinters() {
  // "connected" = the same test as the installed print program (Windows lists the print queue as present);
  // WorkOffline is kept in the detail.
  const ps = "$p = @(Get-PnpDevice -Class PrintQueue -PresentOnly -ErrorAction SilentlyContinue | ForEach-Object { $_.FriendlyName }); "
    + "Get-CimInstance Win32_Printer | Select-Object Name,PortName,WorkOffline,PrinterStatus,@{n='Present';e={$p -contains $_.Name}} | ConvertTo-Json -Compress";
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 30000, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      try {
        let a = JSON.parse(String(out || '[]').trim() || '[]');
        if (!Array.isArray(a)) a = [a];
        resolve(a.map((p) => ({ name: String(p.Name || ''), port: String(p.PortName || ''), offline: p.Present !== true || p.WorkOffline === true, status: p.PrinterStatus })));
      } catch (e) { resolve(null); }
    });
  });
}

/** Pure, tested. Same rule as the installed print program (owner 2026-12-16 "change automatic if i connect"):
 *  the set TSC printer, or when it is not connected, the one other TSC printer Windows sees as connected. */
function stickerInUse(wanted, list) {
  const w = String(wanted || '').trim();
  const me = list.find((p) => p.name.toLowerCase() === w.toLowerCase());
  if (!/^TSC/i.test(w) || (me && !me.offline)) return { name: w, swapped: false };
  const others = list.filter((p) => /^TSC/i.test(p.name) && p.name.toLowerCase() !== w.toLowerCase() && !p.offline);
  return others.length === 1 ? { name: others[0].name, swapped: true } : { name: w, swapped: false };
}

/** Pure, tested. Settings + Windows list (+ IP results) -> the report rows the dashboard shows. */
function buildRows(settings, list, ipOk) {
  const s = settings || {}, rows = [], seen = new Set();
  const win = (role, wanted) => {
    if (!wanted) return;
    const use = role === 'sticker' ? stickerInUse(wanted, list || []) : { name: wanted, swapped: false };
    const p = (list || []).find((x) => x.name.toLowerCase() === use.name.toLowerCase());
    seen.add(use.name.toLowerCase());
    rows.push({ role, name: use.name, connected: !!(p && !p.offline),
      detail: !p ? 'not installed on ' + PC : (p.offline ? 'Windows: Use Printer Offline (unplugged or switched off)' : 'Windows: ready on ' + p.port)
        + (use.swapped ? ' (used instead of ' + wanted + ', which is not connected)' : '') });
  };
  const ip = (role, addr) => {
    if (!addr) return;
    const r = ipOk[addr];
    rows.push({ role, ip: addr, connected: r === true, detail: r === true ? 'answers on port 9100' : r === false ? 'no answer on port 9100 (off, asleep or another address)' : 'not checked yet' });
  };
  if (String(s.sticker_printer || '').trim()) win('sticker', String(s.sticker_printer).trim()); else ip('sticker', String(s.sticker_printer_ip || '').trim());
  if (String(s.slip_printer || '').trim()) win('slip', String(s.slip_printer).trim()); else ip('slip', String(s.slip_printer_ip || '').trim());
  for (const p of list || []) {           // other TSC printers on this PC, for "which one is plugged in"
    if (/^TSC/i.test(p.name) && !seen.has(p.name.toLowerCase())) {
      rows.push({ role: 'other', name: p.name, connected: !p.offline, detail: p.offline ? 'Windows: Use Printer Offline' : 'Windows: ready on ' + p.port + ' (not set in Print settings)' });
    }
  }
  return rows;
}

function door(ip) {
  return new Promise((res) => {
    const s = net.connect({ host: ip, port: 9100 });
    const done = (v) => { s.destroy(); res(v); };
    s.setTimeout(4000, () => done(false)); s.on('connect', () => done(true)); s.on('error', () => done(false));
  });
}

const ipOk = {}; let ipAt = 0;
async function look() {
  const st = await api('GET', '?settings=1');
  const settings = st && st.ok ? st.settings : {};
  const list = await windowsPrinters();
  if (Date.now() - ipAt >= IP_EVERY_MS) {
    ipAt = Date.now();
    for (const a of [settings.sticker_printer ? '' : settings.sticker_printer_ip, settings.slip_printer ? '' : settings.slip_printer_ip]) {
      if (a) ipOk[a] = await door(a);
    }
  }
  const rows = buildRows(settings, list || [], ipOk);
  const r = await api('POST', '', { action: 'printers', pc: PC, printers: rows });
  return { rows, sent: !!(r && r.ok), why: r && r.error };
}

function oneCopy() {
  const f = path.join(HERE, 'printer_status.pid');
  try {
    const pid = Number(fs.readFileSync(f, 'utf8'));
    if (pid && pid !== process.pid) { process.kill(pid, 0); return false; }   // alive: another copy runs
  } catch (e) { /* none, or dead */ }
  fs.writeFileSync(f, String(process.pid));
  return true;
}

async function main() {
  if (!envVal('FG_PRINT_AGENT_KEY')) { console.error('FG_PRINT_AGENT_KEY missing (.env.local next to this file)'); process.exit(1); }
  if (process.argv.includes('--once')) { const r = await look(); console.log(JSON.stringify(r, null, 1)); process.exit(r.sent ? 0 : 1); }
  if (!oneCopy()) { log('another printer status reporter is running: this one stops'); return; }
  log('printer status reporter started on ' + PC + ' (prints nothing)');
  let last = '';
  for (;;) {
    try {
      const r = await look();
      const now = r.rows.map((x) => (x.name || x.ip) + '=' + (x.connected ? 'connected' : 'NOT connected')).join(', ') + (r.sent ? '' : ' (not sent: ' + r.why + ')');
      if (now !== last) { log(now); last = now; }
    } catch (e) { log('error: ' + e.message); }
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

if (require.main === module) main();
module.exports = { stickerInUse, buildRows };
