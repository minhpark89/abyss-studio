import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {root, codeRoot, dataRoot, data, production, role, nodeId, normalizeRole} from '../lib/config.js';
import {atomicWriteJSON} from '../lib/atomic-fs.js';
import {createChannelBoard} from '../lib/channel-board.js';
import {createJobService} from '../lib/muse-api-jobs.js';

const configUrl = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/config.js')).href;

test('config.js preserves backwards-compatible defaults when env vars are unset', () => {
  assert.equal(codeRoot, root);
  if (!process.env.ABYSS_DATA_DIR) {
    assert.equal(dataRoot, root);
    assert.equal(data, path.join(root, 'data'));
    assert.equal(production, path.join(root, 'production'));
  }
  assert.equal(role, 'standalone');
  assert.match(nodeId, /^[a-z0-9-]+$/);
  assert.throws(() => normalizeRole('invalid-role'), /Invalid ABYSS_ROLE/);
});

test('control-room.js imports fleet-panel.js dynamically so older running servers never break channel loading', () => {
  const src = fs.readFileSync(path.join(root, 'public/control-room.js'), 'utf8');
  assert.doesNotMatch(src, /^import\s+\{[^}]*mountFleetPanel[^}]*\}\s+from\s+['"]\.\/fleet-panel\.js['"]/m);
  assert.match(src, /await\s+import\(['"]\.\/fleet-panel\.js['"]\)\.catch/);
});

test('config.js separates ABYSS_DATA_DIR and parses ABYSS_ROLE/ABYSS_NODE_ID in isolated process', () => {
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-data-dir-'));
  try {
    const snippet = `import * as c from ${JSON.stringify(configUrl)}; console.log(JSON.stringify({codeRoot:c.codeRoot,dataRoot:c.dataRoot,data:c.data,production:c.production,outputs:c.outputs,role:c.role,nodeId:c.nodeId}));`;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', snippet], {
      env: {...process.env, ABYSS_DATA_DIR: tempData, ABYSS_ROLE: 'hybrid', ABYSS_NODE_ID: 'Desktop_Roblox_24x7'},
      encoding: 'utf8',
    });
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.codeRoot, root);
    assert.equal(parsed.dataRoot, path.resolve(tempData));
    assert.equal(parsed.data, path.join(path.resolve(tempData), 'data'));
    assert.equal(parsed.production, path.join(path.resolve(tempData), 'production'));
    assert.equal(parsed.outputs, path.join(path.resolve(tempData), 'outputs'));
    assert.equal(parsed.role, 'hybrid');
    assert.equal(parsed.nodeId, 'desktop-roblox-24x7');
  } finally {
    fs.rmSync(tempData, {recursive: true, force: true});
  }
});

test('atomicWriteJSON and channelBoard leave zero leftover .tmp files across rapid writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-atomic-'));
  try {
    const file = path.join(dir, 'channel-board.json');
    for (let i = 0; i < 20; i++) {
      atomicWriteJSON(file, {step: i, ok: true});
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.step, 19);

    fs.rmSync(file, {force: true});
    const board = createChannelBoard(file);
    for (let i = 0; i < 10; i++) {
      board.mutate('task.create', {
        id: randomUUID(),
        channelId: 'abyss',
        title: `Task ${i}`,
        niche: 'Biển sâu',
        owner: 'Codex',
        due: '2026-12-20',
        priority: 'normal',
        stage: 'todo',
        notes: 'Atomic write verification',
      });
    }
    assert.equal(board.read().tasks.length, 10);
    const leftovers = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('muse-api-jobs uses unique atomic writes and enforces idempotency', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-jobs-'));
  try {
    const service = createJobService({
      directory: dir,
      request: async () => ({tasks: []}),
      readState: () => ({episodes: []}),
    });
    const reqId = randomUUID();
    const first = service.draft({
      request_id: reqId,
      episode: 'lab',
      title: 'Atomic test shot',
      prompt: 'Deep-sea camera tracks a translucent squid gliding over basalt ridges.',
      aspect_ratio: '16:9',
    });
    const replay = service.draft({
      request_id: reqId,
      episode: 'lab',
      title: 'Atomic test shot',
      prompt: 'Deep-sea camera tracks a translucent squid gliding over basalt ridges.',
      aspect_ratio: '16:9',
    });
    assert.equal(replay.receipt_id, first.receipt_id);
    const leftovers = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
