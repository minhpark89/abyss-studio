/* Lightweight background Worker Agent for Abyss OS multi-PC nodes (Laptop / PC Roblox / PC #3..N). */
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, data, ffmpeg, role, nodeId} from '../lib/config.js';
import {getOrCreateFleetToken} from '../lib/fleet-auth.js';
import {collectLocalTelemetry, listLocalChannels, readAppVersion, readGitSha} from '../lib/fleet-hub.js';
import {reviewProxyArgs} from '../lib/render-hardware.js';
import {getContactSheet, getWaveformPeaks, saveQaFunnelCache} from '../lib/review-media.js';

const execFileAsync = promisify(execFile);

const hubUrl = (process.env.ABYSS_HUB_URL || 'http://127.0.0.1:4320').replace(/\/+$/, '');
const localPort = Number(process.env.NATIVE_STUDIO_PORT || 4320);
const intervalMs = Math.max(5000, Number(process.env.ABYSS_HEARTBEAT_MS || 15000));
const once = process.argv.includes('--once');
const claimOnce = process.argv.includes('--claim-once');
const workStealingEnabled = process.env.ABYSS_WORK_STEALING !== '0';
const autoApplyUpdate = process.env.ABYSS_AUTO_UPDATE !== '0';

let updating = false;
let executingJob = false;

function readActiveJobs() {
  const lockDir = path.join(data, 'active-render-jobs');
  if (!fs.existsSync(lockDir)) return [];
  const jobs = [];
  for (const name of fs.readdirSync(lockDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(lockDir, name), 'utf8'));
      if (doc.pid) {
        try { process.kill(doc.pid, 0); } catch { continue; }
      }
      jobs.push({id: doc.id || name.slice(0, -5), channel: doc.channel || '', episode: doc.episode || '', progress: doc.progress ?? null});
    } catch {}
  }
  return jobs;
}

