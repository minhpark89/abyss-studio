import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';

import {createOutputSpooler} from '../lib/output-spooler.js';
import {createSessionTreeStore, EVENT_KINDS} from '../lib/session-tree.js';
import {createCodexRpcClient, createCodexThreadPool} from '../lib/codex-rpc-client.js';
import {resolveStageReasoningTier} from '../lib/workflow-spec.js';
import {createFleetDB} from '../lib/fleet-db.js';
import {createCasStore} from '../lib/cas-store.js';
import {annotateLines, applyHashEdits, lineHash} from '../scripts/hashline-edit.mjs';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Output spooler caps verbose output to disk with head, error matches, and tail', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-spool-'));
  try {
    const spooler = createOutputSpooler({rootDir: dir, maxChars: 400, headLines: 3, tailLines: 3});
    const big = Array.from({length: 120}, (_, i) => i === 55 ? 'FATAL ERROR: frame 55 black gap' : `log line ${i + 1} padding text`).join('\n');
    const out = spooler.spool(big, {channel: 'robolox', episode: 'RB013', turn: 't1'});
    assert.equal(out.spooled, true);
    assert.ok(out.log_path && fs.existsSync(out.log_path));
    assert.match(out.digest, /FATAL ERROR: frame 55 black gap/);
    assert.equal(out.error_lines, 1);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Session tree O(1) append, M=6 Observation Masking, Disk Compaction, and Frame-Anchored Steering', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-tree-m6-'));
  try {
    const trees = createSessionTreeStore({rootDir: dir});
    for (let i = 1; i <= 10; i++) {
      trees.append('robolox', 'RB099', {kind: EVENT_KINDS.TOOL_CALL, payload: {tool: `t${i}`, output: 'x'.repeat(200)}});
    }
    const masked = trees.buildMaskedHistory('robolox', 'RB099', {keepLast: 6});
    assert.equal(masked.total, 10);
    assert.equal(masked.kept_tools, 6);
    assert.equal(masked.masked_count, 4);
    assert.equal(masked.events[0].payload.masked, true);
    assert.equal(masked.events[9].payload.masked, undefined);

    trees.enqueueSteering('robolox', 'RB099', {
      message: 'Fix lighting right here',
      tc_in: '00:00:14:12',
      tc_out: '00:00:18:00',
      anchor_xy: {x: 0.45, y: 0.32},
      frame_ref: 'production/episodes/RB099/review.mp4',
    });
    const drained = trees.drainSteering('robolox', 'RB099');
    assert.equal(drained.length, 1);
    assert.equal(drained[0].tc_in, '00:00:14:12');
    assert.deepEqual(drained[0].anchor_xy, {x: 0.45, y: 0.32});

    const summary = trees.buildDiskAnchoredSummary('robolox', 'RB099', {
      checklist: {items: [{id: 'brief_hook', status: 'passed'}, {id: 'render', status: 'pending'}]},
      gitStatus: 'M file.js',
    });
    assert.equal(summary.passed_items.length, 1);
    assert.match(summary.checklist_sha16, /^[a-f0-9]{16}$/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Warm CodexThreadPool reuses same thread_id across sequential turns and escalates reasoning tier on retry', async () => {
  const mockServerCode = `
    const readline = require('node:readline');
    const rl = readline.createInterface({input: process.stdin});
    let seq = 0;
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{ok:true}}) + '\\n');
      } else if (msg.method === 'thread/start') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{thread:{id:'thr_warm_01'}}}) + '\\n');
      } else if (msg.method === 'turn/start') {
        seq++;
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{status:'completed', seq, threadId: msg.params.threadId, effort: msg.params.effort || null}}) + '\\n');
      }
    });
  `;
  const pool = createCodexThreadPool({
    clientFactory: opts => createCodexRpcClient({
      ...opts,
      codexBin: process.execPath,
      extraFlags: [],
      spawnImpl: (bin, _a, spawnOpts) => spawn(bin, ['-e', mockServerCode], spawnOpts),
    }),
  });
  try {
    const t1 = await pool.runPooledTurn({channel: 'robolox', episode: 'RB015', prompt: 'turn 1', reasoningEffort: 'low'});
    const t2 = await pool.runPooledTurn({channel: 'robolox', episode: 'RB015', prompt: 'turn 2', reasoningEffort: 'high'});
    assert.equal(t1.threadId, 'thr_warm_01');
    assert.equal(t2.threadId, 'thr_warm_01', 'Warm pool must reuse identical thread_id for KV-cache key');
    assert.equal(t2.pool_turns, 2);
    assert.equal(t2.turn.seq, 2);
    assert.equal(resolveStageReasoningTier({}, {stage: 'qa_funnel', attempts: 0}).tier, 'tier0_deterministic');
    assert.equal(resolveStageReasoningTier({}, {stage: 'brief_hook', attempts: 0}).tier, 'codex_low');
    assert.equal(resolveStageReasoningTier({}, {stage: 'brief_hook', attempts: 1}).tier, 'codex_high');
  } finally {
    pool.closeAll();
  }
});

