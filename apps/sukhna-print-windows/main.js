// Sukhna Print for Windows (owner 2026-12-18, phase 1 of "our own app on every screen").
//  * First start: pairing screen. An admin makes a 6-digit code on the dashboard; the app sends it once and gets
//    its device id + secret token. The token is kept encrypted by Windows (Electron safeStorage / DPAPI).
//  * Then: opens the FG page told which device it is, so FG stickers submitted here print HERE.
//  * In the background: reports this computer's printers every minute, fetches only its own print jobs every
//    5 s, sends each job's bytes RAW to the printer for its size (raw-print.ps1, the office print program's proven
//    script) and reports printed / failed. Nothing here posts in PACT.
//  * One copy only; starts with Windows. The dashboard page gets no access to this computer (no preload).
const { app, BrowserWindow, Menu, safeStorage, ipcMain, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const L = require('./lib.js');

const BASE = process.env.SUKHNA_DASHBOARD_URL || 'https://opsdashboard.sukhnafoods.com';
const API = BASE.replace(/\/$/, '') + '/api/print-devices';
const VERSION = 'windows ' + app.getVersion();
let win = null, cfg = null, token = null, printers = [], status = 'starting';
const CFG_FILE = () => path.join(app.getPath('userData'), 'device.json');
const LOG_FILE = () => path.join(app.getPath('userData'), 'sukhna-print.log');

function log(msg) {
  const line = new Date().toISOString() + ' ' + msg;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE(), line + '\n'); } catch (e) { /* ignore */ }
}
function loadCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(CFG_FILE(), 'utf8'));
    token = c.token_enc ? safeStorage.decryptString(Buffer.from(c.token_enc, 'base64')) : null;
    return c;
  } catch (e) { token = null; return null; }
}
function saveCfg(c, tok) {
  const out = { ...c };
  if (tok) out.token_enc = safeStorage.encryptString(tok).toString('base64');
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(CFG_FILE(), JSON.stringify(out, null, 1));
}
async function api(method, query, body) {
  const r = await fetch(API + (query || ''), {
    method, headers: { 'content-type': 'application/json', ...(token ? { 'x-device-token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status }));
}

function windowsPrinters() {
  const ps = "$p = @(Get-PnpDevice -Class PrintQueue -PresentOnly -ErrorAction SilentlyContinue | ForEach-Object { $_.FriendlyName }); "
    + "Get-CimInstance Win32_Printer | Select-Object Name,PortName,WorkOffline,@{n='Present';e={$p -contains $_.Name}} | ConvertTo-Json -Compress";
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 30000, windowsHide: true },
    (err, out) => resolve(err ? [] : L.parsePrinters(out))));
}
function rawPrint(printer, file) {
  const ps1 = app.isPackaged ? path.join(process.resourcesPath, 'raw-print.ps1') : path.join(__dirname, 'raw-print.ps1');
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Printer', printer, '-File', file],
    { timeout: 90000, windowsHide: true }, (err, out, errOut) => {
      const msg = String(out || '').trim();
      resolve(/^OK/.test(msg) ? { ok: true } : { ok: false, error: msg.replace(/^ERR /, '') || String(errOut || (err && err.message) || 'print failed').trim().split('\n')[0] });
    }));
}

async function heartbeat() {
  printers = await windowsPrinters();
  const r = await api('POST', '', { action: 'heartbeat', printers, app_version: VERSION });
  if (r && r.error === 'not_paired') { log('this device was removed on the dashboard: pair again'); return showPair(); }
  status = r && r.ok ? 'online' : 'server not reached';
  updateTitle();
}

