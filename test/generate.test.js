'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');
const { checkPs } = require('./pscheck.js');

const OPTS = { generatedAt: '2026-12-15 09:00:00' };
function sampleModel(overrides) {
  const data = {};
  for (const tab of Object.keys(SAMPLE_CSV)) data[tab] = G.mapTab(tab, SAMPLE_CSV[tab]).rows;
  const s = Object.assign(G.defaultSettings(), overrides || {});
  const r = G.buildModel(s, data);
  assert.deepEqual(r.issues.filter((i) => i.level === 'error'), []);
  return r.model;
}
const byName = (files) => Object.fromEntries(files.map((f) => [f.file, f.content]));

const EXPECTED = [
  '00-Prepare-Server.ps1', '01-Install-ADDS.ps1', '02-DNS-DHCP.ps1', '03-OUs.ps1', '04-Groups.ps1',
  '05-Users.ps1', '06-Shares.ps1', '06b-Copy-Data.ps1', '07-GPOs.ps1', '08-Join-Client.ps1',
  '09-Entra-Sync-Prep.ps1', '99-Undo.ps1', 'Tests/AD-Scripts.Tests.ps1', 'README.txt',
];

test('generateAll: expected files in run order, deterministic', () => {
  const m = sampleModel();
  const a = G.generateAll(m, OPTS), b = G.generateAll(m, OPTS);
  assert.deepEqual(a.map((f) => f.file), EXPECTED);
  assert.deepEqual(a, b);
  for (const f of a) { assert.ok(f.title); assert.ok(f.runOn); }
});

