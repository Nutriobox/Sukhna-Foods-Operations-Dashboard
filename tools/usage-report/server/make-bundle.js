'use strict';
/**
 * Puts together the folder that is copied to the server (C:\SukhnaUsageReport\app there):
 * the report program, an UNCHANGED copy of the dashboard's read-only PACT guard, package.json and the install script.
 * No secret goes in it: the keys are typed into C:\SukhnaUsageReport\secrets\report.env on the server only.
 *   node server/make-bundle.js <out folder>
 */
const fs = require('fs');
const path = require('path');
const here = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(here, 'dist-server'));
const files = [
  ['run.js', 'run.js'], ['pact-fetch.js', 'pact-fetch.js'], ['README.md', 'README.md'],
  ['server/package.json', 'package.json'], ['server/install-server.ps1', 'install-server.ps1'],
  ['server/config.server.example.json', 'config.example.json'], ['server/SERVER.md', 'SERVER.md'],
  ['../../pact-worker/lib/pact-web-guard.js', 'lib/pact-web-guard.js'],
];
for (const f of fs.readdirSync(path.join(here, 'lib'))) if (f.endsWith('.js')) files.push([`lib/${f}`, `lib/${f}`]);
fs.rmSync(out, { recursive: true, force: true });
for (const [from, to] of files) {
  const src = path.join(here, from), dst = path.join(out, to);
  if (!fs.existsSync(src)) throw new Error('missing ' + from);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
console.log(`bundle ready: ${out} (${files.length} files)`);
