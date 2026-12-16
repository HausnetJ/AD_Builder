const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'index.html'), 'utf8');
function unzipNames(buf) {   // read the central directory
  const names = []; let i = buf.length - 22;
  while (i > 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  let p = buf.readUInt32LE(i + 16); const n = buf.readUInt16LE(i + 10);
  for (let k = 0; k < n; k++) { const ln = buf.readUInt16LE(p + 28), ex = buf.readUInt16LE(p + 30), cm = buf.readUInt16LE(p + 32); names.push(buf.slice(p + 46, p + 46 + ln).toString()); p += 46 + ln + ex + cm; }
  return names;
}
async function run(mode) {
  const saved = [];
  const errors = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: mode === 'file' ? 'file:///C:/Users/me/Downloads/ad-builder.html' : 'https://example.test/',
    beforeParse(w) {
      w.TextEncoder = TextEncoder; w.addEventListener('error', (e) => errors.push(e.message));
      if (mode === 'hosted') w.claude = { use: async (cap) => ({ save: async ({ filename, data }) => { saved.push({ filename, data: Buffer.from(typeof data === 'string' ? data : data) }); } }) };
      else {
        const blobs = new Map(); let n = 0;
        w.URL.createObjectURL = (b) => { const u = 'blob:x/' + (++n); blobs.set(u, b); return u; };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = function () { const b = blobs.get(this.href); saved.push({ filename: this.download, blob: b }); };
      }
    } });
  const d = dom.window.document, $ = (id) => d.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms || 60));
  await wait();
  $('sampleBtn').click(); await wait();
  // save a standard so it can be exported
  $('stdName').value = 'Test group'; $('stdName').dispatchEvent(new dom.window.Event('input', { bubbles: true })); $('stdSave').click(); await wait();
  for (const id of ['zipBtn', 'tplBtn', 'dataCsvBtn', 'tplZipBtn', 'exportBtn', 'stdExport']) { $(id).click(); await wait(150); }
  // also the guided review step's download
  $('viewGuided').click(); await wait(); d.querySelector('#wzPills button[data-step="5"]').click(); await wait(); $('wzZip').click(); await wait(150);
  const bytes = (s) => s.data ? Promise.resolve(s.data) : new Promise((res) => { const r = new dom.window.FileReader(); r.onload = () => res(Buffer.from(r.result)); r.readAsArrayBuffer(s.blob); });
  console.log('== ' + mode + ': ' + saved.length + ' downloads, status: ' + $('status').textContent);
  for (const s of saved) {
    const b = await bytes(s);
    let info = b.length + ' bytes';
    if (s.filename === 'AD-Scripts-Client.zip') fs.writeFileSync(path.join(require('os').tmpdir(), 'standalone-' + mode + '.zip'), b);
    if (s.filename.endsWith('.zip')) { const names = unzipNames(b); info += ', ' + names.length + ' files: ' + names.map((x) => x.split('/').pop()).join(' '); }
    if (s.filename.endsWith('.json')) { const j = JSON.parse(b.toString()); info += ', keys ' + Object.keys(j).join(','); }
    if (s.filename.endsWith('.csv')) info += ', first line: ' + b.toString().replace(/^\uFEFF/, '').split(/\r?\n/)[0].slice(0, 60);
    console.log('  ' + s.filename.padEnd(42) + info);
  }
  console.log('  errors: ' + JSON.stringify(errors));
}
(async () => { await run('file'); await run('hosted'); })();
