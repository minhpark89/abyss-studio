import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createChannelBoard} from '../lib/channel-board.js';
import {createChannelManager} from '../lib/channel-manager.js';
import {createChecklistStore} from '../lib/episode-checklist.js';
import {createFleetDB} from '../lib/fleet-db.js';
import {createFleetHub} from '../lib/fleet-hub.js';
import {createScheduleRunner} from '../lib/schedule-runner.js';
import {runCli, parseCliArgs} from '../scripts/abyss-cli.mjs';
import {detectCapabilities} from '../scripts/fleet-worker.mjs';

const execFileAsync = promisify(execFile);
const studioRoot = path.resolve(import.meta.dirname, '..');

function rmSafe(dir) {
  try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 6, retryDelay: 60}); } catch {}
}

function mkFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-dot2-'));
  const dataDir = path.join(dir, 'data');
  const prodDir = path.join(dir, 'production');
  fs.mkdirSync(path.join(dataDir, 'channel-observations'), {recursive: true});
  fs.mkdirSync(path.join(prodDir, 'channels'), {recursive: true});

  const makeCh = (slug, cp, links = {}) => {
    const cdir = path.join(prodDir, 'channels', slug);
    fs.mkdirSync(cdir, {recursive: true});
    fs.writeFileSync(path.join(cdir, 'checkpoint.json'), JSON.stringify({
      channel: slug,
      slug,
      name: cp.name || slug,
      market: 'US',
      language: 'en-US',
      date: '2026-12-21',
      episode: cp.episode || 'EP01',
      title: cp.title || 'Sample Episode',
      status: cp.status || 'Đang dựng',
      publication: cp.publication || 'Chưa đăng',
      next: cp.next || 'Hoàn thiện tập',
      decisions: ['Khóa chuẩn test'],
      jobs: [],
      queue: [],
      ...(cp.master ? {master: cp.master} : {}),
      ...(cp.upload_manifest ? {upload_manifest: cp.upload_manifest} : {}),
      links,
    }, null, 2));
    fs.writeFileSync(path.join(cdir, 'WORKFLOW.md'), `---\nchannel: ${slug}\nengine: doc-25d-canvas\nmarket: US\nlanguage: en-US\n---\n\n## Stage: brief_hook\nTest stage.\n`);
  };

  makeCh('abyss-fieldnotes', {name: 'Abyss Fieldnotes', episode: 'S03E05', status: 'Đang dựng bản 12 phút'});
  makeCh('pip-and-plunk', {name: 'Pip & Plunk', episode: 'PP14', status: 'Đang chuẩn bị 3 Shorts'});
  makeCh('robolox', {name: 'Roblox Stories', episode: 'RB015', status: 'Đang dựng tập Noel'});

  // Seed a ready-to-post package for weather-casebook so scheduler verifies skip_ready!
  const wcDir = path.join(prodDir, 'episodes', 'WC010', 'delivery');
  fs.mkdirSync(wcDir, {recursive: true});
  fs.writeFileSync(path.join(wcDir, 'YOUTUBE_UPLOAD.md'), '# Upload WC010\n');
  fs.writeFileSync(path.join(prodDir, 'episodes', 'WC010', 'master.mp4'), 'mock-mp4');
  makeCh('weather-casebook', {
    name: 'Weather Casebook',
    episode: 'WC010',
    status: 'Sẵn sàng đăng tay',
    master: {kind: 'full', file: 'production/episodes/WC010/master.mp4'},
  }, {
    'Gói đăng': 'production/episodes/WC010/delivery/YOUTUBE_UPLOAD.md',
  });

  // Bind robolox -> reukechuyen real YT OAuth name
  fs.writeFileSync(path.join(dataDir, 'channel-links.json'), JSON.stringify({
    robolox: 'UCwZjHG-n9hxN6LxlzX3cUqA',
  }, null, 2));

  const board = createChannelBoard(path.join(dataDir, 'channel-board.json'));
  const fakeYt = () => ({
    configured: true,
    channels: [
      {id: 'UCwZjHG-n9hxN6LxlzX3cUqA', title: 'reukechuyen', handle: '@reukechuyen', authorized: true},
    ],
  });
  const fixedClock = () => new Date('2026-12-22T02:00:00.000Z'); // 2026-12-22 09:00 VN
  const manager = createChannelManager({
    baseDataRoot: dir,
    baseData: dataDir,
    baseProduction: prodDir,
    board,
    getYoutubeStatus: fakeYt,
    syncYoutubeFn: async () => ({ok: true, updated: [{id: 'UCwZjHG-n9hxN6LxlzX3cUqA', title: 'reukechuyen', handle: '@reukechuyen'}], errors: []}),
    clock: fixedClock,
    onEmit: () => {},
  });
  const checklists = createChecklistStore({rootDir: path.join(dataDir, 'checklists')});
  const db = createFleetDB({dbPath: path.join(dataDir, 'fleet.sqlite3'), dataDir: dir, defaultNode: 'laptop-burst'});
  const fleetHub = createFleetHub({db});

  return {dir, dataDir, prodDir, board, manager, checklists, db, fleetHub, fixedClock};
}

