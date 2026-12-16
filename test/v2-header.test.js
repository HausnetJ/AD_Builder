'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/adgen.js');
const { SAMPLE_CSV } = require('./fixtures.js');

function files(over) {
  const d = {};
  for (const t of Object.keys(SAMPLE_CSV)) d[t] = G.mapTab(t, SAMPLE_CSV[t]).rows;
  const { model } = G.buildModel(Object.assign(G.defaultSettings(), over || {}), d);
  return G.generateAll(model, { generatedAt: '2026-12-15 09:00:00' }).filter((f) => f.file.endsWith('.ps1') && f.file !== 'Sign-All.ps1' && !f.file.startsWith('Tests/'));
}
const mainOf = (c) => c.slice(c.indexOf('$Main = {'), c.indexOf('# ---- End of main work'));

test('plan lock: every script has -PlanId, a rehearsal pass and a plan ID', () => {
  for (const f of files()) {
    const c = f.content;
    assert.match(c, /\[string\]\$PlanId/, f.file);
    assert.match(c, /\$PlanLock = \$true/, f.file);
    assert.match(c, /function Get-PlanId /, f.file);
    assert.match(c, /function Write-Plan /, f.file);
    assert.match(c, /\$Main = \{/, f.file);
    assert.match(c, /# ---- End of main work/, f.file);
    assert.match(c, /-Execute -PlanId \{1\}/, f.file);
    assert.match(c, /does not match the current plan/, f.file);
  }
});

test('plan lock can be switched off', () => {
  for (const f of files({ planLock: false })) assert.match(f.content, /\$PlanLock = \$false/, f.file);
});

test('main work decides "is this real" with $script:Live, never $Execute', () => {
  for (const f of files()) {
    const main = mainOf(f.content);
    assert.ok(main.length > 50, f.file + ' main block not found');
    assert.doesNotMatch(main, /\$Execute\b/, f.file + ' main work refers to $Execute');
  }
});

test('confirmation prompts only fire on the live pass', () => {
  for (const f of files()) assert.match(f.content, /function Confirm-Typed \{[\s\S]*?if \(-not \$script:Live\) \{ return \}/, f.file);
});

test('run summary: every run writes a summary.json with status and plan ID', () => {
  for (const f of files()) {
    const c = f.content;
    assert.match(c, /\.summary\.json/, f.file);
    for (const k of ['Script', 'RunId', 'Mode', 'Status', 'PlanId', 'Planned', 'Done', 'Skipped', 'Warnings', 'Computer', 'Client', 'Started', 'Finished']) {
      assert.match(c, new RegExp('\\b' + k + ' = '), f.file + ' summary lacks ' + k);
    }
    for (const st of ['Completed', 'StoppedAtPrerequisites', 'NeedsPlanId', 'PlanMismatch', 'Failed']) assert.ok(c.includes("'" + st + "'"), f.file + ' lacks status ' + st);
  }
});

test('analyzer: Write-Host and ShouldProcess are suppressed with a reason', () => {
  for (const f of files()) {
    assert.match(f.content, /SuppressMessageAttribute\('PSAvoidUsingWriteHost'/, f.file);
    assert.match(f.content, /SuppressMessageAttribute\('PSUseShouldProcessForStateChangingFunctions'/, f.file);
  }
});

test('summarizeRuns: latest run per script, skips bad files, tolerates a BOM', () => {
  const runs = [
    { Script: '03-OUs', RunId: 'a', Mode: 'DryRun', Status: 'Completed', Finished: '2026-12-15T09:00:00', Client: 'Client', Planned: 5, Done: 0 },
    { Script: '03-OUs', RunId: 'b', Mode: 'Execute', Status: 'Completed', Finished: '2026-12-15T10:00:00', Client: 'Client', Planned: 0, Done: 5 },
    { Script: '05-Users', RunId: 'c', Mode: 'Execute', Status: 'Failed', Finished: '2026-12-15T11:00:00', Client: 'Client', Error: 'boom' },
  ];
  const texts = runs.map((r, i) => (i === 0 ? '﻿' : '') + JSON.stringify(r));
  texts.push('not json');
  const r = G.summarizeRuns(texts);
  assert.equal(r.bad, 1);
  assert.equal(r.runs.length, 3);
  assert.equal(r.latest['03-OUs'].RunId, 'b');
  assert.equal(r.latest['05-Users'].Status, 'Failed');
  assert.equal(r.runs[0].RunId, 'c');   // newest first
});
