import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function waitReady(url, proc) {
  for (let i = 0; i < 40; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
    try {
      const res = await fetch(url, {signal: AbortSignal.timeout(1500)});
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Timeout waiting for server: ' + url);
}

test('End-to-end Hub <-> Worker heartbeat, Universal Handoff CAS dedup push/pull, and remote HTTP Range streaming', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-e2e-'));
  const hubData = path.join(tmpRoot, 'hub-data');
  const workerData = path.join(tmpRoot, 'worker-data');
  const bundleSrc = path.join(tmpRoot, 'bundle-src');
  const bundlePulled = path.join(tmpRoot, 'bundle-pulled');
  const token = randomBytes(32).toString('hex');
  const hubPort = 4391;
  const workerPort = 4392;

  fs.mkdirSync(path.join(hubData, 'production/channels/robolox'), {recursive: true});
  fs.writeFileSync(path.join(hubData, 'production/channels/robolox/checkpoint.json'), JSON.stringify({
    slug: 'robolox', name: 'Trạm Số Bảy', episode: 'RB013', title: 'Tập thử nghiệm Fleet', status: 'sample', next: 'Duyệt',
  }));
  fs.mkdirSync(path.join(workerData, 'production/episodes/RB013'), {recursive: true});
  const fakeMp4 = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-MP4-STREAM-TEST');
  fs.writeFileSync(path.join(workerData, 'production/episodes/RB013/review.mp4'), fakeMp4);

  fs.mkdirSync(bundleSrc, {recursive: true});
  fs.writeFileSync(path.join(bundleSrc, 'RB013.mp4'), fakeMp4);
  fs.writeFileSync(path.join(bundleSrc, 'title.txt'), 'Episode RB013 Title\n');
  fs.writeFileSync(path.join(bundleSrc, 'thumbnail.jpg'), Buffer.from('FAKE-JPEG-BYTES'));
  fs.writeFileSync(path.join(bundleSrc, 'qa.json'), JSON.stringify({episode: 'RB013', ok: true}));

  const commonEnv = {
    ...process.env,
    ABYSS_CODE_DIR: studioRoot,
    ABYSS_FLEET_TOKEN: token,
    ABYSS_BIND_HOST: '127.0.0.1',
  };
  const hubProc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: {...commonEnv, NATIVE_STUDIO_PORT: String(hubPort), ABYSS_DATA_DIR: hubData, ABYSS_ROLE: 'hybrid', ABYSS_NODE_ID: 'desktop-hub-e2e'},
    stdio: 'ignore',
  });
  const workerProc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: {...commonEnv, NATIVE_STUDIO_PORT: String(workerPort), ABYSS_DATA_DIR: workerData, ABYSS_ROLE: 'worker', ABYSS_NODE_ID: 'laptop-worker-e2e'},
    stdio: 'ignore',
  });

  try {
    await Promise.all([
      waitReady(`http://127.0.0.1:${hubPort}/api/studio/runtime`, hubProc),
      waitReady(`http://127.0.0.1:${workerPort}/api/studio/runtime`, workerProc),
    ]);

    // 1. Worker agent sends authenticated heartbeat to Hub
    const beatOut = execFileSync(process.execPath, ['scripts/fleet-worker.mjs', '--once'], {
      cwd: studioRoot,
      encoding: 'utf8',
      env: {
        ...commonEnv,
        ABYSS_DATA_DIR: workerData,
        ABYSS_ROLE: 'worker',
        ABYSS_NODE_ID: 'laptop-worker-e2e',
        ABYSS_HUB_URL: `http://127.0.0.1:${hubPort}`,
        ABYSS_NODE_ENDPOINT: `http://127.0.0.1:${workerPort}`,
        ABYSS_AUTO_UPDATE: '0',
      },
    });
    assert.equal(JSON.parse(beatOut.trim()).ok, true);

    // 2. Verify Hub overview shows both nodes online
    const ovRes = await fetch(`http://127.0.0.1:${hubPort}/api/fleet/overview`);
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.ok(ov.nodes.some(n => n.node_id === 'laptop-worker-e2e' && n.online));

    // 3. Universal Handoff push -> Hub CAS (first upload + second push 100% deduplicated)
    const handoffScript = path.join(studioRoot, 'scripts/universal-handoff.py');
    const push1 = JSON.parse(execFileSync('python', [
      '-X', 'utf8', handoffScript, 'push', 'robolox', 'RB013', bundleSrc,
      '--kind', 'posting-package', '--hub', `http://127.0.0.1:${hubPort}`, '--token', token, '--node-id', 'laptop-worker-e2e',
    ], {encoding: 'utf8'}).trim());
    assert.equal(push1.ok, true);
    assert.equal(push1.uploaded, 4);
    assert.equal(push1.deduplicated, 0);

    const push2 = JSON.parse(execFileSync('python', [
      '-X', 'utf8', handoffScript, 'push', 'robolox', 'RB013', bundleSrc,
      '--kind', 'posting-package', '--hub', `http://127.0.0.1:${hubPort}`, '--token', token, '--node-id', 'laptop-worker-e2e',
    ], {encoding: 'utf8'}).trim());
    assert.equal(push2.uploaded, 0);
    assert.equal(push2.deduplicated, 4);

    // 4. Universal Handoff pull -> fresh destination verifies every SHA-256
    const pullRes = JSON.parse(execFileSync('python', [
      '-X', 'utf8', handoffScript, 'pull', push1.bundle_id, bundlePulled,
      '--hub', `http://127.0.0.1:${hubPort}`, '--token', token,
    ], {encoding: 'utf8'}).trim());
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.files, 4);
    assert.deepEqual(fs.readFileSync(path.join(bundlePulled, 'RB013.mp4')), fakeMp4);

    // 5. Remote Review Video Streaming Proxy (HTTP 206 Partial Content via Hub -> Worker)
    const rangeRes = await fetch(
      `http://127.0.0.1:${hubPort}/api/fleet/stream/laptop-worker-e2e/production/episodes/RB013/review.mp4`,
      {headers: {Range: 'bytes=0-9'}},
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), '0123456789');

    // 6. Zero-reboot updater: active render drain deferral + healthcheck auto-rollback + clean pass
    const repoDir = path.join(tmpRoot, 'mock-repo');
    const updaterData = path.join(tmpRoot, 'updater-data');
    fs.mkdirSync(path.join(repoDir, 'abyss-studio'), {recursive: true});
    const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], {encoding: 'utf8'}).trim();
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@abyss.local');
    git('config', 'user.name', 'Abyss Test');
    fs.writeFileSync(path.join(repoDir, 'abyss-studio/version.txt'), 'v1\n');
    git('add', '.');
    git('commit', '-m', 'v1');
    const commit1 = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repoDir, 'abyss-studio/version.txt'), 'v2\n');
    git('add', '.');
    git('commit', '-m', 'v2');
    const commit2 = git('rev-parse', 'HEAD');
    git('reset', '--hard', commit1);

    const updaterScript = path.join(studioRoot, 'scripts/update_app.py');
    const updaterEnv = {...process.env, ABYSS_DATA_DIR: updaterData, ABYSS_TEST_ACTIVE_SESSIONS: '[]'};

    // 6a. Active render job defers update safely
    const activeDir = path.join(updaterData, 'data/active-render-jobs');
    fs.mkdirSync(activeDir, {recursive: true});
    fs.writeFileSync(path.join(activeDir, 'rb013.json'), JSON.stringify({pid: process.pid, episode: 'RB013'}));
    const deferred = spawnSync('python', [
      '-X', 'utf8', updaterScript, '--repo-root', repoDir, '--target', commit2,
      '--graceful', '--on-start', '--skip-setup', '--allow-custom-origin',
    ], {encoding: 'utf8', env: updaterEnv});
    assert.equal(deferred.status, 0);
    assert.equal(git('rev-parse', 'HEAD'), commit1, 'Must NOT advance HEAD while active render job is running');
    fs.rmSync(path.join(activeDir, 'rb013.json'));

    // 6a2. Active interactive Codex / Roblox session defers graceful update safely
    const deferredCodex = spawnSync('python', [
      '-X', 'utf8', updaterScript, '--repo-root', repoDir, '--target', commit2,
      '--graceful', '--on-start', '--skip-setup', '--allow-custom-origin',
    ], {encoding: 'utf8', env: {...updaterEnv, ABYSS_TEST_ACTIVE_SESSIONS: JSON.stringify([{pid: 99999, name: 'codex.exe'}])}});
    assert.equal(deferredCodex.status, 0);
    assert.equal(git('rev-parse', 'HEAD'), commit1, 'Must NOT advance HEAD while active Codex session is running');
    const codexReport = JSON.parse(fs.readFileSync(path.join(updaterData, 'data/last-update-result.json'), 'utf8'));
    assert.equal(codexReport.status, 'deferred_active_session');

    // 6b. Failed healthcheck triggers automatic rollback to commit1
    const rolled = spawnSync('python', [
      '-X', 'utf8', updaterScript, '--repo-root', repoDir, '--target', commit2,
      '--graceful', '--on-start', '--skip-setup', '--allow-custom-origin',
      '--health-url', 'http://127.0.0.1:4399/dead-endpoint', '--health-timeout', '1.2',
    ], {encoding: 'utf8', env: updaterEnv});
    assert.notEqual(rolled.status, 0);
    assert.equal(git('rev-parse', 'HEAD'), commit1, 'Must auto-rollback HEAD on failed healthcheck');
    const rollReport = JSON.parse(fs.readFileSync(path.join(updaterData, 'data/last-update-result.json'), 'utf8'));
    assert.equal(rollReport.status, 'rolled_back');

    // 6c. Passing healthcheck completes zero-reboot update to commit2
    const okUpd = spawnSync('python', [
      '-X', 'utf8', updaterScript, '--repo-root', repoDir, '--target', commit2,
      '--graceful', '--on-start', '--skip-setup', '--allow-custom-origin',
      '--health-url', `http://127.0.0.1:${hubPort}/api/studio/runtime`,
    ], {encoding: 'utf8', env: updaterEnv});
    assert.equal(okUpd.status, 0, `Expected clean update, got stderr=${okUpd.stderr}`);
    assert.equal(git('rev-parse', 'HEAD'), commit2);
  } finally {
    hubProc.kill();
    workerProc.kill();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(tmpRoot, {recursive: true, force: true});
  }
});
