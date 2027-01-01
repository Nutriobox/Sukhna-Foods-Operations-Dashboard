// Every 5 minutes and at sign-in: is the PACT to Tally connector running? If not, start it (without a window). Starts Tally only after sign-in or before
// the 4:00 AM run, never while somebody works or has closed it during the day. It posts nothing. It stops only a connector older than 1.7.0
// whose files were replaced (newer ones start again by themselves), and never within a minute after it worked for a voucher.
'use strict';
const { execFileSync, spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const { HOME, config, listening, lock, logger } = require('./lib'), log = logger('keeper'), TALLY = 'C:\\Program Files\\TallyPrime\\tally.exe';
const wait = ms => new Promise(r => setTimeout(r, ms)), has = exe => { try { return execFileSync('tasklist', ['/fi', 'imagename eq ' + exe, '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).toLowerCase().includes('"' + exe + '"'); } catch { return true; } };
(async () => {
  if (!lock('keeper')) return; const cfg = config();
  if (!/\btest\b/i.test(cfg.companyName || '') || cfg.writeMode !== 'test') { log('config.json is not set to a TEST company in test mode. Nothing is started.'); return; }
  if (!(await listening(Number(cfg.menuPort) || 5071))) {
    spawn('wscript.exe', ['//B', path.join(__dirname, 'hidden.vbs'), path.join(HOME, 'start-connector.bat')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    let up = false; for (let i = 0; i < 10 && !up; i++) { await wait(2000); up = await listening(Number(cfg.menuPort) || 5071); } log(up ? 'The connector was not running. Started.' : 'The connector was not running and could not be started. It is tried again in 5 minutes.');
  }
  else {
    const l = fs.existsSync(path.join(HOME, 'connector.log')) ? fs.readFileSync(path.join(HOME, 'connector.log'), 'utf8').trim().split(/\r?\n/) : [], first = l.filter(x => /PACT to Tally connector \d/.test(x)).pop() || '', ran = (/connector (\d+\.\d+)/.exec(first) || [])[1] || '';
    const disk = (/VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.join(HOME, 'connector.js'), 'utf8')) || [])[1] || '', work = l.filter(x => /  (import|reconcile) /.test(x)).pop(), calm = !work || Date.now() - Date.parse(work.slice(0, 24)) > 60000;
    if (/^1\.[0-6]$/.test(ran) && /^1\.(7|8|9|\d\d)/.test(disk) && calm) {
      const net = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true }), pid = (new RegExp('127\\.0\\.0\\.1:' + (Number(cfg.menuPort) || 5071) + '\\s+\\S+\\s+LISTENING\\s+(\\d+)').exec(net) || [])[1];
      const who = pid ? execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '").CommandLine'], { encoding: 'utf8', windowsHide: true }) : '';
      if (/connector\.js/.test(who) && /node/i.test(who)) { process.kill(Number(pid)); log('Connector ' + ran + ' was stopped so that ' + disk + ' starts. Its window starts it again in 15 seconds.'); }
    }
  }
  const t = new Date(Date.now() + 5.5 * 3600000), m = t.getUTCHours() * 60 + t.getUTCMinutes(), fresh = os.uptime() < 20 * 60 || process.argv.includes('--signin'), night = m >= 225 && m < 300;   // 3:45 to 5:00
  if ((fresh || night) && fs.existsSync(TALLY) && !has('tally.exe')) { spawn(TALLY, ['/LOAD:100000'], { cwd: path.dirname(TALLY), detached: true, stdio: 'ignore' }).unref(); log('TallyPrime was not running. Started with PACT Test Company (100000).'); }
})().catch(e => { log('Problem: ' + e.message); process.exitCode = 1; });
