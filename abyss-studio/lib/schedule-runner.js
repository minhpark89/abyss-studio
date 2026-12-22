/* Đợt 2 — 2-Machine Auto Check, Idempotent Catch-up & Single-GPU Serialized Schedule Runner.
 *
 * Profiles:
 *   - laptop-catchup  (laptop-burst): At Logon + Catch-up; checks today/tomorrow Laptop channels
 *     (Pip & Plunk alternating 3 Shorts / 1 Long, Abyss Fieldnotes every 2 days), wakes wireproxy
 *     :18619 + Muse :18610 if needed, and resumes checkpoints idempotently without duplicating work.
 *   - pc247-overnight (pc-247-hub):   Overnight golden window (01:00 VN) + Single-GPU Queue;
 *     syncs YouTube OAuth observations, checks Muse quota, enforces strict 1-GPU serialization
 *     lock, and prepares PC 24/7 channels 1 day ahead (robolox/reukechuyen, weather-casebook,
 *     drama-action).
 *
 * Safety invariants:
 *   - NEVER auto-publishes to YouTube.
 *   - NEVER touches personal Chrome profiles or deletes files in production/.
 *   - NEVER processes archived/removed channels.
 *   - Always pauses cleanly at HITL Gate 1 / Gate 2 and respects GPU >= 85°C thermal auto-drain.
 */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, data, production, nodeId as defaultNodeId, role as defaultRole} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {channelManager as defaultChannelManager, createChannelManager} from './channel-manager.js';
import {checklistStore as defaultChecklistStore} from './episode-checklist.js';
import {collectLocalTelemetry} from './fleet-hub.js';
import {getOrCreateFleetToken} from './fleet-auth.js';
import {gatewayStatus as defaultGatewayStatus, ensureGatewayOnline as defaultEnsureGateway, quickGatewayProbe as defaultQuickProbe} from './muse-gateway.js';
import {studioBus} from './event-bus.js';

const execFileAsync = promisify(execFile);

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const SCHEDULER_PROFILES = {
  'laptop-catchup': {
    id: 'laptop-catchup',
    label: 'Laptop · At Logon + Catch-up',
    defaultNode: 'laptop-burst',
    taskName: 'Abyss Studio Laptop Catch-up',
    windowNote: 'Chạy tự động khi mở máy (At Logon +30s) & mốc dự phòng 08:15 VN · Tự đánh thức wireproxy + Muse nếu thiếu gói',
    defaultWakeMuse: true,
    defaultSyncYoutube: true,
    defaultExecute: false,
    includeLeadDays: true,
    installCommand: 'powershell -ExecutionPolicy Bypass -File .\\abyss-studio\\scripts\\install-node-scheduler.ps1 -Profile laptop-catchup',
  },
  'pc247-overnight': {
    id: 'pc247-overnight',
    label: 'PC 24/7 · Overnight Single-GPU Queue',
    defaultNode: 'pc-247-hub',
    taskName: 'Abyss Studio PC247 Overnight',
    windowNote: 'Khung giờ vàng ban đêm (01:00 VN) · Chuẩn bị trước 1 ngày · Khóa hàng đợi 1 GPU tránh đụng Roblox/NVENC',
    defaultWakeMuse: true,
    defaultSyncYoutube: true,
    defaultExecute: true,
    includeLeadDays: true,
    installCommand: 'powershell -ExecutionPolicy Bypass -File .\\abyss-studio\\scripts\\install-node-scheduler.ps1 -Profile pc247-overnight -Time 01:00',
  },
};

export const PC247_DEFAULT_HUB_URL = 'http://100.65.133.58:4320';

function vnToday(clock = () => new Date()) {
  return VN_DATE_FMT.format(clock());
}

