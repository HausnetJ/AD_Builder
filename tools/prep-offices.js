// Builds one folder of builder-ready CSVs per office from the LMS and Workvivo user lists.
// Usage: node tools/prep-offices.js <lms.xlsx> <workvivo.xlsx> <outDir>
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('../src/adgen.js');

// Options (all optional, for any group of offices that shares one Microsoft 365 tenant):
//   --group-domain <domain>   offices whose main email domain is this get <code>.ad.<domain> as their AD domain
//   --tenant-id <guid>        the shared tenant's ID       --tenant-mode shared|own|none (default: shared with --group-domain, else own)
//   --sync cloudSync|connect|none (default: cloudSync for a shared tenant)   --match soft|hard|none
//   --overrides <overrides.json>   RMM organisation-name fixes (see ORG_TO_OFFICE below)
//   --tenant-domains <tenant-domains.csv>   --tenant-users <tenant-users.csv>   (from m365/Export-M365Tenant.ps1)
const argv = process.argv.slice(2);
const opt = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
  else positional.push(argv[i]);
}
const [lmsFile, wvFile, outDir, devicesFile] = positional;
const groupDomainName = (opt['group-domain'] || '').toLowerCase();
const tenantMode = opt['tenant-mode'] || (groupDomainName ? 'shared' : 'own');
const tenantCloud = {
  tenantMode, tenantId: opt['tenant-id'] || '', tenantDomain: groupDomainName,
  syncTool: opt.sync || (tenantMode === 'shared' ? 'cloudSync' : tenantMode === 'none' ? 'none' : 'connect'),
  cloudMatch: opt.match || (tenantMode === 'none' ? 'none' : 'soft'),
  cloudDomains: opt['tenant-domains'] ? G.cloudDomainsFromTenantCsv(fs.readFileSync(opt['tenant-domains'], 'utf8').replace(/^\uFEFF/, '')) : '',
};
const standardName = opt['standard-name'] || 'Group standard';
// Group settings every office shares (the per-office names and addresses come from the standard's patterns)
const GROUP_SETTINGS = Object.assign({
  prefixLength: 24, dhcpEnabled: true, sharesRoot: 'D:\\Shares', localAdminGroup: 'GG_PC_LocalAdmins',
  planLock: true, lapsEnabled: true, backupEnabled: true, backupTarget: 'F:', backupTime: '21:00', vssTimes: '07:00, 12:00',
  passwordMode: 'shared', profileTool: 'manual', userData: 'none', pesterEnabled: true,
  patDomain: 'ad.{emailDomain}', patDomainGroup: '{code}.ad.{tenantDomain}', patNetbios: '{CODE}', patRootOu: '{CODE}',
  patServer: '{site}-{CODE}-DC01', patServer2: '{site}-{CODE}-DC02', patScope: '{CODE}-LAN',
  hostGateway: 1, hostDc: 10, hostDc2: 11, hostDhcpStart: 100, hostDhcpEnd: 200,
}, null);
let standard = null;   // made from the first office's templates (they are the same for every office)
function groupStandard(templates) {
  if (standard) return standard;
  const file = path.join(outDir, safeFolder(standardName) + '.adgen-standard.json');
  let prev = null;
  try { prev = G.parseStandard(fs.readFileSync(file, 'utf8')); } catch (e) { /* first run */ }
  const settings = Object.assign(G.defaultSettings(), GROUP_SETTINGS, tenantCloud);
  const made = G.makeStandard(standardName, { settings, csv: templates }, prev);
  if (!prev) made.id = 'std-' + require('crypto').createHash('sha1').update(standardName.toLowerCase()).digest('hex').slice(0, 12);
  const same = prev && JSON.stringify(prev.settings) === JSON.stringify(made.settings) && JSON.stringify(prev.csv) === JSON.stringify(made.csv);
  standard = same ? prev : made;
  fs.writeFileSync(file, JSON.stringify(standard, null, 2));
  return standard;
}
const tenantUsersCsv = opt['tenant-users'] ? fs.readFileSync(opt['tenant-users'], 'utf8').replace(/^\uFEFF/, '') : '';
const SKIP_TEAMS = ['No Primary Team'];
const DEPTS = ['General Staff', 'Managers', 'Hygienists', 'Accounting', 'HR', 'Doctors', 'Administrative', 'IT'];
const DEFAULT_DEPT = 'General Staff';
const grp = (d) => 'GG_' + d.replace(/[^A-Za-z0-9]+/g, '_');
// Starter shares (edit per office): name, drive, roles with read/write, roles with read only
const SHARES = [
  ['Company', 'S:', DEPTS, []],
  ['Admin', 'T:', ['Managers', 'Administrative', 'Accounting', 'HR'], ['Doctors']],
  ['Accounting', 'U:', ['Accounting'], ['Managers']],
  ['HR', 'V:', ['HR'], ['Managers']],
  ['IT', 'X:', ['IT'], []],
];

