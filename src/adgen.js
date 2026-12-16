/* AD migration script generator - core library.
 * Pure functions only: parse -> validate -> model -> PowerShell text.
 * Runs in Node (tests) and in the browser (window.ADGen). No network, no storage. */
(function (root, factory) {
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) { require('./generators.js')(lib); module.exports = lib; }
  else root.ADGen = lib;   // in the page, generators.js is loaded next and installs itself
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ======================================================================
  // CSV
  // ======================================================================
  function parseCSV(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const firstLine = text.split(/\r?\n/, 1)[0] || '';
    const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
    const records = [];
    let row = [], field = '', inQ = false, i = 0;
    while (i < text.length) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"' && field === '') { inQ = true; i++; continue; }
      if (c === delim) { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(field); records.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); records.push(row); }
    if (!records.length) return { headers: [], rows: [] };
    const headers = records[0].map((h) => h.trim());
    const rows = [];
    for (let r = 1; r < records.length; r++) {
      const rec = records[r];
      if (rec.every((v) => String(v).trim() === '')) continue;
      const o = { _row: r + 1 };
      headers.forEach((h, k) => { o[h] = (rec[k] === undefined ? '' : String(rec[k])).trim(); });
      rows.push(o);
    }
    return { headers, rows };
  }

  // ======================================================================
  // Tab column specs (headers as in the project template sheet)
  // ======================================================================
  const TABS = {
    users: {
      label: 'Users',
      cols: {
        first: ['First name', 'Given name', 'First'],
        last: ['Last name', 'Surname', 'Last'],
        display: ['Display name'],
        sam: ['Username (sAMAccountName)', 'Username', 'sAMAccountName', 'Logon name'],
        upn: ['UPN / Email', 'UPN', 'Email', 'UserPrincipalName'],
        dept: ['Department', 'Dept'],
        title: ['Job title', 'Title'],
        role: ['Role'],
        manager: ['Manager'],
        pc: ['Primary PC', 'PC'],
        m365: ['Existing M365 account?', 'M365'],
        cloudUpn: ['Cloud UPN', 'Cloud username'],
        cloudAccount: ['Cloud account', 'Account source', 'AccountSource'],
        immutableId: ['ImmutableId', 'OnPremisesImmutableId', 'Immutable ID'],
        notes: ['Notes'],
      },
      required: ['first', 'last', 'sam', 'upn', 'dept', 'role'],
    },
    departments: {
      label: 'Departments',
      cols: {
        name: ['Department', 'Name'],
        manager: ['Dept manager', 'Manager'],
        ouPath: ['OU path'],
        group: ['Dept security group', 'Security group', 'Group'],
        share: ['Dept share', 'Share'],
        drive: ['Drive letter'],
        notes: ['Notes'],
      },
      required: ['name'],
    },
    roles: {
      label: 'Roles & Groups',
      cols: {
        name: ['Role'],
        dept: ['Department'],
        group: ['Role group (Global)', 'Role group', 'Group'],
        rw: ['Shares - Read/Write', 'Shares RW', 'Read/Write'],
        ro: ['Shares - Read only', 'Shares RO', 'Read only'],
        apps: ['Apps needed', 'Apps'],
        localAdmin: ['Local admin?', 'Local admin'],
        notes: ['Notes'],
      },
      required: ['name', 'group'],
    },
    shares: {
      label: 'File Shares',
      cols: {
        name: ['Share name', 'Share', 'Name'],
        path: ['Server path', 'Path'],
        unc: ['UNC path', 'UNC'],
        drive: ['Drive letter', 'Drive'],
        ownerDept: ['Owner dept', 'Owner'],
        rwGroup: ['RW group (Domain Local)', 'RW group'],
        roGroup: ['RO group (Domain Local)', 'RO group'],
        source: ['Current source location', 'Source'],
        sizeGb: ['Data size (GB)', 'Size'],
        abe: ['Access-based enum?', 'ABE'],
        notes: ['Notes'],
      },
      required: ['name', 'rwGroup'],
    },
    pcs: {
      label: 'PCs',
      cols: {
        currentName: ['Current PC name', 'Current name'],
        newName: ['New PC name', 'New name'],
        user: ['Assigned user', 'User'],
        edition: ['Windows edition', 'Edition', 'OS'],
        localUser: ['Local username', 'Local user', 'Local account'],
        notes: ['Notes'],
      },
      required: ['currentName', 'newName'],
    },
    printers: {
      label: 'Printers',
      optional: 'printersEnabled',
      cols: {
        name: ['Printer name', 'Printer'],
        share: ['Share name'],
        ip: ['IP address', 'IP'],
        mac: ['MAC address', 'MAC'],
        driver: ['Driver name', 'Driver'],
        inf: ['Driver INF path', 'INF path', 'INF'],
        location: ['Location'],
        groups: ['Groups', 'Who gets it'],
        isDefault: ['Default?', 'Default'],
        notes: ['Notes'],
      },
      required: ['name', 'share', 'ip', 'driver', 'groups'],
    },
    serviceAccounts: {
      label: 'Service Accounts',
      optional: 'serviceAccountsEnabled',
      cols: {
        name: ['Account name', 'Name'],
        type: ['Type'],
        description: ['Description', 'Purpose'],
        hosts: ['Hosts allowed', 'Hosts'],
        groups: ['Groups'],
        rw: ['Shares - Read/Write', 'Shares RW'],
        notes: ['Notes'],
      },
      required: ['name', 'type'],
    },
  };
  const BASE_TABS = ['users', 'departments', 'roles', 'shares', 'pcs'];
  function tabsFor(s) {
    return BASE_TABS.concat(Object.keys(TABS).filter((t) => TABS[t].optional && s && s[TABS[t].optional]));
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // ======================================================================
  // CSV templates and export (headers match the project template sheet)
  // ======================================================================
  const TEMPLATES = {
    users: [
      ['First name', 'Jane'], ['Last name', 'Smith'], ['Display name', 'Jane Smith'], ['Username (sAMAccountName)', 'jane.smith'],
      ['UPN / Email', 'jane.smith@client.com'], ['Department', 'Accounts'], ['Job title', 'Accounts Manager'], ['Role', 'Accounts - Manager'],
      ['Manager', ''], ['Primary PC', 'CLT-PC01'], ['Existing M365 account?', 'Yes'],
      ['Cloud UPN', 'jane.smith@client.com'], ['Cloud account', 'Cloud only'], ['ImmutableId', ''], ['Notes', '(example row - delete)'],
    ],
    departments: [
      ['Department', 'Accounts'], ['Dept manager', 'Jane Smith'], ['OU path', ''], ['Dept security group', 'GG_Accounts_Staff'],
      ['Dept share', 'Accounts'], ['Drive letter', 'S:'], ['Notes', '(example row - delete)'],
    ],
    roles: [
      ['Role', 'Accounts - Manager'], ['Department', 'Accounts'], ['Role group (Global)', 'GG_Accounts_Managers'], ['Shares - Read/Write', 'Accounts, Company'],
      ['Shares - Read only', ''], ['Apps needed', 'Xero, Excel'], ['Local admin?', 'No'], ['Notes', '(example row - delete)'],
    ],
    shares: [
      ['Share name', 'Accounts'], ['Server path', ''], ['UNC path', ''], ['Drive letter', 'S:'], ['Owner dept', 'Accounts'],
      ['RW group (Domain Local)', 'DL_Accounts_RW'], ['RO group (Domain Local)', 'DL_Accounts_RO'], ['Current source location', '\\\\NAS01\\accounts'],
      ['Data size (GB)', '45'], ['Access-based enum?', 'Yes'], ['Notes', '(example row - delete)'],
    ],
    pcs: [
      ['Current PC name', 'DESKTOP-7H2K9'], ['New PC name', 'CLT-PC01'], ['Assigned user', 'Jane Smith'], ['Windows edition', 'Windows 11 Pro'],
      ['Local username', 'jane'], ['Pro/Enterprise?', 'TRUE'], ['Local admin pwd known?', 'TRUE'], ['BitLocker key saved?', 'FALSE'], ['Profile backed up?', 'FALSE'],
      ['Domain joined?', 'FALSE'], ['Profile migrated?', 'FALSE'], ['User verified?', 'FALSE'], ['Notes', '(example row - delete)'],
    ],
    printers: [
      ['Printer name', 'Office MFP'], ['Share name', 'Office-MFP'], ['IP address', '192.168.1.50'], ['MAC address', 'AA-BB-CC-00-11-22'],
      ['Driver name', 'HP Universal Printing PCL 6'], ['Driver INF path', ''], ['Location', 'Reception'], ['Groups', 'GG_Accounts_Staff, GG_Sales_Staff'],
      ['Default?', 'Yes'], ['Notes', '(example row - delete)'],
    ],
    serviceAccounts: [
      ['Account name', 'svc-scan'], ['Type', 'Standard'], ['Description', 'Scan to folder from the MFP'], ['Hosts allowed', ''],
      ['Groups', ''], ['Shares - Read/Write', 'Accounts'], ['Notes', '(example row - delete)'],
    ],
  };

  function csvField(v, raw) {
    let t = String(v == null ? '' : v);
    if (!raw && /^[=+\-@\t\r]/.test(t)) t = "'" + t;   // stop spreadsheets running it as a formula
    return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  function toCsv(headers, rows, opts) {
    const raw = !!(opts && opts.raw);
    const lines = [headers.map((h) => csvField(h, raw)).join(',')];
    for (const r of rows) lines.push(headers.map((h) => csvField(r[h], raw)).join(','));
    return lines.join('\n') + '\n';
  }
  function csvTemplate(tab, opts) {
    const t = TEMPLATES[tab];
    if (!t) throw new Error('Unknown tab ' + tab);
    const headers = t.map((c) => c[0]);
    const rows = opts && opts.example ? [Object.fromEntries(t)] : [];
    return toCsv(headers, rows);
  }
  // Re-export whatever was pasted for a tab (CSV or tab-separated) as clean CSV, all columns kept.
  function tabCsv(tab, text) {
    const { headers, rows } = parseCSV(text);
    if (!headers.length) return csvTemplate(tab);
    return toCsv(headers, rows);
  }
  function csvBytes(text) {
    const body = new TextEncoder().encode(String(text).replace(/\r?\n/g, '\r\n'));
    const out = new Uint8Array(body.length + 3);
    out.set([0xef, 0xbb, 0xbf]); out.set(body, 3);
    return out;
  }

  function mapTab(tab, csvText) {
    const spec = TABS[tab];
    if (!spec) throw new Error('Unknown tab ' + tab);
    const { headers, rows } = parseCSV(csvText);
    const issues = [];
    const colFor = {};
    const normHeaders = headers.map(norm);
    for (const [key, aliases] of Object.entries(spec.cols)) {
      const idx = normHeaders.findIndex((h) => aliases.some((a) => norm(a) === h));
      if (idx >= 0) colFor[key] = headers[idx];
    }
    if (headers.length) {
      for (const key of spec.required) {
        if (!colFor[key]) issues.push(issue('error', tab, null, 'Missing column "' + spec.cols[key][0] + '"'));
      }
    }
    const out = rows.map((r) => {
      const o = { _row: r._row };
      for (const key of Object.keys(spec.cols)) o[key] = colFor[key] ? r[colFor[key]] : '';
      return o;
    });
    return { rows: out, issues };
  }

  function issue(level, tab, row, msg) { return { level, tab, row, msg }; }

  // ======================================================================
  // .xlsx reader (no library): unzip + read sheets as rows of text
  // ======================================================================
  async function unzipEntries(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw new Error('This is not an .xlsx file (no zip directory found)');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const out = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('This is not an .xlsx file (bad zip directory)');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + elen + clen;
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      out[name] = { method, data: u8.subarray(start, start + csize) };
    }
    return out;
  }
  async function entryText(entry) {
    if (!entry) return null;
    if (entry.method === 0) return new TextDecoder().decode(entry.data);
    if (entry.method !== 8) throw new Error('Unsupported compression in the .xlsx file');
    const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
  }
  function xmlText(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
      return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    });
  }
  const attr = (tag, name) => { const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag); return m ? xmlText(m[1]) : null; };
  const allT = (xml) => Array.from(String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) => xmlText(m[1])).join('');
  function colIndex(ref) {
    const letters = /^([A-Z]+)/.exec(ref || '');
    if (!letters) return -1;
    let n = 0;
    for (const ch of letters[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }
  async function readXlsx(bytes) {
    const files = await unzipEntries(bytes);
    const wb = await entryText(files['xl/workbook.xml']);
    if (!wb) throw new Error('This is not an .xlsx file (no workbook inside)');
    const rels = (await entryText(files['xl/_rels/workbook.xml.rels'])) || '';
    const target = {};
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) target[attr(m[0], 'Id')] = attr(m[0], 'Target');
    const ssXml = (await entryText(files['xl/sharedStrings.xml'])) || '';
    const shared = Array.from(ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => allT(m[1]));
    const sheets = [];
    for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
      const name = attr(m[0], 'name');
      let t = target[attr(m[0], 'r:id')] || '';
      t = t.startsWith('/') ? t.slice(1) : 'xl/' + t;
      const xml = (await entryText(files[t])) || '';
      const rows = [];
      for (const r of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const rn = Number(attr(r[0], 'r')) || rows.length + 1;
        const cells = [];
        for (const c of String(r[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const tag = '<c' + c[1] + '>';
          const idx = colIndex(attr(tag, 'r'));
          const type = attr(tag, 't');
          const body = c[2] || '';
          const v = /<v>([\s\S]*?)<\/v>/.exec(body);
          let val = '';
          if (type === 's') val = v ? (shared[Number(v[1])] || '') : '';
          else if (type === 'inlineStr') val = allT(body);
          else if (type === 'b') val = v && v[1] === '1' ? 'TRUE' : 'FALSE';
          else val = v ? xmlText(v[1]) : '';
          cells[idx >= 0 ? idx : cells.length] = val;
        }
        while (rows.length < rn - 1) rows.push([]);
        rows[rn - 1] = cells;
      }
      const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
      sheets.push({ name, rows: rows.map((r) => Array.from({ length: width }, (_, i) => (r[i] == null ? '' : String(r[i])))) });
    }
    return sheets;
  }
  // Match workbook sheets to the builder's tabs by name; return each matched sheet as CSV text.
  async function xlsxToTabs(bytes) {
    const sheets = await readXlsx(bytes);
    const csv = {}, ignored = [];
    let settings = null;
    const defaults = defaultSettings();
    for (const sh of sheets) {
      if (['clientsettings', 'settings'].includes(norm(sh.name))) {
        const head = sh.rows.findIndex((r) => r.some((v) => norm(v) === 'key'));
        if (head < 0) { ignored.push(sh.name); continue; }
        const kCol = sh.rows[head].findIndex((v) => norm(v) === 'key');
        const vCol = sh.rows[head].findIndex((v) => norm(v) === 'value');
        settings = {};
        for (const r of sh.rows.slice(head + 1)) {
          const key = String(r[kCol] || '').trim();
          if (!Object.prototype.hasOwnProperty.call(defaults, key)) continue;
          let v = String(vCol >= 0 ? r[vCol] || '' : '').trim().replace(/^'/, '');
          if (typeof defaults[key] === 'boolean') settings[key] = yes(v);
          else if (typeof defaults[key] === 'number') settings[key] = v === '' ? defaults[key] : Number(v);
          else settings[key] = v;
        }
        continue;
      }
      const key = Object.keys(TABS).find((t) => norm(TABS[t].label) === norm(sh.name) || norm(t) === norm(sh.name));
      if (!key || csv[key]) { ignored.push(sh.name); continue; }
      const first = sh.rows.findIndex((r) => r.some((v) => String(v).trim()));
      if (first < 0) { ignored.push(sh.name); continue; }
      const headers = sh.rows[first].map((h) => String(h).trim());
      const rows = sh.rows.slice(first + 1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] || ''])));
      csv[key] = toCsv(headers, rows, { raw: true });   // internal hand-off: keep values exactly
    }
    return settings ? { csv, ignored, settings } : { csv, ignored };
  }


  // ======================================================================
  // Settings
  // ======================================================================
  function defaultSettings() {
    return {
      clientName: 'Client',
      rootOu: 'Client',
      domainFqdn: 'ad.client.com',
      netbios: 'CLIENT',
      upnSuffix: 'client.com',
      dcName: 'SRV01',
      dcIp: '192.168.1.10',
      prefixLength: 24,
      gateway: '192.168.1.1',
      dnsForwarders: '1.1.1.1, 8.8.8.8',
      ntpServers: 'time.windows.com, pool.ntp.org',
      dhcpEnabled: true,
      dhcpScopeName: 'LAN',
      dhcpStart: '192.168.1.100',
      dhcpEnd: '192.168.1.200',
      dhcpLeaseDays: 8,
      sharesRoot: 'D:\\Shares',
      pwMinLength: 12,
      pwHistory: 12,
      pwMaxAgeDays: 0,
      lockoutThreshold: 10,
      lockoutMinutes: 15,
      screenLockSeconds: 900,
      lapsEnabled: false,
      localAdminGroup: 'GG_PC_LocalAdmins',
      // Optional features
      planLock: true,
      passwordMode: 'shared',            // shared | random
      profileTool: 'manual',             // manual | forensitCorporate
      profwizPath: 'C:\\Tools\\Profwiz\\Profwiz.exe',
      printersEnabled: false,
      serviceAccountsEnabled: false,
      userData: 'none',                  // none | folderRedirection | oneDriveKfm
      redirectShare: 'UserData$',
      tenantId: '',
      backupEnabled: false,
      backupTarget: 'F:',
      backupTime: '21:00',
      vssTimes: '07:00, 12:00',
      secondDcEnabled: false,
      dc2Name: 'SRV02',
      dc2Ip: '192.168.1.11',
      signingEnabled: false,
      signingThumbprint: '',
      timestampServer: 'http://timestamp.digicert.com',
      pesterEnabled: true,
      // Microsoft 365 / Entra (v3). Defaults match what v2 did: own tenant, Entra Connect, match by email, AD join.
      tenantMode: 'own',                 // none | own | shared (several offices in one parent tenant)
      tenantDomain: '',                  // tenant primary domain, e.g. group.com (optional)
      cloudDomains: '',                  // one per line: domain, Managed|Federated, identity provider, sign-in URL
      syncTool: 'connect',               // none | connect | cloudSync
      cloudMatch: 'soft',                // none | soft (email/UPN) | hard (ImmutableId -> mS-DS-ConsistencyGuid)
      federationPlan: 'keep',            // keep | managed (move federated domains to managed sign-in later)
      pcJoin: 'ad',                      // ad | hybrid (AD join + Entra hybrid join) | entra (Entra join instead of AD join)
      // Office inputs and group naming patterns (v4). The patterns fill the per-office names and addresses.
      officeCode: '',                    // short office code, e.g. ALP
      officeSite: '',                    // site number, e.g. 023 (optional)
      officeSubnet: '',                  // office subnet, e.g. 192.168.23.0
      standardId: '',                    // group standard this office was made from
      standardVersion: 0,
      patDomain: 'ad.{emailDomain}',
      patDomainGroup: '{code}.ad.{tenantDomain}',   // used when the office email domain is the tenant's own domain
      patNetbios: '{CODE}',
      patRootOu: '{CODE}',
      patServer: '{site}-{CODE}-DC01',
      patServer2: '{site}-{CODE}-DC02',
      patScope: '{CODE}-LAN',
      hostGateway: 1,
      hostDc: 10,
      hostDc2: 11,
      hostDhcpStart: 100,
      hostDhcpEnd: 200,
      settingsVersion: 4,
    };
  }

  // ======================================================================
  // Group standards: every setting and template except what is per office
  // ======================================================================
  const OFFICE_INPUTS = ['clientName', 'officeCode', 'officeSite', 'upnSuffix', 'officeSubnet'];
  const OFFICE_DERIVED = ['rootOu', 'domainFqdn', 'netbios', 'dcName', 'dcIp', 'gateway', 'dhcpStart', 'dhcpEnd', 'dhcpScopeName', 'dc2Name', 'dc2Ip'];
  const PER_OFFICE = OFFICE_INPUTS.concat(OFFICE_DERIVED, ['standardId', 'standardVersion', 'settingsVersion']);
  const STANDARD_TABS = ['departments', 'roles', 'shares', 'serviceAccounts'];
  const PATTERN_KEYS = ['patDomain', 'patDomainGroup', 'patNetbios', 'patRootOu', 'patServer', 'patServer2', 'patScope'];
  const PATTERN_TOKENS = ['code', 'CODE', 'site', 'emailDomain', 'tenantDomain'];
  const normCsv = (x) => String(x || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');

  function standardSettingsOf(settings) {
    const d = defaultSettings();
    const out = {};
    for (const k of Object.keys(d)) if (!PER_OFFICE.includes(k)) out[k] = settings && k in settings ? settings[k] : d[k];
    return out;
  }
  function makeStandard(name, client, previous) {
    const csv = {};
    for (const t of STANDARD_TABS) csv[t] = String((client.csv || {})[t] || '');
    return {
      format: 'adgen-standard',
      id: previous ? previous.id : 'std-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: String(name || 'Group standard').trim() || 'Group standard',
      version: previous ? (Number(previous.version) || 0) + 1 : 1,
      updated: new Date().toISOString().slice(0, 19),
      settings: standardSettingsOf(client.settings),
      csv,
    };
  }
  function parseStandard(text) {
    let o;
    try { o = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { o = null; }
    if (!o || o.format !== 'adgen-standard' || typeof o.settings !== 'object' || !/^std-[a-z0-9]+$/.test(String(o.id || ''))) throw new Error('This file is not a group standard (.adgen-standard.json)');
    const d = defaultSettings();
    const settings = {};
    for (const k of Object.keys(o.settings)) {
      if (!(k in d) || PER_OFFICE.includes(k)) continue;
      const v = o.settings[k];
      settings[k] = typeof d[k] === 'boolean' ? !!v : typeof d[k] === 'number' ? Number(v) : String(v == null ? '' : v);
    }
    const csv = {};
    for (const t of STANDARD_TABS) csv[t] = String((o.csv || {})[t] || '');
    return { format: 'adgen-standard', id: o.id, name: String(o.name || 'Group standard'), version: Number(o.version) || 1, updated: String(o.updated || ''), settings, csv };
  }
  function subnetBase(subnet, prefix) {
    const p = String(subnet || '').trim().replace(/\/\d+$/, '').split('.').filter((x) => x !== '');
    if (p.length < 3 || p.length > 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
    const ip = ipToInt(p.slice(0, 3).concat(p[3] || '0').join('.'));
    return ip === null ? null : (ip & maskInt(Number(prefix) || 24)) >>> 0;
  }
  function fillPattern(pattern, s) {
    const code = String(s.officeCode || '').trim();
    const site = String(s.officeSite || '').trim();
    let out = String(pattern || '');
    if (!site) out = out.replace(/\{site\}[-_.]?/g, '');
    const tok = { code: code.toLowerCase(), CODE: code.toUpperCase(), site, emailDomain: String(s.upnSuffix || '').toLowerCase(), tenantDomain: String(s.tenantDomain || '').toLowerCase() };
    return out.replace(/\{(\w+)\}/g, (m, k) => (k in tok ? tok[k] : m));
  }
  // The per-office names and addresses the patterns give for these settings
  function deriveOffice(s) {
    const onGroup = s.tenantDomain && String(s.upnSuffix || '').toLowerCase() === String(s.tenantDomain).toLowerCase();
    const base = subnetBase(s.officeSubnet, s.prefixLength);
    const ip = (h) => (base === null ? '' : intToIp((base + Number(h)) >>> 0));
    return {
      rootOu: fillPattern(s.patRootOu, s), domainFqdn: fillPattern(onGroup ? s.patDomainGroup : s.patDomain, s),
      netbios: fillPattern(s.patNetbios, s), dcName: fillPattern(s.patServer, s), dc2Name: fillPattern(s.patServer2, s),
      dhcpScopeName: fillPattern(s.patScope, s),
      gateway: ip(s.hostGateway), dcIp: ip(s.hostDc), dc2Ip: ip(s.hostDc2), dhcpStart: ip(s.hostDhcpStart), dhcpEnd: ip(s.hostDhcpEnd),
    };
  }
  function applyStandard(std, inputs, csv) {
    const s = Object.assign(defaultSettings(), std.settings);
    for (const k of OFFICE_INPUTS) if (inputs && inputs[k] != null) s[k] = String(inputs[k]).trim();
    Object.assign(s, deriveOffice(s), { standardId: std.id, standardVersion: std.version });
    const out = Object.assign({}, csv || {});
    for (const t of STANDARD_TABS) out[t] = std.csv[t] || '';
    return { settings: s, csv: out };
  }
  function standardDrift(client, std) {
    const s = upgradeSettings(client.settings);
    const settings = [];
    for (const k of Object.keys(std.settings)) if (String(s[k]) !== String(std.settings[k])) settings.push({ key: k, have: s[k], want: std.settings[k] });
    const want = deriveOffice(Object.assign({}, s, std.settings));
    for (const k of OFFICE_DERIVED) if (String(s[k]) !== String(want[k])) settings.push({ key: k, have: s[k], want: want[k] });
    const tabs = STANDARD_TABS.filter((t) => normCsv((client.csv || {})[t]) !== normCsv(std.csv[t]));
    return { outdated: Number(s.standardVersion) < Number(std.version), settings, tabs };
  }
  function resetToStandard(client, std, keys) {
    const s = client.settings;
    const want = Object.assign({}, std.settings, deriveOffice(Object.assign({}, s, std.settings)));
    const all = !keys;
    for (const k of (keys || Object.keys(want))) if (k in want && !OFFICE_INPUTS.includes(k)) s[k] = want[k];
    client.csv = client.csv || {};
    for (const t of STANDARD_TABS) if (all || (keys && keys.includes('tab:' + t))) client.csv[t] = std.csv[t] || '';
    if (all) { s.standardId = std.id; s.standardVersion = std.version; }
    return client;
  }

  // Saved clients from older versions: keep their values, add anything new from the defaults.
  // SHA-256 in plain JavaScript, for browsers without crypto.subtle (pages served over plain http)
  function sha256Hex(bytes) {
    const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const len = bytes.length, total = Math.ceil((len + 9) / 64) * 64;
    const m = new Uint8Array(total);
    m.set(bytes); m[len] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor(len / 0x20000000)); dv.setUint32(total - 4, (len * 8) >>> 0);
    const w = new Uint32Array(64);
    const r = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < total; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) w[i] = (w[i - 16] + (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10))) >>> 0;
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
        const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('').toUpperCase();
  }

  function upgradeSettings(saved) {
    const s = Object.assign(defaultSettings(), saved || {});
    s.settingsVersion = 4;
    return s;
  }

  // "domain, Managed|Federated, identity provider, sign-in URL" per line (or separated by ;)
  function parseCloudDomains(text) {
    return String(text || '').split(/[\r\n;]+/).map((l) => l.trim()).filter(Boolean).map((line) => {
      const p = line.split(',').map((x) => x.trim());
      const a = (p[1] || '').toLowerCase();
      return { domain: (p[0] || '').toLowerCase(), auth: a === 'federated' ? 'Federated' : a === 'managed' ? 'Managed' : (p[1] || ''), idp: p[2] || '', signInUrl: p.slice(3).join(',').trim(), line };
    });
  }
  function cloudDomainsFromTenantCsv(csvText) {
    const { rows } = parseCSV(csvText);
    const get = (r, k) => String(r[k] || '').trim();
    return rows.filter((r) => get(r, 'Domain') && !/^false$/i.test(get(r, 'IsVerified')))
      .map((r) => {
        const fed = /^federated$/i.test(get(r, 'AuthenticationType'));
        return [get(r, 'Domain').toLowerCase(), fed ? 'Federated' : 'Managed'].concat(fed ? [get(r, 'FederationDisplayName') || 'Federated', get(r, 'FederationSignInUri')] : []).filter((x, i) => i < 2 || x).join(', ');
      }).join('\n');
  }
  function cloudKindOf(cloudAccount, m365) {
    const v = String(cloudAccount || '').trim();
    if (/^synced/i.test(v)) return 'synced';
    if (/^(none|no|-)?$/i.test(v)) return yes(m365) && !v ? 'cloud' : 'none';
    return 'cloud';
  }
  function immutableIdBytes(v) {
    const t = String(v || '').trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t) || t.length % 4) return 0;
    return t.length / 4 * 3 - (t.endsWith('==') ? 2 : t.endsWith('=') ? 1 : 0);
  }
  // Fill Cloud UPN / Cloud account / ImmutableId on the Users tab from the M365 export (tenant-users.csv).
  function mergeTenantUsers(usersCsv, tenantCsv) {
    const u = parseCSV(usersCsv), t = parseCSV(tenantCsv);
    const idx = {};
    const add = (k, r) => { k = String(k || '').trim().toLowerCase(); if (k && !idx[k]) idx[k] = r; };
    for (const r of t.rows) add(r.UserPrincipalName, r);
    for (const r of t.rows) add(r.Mail, r);
    for (const r of t.rows) for (const p of String(r.ProxyAddresses || '').split(/[;,]/)) { const m = /^\s*smtp:(.+)$/i.exec(p); if (m) add(m[1], r); }
    const headers = u.headers.slice();
    const colOf = (key) => headers.find((h) => TABS.users.cols[key].some((a) => norm(a) === norm(h)));
    const upnCol = colOf('upn');
    const cols = {};
    for (const [key, name] of [['cloudUpn', 'Cloud UPN'], ['cloudAccount', 'Cloud account'], ['immutableId', 'ImmutableId']]) {
      cols[key] = colOf(key);
      if (!cols[key]) { cols[key] = name; const at = headers.findIndex((h) => norm(h) === 'notes'); headers.splice(at >= 0 ? at : headers.length, 0, name); }
    }
    let matched = 0, unmatched = 0;
    const rows = u.rows.map((r) => {
      const o = Object.assign({}, r);
      const hit = idx[String(r[upnCol] || '').trim().toLowerCase()];
      if (hit) {
        matched++;
        o[cols.cloudUpn] = hit.UserPrincipalName || '';
        o[cols.cloudAccount] = hit.AccountSource || 'Cloud only';
        o[cols.immutableId] = hit.OnPremisesImmutableId || '';
      } else {
        unmatched++;
        o[cols.cloudUpn] = ''; o[cols.cloudAccount] = 'None'; o[cols.immutableId] = '';
      }
      return o;
    });
    return { csv: toCsv(headers, rows, { raw: true }), matched, unmatched };
  }

  const RE = {
    fqdn: /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i,
    netbios: /^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/,
    host: /^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/,
    ouName: /^[A-Za-z0-9 _&.-]{1,64}$/,
    groupName: /^[A-Za-z0-9_ .-]{1,64}$/,
    shareName: /^[A-Za-z0-9 _.-]{1,80}$/,
    sam: /^[A-Za-z0-9._-]{1,20}$/,
    email: /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/,
    localPath: /^[A-Za-z]:\\[^'"`$*?<>|]*$/,
    srcPath: /^(\\\\[^'"`$*?<>|]+|[A-Za-z]:\\[^'"`$*?<>|]*)$/,
    text: /^[^"`$\r\n]*$/,   // free text embedded in scripts (quotes are escaped separately)
  };

  function ipToInt(ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim());
    if (!m) return null;
    const p = m.slice(1).map(Number);
    if (p.some((x) => x > 255)) return null;
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
  }
  function intToIp(n) { return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); }
  function maskInt(prefix) { return prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0); }
  function splitList(s) { return String(s || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean); }

  function validateSettings(s) {
    const out = [];
    const err = (m) => out.push(issue('error', 'settings', null, m));
    const warn = (m) => out.push(issue('warn', 'settings', null, m));
    if (!RE.fqdn.test(s.domainFqdn || '')) err('AD domain name must be a full name with a dot, e.g. ad.client.com');
    else if (/\.local$/i.test(s.domainFqdn)) warn('AD domain ends in .local; Microsoft recommends a subdomain of a domain you own (e.g. ad.client.com)');
    if (!RE.netbios.test(s.netbios || '')) err('NetBIOS name must be 1-15 letters, digits or hyphens');
    if (!RE.ouName.test(s.rootOu || '')) err('Root OU name may only use letters, digits, spaces and _ & . -');
    if (!RE.fqdn.test(s.upnSuffix || '')) err('UPN suffix must be a domain name, e.g. client.com');
    if (!RE.host.test(s.dcName || '')) err('Server name must be 1-15 letters, digits or hyphens');
    if (!RE.localPath.test(s.sharesRoot || '')) err('Shares root must be a local path such as D:\\Shares');
    if (!RE.groupName.test(s.localAdminGroup || '')) err('Local admin group name is not valid');
    const dc = ipToInt(s.dcIp);
    const gw = ipToInt(s.gateway);
    const pfx = Number(s.prefixLength);
    if (dc === null) err('DC IP address is not a valid IPv4 address');
    if (gw === null) err('Gateway is not a valid IPv4 address');
    if (!(pfx >= 8 && pfx <= 30)) err('Prefix length must be between 8 and 30');
    for (const f of splitList(s.dnsForwarders)) if (ipToInt(f) === null) err('DNS forwarder "' + f + '" is not a valid IPv4 address');
    if (!splitList(s.ntpServers).length) err('Add at least one NTP server');
    if (dc !== null && gw !== null && pfx >= 8 && pfx <= 30) {
      const m = maskInt(pfx);
      if ((dc & m) !== (gw & m)) err('DC IP and gateway are not in the same subnet');
      if (s.dhcpEnabled) {
        const a = ipToInt(s.dhcpStart), b = ipToInt(s.dhcpEnd);
        if (a === null || b === null) err('DHCP start and end must be valid IPv4 addresses');
        else {
          if (a > b) err('DHCP start must come before DHCP end');
          if ((a & m) !== (dc & m) || (b & m) !== (dc & m)) err('DHCP range is not in the server\'s subnet');
          if (dc >= a && dc <= b) err('DC IP is inside the DHCP range');
          if (gw >= a && gw <= b) err('Gateway is inside the DHCP range');
        }
        if (!RE.text.test(s.dhcpScopeName || '') || !s.dhcpScopeName) err('DHCP scope name is required');
      }
    }
    const n = (k) => Number(s[k]);
    if (!(n('pwMinLength') >= 1 && n('pwMinLength') <= 128)) err('Minimum password length must be 1-128');
    else if (n('pwMinLength') < 8) warn('Minimum password length under 8 is weak');
    if (!(n('pwHistory') >= 0 && n('pwHistory') <= 24)) err('Password history must be 0-24');
    if (!(n('pwMaxAgeDays') >= 0 && n('pwMaxAgeDays') <= 999)) err('Max password age must be 0-999 days (0 = never expires)');
    if (!(n('lockoutThreshold') >= 0 && n('lockoutThreshold') <= 999)) err('Lockout threshold must be 0-999');
    if (!(n('lockoutMinutes') >= 1 && n('lockoutMinutes') <= 99999)) err('Lockout duration must be at least 1 minute');
    if (!(n('screenLockSeconds') >= 60 && n('screenLockSeconds') <= 599940)) err('Screen lock must be 60 seconds or more');
    if (!(n('dhcpLeaseDays') >= 1 && n('dhcpLeaseDays') <= 999)) { if (s.dhcpEnabled) err('DHCP lease must be 1-999 days'); }

    // ---- optional features
    if (!['shared', 'random'].includes(s.passwordMode)) err('Initial password mode must be shared or random');
    if (!['manual', 'forensitCorporate'].includes(s.profileTool)) err('Profile migration must be manual or ForensiT Corporate');
    if (s.profileTool === 'forensitCorporate' && !/^[A-Za-z]:\\[^'"`$*?<>|]*\.exe$/i.test(s.profwizPath || '')) err('Profwiz path must be a full path such as C:\\Tools\\Profwiz\\Profwiz.exe');
    if (!['none', 'folderRedirection', 'oneDriveKfm'].includes(s.userData)) err('User data option is not valid');
    const guidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (s.tenantId && !guidRe.test(s.tenantId)) err('Microsoft 365 tenant ID must be a GUID (Entra admin centre > Overview)');
    else if (s.userData === 'oneDriveKfm' && !s.tenantId) err('OneDrive Known Folder Move needs the Microsoft 365 tenant ID (a GUID from Entra admin centre > Overview)');
    if (s.userData === 'folderRedirection' && !/^[A-Za-z0-9 _.-]{1,79}\$?$/.test(s.redirectShare || '')) err('Folder redirect share name may only use letters, digits, spaces and _ . - (a $ at the end hides it)');
    if (s.backupEnabled) {
      if (!/^([A-Za-z]:|\\\\[^\\'"`$*?<>|]+\\[^'"`$*?<>|]+)$/.test(s.backupTarget || '')) err('Backup target must be a drive letter such as E: or a UNC path such as \\\\NAS01\\backup');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.backupTime || '')) err('Backup time must be 24-hour, like 21:00');
      const times = splitList(s.vssTimes);
      if (!times.length || times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) err('Shadow copy times must be 24-hour times like 07:00, 12:00');
    }
    if (s.secondDcEnabled) {
      if (!RE.host.test(s.dc2Name || '') || String(s.dc2Name).toLowerCase() === String(s.dcName).toLowerCase()) err('Second DC name must be a valid computer name, different from the first DC');
      const d2 = ipToInt(s.dc2Ip);
      const m2 = maskInt(Number(s.prefixLength) || 24);
      if (d2 === null) err('Second DC IP is not a valid IPv4 address');
      else if (d2 === ipToInt(s.dcIp)) err('Second DC IP must differ from the first DC IP');
      else if (dc !== null && (d2 & m2) !== (dc & m2)) err('Second DC IP is not in the server subnet');
      else if (s.dhcpEnabled && ipToInt(s.dhcpStart) !== null && d2 >= ipToInt(s.dhcpStart) && d2 <= ipToInt(s.dhcpEnd)) err('Second DC IP is inside the DHCP range');
    }
    if (s.signingEnabled && s.signingThumbprint && !/^[0-9a-f]{40}$/i.test(String(s.signingThumbprint).replace(/\s/g, ''))) err('Signing certificate thumbprint must be 40 hex characters, or blank to use the first code-signing certificate found');
    if (s.signingEnabled && !/^https?:\/\/[^\s'"`$]+$/.test(s.timestampServer || '')) err('Timestamp server must be a URL');

    // ---- office inputs and naming patterns
    if (s.officeCode && !/^[A-Za-z0-9]{1,10}$/.test(s.officeCode)) err('Office code must be 1-10 letters or digits');
    if (s.officeSite && !/^[A-Za-z0-9]{1,6}$/.test(s.officeSite)) err('Site number must be 1-6 letters or digits');
    for (const k of PATTERN_KEYS) {
      const bad = (String(s[k] || '').match(/\{(\w*)\}/g) || []).map((x) => x.slice(1, -1)).filter((x) => !PATTERN_TOKENS.includes(x));
      if (bad.length) err('Pattern ' + k + ' has unknown {' + bad[0] + '}; use {code}, {CODE}, {site}, {emailDomain} or {tenantDomain}');
      if (!RE.text.test(s[k] || '')) err('Pattern ' + k + ' has characters that are not allowed');
    }
    for (const k of ['hostGateway', 'hostDc', 'hostDc2', 'hostDhcpStart', 'hostDhcpEnd']) if (!(Number(s[k]) >= 1 && Number(s[k]) <= 254)) err('Host number ' + k + ' must be 1-254');
    if (Number(s.hostDhcpStart) > Number(s.hostDhcpEnd)) err('DHCP host numbers: start must come before end');

    // ---- Microsoft 365 / Entra
    if (!['none', 'own', 'shared'].includes(s.tenantMode)) err('Microsoft 365 tenant must be none, own or shared');
    if (!['none', 'connect', 'cloudSync'].includes(s.syncTool)) err('Sync tool must be none, Entra Connect or Entra Cloud Sync');
    if (!['none', 'soft', 'hard'].includes(s.cloudMatch)) err('Existing cloud accounts must be none, soft match or hard match');
    if (!['keep', 'managed'].includes(s.federationPlan)) err('Federation plan must be keep or managed');
    if (!['ad', 'hybrid', 'entra'].includes(s.pcJoin)) err('PC join must be AD, hybrid or Entra join');
    if (s.tenantDomain && !RE.fqdn.test(s.tenantDomain)) err('Microsoft 365 tenant primary domain must be a domain name, e.g. group.com');
    if (s.tenantMode === 'none') {
      if (s.syncTool !== 'none') err('Directory sync needs a Microsoft 365 tenant: set the tenant, or set the sync tool to none');
      if (s.pcJoin === 'entra') err('Entra join needs a Microsoft 365 tenant');
      if (s.userData === 'oneDriveKfm') err('OneDrive Known Folder Move needs a Microsoft 365 tenant');
    } else if (s.tenantMode === 'shared' && !s.tenantId) err('A shared parent tenant needs its tenant ID, so every office syncs to the same tenant');
    else if (!s.tenantId) warn('Microsoft 365 tenant ID is blank; fill it in before the sync step (Entra admin centre > Overview)');
    if (s.tenantMode === 'shared' && s.syncTool === 'connect') err('A shared tenant can have only one active Entra Connect server, and each office is its own forest: use Entra Cloud Sync');
    if (s.pcJoin === 'hybrid' && s.syncTool !== 'connect') err('Hybrid join needs Entra Connect (Entra Cloud Sync does not support it)');
    if (s.pcJoin === 'entra' && s.profileTool === 'forensitCorporate') warn('Profwiz profile migration is skipped with Entra join; move profiles by hand');
    if (s.pcJoin === 'entra') warn('Entra joined PCs do not join AD, so Group Policy, drive maps and printer GPOs will not reach them; manage them with Intune');
    if (s.cloudMatch === 'hard' && s.syncTool === 'none') err('Hard matching cloud accounts needs a sync tool');
    const domains = parseCloudDomains(s.cloudDomains);
    for (const d of domains) {
      if (!RE.fqdn.test(d.domain)) err('Cloud domain "' + d.domain + '" is not a domain name');
      if (!['Managed', 'Federated'].includes(d.auth)) err('Cloud domain ' + d.domain + ': sign-in type must be Managed or Federated');
      if (d.signInUrl && !/^https?:\/\/[^\s'"`$]+$/.test(d.signInUrl)) err('Cloud domain ' + d.domain + ': sign-in URL must be a URL');
      if (!RE.text.test(d.idp)) err('Cloud domain ' + d.domain + ': identity provider name has characters that are not allowed');
    }
    if (domains.length) {
      const sufDom = domains.find((d) => d.domain === String(s.upnSuffix || '').toLowerCase());
      if (!sufDom) warn('UPN suffix ' + s.upnSuffix + ' is not a verified domain in the tenant list; users would sign in to Microsoft 365 as @' + (s.tenantDomain || 'onmicrosoft.com'));
      else if (sufDom.auth === 'Federated') warn('UPN suffix ' + s.upnSuffix + ' is federated to ' + (sufDom.idp || 'another identity provider') + ': Microsoft 365 sign-in for these users goes there, so their accounts must exist and match in that system too' + (s.federationPlan === 'managed' ? ' until the domain is moved to managed sign-in' : ''));
    }
    return out;
  }

  // ======================================================================
  // Model
  // ======================================================================
  const yes = (v) => /^(y|yes|true|1|x|\u2713|\u2714)$/i.test(String(v || '').trim());
  const blank = (v) => !String(v || '').trim();
  function driveOf(v) {
    const m = /^\s*([A-Za-z])\s*:?\s*$/.exec(String(v || ''));
    return m ? m[1].toUpperCase() + ':' : null;
  }

  function buildModel(settings, data) {
    const s = settings;
    const issues = [];
    const E = (tab, row, m) => issues.push(issue('error', tab, row, m));
    const W = (tab, row, m) => issues.push(issue('warn', tab, row, m));
    data = data || {};
    const users = data.users || [], depts = data.departments || [], roles = data.roles || [];
    const shares = data.shares || [], pcs = data.pcs || [];

    for (const [tab, rows] of Object.entries({ users, departments: depts, roles, shares, pcs })) {
      for (const r of rows) if (/example row/i.test(r.notes || '')) W(tab, r._row, 'This looks like the template\'s example row; delete it if it isn\'t real');
    }

    const domainDn = String(s.domainFqdn || '').split('.').map((p) => 'DC=' + p).join(',');
    const rootDn = 'OU=' + s.rootOu + ',' + domainDn;
    const ou = {
      root: rootDn,
      users: 'OU=Users,' + rootDn,
      computers: 'OU=Computers,' + rootDn,
      groups: 'OU=Groups,' + rootDn,
      servers: 'OU=Servers,' + rootDn,
      service: 'OU=Service Accounts,' + rootDn,
    };
    const ous = [ou.root, ou.users];

    // ---- groups registry
    const groups = [];
    const groupIdx = {};
    function addGroup(name, scope, description, tab, row) {
      if (!RE.groupName.test(name)) { E(tab, row, 'Group name "' + name + '" may only use letters, digits, spaces and _ . -'); return false; }
      const k = name.toLowerCase();
      if (groupIdx[k]) {
        if (groupIdx[k].scope !== scope) E(tab, row, 'Group "' + name + '" is used as both ' + groupIdx[k].scope + ' and ' + scope);
        return true;
      }
      const g = { name, scope, description };
      groupIdx[k] = g; groups.push(g);
      return true;
    }
    addGroup(s.localAdminGroup, 'Global', 'Members are local admins on domain PCs', 'settings', null);

    // ---- departments
    const deptIdx = {};
    for (const d of depts) {
      if (blank(d.name)) { E('departments', d._row, 'Department name is blank'); continue; }
      if (!RE.ouName.test(d.name)) { E('departments', d._row, 'Department "' + d.name + '" may only use letters, digits, spaces and _ & . - (it becomes an OU)'); continue; }
      const k = d.name.toLowerCase();
      if (deptIdx[k]) { E('departments', d._row, 'Duplicate department "' + d.name + '"'); continue; }
      const dn = 'OU=' + d.name + ',' + ou.users;
      const dept = { name: d.name, ou: dn, group: null, _row: d._row, share: d.share };
      if (!blank(d.group) && addGroup(d.group, 'Global', 'Department: ' + d.name, 'departments', d._row)) dept.group = d.group;
      deptIdx[k] = dept;
      ous.push(dn);
    }
    ous.push(ou.computers, ou.groups, ou.servers, ou.service);

    // ---- shares
    const shareIdx = {};
    const letters = {};
    const outShares = [];
    for (const r of shares) {
      if (blank(r.name)) { E('shares', r._row, 'Share name is blank'); continue; }
      if (!RE.shareName.test(r.name)) { E('shares', r._row, 'Share "' + r.name + '" may only use letters, digits, spaces and _ . - (no $)'); continue; }
      const k = r.name.toLowerCase();
      if (shareIdx[k]) { E('shares', r._row, 'Duplicate share "' + r.name + '"'); continue; }
      const path = blank(r.path) ? s.sharesRoot.replace(/\\+$/, '') + '\\' + r.name : r.path;
      if (!RE.localPath.test(path)) E('shares', r._row, 'Server path "' + path + '" must be a local path like D:\\Shares\\' + r.name);
      let drive = null;
      if (!blank(r.drive)) {
        drive = driveOf(r.drive);
        if (!drive) E('shares', r._row, 'Drive letter "' + r.drive + '" is not valid');
        else if (letters[drive]) E('shares', r._row, 'Drive letter ' + drive + ' is used by both "' + letters[drive] + '" and "' + r.name + '"');
        else letters[drive] = r.name;
      }
      let rw = null, ro = null;
      if (blank(r.rwGroup)) E('shares', r._row, 'Share "' + r.name + '" needs an RW group (Domain Local)');
      else if (addGroup(r.rwGroup, 'DomainLocal', 'Modify on share ' + r.name, 'shares', r._row)) rw = r.rwGroup;
      if (!blank(r.roGroup) && addGroup(r.roGroup, 'DomainLocal', 'Read on share ' + r.name, 'shares', r._row)) ro = r.roGroup;
      if (!blank(r.source) && !RE.srcPath.test(r.source)) E('shares', r._row, 'Current source location "' + r.source + '" must be a UNC path (\\\\server\\share) or a local path');
      const sh = {
        name: r.name, path, unc: '\\\\' + s.dcName + '\\' + r.name, drive, rwGroup: rw, roGroup: ro,
        source: blank(r.source) ? null : r.source, abe: blank(r.abe) ? true : yes(r.abe), _row: r._row,
      };
      shareIdx[k] = sh; outShares.push(sh);
    }
    for (const d of Object.values(deptIdx)) {
      if (!blank(d.share) && !shareIdx[d.share.toLowerCase()]) W('departments', d._row, 'Dept share "' + d.share + '" is not on the File Shares tab');
    }

    // ---- roles
    const roleIdx = {};
    const nesting = [];
    const nestSeen = {};
    const nest = (member, group) => {
      const k = (member + '>' + group).toLowerCase();
      if (!nestSeen[k]) { nestSeen[k] = 1; nesting.push({ member, group }); }
    };
    for (const r of roles) {
      if (blank(r.name)) { E('roles', r._row, 'Role name is blank'); continue; }
      if (!RE.text.test(r.name)) { E('roles', r._row, 'Role "' + r.name + '" contains characters that are not allowed'); continue; }
      const k = r.name.toLowerCase();
      if (roleIdx[k]) { E('roles', r._row, 'Duplicate role "' + r.name + '"'); continue; }
      if (blank(r.group)) { E('roles', r._row, 'Role "' + r.name + '" needs a role group (Global)'); continue; }
      if (!addGroup(r.group, 'Global', 'Role: ' + r.name, 'roles', r._row)) continue;
      if (!blank(r.dept) && !deptIdx[r.dept.toLowerCase()]) W('roles', r._row, 'Department "' + r.dept + '" is not on the Departments tab');
      for (const [list, field] of [[splitList(r.rw), 'rwGroup'], [splitList(r.ro), 'roGroup']]) {
        for (const shName of list) {
          const sh = shareIdx[shName.toLowerCase()];
          if (!sh) { E('roles', r._row, 'Share "' + shName + '" (role "' + r.name + '") is not on the File Shares tab'); continue; }
          if (!sh[field]) { E('roles', r._row, 'Share "' + shName + '" has no ' + (field === 'rwGroup' ? 'RW' : 'RO') + ' group, needed by role "' + r.name + '"'); continue; }
          nest(r.group, sh[field]);
        }
      }
      if (yes(r.localAdmin)) nest(r.group, s.localAdminGroup);
      roleIdx[k] = { name: r.name, group: r.group };
    }

    // ---- users
    const samIdx = {}, upnIdx = {}, displayIdx = {}, cnIdx = {};
    const outUsers = [];
    const suffixes = [String(s.upnSuffix).toLowerCase(), String(s.domainFqdn).toLowerCase()];
    const cloudDomains = parseCloudDomains(s.cloudDomains);
    const fedWarned = {};
    const syncing = s.tenantMode !== 'none' && s.syncTool !== 'none';
    for (const u of users) {
      const row = u._row;
      const before = issues.length;
      if (blank(u.first) || blank(u.last)) E('users', row, 'First and last name are required');
      for (const f of ['first', 'last', 'display', 'title']) if (!RE.text.test(u[f] || '')) E('users', row, 'The ' + f + ' name field contains " ` or $ which are not allowed');
      if (blank(u.sam)) E('users', row, 'Username is blank');
      else if (u.sam.length > 20) E('users', row, 'Username "' + u.sam + '" is longer than 20 characters');
      else if (!RE.sam.test(u.sam) || /\.$/.test(u.sam)) E('users', row, 'Username "' + u.sam + '" has characters that are not allowed (use letters, digits, . _ -)');
      else if (samIdx[u.sam.toLowerCase()]) E('users', row, 'Duplicate username "' + u.sam + '" (also row ' + samIdx[u.sam.toLowerCase()]._row + ')');
      if (blank(u.upn) || !RE.email.test(u.upn)) E('users', row, 'UPN / Email "' + (u.upn || '') + '" is not a valid address');
      else {
        if (upnIdx[u.upn.toLowerCase()]) E('users', row, 'Duplicate UPN "' + u.upn + '"');
        const suf = u.upn.split('@')[1].toLowerCase();
        if (!suffixes.includes(suf)) W('users', row, 'UPN suffix "@' + suf + '" does not match the UPN suffix in settings (' + s.upnSuffix + '); it must exist in AD');
        const fd = cloudDomains.find((d) => d.domain === suf);
        if (fd && fd.auth === 'Federated' && suf !== String(s.upnSuffix).toLowerCase() && !fedWarned[suf]) {
          fedWarned[suf] = 1;
          W('users', row, '@' + suf + ' is federated to ' + (fd.idp || 'another identity provider') + ': users on it sign in to Microsoft 365 there (first seen on this row)');
        }
      }
      const cloudKind = cloudKindOf(u.cloudAccount, u.m365);
      const immutableId = String(u.immutableId || '').trim();
      const cloudUpn = String(u.cloudUpn || '').trim();
      if (immutableId && immutableIdBytes(immutableId) !== 16) E('users', row, 'ImmutableId "' + immutableId + '" is not a 16-byte GUID value; this cloud account was anchored on another attribute, so match it by hand');
      if (cloudUpn && !RE.email.test(cloudUpn)) E('users', row, 'Cloud UPN "' + cloudUpn + '" is not a valid address');
      if (syncing && cloudKind === 'synced' && !immutableId) {
        if (s.cloudMatch === 'hard') E('users', row, 'Cloud account is synced but has no ImmutableId; hard match needs it (run the M365 export and import tenant-users.csv)');
        else W('users', row, 'Cloud account is synced from another directory; matching by email will not take it over. Turn off the old sync for this user first, or use hard match');
      }
      const hardMatched = s.cloudMatch === 'hard' && immutableId;
      if (syncing && cloudUpn && u.upn && cloudUpn.toLowerCase() !== String(u.upn).toLowerCase() && !hardMatched) W('users', row, 'Cloud UPN ' + cloudUpn + ' differs from the new UPN ' + u.upn + '; matching by email needs the same address, or a duplicate account is made');
      let dept = null;
      if (blank(u.dept)) W('users', row, 'No department: the user goes in the top Users OU');
      else if (!(dept = deptIdx[u.dept.toLowerCase()])) E('users', row, 'Department "' + u.dept + '" is not on the Departments tab');
      let role = null;
      if (blank(u.role)) W('users', row, 'No role: the user gets no share access');
      else if (!(role = roleIdx[u.role.toLowerCase()])) E('users', row, 'Role "' + u.role + '" is not on the Roles & Groups tab');
      const display = blank(u.display) ? (u.first + ' ' + u.last).trim() : u.display;
      const ouKey = ((dept ? dept.ou : ou.users) + '|' + display).toLowerCase();
      if (display.length > 64) E('users', row, 'Display name is longer than 64 characters');
      else if (cnIdx[ouKey]) E('users', row, 'Display name "' + display + '" is already used in the same department (row ' + cnIdx[ouKey] + '); AD needs it unique per OU');
      const failed = issues.slice(before).some((i) => i.level === 'error');
      if (!failed) cnIdx[ouKey] = row;
      const rec = {
        first: u.first, last: u.last, display, sam: u.sam, upn: u.upn, mail: u.upn,
        dept: dept ? dept.name : (u.dept || ''), title: u.title || '', ou: dept ? dept.ou : ou.users,
        groups: [dept && dept.group, role && role.group].filter(Boolean), managerRaw: u.manager || '', managerSam: null,
        m365: yes(u.m365), cloudUpn, cloudKind, immutableId: immutableIdBytes(immutableId) === 16 ? immutableId : '', _row: row,
      };
      if (!failed) {
        samIdx[u.sam.toLowerCase()] = rec; upnIdx[u.upn.toLowerCase()] = rec;
        displayIdx[display.toLowerCase()] = rec;
        outUsers.push(rec);
      }
    }
    for (const u of outUsers) {
      if (blank(u.managerRaw)) continue;
      const m = samIdx[u.managerRaw.toLowerCase()] || displayIdx[u.managerRaw.toLowerCase()];
      if (!m) W('users', u._row, 'Manager "' + u.managerRaw + '" is not in the user list; manager will not be set');
      else if (m === u) W('users', u._row, 'User is listed as their own manager');
      else u.managerSam = m.sam;
    }

    // ---- PCs
    const outPcs = [];
    const newNames = {};
    for (const p of pcs) {
      const row = p._row;
      let bad = false;
      if (!RE.host.test(p.currentName || '')) { E('pcs', row, 'Current PC name "' + (p.currentName || '') + '" is not a valid computer name'); bad = true; }
      if (!RE.host.test(p.newName || '')) { E('pcs', row, 'New PC name "' + (p.newName || '') + '" must be 1-15 letters, digits or hyphens'); bad = true; }
      else if (newNames[p.newName.toLowerCase()]) { E('pcs', row, 'Duplicate new PC name "' + p.newName + '"'); bad = true; }
      if (/home/i.test(p.edition || '')) E('pcs', row, (p.newName || p.currentName) + ' runs Windows Home, which cannot join a domain; upgrade to Pro first');
      else if (blank(p.edition)) W('pcs', row, 'Windows edition is blank; the join script checks it on the PC');
      if (!blank(p.user) && !(samIdx[p.user.toLowerCase()] || displayIdx[p.user.toLowerCase()])) W('pcs', row, 'Assigned user "' + p.user + '" is not in the user list');
      const owner = blank(p.user) ? null : (samIdx[p.user.toLowerCase()] || displayIdx[p.user.toLowerCase()]);
      const localUser = String(p.localUser || '').trim();
      if (localUser && !/^[^"\/\[\]:;|=,+*?<>@'`$]{1,20}$/.test(localUser)) { E('pcs', row, 'Local username "' + localUser + '" is not a valid Windows account name'); bad = true; }
      if (s.profileTool === 'forensitCorporate') {
        if (!localUser) W('pcs', row, 'No Local username: profile migration for ' + (p.newName || p.currentName) + ' will be skipped');
        if (!owner) W('pcs', row, 'Assigned user must match a user on the Users tab for profile migration');
      }
      if (!bad) { newNames[p.newName.toLowerCase()] = 1; outPcs.push({ currentName: p.currentName, newName: p.newName, user: p.user || '', userSam: owner ? owner.sam : null, localUser, _row: row }); }
    }

    // ---- printers (optional)
    const outPrinters = [];
    if (s.printersEnabled) {
      const pShare = {};
      for (const r of data.printers || []) {
        const row = r._row;
        let bad = false;
        if (blank(r.name) || !RE.text.test(r.name)) { E('printers', row, 'Printer name is blank or has characters that are not allowed'); bad = true; }
        if (!RE.shareName.test(r.share || '')) { E('printers', row, 'Share name "' + (r.share || '') + '" may only use letters, digits, spaces and _ . - (no $)'); bad = true; }
        else if (pShare[r.share.toLowerCase()] || shareIdx[r.share.toLowerCase()]) { E('printers', row, 'Share name "' + r.share + '" is already used by another printer or file share'); bad = true; }
        const ip = ipToInt(r.ip);
        if (ip === null) { E('printers', row, 'IP address "' + (r.ip || '') + '" is not valid'); bad = true; }
        const inRange = s.dhcpEnabled && ip !== null && ip >= ipToInt(s.dhcpStart) && ip <= ipToInt(s.dhcpEnd);
        if (ip !== null && inRange && blank(r.mac)) W('printers', row, r.ip + ' is inside the DHCP range; add the MAC address for a reservation, or use an address outside the range');
        if (ip !== null && !inRange && !blank(r.mac) && s.dhcpEnabled) W('printers', row, r.ip + ' is outside the DHCP range, so no reservation is made; set the IP on the printer itself');
        let mac = null;
        if (!blank(r.mac)) {
          const hex = String(r.mac).replace(/[^0-9a-f]/gi, '');
          if (hex.length !== 12 || !/^[0-9A-Fa-f:.\- ]+$/.test(r.mac)) { E('printers', row, 'MAC address "' + r.mac + '" is not valid'); bad = true; }
          else mac = hex.toUpperCase().match(/../g).join('-');
        }
        if (blank(r.driver) || !RE.text.test(r.driver)) { E('printers', row, 'Driver name is required (exactly as Windows lists it)'); bad = true; }
        if (!blank(r.inf) && !RE.localPath.test(r.inf) && !RE.srcPath.test(r.inf)) { E('printers', row, 'Driver INF path "' + r.inf + '" must be a full path'); bad = true; }
        if (!RE.text.test(r.location || '')) { E('printers', row, 'Location has characters that are not allowed'); bad = true; }
        const groups = splitList(r.groups);
        if (!groups.length) { E('printers', row, 'List at least one group that gets this printer'); bad = true; }
        for (const g of groups) if (!groupIdx[g.toLowerCase()]) { E('printers', row, 'Group "' + g + '" is not defined on the Departments, Roles or File Shares tabs'); bad = true; }
        if (!bad) {
          pShare[r.share.toLowerCase()] = 1;
          outPrinters.push({ name: r.name, share: r.share, unc: '\\\\' + s.dcName + '\\' + r.share, ip: r.ip.trim(), mac, driver: r.driver, inf: blank(r.inf) ? null : r.inf,
            location: r.location || '', groups: groups.map((g) => groupIdx[g.toLowerCase()].name), isDefault: yes(r.isDefault), _row: row });
        }
      }
    }

    // ---- service accounts (optional)
    const outSvc = [];
    if (s.serviceAccountsEnabled) {
      const seen = {};
      for (const r of data.serviceAccounts || []) {
        const row = r._row;
        let bad = false;
        const type = /^gmsa$/i.test(String(r.type || '').trim()) ? 'gMSA' : (/^standard$/i.test(String(r.type || '').trim()) ? 'Standard' : null);
        if (!type) { E('serviceAccounts', row, 'Type must be Standard or gMSA'); bad = true; }
        if (type === 'gMSA' && String(r.name || '').length > 15) { E('serviceAccounts', row, 'gMSA name "' + r.name + '" must be 15 characters or fewer'); bad = true; }
        else if (!RE.sam.test(r.name || '') || /\.$/.test(r.name)) { E('serviceAccounts', row, 'Account name "' + (r.name || '') + '" must be 1-20 letters, digits, . _ -'); bad = true; }
        else if (seen[r.name.toLowerCase()] || samIdx[r.name.toLowerCase()]) { E('serviceAccounts', row, 'Account name "' + r.name + '" is already used'); bad = true; }
        if (!RE.text.test(r.description || '')) { E('serviceAccounts', row, 'Description has characters that are not allowed'); bad = true; }
        const hosts = splitList(r.hosts);
        if (type === 'gMSA' && !hosts.length) { E('serviceAccounts', row, 'A gMSA needs at least one host in Hosts allowed'); bad = true; }
        for (const h of hosts) if (!RE.host.test(h)) { E('serviceAccounts', row, 'Host "' + h + '" is not a valid computer name'); bad = true; }
        const groups = [];
        for (const g of splitList(r.groups)) {
          if (!groupIdx[g.toLowerCase()]) { E('serviceAccounts', row, 'Group "' + g + '" is not defined on the other tabs'); bad = true; } else groups.push(groupIdx[g.toLowerCase()].name);
        }
        for (const sh of splitList(r.rw)) {
          const x = shareIdx[sh.toLowerCase()];
          if (!x || !x.rwGroup) { E('serviceAccounts', row, 'Share "' + sh + '" is not on the File Shares tab'); bad = true; } else if (!groups.includes(x.rwGroup)) groups.push(x.rwGroup);
        }
        if (!bad) { seen[r.name.toLowerCase()] = 1; outSvc.push({ name: r.name, type, description: r.description || '', hosts, groups, _row: row }); }
      }
    }

    if (!outUsers.length && users.length === 0) W('users', null, 'No users loaded');

    const model = {
      settings: s, domainDn, ou, ous, groups, nesting, users: outUsers, shares: outShares, pcs: outPcs, printers: outPrinters, serviceAccounts: outSvc,
      departments: Object.values(deptIdx),
    };
    return { model, issues };
  }

  return {
    parseCSV, mapTab, TABS, tabsFor, readXlsx, xlsxToTabs, TEMPLATES, csvTemplate, toCsv, tabCsv, csvBytes, defaultSettings, validateSettings, buildModel,
    upgradeSettings, sha256Hex, parseCloudDomains, PER_OFFICE, OFFICE_INPUTS, OFFICE_DERIVED, STANDARD_TABS, makeStandard, parseStandard, applyStandard, deriveOffice, standardDrift, resetToStandard, cloudDomainsFromTenantCsv, mergeTenantUsers,
    _util: { ipToInt, intToIp, maskInt, splitList, yes, RE },
  };
});
