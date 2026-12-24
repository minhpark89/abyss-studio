import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const storeScript = path.join(studioRoot, 'scripts', 'fleet_store.py');
const updaterScript = path.join(studioRoot, 'scripts', 'update_app.py');

function runFleetStore(dbPath, action, payload) {
  const out = execFileSync('python', ['-X', 'utf8', storeScript, '--db', dbPath, action], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    windowsHide: true,
  });
  return JSON.parse(out);
}

test('fleet_store clears update_target on undrain and matches v-prefixed tag against app_version', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-fleet-safe-'));
  const dbPath = path.join(tmp, 'fleet.sqlite3');
  try {
    runFleetStore(dbPath, 'heartbeat', {
      node_id: 'desktop-i7k27on',
      role: 'hub',
      app_version: '1.5.0',
      git_sha: '11f1f80aaaa',
    });

    // Queue rolling update to tag v1.5.2
    runFleetStore(dbPath, 'request-update', {node_id: 'desktop-i7k27on', target: 'v1.5.2'});
    let hb = runFleetStore(dbPath, 'heartbeat', {
      node_id: 'desktop-i7k27on',
      role: 'hub',
      app_version: '1.5.0',
      git_sha: '11f1f80aaaa',
    });
    assert.equal(hb.directives.drain, true);
    assert.equal(hb.directives.update_target, 'v1.5.2');

    // Calling set-drain(drain=false) MUST also clear stuck update_target
    const undrain = runFleetStore(dbPath, 'set-drain', {node_id: 'desktop-i7k27on', drain: false});
    assert.equal(undrain.cleared_update_target, true);
    hb = runFleetStore(dbPath, 'heartbeat', {
      node_id: 'desktop-i7k27on',
      role: 'hub',
      app_version: '1.5.0',
      git_sha: '11f1f80aaaa',
    });
    assert.equal(hb.directives.drain, false);
    assert.equal(hb.directives.update_target, '');

    // Re-queue tag v1.5.2 and verify heartbeat reporting app_version="1.5.2" clears both target & drain
    runFleetStore(dbPath, 'request-update', {node_id: 'desktop-i7k27on', target: 'v1.5.2'});
    hb = runFleetStore(dbPath, 'heartbeat', {
      node_id: 'desktop-i7k27on',
      role: 'hub',
      app_version: '1.5.2',
      git_sha: 'abcdef123456',
    });
    assert.equal(hb.directives.update_target, '');
    assert.equal(hb.directives.drain, false);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('update_app.py never uses /T tree-kill, resolves portable runtime, and defers cleanly when Codex/Roblox is active', () => {
  const src = fs.readFileSync(updaterScript, 'utf8');
  assert.equal(/taskkill.*["']\/T["']/i.test(src), false, 'update_app.py must NEVER use taskkill /T tree-kill');
  assert.match(src, /_pid_is_native_server/, 'stop_native_server must verify target PID is native-server.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-updater-safe-'));
  try {
    // 1. Verify portable runtime resolution
    const fakeRepo = path.join(tmp, 'app');
    const fakeNodeDir = path.join(tmp, 'runtime', 'node');
    const fakePyDir = path.join(tmp, 'runtime', 'python');
    fs.mkdirSync(fakeRepo, {recursive: true});
    fs.mkdirSync(fakeNodeDir, {recursive: true});
    fs.mkdirSync(fakePyDir, {recursive: true});
    const fakeNode = path.join(fakeNodeDir, 'node.exe');
    fs.writeFileSync(fakeNode, 'stub');

    const pyCheck = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.dirname(updaterScript))})
import update_app
node = update_app.resolve_node_exe(Path(${JSON.stringify(fakeRepo)}))
dirs = [str(p) for p in update_app.resolve_portable_runtime_dirs(Path(${JSON.stringify(fakeRepo)}))]
sessions = update_app.active_interactive_sessions()
print(json.dumps({"node": node, "dirs": dirs, "sessions": sessions}))
`;
    const res = JSON.parse(execFileSync('python', ['-X', 'utf8', '-c', pyCheck], {
      encoding: 'utf8',
      windowsHide: true,
      env: {...process.env, ABYSS_TEST_ACTIVE_SESSIONS: JSON.stringify([{pid: 4242, name: 'codex.exe'}])},
    }));
    assert.equal(path.resolve(res.node).toLowerCase(), path.resolve(fakeNode).toLowerCase());
    assert.equal(res.dirs.some(d => d.toLowerCase().endsWith(path.join('runtime', 'node').toLowerCase())), true);
    assert.equal(res.sessions.length, 1);
    assert.equal(res.sessions[0].name, 'codex.exe');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});
