// Shared by the two scheduled scripts. Nothing here holds a key: the connector's own config.json is read on this PC only.
'use strict';
const fs = require('fs'), path = require('path'), net = require('net');
const HOME = path.join(__dirname, '..', 'PACT to Tally Connector'), LOGS = path.join(__dirname, 'logs'); fs.mkdirSync(LOGS, { recursive: true });
const ist = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
/** One log per script, at most 2 files of 500 KB. No keys, no invoice contents. */
const logger = name => text => { const f = path.join(LOGS, name + '.log'); try { if (fs.existsSync(f) && fs.statSync(f).size > 500000) fs.renameSync(f, f + '.old'); } catch { /* the log is not worth a stop */ } fs.appendFileSync(f, ist() + '  ' + text + '\r\n'); console.log(text); };
const config = () => JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const listening = port => new Promise(ok => { const s = net.connect({ host: '127.0.0.1', port }); s.setTimeout(2000); s.on('connect', () => { s.destroy(); ok(true); }); s.on('timeout', () => { s.destroy(); ok(false); }); s.on('error', () => ok(false)); });
/** Only one copy of a script at a time. A lock whose program has ended does not count. */
function lock(name) { const f = path.join(LOGS, name + '.lock'); try { const pid = +fs.readFileSync(f, 'utf8'); if (pid && pid !== process.pid) { process.kill(pid, 0); if (Date.now() - fs.statSync(f).mtimeMs < 4 * 3600000) return false; } } catch { /* free */ } fs.writeFileSync(f, String(process.pid)); process.on('exit', () => { try { fs.unlinkSync(f); } catch { /* gone */ } }); return true; }
module.exports = { HOME, LOGS, ist, logger, config, listening, lock };
