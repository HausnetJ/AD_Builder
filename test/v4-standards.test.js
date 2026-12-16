'use strict';
// v4: group standards (settings + templates + naming patterns) and per-office inputs
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');

const TENANT = '11111111-2222-3333-4444-555555555555';
function groupClient() {
  const s = Object.assign(G.defaultSettings(), {
    tenantMode: 'shared', tenantId: TENANT, tenantDomain: 'group.com', syncTool: 'cloudSync',
    lapsEnabled: true, backupEnabled: true, planLock: true,
  });
  return { settings: s, csv: { users: SAMPLE_CSV.users, departments: SAMPLE_CSV.departments, roles: SAMPLE_CSV.roles, shares: SAMPLE_CSV.shares, pcs: SAMPLE_CSV.pcs, printers: '', serviceAccounts: '' } };
}
const office = (o) => Object.assign({ clientName: 'Lakeview Dental', officeCode: 'LKV', officeSite: '023', upnSuffix: 'lakeviewdental.com', officeSubnet: '192.168.23.0' }, o || {});

// ---------------------------------------------------------------- 1. building a standard
test('a standard keeps group settings and templates, and drops every per-office field', () => {
  const std = G.makeStandard('Dental group', groupClient());
  assert.equal(std.format, 'adgen-standard');
  assert.equal(std.name, 'Dental group');
  assert.equal(std.version, 1);
  assert.match(std.id, /^std-[a-z0-9]+$/);
  assert.equal(std.settings.syncTool, 'cloudSync');
  assert.equal(std.settings.lapsEnabled, true);
  for (const k of G.PER_OFFICE) assert.ok(!(k in std.settings), k + ' must not be in a standard');
  assert.ok(std.csv.departments && std.csv.roles && std.csv.shares);
  assert.ok(!('users' in std.csv) && !('pcs' in std.csv) && !('printers' in std.csv), 'users, PCs and printers are per office');
});

test('saving over a standard keeps its id and raises the version', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const c = groupClient(); c.settings.backupTime = '22:00';
  const v2 = G.makeStandard('Dental group', c, std);
  assert.equal(v2.id, std.id);
  assert.equal(v2.version, 2);
  assert.equal(v2.settings.backupTime, '22:00');
});

test('standard file round-trip and validation', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const back = G.parseStandard(JSON.stringify(std));
  assert.deepEqual(back, std);
  assert.throws(() => G.parseStandard('{"format":"something-else"}'), /not a group standard/i);
  assert.throws(() => G.parseStandard('not json'), /not a group standard/i);
  // unknown keys in a file are dropped, missing ones come from defaults when applied
  const odd = JSON.parse(JSON.stringify(std)); odd.settings.evil = '$(rm)'; delete odd.settings.pwHistory;
  const parsed = G.parseStandard(JSON.stringify(odd));
  assert.ok(!('evil' in parsed.settings));
});

// ---------------------------------------------------------------- 2. patterns
test('patterns fill names and addresses from code, site, email domain and subnet', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const { settings: s } = G.applyStandard(std, office());
  assert.equal(s.domainFqdn, 'ad.lakeviewdental.com');
  assert.equal(s.netbios, 'LKV');
  assert.equal(s.rootOu, 'LKV');
  assert.equal(s.dcName, '023-LKV-DC01');
  assert.equal(s.dc2Name, '023-LKV-DC02');
  assert.equal(s.dcIp, '192.168.23.10');
  assert.equal(s.dc2Ip, '192.168.23.11');
  assert.equal(s.gateway, '192.168.23.1');
  assert.equal(s.dhcpStart, '192.168.23.100');
  assert.equal(s.dhcpEnd, '192.168.23.200');
  assert.equal(s.dhcpScopeName, 'LKV-LAN');
  assert.equal(s.standardId, std.id);
  assert.equal(s.standardVersion, 1);
  assert.equal(s.syncTool, 'cloudSync');
});

test('an office on the group email domain gets <code>.ad.<group domain>; no site number drops the "{site}-" part', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const { settings: s } = G.applyStandard(std, office({ upnSuffix: 'group.com', officeSite: '' }));
  assert.equal(s.domainFqdn, 'lkv.ad.group.com');
  assert.equal(s.dcName, 'LKV-DC01');
});

test('subnet accepts 192.168.23, 192.168.23.0 or 192.168.23.0/24', () => {
  const std = G.makeStandard('Dental group', groupClient());
  for (const sub of ['192.168.23', '192.168.23.0', '192.168.23.0/24', '192.168.23.']) assert.equal(G.applyStandard(std, office({ officeSubnet: sub })).settings.dcIp, '192.168.23.10', sub);
  assert.equal(G.applyStandard(std, office({ officeSubnet: 'nonsense' })).settings.dcIp, '', 'bad subnet leaves the IPs blank for the checks to flag');
});

test('patterns and host numbers are part of the standard and can change', () => {
  const c = groupClient();
  Object.assign(c.settings, { patServer: 'DC-{CODE}-01', hostDc: 5, hostDhcpStart: 50, hostDhcpEnd: 99 });
  const std = G.makeStandard('Other group', c);
  const { settings: s } = G.applyStandard(std, office());
  assert.equal(s.dcName, 'DC-LKV-01');
  assert.equal(s.dcIp, '192.168.23.5');
  assert.equal(s.dhcpStart, '192.168.23.50');
});

