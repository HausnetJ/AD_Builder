'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');

const SHEET_HEADERS = {
  users: 'First name,Last name,Display name,Username (sAMAccountName),UPN / Email,Department,Job title,Role,Manager,Primary PC,Existing M365 account?,Cloud UPN,Cloud account,ImmutableId,Notes',
  departments: 'Department,Dept manager,OU path,Dept security group,Dept share,Drive letter,Notes',
  roles: 'Role,Department,Role group (Global),Shares - Read/Write,Shares - Read only,Apps needed,Local admin?,Notes',
  shares: 'Share name,Server path,UNC path,Drive letter,Owner dept,RW group (Domain Local),RO group (Domain Local),Current source location,Data size (GB),Access-based enum?,Notes',
  pcs: 'Current PC name,New PC name,Assigned user,Windows edition,Local username,Pro/Enterprise?,Local admin pwd known?,BitLocker key saved?,Profile backed up?,Domain joined?,Profile migrated?,User verified?,Notes',
};

test('templates: headers match the project sheet tabs exactly', () => {
  for (const [tab, h] of Object.entries(SHEET_HEADERS)) assert.equal(G.csvTemplate(tab).split('\n')[0], h, tab);
});

test('templates: read back with no rows and no missing-column errors', () => {
  for (const tab of Object.keys(SHEET_HEADERS)) {
    const r = G.mapTab(tab, G.csvTemplate(tab));
    assert.equal(r.rows.length, 0, tab);
    assert.deepEqual(r.issues, [], tab);
  }
});

test('templates: with example rows, the examples parse and are flagged as examples', () => {
  for (const tab of Object.keys(SHEET_HEADERS)) {
    const r = G.mapTab(tab, G.csvTemplate(tab, { example: true }));
    assert.equal(r.rows.length, 1, tab);
    assert.match(r.rows[0].notes, /example row/i, tab);
  }
});

test('toCsv: quotes commas, quotes and line breaks; round-trips through parseCSV', () => {
  const headers = ['a', 'b', 'c'];
  const rows = [{ a: 'x, y', b: 'say "hi"', c: 'l1\nl2' }, { a: '', b: '=SUM(1)', c: 'plain' }];
  const text = G.toCsv(headers, rows);
  const back = G.parseCSV(text);
  assert.deepEqual(back.headers, headers);
  assert.equal(back.rows[0].a, 'x, y');
  assert.equal(back.rows[0].b, 'say "hi"');
  assert.equal(back.rows[0].c, 'l1\nl2');
  // spreadsheet formula injection is neutralised
  assert.equal(back.rows[1].b, "'=SUM(1)");
});

test('tabCsv: re-exports pasted tab-separated data as CSV, keeping all columns', () => {
  const text = G.tabCsv('pcs', 'Current PC name\tNew PC name\tExtra\nPC1\tCLT-01\tz\n');
  assert.equal(text.split('\n')[0], 'Current PC name,New PC name,Extra');
  assert.equal(text.split('\n')[1], 'PC1,CLT-01,z');
});

test('csvBytes: UTF-8 BOM and CRLF so Excel opens names with accents correctly', () => {
  const b = G.csvBytes('a,b\nJosé,1\n');
  assert.deepEqual(Array.from(b.slice(0, 3)), [0xef, 0xbb, 0xbf]);
  assert.equal(Buffer.from(b.slice(3)).toString('utf8'), 'a,b\r\nJosé,1\r\n');
});
