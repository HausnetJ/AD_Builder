'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const G = require('../src/adgen.js');

// Build a minimal .xlsx (deflated zip) the way Excel / Sheets write it.
function zip(files) {
  const parts = [], central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameB = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw);
    const crc = zlib.crc32 ? zlib.crc32(raw) : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameB.length, 26);
    parts.push(lh, nameB, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, nameB);
    off += 30 + nameB.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}
const row = (r, cells) => '<row r="' + r + '">' + cells.join('') + '</row>';
const sheet = (rows) => '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rows.join('') + '</sheetData></worksheet>';
const book = () => zip({
  'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Project Plan" sheetId="1" r:id="rId1"/><sheet name="Users" sheetId="2" r:id="rId2"/><sheet name="Roles &amp; Groups" sheetId="3" r:id="rId3"/><sheet name="PCs" sheetId="4" r:id="rId4"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/><Relationship Id="rId4" Target="worksheets/sheet4.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>First name</t></si><si><t>Last name</t></si><si><r><t>Jo</t></r><r><t>sé</t></r></si><si><t xml:space="preserve">O&apos;Neil, &amp; Co</t></si></sst>',
  'xl/worksheets/sheet1.xml': sheet([row(1, ['<c r="A1" t="inlineStr"><is><t>ID</t></is></c>'])]),
  'xl/worksheets/sheet2.xml': sheet([
    row(1, ['<c r="A1" t="s"><v>0</v></c>', '<c r="B1" t="s"><v>1</v></c>', '<c r="C1" t="inlineStr"><is><t>Username</t></is></c>']),
    row(2, ['<c r="A2" t="s"><v>2</v></c>', '<c r="B2" t="s"><v>3</v></c>', '<c r="C2" t="str"><f>LOWER(A2)</f><v>jose</v></c>']),
    row(4, ['<c r="A4" t="inlineStr"><is><t>Ann</t></is></c>', '<c r="C4" t="inlineStr"><is><t>ann</t></is></c>']),
  ]),
  'xl/worksheets/sheet3.xml': sheet([row(1, ['<c r="A1" t="inlineStr"><is><t>Role</t></is></c>', '<c r="B1" t="inlineStr"><is><t>Local admin?</t></is></c>']), row(2, ['<c r="A2" t="inlineStr"><is><t>R1</t></is></c>', '<c r="B2" t="b"><v>1</v></c>'])]),
  'xl/worksheets/sheet4.xml': sheet([row(1, ['<c r="A1" t="inlineStr"><is><t>Size</t></is></c>']), row(2, ['<c r="A2"><v>45</v></c>'])]),
});

test('readXlsx: sheets in order with shared, inline, rich, formula, boolean and number cells', async () => {
  const sheets = await G.readXlsx(book());
  assert.deepEqual(sheets.map((s) => s.name), ['Project Plan', 'Users', 'Roles & Groups', 'PCs']);
  const users = sheets[1].rows;
  assert.deepEqual(users[0], ['First name', 'Last name', 'Username']);
  assert.deepEqual(users[1], ['José', "O'Neil, & Co", 'jose']);
  assert.deepEqual(users[2], ['', '', '']);            // row 3 missing in the file: kept as blank
  assert.deepEqual(users[3], ['Ann', '', 'ann']);
  assert.deepEqual(sheets[2].rows[1], ['R1', 'TRUE']);
  assert.deepEqual(sheets[3].rows[1], ['45']);
});

test('xlsxToTabs: matches sheet names to tabs, ignores the rest, output parses back', async () => {
  const r = await G.xlsxToTabs(book());
  assert.deepEqual(Object.keys(r.csv).sort(), ['pcs', 'roles', 'users']);
  assert.deepEqual(r.ignored, ['Project Plan']);
  const users = G.parseCSV(r.csv.users);
  assert.deepEqual(users.headers, ['First name', 'Last name', 'Username']);
  assert.equal(users.rows.length, 2);
  assert.equal(users.rows[0]['Last name'], "O'Neil, & Co");
});

test('readXlsx: rejects files that are not workbooks', async () => {
  await assert.rejects(() => G.readXlsx(new Uint8Array([1, 2, 3, 4])), /not an .xlsx/);
});

test('xlsxToTabs: reads the Client Settings sheet into typed settings', async () => {
  const cell = (ref, v) => '<c r="' + ref + '" t="inlineStr"><is><t>' + v + '</t></is></c>';
  const bytes = zip({
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Client Settings" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet([
      row(1, [cell('A1', 'Setting'), cell('B1', 'Key'), cell('C1', 'Value'), cell('D1', 'Notes')]),
      row(2, [cell('A2', 'Client name'), cell('B2', 'clientName'), cell('C2', 'Acme Dental')]),
      row(3, [cell('A3', 'Prefix length'), cell('B3', 'prefixLength'), '<c r="C3"><v>23</v></c>']),
      row(4, [cell('A4', 'DHCP'), cell('B4', 'dhcpEnabled'), '<c r="C4" t="b"><v>0</v></c>']),
      row(5, [cell('A5', 'Printers'), cell('B5', 'printersEnabled'), '<c r="C5" t="b"><v>1</v></c>']),
      row(6, [cell('A6', 'Tenant'), cell('B6', 'tenantId')]),
      row(7, [cell('A7', 'Unknown'), cell('B7', 'notASetting'), cell('C7', 'x')]),
      row(8, [cell('A8', 'Backup time'), cell('B8', 'backupTime'), cell('C8', "'21:00")]),
    ]),
  });
  const r = await G.xlsxToTabs(bytes);
  assert.deepEqual(r.settings, { clientName: 'Acme Dental', prefixLength: 23, dhcpEnabled: false, printersEnabled: true, tenantId: '', backupTime: '21:00' });
  assert.deepEqual(r.csv, {});
  assert.deepEqual(r.ignored, []);
});
