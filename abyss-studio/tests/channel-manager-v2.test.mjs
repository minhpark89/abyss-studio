import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

import {createChannelBoard} from '../lib/channel-board.js';
import {createChannelManager, computeChannelSchedule} from '../lib/channel-manager.js';
import {createChannelAutopilot} from '../lib/channel-autopilot.js';
import {createChecklistStore} from '../lib/episode-checklist.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-cm2-'));
  const prod = path.join(dir, 'production');
  const data = path.join(dir, 'data');
  fs.mkdirSync(path.join(prod, 'channels/abyss-fieldnotes'), {recursive: true});
  fs.mkdirSync(path.join(prod, 'channels/robolox'), {recursive: true});
  fs.mkdirSync(data, {recursive: true});

  fs.writeFileSync(path.join(prod, 'channels/abyss-fieldnotes/checkpoint.json'), JSON.stringify({
    slug: 'abyss-fieldnotes',
    name: 'Abyss Fieldnotes',
    prefix: 'D',
    date: '2026-12-20',
    episode: 'S03E05',
    title: 'A Squid at 7,146 Feet',
    language: 'en-US',
    market: 'US',
    youtube_channel_id: 'UC0HHGW2X_MPmuB8CQ_HzV_Q',
    status: 'S03E05 · Sẵn sàng đăng tay.',
    publication: 'Đăng tay ngày 20/12.',
    next: 'Đăng tập dài.',
    jobs: [],
    decisions: [],
    queue: [],
    links: {},
  }, null, 2));

  fs.writeFileSync(path.join(prod, 'channels/robolox/checkpoint.json'), JSON.stringify({
    slug: 'robolox',
    name: 'Trạm Số Bảy (tên đề xuất)',
    prefix: 'RB',
    date: '2026-12-21',
    episode: 'RB015',
    title: 'Đêm Noel ở trạm cũ',
    language: 'vi-VN',
    market: 'VN',
    status: 'Đang hoàn tất render trên PC 24/7.',
    publication: 'Vào lịch từ 22/12.',
    next: 'Gắn OAuth reukechuyen.',
    jobs: [],
    decisions: [],
    queue: [],
    links: {},
  }, null, 2));

  const board = createChannelBoard(path.join(data, 'channel-board.json'));
  board.mutate('channel.create', {
    id: randomUUID(),
    slug: 'robolox',
    name: 'Trạm Số Bảy (tên đề xuất)',
    niche: 'Roblox 3D',
    handle: '',
    color: 'sun',
  });

  return {dir, prod, data, board};
}

