'use strict';
// v3: Microsoft 365 / Entra settings for any client (own tenant, shared parent tenant, federated domains)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');

const errors = (iss) => iss.filter((i) => i.level === 'error');
const has = (iss, re, level) => iss.some((i) => re.test(i.msg) && (!level || i.level === level));
const S = (o) => Object.assign(G.defaultSettings(), o || {});
const TENANT = '11111111-2222-3333-4444-555555555555';
const GUID_B64 = Buffer.from('00112233445566778899aabbccddeeff', 'hex').toString('base64');   // 16 bytes

function data(usersCsv) {
  const d = {};
  for (const t of Object.keys(SAMPLE_CSV)) d[t] = G.mapTab(t, SAMPLE_CSV[t]).rows;
  if (usersCsv) d.users = G.mapTab('users', usersCsv).rows;
  return d;
}
const CLOUD_USERS = [
  'First name,Last name,Display name,Username (sAMAccountName),UPN / Email,Department,Job title,Role,Manager,Primary PC,Existing M365 account?,Cloud UPN,Cloud account,ImmutableId,Notes',
  `Jane,Smith,Jane Smith,jane.smith,jane.smith@client.com,Accounts,Accounts Manager,Accounts - Manager,,CLT-PC01,Yes,jane.smith@client.com,Synced from old.local,${GUID_B64},`,
  'Tom,Brown,Tom Brown,tom.brown,tom.brown@client.com,Accounts,Bookkeeper,Accounts - Staff,Jane Smith,CLT-PC02,Yes,tom@client.com,Cloud only,,',
  'Ana,Lopez,Ana Lopez,ana.lopez,ana.lopez@client.com,Sales,Sales Rep,Sales - Staff,Jane Smith,CLT-PC03,No,,,,',
].join('\n');

// ---------------------------------------------------------------- 1. settings and defaults
test('defaults keep the old behaviour: own tenant, Entra Connect, soft match, AD join', () => {
  const s = G.defaultSettings();
  assert.equal(s.tenantMode, 'own');
  assert.equal(s.syncTool, 'connect');
  assert.equal(s.cloudMatch, 'soft');
  assert.equal(s.federationPlan, 'keep');
  assert.equal(s.pcJoin, 'ad');
  assert.equal(s.tenantDomain, '');
  assert.equal(s.cloudDomains, '');
  assert.deepEqual(errors(G.validateSettings(s)), []);
});

test('saved clients from before v3 get the new fields from the defaults', () => {
  const old = { clientName: 'Old client', tenantId: TENANT };
  const s = G.upgradeSettings(old);
  assert.equal(s.clientName, 'Old client');
  assert.equal(s.tenantMode, 'own');
  assert.equal(s.syncTool, 'connect');
  assert.equal(s.settingsVersion, 4);
});

test('cloud domain list: lines or semicolons, Managed or Federated, identity provider and sign-in URL', () => {
  const list = G.parseCloudDomains('client.com, Managed\ngroup.ca, Federated, ADFS, https://sts.group.ca/adfs/ls/; other.com,federated,Okta');
  assert.deepEqual(list.map((d) => [d.domain, d.auth, d.idp]), [['client.com', 'Managed', ''], ['group.ca', 'Federated', 'ADFS'], ['other.com', 'Federated', 'Okta']]);
  assert.equal(list[1].signInUrl, 'https://sts.group.ca/adfs/ls/');
  assert.deepEqual(G.parseCloudDomains(''), []);
});

// ---------------------------------------------------------------- 2. checks
test('shared tenant cannot use Entra Connect', () => {
  const iss = G.validateSettings(S({ tenantMode: 'shared', tenantId: TENANT, syncTool: 'connect' }));
  assert.ok(has(iss, /one active Entra Connect/i, 'error'));
  assert.deepEqual(errors(G.validateSettings(S({ tenantMode: 'shared', tenantId: TENANT, syncTool: 'cloudSync' }))), []);
});

test('hybrid join needs Entra Connect', () => {
  assert.ok(has(G.validateSettings(S({ syncTool: 'cloudSync', pcJoin: 'hybrid' })), /Hybrid join needs Entra Connect/i, 'error'));
  assert.deepEqual(errors(G.validateSettings(S({ syncTool: 'connect', pcJoin: 'hybrid' }))), []);
});

