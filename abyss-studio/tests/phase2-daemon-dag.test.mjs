import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {listChannelWorkflows} from '../lib/workflow-spec.js';
import {createChecklistStore} from '../lib/episode-checklist.js';
import {createSessionTreeStore, EVENT_KINDS} from '../lib/session-tree.js';
import {createCodexRpcClient} from '../lib/codex-rpc-client.js';
import {createSymphonyDaemon} from '../lib/symphony-daemon.js';
import {createFleetDB} from '../lib/fleet-db.js';
import {createFleetHub} from '../lib/fleet-hub.js';
import {createCasStore} from '../lib/cas-store.js';
import {createSceneDagEngine} from '../lib/scene-dag.js';
import {createTelemetryTracer} from '../lib/telemetry-tracer.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localFfmpeg = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffmpeg.exe');

test('All 5 channel WORKFLOW.md specs load cleanly with 0 USD paid_vlm_enabled=false policy', () => {
  const workflows = listChannelWorkflows();
  assert.ok(workflows.length >= 5, `Expected 5 workflows, got ${workflows.length}`);
  for (const wf of workflows) {
    assert.equal(wf.exists, true, `Missing WORKFLOW.md for ${wf.channel}`);
    assert.equal(wf.paid_vlm_enabled, false, `paid_vlm_enabled must default to false for ${wf.channel}`);
    assert.equal(wf.max_qa_retries, 3);
    assert.deepEqual(wf.approval_gates, ['brief_hook', 'master']);
    assert.ok(wf.stages.brief_hook && wf.stages.scene_render && wf.stages.qa_funnel);
  }
});