test('Channel Manager v2 resolves real YouTube OAuth title (reukechuyen) while preserving robolox slug & board link', async () => {
  const {dir, prod, data, board} = makeTempEnv();
  const mockYtChannels = [
    {id: 'UC0HHGW2X_MPmuB8CQ_HzV_Q', title: 'Abyss Fieldnotes', handle: '@AbyssFieldnotesOcean', authorized: true},
    {id: 'UCwZjHG-n9hxN6LxlzX3cUqA', title: 'reukechuyen', handle: '@reukechuyen', thumbnail: 'https://yt3.ggpht.com/reuke', authorized: true},
  ];
  const mgr = createChannelManager({
    baseRoot: studioRoot,
    baseDataRoot: dir,
    baseData: data,
    baseProduction: prod,
    board,
    getYoutubeStatus: () => ({configured: true, channels: mockYtChannels}),
    syncYoutubeFn: async () => ({
      ok: true,
      updated: [
        {id: 'UCwZjHG-n9hxN6LxlzX3cUqA', title: 'reukechuyen', handle: '@reukechuyen', thumbnail: 'https://yt3.ggpht.com/reuke', changed: true},
      ],
      errors: [],
    }),
    clock: () => new Date('2026-12-21T10:00:00+07:00'),
    onEmit: () => {},
  });

  try {
    // Initially reukechuyen is detected as unbound YouTube OAuth channel
    const snapBefore = mgr.getCatalogSnapshot();
    assert.ok(snapBefore.unboundYoutube.some(u => u.id === 'UCwZjHG-n9hxN6LxlzX3cUqA' && u.title === 'reukechuyen'));
    const rbBefore = snapBefore.channels.find(c => c.slug === 'robolox');
    assert.equal(rbBefore.title, 'Trạm Số Bảy (tên đề xuất)');

    // Bind UCwZjHG-n9hxN6LxlzX3cUqA to robolox -> immediately resolves real YouTube name 'reukechuyen'
    const updated = mgr.updateChannel('robolox', {youtubeId: 'UCwZjHG-n9hxN6LxlzX3cUqA'});
    assert.equal(updated.ok, true);
    assert.equal(updated.channel.title, 'reukechuyen');
    assert.equal(updated.channel.slug, 'robolox');
    assert.equal(updated.channel.localName, 'Trạm Số Bảy (tên đề xuất)');
    assert.equal(updated.channel.youtubeHandle, '@reukechuyen');
    assert.equal(updated.channel.nameSource, 'youtube_oauth');
    assert.ok(updated.channel.boardId, 'Board linkage must remain intact after real YT title resolution');

    // Sync YouTube names updates registry & board cleanly without corrupting checkpoint path
    const syncRes = await mgr.syncYoutubeNames();
    assert.equal(syncRes.ok, true);
    assert.ok(syncRes.synced.some(s => s.slug === 'robolox' && s.title === 'reukechuyen'));
    const rbBoard = board.read().channels.find(c => c.slug === 'robolox');
    assert.equal(rbBoard.name, 'reukechuyen');
    assert.equal(rbBoard.handle, '@reukechuyen');
    // Local checkpoint path stays untouched at robolox
    assert.ok(fs.existsSync(path.join(prod, 'channels/robolox/checkpoint.json')));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Channel Manager v2 1-click creates valid workspace passing channel-checkpoint.py check, and archive/delete NEVER touches production/', async () => {
  const {dir, prod, data, board} = makeTempEnv();
  const mgr = createChannelManager({
    baseRoot: studioRoot,
    baseDataRoot: dir,
    baseData: data,
    baseProduction: prod,
    board,
    getYoutubeStatus: () => ({configured: true, channels: []}),
    clock: () => new Date('2026-12-21T10:00:00+07:00'),
    onEmit: () => {},
  });
  const checklists = createChecklistStore({rootDir: path.join(data, 'checklists')});
  const autopilot = createChannelAutopilot({
    baseDataRoot: dir,
    baseData: data,
    baseProduction: prod,
    checklists,
    board,
    manager: mgr,
  });

  try {
    const created = mgr.createChannel({
      name: 'Zero Alibi',
      template: 'drama-action',
      niche: 'Neo-Noir 2.5D Action Thriller',
      handle: '@ZeroAlibi',
      assignedNode: 'pc-247-hub',
      schedule: {
        cadenceType: 'every_2_days',
        startDate: '2026-12-21',
        publishTimeVn: '20:30',
        enabled: true,
        note: '2 ngày / 1 tập Neo-Noir',
      },
    });
    assert.equal(created.ok, true);
    assert.equal(created.channel.slug, 'zero-alibi');
    assert.equal(created.channel.title, 'Zero Alibi');
    assert.equal(created.channel.assignedNode, 'pc-247-hub');
    for (const rel of created.filesCreated) {
      assert.ok(fs.existsSync(path.join(dir, rel)), `Expected scaffolded file: ${rel}`);
    }

    // Validate generated checkpoint with the official channel-checkpoint.py checker!
    const checkOut = execFileSync(
      'python',
      ['-X', 'utf8', path.join(studioRoot, 'scripts/channel-checkpoint.py'), 'check', 'zero-alibi'],
      {env: {...process.env, ABYSS_DATA_DIR: dir}, encoding: 'utf8'}
    );
    assert.match(checkOut, /checkpoint hợp lệ/);

    // Duplicate slug rejected cleanly with 409
    assert.throws(() => mgr.createChannel({name: 'Zero Alibi', slug: 'zero-alibi'}), err => err.status === 409);

    // Plant a precious MP4 file in production/episodes/ZA001/ and board task to prove 0% disk deletion!
    const mp4Path = path.join(prod, 'episodes/ZA001/zero-alibi-master.mp4');
    fs.mkdirSync(path.dirname(mp4Path), {recursive: true});
    fs.writeFileSync(mp4Path, 'PRECIOUS_MP4_BYTES_DO_NOT_DELETE');
    board.mutate('task.create', {
      id: randomUUID(),
      channelId: created.boardId,
      title: 'Duyệt ZA001',
      niche: 'Noir',
      owner: 'Chủ kênh',
      due: '2026-12-22',
      priority: 'high',
      stage: 'review',
      notes: 'Giữ an toàn task khi gỡ kênh',
    });

    // Archive hides channel from active catalog & autopilot, preserving 100% of production files
    const arch = mgr.archiveChannel('zero-alibi', {reason: 'Tạm dừng thử nghiệm'});
    assert.equal(arch.ok, true);
    assert.equal(arch.productionPreserved, true);
    assert.ok(!mgr.getCatalogSnapshot().channels.some(c => c.slug === 'zero-alibi'));
    assert.ok(mgr.getCatalogSnapshot().archived.some(c => c.slug === 'zero-alibi'));
    assert.equal(autopilot.loadAllConfigs()['zero-alibi'], undefined, 'Archived channel must be excluded from Autopilot');
    const pfArchived = await autopilot.buildPortfolioSnapshot();
    assert.ok(!pfArchived.channels.some(c => c.slug === 'zero-alibi'));
    assert.ok(pfArchived.archived_channels.some(c => c.slug === 'zero-alibi'));
    assert.equal(fs.readFileSync(mp4Path, 'utf8'), 'PRECIOUS_MP4_BYTES_DO_NOT_DELETE');

    // Restore brings it right back
    const rest = mgr.restoreChannel('zero-alibi');
    assert.equal(rest.ok, true);
    assert.ok(mgr.getCatalogSnapshot().channels.some(c => c.slug === 'zero-alibi'));
    assert.ok(autopilot.loadAllConfigs()['zero-alibi'], 'Restored channel must rejoin Autopilot');

    // Safe delete from App removes from UI/board & backs up tasks, while 100% of production/ stays untouched!
    const del = mgr.deleteChannelFromApp('zero-alibi', {reason: 'Dọn danh sách App'});
    assert.equal(del.ok, true);
    assert.equal(del.deletedFromApp, true);
    assert.equal(del.productionPreserved, true);
    assert.ok(fs.existsSync(path.join(dir, del.backupPath)), 'Backup JSON of board metadata/tasks must be written');
    assert.ok(!mgr.getCatalogSnapshot().channels.some(c => c.slug === 'zero-alibi'));
    assert.ok(!mgr.getCatalogSnapshot().archived.some(c => c.slug === 'zero-alibi'));
    assert.ok(!board.read().channels.some(c => c.slug === 'zero-alibi'));
    assert.equal(board.read().archivedTasks.length, 1, 'Detached board tasks must be safely preserved');

    // CRITICAL SAFETY INVARIANT: 0 bytes deleted in production/!
    assert.equal(fs.readFileSync(mp4Path, 'utf8'), 'PRECIOUS_MP4_BYTES_DO_NOT_DELETE');
    assert.ok(fs.existsSync(path.join(prod, 'channels/zero-alibi/checkpoint.json')));
    assert.ok(fs.existsSync(path.join(prod, 'channels/zero-alibi/WORKFLOW.md')));
    assert.ok(fs.existsSync(path.join(prod, 'channels/zero-alibi/AGENTS.md')));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Publishing Schedule Engine computes every_2_days, alternating_shorts_long, future startDate, and prepareByDate accurately', () => {
  const clock = () => new Date('2026-12-21T09:00:00+07:00'); // Monday 21/12/2026 VN

  // Abyss & Weather: every 2 days anchored on 20/12 -> next due is 22/12 (tomorrow)
  const every2 = computeChannelSchedule({
    cadenceType: 'every_2_days',
    anchorDate: '2026-12-20',
    startDate: '2026-12-20',
    publishTimeVn: '20:00',
    dayAPattern: '1 Long',
    autoPrepareLeadDays: 1,
    enabled: true,
  }, {clock, daysAhead: 7});
  assert.equal(every2.dueToday, false);
  assert.equal(every2.dueTomorrow, true);
  assert.equal(every2.nextDate, '2026-12-22');
  assert.equal(every2.prepareByDate, '2026-12-21');
  assert.deepEqual(every2.upcoming.map(u => u.date), ['2026-12-22', '2026-12-24', '2026-12-26']);

  // Pip & Plunk: Day 1 = 3 Shorts (21/12), Day 2 = 1 Long (22/12)
  const alternating = computeChannelSchedule({
    cadenceType: 'alternating_shorts_long',
    anchorDate: '2026-12-21',
    startDate: '2026-12-21',
    publishTimeVn: '19:30',
    dayAPattern: '3 Shorts',
    dayBPattern: '1 Long',
    enabled: true,
  }, {clock, daysAhead: 4});
  assert.equal(alternating.dueToday, true);
  assert.equal(alternating.nextSlotLabel, '3 Shorts');
  assert.deepEqual(alternating.upcoming.map(u => `${u.date}:${u.slotLabel}`), [
    '2026-12-21:3 Shorts',
    '2026-12-22:1 Long',
    '2026-12-23:3 Shorts',
    '2026-12-24:1 Long',
  ]);

  // Roblox / reukechuyen: starts tomorrow 22/12
  const futureStart = computeChannelSchedule({
    cadenceType: 'daily',
    anchorDate: '2026-12-22',
    startDate: '2026-12-22',
    publishTimeVn: '19:00',
    dayAPattern: '1 Tập Roblox',
    enabled: true,
  }, {clock, daysAhead: 4});
  assert.equal(futureStart.waitingStart, true);
  assert.equal(futureStart.dueToday, false);
  assert.equal(futureStart.dueTomorrow, true);
  assert.equal(futureStart.nextDate, '2026-12-22');
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const {port} = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('native-server exposes all Channel Manager v2 HTTP routes end-to-end on an isolated ephemeral port', async () => {
  const {dir, prod} = makeTempEnv();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: {...process.env, ABYSS_DATA_DIR: dir, NATIVE_STUDIO_PORT: String(port)},
    windowsHide: true,
    stdio: 'ignore',
  });

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/studio/channels/catalog`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated native-server should become ready');

    // Static module & HTML routes
    const uiRes = await fetch(`${base}/channel-manager-ui.js`);
    assert.equal(uiRes.status, 200);
    const crHtml = await (await fetch(`${base}/control-room`)).text();
    assert.match(crHtml, /cm2-create-dialog/);
    assert.match(crHtml, /portfolio-calendar-7d/);

    // POST create channel
    const createRes = await fetch(`${base}/api/studio/channels/create`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({
        name: 'Deep Signal',
        template: 'doc-25d',
        assignedNode: 'laptop-burst',
        schedule: {cadenceType: 'every_2_days', startDate: '2026-12-21', enabled: true},
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.channel.slug, 'deep-signal');

    // Portfolio reflects newly created channel & 7-day calendar
    const pf = await (await fetch(`${base}/api/autopilot/portfolio`)).json();
    assert.ok(pf.channels.some(c => c.slug === 'deep-signal'));
    assert.equal(pf.calendar_7d.length, 7);

    // Update schedule & assigned machine
    const updRes = await fetch(`${base}/api/studio/channels/update`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({
        id: 'deep-signal',
        assignedNode: 'pc-247-hub',
        schedule: {cadenceType: 'daily', enabled: true, publishTimeVn: '21:00'},
      }),
    });
    assert.equal(updRes.status, 200);
    const updated = await updRes.json();
    assert.equal(updated.channel.assignedNode, 'pc-247-hub');
    assert.equal(updated.channel.schedule.cadenceType, 'daily');

    // Archive -> Restore -> Safe Delete (production files untouched!)
    assert.equal((await fetch(`${base}/api/studio/channels/archive`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({id: 'deep-signal', reason: 'E2E archive'}),
    })).status, 200);

    assert.equal((await fetch(`${base}/api/studio/channels/restore`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({id: 'deep-signal'}),
    })).status, 200);

    assert.equal((await fetch(`${base}/api/studio/channels/delete`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({id: 'deep-signal', reason: 'E2E safe delete'}),
    })).status, 200);
    assert.ok(fs.existsSync(path.join(prod, 'channels/deep-signal/checkpoint.json')), 'production/ must remain untouched after delete');
  } finally {
    proc.kill();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
