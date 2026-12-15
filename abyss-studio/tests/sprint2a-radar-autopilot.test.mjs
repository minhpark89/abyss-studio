import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {createFleetDB} from '../lib/fleet-db.js';
import {createFleetHub} from '../lib/fleet-hub.js';
import {createChecklistStore} from '../lib/episode-checklist.js';
import {createNicheRadar} from '../lib/niche-radar.js';
import {createChannelAutopilot} from '../lib/channel-autopilot.js';

function makeTempStudio() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-radar-auto-'));
  const prod = path.join(dir, 'production');
  const data = path.join(dir, 'data');
  fs.mkdirSync(path.join(prod, 'channels/abyss-fieldnotes'), {recursive: true});
  fs.mkdirSync(path.join(prod, 'channels/robolox'), {recursive: true});
  fs.mkdirSync(data, {recursive: true});

  fs.writeFileSync(path.join(prod, 'channels/abyss-fieldnotes/checkpoint.json'), JSON.stringify({
    slug: 'abyss-fieldnotes', name: 'Abyss Fieldnotes', episode: 'S03E02',
    title: 'Why Does a Humboldt Squid Turn Half Dark When It Hunts?', status: 'sample', next: 'Duyệt bản mẫu',
  }));
  fs.writeFileSync(path.join(prod, 'channels/abyss-fieldnotes/WORKFLOW.md'), [
    '---',
    'channel: abyss-fieldnotes',
    'engine: doc-2d-3d',
    'market: US',
    'language: en-US',
    '---',
    '',
    '## Stage: brief_hook',
    'Chốt tình huống biển sâu.',
    '',
    '## Stage: scene_render',
    'Dựng cảnh 3D.',
  ].join('\n'));

  fs.writeFileSync(path.join(prod, 'channels/robolox/checkpoint.json'), JSON.stringify({
    slug: 'robolox', name: 'Trạm Số Bảy', episode: 'RB012',
    title: 'Chiếc bánh thứ bảy', status: 'sample', next: 'Tối ưu 60fps',
  }));
  fs.writeFileSync(path.join(prod, 'channels/robolox/WORKFLOW.md'), [
    '---',
    'channel: robolox',
    'engine: roblox-3d',
    'market: VN/Global',
    'language: vi-VN',
    '---',
    '',
    '## Stage: brief_hook',
    'Chốt kịch bản Roblox.',
  ].join('\n'));

  return {dir, prod, data};
}

