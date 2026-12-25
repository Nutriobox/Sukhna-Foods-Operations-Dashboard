'use strict';
/**
 * The add-on's own small files (its only "storage"): a folder on this PC, outside the dashboard.
 *   snapshots/<date>.json   window-start picture          temporary: deleted after that date's report is delivered
 *   reports/<date>.json|txt the built report              temporary: deleted after delivery
 *   pact-print/             Windows print log lines       temporary: lines used in a delivered report are removed
 *   ledger.json             one short line per date: sent or not, when, message ids (kept: stops double sending)
 *   run.log                 what the add-on did
 * Every write goes to a temp file first and is then renamed, so a power cut never leaves half a file.
 */
const fs = require('fs');
const path = require('path');

function open(dir) {
  for (const d of ['', 'snapshots', 'reports', 'pact-print', 'outbox', 'pact-vouchers']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const p = (...a) => path.join(dir, ...a);
  const readJson = (file, dflt) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; } };
  const writeAtomic = (file, text) => { const t = `${file}.${process.pid}.tmp`; fs.writeFileSync(t, text); fs.renameSync(t, file); };
  const writeJson = (file, obj) => writeAtomic(file, JSON.stringify(obj));
  const rm = (file) => { try { fs.unlinkSync(file); return true; } catch { return false; } };

  function log(msg) {
    const line = `${new Date().toISOString()} ${msg}\n`;
    try {
      const f = p('run.log');
      if (fs.existsSync(f) && fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, p('run.log.1'));
      fs.appendFileSync(f, line);
    } catch { /* logging must never stop the run */ }
  }

  /** One run at a time. A lock older than 15 minutes belongs to a run that died (restart, power cut). */
  function lock() {
    const f = p('lock');
    try {
      const st = fs.statSync(f);
      if (Date.now() - st.mtimeMs < 15 * 60000) return false;
      fs.unlinkSync(f);
    } catch { /* no lock */ }
    try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return true; } catch { return false; }
  }
  const unlock = () => rm(p('lock'));

  const ledger = () => readJson(p('ledger.json'), {});
  function setLedger(date, patch) {
    const l = ledger();
    l[date] = { ...(l[date] || {}), ...patch };
    const keep = Object.keys(l).sort().slice(-60);               // two months of one-line history
    writeJson(p('ledger.json'), Object.fromEntries(keep.map((k) => [k, l[k]])));
    return l[date];
  }

  // ---- Windows print log lines saved by pact-print-collector.ps1 (one JSON object per line)
  function readPactPrint(dir2) {
    const d = dir2 || p('pact-print');
    const events = [], heartbeats = {};
    let names = [];
    try { names = fs.readdirSync(d); } catch { return { events, heartbeats, dir: d }; }
    for (const n of names) {
      const f = path.join(d, n);
      if (/^heartbeat-.+\.json$/i.test(n)) { const h = readJson(f, null); if (h && h.pc && h.at) heartbeats[h.pc] = h.at; }
      else if (/\.jsonl$/i.test(n)) for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { const e = JSON.parse(line.replace(/^\uFEFF/, '')); if (e && e.pc && e.record != null) events.push(e); } catch { /* a half-written last line is read next time */ }
      }
    }
    return { events, heartbeats, dir: d };
  }
  /** Removes only the lines a delivered report used (and lines too old to belong to any future report). */
  function prunePactPrint(dir2, usedIds, olderThanMs) {
    const d = dir2 || p('pact-print');
    const used = new Set(usedIds || []);
    let removed = 0, kept = 0, names = [];
    try { names = fs.readdirSync(d); } catch { return { removed, kept }; }
    for (const n of names) {
      if (!/\.jsonl$/i.test(n)) continue;
      const f = path.join(d, n);
      const keep = [];
      for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        let e = null; try { e = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { keep.push(line); continue; }
        if (used.has(`${e.pc}#${e.record}`) || Date.parse(e.time || '') < olderThanMs) removed++; else { keep.push(line); kept++; }
      }
      writeAtomic(f, keep.length ? keep.join('\n') + '\n' : '');
    }
    return { removed, kept };
  }

  return { dir, p, readJson, writeJson, writeAtomic, rm, log, lock, unlock, ledger, setLedger, readPactPrint, prunePactPrint };
}

module.exports = { open };
