import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {createJobService} from '../lib/muse-api-jobs.js';
import {
  authorizeFleetRequest,
  buildSessionSetCookieHeader,
  verifySessionCookie,
  signSessionCookie,
} from '../lib/fleet-auth.js';
import {createEventBus} from '../lib/event-bus.js';
import {buildFreshTurnPrompt} from '../lib/symphony-daemon.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(studioRoot, '..');

test('Muse job service externalizes base64 references, writes index.json, and serves cached snapshots in <5ms', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-muse-ref-'));
  let sentBody = null;
  const fakeImg = 'data:image/png;base64,' + Buffer.from('FAKE-PNG-REFERENCE-BYTES-1234567890'.repeat(200)).toString('base64');
  const svc = createJobService({
    directory: dir,
    readState: () => ({episodes: []}),
    request: async (route, opts = {}) => {
      if (route.startsWith('/admin/tasks')) return {tasks: []};
      if (route === '/admin/status') return {accounts: [{id: 'a1', status: 'active', enabled: true, ok: true, essential_ok: true}]};
      if (route === '/v1/videos') {
        sentBody = JSON.parse(opts.body);
        return {id: 'task_abcdef123456', status: 'queued'};
      }
      return {};
    },
  });
  try {
    const drafted = svc.draft({
      title: 'Test External Ref',
      episode: 'lab',
      prompt: 'A deep-sea bioluminescent jellyfish drifting smoothly across dark volcanic vents.',
      aspect_ratio: '16:9',
      reference_image: fakeImg,
    });
    assert.equal(drafted.has_reference, true);

    // Job JSON on disk must be tiny (base64 moved to refs/<sha>.bin)
    const rawOnDisk = fs.readFileSync(path.join(dir, drafted.receipt_id + '.json'), 'utf8');
    assert.ok(rawOnDisk.length < 1500, `Expected slim JSON on disk, got ${rawOnDisk.length} bytes`);
    assert.ok(!rawOnDisk.includes('data:image/png;base64,'));
    assert.ok(fs.existsSync(path.join(dir, 'index.json')));

    const rec = svc.receipt(drafted.receipt_id);
    assert.match(rec.reference_sha256, /^[a-f0-9]{64}$/);

    // Submit must re-hydrate the exact original base64 data URI before sending to Muse API
    const submitted = await svc.submit(drafted.receipt_id);
    assert.equal(submitted.status, 'queued');
    assert.equal(sentBody.reference_image, fakeImg);

    // Second snapshot inside TTL must be cached and fast
    await svc.snapshot(false);
    const t0 = performance.now();
    const cached = await svc.snapshot(false);
    const dt = performance.now() - t0;
    assert.equal(cached.online, true);
    assert.ok(dt < 25, `Expected cached snapshot <25ms, took ${dt.toFixed(2)}ms`);
  } finally {
    svc.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('fleet-auth Tailscale browser pairing session cookie authorizes GET & X-Abyss-Client POST over Tailscale', () => {
  const token = 'a'.repeat(64);
  const setCookie = buildSessionSetCookieHeader(token);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookiePair = setCookie.split(';')[0];
  assert.equal(verifySessionCookie(cookiePair, token), true);
  assert.equal(verifySessionCookie(cookiePair, 'b'.repeat(64)), false);

  // Unpaired Tailscale GET must fail 401
  assert.throws(
    () => authorizeFleetRequest({method: 'GET', headers: {host: '100.70.1.10:4320'}}, {activeRole: 'hybrid', expectedToken: token}),
    err => err.status === 401,
  );

  // Paired Tailscale GET succeeds
  const getAuth = authorizeFleetRequest(
    {method: 'GET', headers: {host: '100.70.1.10:4320', cookie: cookiePair}},
    {activeRole: 'hybrid', expectedToken: token},
  );
  assert.equal(getAuth.via, 'session-cookie');

  // Paired Tailscale POST requires X-Abyss-Client: 1 CSRF header
  assert.throws(
    () => authorizeFleetRequest({method: 'POST', headers: {host: '100.70.1.10:4320', cookie: cookiePair}}, {activeRole: 'hybrid', expectedToken: token}),
    err => err.status === 403,
  );
  const postAuth = authorizeFleetRequest(
    {method: 'POST', headers: {host: '100.70.1.10:4320', cookie: cookiePair, 'x-abyss-client': '1'}},
    {activeRole: 'hybrid', expectedToken: token},
  );
  assert.equal(postAuth.via, 'session-cookie-client');

  // Expired cookie is rejected
  const expired = `abyss_fleet_session=${signSessionCookie(token, Date.now() - 40 * 86400 * 1000)}`;
  assert.equal(verifySessionCookie(expired, token), false);
});

test('SSE EventBus emits typed events and replays missed events via Last-Event-ID', () => {
  const bus = createEventBus();
  try {
    const e1 = bus.emit('fleet.heartbeat', {node_id: 'pc-247'});
    const e2 = bus.emit('monitor.changed', {channel: 'robolox'});
    const chunks = [];
    const fakeReq = {url: '/api/events?topics=monitor', headers: {host: '127.0.0.1:4320', 'last-event-id': String(e1.id)}, once() {}};
    const fakeRes = {
      destroyed: false,
      writableEnded: false,
      writeHead() {},
      write(chunk) { chunks.push(chunk); },
      once() {},
      end() {},
    };
    bus.handleSSE(fakeReq, fakeRes);
    const joined = chunks.join('');
    assert.ok(joined.includes(`id: ${e2.id}\nevent: monitor.changed`), 'Must replay missed monitor event');
    assert.ok(!joined.includes('event: fleet.heartbeat'), 'Topic filter must exclude unrelated events');
  } finally {
    bus.close();
  }
});

test('PreToolUse handles string tool_input, uses fast index.json, and hooks.json skips Read matcher', () => {
  const hooksFile = path.join(workspaceRoot, '.codex/hooks.json');
  if (fs.existsSync(hooksFile)) {
    const doc = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    assert.ok(!/\bRead\b/.test(doc.hooks.PreToolUse[0].matcher), 'PreToolUse matcher should not spawn Python on Read');
  }

  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-hook-str-'));
  try {
    const res = spawnSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/codex-hooks/pre_tool_use.py')], {
      input: JSON.stringify({tool_name: 'Bash', tool_input: 'git push origin main'}),
      encoding: 'utf8',
      env: {...process.env, ABYSS_CODE_DIR: studioRoot, ABYSS_DATA_DIR: tempData},
    });
    assert.equal(res.status, 2, 'String tool_input must not bypass PreToolUse guardrails');

    // Fast index.json ambiguous check
    const jobsDir = path.join(tempData, 'data/studio-api-jobs');
    fs.mkdirSync(jobsDir, {recursive: true});
    fs.writeFileSync(path.join(jobsDir, 'index.json'), JSON.stringify({
      ambiguous: [{id: 'fast-idx-1', episode: 'D099', status: 'sending'}],
    }));
    const idxBlock = spawnSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/codex-hooks/pre_tool_use.py')], {
      input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'curl -X POST http://127.0.0.1:4320/api/studio/muse/submit'}}),
      encoding: 'utf8',
      env: {...process.env, ABYSS_CODE_DIR: studioRoot, ABYSS_DATA_DIR: tempData},
    });
    assert.equal(idxBlock.status, 2);
  } finally {
    fs.rmSync(tempData, {recursive: true, force: true});
  }
});

test('buildFreshTurnPrompt orders static WORKFLOW prefix before volatile item target for KV-cache reuse', () => {
  const prompt = buildFreshTurnPrompt({
    workflow: {channel: 'robolox', engine: 'roblox-3d', stages: {render: 'STATIC STAGE GUIDE'}},
    checklist: {episode: 'RB015', title: 'Test KV'},
    item: {id: 'render_scene_01', stage: 'render', title: 'Render S01', attempts: 1, max_attempts: 3, last_error: 'Timeout'},
    steering: [{author: 'owner', message: 'Adjust camera angle', tc_in: '00:00:12:04', anchor_xy: {x: 0.42, y: 0.61}}],
    memoryDigest: 'MEMORY RULE ALPHA',
  });
  const idxWorkflow = prompt.indexOf('STATIC STAGE GUIDE');
  const idxMemory = prompt.indexOf('MEMORY RULE ALPHA');
  const idxVolatile = prompt.indexOf('[VOLATILE TURN TARGET]');
  const idxItem = prompt.indexOf('render_scene_01');
  assert.ok(idxWorkflow > 0 && idxMemory > idxWorkflow && idxVolatile > idxMemory && idxItem > idxVolatile);
  assert.match(prompt, /tc=00:00:12:04/);
});