function readJSON(fp, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  if (num === process.pid) return true;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function resolveDefaultProfile({nodeId = defaultNodeId, role = defaultRole} = {}) {
  const n = String(nodeId || '').toLowerCase();
  const r = String(role || '').toLowerCase();
  if (n.includes('pc-247') || n.includes('247') || r === 'hybrid' || r === 'hub') {
    return 'pc247-overnight';
  }
  return 'laptop-catchup';
}

export function normalizeProfileName(input, {nodeId = defaultNodeId, role = defaultRole} = {}) {
  const raw = String(input || '').trim().toLowerCase();
  if (!raw || raw === 'auto') return resolveDefaultProfile({nodeId, role});
  if (raw === 'laptop' || raw === 'catchup' || raw === 'laptop-catchup') return 'laptop-catchup';
  if (raw === 'pc247' || raw === 'pc-247' || raw === 'overnight' || raw === 'pc247-overnight') return 'pc247-overnight';
  throw Object.assign(new Error(`Profile lịch không hợp lệ: "${input}". Dùng laptop-catchup hoặc pc247-overnight.`), {status: 400});
}

export function matchesAssignedNode(assignedNode, targetNode) {
  const t = String(targetNode || '').trim().toLowerCase();
  if (!t || t === 'all' || t === '*') return true;
  const a = String(assignedNode || 'laptop-burst').trim().toLowerCase();
  if (a === t) return true;
  if (a === 'hybrid' || a === 'any') return true;
  if (t === 'laptop-burst' && (a === 'laptop' || a === 'local')) return true;
  if (t === 'pc-247-hub' && (a === 'pc-247' || a === 'pc247' || a === 'hub')) return true;
  return false;
}

export function makeSlotReceiptKey(slug, targetDate, slotKind = 'video') {
  return `${String(slug || '').trim()}:${String(targetDate || 'manual').trim()}:${String(slotKind || 'video').trim().toLowerCase()}`;
}

let cachedWinTasks = null;
let cachedWinTasksAt = 0;

export async function probeWindowsScheduledTasks({force = false} = {}) {
  if (process.platform !== 'win32' || process.env.NODE_TEST_CONTEXT || process.env.ABYSS_DISABLE_TASK_PROBE === '1') {
    return {available: false, tasks: {}};
  }
  if (!force && cachedWinTasks && Date.now() - cachedWinTasksAt < 30000) {
    return cachedWinTasks;
  }
  const names = [
    'Abyss Studio Laptop Catch-up',
    'Abyss Studio PC247 Overnight',
    'Abyss Studio Daily Autopilot',
  ];
  const psScript = `
$names = @(${names.map(n => `'${n}'`).join(', ')})
$out = @{}
foreach ($n in $names) {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if ($null -eq $t) {
    $out[$n] = @{ installed = $false }
  } else {
    $info = Get-ScheduledTaskInfo -TaskName $n -ErrorAction SilentlyContinue
    $out[$n] = @{
      installed = $true
      state = [string]$t.State
      lastRun = if ($info -and $info.LastRunTime -and $info.LastRunTime.Year -gt 1999) { $info.LastRunTime.ToString('o') } else { $null }
      nextRun = if ($info -and $info.NextRunTime -and $info.NextRunTime.Year -gt 1999) { $info.NextRunTime.ToString('o') } else { $null }
      lastResult = if ($info) { [int]$info.LastTaskResult } else { $null }
    }
  }
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
  try {
    const {stdout} = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      windowsHide: true,
      timeout: 6000,
    });
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
    cachedWinTasks = {available: true, checked_at: new Date().toISOString(), tasks: parsed};
    cachedWinTasksAt = Date.now();
    return cachedWinTasks;
  } catch (err) {
    return {available: false, error: err.message, tasks: {}};
  }
}

export function createScheduleRunner({
  baseDataRoot = dataRoot,
  baseData = data,
  baseProduction = production,
  channelManager = null,
  autopilot = null,
  symphonyDaemon = null,
  checklists = defaultChecklistStore,
  fleetHub = null,
  gatewayStatusFn = defaultGatewayStatus,
  quickProbeFn = defaultQuickProbe,
  ensureGatewayFn = defaultEnsureGateway,
  telemetryFn = collectLocalTelemetry,
  taskProbeFn = probeWindowsScheduledTasks,
  fetchFn = globalThis.fetch,
  getTokenFn = getOrCreateFleetToken,
  clock = () => new Date(),
  localNodeId = defaultNodeId,
  localRole = defaultRole,
  maxLockAgeMs = 4 * 3600 * 1000,
  onEmit = (type, payload) => { try { studioBus.emit(type, payload); } catch {} },
} = {}) {
  const schedDir = path.join(baseData, 'scheduler');
  const stateFile = path.join(schedDir, 'state.json');
  const historyFile = path.join(schedDir, 'history.jsonl');
  const lockFile = path.join(schedDir, 'gpu-queue.lock');

  const chMgr = channelManager || (baseData === data && baseProduction === production
    ? defaultChannelManager
    : createChannelManager({baseDataRoot, baseData, baseProduction}));

  function readState() {
    const doc = readJSON(stateFile, null);
    if (!doc || typeof doc !== 'object') {
      return {schema: 1, slotReceipts: {}, lastRuns: [], updatedAt: null};
    }
    return {
      schema: 1,
      slotReceipts: doc.slotReceipts && typeof doc.slotReceipts === 'object' ? doc.slotReceipts : {},
      lastRuns: Array.isArray(doc.lastRuns) ? doc.lastRuns : [],
      updatedAt: doc.updatedAt || null,
    };
  }

  function writeState(next) {
    fs.mkdirSync(schedDir, {recursive: true});
    const prunedReceipts = {};
    const cutoffMs = clock().getTime() - 21 * 86400000;
    for (const [k, v] of Object.entries(next.slotReceipts || {})) {
      const ts = Date.parse(v?.at || '');
      if (!Number.isFinite(ts) || ts >= cutoffMs) prunedReceipts[k] = v;
    }
    const payload = {
      schema: 1,
      slotReceipts: prunedReceipts,
      lastRuns: (next.lastRuns || []).slice(0, 25),
      updatedAt: clock().toISOString(),
    };
    atomicWriteJSON(stateFile, payload);
    return payload;
  }

  function appendHistory(entry) {
    try {
      fs.mkdirSync(schedDir, {recursive: true});
      fs.appendFileSync(historyFile, JSON.stringify(entry) + '\n', 'utf8');
    } catch {}
  }

  function inspectGpuLock() {
    if (!fs.existsSync(lockFile)) return {locked: false, stale: false, lock: null};
    const lock = readJSON(lockFile, null);
    if (!lock) return {locked: true, stale: true, lock: null};
    const startedMs = Date.parse(lock.startedAt || '');
    const ageMs = Number.isFinite(startedMs) ? Math.max(0, clock().getTime() - startedMs) : 0;
    const alive = isPidAlive(lock.pid);
    const expired = ageMs > maxLockAgeMs;
    const stale = !alive || expired;
    return {locked: !stale, stale, ageSeconds: Math.round(ageMs / 1000), lock};
  }

  function acquireGpuLock({runId, profile, targetNode, channels = []}) {
    fs.mkdirSync(schedDir, {recursive: true});
    const lockPayload = {
      runId,
      pid: process.pid,
      nodeId: localNodeId,
      targetNode,
      profile,
      channels,
      startedAt: clock().toISOString(),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(lockFile, JSON.stringify(lockPayload, null, 2) + '\n', {encoding: 'utf8', flag: 'wx'});
        onEmit('scheduler.changed', {reason: 'gpu_lock_acquired', runId, profile, node: localNodeId});
        return {acquired: true, lock: lockPayload};
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        const status = inspectGpuLock();
        if (status.stale) {
          try { fs.rmSync(lockFile, {force: true}); } catch {}
          continue;
        }
        return {acquired: false, lock: status.lock, ageSeconds: status.ageSeconds};
      }
    }
    const status = inspectGpuLock();
    return {acquired: false, lock: status.lock, ageSeconds: status.ageSeconds};
  }

  function releaseGpuLock(runId) {
    try {
      const current = readJSON(lockFile, null);
      if (!current || !runId || current.runId === runId || current.pid === process.pid) {
        fs.rmSync(lockFile, {force: true});
        onEmit('scheduler.changed', {reason: 'gpu_lock_released', runId, node: localNodeId});
      }
    } catch {}
  }

  function evaluateChannelItem(ch, {today, profileSpec, targetNode, explicitChannels, state, allChecklists, force}) {
    const slug = ch.slug || ch.id;
    const assignedNode = ch.assignedNode || 'laptop-burst';
    const explicit = Array.isArray(explicitChannels) && explicitChannels.length > 0;
    const explicitlyRequested = explicit && explicitChannels.includes(slug);
    const nodeMatched = explicitlyRequested || matchesAssignedNode(assignedNode, targetNode);

    const sched = ch.scheduleSummary || {enabled: false};
    const readiness = ch.readiness || {code: 'in_progress', label: 'Đang sản xuất', postingReady: false};
    const activeLists = (allChecklists || []).filter(c => c.channel === slug && c.status !== 'completed');
    const waitingHitlList = activeLists.find(c => (c.items || []).some(i => i.status === 'waiting_hitl') || c.status === 'waiting_hitl');
    const resumableList = activeLists.find(c => {
      const gate1 = (c.items || []).find(i => i.id === 'gate1_brief_approval');
      const next = checklists?.nextReadyItem ? checklists.nextReadyItem(c) : null;
      return gate1?.status === 'passed' && next && next.kind !== 'hitl_gate';
    });

    const targetDate = sched.nextDate || today;
    const slotKind = sched.nextKind || 'video';
    const slotLabel = sched.nextSlotLabel || (sched.enabled ? '1 Video' : 'Chạy thủ công');
    const receiptKey = makeSlotReceiptKey(slug, targetDate, slotKind);
    const prevReceipt = state.slotReceipts?.[receiptKey] || null;
    const prepareDue = Boolean(
      sched.enabled && (
        sched.dueToday
        || sched.dueTomorrow
        || (profileSpec.includeLeadDays && sched.prepareByDate && sched.prepareByDate <= today)
      ),
    );

    let action = 'skip_not_due';
    let eligible = false;
    let priority = 10;
    let reason = 'Chưa đến ngày chuẩn bị theo lịch đăng.';

    if (!nodeMatched) {
      action = 'other_node';
      reason = `Kênh do máy ${assignedNode} phụ trách (khác ${targetNode}).`;
    } else if (!sched.enabled && !explicitlyRequested) {
      action = 'skip_paused';
      reason = sched.cadenceType === 'manual'
        ? 'Kênh đang ở chế độ Đăng tay linh hoạt.'
        : 'Lịch tự động đang tạm dừng (chờ kích hoạt).';
    } else if (readiness.code === 'ready_to_post' && !force) {
      action = 'skip_ready';
      reason = `Gói đăng tay (${readiness.postingEpisode || ch.cp?.episode || 'hiện hành'}) đã sẵn sàng — bỏ qua để tránh dựng trùng.`;
    } else if (readiness.code === 'ready_review' && !force) {
      action = 'awaiting_review';
      reason = `Đã có bản xem trên Phòng duyệt (${ch.cp?.episode || '—'}) — chờ chủ kênh duyệt Gate 2.`;
    } else if (waitingHitlList && !force) {
      action = 'awaiting_hitl';
      reason = `Tập ${waitingHitlList.episode} đang dừng 0 CPU ở cổng duyệt HITL — chờ bạn duyệt trong Hộp thư.`;
    } else if (resumableList && (prepareDue || explicitlyRequested)) {
      action = 'resume_checkpoint';
      eligible = true;
      priority = sched.dueToday ? 100 : (sched.dueTomorrow ? 85 : 75);
      reason = `Tập ${resumableList.episode} đã qua Gate 1 và còn bước dang dở — nối tiếp từ checkpoint (không lặp bước cũ).`;
    } else if (prevReceipt && prevReceipt.day === today && ['prepared', 'resumed', 'completed'].includes(prevReceipt.outcome) && !force) {
      action = 'skip_already_checked';
      reason = `Suất ${targetDate} (${slotLabel}) đã được xử lý trong hôm nay lúc ${new Date(prevReceipt.at).toLocaleTimeString('vi-VN')} — chống trùng lặp.`;
    } else if (prepareDue || explicitlyRequested) {
      action = 'prepare_due';
      eligible = true;
      priority = sched.dueToday ? 95 : (sched.dueTomorrow ? 80 : 70);
      reason = sched.dueToday
        ? `Đến lịch đăng HÔM NAY (${slotLabel}${sched.publishTimeVn ? ' · ' + sched.publishTimeVn : ''}) nhưng chưa có gói sẵn sàng.`
        : sched.dueTomorrow
          ? `Chuẩn bị trước 1 ngày cho suất NGÀY MAI (${slotLabel}${sched.publishTimeVn ? ' · ' + sched.publishTimeVn : ''}).`
          : explicitlyRequested
            ? 'Được chỉ định chạy thủ công từ CLI / Control Room.'
            : `Đã tới hạn chuẩn bị (${sched.prepareByDate}) cho suất ${targetDate}.`;
    }

    return {
      slug,
      id: ch.id,
      title: ch.title,
      localName: ch.localName,
      youtubeId: ch.yt || null,
      youtubeHandle: ch.youtubeHandle || '',
      youtubeAuthorized: Boolean(ch.authorized),
      assignedNode,
      nodeMatched,
      episode: ch.cp?.episode || '—',
      readiness: readiness.code,
      readinessLabel: readiness.label,
      scheduleEnabled: Boolean(sched.enabled),
      cadenceLabel: sched.cadenceLabel || 'Đăng tay linh hoạt',
      dueToday: Boolean(sched.dueToday),
      dueTomorrow: Boolean(sched.dueTomorrow),
      nextDate: sched.nextDate || null,
      nextShortDate: sched.nextShortDate || null,
      prepareByDate: sched.prepareByDate || null,
      slotLabel,
      slotKind,
      publishTimeVn: sched.publishTimeVn || null,
      receiptKey,
      lastReceipt: prevReceipt,
      resumableEpisode: resumableList?.episode || null,
      waitingHitlEpisode: waitingHitlList?.episode || null,
      action,
      eligible,
      priority,
      reason,
    };
  }

  async function evaluateSchedulePlan({
    node = null,
    profile = null,
    channels = null,
    force = false,
    includeMuse = false,
    includeTelemetry = false,
  } = {}) {
    const profileId = normalizeProfileName(profile, {nodeId: localNodeId, role: localRole});
    const profileSpec = SCHEDULER_PROFILES[profileId];
    const knownNodes = new Set(['laptop-burst', 'pc-247-hub', 'hybrid', 'any', 'all']);
    const localLower = String(localNodeId || '').trim().toLowerCase();
    const targetNode = String(
      node || (profile ? profileSpec.defaultNode : (knownNodes.has(localLower) ? localLower : profileSpec.defaultNode))
    ).trim().toLowerCase();
    const today = vnToday(clock);
    const state = readState();
    const resolved = chMgr.resolveAllChannels({includeArchived: false});
    const activeChannels = resolved.active.filter(c => c.slug);
    const allChecklists = checklists?.list ? checklists.list() : [];
    const explicitChannels = Array.isArray(channels) && channels.length
      ? channels.map(s => String(s || '').trim()).filter(Boolean)
      : null;

    const items = activeChannels.map(ch => evaluateChannelItem(ch, {
      today,
      profileSpec,
      targetNode,
      explicitChannels,
      state,
      allChecklists,
      force,
    }));

    const queue = items
      .filter(it => it.eligible)
      .sort((a, b) => (b.priority - a.priority) || a.slug.localeCompare(b.slug));

    const muse = includeMuse
      ? await quickProbeFn().catch(err => ({running: false, error: err.message}))
      : null;
    const gpuTelemetry = includeTelemetry
      ? await telemetryFn().catch(() => ({gpu: {source: 'unavailable', auto_drain: false}}))
      : null;

    return {
      ok: true,
      at: clock().toISOString(),
      today,
      localNode: localNodeId,
      localRole,
      profile: profileId,
      profileSpec,
      targetNode,
      gpuLock: inspectGpuLock(),
      muse,
      telemetry: gpuTelemetry,
      summary: {
        totalActive: items.length,
        matchedNode: items.filter(i => i.nodeMatched).length,
        eligibleCount: queue.length,
        readyToPostCount: items.filter(i => i.action === 'skip_ready').length,
        awaitingReviewCount: items.filter(i => i.action === 'awaiting_review').length,
        awaitingHitlCount: items.filter(i => i.action === 'awaiting_hitl').length,
        alreadyCheckedCount: items.filter(i => i.action === 'skip_already_checked').length,
        otherNodeCount: items.filter(i => i.action === 'other_node').length,
      },
      queue,
      items,
    };
  }

  async function runScheduledQueue({
    node = null,
    profile = null,
    channels = null,
    execute = null,
    dryRun = false,
    offline = false,
    wakeMuse = null,
    syncYoutube = null,
    force = false,
    mode = 'prepare',
    episode = null,
  } = {}) {
    const profileId = normalizeProfileName(profile, {nodeId: localNodeId, role: localRole});
    const profileSpec = SCHEDULER_PROFILES[profileId];
    const shouldExecute = execute === null || execute === undefined ? Boolean(profileSpec.defaultExecute) : Boolean(execute);
    const shouldWakeMuse = wakeMuse === null || wakeMuse === undefined ? Boolean(profileSpec.defaultWakeMuse) : Boolean(wakeMuse);
    const shouldSyncYoutube = syncYoutube === null || syncYoutube === undefined ? Boolean(profileSpec.defaultSyncYoutube) : Boolean(syncYoutube);
    const runId = `sched-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const startedAt = clock().toISOString();

    // 1. Optional YouTube OAuth real-name / metadata refresh before planning (non-fatal)
    let youtubeSyncResult = null;
    if (!dryRun && shouldSyncYoutube && !offline && typeof chMgr.syncYoutubeNames === 'function') {
      try {
        youtubeSyncResult = await chMgr.syncYoutubeNames({
          channel: Array.isArray(channels) && channels.length === 1 ? channels[0] : null,
          liveApi: true,
        });
      } catch (err) {
        youtubeSyncResult = {ok: false, error: err.message};
      }
    }

    // 2. Evaluate deterministic plan
    const plan = await evaluateSchedulePlan({
      node,
      profile: profileId,
      channels,
      force,
      includeMuse: true,
      includeTelemetry: true,
    });

    // 3. Dry-run returns full actionable plan without mutating locks or state
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        runId,
        startedAt,
        finishedAt: clock().toISOString(),
        profile: profileId,
        targetNode: plan.targetNode,
        executePlanned: shouldExecute,
        plan,
      };
    }

    // 4. Thermal auto-drain guard (>= 85C GPU)
    if (plan.telemetry?.gpu?.auto_drain) {
      const report = {
        ok: true,
        status: 'thermal_drained',
        runId,
        startedAt,
        finishedAt: clock().toISOString(),
        profile: profileId,
        targetNode: plan.targetNode,
        reason: `GPU đang ${plan.telemetry.gpu.temp_c ?? '?'}°C (>= ngưỡng xả nhiệt) — tạm hoãn chạy hàng đợi GPU.`,
        youtubeSync: youtubeSyncResult,
        plan,
        results: [],
      };
      appendHistory(report);
      return report;
    }

    // 5. Nothing due/eligible on this machine -> zero wasted CPU/GPU!
    if (plan.queue.length === 0) {
      const state = readState();
      const report = {
        ok: true,
        status: 'up_to_date',
        runId,
        startedAt,
        finishedAt: clock().toISOString(),
        profile: profileId,
        targetNode: plan.targetNode,
        execute: shouldExecute,
        wakeMuse: {attempted: false, running: Boolean(plan.muse?.running)},
        youtubeSync: youtubeSyncResult,
        processedCount: 0,
        results: [],
        summary: plan.summary,
      };
      state.lastRuns.unshift({
        runId,
        at: report.finishedAt,
        profile: profileId,
        targetNode: plan.targetNode,
        status: report.status,
        processedCount: 0,
        channels: [],
      });
      writeState(state);
      appendHistory(report);
      onEmit('scheduler.changed', {reason: 'run_finished', runId, status: report.status, profile: profileId});
      return report;
    }

    // 6. Wake wireproxy (:18619) + Muse Gateway (:18610) automatically when channels need work!
    let museWake = {attempted: false, woke: false, running: Boolean(plan.muse?.running), readyForGeneration: false, vpnActive: Boolean(plan.muse?.vpn?.active)};
    if (shouldWakeMuse && !offline) {
      if (!plan.muse?.running) {
        museWake.attempted = true;
        try {
          museWake.woke = Boolean(await ensureGatewayFn({force: true}));
        } catch (err) {
          museWake.error = err.message;
        }
      }
      try {
        const gw = await gatewayStatusFn();
        museWake.running = Boolean(gw?.running);
        museWake.readyForGeneration = Boolean(gw?.ready_for_generation);
        museWake.vpnActive = Boolean(gw?.vpn?.active);
        museWake.vpnCountry = gw?.vpn?.country_code || null;
        museWake.accountCount = gw?.account_count ?? 0;
      } catch (err) {
        museWake.statusError = err.message;
      }
    }

    // 7. Acquire Single-GPU Serialized Queue Lock (strictly 1 GPU job at a time per PC!)
    const lockRes = acquireGpuLock({
      runId,
      profile: profileId,
      targetNode: plan.targetNode,
      channels: plan.queue.map(q => q.slug),
    });
    if (!lockRes.acquired) {
      const report = {
        ok: false,
        busy: true,
        status: 'gpu_queue_busy',
        runId,
        startedAt,
        finishedAt: clock().toISOString(),
        profile: profileId,
        targetNode: plan.targetNode,
        reason: `Hàng đợi 1 GPU đang bận bởi tiến trình PID ${lockRes.lock?.pid || '?'} (${lockRes.lock?.profile || 'unknown'}, chạy ${lockRes.ageSeconds ?? 0}s). Bỏ qua lượt này để tránh xung đột GPU.`,
        activeLock: lockRes.lock,
        queuedChannels: plan.queue.map(q => q.slug),
      };
      appendHistory(report);
      return report;
    }

    // 8. Execute queued channels strictly sequentially under Single-GPU lock
    const results = [];
    const state = readState();
    try {
      for (const item of plan.queue) {
        const stepStarted = clock().toISOString();
        const chOut = {
          slug: item.slug,
          title: item.title,
          action: item.action,
          slotLabel: item.slotLabel,
          targetDate: item.nextDate || plan.today,
          receiptKey: item.receiptKey,
          startedAt: stepStarted,
          outcome: 'prepared',
          symphony: null,
          autopilot: null,
          error: null,
        };

        try {
          // A. Resume Gate-1-approved checkpoint via Symphony Daemon (if requested or resumable)
          if ((item.action === 'resume_checkpoint' || mode === 'step') && symphonyDaemon) {
            const targetEp = episode || item.resumableEpisode || item.episode;
            if (targetEp && targetEp !== '—') {
              try {
                const stepped = await symphonyDaemon.stepEpisode({
                  channel: item.slug,
                  episode: targetEp,
                  dryRun: !shouldExecute,
                });
                chOut.symphony = {
                  episode: targetEp,
                  status: stepped.status,
                  itemId: stepped.item_id || stepped.item?.id || null,
                  approvalId: stepped.approval_id || null,
                };
                if (stepped.status === 'waiting_hitl') chOut.outcome = 'waiting_hitl';
                else if (stepped.status === 'dry_run') chOut.outcome = 'planned_step';
                else chOut.outcome = 'resumed';
              } catch (err) {
                if (mode === 'step') throw err;
                chOut.symphony = {episode: targetEp, skipped: true, reason: err.message};
              }
            }
          }

          // B. Run channel autopilot cycle (Radar + Growth + AutoDream + Gate 1 draft) unless step-only
          if (mode !== 'step' && autopilot && typeof autopilot.runAutopilotCycle === 'function') {
            const cyc = await autopilot.runAutopilotCycle({
              channels: [item.slug],
              offline,
              executeApproved: shouldExecute,
            });
            const per = cyc?.per_channel?.[item.slug] || null;
            chOut.autopilot = {
              ok: Boolean(cyc?.ok),
              proposalLaunched: per?.proposal_launched || null,
              overnightStep: per?.overnight_step || null,
              optimizations: per?.optimizations ?? 0,
            };
            if (!chOut.symphony) {
              chOut.outcome = per?.overnight_step ? 'resumed' : 'prepared';
            }
          }
        } catch (err) {
          chOut.outcome = 'error';
          chOut.error = err.message;
        }

        chOut.finishedAt = clock().toISOString();
        results.push(chOut);

        // Save idempotency slot receipt so re-running catch-up on reboot doesn't duplicate work
        if (chOut.outcome !== 'error') {
          state.slotReceipts[item.receiptKey] = {
            slug: item.slug,
            day: plan.today,
            targetDate: chOut.targetDate,
            slotLabel: item.slotLabel,
            outcome: chOut.outcome,
            runId,
            profile: profileId,
            nodeId: localNodeId,
            at: chOut.finishedAt,
          };
        }
      }

      const failedCount = results.filter(r => r.outcome === 'error').length;
      const report = {
        ok: failedCount === 0,
        status: failedCount === 0 ? 'completed' : 'partial_error',
        runId,
        startedAt,
        finishedAt: clock().toISOString(),
        profile: profileId,
        targetNode: plan.targetNode,
        execute: shouldExecute,
        offline,
        wakeMuse: museWake,
        youtubeSync: youtubeSyncResult,
        processedCount: results.length,
        failedCount,
        results,
        summary: plan.summary,
      };
      state.lastRuns.unshift({
        runId,
        at: report.finishedAt,
        profile: profileId,
        targetNode: plan.targetNode,
        status: report.status,
        processedCount: results.length,
        failedCount,
        channels: results.map(r => ({slug: r.slug, outcome: r.outcome, slotLabel: r.slotLabel})),
      });
      writeState(state);
      appendHistory(report);
      onEmit('scheduler.changed', {reason: 'run_finished', runId, status: report.status, profile: profileId, processedCount: results.length});
      return report;
    } finally {
      releaseGpuLock(runId);
    }
  }

  async function dispatchRun({
    channel = null,
    channels = null,
    targetNode = null,
    profile = null,
    mode = 'prepare',
    episode = null,
    execute = null,
    dryRun = false,
    offline = false,
    wakeMuse = null,
    syncYoutube = null,
    force = false,
    hubUrl = null,
    token = null,
  } = {}) {
    const channelList = Array.isArray(channels) && channels.length
      ? channels
      : (channel ? [channel] : null);

    // Infer target node if single channel was specified without explicit --node
    let resolvedTarget = String(targetNode || '').trim().toLowerCase();
    if (!resolvedTarget && channelList && channelList.length === 1) {
      const cat = chMgr.resolveAllChannels({includeArchived: false});
      const found = cat.active.find(c => c.slug === channelList[0] || c.id === channelList[0]);
      if (found?.assignedNode && found.assignedNode !== 'hybrid' && found.assignedNode !== 'any') {
        resolvedTarget = found.assignedNode.toLowerCase();
      }
    }

    const isLocalTarget = !resolvedTarget
      || resolvedTarget === 'local'
      || resolvedTarget === 'all'
      || resolvedTarget === String(localNodeId || '').toLowerCase()
      || (resolvedTarget === 'laptop-burst' && !String(localNodeId || '').toLowerCase().includes('pc-247') && localRole !== 'hybrid' && localRole !== 'hub');

    if (isLocalTarget) {
      const out = await runScheduledQueue({
        node: resolvedTarget === 'local' ? localNodeId : (resolvedTarget || null),
        profile,
        channels: channelList,
        execute,
        dryRun,
        offline,
        wakeMuse,
        syncYoutube,
        force,
        mode,
        episode,
      });
      return {...out, dispatched: 'local', localNode: localNodeId};
    }

    // Remote node dispatch via Tailscale Fleet Work-Stealing Lease Queue!
    const effectiveSlug = channelList?.[0] || 'studio-fleet';
    const jobKind = mode === 'step' ? 'symphony_step' : (mode === 'autopilot' ? 'autopilot_cycle' : 'schedule_prepare');
    const remoteProfile = profile || (resolvedTarget.includes('pc-247') ? 'pc247-overnight' : 'laptop-catchup');
    const jobInput = {
      channel: effectiveSlug,
      episode: episode || '',
      kind: jobKind,
      capabilities: [`node:${resolvedTarget}`],
      priority: 85,
      actor: `scheduler:${localNodeId}`,
      payload: {
        channels: channelList,
        profile: remoteProfile,
        mode,
        episode: episode || '',
        execute: execute === null || execute === undefined ? true : Boolean(execute),
        dryRun: Boolean(dryRun),
        offline: Boolean(offline),
        wakeMuse: wakeMuse !== false,
        syncYoutube: syncYoutube !== false,
        force: Boolean(force),
        requestedBy: localNodeId,
        targetNode: resolvedTarget,
      },
    };

    // Prefer remote Tailscale Hub when caller passes hubUrl or ABYSS_HUB_URL or targets pc-247-hub from a standalone/worker Laptop
    const remoteHubUrl = String(
      hubUrl
      || process.env.ABYSS_HUB_URL
      || (resolvedTarget === 'pc-247-hub' && localRole !== 'hybrid' && localRole !== 'hub' ? PC247_DEFAULT_HUB_URL : ''),
    ).replace(/\/+$/, '');

    if (remoteHubUrl && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(remoteHubUrl)) {
      const authTok = token || process.env.ABYSS_FLEET_TOKEN || (() => {
        try {
          const saved = path.join(process.env.LOCALAPPDATA || '', 'AbyssStudio', 'Fleet', 'pc247-hub-token.json');
          if (fs.existsSync(saved)) {
            const parsed = readJSON(saved, null);
            if (parsed?.token) return parsed.token;
          }
        } catch {}
        return getTokenFn();
      })();

      const res = await fetchFn(`${remoteHubUrl}/api/fleet/jobs/enqueue`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + authTok,
        },
        body: JSON.stringify(jobInput),
        signal: AbortSignal.timeout(10000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw Object.assign(new Error(`Không xếp được việc lên Hub ${remoteHubUrl} (HTTP ${res.status}): ${body.error || 'Lỗi xác thực/kết nối'}`), {status: res.status});
      }
      return {
        ok: true,
        dispatched: 'fleet_remote_hub',
        hubUrl: remoteHubUrl,
        targetNode: resolvedTarget,
        job: body.job || body,
      };
    }

    if (fleetHub && typeof fleetHub.enqueueJob === 'function') {
      const enqueued = await fleetHub.enqueueJob(jobInput);
      return {
        ok: true,
        dispatched: 'fleet_local_hub',
        targetNode: resolvedTarget,
        job: enqueued.job || enqueued,
      };
    }

    throw Object.assign(new Error(`Không có Fleet Hub để điều phối sang node "${resolvedTarget}". Truyền --hub http://100.65.133.58:4320.`), {status: 503});
  }

  async function getStatus({node = null, profile = null, forceTasks = false} = {}) {
    const defaultProf = normalizeProfileName(profile, {nodeId: localNodeId, role: localRole});
    const [plan, laptopPlan, pc247Plan, winTasks] = await Promise.all([
      evaluateSchedulePlan({node, profile: defaultProf, includeMuse: true, includeTelemetry: true}),
      evaluateSchedulePlan({node: 'laptop-burst', profile: 'laptop-catchup'}),
      evaluateSchedulePlan({node: 'pc-247-hub', profile: 'pc247-overnight'}),
      taskProbeFn({force: forceTasks}).catch(() => ({available: false, tasks: {}})),
    ]);
    const state = readState();
    return {
      ok: true,
      at: clock().toISOString(),
      today: plan.today,
      localNode: localNodeId,
      localRole,
      activeProfile: defaultProf,
      profiles: SCHEDULER_PROFILES,
      gpuLock: plan.gpuLock,
      muse: plan.muse,
      telemetry: plan.telemetry,
      windowsTasks: winTasks,
      plan,
      machines: {
        'laptop-burst': {
          nodeId: 'laptop-burst',
          profile: SCHEDULER_PROFILES['laptop-catchup'],
          summary: laptopPlan.summary,
          queue: laptopPlan.queue,
          items: laptopPlan.items.filter(i => i.nodeMatched),
        },
        'pc-247-hub': {
          nodeId: 'pc-247-hub',
          profile: SCHEDULER_PROFILES['pc247-overnight'],
          summary: pc247Plan.summary,
          queue: pc247Plan.queue,
          items: pc247Plan.items.filter(i => i.nodeMatched),
        },
      },
      lastRuns: state.lastRuns.slice(0, 10),
      cliExamples: [
        'abyss status',
        'abyss channel sync',
        'abyss schedule check',
        'abyss run robolox --node pc-247-hub',
        'abyss run --all-due --profile laptop-catchup',
      ],
    };
  }

  return {
    profiles: SCHEDULER_PROFILES,
    inspectGpuLock,
    acquireGpuLock,
    releaseGpuLock,
    evaluateSchedulePlan,
    runScheduledQueue,
    dispatchRun,
    getStatus,
    readState,
  };
}

export const scheduleRunner = createScheduleRunner();
