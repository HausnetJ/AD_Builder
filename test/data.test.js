'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');

function loadSample() {
  const data = {};
  for (const tab of Object.keys(SAMPLE_CSV)) data[tab] = G.mapTab(tab, SAMPLE_CSV[tab]).rows;
  return data;
}
const errors = (issues) => issues.filter((i) => i.level === 'error');
const has = (issues, re) => issues.some((i) => re.test(i.msg));

// ---------- CSV ----------
test('csv: quotes, embedded commas, escaped quotes, CRLF, BOM, newline in field', () => {
  const t = '\uFEFFa,b,c\r\n1,"x, y","say ""hi"""\r\n2,"line1\nline2",z\r\n\r\n';
  const r = G.parseCSV(t);
  assert.deepEqual(r.headers, ['a', 'b', 'c']);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].b, 'x, y');
  assert.equal(r.rows[0].c, 'say "hi"');
  assert.equal(r.rows[1].b, 'line1\nline2');
});

test('csv: tab-separated paste (copied straight from a sheet) is accepted', () => {
  const r = G.parseCSV('a\tb\n1\t2\n');
  assert.deepEqual(r.headers, ['a', 'b']);
  assert.equal(r.rows[0].b, '2');
});

test('csv: fully blank rows are skipped', () => {
  const r = G.parseCSV('a,b\n1,2\n,\n3,4\n');
  assert.equal(r.rows.length, 2);
});

// ---------- tab mapping ----------
test('mapTab: tolerant header matching and source row numbers', () => {
  const r = G.mapTab('users', 'first name,LAST NAME,Username,UPN/Email,Department,Role\nA,B,a.b,a.b@x.com,Sales,R1\n');
  assert.equal(errors(r.issues).length, 0);
  assert.equal(r.rows[0].sam, 'a.b');
  assert.equal(r.rows[0].upn, 'a.b@x.com');
  assert.equal(r.rows[0]._row, 2);
});

test('mapTab: missing required column is an error', () => {
  const r = G.mapTab('users', 'First name,Last name\nA,B\n');
  assert.ok(has(r.issues, /Username/));
  assert.equal(errors(r.issues).length > 0, true);
});

// ---------- settings ----------
test('settings: defaults are valid', () => {
  assert.deepEqual(errors(G.validateSettings(G.defaultSettings())), []);
});

test('settings: bad values are caught', () => {
  const s = Object.assign(G.defaultSettings(), {
    domainFqdn: 'client', netbios: 'THISNAMEISTOOLONG1', dcIp: '192.168.1.300',
  });
  const iss = G.validateSettings(s);
  assert.ok(has(iss, /domain name/i));
  assert.ok(has(iss, /NetBIOS/));
  assert.ok(has(iss, /DC IP/));
});

test('settings: .local domain is a warning, not an error', () => {
  const iss = G.validateSettings(Object.assign(G.defaultSettings(), { domainFqdn: 'client.local', upnSuffix: 'client.com' }));
  assert.equal(errors(iss).length, 0);
  assert.ok(iss.some((i) => i.level === 'warn' && /\.local/.test(i.msg)));
});

test('settings: DC IP inside DHCP range, range outside subnet', () => {
  let iss = G.validateSettings(Object.assign(G.defaultSettings(), { dcIp: '192.168.1.150' }));
  assert.ok(has(iss, /inside the DHCP range/));
  iss = G.validateSettings(Object.assign(G.defaultSettings(), { dhcpEnd: '192.168.2.20' }));
  assert.ok(has(iss, /subnet/));
});

test('settings: DHCP checks skipped when DHCP is off', () => {
  const iss = G.validateSettings(Object.assign(G.defaultSettings(), { dhcpEnabled: false, dhcpStart: 'x' }));
  assert.equal(errors(iss).length, 0);
});

// ---------- model ----------
test('model: sample data builds with no errors', () => {
  const { model, issues } = G.buildModel(G.defaultSettings(), loadSample());
  assert.deepEqual(errors(issues), []);
  assert.equal(model.users.length, 3);
});

test('model: derived OUs, DNs and share paths', () => {
  const { model } = G.buildModel(G.defaultSettings(), loadSample());
  assert.equal(model.domainDn, 'DC=ad,DC=client,DC=com');
  assert.equal(model.ou.root, 'OU=Client,DC=ad,DC=client,DC=com');
  assert.equal(model.ou.computers, 'OU=Computers,OU=Client,DC=ad,DC=client,DC=com');
  assert.ok(model.ous.includes('OU=Sales,OU=Users,OU=Client,DC=ad,DC=client,DC=com'));
  // parents before children
  assert.ok(model.ous.indexOf(model.ou.root) < model.ous.indexOf(model.ou.users));
  const acc = model.shares.find((s) => s.name === 'Accounts');
  assert.equal(acc.path, 'D:\\Shares\\Accounts');
  assert.equal(acc.unc, '\\\\SRV01\\Accounts');
  assert.equal(acc.abe, true);
  const co = model.shares.find((s) => s.name === 'Company');
  assert.equal(co.path, 'E:\\Data\\Company');
  assert.equal(co.abe, false);
});

