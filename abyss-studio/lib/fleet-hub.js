import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import readline from 'node:readline';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, production, role, nodeId} from './config.js';
import {fleetDB} from './fleet-db.js';
import {getOrCreateFleetToken, isAllowedHost} from './fleet-auth.js';
import {studioBus} from './event-bus.js';

const execFileAsync = promisify(execFile);

let cachedAppVersion = null;
export function readAppVersion() {
  if (cachedAppVersion) return cachedAppVersion;
  for (const rel of ['desktop/release.json', 'package.json']) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(codeRoot, rel), 'utf8'));
      if (parsed.version) {
        cachedAppVersion = String(parsed.version);
        return cachedAppVersion;
      }
    } catch {}
  }
  return '0.0.0';
}

let cachedGitSha = '';
let cachedGitAt = 0;
export async function readGitSha() {
  if (cachedGitAt && Date.now() - cachedGitAt < 300000) return cachedGitSha;
  cachedGitAt = Date.now();
  for (const dir of [path.resolve(codeRoot, '..'), codeRoot, path.resolve(codeRoot, '../abyss-studio-github')]) {
    if (!fs.existsSync(path.join(dir, '.git'))) continue;
    try {
      const {stdout} = await execFileAsync('git', ['-C', dir, 'rev-parse', '--short=12', 'HEAD'], {windowsHide: true, timeout: 4000});
      if (stdout.trim()) {
        cachedGitSha = stdout.trim();
        return cachedGitSha;
      }
    } catch {}
  }
  cachedGitSha = '';
  return '';
}

// Resident Python telemetry sidecar (keeps pynvml initialized in RAM: ~0.5ms vs 154ms spawn)
let telChild = null;
let telRl = null;
let telNextId = 1;
const telPending = new Map();

function closeTelemetrySidecar() {
  if (!telChild) return;
  const proc = telChild;
  telChild = null;
  try { telRl?.close(); } catch {}
  try { proc.stdin.end(); } catch {}
  try { proc.kill(); } catch {}
  for (const {reject} of telPending.values()) reject(new Error('telemetry closed'));
  telPending.clear();
}
process.once('exit', closeTelemetrySidecar);

function syncTelRef() {
  if (!telChild) return;
  if (telPending.size > 0) {
    telChild.ref?.();
    telChild.stdout?.ref?.();
  } else {
    telChild.unref?.();
    telChild.stdin?.unref?.();
    telChild.stdout?.unref?.();
    telChild.stderr?.unref?.();
  }
}

function ensureTelemetrySidecar() {
  if (telChild && telChild.exitCode === null && !telChild.killed) return telChild;
  telChild = spawn('python', ['-X', 'utf8', path.join(codeRoot, 'scripts/gpu_telemetry.py'), '--stdio'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataRoot},
  });
  telRl = readline.createInterface({input: telChild.stdout, crlfDelay: Infinity});
  telRl.on('line', line => {
    if (!line.trim()) return;
    let resp;
    try { resp = JSON.parse(line); } catch { return; }
    const entry = telPending.get(resp.id);
    if (!entry) return;
    telPending.delete(resp.id);
    clearTimeout(entry.timer);
    syncTelRef();
    if (resp.ok) entry.resolve(resp.result);
    else entry.reject(new Error(resp.error || 'telemetry error'));
  });
  telChild.once('exit', () => {
    for (const {reject, timer} of telPending.values()) {
      clearTimeout(timer);
      reject(new Error('telemetry sidecar exited'));
    }
    telPending.clear();
    telChild = null;
  });
  syncTelRef();
  return telChild;
}

export async function collectLocalTelemetry() {
  try {
    const proc = ensureTelemetrySidecar();
    const id = telNextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        telPending.delete(id);
        syncTelRef();
        reject(new Error('telemetry timeout'));
      }, 6000);
      timer.unref?.();
      telPending.set(id, {resolve, reject, timer});
      syncTelRef();
      proc.stdin.write(JSON.stringify({id, action: 'sample'}) + '\n');
    });
  } catch {
    return {hostname: nodeId, tailscale_ip: '', disk_free_gb: null, gpu: {source: 'unavailable', auto_drain: false}};
  }
}

export function listLocalChannels() {
  const dir = path.join(production, 'channels');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, {withFileTypes: true})
    .filter(e => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'checkpoint.json')))
    .map(e => e.name)
    .sort();
}

