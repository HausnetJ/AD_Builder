{
  const G = window.ADGen;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'adgen.clients.v2';
  const OLD_KEY = 'adgen.project.v1';
  const ALL_TABS = ['users', 'departments', 'roles', 'shares', 'pcs', 'printers', 'serviceAccounts'];
  const CSV_NAME = { users: 'Users', departments: 'Departments', roles: 'Roles-and-Groups', shares: 'File-Shares', pcs: 'PCs', printers: 'Printers', serviceAccounts: 'Service-Accounts' };

  // ---------- settings form definition: [key, label, type, options|when, when] ----------
  const on = (k) => (s) => !!s[k];
  const is = (k, v) => (s) => s[k] === v;
  const tenant = (s) => s.tenantMode !== 'none';
  const syncing = (s) => s.tenantMode !== 'none' && s.syncTool !== 'none';
  const FIELDS = [
    ['Client and domain', [
      ['clientName', 'Client name'], ['officeCode', 'Office code'], ['officeSite', 'Site number (optional)'], ['upnSuffix', 'UPN / email domain'],
      ['rootOu', 'Top OU name'], ['domainFqdn', 'AD domain (FQDN)'], ['netbios', 'NetBIOS name'],
    ]],
    ['Server and network', [
      ['officeSubnet', 'Office subnet'], ['dcName', 'Server name'], ['dcIp', 'Server IP'], ['prefixLength', 'Prefix length', 'number'],
      ['gateway', 'Gateway'], ['dnsForwarders', 'DNS forwarders'], ['ntpServers', 'NTP servers'],
    ]],
    ['DHCP on the server', [
      ['dhcpEnabled', 'Build a DHCP scope', 'check'], ['dhcpScopeName', 'Scope name', 'text', on('dhcpEnabled')], ['dhcpStart', 'Range start', 'text', on('dhcpEnabled')],
      ['dhcpEnd', 'Range end', 'text', on('dhcpEnabled')], ['dhcpLeaseDays', 'Lease (days)', 'number', on('dhcpEnabled')],
    ]],
    ['Shares and PCs', [
      ['sharesRoot', 'Shares root folder'], ['localAdminGroup', 'PC local admin group'],
      ['screenLockSeconds', 'Screen lock (seconds)', 'number'], ['lapsEnabled', 'Windows LAPS (extends schema)', 'check'],
    ]],
    ['Password and lockout policy', [
      ['pwMinLength', 'Minimum length', 'number'], ['pwHistory', 'Passwords remembered', 'number'],
      ['pwMaxAgeDays', 'Max age in days (0 = never)', 'number'], ['lockoutThreshold', 'Lock after bad tries', 'number'],
      ['lockoutMinutes', 'Lockout minutes', 'number'],
    ]],
    ['Options: safety and passwords', [
      ['planLock', 'Plan lock: -Execute needs the plan ID from the dry run', 'check'],
      ['passwordMode', 'Initial passwords', 'select', [['shared', 'One shared password, asked when run'], ['random', 'Random per user, with welcome sheets']]],
      ['pesterEnabled', 'Include Pester self-tests', 'check'],
      ['signingEnabled', 'Include a script-signing script', 'check'],
      ['signingThumbprint', 'Certificate thumbprint (blank = first found)', 'text', on('signingEnabled')],
      ['timestampServer', 'Timestamp server', 'text', on('signingEnabled')],
    ], true],
    ['Options: PCs and profiles', [
      ['profileTool', 'Profile migration', 'select', [['manual', 'By hand'], ['forensitCorporate', 'ForensiT User Profile Wizard (Corporate)']]],
      ['profwizPath', 'Profwiz.exe path on each PC', 'text', is('profileTool', 'forensitCorporate')],
      ['userData', 'User folders', 'select', [['none', 'Leave them on the PC'], ['oneDriveKfm', 'OneDrive Known Folder Move'], ['folderRedirection', 'Folder Redirection to the server']]],
      ['redirectShare', 'Redirect share name', 'text', is('userData', 'folderRedirection')],
    ], true],
    ['Microsoft 365 / Entra (any tenant)', [
      ['tenantMode', 'Microsoft 365 tenant', 'select', [['none', 'None (on-premises only)'], ['own', 'Own tenant for this client'], ['shared', 'Shared parent tenant (group of offices)']]],
      ['tenantId', 'Tenant ID (GUID)', 'text', (s) => s.tenantMode !== 'none' || s.userData === 'oneDriveKfm'],
      ['tenantDomain', 'Tenant primary domain', 'text', tenant],
      ['syncTool', 'Directory sync', 'select', [['none', 'None'], ['connect', 'Entra Connect Sync'], ['cloudSync', 'Entra Cloud Sync (needed for a shared tenant)']], tenant],
      ['cloudMatch', 'Existing cloud accounts', 'select', [['none', 'None to match'], ['soft', 'Match by email / UPN (soft match)'], ['hard', 'Hard match by ImmutableId (adds 09b)']], syncing],
      ['pcJoin', 'PC join', 'select', [['ad', 'AD join'], ['hybrid', 'AD join + Entra hybrid join'], ['entra', 'Entra join instead of AD (no Group Policy)']]],
      ['cloudDomains', 'Cloud domains: one per line - domain, Managed or Federated, identity provider, sign-in URL', 'textarea', tenant],
      ['federationPlan', 'Federated domains', 'select', [['keep', 'Keep federated'], ['managed', 'Move to managed sign-in later (README steps)']], (s) => tenant(s) && /,\s*federated/i.test(s.cloudDomains || '')],
      ['_tenantDomainsFile', 'Fill the domain list from the M365 export', 'file', tenant],
    ], true],
    ['Naming patterns (part of the group standard)', [
      ['patDomain', 'AD domain'], ['patDomainGroup', 'AD domain when email is the tenant domain'], ['patNetbios', 'NetBIOS name'], ['patRootOu', 'Top OU'],
      ['patServer', 'Server name'], ['patServer2', 'Second DC name'], ['patScope', 'DHCP scope name'],
      ['hostGateway', 'Gateway host (.n)', 'number'], ['hostDc', 'Server host (.n)', 'number'], ['hostDc2', 'Second DC host (.n)', 'number'],
      ['hostDhcpStart', 'DHCP start host (.n)', 'number'], ['hostDhcpEnd', 'DHCP end host (.n)', 'number'],
    ], true],
    ['Options: more servers and services', [
      ['printersEnabled', 'Printers (adds a Printers tab)', 'check'],
      ['serviceAccountsEnabled', 'Service accounts (adds a tab)', 'check'],
      ['backupEnabled', 'Server backup and shadow copies', 'check'],
      ['backupTarget', 'Backup target (drive or UNC)', 'text', on('backupEnabled')],
      ['backupTime', 'Backup time', 'text', on('backupEnabled')],
      ['vssTimes', 'Shadow copy times', 'text', on('backupEnabled')],
      ['secondDcEnabled', 'Add a second domain controller', 'check'],
      ['dc2Name', 'Second DC name', 'text', on('secondDcEnabled')],
      ['dc2Ip', 'Second DC IP', 'text', on('secondDcEnabled')],
    ], true],
  ];

  // One-line help shown in the guided setup
  const HELP = {
    clientName: 'The office or client name, as you want it in the scripts and file names.',
    officeCode: 'Short code, e.g. ALP. The patterns use it for the server, NetBIOS and top OU names.',
    officeSite: 'Site number from your RMM, e.g. 023. Leave blank if there is none.',
    upnSuffix: 'The email domain users sign in with. It must match Microsoft 365.',
    domainFqdn: 'Filled from the pattern. Change it if the office keeps an existing domain.',
    officeSubnet: 'The office LAN, e.g. 192.168.23.0. Gateway, server and DHCP addresses are filled from it.',
    dhcpEnabled: 'Builds the scope inactive; you switch it on at cutover after turning off router DHCP.',
    secondDcEnabled: 'Adds 01b for a second domain controller.',
    tenantMode: 'Shared means several offices sync into one parent tenant.',
    syncTool: 'A shared tenant needs Cloud Sync: a tenant allows only one active Entra Connect server.',
    cloudMatch: 'Hard match takes over accounts synced from an old domain; it needs the ImmutableId column.',
    pcJoin: 'Entra join replaces AD join: Group Policy will not reach those PCs.',
    cloudDomains: 'Load tenant-domains.csv from the M365 export to fill this.',
    planLock: '-Execute must quote the plan ID from the dry run, so nothing unreviewed runs.',
    lapsEnabled: 'Rotates each PC\'s local admin password into AD.',
    backupEnabled: 'Windows Server Backup to a separate disk, plus shadow copies.',
    profileTool: 'ForensiT Corporate needs a licence for each PC.',
  };
  const STEPS = [
    { title: 'Start', intro: 'Choose the group standard above and press Apply (or leave it as a custom client), then fill in the office details. Names are filled from the standard\'s patterns.',
      keys: ['clientName', 'officeCode', 'officeSite', 'upnSuffix', 'domainFqdn', 'netbios', 'rootOu'] },
    { title: 'Network', intro: 'Enter the office subnet: the addresses below are filled from it. Check the server IP is free today.',
      keys: ['officeSubnet', 'prefixLength', 'gateway', 'dcName', 'dcIp', 'dnsForwarders', 'dhcpEnabled', 'dhcpScopeName', 'dhcpStart', 'dhcpEnd', 'secondDcEnabled', 'dc2Name', 'dc2Ip'] },
    { title: 'Microsoft 365', intro: 'How this office signs in to Microsoft 365 and how its accounts and PCs connect to it.',
      keys: ['tenantMode', 'tenantId', 'tenantDomain', 'syncTool', 'cloudMatch', 'pcJoin', 'cloudDomains', '_tenantDomainsFile', 'federationPlan'] },
    { title: 'Options', intro: 'Switch on what this office needs. A group standard sets these for you.',
      keys: ['planLock', 'passwordMode', 'lapsEnabled', 'profileTool', 'profwizPath', 'userData', 'redirectShare', 'printersEnabled', 'serviceAccountsEnabled', 'backupEnabled', 'backupTarget', 'backupTime', 'vssTimes', 'pesterEnabled', 'signingEnabled', 'signingThumbprint', 'timestampServer'] },
    { title: 'Data', intro: 'Load the office\'s users and PCs. Departments, roles and shares come from the standard. Edit any tab in Client data below.', data: true },
    { title: 'Review and download', intro: 'Fix any errors, check what differs from the standard, then download the scripts.', review: true },
  ];
  const FIELD = {};
  for (const [, fields] of FIELDS) for (const f of fields) FIELD[f[0]] = f;

  // ---------- group standards (saved in this browser, shared as files) ----------
  const STD_KEY = 'adgen.standards.v1';
  function loadStandards() {
    const out = {};
    try {
      const v = JSON.parse(localStorage.getItem(STD_KEY) || '{}');
      for (const k of Object.keys(v || {})) { try { const s = G.parseStandard(v[k]); out[s.id] = s; } catch (e) { /* skip a bad entry */ } }
    } catch (e) { /* storage unavailable */ }
    return out;
  }
  let standards = loadStandards();
  function saveStandards() { try { localStorage.setItem(STD_KEY, JSON.stringify(standards)); } catch (e) { /* ignore */ } }
  function addStandard(std) {
    const have = standards[std.id];
    if (!have || Number(have.version) <= Number(std.version)) standards[std.id] = std;
    saveStandards();
    return standards[std.id];
  }
  const STD = () => standards[C().settings.standardId] || null;
  let stdPick = null;   // what the standard list shows when the client has none

  // ---------- storage: several clients, one browser ----------
  const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const blankCsv = () => Object.fromEntries(ALL_TABS.map((t) => [t, '']));
  function sampleClient() {
    return { settings: G.defaultSettings(), csv: Object.assign(blankCsv(), SAMPLE_CSV, SAMPLE_V2), tab: 'users', sample: true, runs: [], view: 'all', step: 0 };
  }
  function emptyClient(name) {
    const s = G.defaultSettings();
    if (name) { s.clientName = name; s.rootOu = name.replace(/[^A-Za-z0-9 _&.-]/g, '').slice(0, 64) || 'Client'; }
    return { settings: s, csv: blankCsv(), tab: 'users', sample: false, runs: [], view: 'guided', step: 0 };
  }
  function fixClient(c) {
    c.view = c.view === 'guided' ? 'guided' : 'all';
    c.step = Number(c.step) >= 0 && Number(c.step) < 6 ? Number(c.step) : 0;
    c.settings = G.upgradeSettings(c.settings);
    c.csv = Object.assign(blankCsv(), c.csv || {});
    c.runs = Array.isArray(c.runs) ? c.runs : [];
    c.tab = ALL_TABS.includes(c.tab) ? c.tab : 'users';
    return c;
  }
  function load() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (v && v.clients && Object.keys(v.clients).length) {
        for (const id of Object.keys(v.clients)) fixClient(v.clients[id]);
        if (!v.clients[v.current]) v.current = Object.keys(v.clients)[0];
        return v;
      }
      const old = JSON.parse(localStorage.getItem(OLD_KEY) || 'null');
      if (old && old.settings && old.csv) { const id = newId(); return { current: id, clients: { [id]: fixClient(old) } }; }
    } catch (e) { /* storage unavailable */ }
    return null;
  }
  let store = load();
  if (!store) { const id = newId(); store = { current: id, clients: { [id]: sampleClient() } }; }
  const C = () => store.clients[store.current];
  function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* ignore */ } }

  let current = '00-Prepare-Server.ps1';
  let files = [];
  function status(msg, bad) { $('status').textContent = msg; $('status').className = bad ? 'bad' : ''; }
  const safeName = (s) => String(s || 'Client').replace(/[^A-Za-z0-9 _.-]/g, '').trim().replace(/\s+/g, '-') || 'Client';
  const activeTabs = () => G.tabsFor(C().settings);

  // ---------- client bar ----------
  function renderClients() {
    const ids = Object.keys(store.clients).sort((a, b) => String(store.clients[a].settings.clientName).localeCompare(String(store.clients[b].settings.clientName)));
    $('clientSel').innerHTML = ids.map((id) => '<option value="' + esc(id) + '"' + (id === store.current ? ' selected' : '') + '>' + esc(store.clients[id].settings.clientName || 'Unnamed client') + '</option>').join('');
    $('delClientBtn').disabled = ids.length < 2;
  }
  $('clientSel').addEventListener('change', () => { store.current = $('clientSel').value; save(); renderAll(); status('Switched to ' + C().settings.clientName + '.'); });
  $('newClientBtn').addEventListener('click', () => {
    const id = newId();
    const last = standards[store.lastStandard];
    if (last) {
      const r = G.applyStandard(last, { clientName: 'New client', upnSuffix: last.settings.tenantDomain || 'client.com' }, blankCsv());
      store.clients[id] = { settings: r.settings, csv: Object.assign(blankCsv(), r.csv), tab: 'users', sample: false, runs: [], view: 'guided', step: 0 };
    } else store.clients[id] = emptyClient('New client');
    store.current = id; save(); renderAll();
    status(last ? 'New client from the group standard ' + last.name + '. Fill in the office details: names and addresses fill in from the patterns.' : 'New client added. Fill in the settings and data; the name updates in the list as you type.');
    $('set-clientName').focus();
  });
  let delArmed = null;
  $('delClientBtn').addEventListener('click', () => {
    if (Object.keys(store.clients).length < 2) return;
    if (!delArmed) {
      $('delClientBtn').textContent = 'Click again to delete ' + (C().settings.clientName || 'this client');
      delArmed = setTimeout(() => { $('delClientBtn').textContent = 'Delete client'; delArmed = null; }, 4000);
      return;
    }
    clearTimeout(delArmed); delArmed = null; $('delClientBtn').textContent = 'Delete client';
    const name = C().settings.clientName;
    delete store.clients[store.current];
    store.current = Object.keys(store.clients)[0];
    save(); renderAll(); status('Deleted ' + name + ' from this browser.');
  });

  // ---------- settings form ----------
  function renderForm() {
    $('viewGuided').setAttribute('aria-pressed', String(C().view === 'guided'));
    $('viewAll').setAttribute('aria-pressed', String(C().view !== 'guided'));
    renderStdBar();
    if (C().view === 'guided') { renderWizard(); return; }
    $('setForm').innerHTML = FIELDS.map(([legend, fields, isOpt]) =>
      '<fieldset' + (isOpt ? ' class="opt"' : '') + '><legend>' + esc(legend) + '</legend><div class="grid">' + fields.map((f) => fieldHtml(f, false)).join('') + '</div></fieldset>').join('');
  }
  function fieldHtml([k, label, type, extra, when], withHelp) {
        const s = C().settings;
        const help = withHelp && HELP[k] ? '<span class="help">' + esc(HELP[k]) + '</span>' : '';
        const id = 'set-' + k;
        const cond = typeof extra === 'function' ? extra : when;
        const hid = cond && !cond(s) ? ' hidden' : '';
        const wrapAttr = ' data-w="' + k + '"' + hid;
        if (type === 'check') return '<div' + wrapAttr + '><label class="chk" for="' + id + '"><input type="checkbox" id="' + id + '" data-k="' + k + '"' + (s[k] ? ' checked' : '') + '>' + esc(label) + '</label>' + help + '</div>';
        if (type === 'textarea') return '<div class="wide"' + wrapAttr.slice(0) + '><label for="' + id + '">' + esc(label) + '</label>' + '<textarea id="' + id + '" data-k="' + k + '" rows="4" spellcheck="false" placeholder="client.com, Managed&#10;group.com, Federated, ADFS, https://sts.group.com/adfs/ls/">' + esc(s[k]) + '</textarea>' + help + '</div>';
        if (type === 'file') return '<div' + wrapAttr + '><label class="btn" for="' + id + '">Load tenant-domains.csv<input id="' + id + '" type="file" accept=".csv,text/csv" hidden></label><span class="note">' + esc(label) + '</span></div>';
        if (type === 'select') return '<div' + wrapAttr + '><label for="' + id + '">' + esc(label) + '</label><select id="' + id + '" data-k="' + k + '">' + extra.map(([v, t]) => '<option value="' + esc(v) + '"' + (s[k] === v ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>' + help + '</div>';
        return '<div' + wrapAttr + '><label for="' + id + '">' + esc(label) + '</label><input id="' + id + '" data-k="' + k + '" type="' + (type === 'number' ? 'number' : 'text') + '" value="' + esc(s[k]) + '" spellcheck="false">' + help + '</div>';
  }

  // ---------- guided setup ----------
  let lastIssues = [];
  let lastMapped = {};
  function stepErrors(i) {
    const st = STEPS[i];
    if (st.data) return lastIssues.filter((x) => x.level === 'error' && x.tab !== 'settings');
    if (st.review) return lastIssues.filter((x) => x.level === 'error');
    // errors that go away when this step's fields are put back to their defaults belong to this step
    const s = C().settings, d = G.defaultSettings();
    const all = G.validateSettings(s).filter((x) => x.level === 'error').map((x) => x.msg);
    const base = Object.assign({}, s);
    for (const k of st.keys) if (k in d) base[k] = d[k];
    const without = new Set(G.validateSettings(base).filter((x) => x.level === 'error').map((x) => x.msg));
    return all.filter((m) => !without.has(m)).map((msg) => ({ level: 'error', tab: 'settings', msg }));
  }
  function renderWizard() {
    const c = C();
    if (!STEPS[c.step]) c.step = 0;
    const st = STEPS[c.step];
    const fields = st.keys ? '<div class="grid">' + st.keys.filter((k) => FIELD[k]).map((k) => fieldHtml(FIELD[k], true)).join('') + '</div>' : '<div id="wzPanel"></div>';
    $('setForm').innerHTML = '<ol class="wzPills" id="wzPills"></ol>'
      + '<h3>' + (c.step + 1) + '. ' + esc(st.title) + '</h3><p class="wzIntro note">' + esc(st.intro) + '</p>'
      + fields + '<ul class="wzIssues" id="wzIssues"></ul>'
      + '<div class="wzNav"><button type="button" id="wzBack"' + (c.step === 0 ? ' disabled' : '') + '>Back</button>'
      + (c.step < STEPS.length - 1 ? '<button type="button" class="pri" id="wzNext">Next: ' + esc(STEPS[c.step + 1].title) + '</button>' : '<button type="button" id="wzAll">Open all settings</button>') + '</div>';
    renderWizardStatus();
  }
  function renderWizardStatus() {
    if (C().view !== 'guided' || !$('wzPills')) return;
    const c = C();
    if (!STEPS[c.step]) c.step = 0;
    $('wzPills').innerHTML = STEPS.map((st, i) => {
      const n = i < 5 ? stepErrors(i).length : 0;
      const mark = i === 5 ? '' : (n ? '<span class="bad">' + n + '</span>' : '<span class="ok">&#10003;</span>');
      return '<li><button type="button" data-step="' + i + '"' + (i === c.step ? ' aria-current="step"' : '') + '>' + (i + 1) + '. ' + esc(st.title) + ' ' + mark + '</button></li>';
    }).join('');
    const st = STEPS[c.step];
    const list = st.review ? [] : stepErrors(c.step);
    $('wzIssues').innerHTML = list.slice(0, 12).map((x) => '<li class="error">' + esc((x.tab && x.tab !== 'settings' ? TAB_NAME[x.tab] + (x.row ? ' row ' + x.row : '') + ': ' : '') + x.msg) + '</li>').join('')
      + (list.length > 12 ? '<li class="error">and ' + (list.length - 12) + ' more: see Check below</li>' : '');
    if (st.data) renderDataStep();
    if (st.review) renderReviewStep();
  }
  function renderDataStep() {
    const rows = activeTabs().map((t) => {
      const n = lastMapped[t] ? lastMapped[t].rows.length : 0;
      const e = lastIssues.filter((x) => x.tab === t && x.level === 'error').length;
      const w = lastIssues.filter((x) => x.tab === t && x.level === 'warn').length;
      const fromStd = STD() && G.STANDARD_TABS.includes(t) ? ' (from the standard)' : '';
      return '<tr><td>' + esc(G.TABS[t].label) + fromStd + '</td><td>' + n + '</td><td>' + (e ? '<b style="color:var(--err)">' + e + '</b>' : '0') + '</td><td>' + w + '</td></tr>';
    }).join('');
    $('wzPanel').innerHTML = '<table class="wzTable"><thead><tr><th>Tab</th><th>Rows</th><th>Errors</th><th>Warnings</th></tr></thead><tbody>' + rows + '</tbody></table>'
      + '<div class="wzActs"><label class="btn" for="xlsxFile">Upload workbook (.xlsx)</label><label class="btn" for="tenantUsersFile">Import tenant-users.csv</label><a class="btn" href="#data">Edit the tabs below</a></div>';
  }
  function renderReviewStep() {
    const errs = lastIssues.filter((x) => x.level === 'error').length, warns = lastIssues.filter((x) => x.level === 'warn').length;
    const std = STD();
    let drift = '<p>Custom client: no group standard.</p>';
    if (std) {
      const d = G.standardDrift(C(), std);
      const items = d.settings.map((x) => '<li>' + esc(label(x.key)) + ': <b>' + esc(x.have) + '</b> (standard: ' + esc(x.want) + ')</li>')
        .concat(d.tabs.map((t) => '<li>' + esc(G.TABS[t].label) + ' tab differs from the standard</li>'));
      drift = '<p>Group standard <b>' + esc(std.name) + '</b> v' + esc(std.version) + (d.outdated ? ' (updated since this client was made)' : '') + ': '
        + (items.length ? items.length + ' difference' + (items.length > 1 ? 's' : '') + '.</p><ul>' + items.join('') + '</ul>' : 'everything matches.</p>');
    }
    const ps1 = files.filter((f) => /^\d/.test(f.file));
    $('wzPanel').innerHTML = '<p><b>' + (errs ? errs + ' error' + (errs > 1 ? 's' : '') + ' to fix' : 'No errors') + '</b>, ' + warns + ' warning' + (warns === 1 ? '' : 's') + '. <a href="#check">See the check</a>.</p>' + drift
      + '<p>' + ps1.length + ' scripts: ' + esc(ps1.map((f) => f.file.split('-')[0]).join(', ')) + '</p>'
      + '<div class="wzActs"><button type="button" class="pri" id="wzZip"' + (errs || !files.length ? ' disabled' : '') + '>Download scripts (.zip)</button><button type="button" id="wzProject">Save project (.json)</button><a class="btn" href="#scripts">Preview the scripts</a></div>';
  }
  const label = (k) => (FIELD[k] ? FIELD[k][1] : k);
  function goStep(i) {
    C().step = Math.max(0, Math.min(STEPS.length - 1, i));
    save(); renderForm(); updateVisibility(); markDrift();
    if ($('setForm').scrollIntoView) $('setForm').scrollIntoView({ block: 'start' });
  }
  $('setForm').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.step) goStep(Number(b.dataset.step));
    else if (b.id === 'wzBack') goStep(C().step - 1);
    else if (b.id === 'wzNext') goStep(C().step + 1);
    else if (b.id === 'wzAll') setView('all');
    else if (b.id === 'wzZip') $('zipBtn').click();
    else if (b.id === 'wzProject') $('exportBtn').click();
    else if (b.dataset.reset && STD()) {
      const k = b.dataset.reset;
      G.resetToStandard(C(), STD(), [k]);
      save(); renderForm(); updateVisibility(); showTab(); recompute();
      status(label(k) + ' set back to the standard.');
    }
  });
  function setView(v) { C().view = v; save(); renderForm(); updateVisibility(); markDrift(); renderWizardStatus(); }
  $('viewGuided').addEventListener('click', () => setView('guided'));
  $('viewAll').addEventListener('click', () => setView('all'));

  // ---------- drift from the standard ----------
  function markDrift() {
    const std = STD();
    const d = std ? G.standardDrift(C(), std) : { settings: [], tabs: [] };
    const want = {};
    for (const x of d.settings) want[x.key] = x.want;
    for (const el of document.querySelectorAll('#setForm [data-w]')) {
      const k = el.dataset.w;
      const old = el.querySelector('.stdVal');
      if (old) old.remove();
      el.classList.toggle('drift', k in want);
      if (k in want) {
        const n = document.createElement('span');
        n.className = 'stdVal';
        n.innerHTML = 'Standard: ' + esc(String(want[k]) === '' ? '(blank)' : want[k]) + ' <button type="button" data-reset="' + esc(k) + '">Reset</button>';
        el.appendChild(n);
      }
    }
    for (const b of document.querySelectorAll('#tabs button[data-t]')) b.classList.toggle('driftTab', d.tabs.includes(b.dataset.t));
    return d;
  }
  function renderStdBar() {
    const ids = Object.keys(standards).sort((a, b) => standards[a].name.localeCompare(standards[b].name));
    const cur = C().settings.standardId;
    const sel = cur && standards[cur] ? cur : (stdPick && standards[stdPick] ? stdPick : '');
    $('stdSel').innerHTML = '<option value="">None (custom client)</option>' + ids.map((id) => '<option value="' + esc(id) + '"' + (id === sel ? ' selected' : '') + '>' + esc(standards[id].name) + ' (v' + esc(standards[id].version) + ')</option>').join('')
      + (cur && !standards[cur] ? '<option value="" selected disabled>Made from a standard not in this browser</option>' : '');
    if (!$('stdName').value || $('stdName').dataset.auto !== '0') { $('stdName').value = STD() ? STD().name : ''; $('stdName').dataset.auto = '1'; }
    renderStdInfo();
  }
  function renderStdInfo() {
    const cur = C().settings.standardId, std = STD(), pick = $('stdSel').value;
    const d = std ? G.standardDrift(C(), std) : null;
    let msg;
    if (cur && !std) msg = 'This client was made from a group standard that is not in this browser. Import its .adgen-standard.json file to compare and update.';
    else if (!std) msg = Object.keys(standards).length ? 'Custom client. Choose a standard and press Apply to fill the group settings, templates and names.' : 'No group standards yet. Set up one office, then save it as a group standard; new clients start from the last one used.';
    else {
      const n = d.settings.length + d.tabs.length;
      msg = 'Made from <b>' + esc(std.name) + '</b> v' + esc(C().settings.standardVersion) + (d.outdated ? '; the standard is now v' + esc(std.version) + ': press Apply to take its changes' : '') + '. '
        + (n ? n + ' difference' + (n > 1 ? 's' : '') + ' from the standard' + (d.tabs.length ? ' (tabs: ' + esc(d.tabs.map((t) => G.TABS[t].label).join(', ')) + ')' : '') + ', highlighted in All settings.' : 'Matches the standard.');
    }
    $('stdInfo').innerHTML = msg;
    const same = pick && pick === cur;
    $('stdApply').textContent = !pick ? 'Unlink from the standard' : same ? 'Apply the standard again' : 'Apply to this client';
    $('stdApply').disabled = (!pick && !cur) || (same && !d.outdated && !d.settings.length && !d.tabs.length);
    $('stdExport').disabled = !standards[pick];
    $('stdDelete').disabled = !standards[pick];
  }
  $('stdSel').addEventListener('change', () => { stdPick = $('stdSel').value || null; renderStdInfo(); });
  $('stdApply').addEventListener('click', () => {
    const id = $('stdSel').value, c = C();
    if (!id) {
      c.settings.standardId = ''; c.settings.standardVersion = 0;
      save(); renderForm(); recompute();
      status('Unlinked from the standard. The settings stay as they are.');
      return;
    }
    const std = standards[id];
    if (!std) return;
    const r = G.applyStandard(std, c.settings, c.csv);
    c.settings = r.settings; c.csv = Object.assign(blankCsv(), r.csv); c.sample = false;
    store.lastStandard = std.id;
    save(); renderForm(); updateVisibility(); showTab(); recompute(); renderClients();
    status('Applied ' + std.name + ' v' + std.version + ': group settings, departments, roles and shares, and names from the patterns. Users and PCs are unchanged.');
  });
  $('stdName').addEventListener('input', () => { $('stdName').dataset.auto = '0'; });
  $('stdSave').addEventListener('click', () => {
    const name = $('stdName').value.trim();
    if (!name) { status('Type a name for the group standard first.', true); $('stdName').focus(); return; }
    const same = Object.values(standards).find((x) => x.name.toLowerCase() === name.toLowerCase());
    const std = addStandard(G.makeStandard(name, C(), same));
    C().settings.standardId = std.id; C().settings.standardVersion = std.version;
    store.lastStandard = std.id; stdPick = std.id;
    save(); renderForm(); recompute();
    status((same ? 'Updated' : 'Saved') + ' the group standard ' + std.name + ' (v' + std.version + '). Offices made from it before show the changes to accept. Export it to share with other techs.');
  });
  $('stdExport').addEventListener('click', () => {
    const std = standards[$('stdSel').value];
    if (std) saveFile(safeName(std.name) + '.adgen-standard.json', JSON.stringify(std, null, 2));
  });
  $('stdImport').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const std = G.parseStandard(await f.text());
      const had = standards[std.id];
      const kept = addStandard(std);
      stdPick = kept.id; store.lastStandard = kept.id; save();
      renderForm(); recompute();
      status(had && Number(had.version) > Number(std.version) ? 'This browser already has a newer version (v' + had.version + ') of ' + std.name + '; kept it.' : 'Imported the group standard ' + std.name + ' (v' + std.version + ').');
    } catch (err) { status(err.message, true); }
  });
  let stdDelArmed = null;
  $('stdDelete').addEventListener('click', () => {
    const id = $('stdSel').value;
    if (!standards[id]) return;
    if (stdDelArmed !== id) { stdDelArmed = id; $('stdDelete').textContent = 'Click again to remove ' + standards[id].name; return; }
    const name = standards[id].name;
    delete standards[id]; saveStandards();
    stdDelArmed = null; stdPick = null; $('stdDelete').textContent = 'Remove from this browser';
    if (store.lastStandard === id) delete store.lastStandard;
    save(); renderForm(); recompute();
    status('Removed ' + name + ' from this browser. Clients made from it keep their settings; import the file to compare them again.');
  });
  function updateVisibility() {
    const s = C().settings;
    for (const [, fields] of FIELDS) for (const [k, , , extra, when] of fields) {
      const cond = typeof extra === 'function' ? extra : when;
      const el = document.querySelector('[data-w="' + k + '"]');
      if (el && cond) el.hidden = !cond(s);
    }
  }
  const onSetting = (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    const t = e.target;
    const before = Object.assign({}, C().settings);
    C().settings[k] = t.type === 'checkbox' ? t.checked : (t.type === 'number' ? Number(t.value) : String(t.value).trim());
    if (DERIVE_FROM.has(k)) refreshDerived(before);
    if (!activeTabs().includes(C().tab)) C().tab = 'users';
    const s = C().settings;
    if (k === 'tenantMode' && s.tenantMode === 'none' && (s.syncTool !== 'none' || s.cloudMatch !== 'none')) {
      s.syncTool = 'none'; s.cloudMatch = 'none'; renderForm();
      status('No tenant: directory sync and cloud matching set to none.');
    }
    if (k === 'tenantMode' && s.tenantMode === 'shared' && s.syncTool === 'connect') {
      s.syncTool = 'cloudSync'; renderForm();
      status('Shared tenant: sync switched to Entra Cloud Sync (a tenant allows only one active Entra Connect server).');
    }
    save(); updateVisibility(); recompute();
    if (k === 'clientName') renderClients();
  };
  // Office inputs and patterns fill the derived names and addresses, unless someone has typed their own value there
  const DERIVE_FROM = new Set(G.OFFICE_INPUTS.concat(['prefixLength', 'tenantDomain', 'patDomain', 'patDomainGroup', 'patNetbios', 'patRootOu', 'patServer', 'patServer2', 'patScope', 'hostGateway', 'hostDc', 'hostDc2', 'hostDhcpStart', 'hostDhcpEnd']));
  const NAME_KEYS = ['rootOu', 'netbios', 'dcName', 'dc2Name', 'dhcpScopeName'];
  function refreshDerived(before) {
    const s = C().settings, was = G.deriveOffice(before), now = G.deriveOffice(s), d = G.defaultSettings();
    for (const f of G.OFFICE_DERIVED) {
      if (NAME_KEYS.includes(f) && !s.officeCode) continue;
      if (!now[f]) continue;
      const cur = String(s[f] == null ? '' : s[f]);
      if (cur !== String(was[f]) && cur && cur !== String(d[f])) continue;
      if (cur === String(now[f])) continue;
      s[f] = now[f];
      const el = $('set-' + f);
      if (el) el.value = now[f];
    }
  }
  $('setForm').addEventListener('input', onSetting);
  $('setForm').addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') onSetting(e); });
  $('setForm').addEventListener('submit', (e) => e.preventDefault());
  $('setForm').addEventListener('change', async (e) => {
    if (e.target.id !== 'set-_tenantDomainsFile') return;
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const list = G.cloudDomainsFromTenantCsv((await f.text()).replace(/^\uFEFF/, ''));
    if (!list) { status('No verified domains found in ' + f.name + '. Use tenant-domains.csv from Export-M365Tenant.ps1.', true); return; }
    C().settings.cloudDomains = list;
    save(); renderForm(); recompute();
    status('Loaded ' + list.split('\n').length + ' domains from ' + f.name + '. Check the UPN suffix is one of them.');
  });

  // ---------- data tabs ----------
  function renderTabs(mapped) {
    $('tabs').innerHTML = activeTabs().map((t) => {
      const n = mapped[t] ? mapped[t].rows.length : 0;
      return '<button type="button" role="tab" data-t="' + t + '" aria-selected="' + (C().tab === t) + '">' + esc(G.TABS[t].label) + ' <small>' + n + '</small></button>';
    }).join('');
  }
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-t]');
    if (!b) return;
    C().tab = b.dataset.t; save(); showTab(); recompute();
  });
  function showTab() {
    $('csvIn').value = C().csv[C().tab] || '';
    $('tenantUsersRow').hidden = C().tab !== 'users';
    $('csvLabel').textContent = G.TABS[C().tab].label + ' (CSV, headers in row 1)';
  }
  $('csvIn').addEventListener('input', () => { C().csv[C().tab] = $('csvIn').value; C().sample = false; save(); recompute(); });
  $('csvFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    C().csv[C().tab] = await f.text();
    C().sample = false;
    save(); showTab(); recompute();
  });
  $('tenantUsersFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!String(C().csv.users || '').trim()) { status('Add the users first, then import tenant-users.csv to fill their cloud columns.', true); return; }
    const r = G.mergeTenantUsers(C().csv.users, (await f.text()).replace(/^\uFEFF/, ''));
    C().csv.users = r.csv;
    C().sample = false;
    save(); showTab(); recompute();
    status('Cloud columns filled: ' + r.matched + ' users found in the tenant, ' + r.unmatched + ' not found (marked None).');
  });
  $('xlsxFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const r = await G.xlsxToTabs(new Uint8Array(await f.arrayBuffer()));
      const got = Object.keys(r.csv);
      if (!got.length && !r.settings) { status('No sheets in ' + f.name + ' matched the tab names (Client Settings, Users, Departments, Roles & Groups, File Shares, PCs, Printers, Service Accounts).', true); return; }
      if (r.settings) Object.assign(C().settings, r.settings);
      for (const t of got) C().csv[t] = r.csv[t];
      if (got.includes('printers')) C().settings.printersEnabled = true;
      if (got.includes('serviceAccounts')) C().settings.serviceAccountsEnabled = true;
      C().sample = false;
      if (!activeTabs().includes(C().tab)) C().tab = 'users';
      save(); renderClients(); renderForm(); showTab(); recompute();
      const parts = (r.settings ? ['Client Settings'] : []).concat(got.map((t) => G.TABS[t].label));
      status('Read ' + parts.join(', ') + ' from ' + f.name + (r.ignored.length ? '. Ignored: ' + r.ignored.join(', ') + '.' : '.'));
    } catch (err) { status('Could not read ' + f.name + ': ' + err.message, true); }
  });
  function renderPreview(mapped) {
    const spec = G.TABS[C().tab];
    const rows = (mapped[C().tab] || { rows: [] }).rows;
    const cols = Object.keys(spec.cols).filter((k) => k !== 'notes' && rows.some((r) => r[k]));
    $('csvInfo').textContent = rows.length + ' rows read' + (C().sample ? ' · sample data' : '');
    if (!rows.length) { $('preview').innerHTML = '<p class="note" style="padding:12px">Nothing yet. Paste the ' + esc(spec.label) + ' tab here, choose a CSV, or upload the whole workbook.</p>'; return; }
    $('preview').innerHTML = '<table><thead><tr><th>Row</th>' + cols.map((k) => '<th>' + esc(spec.cols[k][0]) + '</th>').join('') +
      '</tr></thead><tbody>' + rows.slice(0, 200).map((r) => '<tr><td>' + r._row + '</td>' + cols.map((k) => '<td>' + esc(r[k]) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
  }

  // ---------- recompute ----------
  function recompute() {
    const s = C().settings;
    const mapped = {};
    const issues = G.validateSettings(s);
    for (const t of activeTabs()) { mapped[t] = G.mapTab(t, C().csv[t] || ''); issues.push(...mapped[t].issues); }
    const data = {};
    for (const t of activeTabs()) data[t] = mapped[t].rows;
    let model = null;
    if (!issues.some((i) => i.level === 'error')) {
      const r = G.buildModel(s, data);
      model = r.model; issues.push(...r.issues);
    }
    const errs = issues.filter((i) => i.level === 'error').length;
    files = [];
    if (!errs && model) { try { files = G.generateAll(model); } catch (e) { issues.push({ level: 'error', tab: 'settings', row: null, msg: 'Could not build scripts: ' + e.message }); } }
    lastIssues = issues; lastMapped = mapped;
    renderTabs(mapped); renderPreview(mapped); renderTplButtons(); renderIssues(issues); renderStats(model, issues); renderSteps(); renderRuns();
    markDrift(); renderStdInfo(); renderWizardStatus();
  }

  function renderStats(model, issues) {
    const errs = issues.filter((i) => i.level === 'error').length;
    const c = (k) => (model ? model[k].length : '–');
    $('stats').innerHTML = [['users', 'Users'], ['groups', 'Groups'], ['shares', 'Shares'], ['pcs', 'PCs']].map(([k, l]) => '<div><b>' + c(k) + '</b><span>' + l + '</span></div>').join('');
    $('zipBtn').disabled = errs > 0 || !files.length;
    $('zipBtn').textContent = errs ? 'Fix ' + errs + ' error' + (errs > 1 ? 's' : '') + ' to download' : 'Download scripts (.zip)';
  }

  const TAB_NAME = { settings: 'Settings', users: 'Users', departments: 'Departments', roles: 'Roles & Groups', shares: 'File Shares', pcs: 'PCs', printers: 'Printers', serviceAccounts: 'Service Accounts' };
  function renderIssues(issues) {
    const errs = issues.filter((i) => i.level === 'error'), warns = issues.filter((i) => i.level === 'warn');
    $('checkTitle').textContent = errs.length ? errs.length + ' error' + (errs.length > 1 ? 's' : '') + ' to fix' : (warns.length ? 'Ready, with ' + warns.length + ' warning' + (warns.length > 1 ? 's' : '') : 'Ready');
    $('navIssues').textContent = errs.length ? errs.length : '';
    const sorted = errs.concat(warns);
    $('issues').innerHTML = sorted.length
      ? sorted.map((i) => '<li class="' + i.level + '"><b>' + (i.level === 'error' ? 'Error' : 'Warning') + '</b><div>' + esc(i.msg) + '<div class="where">' + esc(TAB_NAME[i.tab] || i.tab) + (i.row ? ', row ' + i.row : '') + '</div></div></li>').join('')
      : '<li class="allgood" style="display:block;background:none;padding:0">No problems found.</li>';
  }

  // ---------- scripts ----------
  const stepNo = (f) => (f.file.startsWith('README') ? 'i' : f.file.startsWith('Tests/') ? 'T' : f.file === 'Sign-All.ps1' ? 'S' : f.file.slice(0, f.file.indexOf('-')));
  function renderSteps() {
    if (!files.length) {
      $('steps').innerHTML = '<li class="note">Fix the errors in Check to see the scripts.</li>';
      $('codeName').textContent = ''; $('codeDesc').textContent = ''; $('codeOut').textContent = ''; $('needs').innerHTML = '';
      return;
    }
    if (!files.some((f) => f.file === current)) current = files[0].file;
    $('steps').innerHTML = files.map((f) => '<li><button type="button" data-f="' + esc(f.file) + '" aria-current="' + (f.file === current) + '"><span class="n">' + esc(stepNo(f)) + '</span><span><span class="t">' + esc(f.title) + '</span><span class="o">' + esc(f.file) + ' · runs on ' + esc(f.runOn) + '</span></span></button></li>').join('');
    showFile();
  }
  function highlight(text) {
    return text.split('\n').map((l) => {
      const e = esc(l);
      if (/^\s*#/.test(l)) return '<span class="c">' + e + '</span>';
      return e.replace(/\b(Invoke-Change|Confirm-Typed|Write-Plan|Test-Prereq)\b/g, '<span class="k">$1</span>');
    }).join('\n');
  }
  function showFile() {
    const f = files.find((x) => x.file === current);
    if (!f) return;
    $('codeName').textContent = f.file;
    $('codeDesc').textContent = f.description || f.title;
    $('needs').innerHTML = f.prereqs && f.prereqs.length ? '<b>Before you run it</b><ul>' + f.prereqs.map((p) => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '';
    $('codeOut').innerHTML = highlight(f.content);
  }
  $('steps').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    current = b.dataset.f;
    for (const x of $('steps').querySelectorAll('button')) x.setAttribute('aria-current', String(x === b));
    showFile();
  });
  $('copyBtn').addEventListener('click', async () => {
    const f = files.find((x) => x.file === current);
    if (!f) return;
    try { await navigator.clipboard.writeText(f.content); flash($('copyBtn'), 'Copied'); }
    catch (e) { flash($('copyBtn'), 'Copy blocked'); }
  });
  function flash(btn, text) { const t = btn.textContent; btn.textContent = text; setTimeout(() => { btn.textContent = t; }, 1600); }

  // ---------- downloads ----------
  let downloads;
  const downloadsReady = (window.claude && window.claude.use) ? window.claude.use('downloads').then((d) => { downloads = d; return d; }).catch(() => null) : Promise.resolve(null);
  function browserSave(filename, data) {
    try {
      if (!window.URL || !URL.createObjectURL || !window.Blob) return false;
      const blob = new Blob([data], { type: /\.json$/i.test(filename) ? 'application/json' : /\.csv$/i.test(filename) ? 'text/csv' : 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.rel = 'noopener'; a.hidden = true;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return true;
    } catch (e) { return false; }
  }
  async function saveFile(filename, data) {
    const d = downloads !== undefined ? downloads : await downloadsReady;
    if (!d) {
      // Standalone copy of this page (opened from a file or another site): use a normal browser download
      if (browserSave(filename, data)) { status('Saved ' + filename + ' to your downloads folder.'); return; }
      status('Downloads are not available in this view. Copy the scripts from the preview instead.', true);
      return;
    }
    try { await d.save({ filename, data }); status('Saved ' + filename + '.'); }
    catch (e) {
      const code = e && e.code;
      if (code === 'declined') status('Download cancelled.');
      else if (code === 'rate_limited') status('A download is already waiting for your answer.', true);
      else status('Could not save the file (' + (code || 'error') + '). Copy the scripts from the preview instead.', true);
    }
  }
  async function sha256Hex(bytes) {
    if (!(window.crypto && crypto.subtle)) return G.sha256Hex(bytes);   // plain-http pages have no crypto.subtle
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  const projectJson = () => JSON.stringify(Object.assign({ version: 4, settings: C().settings, csv: C().csv }, STD() ? { standard: STD() } : {}), null, 2);
  $('zipBtn').addEventListener('click', async () => {
    if (!files.length) return;
    const folder = 'AD-Scripts-' + safeName(C().settings.clientName) + '/';
    const entries = files.map((f) => ({ name: folder + f.file, file: f.file, bytes: G.toDownloadBytes(f) }));
    try {
      const sums = [];
      for (const e of entries) if (e.file.endsWith('.ps1')) sums.push((await sha256Hex(e.bytes)) + '  ' + e.file.replace(/\//g, '\\'));
      entries.push({ name: folder + 'SHA256SUMS.txt', bytes: new TextEncoder().encode(sums.join('\r\n') + '\r\n') });
    } catch (e) { /* hashing unavailable: ship without sums */ }
    entries.push({ name: folder + 'project.json', bytes: new TextEncoder().encode(projectJson()) });
    await saveFile('AD-Scripts-' + safeName(C().settings.clientName) + '.zip', G.makeZip(entries));
  });
  $('exportBtn').addEventListener('click', () => saveFile('ad-project-' + safeName(C().settings.clientName) + '.json', projectJson()));
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const v = JSON.parse(await f.text());
      if (!v || typeof v.settings !== 'object' || typeof v.csv !== 'object') throw new Error('not a project file');
      const csv = blankCsv();
      for (const t of ALL_TABS) if (typeof v.csv[t] === 'string') csv[t] = v.csv[t];
      let stdNote = '';
      if (v.standard) { try { const std = addStandard(G.parseStandard(v.standard)); store.lastStandard = std.id; stdNote = ' Its group standard ' + std.name + ' is now in this browser too.'; } catch (e) { stdNote = ' Its group standard could not be read.'; } }
      const id = newId();
      store.clients[id] = fixClient({ settings: v.settings, csv, tab: 'users', sample: false, runs: [], view: v.view === 'guided' ? 'guided' : 'all' });
      store.current = id;
      save(); renderAll();
      status('Opened ' + f.name + ' as a client.' + stdNote);
    } catch (err) { status('That file is not a saved project (' + err.message + ').', true); }
  });

  // ---------- CSV templates and export ----------
  function renderTplButtons() {
    const name = CSV_NAME[C().tab];
    $('tplBtn').textContent = 'Download ' + name + ' template (.csv)';
    $('dataCsvBtn').textContent = 'Download pasted ' + G.TABS[C().tab].label + ' (.csv)';
    $('dataCsvBtn').disabled = !String(C().csv[C().tab] || '').trim();
  }
  $('tplBtn').addEventListener('click', () => saveFile(CSV_NAME[C().tab] + '.csv', G.csvBytes(G.csvTemplate(C().tab, { example: $('tplExample').checked }))));
  $('dataCsvBtn').addEventListener('click', () => {
    const text = C().csv[C().tab] || '';
    if (!text.trim()) return;
    saveFile(safeName(C().settings.clientName) + '-' + CSV_NAME[C().tab] + '.csv', G.csvBytes(G.tabCsv(C().tab, text)));
  });
  $('tplZipBtn').addEventListener('click', () => {
    const example = $('tplExample').checked;
    const entries = ALL_TABS.map((t) => ({ name: 'AD-Templates/' + CSV_NAME[t] + '.csv', bytes: G.csvBytes(G.csvTemplate(t, { example })) }));
    saveFile('AD-CSV-Templates.zip', G.makeZip(entries));
  });

  // ---------- progress from logs ----------
  const STATUS = {
    Completed: ['ok', 'Done'], NeedsPlanId: ['wait', 'Needs plan ID'], StoppedAtPrerequisites: ['wait', 'Prerequisites missing'],
    PlanMismatch: ['bad', 'Plan changed'], Failed: ['bad', 'Failed'],
  };
  async function addRunFiles(list) {
    const picked = Array.from(list).filter((f) => /\.summary\.json$/i.test(f.name));
    if (!picked.length) { status('No .summary.json files found. Pick the logs folder the scripts wrote, or the summary files in it.', true); return; }
    const texts = await Promise.all(picked.map((f) => f.text()));
    const r = G.summarizeRuns(texts);
    const name = String(C().settings.clientName || '');
    const mine = r.runs.filter((x) => !x.Client || x.Client === name);
    const known = new Set(C().runs.map((x) => x.Script + '|' + x.RunId));
    let added = 0;
    for (const x of mine) if (!known.has(x.Script + '|' + x.RunId)) { C().runs.push(x); added++; }
    C().runs = G.summarizeRuns(C().runs.map((x) => JSON.stringify(x))).runs.slice(0, 1000);
    save(); renderRuns();
    const other = r.runs.length - mine.length;
    status('Added ' + added + ' run' + (added === 1 ? '' : 's') + (other ? '; skipped ' + other + ' from another client' : '') + (r.bad ? '; ' + r.bad + ' file(s) could not be read' : '') + '.', !!(other || r.bad));
  }
  $('logFiles').addEventListener('change', (e) => { addRunFiles(e.target.files); e.target.value = ''; });
  $('logDir').addEventListener('change', (e) => { addRunFiles(e.target.files); e.target.value = ''; });
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer && e.dataTransfer.files) addRunFiles(e.dataTransfer.files); });
  let runsArmed = null;
  $('clearRuns').addEventListener('click', () => {
    if (!runsArmed) {
      $('clearRuns').textContent = 'Click again to clear';
      runsArmed = setTimeout(() => { $('clearRuns').textContent = 'Clear runs'; runsArmed = null; }, 4000);
      return;
    }
    clearTimeout(runsArmed); runsArmed = null; $('clearRuns').textContent = 'Clear runs';
    C().runs = []; save(); renderRuns(); status('Cleared the saved runs for this client.');
  });
  function renderRuns() {
    const scripts = files.filter((f) => /^\d\d[a-z]?-/.test(f.file) && !f.file.startsWith('99-'));
    const runs = C().runs;
    const latest = {}, latestLive = {};
    for (const r of runs) {
      if (!latest[r.Script]) latest[r.Script] = r;
      if (r.Mode === 'Execute' && r.Status === 'Completed' && !latestLive[r.Script]) latestLive[r.Script] = r;
    }
    const total = scripts.length || 1;
    const done = scripts.filter((f) => latestLive[f.file.replace(/\.ps1$/, '')]).length;
    $('progBar').style.width = Math.round((done / total) * 100) + '%';
    $('progTitle').textContent = scripts.length ? done + ' of ' + scripts.length + ' scripts applied' : 'Progress';
    $('navProgress').textContent = scripts.length && runs.length ? Math.round((done / total) * 100) + '%' : '';
    $('progNote').textContent = runs.length ? runs.length + ' runs saved for ' + (C().settings.clientName || 'this client') + '. A script counts as applied after an -Execute run that completed.' : 'No runs yet for ' + (C().settings.clientName || 'this client') + '.';
    const when = (t) => (t ? String(t).replace('T', ' ').slice(0, 16) : '');
    $('runTable').innerHTML = '<thead><tr><th>Script</th><th>Last run</th><th>Mode</th><th>Plan ID</th><th>Changes</th><th>Where, when</th></tr></thead><tbody>' +
      (scripts.length ? scripts : []).map((f) => {
        const key = f.file.replace(/\.ps1$/, '');
        const r = latest[key];
        if (!r) return '<tr><td>' + esc(f.file) + '</td><td><span class="pill none">Not run</span></td><td></td><td></td><td></td><td></td></tr>';
        const [cls, label] = STATUS[r.Status] || ['none', r.Status];
        const applied = latestLive[key] && latestLive[key] !== r ? ' · applied ' + esc(when(latestLive[key].Finished)) : '';
        return '<tr><td>' + esc(f.file) + '</td><td><span class="pill ' + cls + '">' + esc(label) + '</span>' + (r.Error ? '<div class="note">' + esc(r.Error) + '</div>' : '') + '</td><td>' + (r.Mode === 'Execute' ? 'Execute' : 'Dry run') + '</td><td>' + esc(r.PlanId || '') + '</td><td>' +
          esc((r.Mode === 'Execute' ? r.Done + ' made' : r.Planned + ' planned') + ', ' + r.Skipped + ' in place' + (r.Warnings ? ', ' + r.Warnings + ' warnings' : '')) + '</td><td>' + esc((r.Computer || '') + ', ' + when(r.Finished)) + applied + '</td></tr>';
      }).join('') + '</tbody>';
  }

  // ---------- sample / clear ----------
  $('sampleBtn').addEventListener('click', () => {
    const keepRuns = C().runs;
    store.clients[store.current] = sampleClient();
    C().runs = keepRuns;
    save(); renderAll(); status('Sample data loaded into this client.');
  });
  let clearArmed = null;
  $('clearBtn').addEventListener('click', () => {
    if (!clearArmed) {
      $('clearBtn').textContent = 'Click again to clear this client';
      clearArmed = setTimeout(() => { $('clearBtn').textContent = 'Clear'; clearArmed = null; }, 4000);
      return;
    }
    clearTimeout(clearArmed); clearArmed = null; $('clearBtn').textContent = 'Clear';
    const name = C().settings.clientName;
    store.clients[store.current] = emptyClient(name);
    save(); renderAll(); status('Cleared ' + name + '. Settings are back to defaults.');
  });

  function renderAll() { renderClients(); renderForm(); showTab(); recompute(); }
  renderAll();
}