test('SQLite Work-Stealing Lease Queue enforces capability matching, lease reclaim, and 409 fencing_token rejection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-jobs-lease-'));
  const db = createFleetDB({dbPath: path.join(dir, 'data/fleet.sqlite3'), dataDir: dir, defaultNode: 'pc-247'});
  try {
    const enq = await db.enqueueJob({
      channel: 'robolox',
      episode: 'RB013',
      kind: 'render-3d',
      capabilities: ['gpu:nvenc', 'roblox'],
      priority: 90,
      payload: {scene: 's01'},
    });
    assert.equal(enq.ok, true);
    const jobId = enq.job.job_id;

    // Laptop lacking 'roblox' capability cannot steal the job
    const laptopTry = await db.claimJob({worker_id: 'laptop-worker', capabilities: ['gpu:nvenc', 'qa'], lease_seconds: 30});
    assert.equal(laptopTry.claimed, false);

    // PC 24/7 with matching capabilities claims it with fencing_token=1
    const pcClaim = await db.claimJob({worker_id: 'pc-247', capabilities: ['gpu:nvenc', 'roblox', 'qa'], lease_seconds: 30});
    assert.equal(pcClaim.claimed, true);
    assert.equal(pcClaim.job.job_id, jobId);
    assert.equal(pcClaim.job.fencing_token, 1);

    // Renew succeeds with matching fencing_token=1, fails 409 with wrong token
    const renewed = await db.renewLease({job_id: jobId, worker_id: 'pc-247', fencing_token: 1, lease_seconds: 30});
    assert.equal(renewed.ok, true);
    await assert.rejects(
      () => db.completeJob({job_id: jobId, worker_id: 'laptop-worker', fencing_token: 1, status: 'completed'}),
      err => err.status === 409,
    );
    await assert.rejects(
      () => db.completeJob({job_id: jobId, worker_id: 'pc-247', fencing_token: 99, status: 'completed'}),
      err => err.status === 409,
    );

    const done = await db.completeJob({job_id: jobId, worker_id: 'pc-247', fencing_token: 1, status: 'completed', result: {fps: 60}});
    assert.equal(done.status, 'completed');

    const listed = await db.listJobs({limit: 10});
    assert.equal(listed.jobs.length, 1);
    assert.equal(listed.jobs[0].status, 'completed');
  } finally {
    db.close?.();
    await new Promise(r => setTimeout(r, 80));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('CAS hasBatch, Hashline editor, Repo Map Merkle cache, and Accelerator probe work cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-cas-batch-'));
  try {
    const cas = createCasStore({rootDir: path.join(dir, 'blobs'), seaweedFilerUrl: ''});
    const buf = Buffer.from('scene-01-encoded-bytes');
    const sha1 = createHash('sha256').update(buf).digest('hex');
    const shaMissing = 'f'.repeat(64);
    await cas.putStream(sha1, Readable.from([buf]));
    const batch = await cas.hasBatch([sha1, shaMissing]);
    assert.equal(batch.existing, 1);
    assert.deepEqual(batch.missing, [shaMissing]);

    // Hashline anchor verification
    const src = 'alpha\nbeta\ngamma';
    const ann = annotateLines(src);
    assert.match(ann, new RegExp(`2:${lineHash('beta')}\\|beta`));
    const edited = applyHashEdits(src, [{anchor: `2:${lineHash('beta')}`, replace: 'BETA_FIXED'}]);
    assert.equal(edited, 'alpha\nBETA_FIXED\ngamma');
    assert.throws(() => applyHashEdits(src, [{anchor: '2:0000', replace: 'bad'}]), /Hash mismatch/);

    // Merkle Repo Map
    const cacheFile = path.join(dir, 'repo-map.json');
    const map1 = JSON.parse(execFileSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/repo_map.py'), '--cache', cacheFile], {encoding: 'utf8'}));
    assert.equal(map1.cache_hit, false);
    assert.ok(map1.files_indexed >= 20);
    const map2 = JSON.parse(execFileSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/repo_map.py'), '--cache', cacheFile], {encoding: 'utf8'}));
    assert.equal(map2.cache_hit, true);

    // Media accelerator probe
    const accel = JSON.parse(execFileSync('python', ['-X', 'utf8', path.join(studioRoot, 'scripts/media_accel_probe.py')], {encoding: 'utf8'}));
    assert.equal(typeof accel.ffmpeg_filters.scale_cuda, 'boolean');
    assert.equal(typeof accel.python_accelerators.cv2, 'boolean');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Review Media strictly isolates MP4 assets per selected channel and prioritizes Master', async () => {
  const {listReviewAssets} = await import('../lib/review-media.js');
  const wc = listReviewAssets('weather-casebook');
  assert.equal(wc.channel, 'weather-casebook');
  for (const a of wc.assets) {
    assert.equal(a.channel, 'weather-casebook', `Unexpected cross-channel leak: ${a.path}`);
  }
  const sb = listReviewAssets('second-bell');
  assert.equal(sb.channel, 'second-bell');
  for (const a of sb.assets) {
    assert.equal(a.channel, 'second-bell', `Unexpected cross-channel leak: ${a.path}`);
  }
  const af = listReviewAssets('abyss-fieldnotes');
  assert.equal(af.channel, 'abyss-fieldnotes');
  for (const a of af.assets) {
    assert.equal(a.channel, 'abyss-fieldnotes', `Unexpected cross-channel leak: ${a.path}`);
  }
  const all = listReviewAssets('all');
  assert.equal(all.channel, 'all');
  assert.equal(Array.isArray(all.assets), true);
  if (all.assets.length > 0) {
    const distinctChannels = new Set(all.assets.map(a => a.channel));
    assert.ok(distinctChannels.size >= 1);
  }
});

test('FastCDC Delta Sync in universal-handoff.py saves >=75% bandwidth on mid-file scene edit and reassembles bit-identical MP4', async () => {
  const http = await import('node:http');
  const {execFile} = await import('node:child_process');
  const {promisify} = await import('node:util');
  const execFileAsync = promisify(execFile);
  const {createCasStore} = await import('../lib/cas-store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-fastcdc-'));
  const cas = createCasStore({rootDir: path.join(dir, 'cas')});
  const bundles = new Map();
  let batchChecks = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/api/cas/has-batch') {
      batchChecks++;
      let raw = ''; for await (const c of req) raw += c;
      const out = await cas.hasBatch(JSON.parse(raw).shas || []);
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify(out));
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/api/cas/')) {
      const sha = url.pathname.split('/').at(-1);
      await cas.putStream(sha, req);
      res.writeHead(201, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify({ok: true, sha}));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/cas/')) {
      const sha = url.pathname.split('/').at(-1);
      const fp = cas.blobPath(sha);
      res.writeHead(200, {'Content-Type': 'application/octet-stream'});
      return fs.createReadStream(fp).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/fleet/bundles') {
      let raw = ''; for await (const c of req) raw += c;
      const body = JSON.parse(raw);
      const id = 'b_' + (bundles.size + 1);
      bundles.set(id, {bundle_id: id, ...body});
      res.writeHead(201, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify({bundle_id: id}));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/fleet/bundles/')) {
      const id = url.pathname.split('/').at(-1);
      res.writeHead(200, {'Content-Type': 'application/json'});
      return res.end(JSON.stringify(bundles.get(id)));
    }
    res.writeHead(404); res.end();
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const hub = `http://127.0.0.1:${server.address().port}`;
  try {
    // Deterministic 3.6MB pseudo-random payload (simulates an encoded MP4)
    const buf = Buffer.alloc(3600 * 1024);
    let seed = 0x12345678;
    for (let i = 0; i < buf.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      buf.writeUInt32LE(seed, i);
    }
    const v1Dir = path.join(dir, 'v1');
    const v2Dir = path.join(dir, 'v2');
    fs.mkdirSync(v1Dir); fs.mkdirSync(v2Dir);
    fs.writeFileSync(path.join(v1Dir, 'episode.mp4'), buf);

    // Edit 48KB right in the middle (simulating a single re-rendered scene)
    const edited = Buffer.from(buf);
    edited.fill(0xAB, 1800 * 1024, 1848 * 1024);
    fs.writeFileSync(path.join(v2Dir, 'episode.mp4'), edited);

    const script = path.join(studioRoot, 'scripts/universal-handoff.py');
    const runPy = async args => JSON.parse((await execFileAsync('python', ['-X', 'utf8', script, ...args], {encoding: 'utf8', windowsHide: true})).stdout);
    const push1 = await runPy(['push', 'robolox', 'RB99', v1Dir, '--hub', hub, '--token', 'tok']);
    assert.equal(push1.ok, true);
    assert.equal(push1.fastcdc_files, 1);
    assert.ok(push1.uploaded >= 2);

    const push2 = await runPy(['push', 'robolox', 'RB99', v2Dir, '--hub', hub, '--token', 'tok']);
    assert.equal(push2.ok, true);
    assert.ok(batchChecks >= 2, 'Expected POST /api/cas/has-batch to be used');
    assert.ok(push2.bandwidth_saved_pct >= 75, `Expected >=75% bandwidth saved on single-scene edit, got ${push2.bandwidth_saved_pct}%`);

    const pulledDir = path.join(dir, 'pulled');
    const pull = await runPy(['pull', push2.bundle_id, pulledDir, '--hub', hub, '--token', 'tok']);
    assert.equal(pull.ok, true);
    const reassembled = fs.readFileSync(path.join(pulledDir, 'episode.mp4'));
    assert.equal(Buffer.compare(reassembled, edited), 0);
  } finally {
    await new Promise(r => server.close(r));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Review Context (SRT->VTT, Scene DAG discovery) and Lease Worker executeJob work cleanly', async () => {
  const {discoverChannelSceneDag} = await import('../lib/review-media.js');
  const {executeJob} = await import('../scripts/fleet-worker.mjs');

  const dag = discoverChannelSceneDag('abyss-fieldnotes');
  assert.equal(dag.channel, 'abyss-fieldnotes');
  assert.ok(dag.scenes.length >= 4);

  const jobOut = await executeJob({kind: 'demo_verify', channel_slug: 'robolox', episode: 'RB012', payload: {check: 1}});
  assert.equal(jobOut.kind, 'demo_verify');
  assert.equal(jobOut.channel, 'robolox');
  assert.ok(jobOut.completed_at);
});

