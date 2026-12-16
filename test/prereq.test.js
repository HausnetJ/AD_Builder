'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');
const { checkPs } = require('./pscheck.js');

const OPTS = { generatedAt: '2026-12-15 09:00:00' };
function files(over) {
  const data = {};
  for (const t of Object.keys(SAMPLE_CSV)) data[t] = G.mapTab(t, SAMPLE_CSV[t]).rows;
  const { model } = G.buildModel(Object.assign(G.defaultSettings(), over || {}), data);
  return G.generateAll(model, OPTS);
}
const by = (fs) => Object.fromEntries(fs.map((f) => [f.file, f.content]));

test('header: shared prerequisite helpers exist in every script', () => {
  for (const f of files().filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    for (const fn of ['Assert-Environment', 'Assert-Feature', 'Import-RequiredModule', 'Assert-DomainController', 'Test-Prereq', 'Test-Ready']) {
      assert.match(f.content, new RegExp('function ' + fn + ' '), f.file + ' lacks ' + fn);
    }
    assert.match(f.content, /Is64BitProcess/, f.file);
    assert.match(f.content, /PSEdition -ne 'Desktop'/, f.file);
  }
});

test('every script checks its environment and gates the main work on Test-Ready', () => {
  for (const f of files().filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    const body = f.content.split("starting in $Mode mode")[1];
    assert.match(body, /Assert-Environment/, f.file);
    assert.match(body, /if \(-not \(Test-Ready\)\) \{ \$script:Status = 'StoppedAtPrerequisites' \}/, f.file);
  }
});

test('modules load only through Import-RequiredModule', () => {
  for (const f of files({ lapsEnabled: true }).filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) {
    const lines = f.content.split('\n').filter((l) => /Import-Module/.test(l));
    for (const l of lines) assert.match(l, /Import-Module \$n -ErrorAction Stop/, f.file + ': ' + l.trim());
  }
});

const EXPECT = {
  '00-Prepare-Server.ps1': [/Assert-Environment -OsType Server/, /Import-RequiredModule -Name @\('NetTCPIP', 'DnsClient', 'Storage'\)/],
  '01-Install-ADDS.ps1': [/Assert-Feature -Name @\('AD-Domain-Services'\) -IncludeManagementTools/, /Import-RequiredModule -Name @\('ADDSDeployment'\)/, /PrefixOrigin -eq 'Manual'/, /RebootPending/],
  '02-DNS-DHCP.ps1': [/Assert-Feature -Name @\('RSAT-AD-PowerShell', 'RSAT-DNS-Server'\)/, /Import-RequiredModule -Name @\('ActiveDirectory', 'DnsServer'\)/, /Assert-DomainController -Domain \$Domain/, /Import-RequiredModule -Name @\('DhcpServer'\)/],
  '03-OUs.ps1': [/Assert-Feature -Name @\('RSAT-AD-PowerShell', 'RSAT-ADDS-Tools'\)/, /Import-RequiredModule -Name @\('ActiveDirectory'\)/, /Assert-DomainController/, /Get-Command redircmp\.exe/],
  '04-Groups.ps1': [/Import-RequiredModule -Name @\('ActiveDirectory'\)/, /Assert-DomainController/, /Run 03-OUs\.ps1 -Execute first/],
  '05-Users.ps1': [/Import-RequiredModule -Name @\('ActiveDirectory'\)/, /Run 04-Groups\.ps1 -Execute first/, /UPNSuffixes/],
  '06-Shares.ps1': [/Assert-Feature -Name @\('FS-FileServer'\)/, /Import-RequiredModule -Name @\('SmbShare', 'Storage'\)/, /Assert-DomainController/],
  '06b-Copy-Data.ps1': [/Get-Command robocopy\.exe/, /net use/],
  '07-GPOs.ps1': [/Assert-Feature -Name @\('RSAT-AD-PowerShell', 'GPMC'\)/, /Import-RequiredModule -Name @\('ActiveDirectory', 'GroupPolicy'\)/, /SYSVOL/],
  '08-Join-Client.ps1': [/Assert-Environment -OsType Client/, /Import-RequiredModule -Name @\('Microsoft\.PowerShell\.LocalAccounts', 'DnsClient'\)/],
  '09-Entra-Sync-Prep.ps1': [/Import-RequiredModule -Name @\('ActiveDirectory'\)/, /461808/, /InstallationType/, /SystemDefaultTlsVersions/, /TotalPhysicalMemory/, /Get-ExecutionPolicy/],
  '99-Undo.ps1': [/Assert-Environment -OsType Any/, /\$moduleFor = @\{/],
};
for (const [file, res] of Object.entries(EXPECT)) {
  test('prereqs in ' + file, () => {
    const c = by(files())[file];
    for (const re of res) assert.match(c, re, file + ' missing ' + re);
    assert.deepEqual(checkPs(c), [], file);
  });
}

test('07 with LAPS checks the LAPS module is present', () => {
  const c = by(files({ lapsEnabled: true }))['07-GPOs.ps1'];
  assert.match(c, /Get-Command Update-LapsADSchema/);
  assert.match(c, /April 2023/);
});

test('every file lists its prerequisites for the page and README', () => {
  const fs = files();
  for (const f of fs.filter((x) => x.file.endsWith('.ps1') && !x.file.startsWith('Tests/') && x.file !== 'Sign-All.ps1')) assert.ok(Array.isArray(f.prereqs) && f.prereqs.length > 0, f.file);
  const readme = by(fs)['README.txt'];
  assert.match(readme, /PREREQUISITES/);
  assert.match(readme, /GPMC/);
  assert.match(readme, /Set-ExecutionPolicy -Scope Process Bypass/);
});
