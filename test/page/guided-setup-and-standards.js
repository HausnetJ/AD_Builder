const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'index.html'), 'utf8');
const errors = [];
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/',
  beforeParse(w) { w.TextEncoder = TextEncoder; w.addEventListener('error', (e) => errors.push(e.message)); } });
const d = dom.window.document;
const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
const $ = (id) => d.getElementById(id);
const setSel = (id, v) => { const el = $(id); el.value = v; fire(el, 'change'); };
const setTxt = (id, v) => { const el = $(id); el.value = v; fire(el, 'input'); };
const val = (k) => ($('set-' + k) || {}).value;
const fakeFile = (id, name, text) => { const el = $(id); Object.defineProperty(el, 'files', { configurable: true, value: [{ name, text: async () => text }] }); fire(el, 'change'); };
const out = (k, v) => console.log(k.padEnd(26), v);
const wait = () => new Promise((r) => setTimeout(r, 50));
const pills = () => Array.from(d.querySelectorAll('#wzPills button')).map((b) => b.textContent.trim()).join(' | ');
(async () => {
  await wait();
  d.getElementById('sampleBtn').click(); await wait();
  out('view at start', 'guided=' + $('viewGuided').getAttribute('aria-pressed') + ' all=' + $('viewAll').getAttribute('aria-pressed'));
  out('std info', $('stdInfo').textContent);
  // group settings on the sample client
  setSel('set-tenantMode', 'shared'); setTxt('set-tenantId', '11111111-2222-3333-4444-555555555555'); setTxt('set-tenantDomain', 'group.com');
  const laps = $('set-lapsEnabled'); laps.checked = true; fire(laps, 'input');
  // office inputs fill derived names and addresses
  setTxt('set-officeCode', 'LKV'); setTxt('set-officeSite', '023'); setTxt('set-upnSuffix', 'lakeviewdental.com'); setTxt('set-officeSubnet', '192.168.23.0');
  out('derived', [val('rootOu'), val('netbios'), val('domainFqdn'), val('dcName'), val('dcIp'), val('gateway'), val('dhcpStart') + '-' + val('dhcpEnd'), val('dhcpScopeName')].join(' '));
  // a typed value is kept when the inputs change again
  setTxt('set-domainFqdn', 'lakeview.local'); setTxt('set-officeSubnet', '192.168.24.0');
  out('typed domain kept', val('domainFqdn') + ' / dcIp now ' + val('dcIp'));
  setTxt('set-domainFqdn', 'ad.lakeviewdental.com');
  // save as group standard
  setTxt('stdName', 'Dental group'); $('stdSave').click(); await wait();
  out('status', $('status').textContent);
  out('std info', $('stdInfo').textContent);
  out('std list', Array.from(d.querySelectorAll('#stdSel option')).map((o) => o.textContent + (o.selected ? '*' : '')).join(', '));
  out('stored standards', Object.keys(JSON.parse(dom.window.localStorage.getItem('adgen.standards.v1'))).length);
  // drift: change a group setting
  setTxt('set-backupTime', '23:00');
  out('drift marked', d.querySelectorAll('#setForm .drift').length + ' field(s): ' + Array.from(d.querySelectorAll('#setForm .drift')).map((e) => e.dataset.w).join(','));
  out('std info', $('stdInfo').textContent);
  d.querySelector('#setForm [data-reset="backupTime"]').click(); await wait();
  out('after reset', val('backupTime') + ' | drift ' + d.querySelectorAll('#setForm .drift').length + ' | ' + $('stdInfo').textContent);
  // template drift
  const tabBtn = d.querySelector('#tabs button[data-t="shares"]'); tabBtn.click(); await wait();
  setTxt('csvIn', $('csvIn').value + '\nExtra,,,Z:,Accounts,DL_X_RW,DL_X_RO,,1,No,');
  out('tab drift', d.querySelector('#tabs button[data-t="shares"]').className + ' | ' + $('stdInfo').textContent);
  // new office from the standard: guided
  $('newClientBtn').click(); await wait();
  out('new client status', $('status').textContent.slice(0, 70));
  out('view', 'guided=' + $('viewGuided').getAttribute('aria-pressed'));
  out('pills', pills());
  setTxt('set-clientName', 'Brookside Dental'); setTxt('set-officeCode', 'BRK'); setTxt('set-upnSuffix', 'group.com');
  out('step 1 derived', [val('rootOu'), val('netbios'), val('domainFqdn')].join(' '));
  setTxt('set-officeCode', 'BAD CODE!');
  out('pills w/ error', pills());
  out('step issues', $('wzIssues').textContent.slice(0, 80));
  setTxt('set-officeCode', 'BRK');
  $('wzNext').click(); await wait();
  out('step 2 title', d.querySelector('#setForm h3').textContent);
  setTxt('set-officeSubnet', '10.20.30.0');
  out('step 2 derived', [val('dcName'), val('dcIp'), val('gateway'), val('dhcpStart')].join(' '));
  out('help shown', !!d.querySelector('#setForm .help'));
  $('wzNext').click(); await wait();
  out('step 3 tenant from std', val('tenantMode') + ' / ' + val('syncTool'));
  $('wzNext').click(); await wait();
  out('step 4 laps from std', $('set-lapsEnabled').checked);
  $('wzNext').click(); await wait();
  out('step 5 panel', $('wzPanel').textContent.replace(/\s+/g, ' ').slice(0, 160));
  // add users for this office
  d.querySelector('#tabs button[data-t="users"]').click(); await wait();
  setTxt('csvIn', 'First name,Last name,Display name,Username (sAMAccountName),UPN / Email,Department,Job title,Role,Manager,Primary PC,Existing M365 account?,Notes\nAmy,Lee,Amy Lee,amy.lee,amy.lee@group.com,Accounts,Hygienist,Accounts - Staff,,,No,');
  d.querySelector('#wzPills button[data-step="5"]').click(); await wait();
  out('step 6 panel', $('wzPanel').textContent.replace(/\s+/g, ' ').slice(0, 260));
  out('zip enabled', !$('wzZip').disabled);
  // switch views keeps the client
  $('viewAll').click(); await wait();
  out('all view client', val('clientName') + ' ' + val('dcName'));
  // a newer standard version from a file: first client shows it as outdated
  const std = JSON.parse(dom.window.localStorage.getItem('adgen.standards.v1'));
  const s1 = Object.values(std)[0];
  const v2 = Object.assign({}, s1, { version: s1.version + 1, settings: Object.assign({}, s1.settings, { backupTime: '22:00' }) });
  fakeFile('stdImport', 'Dental-group.adgen-standard.json', JSON.stringify(v2)); await wait();
  out('import status', $('status').textContent);
  setSel('clientSel', Array.from(d.querySelectorAll('#clientSel option')).find((o) => o.textContent === 'Client').value); await wait();
  out('first client info', $('stdInfo').textContent);
  out('apply button', $('stdApply').textContent + ' disabled=' + $('stdApply').disabled);
  $('stdApply').click(); await wait();
  out('after apply', val('backupTime') + ' ' + val('dcName') + ' | ' + $('stdInfo').textContent);
  fakeFile('stdImport', 'bad.json', '{"hello":1}'); await wait();
  out('bad import', $('status').textContent);
  // project file carries the standard into a fresh browser
  dom.window.localStorage.removeItem('adgen.standards.v1');
  const proj = { version: 4, settings: { clientName: 'Imported office', standardId: s1.id, standardVersion: 2, officeCode: 'IMP' }, csv: {}, standard: v2 };
  fakeFile('importFile', 'ad-project-Imported.json', JSON.stringify(proj)); await wait();
  out('project import', $('status').textContent);
  out('errors', JSON.stringify(errors));
})();