test('Đợt 2: evaluateSchedulePlan separates Laptop vs PC 24/7 channels, skips ready_to_post, and detects resumable checkpoints', async () => {
  const fx = mkFixture();
  try {
    // Make pip-and-plunk have a Gate-1-passed checklist so scheduler detects resume_checkpoint!
    const cl = fx.checklists.init({channel: 'pip-and-plunk', episode: 'PP14', title: 'Paradox Chamber'});
    // Pass brief_hook & gate1_brief_approval
    fx.checklists.updateItem('pip-and-plunk', 'PP14', 'brief_hook', {status: 'passed'});
    fx.checklists.updateItem('pip-and-plunk', 'PP14', 'gate1_brief_approval', {status: 'passed'});

    const runner = createScheduleRunner({
      baseDataRoot: fx.dir,
      baseData: fx.dataDir,
      baseProduction: fx.prodDir,
      channelManager: fx.manager,
      checklists: fx.checklists,
      fleetHub: fx.fleetHub,
      clock: fx.fixedClock,
      localNodeId: 'laptop-burst',
      localRole: 'worker',
      quickProbeFn: async () => ({running: false}),
      telemetryFn: async () => ({gpu: {name: 'RTX 3050 Ti', temp_c: 52, auto_drain: false}}),
      onEmit: () => {},
    });

    const laptopPlan = await runner.evaluateSchedulePlan({profile: 'laptop-catchup', node: 'laptop-burst'});
    const bySlug = new Map(laptopPlan.items.map(i => [i.slug, i]));

    // 2026-12-22: abyss-fieldnotes (anchor 12-20, every 2 days) -> dueToday!
    assert.equal(bySlug.get('abyss-fieldnotes')?.action, 'prepare_due');
    assert.equal(bySlug.get('abyss-fieldnotes')?.dueToday, true);
    // 2026-12-22: pip-and-plunk (anchor 12-21, alternating -> Day B 1 Long today!) -> resume_checkpoint!
    assert.equal(bySlug.get('pip-and-plunk')?.action, 'resume_checkpoint');
    assert.equal(bySlug.get('pip-and-plunk')?.resumableEpisode, 'PP14');
    // PC 24/7 channels excluded from Laptop plan
    assert.equal(bySlug.get('robolox')?.action, 'other_node');
    assert.equal(bySlug.get('weather-casebook')?.action, 'other_node');
    assert.equal(laptopPlan.queue.length, 2);

    // PC 24/7 overnight plan: robolox (reukechuyen) dueToday starting 2026-12-22; weather-casebook has ready_to_post -> skip_ready!
    const pcPlan = await runner.evaluateSchedulePlan({profile: 'pc247-overnight', node: 'pc-247-hub'});
    const pcBySlug = new Map(pcPlan.items.map(i => [i.slug, i]));
    assert.equal(pcBySlug.get('robolox')?.title, 'reukechuyen');
    assert.equal(pcBySlug.get('robolox')?.action, 'prepare_due');
    assert.equal(pcBySlug.get('weather-casebook')?.action, 'skip_ready');
    assert.equal(pcBySlug.get('abyss-fieldnotes')?.action, 'other_node');
    assert.equal(pcPlan.queue.length, 1);
    assert.equal(pcPlan.queue[0].slug, 'robolox');

    // Archiving robolox must immediately remove it from PC 24/7 queue
    fx.manager.archiveChannel('robolox', {reason: 'Pause test'});
    const pcPlanAfterArchive = await runner.evaluateSchedulePlan({profile: 'pc247-overnight', node: 'pc-247-hub'});
    assert.equal(pcPlanAfterArchive.queue.length, 0);
  } finally {
    fx.db.close();
    rmSafe(fx.dir);
  }
});

