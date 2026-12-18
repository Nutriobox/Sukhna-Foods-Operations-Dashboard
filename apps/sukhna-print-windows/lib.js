// Pure helpers of the Sukhna Print Windows app (tested in test_lib.js). No network, no Electron.

/** Windows printer list (from PowerShell JSON) -> [{ name, connected, detail, maker }]. "connected" = Windows
 *  lists its print queue as present and it is not "Use Printer Offline" (same test as the office print program). */
function parsePrinters(jsonText) {
  let a;
  try { a = JSON.parse(String(jsonText || '').trim() || '[]'); } catch (e) { return []; }
  if (!Array.isArray(a)) a = [a];
  return a.filter((p) => p && p.Name).map((p) => {
    const name = String(p.Name);
    const connected = p.Present === true && p.WorkOffline !== true;
    return { name, connected, maker: /^TSC/i.test(name) ? 'TSC' : /TVS/i.test(name) ? 'TVS' : '',
      detail: (connected ? 'ready on ' : 'not connected (') + String(p.PortName || '') + (connected ? '' : ')') };
  }).filter((p) => !/^(Microsoft (Print to PDF|XPS Document Writer)|Fax|OneNote|Send To OneNote|AnyDesk Printer)/i.test(p.name));
}

/** Which printer prints a job of this size: the one set in Printer settings, else (Big / Small) the only connected
 *  TSC printer. Returns { name } or { error }. */
function printerFor(size, settings, printers) {
  const set = String((settings || {})[size] || '').trim();
  if (set) {
    const p = (printers || []).find((x) => x.name.toLowerCase() === set.toLowerCase());
    if (!p) return { error: 'printer "' + set + '" (set for ' + size + ') is not installed on this computer' };
    if (!p.connected) return { error: 'printer "' + set + '" (set for ' + size + ') is not connected' };
    return { name: p.name };
  }
  const tsc = (printers || []).filter((x) => x.maker === 'TSC' && x.connected);
  if ((size === 'big' || size === 'small') && tsc.length === 1) return { name: tsc[0].name };
  return { error: tsc.length > 1 ? 'more than one TSC printer is connected: choose one for ' + size + ' in Printer settings'
    : 'no printer for ' + size + ' stickers is connected (or set in Printer settings)' };
}

/** The page the app opens: the FG page, told which device it is. */
function pageUrl(base, device) {
  const q = new URLSearchParams({ device: device.id, device_name: device.name || '' });
  return String(base).replace(/\/$/, '') + '/wip/index.html?' + q.toString() + '#fg';
}

/** Remember printed job ids (so a job handed out twice is never printed twice); keeps the last 500. */
function remember(list, id) {
  const out = (list || []).filter((x) => x !== id);
  out.push(id);
  return out.slice(-500);
}

module.exports = { parsePrinters, printerFor, pageUrl, remember };