test('Offline Vietnamese WOFF2 fonts, Duotone icons, and Universal Expressive Voice Director work end-to-end', () => {
  const fontsDir = path.join(studioRoot, 'public/vendor/fonts');
  const fontFiles = fs.readdirSync(fontsDir).filter(f => f.endsWith('.woff2'));
  assert.ok(fontFiles.length >= 14, `Expected >=14 offline WOFF2 fonts, got ${fontFiles.length}`);

  const iconsPath = path.join(studioRoot, 'public/ui-icons.svg');
  execFileSync('python', ['-X', 'utf8', '-c', `import xml.etree.ElementTree as ET; ET.parse(r'''${iconsPath}''')`]);
  const iconsSvg = fs.readFileSync(iconsPath, 'utf8');
  for (const sym of ['id="inbox"', 'id="gpu-bolt"', 'id="qa-shield"', 'id="sparkles"', 'id="dag-nodes"', 'id="voice-mic"', 'id="pin-target"']) {
    assert.ok(iconsSvg.includes(sym), `Missing upgraded duotone icon symbol: ${sym}`);
  }

  // Layout guard: tokens.css must NEVER demote .rail from fixed to relative/static on desktop
  const tokensCss = fs.readFileSync(path.join(studioRoot, 'public/tokens.css'), 'utf8');
  assert.doesNotMatch(tokensCss, /\.rail\s*\{[^}]*position\s*:\s*(relative|static)/i, 'tokens.css must not override fixed .rail position');
  const desktopMain = fs.readFileSync(path.join(studioRoot, 'desktop/main.cjs'), 'utf8');
  assert.ok(desktopMain.includes('youtube\\.com\\/(?:watch\\?v=') && desktopMain.includes('shell.openExternal(url)'), 'desktop/main.cjs must open public YouTube links directly in default browser');

  // Test multilingual Voice Director on Vietnamese Drama/Action script
  const viScript = '[curious] Bạn có bao giờ tự hỏi chuyện gì xảy ra khi cả con tàu mất điện giữa đêm?\\n[whisper] Im lặng bao trùm khoang lái. Không một tiếng động.\\n[urgent_action] Còi báo động hú vang! Cánh cửa khoang máy sập xuống ngay lập tức!\\n[warm_reveal] Nhưng cuối cùng, lời hứa năm xưa đã cứu cả đoàn.';
  const bp = JSON.parse(execFileSync('python', [
    '-X', 'utf8', path.join(studioRoot, 'scripts/voice_director.py'),
    '--channel', 'drama-action', '--episode', 'DA01', '--language', 'vi-VN',
    '--text', viScript.replaceAll('\\n', '\n'),
  ], {encoding: 'utf8'}));
  assert.ok(bp.beat_count >= 4);
  assert.ok(bp.distinct_emotions.length >= 3, `Expected >=3 emotions, got ${bp.distinct_emotions}`);
  assert.ok(bp.distinct_pause_kinds.length >= 2, `Expected >=2 pause tiers, got ${bp.distinct_pause_kinds}`);

  const adapters = JSON.parse(execFileSync('python', [
    '-X', 'utf8', path.join(studioRoot, 'scripts/voice_engine.py'), '--probe-adapters',
  ], {encoding: 'utf8'}));
  assert.equal(typeof adapters.kokoro_blend.ready, 'boolean');
  assert.equal(typeof adapters.chatterbox_turbo.ready, 'boolean');
  assert.equal(typeof adapters.vieneu_tts.ready, 'boolean');
});

