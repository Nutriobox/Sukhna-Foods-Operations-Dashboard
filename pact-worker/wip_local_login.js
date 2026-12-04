#!/usr/bin/env node
// One-time PACT login for the local Chrome robot (owner 2026-12-04).
//   node --env-file=.env.local wip_local_login.js
// Opens Google Chrome with the robot's own profile (WIP_CHROME_PROFILE) at the PACT login page.
// The owner types the user name + password, ticks "Remember me" and logs in. When PACT's home
// page has loaded the window closes by itself; from then on the robot (wip_post.js) reuses this
// login. The robot never sees or types the password. Same write guard as the robot: nothing in
// PACT can be saved from this window.
const path = require('path');
const J = require('./lib/job-pmr');

async function main() {
  if (!process.env.WIP_CHROME_PROFILE) throw new Error('WIP_CHROME_PROFILE must be set (see .env.local)');
  const url = process.env.PACT_URL;
  if (!url) throw new Error('PACT_URL must be set (see .env.local)');
  const outDir = path.join(__dirname, 'run-output', 'login-' + new Date().toISOString().replace(/[:.]/g, '-'));
  const sess = await J.openSession({ outDir, trace: false, profile: 'wip-rfp' });
  try {
    const home = sess.page.waitForResponse((r) => /\/api\/Common\/GetRibbonViewWeb/i.test(r.url()) && r.status() === 200, { timeout: 10 * 60 * 1000 });
    await sess.page.goto(url.replace(/#.*$/, '').replace(/\/?$/, '/') + '#/login', { waitUntil: 'domcontentloaded' });
    console.log('Log in to PACT in the Chrome window (tick "Remember me"). Waiting up to 10 minutes...');
    await home;
    await sess.page.waitForTimeout(3000);
    console.log('Logged in. The robot will reuse this login. You can close this window.');
  } finally {
    await J.closeSession(sess);
  }
}

main().then(() => process.exit(0), (e) => { console.error(String(e && e.message || e)); process.exit(1); });
