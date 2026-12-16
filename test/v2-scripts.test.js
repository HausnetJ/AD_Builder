'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV, SAMPLE_V2 } = require('./fixtures.js');
const { checkPs } = require('./pscheck.js');

const ALL_ON = {
  planLock: true, printersEnabled: true, backupEnabled: true, userData: 'oneDriveKfm', tenantId: '11111111-2222-3333-4444-555555555555',
  serviceAccountsEnabled: true, secondDcEnabled: true, profileTool: 'forensitCorporate', passwordMode: 'random', signingEnabled: true, pesterEnabled: true,
};
function gen(over) {
  const d = {};
  const all = Object.assign({}, SAMPLE_CSV, SAMPLE_V2);
  for (const t of Object.keys(all)) d[t] = G.mapTab(t, all[t]).rows;
  const r = G.buildModel(Object.assign(G.defaultSettings(), over || {}), d);
  assert.deepEqual(r.issues.filter((i) => i.level === 'error'), []);
  return G.generateAll(r.model, { generatedAt: '2026-12-15 09:00:00' });
}
const by = (fs) => Object.fromEntries(fs.map((f) => [f.file, f.content]));

test('optional scripts appear only when switched on, in run order', () => {
  const base = gen().map((f) => f.file);
  for (const f of ['01b-Add-Second-DC.ps1', '04b-Service-Accounts.ps1', '06c-Backup-ShadowCopies.ps1', '07b-Printers.ps1', '07c-User-Data.ps1', 'Sign-All.ps1']) assert.ok(!base.includes(f), f);
  assert.ok(base.includes('Tests/AD-Scripts.Tests.ps1'));
  assert.ok(!gen({ pesterEnabled: false }).some((f) => f.file.startsWith('Tests/')));
  const all = gen(ALL_ON).map((f) => f.file);
  assert.deepEqual(all, [
    '00-Prepare-Server.ps1', '01-Install-ADDS.ps1', '01b-Add-Second-DC.ps1', '02-DNS-DHCP.ps1', '03-OUs.ps1', '04-Groups.ps1',
    '04b-Service-Accounts.ps1', '05-Users.ps1', '06-Shares.ps1', '06b-Copy-Data.ps1', '06c-Backup-ShadowCopies.ps1', '07-GPOs.ps1',
    '07b-Printers.ps1', '07c-User-Data.ps1', '08-Join-Client.ps1', '09-Entra-Sync-Prep.ps1', '99-Undo.ps1', 'Sign-All.ps1',
    'Tests/AD-Scripts.Tests.ps1', 'README.txt',
  ]);
});

