const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'index.html'), 'utf8');
const errors = [];
const runs = [
  { Script: '03-OUs', RunId: 'a', Mode: 'Execute', Status: 'Completed', Finished: '2026-12-15T10:00:00', Client: 'Client', Planned: 0, Done: 9, Skipped: 0, Warnings: 0, Computer: 'SRV01', PlanId: '2E9111B9' },
  { Script: '04-Groups', RunId: 'b', Mode: 'DryRun', Status: 'Completed', Finished: '2026-12-15T11:00:00', Client: 'Client', Planned: 20, Done: 0, Skipped: 0, Warnings: 0, Computer: 'SRV01', PlanId: '3F6575DD' },
  { Script: '05-Users', RunId: 'c', Mode: 'Execute', Status: 'PlanMismatch', Finished: '2026-12-15T12:00:00', Client: 'Client', Planned: 3, Done: 0, Skipped: 0, Warnings: 1, Computer: 'SRV01', Error: 'Plan ID X does not match' },
];
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/',
  beforeParse(w) { w.TextEncoder = TextEncoder; w.addEventListener('error', (e) => errors.push(e.message));
    // old v1 storage should migrate
    w.localStorage.setItem('adgen.project.v1', JSON.stringify({ settings: { clientName: 'Client' }, csv: {}, tab: 'users' })); } });
const d = dom.window.document;
const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
setTimeout(() => {
  const out = (k, v) => console.log(k.padEnd(18), v);
  out('errors', JSON.stringify(errors));
  out('clients', Array.from(d.querySelectorAll('#clientSel option')).map((o) => o.textContent).join(', '));
  // migrated v1 client is empty -> errors expected; load sample
  d.getElementById('sampleBtn').click();
  out('after sample', d.getElementById('checkTitle').textContent + ' | tabs: ' + Array.from(d.querySelectorAll('#tabs button')).map((b) => b.textContent).join(' / '));
  // switch on options
  for (const id of ['set-printersEnabled', 'set-serviceAccountsEnabled', 'set-backupEnabled', 'set-secondDcEnabled', 'set-signingEnabled']) { const el = d.getElementById(id); el.checked = true; fire(el, 'input'); }
  const ud = d.getElementById('set-userData'); ud.value = 'oneDriveKfm'; fire(ud, 'change');
  out('tenant field shown', !d.querySelector('[data-w="tenantId"]').hidden);
  out('check w/o tenant', d.getElementById('checkTitle').textContent);
  const tid = d.getElementById('set-tenantId'); tid.value = '11111111-2222-3333-4444-555555555555'; fire(tid, 'input');
  const pt = d.getElementById('set-profileTool'); pt.value = 'forensitCorporate'; fire(pt, 'change');
  const pm = d.getElementById('set-passwordMode'); pm.value = 'random'; fire(pm, 'change');
  out('check all on', d.getElementById('checkTitle').textContent);
  out('tabs', Array.from(d.querySelectorAll('#tabs button')).map((b) => b.textContent).join(' / '));
  out('steps', Array.from(d.querySelectorAll('#steps .n')).map((n) => n.textContent).join(' '));
  out('zip button', d.getElementById('zipBtn').textContent + ' disabled=' + d.getElementById('zipBtn').disabled);
  d.querySelector('#steps button[data-f="07b-Printers.ps1"]').click();
  out('07b needs', d.getElementById('needs').textContent.slice(0, 90));
  // new client
  d.getElementById('newClientBtn').click();
  out('clients now', Array.from(d.querySelectorAll('#clientSel option')).map((o) => o.textContent).join(', '));
  const cn = d.getElementById('set-clientName'); cn.value = 'Acme Dental'; fire(cn, 'input');
  out('renamed', Array.from(d.querySelectorAll('#clientSel option')).map((o) => o.textContent).join(', '));
  // switch back and inject runs
  const sel = d.getElementById('clientSel'); sel.value = Array.from(sel.options).find((o) => o.textContent === 'Client').value; fire(sel, 'change');
  const store = JSON.parse(dom.window.localStorage.getItem('adgen.clients.v2'));
  out('stored clients', Object.keys(store.clients).length);
  store.clients[store.current].runs = runs; dom.window.localStorage.setItem('adgen.clients.v2', JSON.stringify(store));
  // reload page with that storage
  const dom2 = new JSDOM(html, { runScripts: 'dangerously', url: 'https://example.test/', beforeParse(w) { w.TextEncoder = TextEncoder; w.addEventListener('error', (e) => errors.push(e.message)); w.localStorage.setItem('adgen.clients.v2', JSON.stringify(store)); } });
  setTimeout(() => {
    const d2 = dom2.window.document;
    out('progress title', d2.getElementById('progTitle').textContent + ' bar=' + d2.getElementById('progBar').style.width);
    out('run rows', Array.from(d2.querySelectorAll('#runTable tbody tr')).slice(2, 5).map((tr) => tr.textContent.replace(/\s+/g, ' ').slice(0, 70)).join(' || '));
    out('errors at end', JSON.stringify(errors));
  }, 300);
}, 300);