test('Daily Key Radar scans offline, saves custom seeds, and 1-click launches Episode Proposal + Checklist + Gate 1 Approval', async () => {
  const {dir, prod, data} = makeTempStudio();
  const db = createFleetDB({dbPath: path.join(data, 'fleet.sqlite3'), dataDir: dir, defaultNode: 'hub-test'});
  const hub = createFleetHub({db});
  const checklists = createChecklistStore({rootDir: path.join(data, 'checklists')});
  const fakeBoard = {read: () => ({channels: [], tasks: []}), mutate: () => ({})};
  const radar = createNicheRadar({baseDataRoot: dir, baseData: data, baseProduction: prod, checklists, board: fakeBoard, fleetHub: hub});

  try {
    const saved = radar.saveChannelSeeds('abyss-fieldnotes', ['giant squid mystery', 'mariana trench anglerfish']);
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.profile.seeds, ['giant squid mystery', 'mariana trench anglerfish']);

    const scanRes = await radar.scan({channel: 'all', offline: true});
    assert.equal(scanRes.ok, true);
    assert.ok(scanRes.latest.has_data);
    const afKeys = scanRes.latest.channels['abyss-fieldnotes']?.keys || [];
    assert.ok(afKeys.length > 0);
    assert.ok(afKeys[0].opportunity_score >= 40);

    // 1-click Launch Episode from top Key -> allocates S03E03, writes proposal JSON, checklist, and Gate 1 approval
    const top = afKeys[0];
    const launched = await radar.launchEpisodeFromKey({
      channel: 'abyss-fieldnotes',
      key_id: top.key_id,
      keyword: top.keyword,
      suggested_title: top.suggested_title,
      hook_angle: top.hook_angle,
      thumbnail_concept: top.thumbnail_concept,
      opportunity_score: top.opportunity_score,
    });
    assert.equal(launched.ok, true);
    assert.equal(launched.episode, 'S03E03');
    assert.ok(launched.approval_id);
    assert.ok(fs.existsSync(path.join(dir, launched.proposal_path)));
    assert.ok(checklists.read('abyss-fieldnotes', 'S03E03'));

    // Verify Gate 1 approval exists in SQLite fleet DB
    const snap = await db.snapshot();
    assert.ok(snap.approvals.some(a => a.approval_id === launched.approval_id && a.gate_kind === 'brief_hook' && a.status === 'pending'));

    // Launching a second key allocates S03E04 (never overwrites!)
    const nextCode = radar.nextEpisodeCode('abyss-fieldnotes');
    assert.equal(nextCode, 'S03E04');
  } finally {
    db.close?.();
    await new Promise(r => setTimeout(r, 80));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Per-Channel Workflow Optimizer synthesizes channel-specific rules, applies with backup, and Autopilot respects manual vs semi_auto', async () => {
  const {dir, prod, data} = makeTempStudio();
  const db = createFleetDB({dbPath: path.join(data, 'fleet.sqlite3'), dataDir: dir, defaultNode: 'hub-test'});
  const hub = createFleetHub({db});
  const checklists = createChecklistStore({rootDir: path.join(data, 'checklists')});
  const fakeBoard = {read: () => ({channels: [], tasks: []}), mutate: () => ({})};
  const radar = createNicheRadar({baseDataRoot: dir, baseData: data, baseProduction: prod, checklists, board: fakeBoard, fleetHub: hub});
  const autopilot = createChannelAutopilot({
    baseDataRoot: dir, baseData: data, baseProduction: prod,
    radar, fleetHub: hub, checklists, board: fakeBoard,
  });

  try {
    // Default mode must be semi_auto
    const cfgs = autopilot.loadAllConfigs();
    assert.equal(cfgs['abyss-fieldnotes'].mode, 'semi_auto');
    assert.equal(cfgs['robolox'].mode, 'semi_auto');

    // Switch robolox to manual while keeping abyss-fieldnotes semi_auto
    autopilot.saveChannelConfig('robolox', {mode: 'manual'});
    autopilot.saveChannelConfig('abyss-fieldnotes', {mode: 'semi_auto', min_breakout_score: 50, auto_compile_growth: false, auto_consolidate_memory: false});

    // Synthesize distinct optimizations for abyss-fieldnotes (missing full-bleed & en-US rules!)
    const opts = await autopilot.synthesizeOptimizations('abyss-fieldnotes');
    assert.ok(opts.items.some(i => /Full-Bleed/i.test(i.title)));
    const fullBleedOpt = opts.items.find(i => /Full-Bleed/i.test(i.title));

    // Apply optimization -> backs up WORKFLOW.md & appends rule under ## Stage: scene_render
    const applied = await autopilot.applyOptimization('abyss-fieldnotes', fullBleedOpt.id);
    assert.equal(applied.ok, true);
    const updatedWf = fs.readFileSync(path.join(prod, 'channels/abyss-fieldnotes/WORKFLOW.md'), 'utf8');
    assert.match(updatedWf, /x=-300\.\.2220/);
    const backups = fs.readdirSync(path.join(data, 'autopilot/workflow-backups'));
    assert.ok(backups.length >= 1, 'Must create timestamped WORKFLOW.md backup before editing');

    // Run full Autopilot cycle (offline): semi_auto drafts 1 Gate 1 proposal; manual drafts 0!
    const cycle = await autopilot.runAutopilotCycle({offline: true});
    assert.equal(cycle.ok, true);
    assert.ok(cycle.per_channel['abyss-fieldnotes'].proposal_launched, 'semi_auto channel should draft Gate 1 proposal for qualifying key');
    assert.equal(cycle.per_channel['robolox'].proposal_launched, null, 'manual channel must NOT auto-draft proposals');

    // Portfolio snapshot aggregates both channels cleanly
    const portfolio = await autopilot.buildPortfolioSnapshot();
    assert.equal(portfolio.totals.channels, 2);
    assert.equal(portfolio.totals.semi_auto_channels, 1);
    assert.ok(portfolio.totals.pending_approvals >= 1);
  } finally {
    db.close?.();
    await new Promise(r => setTimeout(r, 80));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