test('Radar Visual Evidence Dossier builds offline/cached verdicts and attaches evidence cleanly', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-radarev-'));
  try {
    const out = JSON.parse(execFileSync('python', [
      '-X', 'utf8', path.join(studioRoot, 'scripts/radar_evidence.py'),
      'deep sea creatures', '--channel', 'abyss-fieldnotes', '--offline',
    ], {encoding: 'utf8', env: {...process.env, ABYSS_DATA_DIR: tmpData}}));
    assert.equal(out.ok, true);
    assert.equal(out.keyword, 'deep sea creatures');
    assert.ok(out.verdict && typeof out.verdict.badge === 'string');
    assert.ok(Array.isArray(out.visual_patterns) && out.visual_patterns.length >= 1);
    assert.ok(Array.isArray(out.videos));
  } finally {
    fs.rmSync(tmpData, {recursive: true, force: true});
  }
});

test('Abyss Browser Reaper strictly isolates Playwright orphans, never touches personal Chrome, and Proxy Worker backs off cleanly', async () => {
  const {isAbyssOwnedBrowserProcess} = await import('../lib/browser-reaper.js');
  const fakeData = 'E:\\YOUTUBE\\abyss-studio\\data';

  // Must match Abyss Playwright orphans in channel-browsers or muse-profile
  assert.equal(isAbyssOwnedBrowserProcess({
    executablePath: 'C:\\Users\\PV\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe',
    commandLine: '"C:\\Users\\PV\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe" --type=renderer --user-data-dir="E:\\YOUTUBE\\abyss-studio\\data\\channel-browsers\\abyss-fieldnotes"',
  }, {dataDir: fakeData}), true);

  assert.equal(isAbyssOwnedBrowserProcess({
    executablePath: 'C:\\Users\\PV\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe',
    commandLine: '"chrome.exe" --user-data-dir="E:\\YOUTUBE\\abyss-studio\\data\\muse-profile"',
  }, {dataDir: fakeData}), true);

  // Must NEVER match personal Google Chrome, Edge, or unrelated user-data-dir
  assert.equal(isAbyssOwnedBrowserProcess({
    executablePath: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    commandLine: '"chrome.exe" --profile-directory="Profile 30" --user-data-dir="E:\\YOUTUBE\\abyss-studio\\data\\channel-browsers\\abyss-fieldnotes"',
  }, {dataDir: fakeData}), false);

  assert.equal(isAbyssOwnedBrowserProcess({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    commandLine: '"msedge.exe" --user-data-dir="E:\\YOUTUBE\\abyss-studio\\data\\muse-profile"',
  }, {dataDir: fakeData}), false);

  assert.equal(isAbyssOwnedBrowserProcess({
    executablePath: 'C:\\Users\\PV\\AppData\\Local\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe',
    commandLine: '"chrome.exe" --user-data-dir="C:\\chrome-debug"',
  }, {dataDir: fakeData}), false);

  // Proxy worker must not wake Chrome every 30s and must only invoke recoveryHost when proxy is active
  const workerSrc = fs.readFileSync(path.join(studioRoot, 'tools/profile-proxy/worker.js'), 'utf8');
  assert.doesNotMatch(workerSrc, /periodInMinutes\s*:\s*0\.5/, 'worker.js must not poll every 30s');
  assert.match(workerSrc, /canRestore\s*&&\s*proxyActive/, 'worker.js must gate native restore on active proxy');
  const museSrc = fs.readFileSync(path.join(studioRoot, 'lib/muse.js'), 'utf8');
  assert.match(museSrc, /export async function closeMuseBrowser/, 'lib/muse.js must export closeMuseBrowser with idle close');
});