test('Symphony daemon runs fresh-context checklist items, Steering, Gate 1 pause/resolve, branching trees, and bounded 3-retry + infra escalation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-symphony-'));
  let db;
  try {
    const chDir = path.join(dir, 'production/channels/robolox');
    fs.mkdirSync(chDir, {recursive: true});
    fs.writeFileSync(path.join(chDir, 'checkpoint.json'), JSON.stringify({
      slug: 'robolox', name: 'Trạm Số Bảy', episode: 'RB014', title: 'Test Symphony', status: 'sample', next: 'Chạy',
    }));

    const checklists = createChecklistStore({rootDir: path.join(dir, 'data/checklists')});
    const trees = createSessionTreeStore({rootDir: path.join(dir, 'data/session-trees')});
    db = createFleetDB({dbPath: path.join(dir, 'data/fleet.sqlite3'), dataDir: dir, defaultNode: 'desktop-hub'});
    const hub = createFleetHub({db});
    const tracer = createTelemetryTracer({traceFile: path.join(dir, 'data/telemetry/traces.jsonl')});

    checklists.init({channel: 'robolox', episode: 'RB014', title: 'Test Symphony', engine: 'roblox-3d', scenes: ['s01']});
    trees.enqueueSteering('robolox', 'RB014', {message: 'Giữ góc camera cận cảnh 42 độ.', author: 'owner'});

    const capturedPrompts = [];
    let mode = 'pass';
    const daemon = createSymphonyDaemon({
      checklists,
      trees,
      fleetHub: hub,
      tracer,
      baseProduction: path.join(dir, 'production'),
      turnExecutor: async ({prompt}) => {
        capturedPrompts.push(prompt);
        if (mode === 'pass') return {passed: true, evidenceSha256: 'a'.repeat(64)};
        if (mode === 'agent_fail') return {passed: false, error: 'Subtitle timing off by 0.4s'};
        if (mode === 'infra_fail') return {passed: false, error: 'Muse API returned HTTP 502 bad gateway'};
        return {passed: true};
      },
    });

    // Step 1: brief_hook consumes Steering and passes
    const s1 = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(s1.status, 'passed');
    assert.match(capturedPrompts[0], /Giữ góc camera cận cảnh 42 độ/);

    // Fork a branch from the TurnCompleteEvent node
    const nodes = trees.readNodes('robolox', 'RB014');
    const completeNode = nodes.find(n => n.kind === EVENT_KINDS.TURN_COMPLETE);
    assert.ok(completeNode);
    const forked = trees.forkBranch('robolox', 'RB014', {fromUuid: completeNode.uuid, newBranch: 'hook-alt-b', reason: 'A/B test hook'});
    const lineage = trees.getLineage('robolox', 'RB014', forked.uuid);
    assert.ok(lineage.length >= 3);
    assert.equal(lineage.at(-1).branch, 'hook-alt-b');

    // Step 2: Gate 1 pauses durably & creates Fleet approval
    const s2 = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(s2.status, 'waiting_hitl');
    assert.ok(s2.approval_id);

    // Owner approves Gate 1 -> unlocks script_and_vo
    daemon.resolveGate({channel: 'robolox', episode: 'RB014', itemId: 'gate1_brief_approval', decision: 'approved', decidedBy: 'telegram:999'});

    // Step 3: 3 recoverable AgentErrorEvents -> escalates strictly at attempt 3
    mode = 'agent_fail';
    const f1 = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(f1.status, 'failing');
    assert.equal(f1.error_kind, 'AgentErrorEvent');
    const f2 = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(f2.status, 'failing');
    const f3 = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(f3.status, 'escalated');

    // Step 4: Infra error (HTTP 502) escalates immediately as ConversationErrorEvent on attempt 1
    checklists.updateItem('robolox', 'RB014', 'script_and_vo', {status: 'passed'});
    mode = 'infra_fail';
    const inf = await daemon.stepEpisode({channel: 'robolox', episode: 'RB014'});
    assert.equal(inf.status, 'escalated');
    assert.equal(inf.error_kind, 'ConversationErrorEvent');
    assert.equal(inf.item.attempts, 1);

    assert.ok(tracer.summary().total_spans >= 5);
  } finally {
    db?.close?.();
    await new Promise(r => setTimeout(r, 80));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('codex-rpc-client speaks bidirectional NDJSON JSON-RPC 2.0 (initialize -> thread/start -> turn/start + approval callback)', async () => {
  const mockServerCode = `
    const readline = require('node:readline');
    const rl = readline.createInterface({input: process.stdin});
    let pendingTurnId = null;
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{server:'mock-codex'}}) + '\\n');
      } else if (msg.method === 'thread/start') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{thread:{id:'thr_123'}}}) + '\\n');
      } else if (msg.method === 'turn/start') {
        pendingTurnId = msg.id;
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', method:'item/completed', params:{tool:'apply_patch', ok:true}}) + '\\n');
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:99, method:'approval/request', params:{command:'python check.py'}}) + '\\n');
      } else if (msg.id === 99) {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:pendingTurnId, result:{status:'completed', approved:msg.result.approved}}) + '\\n');
      }
    });
  `;

  const notifications = [];
  const approvals = [];
  const client = createCodexRpcClient({
    codexBin: process.execPath,
    extraFlags: [],
    spawnImpl: (bin, _args, opts) => {
      // Spawn node running the mock NDJSON RPC server instead of real codex.cmd
      return execSpawn(bin, ['-e', mockServerCode], opts);
    },
    onNotification: msg => notifications.push(msg),
    onApprovalRequest: req => {
      approvals.push(req);
      return {approved: true};
    },
  });

  const {spawn: execSpawn} = await import('node:child_process');
  try {
    const res = await client.runSingleTurn({prompt: 'Verify RPC framing'});
    assert.equal(res.threadId, 'thr_123');
    assert.equal(res.turn.status, 'completed');
    assert.equal(res.turn.approved, true);
    assert.equal(notifications.length, 1);
    assert.equal(approvals.length, 1);
  } finally {
    client.close();
  }
});

test('CAS Action-Cached Scene DAG skips unchanged scenes and stream-copy concats via FFmpeg', async t => {
  if (!fs.existsSync(localFfmpeg)) {
    t.skip('Local studio ffmpeg.exe not present in this checkout');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-scenedag-'));
  try {
    const clip1 = path.join(dir, 's01.mp4');
    const clip2a = path.join(dir, 's02a.mp4');
    const clip2b = path.join(dir, 's02b.mp4');
    const mkClip = (color, out) => execFileSync(localFfmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=0.4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out,
    ]);
    mkClip('navy', clip1);
    mkClip('teal', clip2a);
    mkClip('gold', clip2b);

    const casDir = path.join(dir, 'cas');
    const dagPath = path.join(dir, 'scene-dag.json');
    const master1 = path.join(dir, 'master-v1.mp4');
    const master2 = path.join(dir, 'master-v2.mp4');

    const dagV1 = {
      channel: 'abyss-fieldnotes',
      episode: 'S03E99',
      fps: 24,
      resolution: '160x90',
      template_git_sha: 'abc123',
      scenes: [
        {id: 'scene-01', template: 'intro-3d', props: {title: 'Hook'}, duration_s: 0.4, source_file: clip1},
        {id: 'scene-02', template: 'cutaway-2d', props: {caption: 'v1'}, duration_s: 0.4, source_file: clip2a},
      ],
    };
    fs.writeFileSync(dagPath, JSON.stringify(dagV1, null, 2));

    const dagScript = path.join(studioRoot, 'scripts/scene_dag.py');
    const build1 = JSON.parse(execFileSync('python', ['-X', 'utf8', dagScript, dagPath, '--out', master1, '--cas-root', casDir], {encoding: 'utf8'}).trim());
    assert.equal(build1.ok, true);
    assert.equal(build1.cache_hits, 0);
    assert.equal(build1.cache_misses, 2);
    assert.ok(fs.statSync(master1).size > 500);

    // Change ONLY scene-02 -> scene-01 MUST be a CAS cache hit (even without source_file!)
    const dagV2 = {
      ...dagV1,
      scenes: [
        {id: 'scene-01', template: 'intro-3d', props: {title: 'Hook'}, duration_s: 0.4},
        {id: 'scene-02', template: 'cutaway-2d', props: {caption: 'v2'}, duration_s: 0.4, source_file: clip2b},
      ],
    };
    fs.writeFileSync(dagPath, JSON.stringify(dagV2, null, 2));

    // Verify Node plan() reports 50% hit rate + valid OTIO timeline
    const cas = createCasStore({rootDir: path.join(casDir, 'blobs'), seaweedFilerUrl: ''});
    const engine = createSceneDagEngine({actionCacheDir: path.join(casDir, 'action-cache'), cas});
    const plan = await engine.plan(dagV2);
    assert.equal(plan.cache_hits, 1);
    assert.equal(plan.cache_misses, 1);
    assert.equal(plan.hit_rate_pct, 50);
    assert.equal(plan.otio.OTIO_SCHEMA, 'Timeline.1');

    const build2 = JSON.parse(execFileSync('python', ['-X', 'utf8', dagScript, dagPath, '--out', master2, '--cas-root', casDir], {encoding: 'utf8'}).trim());
    assert.equal(build2.ok, true);
    assert.equal(build2.cache_hits, 1);
    assert.equal(build2.cache_misses, 1);
    assert.notEqual(build2.output_sha256, build1.output_sha256);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
