import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(studioRoot, '..');
const hooksDir = path.join(studioRoot, 'scripts/codex-hooks');

function runHook(scriptName, payload, envOverrides = {}, cwd = workspaceRoot) {
  return spawnSync('python', ['-X', 'utf8', path.join(hooksDir, scriptName)], {
    cwd,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {...process.env, ABYSS_CODE_DIR: studioRoot, ...envOverrides},
  });
}

test('PreToolUse blocks secrets, git push, personal Chrome, destructive delete, cross-channel edits, and ambiguous Muse submits', () => {
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-hook-pre-'));
  try {
    const cases = [
      {name: 'secret file read', payload: {tool_name: 'Read', tool_input: {path: 'e:\\YOUTUBE\\token github.txt'}}},
      {name: 'gdrive sa read', payload: {tool_name: 'Bash', tool_input: {command: 'Get-Content gdrive-sa.json'}}},
      {name: 'git push', payload: {tool_name: 'Bash', tool_input: {command: 'git push origin main'}}},
      {name: 'personal chrome profile', payload: {tool_name: 'Bash', tool_input: {command: 'chrome.exe --profile-directory="Profile 30"'}}},
      {name: 'destructive episode wipe', payload: {tool_name: 'Bash', tool_input: {command: 'Remove-Item -Recurse -Force production/episodes/D001'}}},
      {
        name: 'cross-channel write',
        payload: {tool_name: 'apply_patch', tool_input: {patch: '*** Update File: abyss-studio/production/channels/abyss-fieldnotes/checkpoint.json\n'}},
        env: {ABYSS_BACKGROUND_CHANNEL: 'robolox'},
      },
    ];
    for (const c of cases) {
      const res = runHook('pre_tool_use.py', c.payload, {ABYSS_DATA_DIR: tempData, ...(c.env || {})});
      assert.equal(res.status, 2, `Expected exit code 2 for ${c.name}, got ${res.status} (stderr=${res.stderr})`);
      const out = JSON.parse(res.stdout.trim());
      assert.equal(out.decision, 'block', `Expected JSON block decision for ${c.name}`);
    }

    // Ambiguous Muse receipt guard
    const jobsDir = path.join(tempData, 'data/studio-api-jobs');
    fs.mkdirSync(jobsDir, {recursive: true});
    fs.writeFileSync(path.join(jobsDir, '11111111-1111-1111-1111-111111111111.json'), JSON.stringify({
      id: '11111111-1111-1111-1111-111111111111',
      episode: 'D012',
      status: 'unknown',
    }));
    const museBlock = runHook(
      'pre_tool_use.py',
      {tool_name: 'Bash', tool_input: {command: 'curl -X POST http://127.0.0.1:4320/api/studio/muse/submit'}},
      {ABYSS_DATA_DIR: tempData},
    );
    assert.equal(museBlock.status, 2);

    // Safe operations must pass with exit code 0 (zero false positives)
    const sameChannel = runHook(
      'pre_tool_use.py',
      {tool_name: 'apply_patch', tool_input: {patch: '*** Update File: abyss-studio/production/channels/robolox/checkpoint.json\n'}},
      {ABYSS_DATA_DIR: tempData, ABYSS_BACKGROUND_CHANNEL: 'robolox'},
    );
    assert.equal(sameChannel.status, 0);

    const docMention = runHook(
      'pre_tool_use.py',
      {tool_name: 'Write', tool_input: {path: 'notes.md', content: 'Do not run git push or open Profile 30 or read token github.txt.'}},
      {ABYSS_DATA_DIR: tempData},
    );
    assert.equal(docMention.status, 0, 'Prose mentioning blocked commands in content must not false-positive');
  } finally {
    fs.rmSync(tempData, {recursive: true, force: true});
  }
});

test('PostToolUse blocks invalid checkpoint.json and warns on monolithic 3D HTML files', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-hook-post-'));
  try {
    const badCp = path.join(tempDir, 'checkpoint.json');
    fs.writeFileSync(badCp, '{"slug": "robolox"}');
    const badRes = runHook('post_tool_use.py', {tool_name: 'Write', tool_input: {path: badCp}}, {ABYSS_DATA_DIR: tempDir});
    assert.equal(badRes.status, 2);

    const goodCp = path.join(tempDir, 'good-checkpoint.json');
    fs.writeFileSync(goodCp, '{"ok": true}');
    const goodRes = runHook('post_tool_use.py', {tool_name: 'Write', tool_input: {path: goodCp}}, {ABYSS_DATA_DIR: tempDir});
    assert.equal(goodRes.status, 0);

    const mono3d = path.join(tempDir, 'scene.html');
    fs.writeFileSync(mono3d, '<!doctype html><script>const s = new THREE.Scene();\n' + '// line\n'.repeat(360) + '</script>');
    const warnRes = runHook('post_tool_use.py', {tool_name: 'Write', tool_input: {path: mono3d}}, {ABYSS_DATA_DIR: tempDir});
    assert.equal(warnRes.status, 0);
    const parsed = JSON.parse(warnRes.stdout.trim());
    assert.match(parsed.hookSpecificOutput.additionalContext, /tách thành các module riêng/);
  } finally {
    fs.rmSync(tempDir, {recursive: true, force: true});
  }
});

test('Stop gate blocks broken channel checkpoints and caps retries at 3', () => {
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-hook-stop-'));
  try {
    const chDir = path.join(tempData, 'production/channels/test-ch');
    fs.mkdirSync(chDir, {recursive: true});
    fs.writeFileSync(path.join(chDir, 'checkpoint.json'), '{invalid json');

    const env = {ABYSS_DATA_DIR: tempData, ABYSS_BACKGROUND_CHANNEL: 'test-ch'};
    const payload = {session_id: 'sess-retry-test', cwd: chDir};
    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = runHook('stop_gate.py', payload, env, chDir);
      assert.equal(res.status, 2, `Attempt ${attempt} should block with exit 2`);
    }
    const fourth = runHook('stop_gate.py', payload, env, chDir);
    assert.equal(fourth.status, 0, '4th stop attempt must escalate cleanly to prevent infinite loops');
  } finally {
    fs.rmSync(tempData, {recursive: true, force: true});
  }
});

test('.codex/hooks.json is valid JSON and resolves hooks from nested channel directories', () => {
  const hooksFile = path.join(workspaceRoot, '.codex/hooks.json');
  if (!fs.existsSync(hooksFile)) return;
  const doc = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
  assert.ok(doc.hooks.PreToolUse?.length >= 1);
  assert.ok(doc.hooks.PostToolUse?.length >= 1);
  assert.ok(doc.hooks.Stop?.length >= 1);

  const nestedCwd = path.join(studioRoot, 'production/channels/robolox');
  if (fs.existsSync(nestedCwd)) {
    const cmd = doc.hooks.PreToolUse[0].hooks[0].command;
    const res = spawnSync(cmd, {
      cwd: nestedCwd,
      shell: true,
      input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'git push origin main'}}),
      encoding: 'utf8',
    });
    assert.equal(res.status, 2, `hooks.json command must block git push even from nested channel dir (stderr=${res.stderr})`);
  }
});