let busy = false;
async function pollJobs() {
  if (busy || !token) return;
  busy = true;
  try {
    const d = await api('GET', '?jobs=1');
    for (const j of (d && d.ok && d.jobs) || []) {
      if ((cfg.printed || []).includes(j.id)) {                          // handed out again after a lost answer
        await api('POST', '', { action: 'result', id: j.id, ok: true }); continue;
      }
      const pick = L.printerFor(j.size, cfg.printer_for || {}, printers);
      let res;
      if (pick.error) res = { ok: false, error: pick.error };
      else {
        const r = await fetch(j.url);
        if (!r.ok) res = { ok: false, error: 'file not downloaded (HTTP ' + r.status + ')' };
        else {
          const f = path.join(os.tmpdir(), 'sukhna-print-' + j.id + '.prn');
          fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
          res = await rawPrint(pick.name, f);
          try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
        }
      }
      if (res.ok) { cfg.printed = L.remember(cfg.printed, j.id); saveCfg(cfg); }
      log((j.ref || 'job ' + j.id) + ' ' + j.size + ': ' + (res.ok ? 'printed on ' + pick.name : 'NOT printed: ' + res.error));
      await api('POST', '', { action: 'result', id: j.id, ok: res.ok, error: res.error || null });
    }
  } catch (e) { log('jobs: ' + e.message); }
  busy = false;
}

function updateTitle() {
  if (!win || !cfg) return;
  const tsc = printers.filter((p) => p.maker === 'TSC');
  win.setTitle('Sukhna Print - ' + cfg.name + ' - ' + status + ' - '
    + (tsc.length ? tsc.map((p) => p.name + (p.connected ? ' connected' : ' NOT connected')).join(', ') : 'no TSC printer'));
}

function localWindow(file, w, h) {
  const x = new BrowserWindow({ width: w, height: h, parent: win || undefined, modal: !!win, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
  x.loadFile(path.join(__dirname, file));
  return x;
}
let pairWin = null;
function showPair() {
  token = null;
  if (!pairWin || pairWin.isDestroyed()) pairWin = localWindow('pair.html', 460, 360);
}
function showMain() {
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({ width: 1280, height: 860, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  }
  win.loadURL(L.pageUrl(BASE, { id: cfg.device_id, name: cfg.name }));
  updateTitle();
}

ipcMain.handle('pair', async (_e, code) => {
  const r = await api('POST', '', { action: 'pair', code: String(code || '').trim(), kind: 'windows', app_version: VERSION });
  if (!r || !r.ok) return { ok: false, error: (r && r.error) === 'code_not_valid' ? 'This code is wrong, used or older than 15 minutes.' : 'Not paired: ' + ((r && r.error) || 'no answer') };
  cfg = { device_id: r.device_id, name: r.name, printer_for: {}, printed: [] };
  token = r.token;
  saveCfg(cfg, r.token);
  log('paired as "' + r.name + '" (' + r.device_id + ')');
  if (pairWin && !pairWin.isDestroyed()) pairWin.close();
  showMain(); heartbeat();
  return { ok: true, name: r.name };
});
ipcMain.handle('printers', async () => { printers = await windowsPrinters(); return { printers, printer_for: (cfg && cfg.printer_for) || {} }; });
ipcMain.handle('save-printers', async (_e, pf) => {
  const clean = {};
  for (const k of ['big', 'small', 'slip']) if (pf && typeof pf[k] === 'string') clean[k] = pf[k].slice(0, 80);
  cfg.printer_for = clean; saveCfg(cfg); log('printer settings: ' + JSON.stringify(clean)); return { ok: true };
});

function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Sukhna Print', submenu: [
      { label: 'Printer settings', click: () => cfg && localWindow('settings.html', 520, 420) },
      { label: 'Reload page', accelerator: 'F5', click: () => win && cfg && showMain() },
      { label: 'Open log', click: () => shell.openPath(LOG_FILE()) },
      { type: 'separator' },
      { label: 'Pair this computer again', click: () => showPair() },
      { label: 'Quit (stops printing here)', click: () => app.exit(0) },
    ] },
  ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });
    menu();
    cfg = loadCfg();
    log('Sukhna Print ' + VERSION + ' started' + (cfg ? ' as "' + cfg.name + '"' : ' (not paired)'));
    if (cfg && token) { showMain(); heartbeat(); } else showPair();
    setInterval(() => { if (token) heartbeat().catch((e) => log('heartbeat: ' + e.message)); }, 60000);
    setInterval(() => pollJobs(), 5000);
  });
  app.on('window-all-closed', () => { /* keep printing in the background until Quit */ });
}