export function createFleetHub({db = fleetDB, onAlert = null, getToken = getOrCreateFleetToken} = {}) {
  let lastSelfBeatAt = 0;
  let selfBeatInFlight = null;
  const endpointCache = new Map(); // node_id -> {url, at}
  const telemetryHistory = new Map(); // node_id -> [{t, util, vram, vram_total, temp}] (max 60 samples)

  function recordTelemetrySample(nId, gpu) {
    if (!nId || !gpu || typeof gpu !== 'object') return;
    const key = String(nId).toLowerCase();
    const list = telemetryHistory.get(key) || [];
    list.push({
      t: Math.floor(Date.now() / 1000),
      util: Number(gpu.util_pct ?? 0),
      vram: Number(gpu.vram_used_mb ?? 0),
      vram_total: Number(gpu.vram_total_mb ?? 0),
      temp: Number(gpu.temp_c ?? 0),
    });
    if (list.length > 60) list.shift();
    telemetryHistory.set(key, list);
  }

  function getTelemetryHistory() {
    const out = {};
    for (const [k, v] of telemetryHistory.entries()) out[k] = v;
    return out;
  }

  function rememberEndpoint(nId, url) {
    if (nId && url) endpointCache.set(String(nId).toLowerCase(), {url, at: Date.now()});
  }

  async function recordSelfHeartbeat(port = Number(process.env.NATIVE_STUDIO_PORT || 4320)) {
    if (selfBeatInFlight) return selfBeatInFlight;
    selfBeatInFlight = (async () => {
      const [telemetry, gitSha] = await Promise.all([collectLocalTelemetry(), readGitSha()]);
      const endpoint = telemetry.tailscale_ip ? `http://${telemetry.tailscale_ip}:${port}` : `http://127.0.0.1:${port}`;
      lastSelfBeatAt = Date.now();
      rememberEndpoint(nodeId, endpoint);
      const res = await db.heartbeat({
        node_id: nodeId,
        role,
        hostname: telemetry.hostname || nodeId,
        tailscale_ip: telemetry.tailscale_ip || '',
        endpoint_url: endpoint,
        git_sha: gitSha,
        app_version: readAppVersion(),
        gpu: telemetry.gpu || {},
        disk_free_gb: telemetry.disk_free_gb,
        active_jobs: [],
        channels: listLocalChannels(),
      });
      recordTelemetrySample(nodeId, telemetry.gpu || {});
      try { studioBus.emit('fleet.heartbeat', {node_id: nodeId, gpu: telemetry.gpu || {}, disk_free_gb: telemetry.disk_free_gb}); } catch {}
      return res;
    })();
    try { return await selfBeatInFlight; } finally { selfBeatInFlight = null; }
  }

  async function overview({refreshSelf = true, port} = {}) {
    if (refreshSelf && Date.now() - lastSelfBeatAt > 12000) {
      if (lastSelfBeatAt === 0) {
        try { await recordSelfHeartbeat(port); } catch {}
      } else {
        // Non-blocking refresh once bootstrapped so /api/fleet/overview stays <10ms
        recordSelfHeartbeat(port).catch(() => {});
      }
    }
    const snap = await db.snapshot();
    for (const n of snap.nodes || []) rememberEndpoint(n.node_id, n.endpoint_url);
    return {
      ...snap,
      self: {
        node_id: nodeId,
        role,
        app_version: readAppVersion(),
        data_dir_separated: dataRoot !== codeRoot,
        sqlite_backend: db.backend || 'unknown',
      },
    };
  }

  async function ingestHeartbeat(payload) {
    if (payload?.node_id && payload?.endpoint_url) {
      rememberEndpoint(payload.node_id, payload.endpoint_url);
    }
    const result = await db.heartbeat(payload);
    recordTelemetrySample(payload.node_id, payload.gpu || {});
    try { studioBus.emit('fleet.heartbeat', {node_id: payload.node_id, gpu: payload.gpu || {}, disk_free_gb: payload.disk_free_gb}); } catch {}
    if (result.directives?.drain && /thermal/i.test(result.directives.drain_reason || '') && onAlert) {
      onAlert('gpu_thermal', `Node ${payload.node_id} kích hoạt xả nhiệt tự động: ${result.directives.drain_reason}`).catch(() => {});
    }
    if (typeof payload.disk_free_gb === 'number' && payload.disk_free_gb < 25 && onAlert) {
      onAlert('disk_low', `Node ${payload.node_id} chỉ còn ${payload.disk_free_gb} GB trống.`).catch(() => {});
    }
    return result;
  }

  async function resolveNodeEndpoint(targetNodeId) {
    const cached = endpointCache.get(targetNodeId);
    if (cached && Date.now() - cached.at < 30000) return cached.url;
    const snap = await db.snapshot();
    for (const n of snap.nodes || []) rememberEndpoint(n.node_id, n.endpoint_url);
    return endpointCache.get(targetNodeId)?.url || '';
  }

  async function streamNodeMedia(req, res, targetNodeId, rawRelativePath) {
    if (!/^[a-z0-9-]+$/.test(targetNodeId || '')) {
      throw Object.assign(new Error('Mã node không hợp lệ.'), {status: 400});
    }
    const cleanPath = decodeURIComponent(String(rawRelativePath || '')).replace(/^\/+/, '');
    if (!/^production\/(?:episodes|visual-lab)\/[\w./ -]+\.(?:mp4|png|jpe?g|srt|vtt|html)$/i.test(cleanPath) || cleanPath.includes('..')) {
      throw Object.assign(new Error('Đường dẫn media không hợp lệ.'), {status: 403});
    }
    const endpointUrl = await resolveNodeEndpoint(targetNodeId);
    if (!endpointUrl) {
      throw Object.assign(new Error('Không tìm thấy node hoặc node chưa báo địa chỉ endpoint.'), {status: 404});
    }
    let targetUrl;
    try {
      targetUrl = new URL('/' + cleanPath, endpointUrl);
    } catch {
      throw Object.assign(new Error('Endpoint của node không hợp lệ.'), {status: 400});
    }
    if (!['http:', 'https:'].includes(targetUrl.protocol) || !isAllowedHost(targetUrl.host, 'hub')) {
      throw Object.assign(new Error('Endpoint node nằm ngoài loopback/Tailscale cho phép.'), {status: 403});
    }

    const client = targetUrl.protocol === 'https:' ? https : http;
    const headers = {Authorization: 'Bearer ' + getToken()};
    if (req.headers.range) headers.Range = req.headers.range;

    return new Promise((resolve, reject) => {
      const upstream = client.request(targetUrl, {method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, timeout: 15000}, upRes => {
        const passHeaders = {};
        for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
          if (upRes.headers[name]) passHeaders[name] = upRes.headers[name];
        }
        res.writeHead(upRes.statusCode || 502, passHeaders);
        if (req.method === 'HEAD') {
          upRes.resume();
          res.end();
          return resolve();
        }
        upRes.pipe(res);
        upRes.once('end', resolve);
        upRes.once('error', () => { res.destroy(); resolve(); });
      });
      upstream.once('timeout', () => { upstream.destroy(new Error('Kết nối tới node bị quá thời gian.')); });
      upstream.once('error', err => reject(Object.assign(new Error('Không nối được tới node ' + targetNodeId + ': ' + err.message), {status: 502})));
      res.once('close', () => upstream.destroy());
      upstream.end();
    });
  }

  return {
    db,
    overview,
    recordSelfHeartbeat,
    ingestHeartbeat,
    transferOwner: async input => {
      const res = await db.transferOwner(input);
      try { studioBus.emit('fleet.changed', {reason: 'transfer_owner', channel: input.channel}); } catch {}
      return res;
    },
    requestUpdate: async input => {
      const res = await db.requestUpdate(input);
      try { studioBus.emit('fleet.changed', {reason: 'update', target: input.target}); } catch {}
      return res;
    },
    setDrain: async input => {
      const res = await db.setDrain(input);
      try { studioBus.emit('fleet.changed', {reason: 'drain', node_id: input.node_id, drain: Boolean(input.drain)}); } catch {}
      return res;
    },
    createApproval: async input => {
      const created = await db.createApproval(input);
      try { studioBus.emit('fleet.approval', {action: 'created', ...created, channel: input.channel, episode: input.episode}); } catch {}
      if (onAlert) {
        onAlert('approval_pending', `[${input.channel} · ${input.episode}] Chờ duyệt (${input.gate_kind}): ${input.title}`, created).catch(() => {});
      }
      return created;
    },
    decideApproval: async input => {
      const res = await db.decideApproval(input);
      try { studioBus.emit('fleet.approval', {action: 'decided', ...res}); } catch {}
      return res;
    },
    registerBundle: async input => {
      const res = await db.registerBundle(input);
      try { studioBus.emit('fleet.changed', {reason: 'bundle', bundle_id: res.bundle_id}); } catch {}
      return res;
    },
    getBundle: id => db.getBundle(id),
    enqueueJob: async input => {
      const res = await db.enqueueJob(input);
      try { studioBus.emit('fleet.changed', {reason: 'job_enqueued', job_id: res.job?.job_id}); } catch {}
      return res;
    },
    claimJob: async input => {
      const res = await db.claimJob(input);
      if (res.claimed) { try { studioBus.emit('fleet.changed', {reason: 'job_claimed', job_id: res.job?.job_id}); } catch {} }
      return res;
    },
    renewLease: input => db.renewLease(input),
    completeJob: async input => {
      const res = await db.completeJob(input);
      try { studioBus.emit('fleet.changed', {reason: 'job_completed', job_id: res.job_id, status: res.status}); } catch {}
      return res;
    },
    listJobs: input => db.listJobs(input),
    getTelemetryHistory,
    streamNodeMedia,
  };
}

export const fleetHub = createFleetHub();