test('Đợt 2: Laptop catch-up wakes wireproxy/Muse, prevents duplicate runs via slot receipts, and enforces Single-GPU lock', async () => {
  const fx = mkFixture();
  try {
    let wakeCalls = 0;
    const processed = [];
    const fakeAutopilot = {
      async runAutopilotCycle({channels}) {
        processed.push(...channels);
        const per = {};
        for (const c of channels) per[c] = {channel: c, optimizations: 0, proposal_launched: null, overnight_step: null};
        return {ok: true, channels_processed: channels.length, per_channel: per};
      },
    };

    const runner = createScheduleRunner({
      baseDataRoot: fx.dir,
      baseData: fx.dataDir,
      baseProduction: fx.prodDir,
      channelManager: fx.manager,
      autopilot: fakeAutopilot,
      checklists: fx.checklists,
      fleetHub: fx.fleetHub,
      clock: fx.fixedClock,
      localNodeId: 'laptop-burst',
      localRole: 'worker',
      quickProbeFn: async () => ({running: false}),
      ensureGatewayFn: async () => { wakeCalls++; return true; },
      gatewayStatusFn: async () => ({running: true, ready_for_generation: true, vpn: {active: true, country_code: 'JP'}, account_count: 2}),
      telemetryFn: async () => ({gpu: {name: 'RTX 3050 Ti', temp_c: 55, auto_drain: false}}),
      onEmit: () => {},
    });

    // 1. First catch-up run processes abyss-fieldnotes + pip-and-plunk and wakes Muse once
    const run1 = await runner.runScheduledQueue({profile: 'laptop-catchup', node: 'laptop-burst'});
    assert.equal(run1.ok, true);
    assert.equal(run1.status, 'completed');
    assert.equal(run1.processedCount, 2);
    assert.equal(wakeCalls, 1);
    assert.equal(run1.wakeMuse.vpnCountry, 'JP');
    assert.deepEqual(processed.sort(), ['abyss-fieldnotes', 'pip-and-plunk']);
    assert.equal(runner.inspectGpuLock().locked, false);

    // 2. Second catch-up run on same day MUST skip already-checked slots (zero duplication!)
    const run2 = await runner.runScheduledQueue({profile: 'laptop-catchup', node: 'laptop-burst'});
    assert.equal(run2.ok, true);
    assert.equal(run2.status, 'up_to_date');
    assert.equal(run2.processedCount, 0);
    assert.equal(wakeCalls, 1); // Did NOT wake Muse again!

    // 3. Single-GPU Queue exclusion: active live lock returns busy cleanly
    const held = runner.acquireGpuLock({runId: 'busy-test', profile: 'pc247-overnight', targetNode: 'laptop-burst', channels: ['abyss-fieldnotes']});
    assert.equal(held.acquired, true);
    const blocked = await runner.runScheduledQueue({profile: 'laptop-catchup', node: 'laptop-burst', force: true});
    assert.equal(blocked.ok, false);
    assert.equal(blocked.busy, true);
    assert.equal(blocked.status, 'gpu_queue_busy');
    runner.releaseGpuLock('busy-test');

    // 4. Stale lock (dead PID) auto-recovers cleanly
    const lockPath = path.join(fx.dataDir, 'scheduler', 'gpu-queue.lock');
    fs.writeFileSync(lockPath, JSON.stringify({runId: 'stale-999', pid: 9999999, startedAt: '2026-12-20T00:00:00.000Z'}));
    const recovered = await runner.runScheduledQueue({profile: 'laptop-catchup', node: 'laptop-burst', channels: ['abyss-fieldnotes'], force: true});
    assert.equal(recovered.ok, true);
    assert.equal(recovered.status, 'completed');

    // 5. Thermal auto-drain guard (>= 85C)
    const hotRunner = createScheduleRunner({
      baseDataRoot: fx.dir,
      baseData: fx.dataDir,
      baseProduction: fx.prodDir,
      channelManager: fx.manager,
      autopilot: fakeAutopilot,
      checklists: fx.checklists,
      fleetHub: fx.fleetHub,
      clock: fx.fixedClock,
      localNodeId: 'pc-247-hub',
      localRole: 'hybrid',
      quickProbeFn: async () => ({running: true}),
      telemetryFn: async () => ({gpu: {name: 'RTX 3060', temp_c: 88, auto_drain: true}}),
      onEmit: () => {},
    });
    const hotRes = await hotRunner.runScheduledQueue({profile: 'pc247-overnight', node: 'pc-247-hub', force: true});
    assert.equal(hotRes.status, 'thermal_drained');
  } finally {
    fx.db.close();
    rmSafe(fx.dir);
  }
});