async function rowsOf(file) {
  const sheets = await G.readXlsx(fs.readFileSync(file));
  const [head, ...rest] = sheets[0].rows;
  return rest.filter((r) => r.some((v) => String(v).trim())).map((r) => Object.fromEntries(head.map((h, i) => [String(h).trim(), String(r[i] || '').trim()])));
}
const csv = (headers, rows) => G.csvBytes(G.toCsv(headers, rows, { raw: true }));
const safeFolder = (s) => s.replace(/&/g, 'and').replace(/['’`]/g, '').replace(/[^A-Za-z0-9 ._()-]/g, ' ').replace(/\s+/g, ' ').trim();
const ouName = (s) => s.replace(/['’`]/g, '').replace(/[^A-Za-z0-9 _&.-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);
// 3-letter site codes from the office name (initials of the words that aren't generic), unique across offices
const GENERIC = new Set(['dental', 'dentistry', 'dentist', 'dentists', 'clinic', 'centre', 'center', 'group', 'family', 'care', 'health', 'the', 'and', 'at', 'in', 'of', 'dr', 'studio', 'oral', 'specialty', 'implant', 'implants', 'wellness', 'office']);
function codeCandidates(name) {
  const words = name.replace(/&/g, ' ').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const sig = words.filter((w) => !GENERIC.has(w.toLowerCase()));
  const use = sig.length ? sig : words;
  const letters = use.join('').toUpperCase();
  const out = [];
  if (use.length >= 3) out.push(use.slice(0, 3).map((w) => w[0]).join('').toUpperCase());
  if (use.length === 2) { out.push((use[0][0] + use[1].slice(0, 2)).toUpperCase(), (use[0].slice(0, 2) + use[1][0]).toUpperCase()); }
  out.push(letters.slice(0, 3));
  const w0 = use[0].toUpperCase();
  for (let i = 1; i < w0.length; i++) for (let j = i + 1; j < w0.length; j++) out.push(w0[0] + w0[i] + w0[j]);
  for (let i = 0; i < letters.length; i++) out.push(letters[0] + letters[1] + letters[i]);
  const all = words.join('').toUpperCase();   // fallback: every word, generic ones too
  for (let i = 1; i < all.length; i++) for (let j = i + 1; j < all.length; j++) out.push(all[0] + all[i] + all[j]);
  return out.filter((c) => /^[A-Z][A-Z0-9]{2}$/.test(c));
}
const cleanText = (s) => String(s || '').replace(/["`$]/g, '').replace(/\s+/g, ' ').trim();

(async () => {
  const lms = await rowsOf(lmsFile);
  const wv = await rowsOf(wvFile);
  const people = new Map();   // key: email lower
  for (const r of wv) {
    const email = r['Email'];
    if (!email) continue;
    people.set(email.toLowerCase(), { name: r['Full Name'], email, team: r['Primary Team'], sources: ['Workvivo'], activated: r['Workvivo Activated'] });
  }
  for (const r of lms) {
    const email = r['Login Username'];
    if (!email) continue;
    const k = email.toLowerCase();
    const p = people.get(k);
    if (p) {
      p.sources.push('LMS');
      if (/[A-Z]/.test(email) && !/[A-Z]/.test(p.email)) p.email = email;   // keep the capitalised spelling
      if (r['Primary Team'] && r['Primary Team'] !== p.team) p.teamNote = 'LMS list has team ' + r['Primary Team'];
    } else people.set(k, { name: r['Full Name'], email, team: r['Primary Team'], sources: ['LMS'] });
  }

  const byTeam = new Map();
  const review = [];
  for (const p of people.values()) {
    if (!p.team || SKIP_TEAMS.includes(p.team)) { review.push({ Office: p.team || '(none)', Name: p.name, Email: p.email, Issue: 'No primary team: not placed in any office' }); continue; }
    if (!byTeam.has(p.team)) byTeam.set(p.team, []);
    byTeam.get(p.team).push(p);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const summary = [];
  const teams = Array.from(byTeam.keys()).sort((a, b) => a.localeCompare(b));
  // ---- Ninja devices: map organisations to offices, take their existing site number and code
  const ninja = devicesFile ? loadNinja(devicesFile, teams) : { byOffice: {}, site: {} };
  const codes = {}, usedCodes = new Set();
  for (const team of teams) if (ninja.site[team]) { codes[team] = ninja.site[team].code; usedCodes.add(codes[team]); }
  for (const team of teams) {
    if (codes[team]) continue;
    const c = codeCandidates(team).find((x) => !usedCodes.has(x)) || ('O' + String(usedCodes.size).padStart(2, '0'));
    codes[team] = c; usedCodes.add(c);
  }
  let officeNo = 10;
  for (const team of teams) {
    const list = byTeam.get(team).sort((a, b) => a.name.localeCompare(b.name));
    const folder = safeFolder(team);
    const dir = path.join(outDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    const code = codes[team];
    const site = ninja.site[team] || null;
    const x = officeNo++;
    const dev = ninja.byOffice[team] || null;
    const realNet = dev && dev.subnet && /^192\.168\.\d+\.$/.test(dev.subnet) ? dev.subnet : null;
    const net = realNet || '192.168.' + x + '.';
    const prefix = site ? site.number + '-' + code + '-' : code + '-';
    // Main email domain for this office = UPN suffix
    const domCount = {};
    for (const p of list) { const d = p.email.split('@')[1].toLowerCase(); domCount[d] = (domCount[d] || 0) + 1; }
    const domains = Object.entries(domCount).sort((a, b) => b[1] - a[1]);
    const mainDomain = domains[0][0];

    const samSeen = {}, displaySeen = {};
    const users = [];
    for (const p of list) {
      const notes = [];
      let name = cleanText(p.name);
      const parts = name.replace(/^(dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i, '').split(' ').filter(Boolean);
      const local = p.email.split('@')[0];
      let first = parts[0] || '', last = parts.slice(1).join(' ');
      if (!last) {   // one-word name: fall back to the email's first.last
        const lp = local.split(/[._]/).filter(Boolean);
        first = first || cap(lp[0] || '');
        last = lp.length > 1 ? cap(lp.slice(1).join(' ')) : '';
        notes.push('Only one name in the list; check first/last name');
      }
      let sam = local.toLowerCase().replace(/[^a-z0-9._-]/g, '');
      if (sam.length > 20) { sam = sam.slice(0, 20).replace(/[.\-_]+$/, ''); notes.push('Username shortened to 20 characters'); }
      let base = sam, n = 2;
      while (samSeen[sam]) { const suffix = String(n++); sam = base.slice(0, 20 - suffix.length).replace(/[.\-_]+$/, '') + suffix; }
      if (sam !== base) notes.push('Username made unique: ' + sam);
      samSeen[sam] = 1;
      let display = name || (first + ' ' + last).trim();
      if (displaySeen[display.toLowerCase()]) { display = display + ' (' + sam + ')'; notes.push('Same name as another person in this office: possibly one person with two emails, keep one account'); }
      displaySeen[display.toLowerCase()] = 1;
      if (p.email.split('@')[1].toLowerCase() !== mainDomain) notes.push('Email domain differs from the office (' + mainDomain + ')');
      if (p.sources.length === 1 && p.sources[0] === 'LMS') notes.push('Only on the LMS list (Oct 26): confirm still employed');
      if (p.teamNote) notes.push(p.teamNote);
      notes.push('Role to confirm');
      users.push({
        'First name': first, 'Last name': last, 'Display name': display, 'Username (sAMAccountName)': sam,
        'UPN / Email': p.email, 'Department': DEFAULT_DEPT, 'Job title': '', 'Role': DEFAULT_DEPT, 'Manager': '', 'Primary PC': '',
        'Existing M365 account?': '', 'Notes': notes.join('; '),
      });
      for (const nt of notes) if (nt !== 'Role to confirm') review.push({ Office: team, Name: p.name, Email: p.email, Issue: nt });
    }

    const tpl = (t) => G.TEMPLATES[t].map((c) => c[0]);
    const deptRows = DEPTS.map((d) => ({ 'Department': d, 'Dept manager': '', 'OU path': '', 'Dept security group': '', 'Dept share': '', 'Drive letter': '', 'Notes': '' }));
    const roleRows = DEPTS.map((d) => ({
      'Role': d, 'Department': d, 'Role group (Global)': grp(d),
      'Shares - Read/Write': SHARES.filter((s) => s[2].includes(d)).map((s) => s[0]).join(', '),
      'Shares - Read only': SHARES.filter((s) => s[3].includes(d)).map((s) => s[0]).join(', '),
      'Apps needed': '', 'Local admin?': d === 'IT' ? 'Yes' : 'No', 'Notes': 'Starter access; adjust per office',
    }));
    const shareRows = SHARES.map(([n, drive]) => ({
      'Share name': n, 'Server path': '', 'UNC path': '', 'Drive letter': drive, 'Owner dept': n === 'Company' ? 'General Staff' : (n === 'Admin' ? 'Managers' : n),
      'RW group (Domain Local)': 'DL_' + n + '_RW', 'RO group (Domain Local)': 'DL_' + n + '_RO', 'Current source location': '', 'Data size (GB)': '', 'Access-based enum?': 'Yes', 'Notes': 'Starter share; add the current location before copying data',
    }));
    const userHeaders = tpl('users');
    const files = {
      'Users.csv': G.toCsv(userHeaders, users, { raw: true }),
      'Departments.csv': G.toCsv(tpl('departments'), deptRows, { raw: true }),
      'Roles-and-Groups.csv': G.toCsv(tpl('roles'), roleRows, { raw: true }),
      'File-Shares.csv': G.toCsv(tpl('shares'), shareRows, { raw: true }),
      'PCs.csv': G.toCsv(tpl('pcs'), dev ? pcRows(dev.pcs, prefix, review, team) : [], { raw: true }),
    };
    if (dev) {
      files['_Servers-Now.csv'] = G.toCsv(['Name', 'OS', 'Model', 'Serial', 'IPv4', 'Current domain', 'Last online', 'Warranty end', 'Notes'], dev.servers, { raw: true });
      if (dev.other.length) files['_Devices-Not-Joined.csv'] = G.toCsv(['Name', 'Type', 'OS', 'Last online', 'Reason'], dev.other, { raw: true });
    }
    if (tenantUsersCsv) files['Users.csv'] = G.mergeTenantUsers(files['Users.csv'], tenantUsersCsv).csv;
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), G.csvBytes(text));
    if (dev && dev.inUse10) review.push({ Office: team, Name: dev.inUse10, Email: '', Issue: 'Planned server IP ' + net + '10 is used by ' + dev.inUse10 + ' now' });
    if (dev && dev.domains.length) review.push({ Office: team, Name: '', Email: '', Issue: 'Already on a domain: ' + dev.domains.join(', ') + '. PCs must leave that domain before 08-Join-Client (decide: rebuild or reuse it)' });

    // Settings: office name and email domain filled in; network values are placeholders to replace
    // ---- Dental standard: only name, code, domain and subnet differ per office
    const groupDomain = !!groupDomainName && mainDomain === groupDomainName;
    const std = groupStandard({ departments: files['Departments.csv'], roles: files['Roles-and-Groups.csv'], shares: files['File-Shares.csv'], serviceAccounts: '' });
    const applied = G.applyStandard(std, { clientName: team, officeCode: code, officeSite: site ? site.number : '', upnSuffix: mainDomain, officeSubnet: net + '0' },
      { users: files['Users.csv'], pcs: files['PCs.csv'], printers: '' });
    const s = applied.settings;
    const project = { version: 4, settings: s, csv: applied.csv, standard: std };
    fs.writeFileSync(path.join(dir, 'ad-project-' + folder.replace(/\s+/g, '-') + '.json'), JSON.stringify(project, null, 2));

    // Check with the builder's own rules
    const data = {};
    for (const [t, f] of [['users', 'Users.csv'], ['departments', 'Departments.csv'], ['roles', 'Roles-and-Groups.csv'], ['shares', 'File-Shares.csv'], ['pcs', 'PCs.csv']]) data[t] = G.mapTab(t, files[f]).rows;
    const issues = G.validateSettings(s).concat(G.buildModel(s, data).issues);
    // A shared tenant with no ID yet is one decision for the whole group, not an error per office
    const errs = issues.filter((i) => i.level === 'error' && !(!tenantCloud.tenantId && /needs its tenant ID/.test(i.msg)));
    for (const e of errs) review.push({ Office: team, Name: '', Email: '', Issue: 'Builder error: ' + e.msg + (e.row ? ' (' + e.tab + ' row ' + e.row + ')' : '') });
    summary.push({
      'Office': team, 'Folder': folder, 'People': list.length, 'Email domain': mainDomain,
      'Other domains': domains.slice(1).map(([d, c]) => d + ' (' + c + ')').join(', '),
      'Only on LMS list': list.filter((p) => p.sources.length === 1 && p.sources[0] === 'LMS').length,
      'Only on Workvivo list': list.filter((p) => p.sources.length === 1 && p.sources[0] === 'Workvivo').length,
      'Builder errors': errs.length, 'Builder warnings': issues.length - errs.length,
      'Ninja organisation': dev ? dev.org : '', 'Site number': site ? site.number : '', 'City code': site ? site.city : '',
      'PCs': dev ? dev.pcs.length : '', 'Servers now': dev ? dev.servers.map((x) => x.Name).join(', ') : '',
      'Current domain(s)': dev ? dev.domains.join(', ') : '', 'Workgroup PCs': dev ? dev.workgroupPcs : '',
      'Site code': code, 'AD domain (proposed)': s.domainFqdn, 'NetBIOS': s.netbios, 'Server': s.dcName,
      'Subnet': net + '0/24', 'Subnet from': realNet ? 'Ninja (current network)' : 'proposal', 'Gateway': s.gateway, 'Server IP': s.dcIp, 'DHCP range': s.dhcpStart + ' - ' + s.dhcpEnd,
      'To check': [groupDomain ? 'Uses the group domain ' + groupDomainName + ': set the office web domain if it has one' : '', realNet ? 'Gateway assumed .1' : 'Subnet is a proposal: change to the office network', !dev ? 'Not in Ninja: no device list' : '', !site ? 'Site code generated (no Ninja code)' : '', dev && dev.domains.length ? 'Already on a domain' : '', tenantMode !== 'none' && !tenantCloud.tenantId ? 'Tenant ID to fill in' : ''].filter(Boolean).join('; '),
    });
  }
  fs.writeFileSync(path.join(outDir, '_Offices-Summary.csv'), G.csvBytes(G.toCsv(Object.keys(summary[0]), summary)));
  fs.writeFileSync(path.join(outDir, '_Review-List.csv'), G.csvBytes(G.toCsv(['Office', 'Name', 'Email', 'Issue'], review)));
  const tot = summary.reduce((a, x) => a + x.People, 0);
  console.log(JSON.stringify({ offices: summary.length, people: tot, review: review.length, errors: summary.reduce((a, x) => a + x['Builder errors'], 0), warnings: summary.reduce((a, x) => a + x['Builder warnings'], 0) }));
  const kinds = {};
  for (const r of review) { const k = r.Issue.replace(/\(.*\)|: .*$/, '').trim(); kinds[k] = (kinds[k] || 0) + 1; }
  console.log(kinds);
})().catch((e) => { console.error(e); process.exit(1); });

function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

// ---------------- Ninja device list ----------------
// Client-specific fixes for RMM organisation names, kept OUT of this repo: --overrides overrides.json
//   { "orgToOffice": { "<RMM organisation>": "<office / team name>" }, "skipOrgs": ["<RMM organisation to ignore>"] }
const OVERRIDES = opt.overrides ? JSON.parse(fs.readFileSync(opt.overrides, 'utf8').replace(/^\uFEFF/, '')) : {};
const ORG_TO_OFFICE = OVERRIDES.orgToOffice || {};
const SKIP_ORGS = OVERRIDES.skipOrgs || [];
function loadNinja(file, teams) {
  const { rows } = G.parseCSV(fs.readFileSync(file, 'utf8'));
  const GEN = new Set(['dental', 'dentistry', 'clinic', 'centre', 'center', 'group', 'family', 'care', 'the', 'and', 'dr', 'health', 'studio', 'orthodontics', 'oral', 'implant', 'implants']);
  const toks = (x) => new Set(x.toLowerCase().replace(/\(.*?\)/g, '').replace(/&/g, ' ').match(/[a-z0-9]+/g).filter((t) => !GEN.has(t)));
  const orgs = Array.from(new Set(rows.map((r) => r['Organization'])));
  const map = {}, site = {};
  for (const o of orgs) {
    if (SKIP_ORGS.includes(o)) continue;
    const m = /\((\d{3})-([A-Z]{3})-([A-Z]{3})\)/.exec(o);
    let office = ORG_TO_OFFICE[o];
    if (!office && m) {
      const ot = toks(o);
      let best = null, bestJ = 0;
      const bare = o.replace(/\(.*?\)/g, '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
      for (const t of teams) {
        const tt = toks(t); const inter = [...ot].filter((x) => tt.has(x)).length; let j = inter / new Set([...ot, ...tt]).size;
        if (t.replace(/[^A-Za-z0-9]/g, '').toLowerCase() === bare) j += 1;   // exact name wins ties
        if (j > bestJ) { bestJ = j; best = t; }
      }
      if (bestJ >= 0.5) office = best;
    }
    if (!office || !teams.includes(office)) { if (m) console.error('Ninja organisation with a site code not matched to an office: ' + o); continue; }
    if (Object.values(map).includes(office)) console.error('Two Ninja organisations map to ' + office + ': ' + o);
    map[o] = office;
    if (m) site[office] = { number: m[1], code: m[2], city: m[3] };
  }
  const byOffice = {};
  const now = Date.parse('2026-12-15T12:00:00Z');
  for (const r of rows) {
    const office = map[r['Organization']];
    if (!office) continue;
    const d = byOffice[office] || (byOffice[office] = { org: r['Organization'], pcs: [], servers: [], other: [], ips: {}, domains: new Set(), workgroupPcs: 0, names: {} });
    const role = r['Device Role'] || '';
    const name = (r['System Name'] || r['Display Name'] || '').toUpperCase();
    const os = r['OS Name'] || '';
    const lastOnline = (r['Last Online'] || '').slice(0, 10);
    const days = r['Last Online'] ? Math.round((now - Date.parse(r['Last Online'])) / 86400000) : null;
    const ipv4 = (r['IPv4 Addresses'] || '').split(',').map((x) => x.trim()).filter((x) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))\./.test(x));
    const domain = (r['Domain'] || '').trim();
    const isWg = !domain || /^workgroup\d*$/i.test(domain) || /workgroup/i.test(domain);
    if (/Windows (Desktop|Laptop)/.test(role) && d.names[name]) {
      const prev = d.names[name];
      if (lastOnline > prev.lastOnline) { Object.assign(prev, { os, lastLogin: r['Last Login'] || '', lastOnline, days, domain, isWg, role }); }
      prev.dupes = (prev.dupes || 1) + 1;
      continue;
    }
    if (/Windows (Desktop|Laptop)/.test(role)) {
      for (const ip of ipv4) { const n = ip.replace(/\d+$/, ''); d.ips[n] = (d.ips[n] || 0) + 1; }
      if (!isWg) d.domains.add(domain.toUpperCase()); else d.workgroupPcs++;
      d.pcs.push(d.names[name] = { name, role, os, lastLogin: r['Last Login'] || '', lastOnline, days, domain, isWg, ipv4: ipv4.join(' '), model: [r['Device Make'], r['Device Model']].filter(Boolean).join(' '), serial: r['Serial Number'] || '' });
    } else if (/Windows Server/.test(role)) {
      if (!isWg) d.domains.add(domain.toUpperCase());
      d.servers.push({ 'Name': name, 'OS': os.replace(/^Microsoft /, ''), 'Model': [r['Device Make'], r['Device Model']].filter(Boolean).join(' '), 'Serial': r['Serial Number'] || '', 'IPv4': ipv4.join(' '), 'Current domain': domain, 'Last online': lastOnline, 'Warranty end': (r['Warranty End Date'] || '').slice(0, 10), 'Notes': /2012|2016/.test(os) ? 'Too old for these scripts (need 2019+)' : '' });
    } else {
      d.other.push({ 'Name': name, 'Type': role, 'OS': os, 'Last online': lastOnline, 'Reason': /Mac/.test(role) ? 'Mac: join by hand or leave off the domain' : 'Not a Windows PC' });
    }
  }
  for (const d of Object.values(byOffice)) {
    const top = Object.entries(d.ips).sort((a, b) => b[1] - a[1])[0];
    d.subnet = top ? top[0] : null;
    d.domains = Array.from(d.domains).sort();
    const tenUser = [...d.pcs.map((p) => ({ n: p.name, ip: p.ipv4 })), ...d.servers.map((x) => ({ n: x.Name, ip: x.IPv4 }))].find((x) => d.subnet && x.ip.split(' ').includes(d.subnet + '10'));
    d.inUse10 = tenUser ? tenUser.n : null;
  }
  return { byOffice, site };
}

// New PC names: <site number>-<code>-<function><nn>, e.g. 030-MAX-OP01. Names already in that form are kept.
const FUNCS = [
  [/\bOP|OPERATORY|^OP|-OP/, 'OP'], [/REC|RECEPTION|FRONT|STANDUP|^FD|-FD|ADMIN/, 'REC'], [/DOC|DR-|DR\d|DOCTOR|DENTIST/, 'DOC'],
  [/MANAGER|MGR|-OM\b|OFFICE/, 'MGR'], [/HYG/, 'HYG'], [/ASST|ASSIST/, 'AST'], [/XRAY|X-RAY|PAN|CBCT|IMAG|CADCAM|SCAN|CEREC|MEDIA|SENSOR/, 'IMG'],
  [/RCU|REMOTE/, 'RCU'], [/LAB/, 'LAB'], [/STERI/, 'STR'], [/CONSULT/, 'CON'],
];
function pcRows(pcs, prefix, review, team) {
  const used = new Set();
  const rows = [];
  const sorted = pcs.slice().sort((a, b) => a.name.localeCompare(b.name));
  // keep names already in the standard form first, so they are not taken by others
  for (const p of sorted) if (p.name.startsWith(prefix) && p.name.length <= 15 && /-[A-Z]+\d{2}$/.test(p.name)) { p.newName = p.name; used.add(p.name); }
  for (const p of sorted) {
    if (p.newName) continue;
    const rest = p.name.replace(/^\d{3}-[A-Z]{3}-/, '').replace(/^[A-Z]{2,4}-(?=.)/, '');
    let func = /Laptop/.test(p.role) ? 'LT' : 'WS';
    if (func !== 'LT') for (const [re, f] of FUNCS) if (re.test('-' + rest)) { func = f; break; }
    const dm = /(\d+)\D*$/.exec(rest);
    let n = dm ? Number(dm[1]) % 100 : 0;
    if (!n || used.has(prefix + func + String(n).padStart(2, '0'))) { n = 1; while (used.has(prefix + func + String(n).padStart(2, '0'))) n++; }
    p.newName = prefix + func + String(n).padStart(2, '0');
    used.add(p.newName);
  }
  for (const p of sorted) {
    const login = p.lastLogin;
    const [who, user] = login.includes('\\') ? login.split('\\') : ['', login];
    let local = '', loginNote = '';
    if (who && who.toUpperCase() === p.name) local = user;
    else if (/^azuread$/i.test(who)) loginNote = 'signs in with Entra ID (' + user + ')';
    else if (who) loginNote = 'last sign-in ' + login;
    const edition = p.os.replace(/^Microsoft /, '').replace(/ Edition$/, '');
    const home = /Home/i.test(edition);
    const notes = [p.role.replace('Windows ', ''), p.model, p.serial ? 'SN ' + p.serial : '', p.ipv4, p.isWg ? 'workgroup now' : 'now on domain ' + p.domain, loginNote, p.days !== null && p.days > 30 ? 'offline ' + p.days + ' days' : ''].filter(Boolean);
    rows.push({
      'Current PC name': p.name, 'New PC name': p.newName, 'Assigned user': '', 'Windows edition': edition, 'Local username': local,
      'Pro/Enterprise?': home ? 'FALSE' : 'TRUE', 'Local admin pwd known?': 'FALSE', 'BitLocker key saved?': 'FALSE', 'Profile backed up?': 'FALSE',
      'Domain joined?': 'FALSE', 'Profile migrated?': 'FALSE', 'User verified?': 'FALSE', 'Notes': notes.join(' | '),
    });
    if (home) review.push({ Office: team, Name: p.name, Email: '', Issue: 'Windows Home: upgrade to Pro before joining' });
    if (p.days !== null && p.days > 30) review.push({ Office: team, Name: p.name, Email: '', Issue: 'Offline ' + p.days + ' days: still in use?' });
    if (p.dupes) review.push({ Office: team, Name: p.name, Email: '', Issue: 'Listed ' + p.dupes + ' times in Ninja (kept the most recent): remove the stale entries' });
    if (p.name.length > 15) review.push({ Office: team, Name: p.name, Email: '', Issue: 'Current name longer than 15 characters' });
  }
  return rows;
}