test('all scripts with every option on pass the static check and have prerequisites listed', () => {
  for (const f of gen(ALL_ON).filter((x) => x.file.endsWith('.ps1'))) {
    assert.deepEqual(checkPs(f.content), [], f.file);
    assert.doesNotMatch(f.content, /`/, f.file + ' has a backtick');
    assert.doesNotMatch(f.content, /"[^"\n]*\$[A-Za-z_]\w*:\s[^"\n]*"/, f.file + ' has "$name: "');
    if (!f.file.startsWith('Tests/')) assert.ok(f.prereqs && f.prereqs.length, f.file + ' has no prerequisites');
  }
});

test('05 random passwords: generated per user, locked-down files, welcome sheet, no prompt', () => {
  const c = by(gen({ passwordMode: 'random' }))['05-Users.ps1'];
  assert.match(c, /function New-RandomPassword /);
  assert.match(c, /RandomNumberGenerator/);
  assert.match(c, /initial-passwords-\$RunId\.csv/);
  assert.match(c, /welcome-sheets-\$RunId\.html/);
  assert.match(c, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(c, /Type = 'SecretFile'/);
  assert.match(c, /Drives = @\('S: \\\\SRV01\\Accounts', 'P: \\\\SRV01\\Company'/);
  assert.doesNotMatch(c, /Read-Host -AsSecureString/);
  const shared = by(gen())['05-Users.ps1'];
  assert.match(shared, /Read-Host -AsSecureString/);
  assert.doesNotMatch(shared, /New-RandomPassword/);
});

test('08 with ForensiT: migration-only Profwiz command after the join', () => {
  const c = by(gen({ profileTool: 'forensitCorporate' }))['08-Join-Client.ps1'];
  for (const sw of ['/NOJOIN', '/DOMAIN', '/TARGETACCOUNT', '/SOURCEACCOUNT', '/NOREBOOT', '/DISABLE', '/LOG']) assert.ok(c.includes("'" + sw + "'"), sw);
  assert.match(c, /Local = 'jane'; UserSam = 'jane\.smith'/);
  assert.match(c, /\[string\]\$ProfwizPath = 'C:\\Tools\\Profwiz\\Profwiz\.exe'/);
  assert.match(c, /Type = 'Info'; Description = "Migrated profile/);
  assert.doesNotMatch(by(gen())['08-Join-Client.ps1'], /Profwiz/);
});

test('07b printers: driver, port, shared printer, reservation, GPP Printers.xml by group', () => {
  const c = by(gen(ALL_ON))['07b-Printers.ps1'];
  for (const re of [/Assert-Feature -Name @\('Print-Server'\)/, /Import-RequiredModule -Name @\('ActiveDirectory', 'GroupPolicy', 'PrintManagement', 'DhcpServer'\)/, /pnputil\.exe/, /Add-PrinterDriver/, /Add-PrinterPort/, /Add-Printer -Name/, /Add-DhcpServerv4Reservation/, /Printers\.xml/, /\{BC75B1ED-5833-4858-9BB8-CBF0B166DF9D\}/, /Share = 'Office-MFP'/, /Mac = 'AA-BB-CC-00-11-22'/, /Groups = @\('GG_Accounts_Staff', 'GG_Sales_Staff'\)/]) assert.match(c, re);
});

test('04b service accounts: standard and gMSA, KDS key, never-expiring passwords', () => {
  const c = by(gen(ALL_ON))['04b-Service-Accounts.ps1'];
  for (const re of [/Add-KdsRootKey -EffectiveImmediately/, /New-ADServiceAccount/, /PrincipalsAllowedToRetrieveManagedPassword/, /PasswordNeverExpires = \$true/, /Name = 'gmsa-backup'; Type = 'gMSA'/, /Groups = @\('DL_Accounts_RW'\)/, /AddHours\(-10\)/]) assert.match(c, re);
});

test('07c user data: OneDrive KFM settings, or Folder Redirection share + GPO + steps', () => {
  const k = by(gen({ userData: 'oneDriveKfm', tenantId: '11111111-2222-3333-4444-555555555555' }))['07c-User-Data.ps1'];
  assert.match(k, /'KFMSilentOptIn' String '11111111-2222-3333-4444-555555555555'/);
  assert.match(k, /'SilentAccountConfig' DWord 1/);
  assert.match(k, /'FilesOnDemandEnabled' DWord 1/);
  const fr = by(gen({ userData: 'folderRedirection' }))['07c-User-Data.ps1'];
  assert.match(fr, /New-SmbShare -Name \$RedirectShare/);
  assert.match(fr, /CREATOR OWNER/);
  assert.match(fr, /Folder Redirection/);
  assert.match(fr, /\\\\SRV01\\UserData\$\\%USERNAME%/);
});

test('06c backup and shadow copies', () => {
  const c = by(gen(ALL_ON))['06c-Backup-ShadowCopies.ps1'];
  for (const re of [/Assert-Feature -Name @\('Windows-Server-Backup'\)/, /New-WBPolicy/, /Add-WBSystemState/, /Add-WBBareMetalRecovery/, /Set-WBSchedule/, /New-WBBackupTarget -VolumePath/, /Register-ScheduledTask/, /vssadmin\.exe/, /add shadowstorage/, /Volumes = @\('D:', 'E:'\)/]) assert.match(c, re);
  const unc = by(gen({ backupEnabled: true, backupTarget: '\\\\NAS01\\backup' }))['06c-Backup-ShadowCopies.ps1'];
  assert.match(unc, /New-WBBackupTarget -NetworkPath/);
});

test('01b second DC, and 02 hands out both DNS servers', () => {
  const f = by(gen(ALL_ON));
  assert.match(f['01b-Add-Second-DC.ps1'], /Install-ADDSDomainController/);
  assert.match(f['01b-Add-Second-DC.ps1'], /Test-ADDSDomainControllerInstallation/);
  assert.match(f['01b-Add-Second-DC.ps1'], /\$ServerName = 'SRV02'/);
  assert.match(f['01b-Add-Second-DC.ps1'], /ReplicationSourceDC = 'SRV01\.ad\.client\.com'/);
  assert.match(f['02-DNS-DHCP.ps1'], /Dns = @\('192\.168\.1\.10', '192\.168\.1\.11'\)/);
  assert.match(f['02-DNS-DHCP.ps1'], /-DnsServer \$Dhcp\.Dns -DnsDomain \$Domain -Force/);
});

test('Sign-All: Authenticode with timestamp, no admin needed, re-hashes', () => {
  const c = by(gen(Object.assign({}, ALL_ON, { signingThumbprint: 'A'.repeat(40) })))['Sign-All.ps1'];
  assert.match(c, /Set-AuthenticodeSignature/);
  assert.match(c, /-TimestampServer \$TimestampServer/);
  assert.match(c, /-HashAlgorithm SHA256/);
  assert.match(c, /\$Thumbprint = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'/);
  assert.match(c, /SHA256SUMS-signed\.txt/);
  assert.doesNotMatch(c, /#Requires -RunAsAdministrator/);
});

test('Pester pack: parse, analyzer and structure checks for every script', () => {
  const c = by(gen())['Tests/AD-Scripts.Tests.ps1'];
  for (const re of [/Describe /, /-ForEach \$scripts/, /ParseFile/, /Invoke-ScriptAnalyzer/, /'Execute'/, /'PlanId'/, /AsPlain/]) assert.match(c, re);
  assert.deepEqual(checkPs(c), []);
});

test('undo covers every change type with every option on', () => {
  const files = gen(ALL_ON);
  const undo = by(files)['99-Undo.ps1'];
  const types = new Set();
  for (const f of files) for (const m of f.content.matchAll(/@\{ Type = '([A-Za-z]+)'/g)) types.add(m[1]);
  for (const t of ['SecretFile', 'ServiceAccount', 'Printer', 'PrinterPort', 'DhcpReservation', 'WBPolicy', 'ScheduledTask']) assert.ok(types.has(t), 'no script records ' + t);
  for (const t of types) assert.match(undo, new RegExp("'" + t + "' \\{"), 'undo has no case for ' + t);
});

test('README lists optional scripts and the plan ID workflow', () => {
  const r = by(gen(ALL_ON))['README.txt'];
  for (const s of ['01b-Add-Second-DC.ps1', '07b-Printers.ps1', 'Sign-All.ps1', 'Invoke-Pester', '-PlanId', 'ForensiT', 'welcome sheets']) assert.ok(r.includes(s), s);
});