test('model: groups and AGDLP nesting', () => {
  const { model } = G.buildModel(G.defaultSettings(), loadSample());
  const names = model.groups.map((g) => g.name + ':' + g.scope);
  assert.ok(names.includes('GG_Accounts_Managers:Global'));
  assert.ok(names.includes('GG_Accounts_Staff:Global'));
  assert.ok(names.includes('DL_Accounts_RW:DomainLocal'));
  assert.ok(names.includes('GG_PC_LocalAdmins:Global'));
  const n = model.nesting.map((x) => x.member + '>' + x.group);
  assert.ok(n.includes('GG_Accounts_Managers>DL_Accounts_RW'));
  assert.ok(n.includes('GG_Accounts_Managers>DL_Sales_RO'));
  assert.ok(n.includes('GG_Sales_Users>GG_PC_LocalAdmins'));
  assert.ok(!n.includes('GG_Accounts_Users>GG_PC_LocalAdmins'));
  const tom = model.users.find((u) => u.sam === 'tom.brown');
  assert.deepEqual(tom.groups.sort(), ['GG_Accounts_Staff', 'GG_Accounts_Users']);
  assert.equal(tom.managerSam, 'jane.smith');
  assert.equal(tom.ou, 'OU=Accounts,OU=Users,OU=Client,DC=ad,DC=client,DC=com');
});

test('model: user errors are caught with row numbers', () => {
  const d = loadSample();
  d.users.push(Object.assign({}, d.users[0], { _row: 5 }));                       // duplicate
  d.users.push(Object.assign({}, d.users[1], { _row: 6, sam: 'averyveryverylongname1', upn: 'x@client.com', display: 'U6' }));
  d.users.push(Object.assign({}, d.users[1], { _row: 7, sam: "o'neil", upn: 'o@client.com', display: 'U7' }));
  d.users.push(Object.assign({}, d.users[1], { _row: 8, sam: 'bob', upn: 'bob@client.com', role: 'Nope', dept: 'Nope', display: 'U8' }));
  d.users.push(Object.assign({}, d.users[1], { _row: 9, sam: 'sue', upn: 'sue@other.com', manager: 'Nobody', display: 'U9' }));
  const { issues } = G.buildModel(G.defaultSettings(), d);
  assert.ok(issues.some((i) => i.row === 5 && /Duplicate username/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 6 && /20 characters/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 7 && /characters/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 8 && /Role "Nope"/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 8 && /Department "Nope"/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 9 && i.level === 'warn' && /UPN suffix/.test(i.msg)));
  assert.ok(issues.some((i) => i.row === 9 && i.level === 'warn' && /Manager/.test(i.msg)));
});

test('model: role referencing unknown share, share without groups, duplicate drive letter', () => {
  const d = loadSample();
  d.roles[0] = Object.assign({}, d.roles[0], { rw: 'Accounts, Ghost' });
  d.shares[1] = Object.assign({}, d.shares[1], { rwGroup: '', drive: 'S:' });
  const { issues } = G.buildModel(G.defaultSettings(), d);
  assert.ok(has(issues, /Share "Ghost"/));
  assert.ok(has(issues, /RW group/));
  assert.ok(has(issues, /Drive letter S: is used/));
});

test('model: Windows Home PC is an error; example rows warn', () => {
  const d = loadSample();
  d.pcs[0] = Object.assign({}, d.pcs[0], { edition: 'Windows 11 Home' });
  d.users[0] = Object.assign({}, d.users[0], { notes: '(example row - delete)' });
  const { issues } = G.buildModel(G.defaultSettings(), d);
  assert.ok(issues.some((i) => i.level === 'error' && i.tab === 'pcs' && /Home/.test(i.msg)));
  assert.ok(issues.some((i) => i.level === 'warn' && /example row/i.test(i.msg)));
});

test('model: names that would break scripts are rejected', () => {
  const d = loadSample();
  d.departments[0] = Object.assign({}, d.departments[0], { name: 'Acc,ounts' });
  d.shares[0] = Object.assign({}, d.shares[0], { name: 'Acc$' });
  const { issues } = G.buildModel(G.defaultSettings(), d);
  assert.ok(issues.some((i) => i.tab === 'departments' && i.level === 'error'));
  assert.ok(issues.some((i) => i.tab === 'shares' && i.level === 'error'));
});
