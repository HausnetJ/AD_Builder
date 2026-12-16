const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'index.html'), 'utf8');
// An office project file as the prep tool writes it: made from a group standard, carrying the standard
const G = require('../../src/adgen.js');
const { SAMPLE_CSV } = require('../fixtures.js');
const std = G.makeStandard('Test group', { settings: Object.assign(G.defaultSettings(), { tenantMode: 'shared', syncTool: 'cloudSync', tenantDomain: 'group.com', lapsEnabled: true }), csv: SAMPLE_CSV });
const office = G.applyStandard(std, { clientName: 'Lakeview Dental', officeCode: 'LKV', officeSite: '023', upnSuffix: 'client.com', officeSubnet: '192.168.23.0' }, { users: SAMPLE_CSV.users, pcs: SAMPLE_CSV.pcs });
const proj = JSON.stringify({ version: 4, settings: office.settings, csv: office.csv, standard: std });
const errors = [];
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/', beforeParse(w) { w.TextEncoder = TextEncoder; w.addEventListener('error', (e) => errors.push(e.message)); } });
const d = dom.window.document, $ = (id) => d.getElementById(id);
setTimeout(async () => {
  const el = $('importFile'); Object.defineProperty(el, 'files', { value: [{ name: 'ad-project-Lakeview-Dental.json', text: async () => proj }] }); el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  console.log($('status').textContent); console.log($('stdInfo').textContent); console.log('check:', $('checkTitle').textContent);
  $('viewGuided').click(); await new Promise((r) => setTimeout(r, 30));
  console.log('pills:', Array.from(d.querySelectorAll('#wzPills button')).map((b) => b.textContent.trim()).join(' | '));
  $('newClientBtn').click(); await new Promise((r) => setTimeout(r, 30));
  console.log('new:', $('status').textContent.slice(0, 60), '| tenant', $('set-tenantMode') ? 'step1' : '', '| std', $('stdSel').selectedOptions[0].textContent);
  console.log('errors', JSON.stringify(errors));
}, 50);