export function resolvePythonExe() {
  const candidates = [
    process.env.ABYSS_PYTHON,
    path.resolve(codeRoot, '../runtime/python/python.exe'),
    path.resolve(codeRoot, 'runtime/python/python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'python';
}

export async function detectBusyInteractiveSessions() {
  if (process.platform !== 'win32') return [];
  const ps = "$out=@(); Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { $n=[string]$_.Name; $c=[string]$_.CommandLine; if ($n -match '^(codex|RobloxStudioBeta|blender|ffmpeg)\\.exe$' -or ($n -ieq 'node.exe' -and $c -match '@openai[\\\\/]codex|codex\\.js')) { $out += $n } }; @($out | Select-Object -Unique) | ConvertTo-Json -Compress";
  try {
    const {stdout} = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 6000,
    });
    const raw = String(stdout || '').trim();
    if (!raw || raw === 'null') return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function maybeApplyRollingUpdate(target, activeJobs) {
  if (!autoApplyUpdate || updating || !target || activeJobs.length > 0) return;
  const busySessions = await detectBusyInteractiveSessions();
  if (busySessions.length > 0) {
    console.log(`[fleet-worker] Active session (${busySessions.join(', ')}) detected -> deferring rolling update to ${target}`);
    return;
  }
  const updater = [
    path.resolve(codeRoot, '../update_app.py'),
    path.join(codeRoot, 'scripts/update_app.py'),
  ].find(p => fs.existsSync(p));
  if (!updater) return;
  updating = true;
  try {
    console.log(`[fleet-worker] Node idle -> applying zero-reboot rolling update to ${target}`);
    await execFileAsync(resolvePythonExe(), ['-X', 'utf8', updater, '--target', target, '--graceful'], {
      windowsHide: true,
      timeout: 300000,
      env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataRoot},
    });
  } catch (error) {
    console.error('[fleet-worker] Rolling update failed (auto-rollback handled by updater):', error.stderr || error.message);
  } finally {
    updating = false;
  }
}

export function detectCapabilities(telemetry) {
  const caps = ['codex', 'qa', 'radar', 'review-media', 'scheduler', 'publish', `node:${nodeId}`];
  const gpu = telemetry?.gpu || {};
  if (gpu.name || gpu.vram_total_mb) caps.push('gpu:nvenc');
  if (Number(gpu.vram_total_mb || 0) >= 8000) caps.push('vram:8gb+');
  // Advertise local dedicated draft_only Chrome profiles (both dedicated/*.json and legacy settings/*.json) & DPAPI Social Vaults
  try {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      const chromeBase = path.join(localAppData, 'AbyssStudio', 'ChannelChrome');
      const pushProfileCap = rawId => {
        const clean = String(rawId || '').trim().toLowerCase();
        if (!clean || clean.startsWith('pc-chrome-')) return;
        const cap = `chrome-profile:${clean}`;
        if (!caps.includes(cap)) caps.push(cap);
      };
      const dedDir = path.join(chromeBase, 'dedicated');
      if (fs.existsSync(dedDir)) {
        for (const ent of fs.readdirSync(dedDir, {withFileTypes: true})) {
          if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
          try {
            const rec = JSON.parse(fs.readFileSync(path.join(dedDir, ent.name), 'utf8'));
            if (rec?.codexAutomation === 'draft_only') pushProfileCap(ent.name.slice(0, -5));
          } catch {}
        }
      }
      const legacyDir = path.join(chromeBase, 'settings');
      if (fs.existsSync(legacyDir)) {
        for (const ent of fs.readdirSync(legacyDir, {withFileTypes: true})) {
          if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
          try {
            const rec = JSON.parse(fs.readFileSync(path.join(legacyDir, ent.name), 'utf8'));
            if (rec?.mode === 'dedicated' && !rec?.deletedDedicated && rec?.codexAutomation === 'draft_only') {
              pushProfileCap(rec.dedicatedId || ent.name.slice(0, -5));
            }
          } catch {}
        }
      }
      const vaultRoot = path.join(localAppData, 'AbyssStudio', 'SocialVault');
      if (fs.existsSync(path.join(vaultRoot, 'meta'))) caps.push('social-vault:meta');
      if (fs.existsSync(path.join(vaultRoot, 'tiktok'))) caps.push('social-vault:tiktok');
    }
  } catch {}
  if (process.env.ABYSS_CAPABILITIES) {
    for (const c of process.env.ABYSS_CAPABILITIES.split(',')) {
      const t = c.trim().toLowerCase();
      if (t && !caps.includes(t)) caps.push(t);
    }
  }
  return caps;
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + getOrCreateFleetToken(),
  };
}