test('no tenant means no sync, no matching and no Entra join', () => {
  assert.ok(has(G.validateSettings(S({ tenantMode: 'none', syncTool: 'connect' })), /needs a Microsoft 365 tenant/i, 'error'));
  assert.ok(has(G.validateSettings(S({ tenantMode: 'none', syncTool: 'none', pcJoin: 'entra' })), /needs a Microsoft 365 tenant/i, 'error'));
  assert.deepEqual(errors(G.validateSettings(S({ tenantMode: 'none', syncTool: 'none', cloudMatch: 'none' }))), []);
  assert.ok(has(G.validateSettings(S({ syncTool: 'none', cloudMatch: 'hard' })), /needs a sync tool/i, 'error'));
});

test('Entra join warns that Group Policy will not reach those PCs', () => {
  assert.ok(has(G.validateSettings(S({ pcJoin: 'entra', tenantId: TENANT })), /Group Policy/i, 'warn'));
});

test('tenant ID and domain formats; a shared tenant needs its ID', () => {
  assert.ok(has(G.validateSettings(S({ tenantId: 'not-a-guid' })), /tenant ID must be a GUID/i, 'error'));
  assert.ok(has(G.validateSettings(S({ tenantDomain: 'bad domain' })), /tenant primary domain/i, 'error'));
  assert.ok(has(G.validateSettings(S({ tenantMode: 'shared', syncTool: 'cloudSync', tenantId: '' })), /tenant ID/i, 'error'));
  assert.ok(has(G.validateSettings(S({ tenantId: '' })), /tenant ID is blank/i, 'warn'));
});

test('bad cloud domain lines are errors', () => {
  assert.ok(has(G.validateSettings(S({ cloudDomains: 'client.com, Sometimes' })), /Managed or Federated/i, 'error'));
  assert.ok(has(G.validateSettings(S({ cloudDomains: 'not a domain, Managed' })), /not a domain name/i, 'error'));
});

test('UPN suffix on a federated domain warns and names the identity provider; unverified suffix warns', () => {
  const fed = G.validateSettings(S({ upnSuffix: 'group.ca', cloudDomains: 'group.ca, Federated, ADFS' }));
  assert.ok(has(fed, /federated.*ADFS/i, 'warn'));
  const missing = G.validateSettings(S({ upnSuffix: 'client.com', cloudDomains: 'other.com, Managed' }));
  assert.ok(has(missing, /not a verified domain/i, 'warn'));
  assert.deepEqual(errors(fed), []);
});

test('Federated domain with "move to managed" plan adds no error', () => {
  assert.deepEqual(errors(G.validateSettings(S({ cloudDomains: 'client.com, Federated, Okta', federationPlan: 'managed' }))), []);
  assert.ok(has(G.validateSettings(S({ federationPlan: 'sometimes' })), /Federation plan/i, 'error'));
});

// ---------------------------------------------------------------- 3. users columns, model and import
test('Users tab reads Cloud UPN, Cloud account and ImmutableId', () => {
  const { model: m, issues } = G.buildModel(S({ tenantId: TENANT }), data(CLOUD_USERS));
  assert.deepEqual(errors(issues), []);
  const jane = m.users.find((u) => u.sam === 'jane.smith');
  assert.equal(jane.cloudKind, 'synced');
  assert.equal(jane.immutableId, GUID_B64);
  assert.equal(m.users.find((u) => u.sam === 'tom.brown').cloudKind, 'cloud');
  assert.equal(m.users.find((u) => u.sam === 'ana.lopez').cloudKind, 'none');
});

test('ImmutableId must decode to 16 bytes', () => {
  const bad = CLOUD_USERS.replace(GUID_B64, 'ZW1wMTIz');   // "emp123": anchored on another attribute
  const m = G.buildModel(S({ cloudMatch: 'hard', tenantId: TENANT }), data(bad));
  assert.ok(has(m.issues, /ImmutableId .* 16-byte/i, 'error'));
});

