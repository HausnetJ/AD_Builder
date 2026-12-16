'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV, SAMPLE_V2 } = require('./fixtures.js');

const errors = (iss) => iss.filter((i) => i.level === 'error');
const has = (iss, re, level) => iss.some((i) => re.test(i.msg) && (!level || i.level === level));
function data(extra) {
  const d = {};
  const all = Object.assign({}, SAMPLE_CSV, SAMPLE_V2, extra || {});
  for (const t of Object.keys(all)) d[t] = G.mapTab(t, all[t]).rows;
  return d;
}
const ALL_ON = {
  planLock: true, printersEnabled: true, backupEnabled: true, userData: 'oneDriveKfm', tenantId: '11111111-2222-3333-4444-555555555555',
  serviceAccountsEnabled: true, secondDcEnabled: true, profileTool: 'forensitCorporate', passwordMode: 'random', signingEnabled: true, pesterEnabled: true,
};
const S = (o) => Object.assign(G.defaultSettings(), o || {});

test('defaults: every optional feature has a safe default', () => {
  const s = G.defaultSettings();
  assert.equal(s.planLock, true);
  assert.equal(s.pesterEnabled, true);
  for (const k of ['printersEnabled', 'backupEnabled', 'serviceAccountsEnabled', 'secondDcEnabled', 'signingEnabled']) assert.equal(s[k], false, k);
  assert.equal(s.userData, 'none');
  assert.equal(s.passwordMode, 'shared');
  assert.equal(s.profileTool, 'manual');
  assert.deepEqual(errors(G.validateSettings(s)), []);
  assert.deepEqual(errors(G.validateSettings(S(ALL_ON))), []);
});

test('settings: option-specific checks only apply when the option is on', () => {
  assert.ok(has(G.validateSettings(S({ userData: 'oneDriveKfm', tenantId: 'nope' })), /tenant ID/));
  assert.ok(!has(G.validateSettings(S({ userData: 'none', tenantId: '11111111-2222-3333-4444-555555555555' })), /tenant ID/));   // v3: a tenant ID is checked whenever it is filled in
  assert.ok(has(G.validateSettings(S({ secondDcEnabled: true, dc2Ip: '192.168.1.10' })), /Second DC IP/));
  assert.ok(has(G.validateSettings(S({ secondDcEnabled: true, dc2Ip: '10.0.0.5' })), /Second DC IP/));
  assert.ok(has(G.validateSettings(S({ secondDcEnabled: true, dc2Name: 'SRV01' })), /Second DC name/));
  assert.ok(has(G.validateSettings(S({ backupEnabled: true, backupTarget: 'nowhere' })), /Backup target/));
  assert.ok(!has(G.validateSettings(S({ backupEnabled: true, backupTarget: '\\\\NAS01\\backup' })), /Backup target/));
  assert.ok(has(G.validateSettings(S({ backupEnabled: true, vssTimes: '7am' })), /Shadow copy times/));
  assert.ok(has(G.validateSettings(S({ signingEnabled: true, signingThumbprint: 'xyz' })), /thumbprint/));
  assert.ok(!has(G.validateSettings(S({ signingEnabled: true, signingThumbprint: '' })), /thumbprint/));
  assert.ok(has(G.validateSettings(S({ profileTool: 'forensitCorporate', profwizPath: 'Profwiz.exe' })), /Profwiz path/));
  assert.ok(has(G.validateSettings(S({ userData: 'folderRedirection', redirectShare: 'bad name$$' })), /redirect share/i));
});

test('templates: new tabs and the PCs local username column', () => {
  assert.equal(G.csvTemplate('printers').split('\n')[0], 'Printer name,Share name,IP address,MAC address,Driver name,Driver INF path,Location,Groups,Default?,Notes');
  assert.equal(G.csvTemplate('serviceAccounts').split('\n')[0], 'Account name,Type,Description,Hosts allowed,Groups,Shares - Read/Write,Notes');
  assert.match(G.csvTemplate('pcs').split('\n')[0], /,Local username,/);
  for (const t of ['printers', 'serviceAccounts']) assert.deepEqual(G.mapTab(t, G.csvTemplate(t)).issues, [], t);
});

test('tabsFor: optional tabs appear only when switched on', () => {
  assert.deepEqual(G.tabsFor(S()), ['users', 'departments', 'roles', 'shares', 'pcs']);
  assert.deepEqual(G.tabsFor(S(ALL_ON)), ['users', 'departments', 'roles', 'shares', 'pcs', 'printers', 'serviceAccounts']);
});

test('model: sample v2 data builds with all options on', () => {
  const { model, issues } = G.buildModel(S(ALL_ON), data());
  assert.deepEqual(errors(issues), []);
  assert.equal(model.printers.length, 2);
  assert.equal(model.serviceAccounts.length, 2);
  const p = model.printers.find((x) => x.share === 'Office-MFP');
  assert.equal(p.unc, '\\\\SRV01\\Office-MFP');
  assert.deepEqual(p.groups, ['GG_Accounts_Staff', 'GG_Sales_Staff']);
  assert.equal(p.mac, 'AA-BB-CC-00-11-22');
  const g = model.serviceAccounts.find((x) => x.type === 'gMSA');
  assert.deepEqual(g.hosts, ['SRV01']);
  const pc = model.pcs.find((x) => x.newName === 'CLT-PC01');
  assert.equal(pc.userSam, 'jane.smith');
  assert.equal(pc.localUser, 'jane');
});

test('model: printer and service account mistakes are caught', () => {
  const bad = {
    printers: [
      'Printer name,Share name,IP address,MAC address,Driver name,Driver INF path,Location,Groups,Default?,Notes',
      'P1,Bad$,192.168.1.300,zz,Drv,,Here,GG_Nobody,No,',
      'P2,Office-MFP,192.168.1.150,,Drv,,Here,GG_Sales_Staff,No,',
    ].join('\n'),
    serviceAccounts: [
      'Account name,Type,Description,Hosts allowed,Groups,Shares - Read/Write,Notes',
      'gmsa-name-way-too-long,gMSA,Backup,SRV01,,,',
      'svc-scan,Weird,Scanner,,,Ghost,',
    ].join('\n'),
  };
  const { issues } = G.buildModel(S(ALL_ON), data(bad));
  assert.ok(issues.some((i) => i.tab === 'printers' && /Share name/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'printers' && /IP address/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'printers' && /MAC/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'printers' && /GG_Nobody/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'printers' && /inside the DHCP range/.test(i.msg) && i.level === 'warn'));
  assert.ok(issues.some((i) => i.tab === 'serviceAccounts' && /15 characters/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'serviceAccounts' && /Type/.test(i.msg)));
  assert.ok(issues.some((i) => i.tab === 'serviceAccounts' && /Ghost/.test(i.msg)));
});

test('model: Profwiz needs a local username and a matched user per PC', () => {
  const pcs = [
    'Current PC name,New PC name,Assigned user,Windows edition,Local username,Notes',
    'PC-A,CLT-PC09,Nobody Here,Windows 11 Pro,,',
  ].join('\n');
  const { issues } = G.buildModel(S({ profileTool: 'forensitCorporate' }), data({ pcs }));
  assert.ok(has(issues, /Local username/, 'warn'));
  assert.ok(has(issues, /Assigned user/, 'warn'));
});

test('model: switched-off tabs are ignored even if pasted', () => {
  const { model, issues } = G.buildModel(S(), data({ printers: 'Printer name\nx\n' }));
  assert.deepEqual(model.printers, []);
  assert.ok(!issues.some((i) => i.tab === 'printers'));
});