export async function claimNextJob({capabilities = [], leaseSeconds = 45} = {}) {
  const res = await fetch(`${hubUrl}/api/fleet/jobs/claim`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({worker_id: nodeId, capabilities, lease_seconds: leaseSeconds}),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Claim failed (${res.status})`);
  return await res.json();
}

export async function renewJobLease(jobId, fencingToken, leaseSeconds = 45) {
  const res = await fetch(`${hubUrl}/api/fleet/jobs/renew`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({job_id: jobId, worker_id: nodeId, fencing_token: fencingToken, lease_seconds: leaseSeconds}),
    signal: AbortSignal.timeout(10000),
  });
  return {ok: res.ok, status: res.status, body: await res.json().catch(() => ({}))};
}

export async function completeJobLease(jobId, fencingToken, {status = 'completed', result = {}, error = ''} = {}) {
  const res = await fetch(`${hubUrl}/api/fleet/jobs/complete`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({job_id: jobId, worker_id: nodeId, fencing_token: fencingToken, status, result, error}),
    signal: AbortSignal.timeout(10000),
  });
  return {ok: res.ok, status: res.status, body: await res.json().catch(() => ({}))};
}

function parseJobPayload(job) {
  if (job?.payload && typeof job.payload === 'object') return job.payload;
  try { return JSON.parse(job?.payload_json || '{}'); } catch { return {}; }
}

export async function executeJob(job) {
  const kind = String(job?.kind || 'demo_verify').toLowerCase();
  const payload = parseJobPayload(job);
  const env = {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataRoot};

  if (kind === 'qa_funnel') {
    const rel = String(payload.video_path || payload.path || '').replace(/^\/+/, '');
    const abs = path.resolve(dataRoot, rel);
    if (!rel || !abs.startsWith(path.resolve(dataRoot)) || !fs.existsSync(abs)) {
      throw new Error(`Không tìm thấy tệp video QA: ${rel}`);
    }
    const {stdout} = await execFileAsync(resolvePythonExe(), [
      '-X', 'utf8', path.join(codeRoot, 'scripts/qa_funnel.py'),
      '--video', abs,
      '--channel', String(job.channel_slug || payload.channel || 'studio'),
    ], {windowsHide: true, timeout: 120000, env});
    const qaDoc = JSON.parse(stdout.trim() || '{}');
    try { saveQaFunnelCache(rel, qaDoc); } catch {}
    return {kind, video: rel, passed: qaDoc.passed, defects: (qaDoc.defects || []).length, qa: qaDoc};
  }

  if (kind === 'contact_sheet') {
    const rel = String(payload.video_path || payload.path || '');
    const sheet = await getContactSheet(rel);
    return {kind, video: rel, tiles: (sheet.tiles || []).length, image_url: sheet.image_url};
  }

  if (kind === 'waveform_peaks') {
    const rel = String(payload.video_path || payload.path || '');
    const peaks = await getWaveformPeaks(rel);
    return {kind, video: rel, bars: (peaks.peaks || []).length, duration: peaks.duration};
  }

  if (kind === 'review_proxy') {
    const rel = String(payload.video_path || payload.path || '').replace(/^\/+/, '');
    const abs = path.resolve(dataRoot, rel);
    if (!rel || !abs.startsWith(path.resolve(dataRoot)) || !fs.existsSync(abs)) {
      throw new Error(`Không tìm thấy video gốc để dựng proxy: ${rel}`);
    }
    const outDir = path.join(data, 'review-cache', 'proxies');
    fs.mkdirSync(outDir, {recursive: true});
    const outName = path.basename(abs, path.extname(abs)) + '-proxy-g30.mp4';
    const outFile = path.join(outDir, outName);
    const args = ['-y', '-i', abs, ...reviewProxyArgs({codec: 'nvenc', gop: 30, cq: 26}), '-c:a', 'aac', '-b:a', '128k', outFile];
    await execFileAsync(ffmpeg, args, {windowsHide: true, timeout: 180000});
    return {kind, source: rel, proxy: path.relative(dataRoot, outFile).replace(/\\/g, '/'), bytes: fs.statSync(outFile).size};
  }

  if (kind === 'radar_scan') {
    const {stdout} = await execFileAsync(resolvePythonExe(), ['-X', 'utf8', path.join(codeRoot, 'scripts/daily_niche_radar.py')], {
      windowsHide: true, timeout: 90000, env,
    });
    const doc = JSON.parse(stdout.trim() || '{}');
    return {kind, profiles: Object.keys(doc.profiles || {}).length, total_keys: doc.total_keys || 0};
  }

  if (kind === 'growth_compile') {
    const {stdout} = await execFileAsync(resolvePythonExe(), ['-X', 'utf8', path.join(codeRoot, 'scripts/growth_compiler.py')], {
      windowsHide: true, timeout: 90000, env,
    });
    return {kind, compiled: true, summary: stdout.trim().slice(0, 400)};
  }

  if (kind === 'nvenc_benchmark') {
    const script = path.join(codeRoot, 'scripts/nvenc_vmaf_tuner.py');
    if (!fs.existsSync(script)) throw new Error('Chưa tìm thấy scripts/nvenc_vmaf_tuner.py');
    const args = ['-X', 'utf8', script, '--quick'];
    if (payload.video_path) args.push('--sample', path.resolve(dataRoot, String(payload.video_path).replace(/^\/+/, '')));
    const {stdout} = await execFileAsync(resolvePythonExe(), args, {windowsHide: true, timeout: 180000, env});
    return {kind, profile: JSON.parse(stdout.trim() || '{}')};
  }

  if (kind === 'schedule_prepare' || kind === 'autopilot_cycle' || kind === 'symphony_step') {
    const [
      {createFleetHub},
      {createNicheRadar},
      {createSymphonyDaemon},
      {createChannelAutopilot},
      {createScheduleRunner},
    ] = await Promise.all([
      import('../lib/fleet-hub.js'),
      import('../lib/niche-radar.js'),
      import('../lib/symphony-daemon.js'),
      import('../lib/channel-autopilot.js'),
      import('../lib/schedule-runner.js'),
    ]);
    const localHub = createFleetHub();
    const radar = createNicheRadar({fleetHub: localHub});
    const symphonyDaemon = createSymphonyDaemon({fleetHub: localHub});
    const autopilot = createChannelAutopilot({radar, fleetHub: localHub, symphonyDaemon});
    const runner = createScheduleRunner({fleetHub: localHub, autopilot, symphonyDaemon});

    const targetChannels = Array.isArray(payload.channels) && payload.channels.length
      ? payload.channels
      : (job.channel_slug && job.channel_slug !== 'studio-fleet' ? [job.channel_slug] : null);

    if (kind === 'autopilot_cycle') {
      const out = await autopilot.runAutopilotCycle({
        channels: targetChannels,
        offline: payload.offline === true,
        executeApproved: Boolean(payload.execute),
      });
      return {kind, executed_by: nodeId, ...out};
    }

    if (kind === 'symphony_step') {
      const targetEp = String(job.episode || payload.episode || '').trim();
      const out = await symphonyDaemon.stepEpisode({
        channel: targetChannels?.[0] || job.channel_slug,
        episode: targetEp,
        dryRun: payload.execute !== true,
      });
      return {kind, executed_by: nodeId, ...out};
    }

    const out = await runner.runScheduledQueue({
      node: payload.targetNode || nodeId,
      profile: payload.profile || null,
      channels: targetChannels,
      mode: payload.mode || 'prepare',
      episode: job.episode || payload.episode || null,
      execute: payload.execute,
      dryRun: payload.dryRun === true,
      offline: payload.offline === true,
      wakeMuse: payload.wakeMuse !== false,
      syncYoutube: payload.syncYoutube !== false,
      force: Boolean(payload.force),
    });
    return {kind, executed_by: nodeId, ...out};
  }

  if (kind === 'youtube_sync') {
    const {channelManager} = await import('../lib/channel-manager.js');
    const out = await channelManager.syncYoutubeNames({
      channel: job.channel_slug && job.channel_slug !== 'studio-fleet' ? job.channel_slug : null,
      liveApi: payload.liveApi !== false,
    });
    return {kind, executed_by: nodeId, ...out};
  }

  if (kind === 'publish_destination') {
    const [{casStore}, {executePublishBatch}] = await Promise.all([
      import('../lib/cas-store.js'),
      import('../lib/publishing/publish-dispatcher.js'),
    ]);
    let localMediaPath = '';
    const casSha = String(payload.cas_sha256 || '').trim().toLowerCase();
    if (casSha && /^[a-f0-9]{64}$/.test(casSha)) {
      let blobPath = await casStore.ensureLocal(casSha);
      if (!blobPath) {
        const res = await fetch(`${hubUrl}/api/cas/${casSha}`, {
          headers: {Authorization: 'Bearer ' + getOrCreateFleetToken()},
          signal: AbortSignal.timeout(180000),
        });
        if (!res.ok || !res.body) throw new Error(`Không tải được media CAS ${casSha.slice(0, 12)} từ Hub (HTTP ${res.status}).`);
        const {Readable} = await import('node:stream');
        await casStore.putStream(casSha, Readable.fromWeb(res.body));
        blobPath = await casStore.ensureLocal(casSha);
      }
      if (blobPath) {
        const fleetDir = path.join(data, 'publish-cache', 'fleet');
        fs.mkdirSync(fleetDir, {recursive: true});
        const rawExt = path.extname(String(payload.media_file_name || '.mp4')).toLowerCase();
        const ext = /^\.(mp4|mov|webm|mkv)$/.test(rawExt) ? rawExt : '.mp4';
        const materialized = path.join(fleetDir, `${casSha.slice(0, 16)}${ext}`);
        if (!fs.existsSync(materialized)) fs.copyFileSync(blobPath, materialized);
        localMediaPath = path.relative(dataRoot, materialized).replace(/\\/g, '/');
      }
    }
    const item = payload.item || {destinationId: payload.destination?.id, mode: 'manual'};
    const out = await executePublishBatch({
      channel: payload.channel || job.channel_slug,
      episode: payload.episode || job.episode || '',
      mediaPath: localMediaPath || payload.mediaPath || '',
      master: payload.master || {},
      items: [item],
      forceLocal: true,
      dryRun: payload.dryRun === true,
    });
    return {kind, executed_by: nodeId, cas_sha256: casSha, ...out};
  }

  return {
    kind,
    executed_by: nodeId,
    channel: job.channel_slug || '',
    episode: job.episode || '',
    payload,
    completed_at: new Date().toISOString(),
  };
}

export async function claimAndExecuteOnce({capabilities, leaseSeconds = 45, telemetry = null} = {}) {
  if (executingJob) return {busy: true, claimed: false};
  const snap = telemetry || await collectLocalTelemetry();
  if (snap?.gpu?.auto_drain) return {claimed: false, drained: true, reason: `GPU ${snap.gpu.temp_c}°C >= drain threshold`};
  const caps = capabilities || detectCapabilities(snap);
  const claim = await claimNextJob({capabilities: caps, leaseSeconds});
  if (!claim?.job) return {claimed: false, capabilities: caps};

  const job = claim.job;
  const fencingToken = job.fencing_token;
  executingJob = true;
  const renewMs = Math.max(5000, Math.floor(leaseSeconds * 330));
  const renewTimer = setInterval(() => {
    renewJobLease(job.job_id, fencingToken, leaseSeconds).catch(() => {});
  }, renewMs);
  renewTimer.unref?.();

  try {
    const result = await executeJob(job);
    const done = await completeJobLease(job.job_id, fencingToken, {status: 'completed', result});
    return {claimed: true, job_id: job.job_id, kind: job.kind, status: 'completed', fencing_token: fencingToken, result, complete_ack: done};
  } catch (err) {
    const done = await completeJobLease(job.job_id, fencingToken, {status: 'failed', error: err.message || String(err)});
    return {claimed: true, job_id: job.job_id, kind: job.kind, status: 'failed', fencing_token: fencingToken, error: err.message, complete_ack: done};
  } finally {
    clearInterval(renewTimer);
    executingJob = false;
  }
}

export async function tick() {
  const [telemetry, gitSha] = await Promise.all([collectLocalTelemetry(), readGitSha()]);
  const activeJobs = readActiveJobs();
  const endpointUrl = process.env.ABYSS_NODE_ENDPOINT ||
    (telemetry.tailscale_ip ? `http://${telemetry.tailscale_ip}:${localPort}` : `http://127.0.0.1:${localPort}`);
  const payload = {
    node_id: nodeId,
    role,
    hostname: telemetry.hostname || nodeId,
    tailscale_ip: telemetry.tailscale_ip || '',
    endpoint_url: endpointUrl,
    git_sha: gitSha,
    app_version: readAppVersion(),
    gpu: telemetry.gpu || {},
    disk_free_gb: telemetry.disk_free_gb,
    active_jobs: activeJobs,
    channels: listLocalChannels(),
  };

  const res = await fetch(`${hubUrl}/api/fleet/heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + getOrCreateFleetToken(),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Hub rejected heartbeat (${res.status}): ${text}`);
  }
  const reply = await res.json();
  if (reply.directives?.update_target) {
    await maybeApplyRollingUpdate(reply.directives.update_target, activeJobs);
  }
  return reply;
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/')}` || process.argv[1]?.endsWith('fleet-worker.mjs')) {
  const run = async () => {
    try {
      if (claimOnce) {
        const res = await claimAndExecuteOnce();
        console.log(JSON.stringify(res));
        process.exit(0);
      }
      const reply = await tick();
      if (workStealingEnabled && !once) {
        await claimAndExecuteOnce().catch(() => {});
      }
      if (once) {
        console.log(JSON.stringify(reply));
        process.exit(0);
      }
    } catch (error) {
      console.error('[fleet-worker] Heartbeat error:', error.message);
      if (once || claimOnce) process.exit(1);
    }
  };
  await run();
  if (!once && !claimOnce) {
    const timer = setInterval(run, intervalMs);
    const stop = () => { clearInterval(timer); process.exit(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
}
