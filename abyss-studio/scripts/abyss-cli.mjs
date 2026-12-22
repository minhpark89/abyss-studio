#!/usr/bin/env node
/* Unified Abyss Studio CLI (Đợt 2) — Cross-machine channel, schedule, and 2-PC Fleet runner.
 * Usage:
 *   abyss status [--hub <url>] [--json]
 *   abyss channel list | add <name> | archive <slug> | restore <slug> | delete <slug> | sync [slug]
 *   abyss schedule list | set <slug> ... | check [--node <id>] [--profile laptop-catchup|pc247-overnight]
 *   abyss run [<slug> | --all-due] [--node <id>] [--profile <p>] [--execute] [--dry-run] [--offline]
 *   abyss scheduler status | install --profile laptop-catchup|pc247-overnight [--time 01:00] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {codeRoot, dataRoot, data, production, nodeId, role} from '../lib/config.js';
import {channelManager as defaultChannelManager} from '../lib/channel-manager.js';
import {createFleetHub} from '../lib/fleet-hub.js';
import {createNicheRadar} from '../lib/niche-radar.js';
import {createSymphonyDaemon} from '../lib/symphony-daemon.js';
import {createChannelAutopilot} from '../lib/channel-autopilot.js';
import {createScheduleRunner, SCHEDULER_PROFILES, PC247_DEFAULT_HUB_URL} from '../lib/schedule-runner.js';

const execFileAsync = promisify(execFile);

const VALUE_FLAGS = new Set([
  'node', 'profile', 'hub', 'token', 'template', 'slug', 'prefix', 'yt', 'handle',
  'niche', 'color', 'cadence', 'interval', 'time', 'backup-time', 'start', 'anchor',
  'day-a', 'day-b', 'lead', 'note', 'reason', 'mode', 'episode', 'days', 'market', 'language',
]);

export function parseCliArgs(argv = []) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const raw = String(argv[i] ?? '');
    if (raw === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq > 2) {
        flags[raw.slice(2, eq)] = raw.slice(eq + 1);
      } else {
        const key = raw.slice(2);
        if (VALUE_FLAGS.has(key) && i + 1 < argv.length && !String(argv[i + 1]).startsWith('--')) {
          flags[key] = String(argv[++i]);
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (raw === '-h') {
      flags.help = true;
      continue;
    }
    positionals.push(raw);
  }
  return {positionals, flags};
}

function pad(str, width) {
  const s = String(str ?? '');
  return s.length >= width ? s.slice(0, Math.max(1, width - 1)) + '…' : s + ' '.repeat(width - s.length);
}

function formatTable(headers, rows) {
  const widths = headers.map((h, idx) => {
    let max = String(h).length;
    for (const r of rows) max = Math.max(max, String(r[idx] ?? '').length);
    return Math.min(max + 2, idx === headers.length - 1 ? 46 : 28);
  });
  const line = cols => cols.map((c, idx) => pad(c, widths[idx])).join(' ').trimEnd();
  return [
    line(headers),
    widths.map(w => '-'.repeat(Math.max(3, w - 1))).join('  '),
    ...rows.map(line),
  ].join('\n');
}

export function buildHelpText() {
  return [
    'Abyss Studio Unified CLI (v1.5 · 2-Machine Fleet & Schedule)',
    '',
    'CÁCH DÙNG:',
    '  abyss status [--node <id>] [--profile <p>] [--hub <url>] [--json]',
    '  abyss channel list [--all] [--node <id>] [--json]',
    '  abyss channel add "<Tên kênh>" [--template doc-25d|weather-25d|roblox-3d|pip-plunk|drama-action|custom]',
    '                                 [--slug <slug>] [--prefix <PX>] [--yt <UC...|url>] [--handle @...]',
    '                                 [--node laptop-burst|pc-247-hub] [--cadence ...] [--time HH:MM] [--start YYYY-MM-DD]',
    '  abyss channel archive <slug> [--reason "<lý do>"]',
    '  abyss channel restore <slug>',
    '  abyss channel delete <slug> [--reason "<lý do>"]   (An toàn: KHÔNG xóa tệp production/)',
    '  abyss channel sync [slug] [--offline]              (Đồng bộ tên kênh thật & @handle từ YouTube OAuth)',
    '',
    '  abyss schedule list [--node <id>] [--days 7] [--json]',
    '  abyss schedule set <slug> [--cadence daily|every_2_days|alternating_shorts_long|weekly|custom|manual]',
    '                            [--interval N] [--node laptop-burst|pc-247-hub|hybrid|any] [--time HH:MM]',
    '                            [--start YYYY-MM-DD] [--anchor YYYY-MM-DD] [--day-a "3 Shorts"] [--day-b "1 Long"]',
    '                            [--lead N] [--enable|--disable] [--note "..."]',
    '  abyss schedule check [--node <id>] [--profile laptop-catchup|pc247-overnight] [--force] [--json]',
    '',
    '  abyss run <slug|--all-due> [--node <id>] [--profile laptop-catchup|pc247-overnight]',
    '                             [--mode prepare|autopilot|step] [--episode <EP>] [--execute] [--dry-run]',
    '                             [--offline] [--no-wake-muse] [--no-sync-yt] [--force] [--hub <url>] [--json]',
    '',
    '  abyss scheduler status [--json]',
    '  abyss scheduler install --profile laptop-catchup|pc247-overnight [--time 01:00] [--backup-time 08:15] [--dry-run] [--uninstall]',
    '',
    'VÍ DỤ NHANH:',
    '  abyss status',
    '  abyss channel sync',
    '  abyss schedule check --profile laptop-catchup',
    '  abyss run --all-due --profile laptop-catchup --dry-run',
    '  abyss run robolox --node pc-247-hub --hub http://100.65.133.58:4320',
  ].join('\n');
}

function actionBadge(action) {
  const map = {
    prepare_due: 'CẦN CHUẨN BỊ',
    resume_checkpoint: 'NỐI TIẾP CP',
    skip_ready: 'SẴN SÀNG ĐĂNG',
    awaiting_review: 'CHỜ DUYỆT G2',
    awaiting_hitl: 'CHỜ DUYỆT HITL',
    skip_already_checked: 'ĐÃ CHECK HÔM NAY',
    skip_not_due: 'CHƯA TỚI LỊCH',
    skip_paused: 'TẠM DỪNG',
    other_node: 'MÁY KHÁC',
  };
  return map[action] || action;
}

export async function runCli(argv = process.argv.slice(2), deps = {}) {
  const stdout = deps.stdout || (text => process.stdout.write(text + '\n'));
  const stderr = deps.stderr || (text => process.stderr.write(text + '\n'));
  const {positionals, flags} = parseCliArgs(argv);
  const jsonMode = Boolean(flags.json);
  const cmd = String(positionals[0] || 'help').toLowerCase();
  const sub = String(positionals[1] || '').toLowerCase();

  if (flags.help || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    stdout(buildHelpText());
    return {ok: true, code: 0};
  }

  let localHub = deps.fleetHub || null;
  let ownedHub = false;
  const ensureRuntime = () => {
    if (!localHub) {
      localHub = createFleetHub();
      ownedHub = true;
    }
    const chMgr = deps.channelManager || defaultChannelManager;
    const radar = deps.radar || createNicheRadar({fleetHub: localHub});
    const symphony = deps.symphonyDaemon || createSymphonyDaemon({fleetHub: localHub});
    const autopilot = deps.autopilot || createChannelAutopilot({radar, fleetHub: localHub, symphonyDaemon: symphony, manager: chMgr});
    const runner = deps.scheduleRunner || createScheduleRunner({
      fleetHub: localHub,
      autopilot,
      symphonyDaemon: symphony,
      channelManager: chMgr,
    });
    return {chMgr, fleetHub: localHub, radar, symphony, autopilot, runner};
  };

  const emit = (dataObj, humanText) => {
    if (jsonMode) stdout(JSON.stringify(dataObj, null, 2));
    else stdout(humanText);
    return {ok: true, code: 0, data: dataObj};
  };

  try {
    // 1. abyss status
    if (cmd === 'status') {
      const {chMgr, fleetHub: hub, runner} = ensureRuntime();
      const [status, fleetOverview] = await Promise.all([
        runner.getStatus({node: flags.node || null, profile: flags.profile || null}),
        hub.overview({refreshSelf: false}).catch(() => ({nodes: [], approvals: []})),
      ]);
      const catalog = chMgr.getCatalogSnapshot();
      let remoteProbe = null;
      const remoteUrl = flags.hub || (status.localNode !== 'pc-247-hub' && process.env.ABYSS_HUB_URL ? process.env.ABYSS_HUB_URL : null);
      if (remoteUrl && !process.env.NODE_TEST_CONTEXT) {
        try {
          const r = await fetch(String(remoteUrl).replace(/\/+$/, '') + '/api/studio/runtime', {signal: AbortSignal.timeout(2500)});
          remoteProbe = {url: remoteUrl, reachable: r.ok, httpStatus: r.status};
        } catch (err) {
          remoteProbe = {url: remoteUrl, reachable: false, error: err.message};
        }
      }
      const payload = {
        ok: true,
        at: status.at,
        today: status.today,
        node: status.localNode,
        role: status.localRole,
        activeProfile: status.activeProfile,
        gpuLock: status.gpuLock,
        muse: status.muse,
        telemetry: status.telemetry,
        windowsTasks: status.windowsTasks,
        remoteHub: remoteProbe,
        fleetNodes: (fleetOverview.nodes || []).map(n => ({
          node_id: n.node_id, role: n.role, online: n.online, tailscale_ip: n.tailscale_ip,
          gpu_temp_c: n.gpu?.temp_c ?? null, disk_free_gb: n.disk_free_gb,
        })),
        pendingApprovals: (fleetOverview.approvals || []).filter(a => a.status === 'pending').length,
        channels: catalog.channels.length,
        archivedChannels: catalog.archived.length,
        unboundYoutube: catalog.unboundYoutube.length,
        plan: status.plan,
      };
      const lines = [
        `=== Abyss Studio Status (${status.today} · Node: ${status.localNode} [${status.localRole}] · Profile: ${status.activeProfile}) ===`,
        `Muse Gateway : ${status.muse?.running ? 'Đang chạy (:18610)' : 'Chưa bật (sẽ tự đánh thức khi chạy)'}${status.muse?.vpn?.active ? ` · VPN ${status.muse.vpn.country_code || 'ON'} (${status.muse.vpn.city || ''})` : ''}`,
        `Single-GPU   : ${status.gpuLock?.locked ? `ĐANG KHÓA (PID ${status.gpuLock.lock?.pid} · ${status.gpuLock.lock?.profile})` : 'Rảnh (sẵn sàng hàng đợi 1 GPU)'}${status.telemetry?.gpu?.name ? ` · ${status.telemetry.gpu.name} (${status.telemetry.gpu.temp_c ?? '—'}°C)` : ''}`,
        `Kênh & Duyệt : ${catalog.channels.length} kênh đang chạy (${catalog.archived.length} lưu trữ) · ${payload.pendingApprovals} mục chờ duyệt HITL${catalog.unboundYoutube.length ? ` · ${catalog.unboundYoutube.length} kênh YT mới chưa gắn!` : ''}`,
        remoteProbe ? `Hub từ xa    : ${remoteProbe.url} -> ${remoteProbe.reachable ? 'ONLINE' : 'OFFLINE (' + (remoteProbe.error || remoteProbe.httpStatus) + ')'}` : '',
        '',
        formatTable(
          ['Kênh (Tên YT thật)', 'Slug', 'Máy', 'Suất kế tiếp', 'Sẵn sàng', 'Hành động Đợt 2'],
          status.plan.items.map(it => [
            it.title,
            it.slug,
            it.assignedNode,
            it.nextDate ? `${it.nextShortDate || it.nextDate} ${it.slotLabel}` : 'Tạm dừng/Tay',
            it.readinessLabel,
            actionBadge(it.action),
          ]),
        ),
      ].filter(Boolean).join('\n');
      return emit(payload, lines);
    }

    // 2. abyss channel ...
    if (cmd === 'channel' || cmd === 'ch') {
      const chMgr = deps.channelManager || defaultChannelManager;
      if (!sub || sub === 'list' || sub === 'ls') {
        const snap = chMgr.getCatalogSnapshot();
        const includeAll = Boolean(flags.all);
        let list = includeAll ? [...snap.channels, ...snap.archived] : snap.channels;
        if (flags.node) {
          const want = String(flags.node).toLowerCase();
          list = list.filter(c => String(c.assignedNode || '').toLowerCase() === want);
        }
        const rows = list.map(c => [
          c.title,
          c.slug || c.id,
          c.assignedNode || 'laptop-burst',
          c.yt ? `${c.youtubeHandle || c.yt.slice(0, 12)} (${c.authorized ? 'OAuth' : 'Chưa OAuth'})` : 'Chưa gắn',
          c.archived ? 'LƯU TRỮ' : (c.scheduleSummary?.cadenceLabel || 'Đăng tay'),
          c.cp?.episode || '—',
        ]);
        const text = [
          `Danh sách kênh Abyss Studio (${list.length} kênh${snap.unboundYoutube.length ? ` · ${snap.unboundYoutube.length} kênh YT chưa gắn` : ''}):`,
          formatTable(['Tên hiển thị', 'Slug', 'Máy', 'YouTube', 'Nhịp đăng', 'Tập'], rows),
        ].join('\n');
        return emit({ok: true, channels: list, unboundYoutube: snap.unboundYoutube}, text);
      }

      if (sub === 'add' || sub === 'create') {
        const name = positionals[2] || flags.name;
        if (!name) throw Object.assign(new Error('Thiếu tên kênh. Ví dụ: abyss channel add "Tên Kênh" --template doc-25d'), {status: 400});
        const schedule = {};
        if (flags.cadence) schedule.cadenceType = String(flags.cadence);
        if (flags.interval) schedule.intervalDays = Number(flags.interval);
        if (flags.time) schedule.publishTimeVn = String(flags.time);
        if (flags.start) schedule.startDate = String(flags.start);
        if (flags.anchor) schedule.anchorDate = String(flags.anchor);
        if (flags['day-a']) schedule.dayAPattern = String(flags['day-a']);
        if (flags['day-b']) schedule.dayBPattern = String(flags['day-b']);
        if (flags.lead !== undefined) schedule.autoPrepareLeadDays = Number(flags.lead);
        if (flags.enable) schedule.enabled = true;
        if (flags.disable) schedule.enabled = false;
        if (flags.note) schedule.note = String(flags.note);

        const created = chMgr.createChannel({
          name,
          slug: flags.slug || undefined,
          prefix: flags.prefix || undefined,
          template: flags.template || 'doc-25d',
          niche: flags.niche || undefined,
          color: flags.color || undefined,
          market: flags.market || undefined,
          language: flags.language || undefined,
          youtubeId: flags.yt || undefined,
          youtubeHandle: flags.handle || undefined,
          assignedNode: flags.node || undefined,
          schedule: Object.keys(schedule).length ? schedule : undefined,
        });
        return emit(created, `✓ Đã tạo kênh "${created.channel?.title || name}" (slug: ${created.channel?.slug || '—'}, tập đầu: ${created.channel?.cp?.episode || '—'}, máy: ${created.channel?.assignedNode || 'laptop-burst'}).`);
      }

      if (sub === 'archive') {
        const target = positionals[2];
        if (!target) throw Object.assign(new Error('Thiếu slug/id kênh cần lưu trữ.'), {status: 400});
        const out = chMgr.archiveChannel(target, {reason: flags.reason || ''});
        return emit(out, `✓ Đã lưu trữ kênh "${target}" (ẩn khỏi Auto/lịch; 100% tệp production/ được bảo toàn).`);
      }

      if (sub === 'restore') {
        const target = positionals[2];
        if (!target) throw Object.assign(new Error('Thiếu slug/id kênh cần khôi phục.'), {status: 400});
        const out = chMgr.restoreChannel(target);
        return emit(out, `✓ Đã khôi phục kênh "${target}" về danh sách hoạt động.`);
      }

      if (sub === 'delete' || sub === 'remove') {
        const target = positionals[2];
        if (!target) throw Object.assign(new Error('Thiếu slug/id kênh cần gỡ khỏi App.'), {status: 400});
        const out = chMgr.deleteChannelFromApp(target, {reason: flags.reason || ''});
        return emit(out, `✓ Đã gỡ kênh "${target}" khỏi App (đã sao lưu metadata vào ${out.backupPath}; KHÔNG xóa bất kỳ tệp nào trong production/).`);
      }

      if (sub === 'sync') {
        const target = positionals[2] || null;
        const out = await chMgr.syncYoutubeNames({channel: target, liveApi: !flags.offline});
        const lines = [
          `✓ Đã đồng bộ tên kênh YouTube thật: ${out.updatedCount} kênh (${(out.errors || []).length} lỗi).`,
          ...(out.synced || []).map(s => `  - ${s.slug || s.id}: "${s.title}" ${s.handle || ''} [${s.yt}]${s.changed ? ' (đã cập nhật)' : ''}`),
        ];
        return emit(out, lines.join('\n'));
      }

      throw Object.assign(new Error(`Không có lệnh phụ "abyss channel ${sub}". Dùng: list, add, archive, restore, delete, sync.`), {status: 400});
    }

    // 3. abyss schedule ...
    if (cmd === 'schedule' || cmd === 'sched') {
      const {chMgr, runner} = ensureRuntime();
      if (!sub || sub === 'list' || sub === 'ls') {
        const snap = chMgr.getCatalogSnapshot();
        let channels = snap.channels;
        if (flags.node) {
          const want = String(flags.node).toLowerCase();
          channels = channels.filter(c => String(c.assignedNode || '').toLowerCase() === want);
        }
        const days = Math.max(1, Math.min(14, Number(flags.days || 7) || 7));
        const cal = chMgr.buildCalendar7Days(channels, {days});
        const rows = channels.map(c => [
          c.title,
          c.slug || c.id,
          c.assignedNode || 'laptop-burst',
          c.scheduleSummary?.cadenceLabel || 'Đăng tay',
          c.scheduleSummary?.nextDate ? `${c.scheduleSummary.nextDate} (${c.scheduleSummary.nextSlotLabel})` : '—',
          c.scheduleSummary?.prepareByDate || '—',
        ]);
        const calLines = cal.map(d => {
          const slots = d.items.length ? d.items.map(s => `${s.title} [${s.slotLabel} · ${s.assignedNode}]`).join(' | ') : 'Trống';
          return `  ${d.label} (${d.shortDate}): ${slots}`;
        });
        const text = [
          formatTable(['Kênh', 'Slug', 'Máy', 'Nhịp đăng', 'Suất kế tiếp', 'Chuẩn bị trước'], rows),
          '',
          `Lịch ${days} ngày tới (giờ VN):`,
          ...calLines,
        ].join('\n');
        return emit({ok: true, today: snap.today, channels, calendar: cal}, text);
      }

      if (sub === 'set' || sub === 'update') {
        const target = positionals[2];
        if (!target) throw Object.assign(new Error('Thiếu slug kênh. Ví dụ: abyss schedule set robolox --cadence daily --node pc-247-hub --start 2026-12-22'), {status: 400});
        const patch = {};
        if (flags.node) patch.assignedNode = String(flags.node);
        if (flags.yt) patch.youtubeId = String(flags.yt);
        if (flags.handle) patch.youtubeHandle = String(flags.handle);
        const schedule = {};
        if (flags.cadence) schedule.cadenceType = String(flags.cadence);
        if (flags.interval) schedule.intervalDays = Number(flags.interval);
        if (flags.time) schedule.publishTimeVn = String(flags.time);
        if (flags.start !== undefined) schedule.startDate = flags.start === true ? '' : String(flags.start);
        if (flags.anchor) schedule.anchorDate = String(flags.anchor);
        if (flags['day-a']) schedule.dayAPattern = String(flags['day-a']);
        if (flags['day-b'] !== undefined) schedule.dayBPattern = flags['day-b'] === true ? '' : String(flags['day-b']);
        if (flags.lead !== undefined) schedule.autoPrepareLeadDays = Number(flags.lead);
        if (flags.enable) schedule.enabled = true;
        if (flags.disable) schedule.enabled = false;
        if (flags.note !== undefined) schedule.note = flags.note === true ? '' : String(flags.note);
        if (Object.keys(schedule).length) patch.schedule = schedule;

        const out = chMgr.updateChannel(target, patch);
        const ch = out.channel;
        return emit(out, `✓ Đã cập nhật lịch kênh "${ch.title}" (${ch.slug}): máy=${ch.assignedNode} · nhịp=${ch.scheduleSummary?.cadenceLabel} · suất kế=${ch.scheduleSummary?.nextDate || '—'} (${ch.scheduleSummary?.nextSlotLabel || '—'}).`);
      }

      if (sub === 'check' || sub === 'plan') {
        const plan = await runner.evaluateSchedulePlan({
          node: flags.node || null,
          profile: flags.profile || null,
          channels: positionals[2] ? [positionals[2]] : null,
          force: Boolean(flags.force),
          includeMuse: true,
          includeTelemetry: true,
        });
        const text = [
          `=== Kiểm tra lịch tự động (${plan.today} · Profile: ${plan.profile} · Máy lọc: ${plan.targetNode}) ===`,
          `Cần xử lý: ${plan.summary.eligibleCount} | Sẵn sàng đăng: ${plan.summary.readyToPostCount} | Chờ duyệt: ${plan.summary.awaitingReviewCount + plan.summary.awaitingHitlCount} | Single-GPU: ${plan.gpuLock.locked ? 'BẬN' : 'RẢNH'}`,
          '',
          formatTable(
            ['Kênh', 'Máy', 'Suất', 'Hành động', 'Lý do'],
            plan.items.map(it => [
              it.title,
              it.assignedNode,
              it.nextDate ? `${it.nextShortDate || it.nextDate} ${it.slotLabel}` : '—',
              actionBadge(it.action),
              it.reason,
            ]),
          ),
        ].join('\n');
        return emit(plan, text);
      }

      throw Object.assign(new Error(`Không có lệnh phụ "abyss schedule ${sub}". Dùng: list, set, check.`), {status: 400});
    }

    // 4. abyss run ...
    if (cmd === 'run') {
      const {runner} = ensureRuntime();
      const targetArg = positionals[1] || '';
      const allDue = Boolean(flags['all-due'] || flags.all || !targetArg);
      const out = await runner.dispatchRun({
        channel: allDue ? null : targetArg,
        targetNode: flags.node || null,
        profile: flags.profile || null,
        mode: flags.mode || 'prepare',
        episode: flags.episode || null,
        execute: flags.execute ? true : (flags['dry-run'] ? false : null),
        dryRun: Boolean(flags['dry-run']),
        offline: Boolean(flags.offline),
        wakeMuse: flags['no-wake-muse'] ? false : null,
        syncYoutube: flags['no-sync-yt'] ? false : null,
        force: Boolean(flags.force),
        hubUrl: flags.hub || null,
        token: flags.token || null,
      });

      if (out.dispatched === 'fleet_remote_hub' || out.dispatched === 'fleet_local_hub') {
        const text = `✓ Đã đẩy tác vụ sang máy "${out.targetNode}" qua Fleet Queue (job_id: ${out.job?.job_id || '—'}, kind: ${out.job?.kind || 'schedule_prepare'}${out.hubUrl ? ', hub: ' + out.hubUrl : ''}).`;
        return emit(out, text);
      }
      if (out.dryRun) {
        const q = out.plan?.queue || [];
        const text = [
          `[DRY-RUN] Profile ${out.profile} (máy: ${out.targetNode}) — tìm thấy ${q.length} kênh cần chuẩn bị:`,
          ...q.map((it, idx) => `  ${idx + 1}. ${it.title} (${it.slug}) · ${actionBadge(it.action)} · ${it.reason}`),
          q.length === 0 ? '  Không có kênh nào thiếu gói ở lượt này (tất cả đã sẵn sàng hoặc chờ bạn duyệt).' : '',
        ].filter(Boolean).join('\n');
        return emit(out, text);
      }
      if (out.busy) {
        return emit(out, `⚠ ${out.reason}`);
      }
      const lines = [
        `=== Hoàn tất chạy lịch (${out.profile} · ${out.status} · xử lý ${out.processedCount ?? 0} kênh) ===`,
        ...(out.results || []).map(r => `  - ${r.title} (${r.slug}): ${r.outcome}${r.error ? ' · LỖI: ' + r.error : ''}`),
      ];
      return emit(out, lines.join('\n'));
    }

    // 5. abyss scheduler status | install
    if (cmd === 'scheduler') {
      const {runner} = ensureRuntime();
      if (!sub || sub === 'status') {
        const status = await runner.getStatus({forceTasks: true});
        const tasks = status.windowsTasks?.tasks || {};
        const rows = Object.values(SCHEDULER_PROFILES).map(p => {
          const t = tasks[p.taskName] || {};
          return [
            p.id,
            p.taskName,
            t.installed ? `ĐÃ CÀI (${t.state || 'Ready'})` : 'Chưa cài',
            t.nextRun ? new Date(t.nextRun).toLocaleString('vi-VN') : '—',
            t.lastRun ? new Date(t.lastRun).toLocaleString('vi-VN') : '—',
          ];
        });
        const text = [
          `Trạng thái Windows Task Scheduler (Node: ${status.localNode} · Active Profile: ${status.activeProfile}):`,
          formatTable(['Profile', 'Tên Task Windows', 'Trạng thái', 'Chạy kế tiếp', 'Chạy gần nhất'], rows),
          '',
          'Lệnh cài nhanh:',
          `  Laptop  : ${SCHEDULER_PROFILES['laptop-catchup'].installCommand}`,
          `  PC 24/7 : ${SCHEDULER_PROFILES['pc247-overnight'].installCommand}`,
        ].join('\n');
        return emit(status, text);
      }

      if (sub === 'install' || sub === 'uninstall') {
        const profile = flags.profile || (role === 'hybrid' || role === 'hub' || nodeId.includes('pc-247') ? 'pc247-overnight' : 'laptop-catchup');
        const scriptPath = path.join(codeRoot, 'scripts', 'install-node-scheduler.ps1');
        if (!fs.existsSync(scriptPath)) {
          throw Object.assign(new Error(`Không tìm thấy ${scriptPath}`), {status: 404});
        }
        const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Profile', String(profile)];
        if (flags.time) psArgs.push('-Time', String(flags.time));
        if (flags['backup-time']) psArgs.push('-BackupTime', String(flags['backup-time']));
        if (flags['dry-run']) psArgs.push('-DryRun');
        if (flags.uninstall || sub === 'uninstall') psArgs.push('-Uninstall');
        const {stdout: psOut} = await execFileAsync('powershell.exe', psArgs, {windowsHide: true, timeout: 25000});
        return emit({ok: true, profile, output: psOut.trim()}, psOut.trim());
      }

      throw Object.assign(new Error(`Không có lệnh phụ "abyss scheduler ${sub}". Dùng: status, install, uninstall.`), {status: 400});
    }

    throw Object.assign(new Error(`Không nhận diện được lệnh "${cmd}". Chạy "abyss --help" để xem hướng dẫn.`), {status: 400});
  } catch (err) {
    const out = {ok: false, error: err.message, status: err.status || 1};
    if (jsonMode) stdout(JSON.stringify(out, null, 2));
    else stderr(`Lỗi: ${err.message}`);
    return {ok: false, code: 1, error: err.message};
  } finally {
    if (ownedHub && localHub?.db?.close) {
      try { localHub.db.close(); } catch {}
    }
  }
}

const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  const res = await runCli(process.argv.slice(2));
  process.exit(res.code ?? (res.ok ? 0 : 1));
}