test('Đợt 2: Remote Fleet dispatch targets specific node via node:<id> capability isolation', async () => {
  const fx = mkFixture();
  try {
    const runner = createScheduleRunner({
      baseDataRoot: fx.dir,
      baseData: fx.dataDir,
      baseProduction: fx.prodDir,
      channelManager: fx.manager,
      fleetHub: fx.fleetHub,
      clock: fx.fixedClock,
      localNodeId: 'laptop-burst',
      localRole: 'hybrid', // use local fleetHub DB directly in unit test
      onEmit: () => {},
    });

    const dispatched = await runner.dispatchRun({
      channel: 'robolox',
      targetNode: 'pc-247-hub',
      profile: 'pc247-overnight',
      execute: true,
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.dispatched, 'fleet_local_hub');
    assert.equal(dispatched.job.kind, 'schedule_prepare');
    assert.deepEqual(dispatched.job.capabilities, ['node:pc-247-hub']);

    // Laptop worker MUST NOT claim a pc-247-hub targeted job
    const wrongClaim = await fx.fleetHub.claimJob({
      worker_id: 'laptop-burst',
      capabilities: ['codex', 'qa', 'scheduler', 'node:laptop-burst'],
    });
    assert.equal(wrongClaim.claimed, false);

    // PC 24/7 worker DOES claim it cleanly
    const rightClaim = await fx.fleetHub.claimJob({
      worker_id: 'pc-247-hub',
      capabilities: ['codex', 'qa', 'scheduler', 'node:pc-247-hub'],
    });
    assert.equal(rightClaim.claimed, true);
    assert.equal(rightClaim.job.channel_slug, 'robolox');

    // detectCapabilities includes node:<id> & scheduler
    const caps = detectCapabilities({gpu: {name: 'RTX 3060', vram_total_mb: 12288}});
    assert.ok(caps.includes('scheduler'));
    assert.ok(caps.some(c => c.startsWith('node:')));
    assert.ok(caps.includes('vram:8gb+'));
  } finally {
    fx.db.close();
    rmSafe(fx.dir);
  }
});

test('Đợt 2: Unified abyss CLI commands (status, channel add/archive/restore/sync, schedule set/check, run --dry-run)', async () => {
  const fx = mkFixture();
  try {
    const runner = createScheduleRunner({
      baseDataRoot: fx.dir,
      baseData: fx.dataDir,
      baseProduction: fx.prodDir,
      channelManager: fx.manager,
      checklists: fx.checklists,
      fleetHub: fx.fleetHub,
      clock: fx.fixedClock,
      localNodeId: 'laptop-burst',
      localRole: 'worker',
      quickProbeFn: async () => ({running: false}),
      telemetryFn: async () => ({gpu: {name: 'RTX 3050 Ti', temp_c: 50, auto_drain: false}}),
      onEmit: () => {},
    });

    const execCli = async argv => {
      const out = [];
      const err = [];
      const res = await runCli(argv, {
        channelManager: fx.manager,
        fleetHub: fx.fleetHub,
        scheduleRunner: runner,
        stdout: s => out.push(s),
        stderr: s => err.push(s),
      });
      return {res, stdout: out.join('\n'), stderr: err.join('\n')};
    };

    // Parse flags test
    const parsed = parseCliArgs(['schedule', 'set', 'robolox', '--node', 'pc-247-hub', '--cadence=daily', '--enable', '--json']);
    assert.deepEqual(parsed.positionals, ['schedule', 'set', 'robolox']);
    assert.equal(parsed.flags.node, 'pc-247-hub');
    assert.equal(parsed.flags.cadence, 'daily');
    assert.equal(parsed.flags.enable, true);

    // 1. abyss status --json
    const st = await execCli(['status', '--json']);
    assert.equal(st.res.ok, true);
    const stDoc = JSON.parse(st.stdout);
    assert.equal(stDoc.node, 'laptop-burst');
    assert.equal(stDoc.channels, 4);

    // 2. abyss channel sync --json
    const sy = await execCli(['channel', 'sync', '--json']);
    assert.equal(sy.res.ok, true);
    const syDoc = JSON.parse(sy.stdout);
    assert.equal(syDoc.synced.some(s => s.slug === 'robolox' && s.title === 'reukechuyen'), true);

    // 3. abyss channel add + schedule set + archive + restore
    const added = await execCli(['channel', 'add', 'Ocean Signal Lab', '--template', 'doc-25d', '--node', 'pc-247-hub', '--cadence', 'daily', '--json']);
    assert.equal(added.res.ok, true);
    const addedDoc = JSON.parse(added.stdout);
    assert.equal(addedDoc.channel.slug, 'ocean-signal-lab');
    assert.equal(addedDoc.channel.assignedNode, 'pc-247-hub');

    const schedSet = await execCli(['schedule', 'set', 'ocean-signal-lab', '--cadence', 'every_2_days', '--time', '21:00', '--enable', '--json']);
    assert.equal(schedSet.res.ok, true);
    assert.equal(JSON.parse(schedSet.stdout).channel.schedule.publishTimeVn, '21:00');

    const arch = await execCli(['channel', 'archive', 'ocean-signal-lab', '--reason', 'CLI test', '--json']);
    assert.equal(arch.res.ok, true);
    const rest = await execCli(['channel', 'restore', 'ocean-signal-lab', '--json']);
    assert.equal(rest.res.ok, true);

    // 4. abyss run --all-due --dry-run --json
    const dry = await execCli(['run', '--all-due', '--profile', 'laptop-catchup', '--dry-run', '--json']);
    assert.equal(dry.res.ok, true);
    const dryDoc = JSON.parse(dry.stdout);
    assert.equal(dryDoc.dryRun, true);
    assert.equal(dryDoc.plan.queue.length, 2);

    // 5. Subprocess smoke check on scripts/abyss-cli.mjs --help
    const {stdout: helpOut} = await execFileAsync(process.execPath, [path.join(studioRoot, 'scripts/abyss-cli.mjs'), '--help'], {
      windowsHide: true,
      timeout: 15000,
    });
    assert.match(helpOut, /Abyss Studio Unified CLI/);
    assert.match(helpOut, /abyss run/);
  } finally {
    fx.db.close();
    rmSafe(fx.dir);
  }
});

test('Đợt 2: Isolated native-server /api/scheduler/* HTTP endpoints E2E', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-dot2-http-'));
  const port = 4390 + Math.floor(Math.random() * 50);
  const child = spawn(process.execPath, [path.join(studioRoot, 'native-server.js')], {
    cwd: studioRoot,
    windowsHide: true,
    env: {
      ...process.env,
      ABYSS_DATA_DIR: dir,
      ABYSS_NODE_ID: 'laptop-burst',
      ABYSS_ROLE: 'standalone',
      ABYSS_DISABLE_AUTO_MUSE: '1',
      ABYSS_DISABLE_TASK_PROBE: '1',
      NATIVE_STUDIO_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timeout')), 12000);
      child.stdout.on('data', chunk => {
        if (String(chunk).includes(`127.0.0.1:${port}`)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code})`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const headers = {'Content-Type': 'application/json', 'X-Abyss-Client': '1'};

    // Create a channel so scheduler has active workspace
    const cRes = await fetch(`${base}/api/studio/channels/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({name: 'HTTP Test Channel', template: 'doc-25d', assignedNode: 'laptop-burst'}),
    });
    assert.equal(cRes.status, 201);

    // GET /api/scheduler/status
    const stRes = await fetch(`${base}/api/scheduler/status`);
    assert.equal(stRes.status, 200);
    const stDoc = await stRes.json();
    assert.equal(stDoc.ok, true);
    assert.equal(stDoc.localNode, 'laptop-burst');
    assert.equal(stDoc.activeProfile, 'laptop-catchup');
    assert.ok(stDoc.machines['laptop-burst']);
    assert.ok(stDoc.machines['pc-247-hub']);

    // POST /api/scheduler/check
    const chkRes = await fetch(`${base}/api/scheduler/check`, {
      method: 'POST',
      headers,
      body: JSON.stringify({profile: 'laptop-catchup'}),
    });
    assert.equal(chkRes.status, 200);
    const chkDoc = await chkRes.json();
    assert.equal(chkDoc.ok, true);
    assert.ok(chkDoc.items.some(i => i.slug === 'http-test-channel'));

    // POST /api/scheduler/run (dryRun)
    const runRes = await fetch(`${base}/api/scheduler/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({profile: 'laptop-catchup', dryRun: true}),
    });
    assert.equal(runRes.status, 200);
    const runDoc = await runRes.json();
    assert.equal(runDoc.ok, true);
    assert.equal(runDoc.dryRun, true);
    assert.equal(runDoc.dispatched, 'local');
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
    rmSafe(dir);
  }
});