test('applying a standard copies its templates and keeps the office users and PCs', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const r = G.applyStandard(std, office(), { users: 'u', pcs: 'p', departments: 'old' });
  assert.equal(r.csv.users, 'u');
  assert.equal(r.csv.pcs, 'p');
  assert.equal(r.csv.departments, std.csv.departments);
});

test('scripts made from a standard match scripts from the same settings typed by hand', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const { settings } = G.applyStandard(std, office());
  const byHand = Object.assign(G.defaultSettings(), groupClient().settings, {
    clientName: 'Lakeview Dental', rootOu: 'LKV', domainFqdn: 'ad.lakeviewdental.com', netbios: 'LKV', upnSuffix: 'lakeviewdental.com',
    dcName: '023-LKV-DC01', dcIp: '192.168.23.10', gateway: '192.168.23.1', dhcpStart: '192.168.23.100', dhcpEnd: '192.168.23.200',
    dhcpScopeName: 'LKV-LAN', dc2Name: '023-LKV-DC02', dc2Ip: '192.168.23.11',
  });
  const data = {};
  for (const t of Object.keys(SAMPLE_CSV)) data[t] = G.mapTab(t, SAMPLE_CSV[t]).rows;
  for (const u of [data.users]) for (const r of u) r.upn = r.upn.replace('client.com', 'lakeviewdental.com');
  const gen = (s) => G.generateAll(G.buildModel(s, data).model, { generatedAt: '2026-12-15 00:00:00' }).map((f) => f.file + '\n' + f.content).join('\n');
  assert.equal(gen(settings), gen(byHand));
});

// ---------------------------------------------------------------- drift
test('drift lists group settings and derived names that differ from the standard, not office inputs', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const c = G.applyStandard(std, office(), {});
  assert.deepEqual(G.standardDrift(c, std).settings, []);
  c.settings.backupTime = '23:00';             // group setting changed
  c.settings.domainFqdn = 'lakeview.local';        // kept the old domain: derived field differs
  c.settings.clientName = 'Lakeview Dental Centre'; // office input: never drift
  const d = G.standardDrift(c, std);
  assert.deepEqual(d.settings.map((x) => x.key).sort(), ['backupTime', 'domainFqdn']);
  const bt = d.settings.find((x) => x.key === 'backupTime');
  assert.equal(bt.have, '23:00'); assert.equal(bt.want, '21:00');
});

test('drift lists template tabs that differ, ignoring line endings and trailing blank lines', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const c = G.applyStandard(std, office(), {});
  c.csv.roles = c.csv.roles.replace(/\n/g, '\r\n') + '\r\n\r\n';
  assert.deepEqual(G.standardDrift(c, std).tabs, []);
  c.csv.shares += '\nExtra,,,Z:,Accounts,DL_X_RW,DL_X_RO,,1,No,';
  assert.deepEqual(G.standardDrift(c, std).tabs, ['shares']);
});

test('drift reports a newer standard version', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const c = G.applyStandard(std, office(), {});
  const g = groupClient(); g.settings.backupTime = '22:00';
  const v2 = G.makeStandard('Dental group', g, std);
  const d = G.standardDrift(c, v2);
  assert.equal(d.outdated, true);
  assert.deepEqual(d.settings.map((x) => x.key), ['backupTime']);
});

test('resetting fields to the standard: one key, or everything', () => {
  const std = G.makeStandard('Dental group', groupClient());
  const c = G.applyStandard(std, office(), {});
  c.settings.backupTime = '23:00'; c.settings.domainFqdn = 'lakeview.local'; c.csv.shares = 'x';
  G.resetToStandard(c, std, ['backupTime']);
  assert.equal(c.settings.backupTime, '21:00');
  assert.equal(c.settings.domainFqdn, 'lakeview.local');
  G.resetToStandard(c, std);
  assert.equal(c.settings.domainFqdn, 'ad.lakeviewdental.com');
  assert.equal(c.csv.shares, std.csv.shares);
  assert.equal(c.settings.clientName, 'Lakeview Dental');
  assert.equal(c.settings.standardVersion, std.version);
});

test('pattern settings are checked', () => {
  const s = (o) => Object.assign(G.defaultSettings(), o);
  const has = (iss, re) => iss.some((i) => re.test(i.msg) && i.level === 'error');
  assert.ok(has(G.validateSettings(s({ hostDc: 300 })), /host number/i));
  assert.ok(has(G.validateSettings(s({ hostDhcpStart: 200, hostDhcpEnd: 100 })), /DHCP host numbers/i));
  assert.ok(has(G.validateSettings(s({ patServer: 'DC-{oops}' })), /unknown \{oops\}/i));
  assert.ok(has(G.validateSettings(s({ officeCode: 'TOO-LONG-CODE-HERE' })), /Office code/i));
});

test('built-in SHA-256 matches the platform hash (used when the browser has no crypto.subtle)', () => {
  const crypto = require('node:crypto');
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 250000]) {
    const b = crypto.randomBytes(n);
    assert.equal(G.sha256Hex(new Uint8Array(b)), crypto.createHash('sha256').update(b).digest('hex').toUpperCase(), 'length ' + n);
  }
});