test('hard match: synced account without ImmutableId is an error; soft match only warns', () => {
  const noId = CLOUD_USERS.replace(GUID_B64, '');
  assert.ok(has(G.buildModel(S({ cloudMatch: 'hard', tenantId: TENANT }), data(noId)).issues, /no ImmutableId/i, 'error'));
  assert.ok(has(G.buildModel(S({ cloudMatch: 'soft', tenantId: TENANT }), data(noId)).issues, /synced from another directory/i, 'warn'));
});

test('cloud UPN different from the new UPN warns (soft match would make a duplicate)', () => {
  const m = G.buildModel(S({ tenantId: TENANT }), data(CLOUD_USERS));
  assert.ok(has(m.issues, /Cloud UPN tom@client.com differs/i, 'warn'));
});

test('a user UPN on a federated domain other than the main suffix warns once per domain', () => {
  const csv = CLOUD_USERS.replace('ana.lopez@client.com', 'ana.lopez@group.ca');
  const m = G.buildModel(S({ tenantId: TENANT, cloudDomains: 'client.com, Managed\ngroup.ca, Federated, ADFS' }), data(csv));
  assert.equal(m.issues.filter((i) => /federated/i.test(i.msg)).length, 1);
});

test('tenant-users.csv import fills the three cloud columns by email, UPN or proxy address', () => {
  const tenant = [
    '"UserPrincipalName","Mail","ProxyAddresses","AccountSource","OnPremisesImmutableId"',
    `"jane.smith@client.com","jane.smith@client.com","SMTP:jane.smith@client.com","Synced from old.local","${GUID_B64}"`,
    '"tom@client.com","tom@client.com","SMTP:tom@client.com; smtp:tom.brown@client.com","Cloud only",""',
  ].join('\n');
  const r = G.mergeTenantUsers(SAMPLE_CSV.users, tenant);
  assert.equal(r.matched, 2);
  assert.equal(r.unmatched, 1);
  const rows = G.mapTab('users', r.csv).rows;
  assert.equal(rows[0].cloudUpn, 'jane.smith@client.com');
  assert.equal(rows[0].immutableId, GUID_B64);
  assert.equal(rows[1].cloudUpn, 'tom@client.com');
  assert.equal(rows[1].cloudAccount, 'Cloud only');
  assert.equal(rows[2].cloudAccount, 'None');
  // running it twice changes nothing
  assert.equal(G.mergeTenantUsers(r.csv, tenant).csv, r.csv);
});

test('tenant-domains.csv import becomes the cloud domain list', () => {
  const csv = [
    '"Domain","AuthenticationType","IsVerified","IsDefault","SupportedServices","FederationIssuerUri","FederationSignInUri","FederationDisplayName"',
    '"group.ca","Federated","True","True","Email","http://sts.group.ca/adfs/services/trust","https://sts.group.ca/adfs/ls/","ADFS"',
    '"client.com","Managed","True","False","",,,',
    '"group.onmicrosoft.com","Managed","True","False","",,,',
    '"pending.com","Managed","False","False","",,,',
  ].join('\n');
  const out = G.cloudDomainsFromTenantCsv(csv);
  const list = G.parseCloudDomains(out);
  assert.deepEqual(list.map((d) => d.domain), ['group.ca', 'client.com', 'group.onmicrosoft.com']);
  assert.equal(list[0].idp, 'ADFS');
  assert.equal(list[0].signInUrl, 'https://sts.group.ca/adfs/ls/');
});

test('Users CSV template has the new columns', () => {
  const headers = G.TEMPLATES.users.map((x) => x[0]);
  for (const h of ['Cloud UPN', 'Cloud account', 'ImmutableId']) assert.ok(headers.includes(h), h);
});

// ---------------------------------------------------------------- 4-6. scripts
const gen = (o, usersCsv) => {
  const { model, issues } = G.buildModel(S(Object.assign({ tenantId: TENANT }, o)), data(usersCsv || CLOUD_USERS));
  assert.deepEqual(errors(issues), []);
  return G.generateAll(model, { generatedAt: '2026-12-15 00:00:00' });
};
const file = (files, name) => files.find((f) => f.file === name);

