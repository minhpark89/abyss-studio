import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {isAllowedHost, verifyBearerToken, getOrCreateFleetToken} from '../lib/fleet-auth.js';
import {createFleetDB} from '../lib/fleet-db.js';
import {createCasStore} from '../lib/cas-store.js';
import {createTelegramHITL} from '../lib/telegram-hitl.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('fleet-auth enforces loopback in standalone and Tailscale CGNAT/ts.net + Bearer in hub/hybrid', () => {
  assert.equal(isAllowedHost('127.0.0.1:4320', 'standalone'), true);
  assert.equal(isAllowedHost('localhost:4320', 'standalone'), true);
  assert.equal(isAllowedHost('100.80.1.2:4320', 'standalone'), false);

  assert.equal(isAllowedHost('100.64.0.1:4320', 'hybrid'), true);
  assert.equal(isAllowedHost('100.127.255.254:4320', 'hub'), true);
  assert.equal(isAllowedHost('abyss-hub.tail99a.ts.net:4320', 'hybrid'), true);
  assert.equal(isAllowedHost('[fd7a:115c:a1e0::1]:4320', 'hub'), true);

  // Reject non-Tailscale IPs even in hub/hybrid mode
  assert.equal(isAllowedHost('100.63.255.255:4320', 'hybrid'), false);
  assert.equal(isAllowedHost('100.128.0.1:4320', 'hybrid'), false);
  assert.equal(isAllowedHost('192.168.1.50:4320', 'hybrid'), false);
  assert.equal(isAllowedHost('8.8.8.8:4320', 'hybrid'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-token-'));
  try {
    const tf = path.join(dir, 'node-token.json');
    const tok = getOrCreateFleetToken(tf);
    assert.match(tok, /^[a-f0-9]{64}$/);
    assert.equal(getOrCreateFleetToken(tf), tok);
    assert.equal(verifyBearerToken(`Bearer ${tok}`, tok), true);
    assert.equal(verifyBearerToken(`Bearer ${'0'.repeat(64)}`, tok), false);
    assert.equal(verifyBearerToken('Bearer short', tok), false);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('SQLite-WAL fleetDB tracks thermal auto-drain, Single-Writer ownership locks, rolling updates, and approvals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-fleetdb-'));
  let db;
  try {
    const chDir = path.join(dir, 'production/channels/robolox');
    fs.mkdirSync(chDir, {recursive: true});
    fs.writeFileSync(path.join(chDir, 'checkpoint.json'), JSON.stringify({
      slug: 'robolox', name: 'Trạm Số Bảy', episode: 'RB012', title: 'Chiếc bánh thứ bảy', status: 'sample', next: 'Tối ưu',
    }));

    db = createFleetDB({dbPath: path.join(dir, 'data/fleet.sqlite3'), dataDir: dir, defaultNode: 'desktop-hub'});

    // Hot GPU triggers thermal auto-drain (>=85C)
    const hot = await db.heartbeat({
      node_id: 'desktop-hub', role: 'hybrid', tailscale_ip: '100.70.1.10',
      git_sha: 'aaaa1111bbbb', app_version: '1.2.0', gpu: {name: 'RTX 4090', temp_c: 88, vram_free_mb: 16000},
      disk_free_gb: 240.5, active_jobs: [], channels: ['robolox'],
    });
    assert.equal(hot.directives.drain, true);
    assert.match(hot.directives.drain_reason, /thermal auto-drain/i);

    // Cooling down clears thermal auto-drain
    const cool = await db.heartbeat({
      node_id: 'desktop-hub', role: 'hybrid', tailscale_ip: '100.70.1.10',
      git_sha: 'aaaa1111bbbb', app_version: '1.2.0', gpu: {name: 'RTX 4090', temp_c: 62, vram_free_mb: 18000},
      disk_free_gb: 240.5, active_jobs: [], channels: ['robolox'],
    });
    assert.equal(cool.directives.drain, false);

    // Sync channels and test Single-Writer ownership transfer + optimistic lock (409)
    const snap1 = await db.snapshot();
    assert.equal(snap1.channel_owners.length, 1);
    assert.equal(snap1.channel_owners[0].owner_node_id, 'desktop-hub');

    const moved = await db.transferOwner({channel: 'robolox', owner_node_id: 'laptop-dev', expected_version: 1});
    assert.equal(moved.owner_node_id, 'laptop-dev');
    assert.equal(moved.version, 2);

    await assert.rejects(
      () => db.transferOwner({channel: 'robolox', owner_node_id: 'pc-3', expected_version: 1}),
      err => err.status === 409,
    );

    // Request rolling update & verify directive clears once node reports target sha
    await db.requestUpdate({target: 'cccc2222dddd', node_id: 'desktop-hub'});
    const preUpdate = await db.heartbeat({
      node_id: 'desktop-hub', role: 'hybrid', git_sha: 'aaaa1111bbbb', app_version: '1.2.0', gpu: {temp_c: 55},
    });
    assert.equal(preUpdate.directives.update_target, 'cccc2222dddd');
    assert.equal(preUpdate.directives.drain, true);

    const postUpdate = await db.heartbeat({
      node_id: 'desktop-hub', role: 'hybrid', git_sha: 'cccc2222dddd', app_version: '1.2.1', gpu: {temp_c: 55},
    });
    assert.equal(postUpdate.directives.update_target, '');
    assert.equal(postUpdate.directives.drain, false);

    // Approval lifecycle + double-decision rejection
    const ap = await db.createApproval({
      channel: 'robolox', episode: 'RB012', gate_kind: 'master', title: 'Duyệt bản 60fps', summary: 'QA pass',
    });
    const dec = await db.decideApproval({approval_id: ap.approval_id, decision: 'approved', decided_by: 'telegram:123'});
    assert.equal(dec.status, 'approved');
    await assert.rejects(() => db.decideApproval({approval_id: ap.approval_id, decision: 'rejected'}), err => err.status === 409);
  } finally {
    db.close?.();
    await new Promise(r => setTimeout(r, 80));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('CAS store verifies SHA-256 on stream upload, rejects corruption, and deduplicates identical blobs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-cas-'));
  try {
    const cas = createCasStore({rootDir: path.join(dir, 'blobs'), seaweedFilerUrl: ''});
    const payload = Buffer.from('abyss-cas-deterministic-media-payload');
    const sha = createHash('sha256').update(payload).digest('hex');

    const put1 = await cas.putStream(sha, Readable.from([payload]));
    assert.equal(put1.deduplicated, false);
    assert.equal(put1.bytes, payload.length);

    const put2 = await cas.putStream(sha, Readable.from([payload]));
    assert.equal(put2.deduplicated, true);

    const wrongSha = createHash('sha256').update('something-else').digest('hex');
    await assert.rejects(() => cas.putStream(wrongSha, Readable.from([payload])), /SHA-256 không khớp/);

    const st = await cas.stats();
    assert.equal(st.blobs, 1);
    assert.equal(st.totalBytes, payload.length);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Telegram HITL enforces strict owner_id lock and dispatches inline approval callbacks', async () => {
  const calls = [];
  const decisions = [];
  const fakeFetch = async (url, opts) => {
    calls.push({url, body: JSON.parse(opts.body)});
    return {ok: true, status: 200, json: async () => ({ok: true, result: {message_id: 777}})};
  };
  const tg = createTelegramHITL({
    config: {enabled: true, botToken: 'test-token', ownerId: '999888', apiBase: 'https://api.telegram.test'},
    onDecision: async d => decisions.push(d),
    onStatusQuery: async cmd => `reply:${cmd}`,
    fetchImpl: fakeFetch,
  });

  const sent = await tg.sendApprovalRequest({
    approval_id: 'ap-1001', channel: 'robolox', episode: 'RB012', gate_kind: 'master', title: 'Bản full 60fps',
  });
  assert.equal(sent.sent, true);
  assert.equal(calls[0].body.chat_id, '999888');

  // Stranger callback must be ignored
  const stranger = await tg.handleUpdate({
    callback_query: {id: 'cb-1', from: {id: 111222}, data: 'approve:ap-1001'},
  });
  assert.equal(stranger.ignored, true);
  assert.equal(stranger.reason, 'unauthorized_sender');
  assert.equal(decisions.length, 0);

  // Owner callback executes decision
  const owner = await tg.handleUpdate({
    callback_query: {id: 'cb-2', from: {id: 999888}, data: 'approve:ap-1001'},
  });
  assert.equal(owner.handled, true);
  assert.equal(owner.decision, 'approved');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].approval_id, 'ap-1001');

  // Owner /nodes command returns summary
  const cmd = await tg.handleUpdate({message: {from: {id: 999888}, text: '/nodes'}});
  assert.equal(cmd.handled, true);
  assert.equal(calls.at(-1).body.text, 'reply:nodes');
});

test('gpu_telemetry.py returns valid local disk and GPU telemetry JSON', () => {
  const raw = execFileSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/gpu_telemetry.py')], {encoding: 'utf8'});
  const doc = JSON.parse(raw.trim());
  assert.ok(doc.hostname);
  assert.equal(typeof doc.disk_free_gb, 'number');
  assert.ok(doc.disk_free_gb > 0);
  assert.equal(typeof doc.gpu, 'object');
});
