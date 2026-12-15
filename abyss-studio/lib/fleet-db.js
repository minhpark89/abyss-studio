/* SQLite-WAL durable fleet state store.
 * Primary engine: in-process `node:sqlite` (DatabaseSync, native in Electron 45 / Node 24.22+, ~0.2ms/query).
 * Fallback engine: persistent resident Python `fleet_store.py --stdio` NDJSON sidecar (~1-2ms/query on Node 22). */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {codeRoot, dataRoot, data, nodeId} from './config.js';

const storeScript = path.join(codeRoot, 'scripts/fleet_store.py');
const STALE_SECONDS = 45;
const VALID_GATES = new Set(['brief_hook', 'master', 'pickup', 'delete_mp4', 'budget_unlock']);
const VALID_DECISIONS = new Set(['approved', 'rejected', 'revised']);

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nodes (
    node_id TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'worker',
    hostname TEXT NOT NULL DEFAULT '',
    tailscale_ip TEXT NOT NULL DEFAULT '',
    endpoint_url TEXT NOT NULL DEFAULT '',
    git_sha TEXT NOT NULL DEFAULT '',
    app_version TEXT NOT NULL DEFAULT '',
    gpu_json TEXT NOT NULL DEFAULT '{}',
    disk_free_gb REAL,
    active_jobs_json TEXT NOT NULL DEFAULT '[]',
    channels_json TEXT NOT NULL DEFAULT '[]',
    drain_requested INTEGER NOT NULL DEFAULT 0,
    drain_reason TEXT NOT NULL DEFAULT '',
    update_target TEXT NOT NULL DEFAULT '',
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_owners (
    channel_slug TEXT PRIMARY KEY,
    channel_name TEXT NOT NULL DEFAULT '',
    owner_node_id TEXT NOT NULL,
    episode TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    checkpoint_status TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS approvals (
    approval_id TEXT PRIMARY KEY,
    channel_slug TEXT NOT NULL,
    episode TEXT NOT NULL,
    gate_kind TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    preview_url TEXT NOT NULL DEFAULT '',
    bundle_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    requested_by TEXT NOT NULL DEFAULT '',
    decided_by TEXT NOT NULL DEFAULT '',
    decision_note TEXT NOT NULL DEFAULT '',
    telegram_message_id INTEGER,
    created_at TEXT NOT NULL,
    decided_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS bundles (
    bundle_id TEXT PRIMARY KEY,
    channel_slug TEXT NOT NULL,
    episode TEXT NOT NULL,
    kind TEXT NOT NULL,
    node_id TEXT NOT NULL,
    manifest_sha256 TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    review_url TEXT NOT NULL DEFAULT '',
    local_dir TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ready',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budgets (
    channel_slug TEXT PRIMARY KEY,
    monthly_limit_cents INTEGER NOT NULL DEFAULT 0,
    spent_cents INTEGER NOT NULL DEFAULT 0,
    muse_limit_jobs INTEGER NOT NULL DEFAULT 60,
    muse_used_jobs INTEGER NOT NULL DEFAULT 0,
    max_qa_retries INTEGER NOT NULL DEFAULT 3,
    paused INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fleet_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL,
    channel_slug TEXT NOT NULL DEFAULT '',
    node_id TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    channel_slug TEXT NOT NULL,
    episode TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    priority INTEGER NOT NULL DEFAULT 50,
    status TEXT NOT NULL DEFAULT 'queued',
    worker_id TEXT NOT NULL DEFAULT '',
    lease_expires_at TEXT NOT NULL DEFAULT '',
    fencing_token INTEGER NOT NULL DEFAULT 0,
    attempt INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    payload_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NOT NULL DEFAULT '{}',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
CREATE INDEX IF NOT EXISTS idx_bundles_channel_ep ON bundles(channel_slug, episode, created_at);
CREATE INDEX IF NOT EXISTS idx_events_at ON fleet_events(at);
CREATE INDEX IF NOT EXISTS idx_jobs_status_prio ON jobs(status, priority DESC, created_at ASC);
`;

let sqliteProbePromise = null;
async function loadNodeSqlite() {
  if (process.env.ABYSS_FORCE_PY_SQLITE === '1') return null;
  if (!sqliteProbePromise) {
    sqliteProbePromise = import('node:sqlite').then(m => m?.DatabaseSync || null).catch(() => null);
  }
  return sqliteProbePromise;
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function makeErr(message, status = 400) {
  return Object.assign(new Error(message), {status});
}

function parseJSON(raw, fallback) {
  try { return JSON.parse(raw); } catch { return fallback; }
}

function checkpointsSignature(dataDir) {
  const channelsDir = path.join(dataDir, 'production/channels');
  if (!fs.existsSync(channelsDir)) return '';
  const parts = [];
  let entries = [];
  try { entries = fs.readdirSync(channelsDir, {withFileTypes: true}); } catch { return ''; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const fp = path.join(channelsDir, e.name, 'checkpoint.json');
    try {
      const st = fs.statSync(fp);
      parts.push(`${e.name}:${st.mtimeMs}:${st.size}`);
    } catch {}
  }
  parts.sort();
  return parts.join('|');
}

function createNativeSqliteDriver({DatabaseSync, dbPath, dataDir, defaultNode}) {
  fs.mkdirSync(path.dirname(dbPath), {recursive: true});
  const conn = new DatabaseSync(dbPath);
  conn.exec('PRAGMA journal_mode = WAL');
  conn.exec('PRAGMA synchronous = NORMAL');
  conn.exec('PRAGMA busy_timeout = 5000');
  conn.exec('PRAGMA mmap_size = 268435456');
  conn.exec('PRAGMA foreign_keys = ON');
  conn.exec(SCHEMA_SQL);

  const stmts = {
    insertEvent: conn.prepare('INSERT INTO fleet_events(at, actor, kind, channel_slug, node_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)'),
    getOwner: conn.prepare('SELECT owner_node_id, version FROM channel_owners WHERE channel_slug = ?'),
    insertOwner: conn.prepare('INSERT INTO channel_owners(channel_slug, channel_name, owner_node_id, episode, title, checkpoint_status, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'),
    updateOwnerMeta: conn.prepare('UPDATE channel_owners SET channel_name=?, episode=?, title=?, checkpoint_status=?, updated_at=? WHERE channel_slug=?'),
    insertBudgetIgnore: conn.prepare('INSERT OR IGNORE INTO budgets(channel_slug, monthly_limit_cents, spent_cents, muse_limit_jobs, muse_used_jobs, max_qa_retries, paused, updated_at) VALUES (?, 0, 0, 60, 0, 3, 0, ?)'),
    getNodeState: conn.prepare('SELECT drain_requested, drain_reason, update_target, created_at FROM nodes WHERE node_id = ?'),
    insertNode: conn.prepare(`INSERT INTO nodes(node_id, role, hostname, tailscale_ip, endpoint_url, git_sha, app_version,
       gpu_json, disk_free_gb, active_jobs_json, channels_json, drain_requested, drain_reason, update_target, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`),
    updateNode: conn.prepare(`UPDATE nodes SET role=?, hostname=?, tailscale_ip=?, endpoint_url=?, git_sha=?, app_version=?,
       gpu_json=?, disk_free_gb=?, active_jobs_json=?, channels_json=?, drain_requested=?, drain_reason=?,
       update_target=?, last_seen_at=? WHERE node_id=?`),
    updateOwnerNode: conn.prepare('UPDATE channel_owners SET owner_node_id=?, updated_at=?, version=? WHERE channel_slug=?'),
    updateOneNodeTarget: conn.prepare('UPDATE nodes SET update_target=?, drain_requested=1, drain_reason=? WHERE node_id=?'),
    allNodeIds: conn.prepare('SELECT node_id FROM nodes'),
    updateAllNodeTargets: conn.prepare('UPDATE nodes SET update_target=?, drain_requested=1, drain_reason=?'),
    setNodeDrain: conn.prepare('UPDATE nodes SET drain_requested=?, drain_reason=? WHERE node_id=?'),
    insertApproval: conn.prepare(`INSERT INTO approvals(approval_id, channel_slug, episode, gate_kind, title, summary, preview_url, bundle_id, status, requested_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`),
    getApproval: conn.prepare('SELECT channel_slug, episode, gate_kind, status FROM approvals WHERE approval_id = ?'),
    decideApproval: conn.prepare('UPDATE approvals SET status=?, decided_by=?, decision_note=?, decided_at=? WHERE approval_id=?'),
    upsertBundle: conn.prepare(`INSERT OR REPLACE INTO bundles(bundle_id, channel_slug, episode, kind, node_id, manifest_sha256, manifest_json, review_url, local_dir, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    getBundle: conn.prepare('SELECT * FROM bundles WHERE bundle_id = ?'),
    allNodes: conn.prepare('SELECT * FROM nodes ORDER BY node_id'),
    allOwners: conn.prepare('SELECT * FROM channel_owners ORDER BY channel_slug'),
    allApprovals: conn.prepare("SELECT * FROM approvals ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 50"),
    allBundles: conn.prepare('SELECT * FROM bundles ORDER BY created_at DESC LIMIT 50'),
    allBudgets: conn.prepare('SELECT * FROM budgets ORDER BY channel_slug'),
    recentEvents: conn.prepare('SELECT * FROM fleet_events ORDER BY id DESC LIMIT 40'),
    insertJob: conn.prepare(`INSERT INTO jobs(job_id, channel_slug, episode, kind, capabilities_json, priority, status, max_attempts, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`),
    getJob: conn.prepare('SELECT * FROM jobs WHERE job_id = ?'),
    expiredJobs: conn.prepare("SELECT job_id, channel_slug, worker_id, attempt, max_attempts FROM jobs WHERE status='leased' AND lease_expires_at != '' AND lease_expires_at < ?"),
    reclaimJob: conn.prepare("UPDATE jobs SET status=?, worker_id='', lease_expires_at='', error=?, updated_at=? WHERE job_id=?"),
    queuedJobs: conn.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY priority DESC, created_at ASC LIMIT 40"),
    claimJobStmt: conn.prepare("UPDATE jobs SET status='leased', worker_id=?, lease_expires_at=?, fencing_token=?, attempt=?, updated_at=? WHERE job_id=? AND status='queued'"),
    renewJobStmt: conn.prepare('UPDATE jobs SET lease_expires_at=?, updated_at=? WHERE job_id=?'),
    completeJobStmt: conn.prepare("UPDATE jobs SET status=?, result_json=?, error=?, lease_expires_at='', updated_at=? WHERE job_id=?"),
    listJobsStmt: conn.prepare("SELECT * FROM jobs ORDER BY CASE status WHEN 'leased' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, priority DESC, updated_at DESC LIMIT ?"),
  };

  let lastCpSig = null;

  function logEvent(actor, kind, channelSlug = '', nId = '', payload = {}) {
    stmts.insertEvent.run(nowIso(), String(actor), String(kind), String(channelSlug || ''), String(nId || ''), JSON.stringify(payload || {}));
  }

  function syncCheckpoints(force = false) {
    const sig = checkpointsSignature(dataDir);
    if (!force && lastCpSig === sig) return {synced: sig ? sig.split('|').length : 0, cached: true};
    const channelsDir = path.join(dataDir, 'production/channels');
    if (!fs.existsSync(channelsDir)) {
      lastCpSig = '';
      return {synced: 0};
    }
    let count = 0;
    const ts = nowIso();
    const entries = fs.readdirSync(channelsDir, {withFileTypes: true}).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
    conn.exec('BEGIN');
    try {
      for (const e of entries) {
        const cpFile = path.join(channelsDir, e.name, 'checkpoint.json');
        if (!fs.existsSync(cpFile)) continue;
        let cp;
        try { cp = JSON.parse(fs.readFileSync(cpFile, 'utf8').replace(/^\uFEFF/, '')); } catch { continue; }
        const slug = String(cp.slug || e.name);
        const name = String(cp.name || slug);
        const episode = String(cp.episode || '');
        const title = String(cp.title || '');
        const status = String(cp.status || '');
        const existing = stmts.getOwner.get(slug);
        if (!existing) {
          const owner = String(cp.owner_node || defaultNode);
          stmts.insertOwner.run(slug, name, owner, episode, title, status, ts);
        } else {
          stmts.updateOwnerMeta.run(name, episode, title, status, ts, slug);
        }
        stmts.insertBudgetIgnore.run(slug, ts);
        count++;
      }
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    lastCpSig = sig;
    return {synced: count};
  }

  function heartbeat(payload = {}) {
    const nId = String(payload.node_id || '').trim().toLowerCase();
    if (!nId) throw makeErr('Missing node_id', 400);
    const ts = nowIso();
    const roleVal = String(payload.role || 'worker').trim().toLowerCase();
    const hostname = String(payload.hostname || nId);
    const tailscaleIp = String(payload.tailscale_ip || '');
    const endpointUrl = String(payload.endpoint_url || '');
    const gitSha = String(payload.git_sha || '');
    const appVersion = String(payload.app_version || '');
    const gpu = payload.gpu && typeof payload.gpu === 'object' && !Array.isArray(payload.gpu) ? payload.gpu : {};
    const diskFree = typeof payload.disk_free_gb === 'number' && Number.isFinite(payload.disk_free_gb) ? payload.disk_free_gb : null;
    const activeJobs = Array.isArray(payload.active_jobs) ? payload.active_jobs : [];
    const channels = Array.isArray(payload.channels) ? payload.channels : [];
    const autoDrain = Boolean(gpu.auto_drain) || (typeof gpu.temp_c === 'number' && gpu.temp_c >= 85);

    const existing = stmts.getNodeState.get(nId);
    let drainReq = autoDrain ? 1 : 0;
    let drainReason = autoDrain ? 'GPU >= 85C thermal auto-drain' : '';
    let updateTarget = '';

    conn.exec('BEGIN');
    try {
      if (!existing) {
        stmts.insertNode.run(
          nId, roleVal, hostname, tailscaleIp, endpointUrl, gitSha, appVersion,
          JSON.stringify(gpu), diskFree, JSON.stringify(activeJobs), JSON.stringify(channels),
          drainReq, drainReason, ts, ts,
        );
        logEvent(nId, 'node.registered', '', nId, {role: roleVal, tailscale_ip: tailscaleIp});
      } else {
        drainReq = Number(existing.drain_requested);
        drainReason = String(existing.drain_reason || '');
        updateTarget = String(existing.update_target || '');
        if (autoDrain && !drainReq) {
          drainReq = 1;
          drainReason = `GPU ${gpu.temp_c}C thermal auto-drain`;
          logEvent(nId, 'node.thermal_drain', '', nId, gpu);
        } else if (!autoDrain && drainReason.endsWith('thermal auto-drain')) {
          drainReq = 0;
          drainReason = '';
        }
        if (updateTarget && (gitSha === updateTarget || appVersion === updateTarget)) {
          logEvent(nId, 'node.updated', '', nId, {target: updateTarget, git_sha: gitSha});
          updateTarget = '';
          if (drainReason.startsWith('Rolling update')) {
            drainReq = 0;
            drainReason = '';
          }
        }
        stmts.updateNode.run(
          roleVal, hostname, tailscaleIp, endpointUrl, gitSha, appVersion,
          JSON.stringify(gpu), diskFree, JSON.stringify(activeJobs), JSON.stringify(channels),
          drainReq, drainReason, updateTarget, ts, nId,
        );
      }
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }

    return {
      ok: true,
      node_id: nId,
      server_time: ts,
      directives: {
        drain: Boolean(drainReq),
        drain_reason: drainReason,
        update_target: updateTarget,
      },
    };
  }

  function transferOwner(payload = {}) {
    const slug = String(payload.channel || '').trim();
    const targetNode = String(payload.owner_node_id || '').trim().toLowerCase();
    const expectedVersion = payload.expected_version;
    const actor = String(payload.actor || 'owner');
    if (!slug || !targetNode) throw makeErr('channel and owner_node_id are required', 400);
    const row = stmts.getOwner.get(slug);
    if (!row) throw makeErr(`Unknown channel: ${slug}`, 400);
    if (expectedVersion !== undefined && expectedVersion !== null && Number(row.version) !== Number(expectedVersion)) {
      throw makeErr('Channel ownership version conflict (409). Reload and retry.', 409);
    }
    const oldOwner = row.owner_node_id;
    const newVersion = Number(row.version) + 1;
    const ts = nowIso();
    conn.exec('BEGIN');
    try {
      stmts.updateOwnerNode.run(targetNode, ts, newVersion, slug);
      logEvent(actor, 'channel.transfer_owner', slug, targetNode, {from: oldOwner, to: targetNode, version: newVersion});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, channel: slug, from: oldOwner, owner_node_id: targetNode, version: newVersion};
  }

  function requestUpdate(payload = {}) {
    const target = String(payload.target || '').trim();
    const nId = String(payload.node_id || '').trim().toLowerCase();
    const actor = String(payload.actor || 'owner');
    if (!target) throw makeErr('Missing update target (git sha or tag)', 400);
    const reason = `Rolling update to ${target}`;
    let affected = [];
    conn.exec('BEGIN');
    try {
      if (nId) {
        const res = stmts.updateOneNodeTarget.run(target, reason, nId);
        if (!res.changes) throw makeErr(`Unknown node: ${nId}`, 400);
        affected = [nId];
      } else {
        affected = stmts.allNodeIds.all().map(r => r.node_id);
        stmts.updateAllNodeTargets.run(target, reason);
      }
      logEvent(actor, 'fleet.request_update', '', nId || '*', {target, nodes: affected});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, target, nodes: affected};
  }

  function setDrain(payload = {}) {
    const nId = String(payload.node_id || '').trim().toLowerCase();
    const drain = payload.drain === undefined ? 1 : (payload.drain ? 1 : 0);
    const reason = String(payload.reason || (drain ? 'Manual drain' : ''));
    const actor = String(payload.actor || 'owner');
    conn.exec('BEGIN');
    try {
      const res = stmts.setNodeDrain.run(drain, reason, nId);
      if (!res.changes) throw makeErr(`Unknown node: ${nId}`, 400);
      logEvent(actor, drain ? 'node.drain' : 'node.undrain', '', nId, {reason});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, node_id: nId, drain: Boolean(drain), reason};
  }

  function createApproval(payload = {}) {
    const approvalId = String(payload.approval_id || randomUUID());
    const channel = String(payload.channel || '').trim();
    const episode = String(payload.episode || '').trim();
    const gateKind = String(payload.gate_kind || 'master').trim();
    const title = String(payload.title || '').trim();
    if (!channel || !episode || !title) throw makeErr('channel, episode, and title are required', 400);
    if (!VALID_GATES.has(gateKind)) throw makeErr(`Invalid gate_kind: ${gateKind}`, 400);
    const ts = nowIso();
    conn.exec('BEGIN');
    try {
      stmts.insertApproval.run(
        approvalId, channel, episode, gateKind, title,
        String(payload.summary || ''), String(payload.preview_url || ''), String(payload.bundle_id || ''),
        String(payload.requested_by || 'system'), ts,
      );
      logEvent(payload.requested_by || 'system', 'approval.created', channel, '', {approval_id: approvalId, episode, gate_kind: gateKind});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, approval_id: approvalId, status: 'pending', created_at: ts};
  }

  function decideApproval(payload = {}) {
    const approvalId = String(payload.approval_id || '').trim();
    const decision = String(payload.decision || '').trim();
    const decidedBy = String(payload.decided_by || 'owner');
    const note = String(payload.note || '');
    if (!VALID_DECISIONS.has(decision)) throw makeErr('decision must be approved, rejected, or revised', 400);
    const row = stmts.getApproval.get(approvalId);
    if (!row) throw makeErr(`Unknown approval_id: ${approvalId}`, 400);
    if (row.status !== 'pending') throw makeErr(`Approval already decided (${row.status})`, 409);
    const ts = nowIso();
    conn.exec('BEGIN');
    try {
      stmts.decideApproval.run(decision, decidedBy, note, ts, approvalId);
      logEvent(decidedBy, `approval.${decision}`, row.channel_slug, '', {approval_id: approvalId, episode: row.episode, gate_kind: row.gate_kind, note});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, approval_id: approvalId, status: decision, decided_at: ts};
  }

  function registerBundle(payload = {}) {
    const channel = String(payload.channel || '').trim();
    const episode = String(payload.episode || '').trim();
    const kind = String(payload.kind || 'full-review').trim();
    const nId = String(payload.node_id || '').trim().toLowerCase();
    const manifestSha = String(payload.manifest_sha256 || '').trim();
    const manifest = payload.manifest || {};
    if (!channel || !episode || !manifestSha) throw makeErr('channel, episode, and manifest_sha256 are required', 400);
    const bundleId = String(payload.bundle_id || `${channel}-${episode}-${manifestSha.slice(0, 12)}`);
    const ts = nowIso();
    conn.exec('BEGIN');
    try {
      stmts.upsertBundle.run(
        bundleId, channel, episode, kind, nId, manifestSha, JSON.stringify(manifest),
        String(payload.review_url || ''), String(payload.local_dir || ''), String(payload.status || 'ready'), ts,
      );
      logEvent(nId || 'hub', 'bundle.registered', channel, nId, {bundle_id: bundleId, episode, kind, manifest_sha256: manifestSha});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, bundle_id: bundleId, manifest_sha256: manifestSha};
  }

  function getBundle(bundleId) {
    const row = stmts.getBundle.get(String(bundleId || '').trim());
    if (!row) return null;
    const {manifest_json, ...rest} = row;
    return {...rest, manifest: parseJSON(manifest_json, {})};
  }

  function snapshot() {
    syncCheckpoints(false);
    const nowMs = Date.now();
    const nodes = stmts.allNodes.all().map(r => {
      const {gpu_json, active_jobs_json, channels_json, ...d} = r;
      const seenMs = Date.parse(d.last_seen_at);
      const age = Number.isFinite(seenMs) ? (nowMs - seenMs) / 1000 : 999999;
      return {
        ...d,
        gpu: parseJSON(gpu_json, {}),
        active_jobs: parseJSON(active_jobs_json, []),
        channels: parseJSON(channels_json, []),
        drain_requested: Boolean(d.drain_requested),
        age_seconds: Math.round(age * 10) / 10,
        online: age <= STALE_SECONDS,
      };
    });
    const channel_owners = stmts.allOwners.all().map(r => ({...r}));
    const approvals = stmts.allApprovals.all().map(r => ({...r}));
    const bundles = stmts.allBundles.all().map(r => {
      const {manifest_json, ...b} = r;
      return {...b, manifest: parseJSON(manifest_json, {})};
    });
    const budgets = stmts.allBudgets.all().map(r => ({...r, paused: Boolean(r.paused)}));
    const events = stmts.recentEvents.all().map(r => {
      const {payload_json, ...e} = r;
      return {...e, payload: parseJSON(payload_json, {})};
    });
    return {at: nowIso(), nodes, channel_owners, approvals, bundles, budgets, events};
  }

  function parseJobRow(r) {
    if (!r) return null;
    const {capabilities_json, payload_json, result_json, ...rest} = r;
    return {
      ...rest,
      capabilities: parseJSON(capabilities_json, []),
      payload: parseJSON(payload_json, {}),
      result: parseJSON(result_json, {}),
    };
  }

  function reclaimExpiredLeases(nowStr) {
    for (const row of stmts.expiredJobs.all(nowStr)) {
      const nextStatus = Number(row.attempt) >= Number(row.max_attempts) ? 'failed' : 'queued';
      const errMsg = nextStatus === 'failed' ? 'Lease expired (max attempts reached)' : '';
      stmts.reclaimJob.run(nextStatus, errMsg, nowStr, row.job_id);
      logEvent('hub', 'job.lease_reclaimed', row.channel_slug, row.worker_id, {job_id: row.job_id, next_status: nextStatus});
    }
  }

  function enqueueJob(payload = {}) {
    const channel = String(payload.channel || '').trim();
    const kind = String(payload.kind || '').trim();
    if (!channel || !kind) throw makeErr('channel and kind are required', 400);
    const jobId = String(payload.job_id || `job-${randomUUID().replace(/-/g, '').slice(0, 12)}`);
    const episode = String(payload.episode || '').trim();
    const caps = Array.isArray(payload.capabilities) ? payload.capabilities : [];
    const priority = Math.max(1, Math.min(100, Number(payload.priority ?? 50) || 50));
    const maxAttempts = Math.max(1, Math.min(5, Number(payload.max_attempts ?? 3) || 3));
    const body = payload.payload && typeof payload.payload === 'object' ? payload.payload : {};
    const ts = nowIso();
    conn.exec('BEGIN');
    try {
      stmts.insertJob.run(jobId, channel, episode, kind, JSON.stringify(caps), priority, maxAttempts, JSON.stringify(body), ts, ts);
      logEvent(payload.actor || 'hub', 'job.enqueued', channel, '', {job_id: jobId, episode, kind, priority});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, job: parseJobRow(stmts.getJob.get(jobId))};
  }

  function claimJob(payload = {}) {
    const workerId = String(payload.worker_id || '').trim().toLowerCase();
    if (!workerId) throw makeErr('worker_id is required', 400);
    const workerCaps = new Set((payload.capabilities || []).map(c => String(c || '').trim().toLowerCase()).filter(Boolean));
    const leaseSec = Math.max(5, Math.min(600, Number(payload.lease_seconds ?? 45) || 45));
    const nowMs = Date.now();
    const nowStr = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    const expStr = new Date(nowMs + leaseSec * 1000).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    conn.exec('BEGIN IMMEDIATE');
    try {
      reclaimExpiredLeases(nowStr);
      const rows = stmts.queuedJobs.all();
      let chosen = null;
      for (const r of rows) {
        const reqCaps = parseJSON(r.capabilities_json, []).map(c => String(c || '').trim().toLowerCase()).filter(Boolean);
        if (reqCaps.every(c => workerCaps.has(c))) { chosen = r; break; }
      }
      if (!chosen) {
        conn.exec('COMMIT');
        return {ok: true, claimed: false, job: null};
      }
      const nextToken = Number(chosen.fencing_token) + 1;
      const nextAttempt = Number(chosen.attempt) + 1;
      stmts.claimJobStmt.run(workerId, expStr, nextToken, nextAttempt, nowStr, chosen.job_id);
      logEvent(workerId, 'job.claimed', chosen.channel_slug, workerId, {job_id: chosen.job_id, fencing_token: nextToken, attempt: nextAttempt});
      conn.exec('COMMIT');
      return {ok: true, claimed: true, job: parseJobRow(stmts.getJob.get(chosen.job_id))};
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  function renewLease(payload = {}) {
    const jobId = String(payload.job_id || '').trim();
    const workerId = String(payload.worker_id || '').trim().toLowerCase();
    const token = Number(payload.fencing_token ?? -1);
    const leaseSec = Math.max(5, Math.min(600, Number(payload.lease_seconds ?? 45) || 45));
    const row = stmts.getJob.get(jobId);
    if (!row) throw makeErr(`Unknown job_id: ${jobId}`, 400);
    if (row.status !== 'leased' || row.worker_id !== workerId || Number(row.fencing_token) !== token) {
      throw makeErr('Stale fencing_token or lease lost (409).', 409);
    }
    const nowMs = Date.now();
    const nowStr = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    const expStr = new Date(nowMs + leaseSec * 1000).toISOString().replace(/\.\d{3}Z$/, '+00:00');
    stmts.renewJobStmt.run(expStr, nowStr, jobId);
    return {ok: true, job_id: jobId, lease_expires_at: expStr, fencing_token: token};
  }

  function completeJob(payload = {}) {
    const jobId = String(payload.job_id || '').trim();
    const workerId = String(payload.worker_id || '').trim().toLowerCase();
    const token = Number(payload.fencing_token ?? -1);
    const status = String(payload.status || 'completed').trim();
    if (status !== 'completed' && status !== 'failed') throw makeErr('status must be completed or failed', 400);
    const row = stmts.getJob.get(jobId);
    if (!row) throw makeErr(`Unknown job_id: ${jobId}`, 400);
    if (row.status !== 'leased' || row.worker_id !== workerId || Number(row.fencing_token) !== token) {
      throw makeErr('Stale fencing_token rejected (409): lease already reclaimed by another PC.', 409);
    }
    const ts = nowIso();
    const result = payload.result && typeof payload.result === 'object' ? payload.result : {};
    const error = String(payload.error || '');
    conn.exec('BEGIN');
    try {
      stmts.completeJobStmt.run(status, JSON.stringify(result), error, ts, jobId);
      logEvent(workerId, `job.${status}`, row.channel_slug, workerId, {job_id: jobId, fencing_token: token});
      conn.exec('COMMIT');
    } catch (err) {
      try { conn.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {ok: true, job_id: jobId, status, fencing_token: token};
  }

  function listJobs(payload = {}) {
    const nowStr = nowIso();
    conn.exec('BEGIN');
    try {
      reclaimExpiredLeases(nowStr);
      conn.exec('COMMIT');
    } catch { try { conn.exec('ROLLBACK'); } catch {} }
    const limit = Math.max(1, Math.min(100, Number(payload.limit ?? 40) || 40));
    return {jobs: stmts.listJobsStmt.all(limit).map(parseJobRow)};
  }

  function close() {
    try { conn.close(); } catch {}
  }

  return {
    backend: 'node:sqlite',
    snapshot,
    heartbeat,
    syncCheckpoints: () => syncCheckpoints(true),
    transferOwner,
    requestUpdate,
    setDrain,
    createApproval,
    decideApproval,
    registerBundle,
    getBundle,
    enqueueJob,
    claimJob,
    renewLease,
    completeJob,
    listJobs,
    close,
  };
}

function createPythonStdioDriver({dbPath, dataDir, defaultNode}) {
  let child = null;
  let rl = null;
  let nextId = 1;
  const pending = new Map();

  function failAll(err) {
    for (const {reject} of pending.values()) reject(err);
    pending.clear();
  }

  function syncRef() {
    if (!child) return;
    if (pending.size > 0) {
      child.ref?.();
      child.stdout?.ref?.();
    } else {
      child.unref?.();
      child.stdin?.unref?.();
      child.stdout?.unref?.();
      child.stderr?.unref?.();
    }
  }

  function ensureChild() {
    if (child && child.exitCode === null && !child.killed) return child;
    child = spawn(
      'python',
      ['-X', 'utf8', storeScript, '--stdio', '--db', dbPath, '--data-root', dataDir, '--default-node', defaultNode],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataDir},
      },
    );
    rl = readline.createInterface({input: child.stdout, crlfDelay: Infinity});
    rl.on('line', line => {
      if (!line.trim()) return;
      let resp;
      try { resp = JSON.parse(line); } catch { return; }
      const entry = pending.get(resp.id);
      if (!entry) return;
      pending.delete(resp.id);
      syncRef();
      if (resp.ok) entry.resolve(resp.result);
      else entry.reject(makeErr(resp.error || 'Fleet database error.', resp.status || 400));
    });
    child.once('error', err => {
      failAll(makeErr('Chưa chạy được fleet_store.py: ' + err.message, 500));
      child = null;
    });
    child.once('exit', () => {
      failAll(makeErr('fleet_store.py sidecar exited unexpectedly.', 500));
      child = null;
    });
    syncRef();
    return child;
  }

  function call(action, payload = null) {
    return new Promise((resolve, reject) => {
      const proc = ensureChild();
      const id = nextId++;
      pending.set(id, {resolve, reject});
      syncRef();
      try {
        proc.stdin.write(JSON.stringify({id, action, payload: payload || {}}) + '\n');
      } catch (err) {
        pending.delete(id);
        syncRef();
        reject(makeErr('Failed writing to fleet_store sidecar: ' + err.message, 500));
      }
    });
  }

  function close() {
    if (!child) return;
    const proc = child;
    child = null;
    try { rl?.close(); } catch {}
    try { proc.stdin.end(); } catch {}
    try { proc.kill(); } catch {}
    failAll(makeErr('Fleet DB closed.', 500));
  }

  return {
    backend: 'python-stdio',
    snapshot: () => call('snapshot'),
    heartbeat: payload => call('heartbeat', payload),
    syncCheckpoints: () => call('sync-checkpoints'),
    transferOwner: payload => call('transfer-owner', payload),
    requestUpdate: payload => call('request-update', payload),
    setDrain: payload => call('set-drain', payload),
    createApproval: payload => call('create-approval', payload),
    decideApproval: payload => call('decide-approval', payload),
    registerBundle: payload => call('register-bundle', payload),
    getBundle: bundleId => call('get-bundle', {bundle_id: bundleId}),
    enqueueJob: payload => call('enqueue-job', payload),
    claimJob: payload => call('claim-job', payload),
    renewLease: payload => call('renew-lease', payload),
    completeJob: payload => call('complete-job', payload),
    listJobs: payload => call('list-jobs', payload || {}),
    close,
  };
}

export function createFleetDB({dbPath = path.join(data, 'fleet.sqlite3'), dataDir = dataRoot, defaultNode = nodeId} = {}) {
  let driverPromise = null;
  let activeDriver = null;
  let backendName = 'uninitialized';

  async function getDriver() {
    if (activeDriver) return activeDriver;
    if (!driverPromise) {
      driverPromise = (async () => {
        const DatabaseSync = await loadNodeSqlite();
        const drv = DatabaseSync
          ? createNativeSqliteDriver({DatabaseSync, dbPath, dataDir, defaultNode})
          : createPythonStdioDriver({dbPath, dataDir, defaultNode});
        activeDriver = drv;
        backendName = drv.backend;
        return drv;
      })();
    }
    return driverPromise;
  }

  async function invoke(method, ...args) {
    const drv = await getDriver();
    return await drv[method](...args);
  }

  function close() {
    if (activeDriver) {
      activeDriver.close();
      activeDriver = null;
      driverPromise = null;
    }
  }

  process.once('exit', close);

  return {
    dbPath,
    get backend() { return backendName; },
    snapshot: () => invoke('snapshot'),
    heartbeat: payload => invoke('heartbeat', payload),
    syncCheckpoints: () => invoke('syncCheckpoints'),
    transferOwner: payload => invoke('transferOwner', payload),
    requestUpdate: payload => invoke('requestUpdate', payload),
    setDrain: payload => invoke('setDrain', payload),
    createApproval: payload => invoke('createApproval', payload),
    decideApproval: payload => invoke('decideApproval', payload),
    registerBundle: payload => invoke('registerBundle', payload),
    getBundle: bundleId => invoke('getBundle', bundleId),
    enqueueJob: payload => invoke('enqueueJob', payload),
    claimJob: payload => invoke('claimJob', payload),
    renewLease: payload => invoke('renewLease', payload),
    completeJob: payload => invoke('completeJob', payload),
    listJobs: payload => invoke('listJobs', payload),
    close,
  };
}

export const fleetDB = createFleetDB();