test('every script: dry-run default, strict mode, stop on error, logging, manifest', () => {
  for (const f of G.generateAll(sampleModel(), OPTS).filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    const c = f.content;
    assert.match(c, /\[switch\]\$Execute/, f.file);
    assert.match(c, /Set-StrictMode -Version 3\.0/, f.file);
    assert.match(c, /\$ErrorActionPreference = 'Stop'/, f.file);
    assert.match(c, /Start-Transcript/, f.file);
    assert.match(c, /finally \{[\s\S]*Stop-Transcript/, f.file);
    assert.match(c, /if \(-not \$script:Live\) \{ Write-Plan /, f.file);
    assert.match(c, /#Requires -RunAsAdministrator/, f.file);
  }
});

test('every script: balanced brackets and strings (static check)', () => {
  for (const f of G.generateAll(sampleModel(), OPTS).filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    assert.deepEqual(checkPs(f.content), [], f.file);
  }
});

test('every script: no plaintext secrets, no "$var:" parse traps, no backticks, CRLF-free source', () => {
  for (const f of G.generateAll(sampleModel(), OPTS).filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    const c = f.content;
    assert.doesNotMatch(c, /-AsPlainText/, f.file);
    assert.doesNotMatch(c, /ConvertTo-SecureString/, f.file);
    assert.doesNotMatch(c, /"[^"\n]*\$[A-Za-z_]\w*:\s[^"\n]*"/, f.file + ' has "$name: " inside a double-quoted string');
    assert.doesNotMatch(c, /`/, f.file + ' contains a backtick');
    assert.doesNotMatch(c, /\r/, f.file);
    assert.doesNotMatch(c, /\$\{[a-z]/, f.file + ' has an unexpanded JS template placeholder');
  }
});

test('irreversible steps need typed confirmation', () => {
  const f = byName(G.generateAll(sampleModel(), OPTS));
  assert.match(f['01-Install-ADDS.ps1'], /Confirm-Typed[^\n]*-Expected \$Domain/);
  assert.match(f['01-Install-ADDS.ps1'], /Read-Host -AsSecureString/);
  assert.match(f['01-Install-ADDS.ps1'], /Test-ADDSForestInstallation/);
  assert.match(f['99-Undo.ps1'], /Confirm-Typed[^\n]*'I CONFIRM CHANGE'/);
  assert.match(f['99-Undo.ps1'], /foreach \(\$item in \$parsed\)/);
});

test('03-OUs: every OU, parents first, protected, redircmp', () => {
  const m = sampleModel();
  const c = byName(G.generateAll(m, OPTS))['03-OUs.ps1'];
  let last = -1;
  for (const dn of m.ous) {
    const at = c.indexOf("'" + dn + "'");
    assert.ok(at > last, dn + ' missing or out of order');
    last = at;
  }
  assert.match(c, /-ProtectedFromAccidentalDeletion \$true/);
  assert.match(c, /redircmp\.exe/);
});

test('04-Groups: scopes and nesting data', () => {
  const c = byName(G.generateAll(sampleModel(), OPTS))['04-Groups.ps1'];
  assert.match(c, /Name = 'DL_Accounts_RW'; Scope = 'DomainLocal'/);
  assert.match(c, /Name = 'GG_Accounts_Managers'; Scope = 'Global'/);
  assert.match(c, /Member = 'GG_Accounts_Managers'; Group = 'DL_Sales_RO'/);
  assert.match(c, /-GroupScope \$g\.Scope -GroupCategory Security/);
});

test('05-Users: users, groups, manager, password prompted only on execute', () => {
  const c = byName(G.generateAll(sampleModel(), OPTS))['05-Users.ps1'];
  assert.match(c, /Sam = 'tom\.brown'/);
  assert.match(c, /Manager = 'jane\.smith'/);
  assert.match(c, /Groups = @\('GG_Accounts_Staff', 'GG_Accounts_Users'\)/);
  assert.match(c, /ChangePasswordAtLogon = \$true/);
  // the only password prompt is inside Get-InitialPassword, which is only called inside an Invoke-Change action
  assert.equal((c.match(/Read-Host -AsSecureString/g) || []).length, 2);
});

test('quotes in data are escaped for single-quoted PowerShell strings', () => {
  const data = {};
  for (const tab of Object.keys(SAMPLE_CSV)) data[tab] = G.mapTab(tab, SAMPLE_CSV[tab]).rows;
  data.users[0] = Object.assign({}, data.users[0], { last: "O'Brien", display: 'Jane O\u2019Brien', title: "Owner's Rep" });
  const { model, issues } = G.buildModel(G.defaultSettings(), data);
  assert.deepEqual(issues.filter((i) => i.level === 'error'), []);
  const c = byName(G.generateAll(model, OPTS))['05-Users.ps1'];
  assert.match(c, /Last = 'O''Brien'/);
  assert.match(c, /Display = 'Jane O\u2019\u2019Brien'/);
  assert.match(c, /Title = 'Owner''s Rep'/);
  assert.deepEqual(checkPs(c), []);
});

test('06-Shares: folders, NTFS groups, SMB share with ABE, root lock-down', () => {
  const c = byName(G.generateAll(sampleModel(), OPTS))['06-Shares.ps1'];
  assert.match(c, /Name = 'Accounts'; Path = 'D:\\Shares\\Accounts'; Rw = 'DL_Accounts_RW'; Ro = 'DL_Accounts_RO'; Abe = \$true/);
  assert.match(c, /Name = 'Company'; Path = 'E:\\Data\\Company'; Rw = 'DL_Company_RW'; Ro = 'DL_Company_RO'; Abe = \$false/);
  assert.match(c, /New-SmbShare/);
  assert.match(c, /-FolderEnumerationMode \$abeMode/);
  assert.match(c, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(c, /\$Root = 'D:\\Shares'/);
  // groups are checked before building NTFS rules, so a dry run before 04-Groups does not crash
  assert.ok(c.indexOf('Translate([System.Security.Principal.SecurityIdentifier])') < c.indexOf('Set-FolderAcl -Path $s.Path'));
});

test('06b-Copy-Data: robocopy lists only in dry run and never purges', () => {
  const c = byName(G.generateAll(sampleModel(), OPTS))['06b-Copy-Data.ps1'];
  assert.match(c, /'\/L'/);
  assert.match(c, /'\/XO'/);
  assert.doesNotMatch(c, /\/MIR|\/PURGE/);
  assert.match(c, /Source = '\\\\NAS01\\accounts'/);
});

test('07-GPOs: password policy, drive maps by group, baseline, LAPS only when enabled', () => {
  let c = byName(G.generateAll(sampleModel(), OPTS))['07-GPOs.ps1'];
  assert.match(c, /MinPasswordLength = 12/);
  assert.match(c, /Letter = 'S'; Path = '\\\\SRV01\\Accounts'; Label = 'Accounts'; Groups = @\('DL_Accounts_RW', 'DL_Accounts_RO'\)/);
  assert.match(c, /gPCUserExtensionNames/);
  assert.match(c, /InactivityTimeoutSecs/);
  assert.match(c, /Backup-GPO -All/);
  assert.doesNotMatch(c, /Update-LapsADSchema/);
  c = byName(G.generateAll(sampleModel({ lapsEnabled: true }), OPTS))['07-GPOs.ps1'];
  assert.match(c, /Update-LapsADSchema/);
  assert.match(c, /Confirm-Typed[^\n]*'UPDATE SCHEMA'/);
});

test('08-Join-Client: PC map, Home check, DNS check, local admin group', () => {
  const c = byName(G.generateAll(sampleModel(), OPTS))['08-Join-Client.ps1'];
  assert.match(c, /Current = 'DESKTOP-7H2K9'; New = 'CLT-PC01'/);
  assert.match(c, /-match 'Home'/);
  assert.match(c, /_ldap\._tcp\.dc\._msdcs/);
  assert.match(c, /Add-LocalGroupMember -Group 'Administrators'/);
  assert.match(c, /\$LocalAdminGroup = 'GG_PC_LocalAdmins'/);
});

test('02-DNS-DHCP: scope created inactive, scope id computed; DHCP omitted when off', () => {
  let c = byName(G.generateAll(sampleModel(), OPTS))['02-DNS-DHCP.ps1'];
  assert.match(c, /ScopeId = '192\.168\.1\.0'/);
  assert.match(c, /Mask = '255\.255\.255\.0'/);
  assert.match(c, /-State InActive/);
  assert.match(c, /\[switch\]\$ActivateScope/);
  c = byName(G.generateAll(sampleModel({ dhcpEnabled: false }), OPTS))['02-DNS-DHCP.ps1'];
  assert.doesNotMatch(c, /Add-DhcpServerv4Scope/);
});

test('99-Undo handles every manifest type the other scripts record', () => {
  const files = G.generateAll(sampleModel({ lapsEnabled: true }), OPTS);
  const undo = byName(files)['99-Undo.ps1'];
  const types = new Set();
  for (const f of files) for (const m of f.content.matchAll(/@\{ Type = '([A-Za-z]+)'/g)) types.add(m[1]);
  for (const t of types) assert.match(undo, new RegExp("'" + t + "' \\{"), 'undo has no case for ' + t);
});

test('golden files match (set UPDATE_GOLDEN=1 to refresh after reviewing a change)', () => {
  const dir = path.join(__dirname, '..', 'golden');
  const files = G.generateAll(sampleModel(), OPTS);
  for (const f of files) {
    const p = path.join(dir, f.file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (process.env.UPDATE_GOLDEN || !fs.existsSync(p)) fs.writeFileSync(p, f.content);
    assert.equal(f.content, fs.readFileSync(p, 'utf8'), f.file + ' differs from golden copy');
  }
});

test('toDownloadBytes: UTF-8 with BOM and CRLF for .ps1', () => {
  const b = G.toDownloadBytes({ file: 'x.ps1', content: 'a\nb' });
  assert.deepEqual(Array.from(b.slice(0, 3)), [0xef, 0xbb, 0xbf]);
  assert.equal(Buffer.from(b.slice(3)).toString('utf8'), 'a\r\nb');
});

test('zip: valid archive with the right names', () => {
  const zip = G.makeZip([{ name: 'a.txt', bytes: new TextEncoder().encode('hello') }, { name: 'dir/b.txt', bytes: new Uint8Array([1, 2, 3]) }]);
  const buf = Buffer.from(zip);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.equal(buf.readUInt16LE(eocd + 10), 2);
  assert.ok(buf.includes(Buffer.from('dir/b.txt')));
  // CRC of "hello"
  assert.equal(buf.readUInt32LE(14), 0x3610a686);
});