test('09 follows the sync tool: Connect, Cloud Sync, or left out', () => {
  const c = file(gen({ syncTool: 'connect' }), '09-Entra-Sync-Prep.ps1');
  assert.match(c.content, /Entra Connect Sync/);
  assert.match(c.content, /\$SyncTool = 'connect'/);
  const cs = file(gen({ tenantMode: 'shared', syncTool: 'cloudSync' }), '09-Entra-Sync-Prep.ps1');
  assert.match(cs.content, /\$SyncTool = 'cloudSync'/);
  assert.match(cs.content, /provisioning agent/i);
  assert.equal(file(gen({ tenantMode: 'none', syncTool: 'none', cloudMatch: 'none' }), '09-Entra-Sync-Prep.ps1'), undefined);
});

test('09 carries the cloud domains and checks federated UPNs and the hybrid join SCP', () => {
  const f = file(gen({ cloudDomains: 'client.com, Federated, ADFS, https://sts.client.com/adfs/ls/', pcJoin: 'hybrid' }), '09-Entra-Sync-Prep.ps1');
  assert.match(f.content, /Federated/);
  assert.match(f.content, /sts\.client\.com/);
  assert.match(f.content, /62a0ff2e-97b9-4513-943f-0d221bd30080/);   // device registration SCP
});

test('09b is generated only for hard match with a sync tool, and stamps mS-DS-ConsistencyGuid with undo', () => {
  assert.equal(file(gen({ cloudMatch: 'soft' }), '09b-Match-Cloud-Users.ps1'), undefined);
  const f = file(gen({ cloudMatch: 'hard' }), '09b-Match-Cloud-Users.ps1');
  assert.ok(f);
  assert.match(f.content, /mS-DS-ConsistencyGuid/);
  assert.match(f.content, new RegExp(GUID_B64.replace(/[+/=]/g, '\\$&')));
  assert.match(f.content, /Type = 'ConsistencyGuid'/);
  assert.doesNotMatch(f.content, /tom\.brown'.*Anchor/);   // cloud-only users are not stamped
  const undo = file(gen({ cloudMatch: 'hard' }), '99-Undo.ps1');
  assert.match(undo.content, /'ConsistencyGuid'/);
});

test('08 join modes: AD only, hybrid check, Entra join without AD join', () => {
  const ad = file(gen({ pcJoin: 'ad' }), '08-Join-Client.ps1').content;
  assert.match(ad, /Add-Computer/);
  assert.doesNotMatch(ad, /dsregcmd/);
  const hy = file(gen({ pcJoin: 'hybrid' }), '08-Join-Client.ps1').content;
  assert.match(hy, /Add-Computer/);
  assert.match(hy, /dsregcmd/);
  const en = file(gen({ pcJoin: 'entra', syncTool: 'cloudSync' }), '08-Join-Client.ps1').content;
  assert.doesNotMatch(en, /Add-Computer/);
  assert.match(en, /dsregcmd/);
  assert.match(en, /AzureAdJoined/);
});

test('federation plan "managed" adds the manual cut-over steps to the README', () => {
  const r = file(gen({ cloudDomains: 'client.com, Federated, Okta', federationPlan: 'managed' }), 'README.txt').content;
  assert.match(r, /managed sign-in/i);
  assert.match(r, /Okta/);
});

// ---------------------------------------------------------------- 7. nothing hard-coded to one client
// Only example domains and the Microsoft / vendor hosts the scripts use may appear in the shipped code.
const ALLOWED_DOMAINS = /^(?:[a-z0-9-]+\.)*(?:client\.com|group\.com|contoso\.com|onmicrosoft\.com|windows\.com|windows\.net|msappproxy\.net|system\.net|digicert\.com|ntp\.org|googleapis\.com|dev\.org|pc\.local|old\.local)$/;
test('no client domain is hard-coded in the builder, the prep tool or the M365 export', () => {
  const dirs = ['src', 'tools', 'm365'];
  for (const d of dirs) for (const f of fs.readdirSync(path.join(__dirname, '..', d))) {
    if (!/\.(js|html|ps1|txt)$/.test(f)) continue;
    const text = fs.readFileSync(path.join(__dirname, '..', d, f), 'utf8').replace(/\\[nrt]/g, ' ').toLowerCase();
    const found = (text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ca|com|net|org|io|local)\b/g) || []).filter((x) => !ALLOWED_DOMAINS.test(x));
    assert.deepEqual([...new Set(found)], [], d + '/' + f);
  }
});
