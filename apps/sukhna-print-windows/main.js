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
// The RAW print script travels inside the app and is written to the app's own folder at start (1.0.1: inside the
// one-file exe the separate raw-print.ps1 was not found on the Lenovo, 2026-12-18).
const RAW_PRINT_PS1 = "# Sends a file to a Windows printer as RAW data (TSPL for the TSC label printer). Prints \"OK <bytes>\".\nparam([Parameter(Mandatory)][string]$Printer, [Parameter(Mandatory)][string]$File)\n$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @\"\nusing System; using System.Runtime.InteropServices;\npublic static class RawPrint {\n  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }\n  [DllImport(\"winspool.drv\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);\n  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);\n  [DllImport(\"winspool.drv\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern int StartDocPrinter(IntPtr h, int l, DOCINFO di);\n  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);\n  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);\n  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);\n  [DllImport(\"winspool.drv\", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);\n  public static int Send(string printer, byte[] data) {\n    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception(\"printer not found: \" + printer);\n    try {\n      var di = new DOCINFO { pDocName = \"FG print\", pDataType = \"RAW\" };\n      int job = StartDocPrinter(h, 1, di);\n      if (job == 0) throw new Exception(\"StartDocPrinter failed \" + Marshal.GetLastWin32Error());\n      StartPagePrinter(h); int w; bool ok = WritePrinter(h, data, data.Length, out w); EndPagePrinter(h); EndDocPrinter(h);\n      if (!ok || w != data.Length) throw new Exception(\"WritePrinter failed \" + Marshal.GetLastWin32Error());\n      return job;\n    } finally { ClosePrinter(h); }\n  }\n}\n\"@\n$bytes = [System.IO.File]::ReadAllBytes($File)\n$job = [RawPrint]::Send($Printer, $bytes)\n# 2026-12-11: the TSC dropped off USB (\"Unknown USB Device\") and Windows only queued the labels, yet\n# they were reported printed. A label counts as printed only when the printer takes the job from the\n# queue; otherwise the job is removed (so it cannot print twice later) and the reason is given.\n$end = (Get-Date).AddSeconds(25)\nwhile ((Get-Date) -lt $end) {\n  $j = Get-PrintJob -PrinterName $Printer -ID $job -ErrorAction SilentlyContinue\n  if (-not $j) { \"OK $($bytes.Length)\"; exit 0 }\n  if ([string]$j.JobStatus -match 'Error|Offline|PaperOut|UserIntervention') { break }\n  Start-Sleep -Milliseconds 700\n}\n$st = [string]$j.JobStatus\nRemove-PrintJob -PrinterName $Printer -ID $job -ErrorAction SilentlyContinue\n$usb = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'Unknown USB Device' -and $_.Status -ne 'OK' }\nif ($usb) { \"ERR the printer is not connected (Windows shows 'Unknown USB Device'): switch it off, re-plug the USB cable, switch it on\"; exit 1 }\n\"ERR the printer did not take the job in 25 s (status '$st'): is it switched on, connected and loaded with labels or paper?\"; exit 1\n";
function ps1Path() {
  const f = path.join(app.getPath('userData'), 'raw-print.ps1');
  try { if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== RAW_PRINT_PS1) fs.writeFileSync(f, RAW_PRINT_PS1); } catch (e) { log('raw-print.ps1 not written: ' + e.message); }
  return f;
}
function rawPrint(printer, file) {
  const ps1 = ps1Path();
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Printer', printer, '-File', file],
    { timeout: 90000, windowsHide: true }, (err, out, errOut) => {
      const msg = String(out || '').trim();
      if (/^OK/.test(msg)) return resolve({ ok: true });
      const why = (msg.replace(/^ERR /, '') + ' ' + String(errOut || '')).replace(/\s+/g, ' ').trim() || (err && err.message) || 'print failed';
      resolve({ ok: false, error: why.slice(0, 280) });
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
  // started again while running (window closed or behind): bring the window back instead of a second copy
  app.on('second-instance', () => {
    if (!cfg || !token) return showPair();
    if (!win || win.isDestroyed()) return showMain();
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
  });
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
