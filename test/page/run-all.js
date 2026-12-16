'use strict';
// Runs every page test (a real browser DOM via jsdom) against dist/index.html.
// Fails on a script error in the page, a crash, or a missing expected result.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const EXPECT = {
  'clients-and-workbook.js': [/renamed\s+Acme Dental/i],
  'cloud-settings.js': [/v2 client upgraded\s+own \/ connect \/ ad/, /shared \+ Cloud Sync\s+Ready/, /Cloud columns filled: 2 users found/, /has 09b\s+true/, /hybrid \+ Cloud Sync\s+1 error/, /no tenant fields hidden\s+tenantDomain=true syncTool=true cloudDomains=true cloudMatch=true/],
  'guided-setup-and-standards.js': [/derived\s+LKV LKV ad\.lakeviewdental\.com 023-LKV-DC01 192\.168\.23\.10 192\.168\.23\.1 192\.168\.23\.100-192\.168\.23\.200 LKV-LAN/, /after reset\s+21:00 \| drift 0/, /step 2 derived\s+BRK-DC01 10\.20\.30\.10/, /zip enabled\s+true/, /bad import\s+This file is not a group standard/],
  'open-office-project.js': [/Its group standard Test group is now in this browser/, /Matches the standard/, /new: New client from the group standard Test group/],
  'downloads-standalone-and-hosted.js': [/== file: 7 downloads/, /== hosted: 7 downloads/, /AD-Scripts-Client\.zip\s+\d+ bytes, 16 files/],
};
let failed = 0;
for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.js') && x !== 'run-all.js').sort()) {
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', timeout: 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const problems = [];
  if (r.status !== 0) problems.push('exit code ' + r.status);
  for (const line of out.split('\n')) if (/errors/i.test(line) && /\[\s*"/.test(line)) problems.push('page error: ' + line.trim());
  for (const re of EXPECT[f] || []) if (!re.test(out)) problems.push('missing: ' + re);
  if (problems.length) { failed++; console.log('not ok - ' + f + '\n  ' + problems.join('\n  ') + '\n--- output ---\n' + out); }
  else console.log('ok - ' + f);
}
if (failed) { console.log(failed + ' page test(s) failed'); process.exit(1); }
console.log('all page tests passed');
