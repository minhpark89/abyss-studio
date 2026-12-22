/* Channel Manager v2 — Real YouTube OAuth Identity Resolution, 1-Click Workspace Scaffolding,
 * Safe Non-Destructive Archive/Delete Lifecycle, and 2-Machine Publishing Schedule Engine. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {root, dataRoot, data, production} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {channelBoard} from './channel-board.js';
import {youtubeStatus, syncYoutubeProfiles} from './youtube-dashboard.js';
import {studioBus} from './event-bus.js';

const PRIMARY_YOUTUBE_ID = 'UC0HHGW2X_MPmuB8CQ_HzV_Q';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PREFIX_RE = /^[A-Z]{2,6}$/;
const YT_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE_RE = /^@[\p{L}\p{M}\p{N}._-]+$/u;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const VALID_COLORS = new Set(['sea', 'iris', 'sun', 'rose', 'blue']);
const VALID_CADENCES = new Set(['every_2_days', 'daily', 'alternating_shorts_long', 'weekly', 'custom', 'manual']);
const VALID_NODES = new Set(['laptop-burst', 'pc-247-hub', 'hybrid', 'any']);
const RESERVED_SLUGS = new Set([
  'all', 'new', 'create', 'delete', 'archive', 'restore', 'channels', 'default', 'system', 'admin', 'api', 'con', 'prn', 'aux', 'nul',
]);

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const VN_WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export const CHANNEL_TEMPLATES = [
  {
    id: 'doc-25d',
    label: '2.5D Documentary (Khoa học / Điều tra)',
    shortLabel: '2.5D Documentary',
    engine: 'doc-25d-canvas',
    market: 'US',
    language: 'en-US',
    color: 'sea',
    defaultPrefix: 'DOC',
    defaultNiche: 'Phim tài liệu 2.5D giải mã bí ẩn & khoa học (en-US)',
    defaultNode: 'laptop-burst',
    defaultSchedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      publishTimeVn: '20:00',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: '2 ngày / 1 video dài + 3 Companion Shorts',
    },
  },
  {
    id: 'weather-25d',
    label: 'Weather Casebook (Thảm họa Khí tượng 2.5D)',
    shortLabel: 'Weather',
    engine: 'weather-25d-canvas',
    market: 'US',
    language: 'en-US',
    color: 'blue',
    defaultPrefix: 'WX',
    defaultNiche: 'Tài liệu điều tra thảm họa khí tượng Mỹ 2.5D (en-US)',
    defaultNode: 'pc-247-hub',
    defaultSchedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      publishTimeVn: '20:00',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: '2 ngày / 1 video dài · Hybrid Doppler 2.5D + <=6 Muse',
    },
  },
  {
    id: 'roblox-3d',
    label: 'Roblox 3D Cinema (60fps · PC 24/7)',
    shortLabel: 'Roblox',
    engine: 'roblox-3d',
    market: 'VN/Global',
    language: 'vi-VN',
    color: 'sun',
    defaultPrefix: 'RB',
    defaultNiche: 'Phim ngắn 3D Roblox Director 60fps',
    defaultNode: 'pc-247-hub',
    defaultSchedule: {
      cadenceType: 'daily',
      intervalDays: 1,
      publishTimeVn: '19:00',
      shortsPerCycle: 0,
      dayAPattern: '1 Tập Roblox',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: 'Render cố định trên PC 24/7 · Roblox Director',
    },
  },
  {
    id: 'pip-plunk',
    label: 'Pip & Plunk (Mô phỏng 4K60 Long + 15s Shorts)',
    shortLabel: 'Pip & Plunk',
    engine: 'video-factory-2d',
    market: 'US',
    language: 'en-US',
    color: 'iris',
    defaultPrefix: 'PP',
    defaultNiche: 'Mô phỏng vật lý 4K60 & Shorts 15s (en-US)',
    defaultNode: 'laptop-burst',
    defaultSchedule: {
      cadenceType: 'alternating_shorts_long',
      intervalDays: 2,
      publishTimeVn: '19:30',
      shortsPerCycle: 3,
      dayAPattern: '3 Shorts',
      dayBPattern: '1 Long',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: 'Ngày 1: 3 Shorts → Ngày 2: 1 Long (4K60)',
    },
  },
  {
    id: 'drama-action',
    label: 'Drama & Action (Neo-Noir 2.5D Thriller)',
    shortLabel: 'Drama Action',
    engine: 'drama-25d-canvas',
    market: 'US',
    language: 'en-US',
    color: 'rose',
    defaultPrefix: 'DA',
    defaultNiche: 'Action Thriller & Neo-Noir 2.5D Short Drama (en-US)',
    defaultNode: 'pc-247-hub',
    defaultSchedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      publishTimeVn: '20:30',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: '6-Act Neo-Noir 11–13 phút + 3 Companion Shorts',
    },
  },
  {
    id: 'custom',
    label: 'Kênh tùy chỉnh (Studio tự do)',
    shortLabel: 'Tùy chỉnh',
    engine: 'doc-2d-3d',
    market: 'US',
    language: 'en-US',
    color: 'sea',
    defaultPrefix: 'EP',
    defaultNiche: 'Kênh sản xuất Abyss Studio',
    defaultNode: 'laptop-burst',
    defaultSchedule: {
      cadenceType: 'manual',
      intervalDays: 2,
      publishTimeVn: '20:00',
      shortsPerCycle: 0,
      dayAPattern: '1 Video',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: false,
      note: 'Đăng tay linh hoạt',
    },
  },
];

const DEFAULT_KNOWN_CHANNELS = {
  'abyss-fieldnotes': {
    template: 'doc-25d',
    assignedNode: 'laptop-burst',
    color: 'sea',
    schedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      anchorDate: '2026-12-20',
      startDate: '2026-12-20',
      publishTimeVn: '20:00',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: '2 ngày / 1 video dài · cùng ngày với Weather',
    },
  },
  'weather-casebook': {
    template: 'weather-25d',
    assignedNode: 'pc-247-hub',
    color: 'blue',
    schedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      anchorDate: '2026-12-20',
      startDate: '2026-12-20',
      publishTimeVn: '20:00',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: '2 ngày / 1 video dài · cùng ngày với Abyss',
    },
  },
  'pip-and-plunk': {
    template: 'pip-plunk',
    assignedNode: 'laptop-burst',
    color: 'iris',
    schedule: {
      cadenceType: 'alternating_shorts_long',
      intervalDays: 2,
      anchorDate: '2026-12-21',
      startDate: '2026-12-21',
      publishTimeVn: '19:30',
      shortsPerCycle: 3,
      dayAPattern: '3 Shorts',
      dayBPattern: '1 Long',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: 'Ngày 1: 3 Shorts → Ngày 2: 1 Long (Long 2 ngày/bài)',
    },
  },
  'robolox': {
    template: 'roblox-3d',
    assignedNode: 'pc-247-hub',
    color: 'sun',
    schedule: {
      cadenceType: 'daily',
      intervalDays: 1,
      anchorDate: '2026-12-22',
      startDate: '2026-12-22',
      publishTimeVn: '19:00',
      shortsPerCycle: 0,
      dayAPattern: '1 Tập Roblox',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: true,
      note: 'Bắt đầu vào lịch post từ 22/12/2026 · PC 24/7',
    },
  },
  'drama-action': {
    template: 'drama-action',
    assignedNode: 'pc-247-hub',
    color: 'rose',
    schedule: {
      cadenceType: 'every_2_days',
      intervalDays: 2,
      anchorDate: '2026-12-22',
      startDate: '2026-12-22',
      publishTimeVn: '20:30',
      shortsPerCycle: 3,
      dayAPattern: '1 Long',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: false,
      note: 'Chờ gắn kênh YouTube (Zero Alibi) xong vào lịch',
    },
  },
  'second-bell': {
    template: 'custom',
    assignedNode: 'laptop-burst',
    color: 'iris',
    schedule: {
      cadenceType: 'manual',
      intervalDays: 7,
      anchorDate: '2026-12-21',
      startDate: '2026-12-21',
      publishTimeVn: '20:00',
      shortsPerCycle: 0,
      dayAPattern: '1 Phim ngắn',
      dayBPattern: '',
      autoPrepareLeadDays: 1,
      enabled: false,
      note: 'Đăng tay linh hoạt theo đợt duyệt phim',
    },
  },
};

function fail(message, status = 400) {
  throw Object.assign(new Error(message), {status});
}

function readJSON(fp, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function writeTextAtomic(fp, text) {
  fs.mkdirSync(path.dirname(fp), {recursive: true});
  const tmp = fp + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, text, {encoding: 'utf8', flag: 'wx'});
    fs.renameSync(tmp, fp);
  } finally {
    fs.rmSync(tmp, {force: true});
  }
}

function normalizeKey(value) {
  return String(value || '').trim().normalize('NFC').toLocaleLowerCase('vi');
}

export function slugifyChannelName(name) {
  let slug = String(name || '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!slug || RESERVED_SLUGS.has(slug)) {
    slug = 'channel-' + (slug || randomUUID().slice(0, 6));
  }
  return slug;
}

export function deriveEpisodePrefix(name, fallback = 'CH') {
  const words = String(name || '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let code = '';
  if (words.length >= 2) {
    code = words.slice(0, 3).map(w => w[0]).join('').toUpperCase().replace(/[^A-Z]/g, '');
  }
  if (code.length < 2 && words[0]) {
    code = words[0].replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
  }
  if (code.length < 2) code = fallback;
  return code.slice(0, 4);
}

export function parseYoutubeChannelId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (YT_ID_RE.test(raw)) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && ['studio.youtube.com', 'www.youtube.com', 'youtube.com'].includes(u.hostname)) {
      const m = /^\/channel\/(UC[A-Za-z0-9_-]{22})(?:\/|$)/.exec(u.pathname);
      if (m) return m[1];
    }
  } catch {}
  return '';
}

function normalizeHandle(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const withAt = raw.startsWith('@') ? raw : '@' + raw;
  if (!HANDLE_RE.test(withAt)) fail('Handle YouTube phải bắt đầu bằng @ và không có khoảng trắng.');
  return withAt.slice(0, 90);
}

function vnToday(clock = () => new Date()) {
  return VN_DATE_FMT.format(clock());
}

function dayToUtcMs(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDaysYmd(ymd, delta) {
  const dt = new Date(dayToUtcMs(ymd) + delta * 86400000);
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(a, b) {
  return Math.round((dayToUtcMs(a) - dayToUtcMs(b)) / 86400000);
}

function weekdayLabel(ymd) {
  return VN_WEEKDAYS[new Date(dayToUtcMs(ymd)).getUTCDay()];
}

function shortDateVi(ymd) {
  if (!DATE_RE.test(ymd || '')) return '';
  const [, m, d] = ymd.split('-');
  return `${d}/${m}`;
}

export function normalizeSchedule(raw = {}, fallback = {}) {
  const base = {
    cadenceType: 'manual',
    intervalDays: 2,
    anchorDate: vnToday(),
    startDate: '',
    publishTimeVn: '20:00',
    shortsPerCycle: 0,
    dayAPattern: '1 Long',
    dayBPattern: '',
    autoPrepareLeadDays: 1,
    enabled: false,
    note: '',
    ...fallback,
  };
  const cadenceType = VALID_CADENCES.has(raw.cadenceType) ? raw.cadenceType : base.cadenceType;
  let intervalDays = Number(raw.intervalDays ?? base.intervalDays ?? 2);
  if (cadenceType === 'daily') intervalDays = 1;
  else if (cadenceType === 'every_2_days') intervalDays = 2;
  else if (cadenceType === 'weekly') intervalDays = 7;
  else if (!Number.isFinite(intervalDays) || intervalDays < 1) intervalDays = 2;
  intervalDays = Math.max(1, Math.min(30, Math.round(intervalDays)));

  const anchorDate = DATE_RE.test(raw.anchorDate || '') ? raw.anchorDate : (DATE_RE.test(base.anchorDate || '') ? base.anchorDate : vnToday());
  const startDate = raw.startDate === '' ? '' : (DATE_RE.test(raw.startDate || '') ? raw.startDate : (DATE_RE.test(base.startDate || '') ? base.startDate : ''));
  const publishTimeVn = TIME_RE.test(raw.publishTimeVn || '') ? raw.publishTimeVn : (TIME_RE.test(base.publishTimeVn || '') ? base.publishTimeVn : '20:00');
  const shortsPerCycle = Math.max(0, Math.min(10, Math.round(Number(raw.shortsPerCycle ?? base.shortsPerCycle ?? 0) || 0)));
  const autoPrepareLeadDays = Math.max(0, Math.min(7, Math.round(Number(raw.autoPrepareLeadDays ?? base.autoPrepareLeadDays ?? 1) || 0)));
  const dayAPattern = String(raw.dayAPattern ?? base.dayAPattern ?? (cadenceType === 'alternating_shorts_long' ? '3 Shorts' : '1 Long')).trim().slice(0, 40) || '1 Video';
  const dayBPattern = String(raw.dayBPattern ?? base.dayBPattern ?? (cadenceType === 'alternating_shorts_long' ? '1 Long' : '')).trim().slice(0, 40);
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : (cadenceType === 'manual' ? false : Boolean(base.enabled));
  const note = String(raw.note ?? base.note ?? '').trim().slice(0, 180);

  return {
    cadenceType,
    intervalDays,
    anchorDate,
    startDate,
    publishTimeVn,
    shortsPerCycle,
    dayAPattern,
    dayBPattern,
    autoPrepareLeadDays,
    enabled,
    note,
  };
}

export function formatCadenceLabel(schedule) {
  if (!schedule || schedule.cadenceType === 'manual') {
    return 'Đăng tay linh hoạt';
  }
  if (!schedule.enabled) {
    return 'Tạm dừng · chờ vào lịch';
  }
  if (schedule.cadenceType === 'alternating_shorts_long') {
    return `${schedule.dayAPattern || '3 Shorts'} ↔ ${schedule.dayBPattern || '1 Long'}`;
  }
  if (schedule.cadenceType === 'daily') {
    return `Mỗi ngày · ${schedule.dayAPattern || '1 Video'}`;
  }
  if (schedule.cadenceType === 'every_2_days') {
    return `2 ngày / ${schedule.dayAPattern || '1 Long'}`;
  }
  if (schedule.cadenceType === 'weekly') {
    return `1 tuần / ${schedule.dayAPattern || '1 Long'}`;
  }
  return `${schedule.intervalDays} ngày / ${schedule.dayAPattern || '1 Video'}`;
}

export function computeChannelSchedule(scheduleInput, {clock = () => new Date(), daysAhead = 7} = {}) {
  const schedule = normalizeSchedule(scheduleInput);
  const today = vnToday(clock);
  const cadenceLabel = formatCadenceLabel(schedule);
  if (!schedule.enabled || schedule.cadenceType === 'manual') {
    return {
      enabled: false,
      cadenceType: schedule.cadenceType,
      cadenceLabel,
      today,
      publishTimeVn: schedule.publishTimeVn,
      nextDate: null,
      nextSlotLabel: null,
      nextKind: null,
      daysUntilNext: null,
      prepareByDate: null,
      dueToday: false,
      dueTomorrow: false,
      waitingStart: false,
      upcoming: [],
    };
  }

  const effectiveStart = DATE_RE.test(schedule.startDate || '') ? schedule.startDate : '';
  const anchor = DATE_RE.test(schedule.anchorDate || '') ? schedule.anchorDate : (effectiveStart || today);
  const waitingStart = Boolean(effectiveStart && effectiveStart > today);
  const upcoming = [];

  for (let offset = 0; offset < Math.max(1, daysAhead); offset++) {
    const day = addDaysYmd(today, offset);
    if (effectiveStart && day < effectiveStart) continue;
    const diff = diffDaysYmd(day, anchor);
    let slotLabel = '';
    let kind = 'long';

    if (schedule.cadenceType === 'alternating_shorts_long') {
      const mod = ((diff % 2) + 2) % 2;
      if (mod === 0) {
        slotLabel = schedule.dayAPattern || '3 Shorts';
        kind = /short/i.test(slotLabel) ? 'shorts' : 'long';
      } else {
        slotLabel = schedule.dayBPattern || '1 Long';
        kind = /short/i.test(slotLabel) ? 'shorts' : 'long';
      }
    } else {
      const step = Math.max(1, schedule.intervalDays || 1);
      const mod = ((diff % step) + step) % step;
      if (mod !== 0) continue;
      slotLabel = schedule.dayAPattern || '1 Long';
      kind = /short/i.test(slotLabel) ? 'shorts' : (/long|dài/i.test(slotLabel) ? 'long' : 'video');
    }

    upcoming.push({
      date: day,
      shortDate: shortDateVi(day),
      weekday: weekdayLabel(day),
      offset,
      slotLabel,
      kind,
      publishTimeVn: schedule.publishTimeVn,
      isToday: offset === 0,
      isTomorrow: offset === 1,
    });
  }

  // If the channel starts beyond daysAhead, still compute first due date
  let nextSlot = upcoming[0] || null;
  if (!nextSlot && effectiveStart && effectiveStart > today) {
    nextSlot = {
      date: effectiveStart,
      shortDate: shortDateVi(effectiveStart),
      weekday: weekdayLabel(effectiveStart),
      offset: diffDaysYmd(effectiveStart, today),
      slotLabel: schedule.dayAPattern || '1 Video',
      kind: /short/i.test(schedule.dayAPattern || '') ? 'shorts' : 'long',
      publishTimeVn: schedule.publishTimeVn,
      isToday: false,
      isTomorrow: diffDaysYmd(effectiveStart, today) === 1,
    };
  }

  return {
    enabled: true,
    cadenceType: schedule.cadenceType,
    cadenceLabel,
    today,
    publishTimeVn: schedule.publishTimeVn,
    nextDate: nextSlot?.date || null,
    nextShortDate: nextSlot?.shortDate || null,
    nextSlotLabel: nextSlot?.slotLabel || null,
    nextKind: nextSlot?.kind || null,
    daysUntilNext: nextSlot ? nextSlot.offset : null,
    prepareByDate: nextSlot ? addDaysYmd(nextSlot.date, -(schedule.autoPrepareLeadDays || 0)) : null,
    dueToday: Boolean(nextSlot?.isToday),
    dueTomorrow: Boolean(nextSlot?.isTomorrow),
    waitingStart,
    startDate: effectiveStart || null,
    upcoming,
  };
}

function renderCheckpointMarkdown(record) {
  const lines = [
    `# ${record.name} · Checkpoint`,
    '',
    `Cập nhật ngày ${record.date}. Thị trường ${record.market}. Ngôn ngữ bản giao ${record.language}.`,
    '',
    `## ${record.episode} · ${record.title}`,
    '',
    record.status,
    '',
    record.publication,
    '',
    '## Tiếp tục từ đây',
    '',
    record.next,
    '',
  ];
  const jobs = record.jobs || [];
  if (jobs.length) {
    lines.push('Các tác vụ cần đối chiếu theo biên nhận', '');
    for (const job of jobs) lines.push(`- ${job.shot} · ${job.status} · ${job.receipt}`);
  } else {
    lines.push('Khi bàn giao, sổ của kênh ghi 0 tác vụ đang chạy.');
  }
  lines.push('', '## Các quyết định đã chốt', '');
  for (const note of record.decisions || []) lines.push(`- ${note}`);
  if ((record.queue || []).length) {
    lines.push('', '## Các tập tiếp theo', '');
    for (const item of record.queue) lines.push(`- **${item.episode} · ${item.title}.** ${item.status}`);
  }
  lines.push('', '## Tệp để tiếp tục', '');
  lines.push('- [Quy trình dựng của kênh](<RENDER.md>)');
  for (const [label, value] of Object.entries(record.links || {})) {
    lines.push(`- [${label}](<${value}>)`);
  }
  lines.push('', '[Danh mục kênh và chuẩn gói YouTube](../README.md) · [Dữ liệu bàn giao](checkpoint.json) · [Lịch sử của kênh](history/)', '');
  return lines.join('\n');
}

function buildWorkflowTemplate({slug, name, template, market, language, assignedNode}) {
  const ownerDefault = assignedNode === 'pc-247-hub' ? 'pc-247-hub' : 'hub';
  return [
    '---',
    `channel: ${slug}`,
    `engine: ${template.engine}`,
    `market: ${market}`,
    `language: ${language}`,
    `owner_node_default: ${ownerDefault}`,
    'max_concurrency: 1',
    'gpu_class: nvidia-nvenc',
    'max_qa_retries: 3',
    'paid_vlm_enabled: false',
    'approval_gates:',
    '  - brief_hook',
    '  - master',
    'qa_tiers:',
    '  - tier0_deterministic',
    '  - tier1_local_cv',
    '  - tier2_codex_repair',
    'codex_flags:',
    '  - --disable',
    '  - daemon_auto_start',
    '---',
    '',
    '## Stage: brief_hook',
    `Đọc \`MEMORY.md\`, \`AGENTS.md\`, \`CHECKPOINT.md\` và \`RENDER.md\` của kênh **${name}** (\`${slug}\`). Chốt ý tưởng, câu hỏi mở đầu (< 25 giây), cấu trúc giữ chân và tránh tiết lộ cú lật sớm trước 65% thời lượng.`,
    '',
    '## Stage: packaging_gate0',
    'Chạy bước khóa bao bì trước khi dựng voice và render: chuẩn bị 3–5 tiêu đề ngắn gọn (<= 55 ký tự), 3 phương án bìa `1280×720` dễ đọc ở cỡ `160×90` (tương phản WCAG >= 7:1, không lặp nguyên văn tiêu đề) rồi trình Gate 1.',
    '',
    '## Stage: media_and_voice',
    'Sử dụng giọng đọc Expressive Voice v2 (`scripts/voice_director.py` + `voice_engine.py` + `voice_master.py` + `voice_qa.py >= 85/100`, `LRA 4.5–6.5 LU`, `-14.0 LUFS`, `0` digital-zero). Khóa trần `<= 6` cảnh Muse mới/tập (có fallback đồ họa cục bộ khi Muse ngoại tuyến) và tuân thủ Tường Lửa Bản Quyền Thương Mại.',
    '',
    '## Stage: scene_render',
    `Dựng video theo engine \`${template.engine}\` (Direct NVENC, giữ độ sắc nét và đúng ngôn ngữ \`${language}\`, không gắn mã tập hay nhãn AI lên khung hình).`,
    '',
    '## Stage: qa_funnel',
    `Kiểm tra thông số MP4, phụ đề \`${language}\`, phát thử thực tế trên phòng xem (0 khung rơi), rồi chạy \`python -X utf8 abyss-studio/scripts/channel-checkpoint.py save ${slug}\` và \`check ${slug}\` trước khi trình Gate 2 cho chủ kênh tự đăng.`,
    '',
  ].join('\n');
}

function buildAgentsTemplate({slug, name, prefix, template, market, language, assignedNode, youtubeId}) {
  return [
    `# ${name} — Quy tắc kênh (\`${slug}\` / tiền tố \`${prefix}\`)`,
    '',
    `- **Template ngách:** ${template.label} (\`${template.engine}\`)`,
    `- **Thị trường / Ngôn ngữ:** ${market} · \`${language}\``,
    `- **Máy phụ trách mặc định:** \`${assignedNode}\``,
    youtubeId ? `- **YouTube Channel ID:** \`${youtubeId}\`` : '- **YouTube Channel ID:** Chưa gắn (gắn qua Control Room → Phân tích YouTube)',
    '',
    '## Khởi đầu phiên',
    '- Đọc theo thứ tự: `MEMORY.md`, `WORKFLOW.md`, và phần hiện hành của `checkpoint.json`.',
    '- Chỉ tra `CHECKPOINT.md` hoặc `RENDER.md` ở đúng phần tập đang xử lý.',
    '',
    '## An toàn bắt buộc',
    '- Không tự mở Chrome cá nhân của chủ kênh (`Profile 30/33`), không chạm chuột/bàn phím Windows.',
    '- Cấm xóa trực tiếp `production/`; chỉ dọn MP4 đã đăng qua `scripts/published_media.py` sau khi chủ kênh xác nhận.',
    '- Không tự `git push` và không tự công khai video lên YouTube.',
    '- Khóa trần `<= 6` cảnh Muse mới/tập; gặp lỗi 502 phải đối chiếu biên nhận cũ trước khi gửi lại.',
    '- Sau mỗi mốc bàn giao, chạy:',
    '  ```powershell',
    `  python -X utf8 abyss-studio/scripts/channel-checkpoint.py save ${slug}`,
    `  python -X utf8 abyss-studio/scripts/channel-checkpoint.py check ${slug}`,
    '  ```',
    '',
  ].join('\n');
}

function buildRenderTemplate({slug, name, template, language, market}) {
  return [
    `# ${name} · Quy chuẩn dựng (\`${slug}\`)`,
    '',
    `- **Engine:** \`${template.engine}\``,
    `- **Ngôn ngữ xuất bản:** \`${language}\` · **Thị trường:** ${market}`,
    '- **Âm thanh:** Expressive Voice v2 (`-14.0 LUFS`, `TP <= -1.2 dBTP`, `LRA 4.5–6.5 LU`, `voice_qa >= 85/100`).',
    '- **Hình ảnh:** Kiểm tra đầy đủ khung hình, phụ đề, bìa `1280×720` và phát 1× trên phòng duyệt trước khi bàn giao.',
    '- **Bản quyền:** Chỉ dùng nguồn thương mại hợp lệ (`PROCEDURAL`, `ILLUSTRATED_ORIGINAL`, `MUSE_ORIGINAL`, `CC0`/`PD`/`CC-BY`); cấm nguồn `NC`/`ND`/stock có bản quyền.',
    '',
  ].join('\n');
}

function buildMemoryTemplate({slug, name, episode, title, template, assignedNode}) {
  return [
    `# ${name} · MEMORY (\`${slug}\`)`,
    '',
    `- Khởi tạo từ Channel Manager v2 (template: \`${template.id}\`, engine: \`${template.engine}\`, máy phụ trách: \`${assignedNode}\`).`,
    `- Tập khởi đầu: \`${episode}\` — ${title}.`,
    '- Giữ nguyên nguyên tắc Expressive Voice v2, trần `<= 6` cảnh Muse/tập, không xóa `production/` trực tiếp.',
    '',
  ].join('\n');
}

export function createChannelManager({
  baseRoot = root,
  baseDataRoot = dataRoot,
  baseData = data,
  baseProduction = production,
  board = channelBoard,
  getYoutubeStatus = youtubeStatus,
  syncYoutubeFn = syncYoutubeProfiles,
  clock = () => new Date(),
  onEmit = (topic, payload) => { try { studioBus.emit(topic, payload); } catch {} },
} = {}) {
  const registryFile = path.join(baseData, 'channel-registry.json');
  const linksFile = path.join(baseData, 'channel-links.json');
  const channelsDir = path.join(baseProduction, 'channels');
  const archiveBackupDir = path.join(baseData, 'channel-registry-archive');
  const postingDir = path.join(baseProduction, 'visual-lab', 'posting');

  function readRegistry() {
    const doc = readJSON(registryFile, null);
    if (!doc || typeof doc !== 'object') {
      return {schema: 1, channels: {}, updatedAt: null};
    }
    return {
      schema: 1,
      channels: doc.channels && typeof doc.channels === 'object' ? doc.channels : {},
      updatedAt: doc.updatedAt || null,
    };
  }

  function writeRegistry(doc) {
    const out = {
      schema: 1,
      channels: doc.channels || {},
      updatedAt: clock().toISOString(),
    };
    atomicWriteJSON(registryFile, out);
    return out;
  }

  function readLinks() {
    return readJSON(linksFile, {}) || {};
  }

  function writeLinks(links) {
    atomicWriteJSON(linksFile, links);
  }

  function readLocalAsset(relPath) {
    if (typeof relPath !== 'string') return null;
    if (!/^production\/(?:episodes|visual-lab)\/[\w/-]+\.(?:html|jpg|png|jpeg)$/i.test(relPath)) return null;
    return fs.existsSync(path.join(baseDataRoot, relPath)) ? '/' + relPath : null;
  }

  function computeManualReadiness(slug, cp, obs, postingShelf) {
    const ep = cp?.episode || '';
    const shelfEpisodes = postingShelf?.episodes && typeof postingShelf.episodes === 'object' ? postingShelf.episodes : {};
    const shelfKeys = Object.keys(shelfEpisodes);
    const videos = Array.isArray(obs?.videos) ? obs.videos : [];
    const currentPublished = Boolean(ep && videos.some(v => v.status === 'public' && (
      obs?.tracking?.[v.id]?.episode === ep ||
      (cp?.title && normalizeKey(v.title) === normalizeKey(cp.title))
    )));

    let reviewUrl = null;
    if (cp?.links && typeof cp.links === 'object') {
      for (const p of Object.values(cp.links)) {
        if (typeof p === 'string' && ep && p.startsWith(`production/episodes/${ep}/`) && p.endsWith('/review.html')) {
          reviewUrl = readLocalAsset(p);
          if (reviewUrl) break;
        }
      }
      if (!reviewUrl) {
        for (const p of Object.values(cp.links)) {
          if (typeof p === 'string' && p.endsWith('/review.html')) {
            reviewUrl = readLocalAsset(p);
            if (reviewUrl) break;
          }
        }
      }
    }

    const hasCurrentShelf = Boolean(ep && shelfEpisodes[ep] && !shelfEpisodes[ep].archivedAt);
    const hasCurrentFullMaster = Boolean(
      cp?.master?.kind === 'full' &&
      typeof cp?.master?.file === 'string' &&
      fs.existsSync(path.join(baseDataRoot, cp.master.file))
    );
    const hasManifest = Boolean(
      typeof cp?.upload_manifest === 'string' &&
      fs.existsSync(path.join(baseDataRoot, cp.upload_manifest))
    );
    const statusReadyHint = /sẵn sàng đăng tay|sẵn sàng lên sóng|sẵn sàng duyệt bản đăng/i.test(cp?.status || '');

    if (currentPublished) {
      return {
        code: 'published_current',
        label: 'Tập hiện tại đã công khai',
        tone: 'local',
        postingReady: false,
        postingEpisode: shelfKeys.find(k => !shelfEpisodes[k]?.archivedAt) || null,
        postingCount: shelfKeys.filter(k => !shelfEpisodes[k]?.archivedAt).length,
        reviewUrl,
      };
    }
    if (hasCurrentShelf || (hasCurrentFullMaster && (hasManifest || statusReadyHint))) {
      return {
        code: 'ready_to_post',
        label: 'Sẵn sàng đăng tay',
        tone: 'public',
        postingReady: true,
        postingEpisode: hasCurrentShelf ? ep : (shelfKeys[0] || ep || null),
        postingCount: Math.max(shelfKeys.filter(k => !shelfEpisodes[k]?.archivedAt).length, hasCurrentFullMaster ? 1 : 0),
        reviewUrl,
      };
    }
    if (reviewUrl || /chờ chủ kênh duyệt|chờ chủ kênh xem|mẫu mở/i.test(cp?.status || '')) {
      return {
        code: 'ready_review',
        label: 'Chờ duyệt phòng xem',
        tone: 'scheduled',
        postingReady: false,
        postingEpisode: shelfKeys.find(k => !shelfEpisodes[k]?.archivedAt) || null,
        postingCount: shelfKeys.filter(k => !shelfEpisodes[k]?.archivedAt).length,
        reviewUrl,
      };
    }
    return {
      code: 'in_progress',
      label: 'Đang chuẩn bị / sản xuất',
      tone: 'muted',
      postingReady: false,
      postingEpisode: shelfKeys.find(k => !shelfEpisodes[k]?.archivedAt) || null,
      postingCount: shelfKeys.filter(k => !shelfEpisodes[k]?.archivedAt).length,
      reviewUrl,
    };
  }

  function findBoardMatch(boardChannels, {slug, yt, localName, displayName}) {
    if (slug) {
      const bySlug = boardChannels.find(b => b.slug === slug);
      if (bySlug) return bySlug;
      if (slug === 'abyss-fieldnotes') {
        const abyss = boardChannels.find(b => b.id === 'abyss');
        if (abyss) return abyss;
      }
      if (slug === 'drama-action') {
        const da = boardChannels.find(b => b.id === 'ch-drama-action');
        if (da) return da;
      }
    }
    if (yt) {
      const byYt = boardChannels.find(b => b.youtubeId === yt);
      if (byYt) return byYt;
    }
    if (localName) {
      const byLocal = boardChannels.find(b => normalizeKey(b.name) === normalizeKey(localName));
      if (byLocal) return byLocal;
    }
    if (displayName) {
      const byDisp = boardChannels.find(b => normalizeKey(b.name) === normalizeKey(displayName));
      if (byDisp) return byDisp;
    }
    return null;
  }

  function resolveAllChannels({includeArchived = false, includeRemoved = false} = {}) {
    const ytState = (() => {
      try { return getYoutubeStatus(); } catch { return {channels: [], configured: false}; }
    })();
    const connected = Array.isArray(ytState?.channels) ? ytState.channels : [];
    const ytById = new Map(connected.map(p => [p.id, p]));
    const registry = readRegistry();
    const links = readLinks();
    const boardDoc = board.read();
    const boardChannels = boardDoc.channels || [];

    const workspaceRecords = fs.existsSync(channelsDir)
      ? fs.readdirSync(channelsDir, {withFileTypes: true})
        .filter(e => e.isDirectory())
        .map(e => readJSON(path.join(channelsDir, e.name, 'checkpoint.json')))
        .filter(cp => cp && typeof cp.slug === 'string')
        .sort((a, b) => a.slug.localeCompare(b.slug))
      : [];

    const matchedBoardIds = new Set();
    const entries = [];

    const buildEntry = ({id, slug, cp, boardCh, ytDirect}) => {
      const reg = registry.channels[id] || (slug ? registry.channels[slug] : null) || {};
      const known = slug ? (DEFAULT_KNOWN_CHANNELS[slug] || {}) : {};
      const yt = (cp?.youtube_channel_id && YT_ID_RE.test(cp.youtube_channel_id) ? cp.youtube_channel_id : null)
        || (slug === 'abyss-fieldnotes' ? PRIMARY_YOUTUBE_ID : null)
        || (reg.youtubeId && YT_ID_RE.test(reg.youtubeId) ? reg.youtubeId : null)
        || (links[id] && YT_ID_RE.test(links[id]) ? links[id] : null)
        || (boardCh?.youtubeId && YT_ID_RE.test(boardCh.youtubeId) ? boardCh.youtubeId : null)
        || (ytDirect && YT_ID_RE.test(ytDirect) ? ytDirect : null);

      const ytProfile = yt ? ytById.get(yt) : null;
      const authorized = Boolean(ytProfile?.authorized);
      const obs = yt ? (readJSON(path.join(baseData, 'channel-observations', `${yt}.json`), {}) || {}) : {};
      const postingShelf = slug ? (readJSON(path.join(postingDir, `${slug}.json`), null) || null) : null;

      const ytProfileTitle = ytProfile?.title && ytProfile.title !== yt ? ytProfile.title.trim() : '';
      const obsTitle = typeof obs.channelTitle === 'string' && obs.channelTitle.trim() ? obs.channelTitle.trim() : '';
      const regYtTitle = typeof reg.youtubeTitle === 'string' && reg.youtubeTitle.trim() ? reg.youtubeTitle.trim() : '';
      const boardYtTitle = typeof boardCh?.youtubeTitle === 'string' && boardCh.youtubeTitle.trim() ? boardCh.youtubeTitle.trim() : '';

      const youtubeTitle = (authorized && ytProfileTitle) || obsTitle || regYtTitle || boardYtTitle || null;
      const youtubeHandle = ytProfile?.handle || obs.channelHandle || reg.youtubeHandle || boardCh?.handle || '';
      const youtubeThumbnail = ytProfile?.thumbnail || obs.channelThumbnail || reg.youtubeThumbnail || '';

      const localName = cp?.name || boardCh?.name || null;
      let title = localName || id;
      let nameSource = cp ? 'checkpoint' : (boardCh ? 'board' : 'youtube_oauth');
      if (youtubeTitle) {
        title = youtubeTitle;
        nameSource = (authorized && ytProfileTitle) ? 'youtube_oauth' : (obsTitle ? 'youtube_observed' : 'registry');
      } else if (reg.displayName) {
        title = reg.displayName;
        nameSource = 'registry';
      } else if (cp?.name) {
        title = cp.name;
        nameSource = 'checkpoint';
      } else if (boardCh?.name) {
        title = boardCh.name;
        nameSource = 'board';
      }

      const archived = Boolean(reg.archived || boardCh?.archived);
      const removedFromApp = Boolean(reg.removedFromApp);
      const schedule = normalizeSchedule(reg.schedule || {}, known.schedule || {});
      const scheduleSummary = computeChannelSchedule(schedule, {clock, daysAhead: 7});
      const assignedNode = VALID_NODES.has(reg.assignedNode) ? reg.assignedNode : (VALID_NODES.has(boardCh?.assignedNode) ? boardCh.assignedNode : (known.assignedNode || 'laptop-burst'));
      const color = VALID_COLORS.has(reg.color) ? reg.color : (VALID_COLORS.has(boardCh?.color) ? boardCh.color : (known.color || 'sea'));
      const niche = reg.niche || boardCh?.niche || (cp ? `${cp.market || 'US'} · ${cp.language || 'en-US'}` : '');
      const templateId = reg.template || known.template || 'custom';
      const readiness = computeManualReadiness(slug, cp, obs, postingShelf);

      const publicVideos = (obs.videos || []).filter(v => v.status === 'public');
      const latestPublic = publicVideos
        .filter(v => v.publishedAt)
        .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] || null;
      const lastPublishedAt = latestPublic?.publishedAt || null;
      const daysSinceLastPublish = lastPublishedAt && Number.isFinite(Date.parse(lastPublishedAt))
        ? Math.max(0, Math.floor((clock().getTime() - Date.parse(lastPublishedAt)) / 86400000))
        : null;

      const fixed = Boolean(cp?.youtube_channel_id || slug === 'abyss-fieldnotes');

      return {
        id,
        slug: slug || null,
        kind: cp ? 'workspace' : (boardCh ? 'board' : 'youtube_unbound'),
        title,
        localName,
        youtubeTitle,
        youtubeHandle,
        youtubeThumbnail,
        youtubeSyncedAt: ytProfile?.syncedAt || reg.youtubeSyncedAt || null,
        nameSource,
        cp: cp || null,
        boardId: boardCh?.id || null,
        boardVersion: boardCh?.version ?? null,
        niche,
        color,
        template: templateId,
        assignedNode,
        yt: yt || null,
        authorized,
        fixed,
        canLink: Boolean(cp || boardCh) && !fixed && id !== yt,
        archived,
        archivedAt: reg.archivedAt || boardCh?.archivedAt || null,
        archivedReason: reg.archivedReason || boardCh?.archivedReason || '',
        removedFromApp,
        removedAt: reg.removedAt || null,
        schedule,
        scheduleSummary,
        readiness,
        lastPublishedAt,
        daysSinceLastPublish,
        publicVideoCount: publicVideos.length,
        subscriberCount: obs.statistics?.hiddenSubscriberCount ? null : (obs.statistics?.subscriberCount != null ? Number(obs.statistics.subscriberCount) : null),
        viewCount: obs.statistics?.viewCount != null ? Number(obs.statistics.viewCount) : null,
        studioUrl: yt ? `https://studio.youtube.com/channel/${yt}` : null,
        studioUploadUrl: yt ? `https://studio.youtube.com/channel/${yt}/videos/upload` : null,
        studioAnalyticsUrl: yt ? `https://studio.youtube.com/channel/${yt}/analytics/tab-overview/period-default` : null,
      };
    };

    for (const cp of workspaceRecords) {
      const reg = registry.channels[cp.slug] || {};
      const ytHint = cp.youtube_channel_id || (cp.slug === 'abyss-fieldnotes' ? PRIMARY_YOUTUBE_ID : (reg.youtubeId || links[cp.slug] || null));
      const boardCh = findBoardMatch(boardChannels, {slug: cp.slug, yt: ytHint, localName: cp.name, displayName: reg.displayName || reg.youtubeTitle});
      if (boardCh) matchedBoardIds.add(boardCh.id);
      entries.push(buildEntry({id: cp.slug, slug: cp.slug, cp, boardCh, ytDirect: null}));
    }

    for (const b of boardChannels) {
      if (matchedBoardIds.has(b.id)) continue;
      const id = 'board-' + b.id;
      entries.push(buildEntry({id, slug: b.slug || null, cp: null, boardCh: b, ytDirect: b.youtubeId || null}));
    }

    const boundYtIds = new Set(entries.filter(e => !e.removedFromApp && e.yt).map(e => e.yt));
    for (const p of connected) {
      if (!boundYtIds.has(p.id)) {
        entries.push(buildEntry({id: p.id, slug: null, cp: null, boardCh: null, ytDirect: p.id}));
      }
    }

    const active = entries.filter(e => !e.removedFromApp && !e.archived);
    const archived = entries.filter(e => !e.removedFromApp && e.archived);
    const removed = entries.filter(e => e.removedFromApp);
    const unboundYoutube = connected.filter(p => p.authorized && !entries.some(e => !e.removedFromApp && !e.archived && (e.cp || e.boardId) && e.yt === p.id));

    let list = active;
    if (includeArchived && includeRemoved) list = entries;
    else if (includeArchived) list = [...active, ...archived];
    else if (includeRemoved) list = [...active, ...removed];

    return {
      all: entries,
      list,
      active,
      archived,
      removed,
      unboundYoutube,
      youtubeConfigured: Boolean(ytState?.configured),
    };
  }

  function isChannelHiddenOrArchived(slug) {
    if (!slug) return false;
    const reg = readRegistry().channels[slug];
    if (reg?.archived || reg?.removedFromApp) return true;
    const boardDoc = board.read();
    const b = (boardDoc.channels || []).find(c => c.slug === slug);
    return Boolean(b?.archived);
  }

  function buildCalendar7Days(activeEntries) {
    const today = vnToday(clock);
    const days = [];
    for (let offset = 0; offset < 7; offset++) {
      const date = addDaysYmd(today, offset);
      const items = [];
      for (const ch of activeEntries) {
        if (ch.kind === 'youtube_unbound') continue;
        const hit = (ch.scheduleSummary?.upcoming || []).find(u => u.date === date);
        if (!hit) continue;
        items.push({
          id: ch.id,
          slug: ch.slug,
          title: ch.title,
          color: ch.color,
          assignedNode: ch.assignedNode,
          slotLabel: hit.slotLabel,
          kind: hit.kind,
          publishTimeVn: hit.publishTimeVn,
          readiness: ch.readiness.code,
          readinessLabel: ch.readiness.label,
          episode: ch.cp?.episode || null,
          reviewUrl: ch.readiness.reviewUrl,
        });
      }
      days.push({
        date,
        shortDate: shortDateVi(date),
        weekday: weekdayLabel(date),
        isToday: offset === 0,
        isTomorrow: offset === 1,
        label: offset === 0 ? 'Hôm nay' : (offset === 1 ? 'Ngày mai' : `${weekdayLabel(date)} ${shortDateVi(date)}`),
        items,
      });
    }
    return days;
  }

  function createChannel(input = {}) {
    const rawName = String(input.name || '').trim();
    if (!rawName || rawName.length > 80) fail('Nhập tên kênh (1–80 ký tự).');

    const templateId = CHANNEL_TEMPLATES.some(t => t.id === input.template) ? input.template : 'doc-25d';
    const template = CHANNEL_TEMPLATES.find(t => t.id === templateId);

    const slug = input.slug ? String(input.slug).trim().toLowerCase() : slugifyChannelName(rawName);
    if (!SLUG_RE.test(slug) || slug.length > 48 || RESERVED_SLUGS.has(slug)) {
      fail('Mã thư mục (slug) chỉ gồm chữ thường a-z, số 0-9 và dấu gạch ngang (vd: zero-alibi).');
    }

    const prefix = input.prefix ? String(input.prefix).trim().toUpperCase() : deriveEpisodePrefix(rawName, template.defaultPrefix);
    if (!PREFIX_RE.test(prefix)) {
      fail('Tiền tố mã tập phải gồm 2–6 chữ cái in hoa (vd: ZA, WC, RB).');
    }

    const ytId = parseYoutubeChannelId(input.youtubeId || input.youtube || '');
    if ((input.youtubeId || input.youtube) && !ytId) {
      fail('Mã kênh YouTube không hợp lệ (dùng UC… hoặc link /channel/UC…).');
    }

    const handle = input.handle ? normalizeHandle(input.handle) : '';
    const color = VALID_COLORS.has(input.color) ? input.color : template.color;
    const market = String(input.market || template.market).trim().slice(0, 40) || template.market;
    const language = String(input.language || template.language).trim().slice(0, 20) || template.language;
    const niche = String(input.niche || template.defaultNiche).trim().slice(0, 80) || template.defaultNiche;
    const assignedNode = VALID_NODES.has(input.assignedNode) ? input.assignedNode : template.defaultNode;

    const existing = resolveAllChannels({includeArchived: true, includeRemoved: true});
    const prevReg = readRegistry();
    const channelFolder = path.join(channelsDir, slug);
    const cpPath = path.join(channelFolder, 'checkpoint.json');

    if (fs.existsSync(cpPath)) {
      if (prevReg.channels[slug]?.archived || prevReg.channels[slug]?.removedFromApp) {
        fail(`Thư mục kênh "${slug}" đã tồn tại trên ổ đĩa ở trạng thái lưu trữ/đã ẩn. Hãy dùng chức năng Khôi phục kênh thay vì tạo trùng.`, 409);
      }
      fail(`Kênh với mã thư mục "${slug}" đã tồn tại.`, 409);
    }

    if (ytId && existing.active.some(c => (c.cp || c.boardId) && c.yt === ytId)) {
      fail(`Kênh YouTube ${ytId} đã được gắn cho một kênh khác đang hoạt động.`, 409);
    }

    const ytState = (() => { try { return getYoutubeStatus(); } catch { return {channels: []}; } })();
    const matchedYt = ytId ? (ytState.channels || []).find(c => c.id === ytId) : null;
    const effectiveHandle = handle || matchedYt?.handle || '';
    const effectiveTitle = (matchedYt?.authorized && matchedYt?.title && matchedYt.title !== ytId) ? matchedYt.title : rawName;

    const today = vnToday(clock);
    const episode = `${prefix}001`;
    const initialTitle = String(input.initialEpisodeTitle || `Tập khởi đầu ${effectiveTitle}`).trim().slice(0, 140);

    const checkpointRecord = {
      slug,
      name: effectiveTitle,
      prefix,
      date: today,
      episode,
      title: initialTitle,
      language,
      market,
      ...(ytId ? {youtube_channel_id: ytId} : {}),
      status: `${episode} · Kênh vừa khởi tạo từ Channel Manager v2 (${template.shortLabel}). Sẵn sàng lên đề tài & Gate 0.`,
      publication: 'Chưa xuất bản. Chủ kênh duyệt và đăng thủ công khi hoàn tất gói đăng tay.',
      next: `Bắt đầu nghiên cứu key đầu tiên cho ${episode}, chốt Gate 0 Packaging rồi mở phiên Codex bằng ./abyss-studio/Open-Channel.ps1 ${slug}.`,
      jobs: [],
      decisions: [
        `Khởi tạo kênh ${effectiveTitle} (${slug}, tiền tố ${prefix}) theo template ${template.label} (${template.engine}) trên máy phụ trách ${assignedNode}.`,
      ],
      queue: [],
      links: {},
    };

    const cpRaw = JSON.stringify(checkpointRecord, null, 2) + '\n';
    const cpHash16 = createHash('sha256').update(Buffer.from(cpRaw, 'utf8')).digest('hex').slice(0, 16);

    fs.mkdirSync(path.join(channelFolder, 'history'), {recursive: true});
    writeTextAtomic(cpPath, cpRaw);
    writeTextAtomic(path.join(channelFolder, 'CHECKPOINT.md'), renderCheckpointMarkdown(checkpointRecord));
    writeTextAtomic(path.join(channelFolder, 'history', `${today}-${episode}-${cpHash16}.json`), cpRaw);
    writeTextAtomic(path.join(channelFolder, 'WORKFLOW.md'), buildWorkflowTemplate({slug, name: effectiveTitle, template, market, language, assignedNode}));
    writeTextAtomic(path.join(channelFolder, 'AGENTS.md'), buildAgentsTemplate({slug, name: effectiveTitle, prefix, template, market, language, assignedNode, youtubeId: ytId}));
    writeTextAtomic(path.join(channelFolder, 'RENDER.md'), buildRenderTemplate({slug, name: effectiveTitle, template, language, market}));
    writeTextAtomic(path.join(channelFolder, 'MEMORY.md'), buildMemoryTemplate({slug, name: effectiveTitle, episode, title: initialTitle, template, assignedNode}));

    const schedule = normalizeSchedule(input.schedule || {}, {
      ...template.defaultSchedule,
      anchorDate: today,
      startDate: input.schedule?.startDate || today,
    });

    const reg = readRegistry();
    reg.channels[slug] = {
      slug,
      displayName: rawName,
      youtubeId: ytId || null,
      youtubeTitle: matchedYt?.authorized ? matchedYt.title : null,
      youtubeHandle: effectiveHandle || '',
      youtubeThumbnail: matchedYt?.thumbnail || '',
      youtubeSyncedAt: matchedYt?.syncedAt || null,
      template: template.id,
      niche,
      color,
      assignedNode,
      schedule,
      archived: false,
      removedFromApp: false,
      createdAt: clock().toISOString(),
      updatedAt: clock().toISOString(),
    };
    writeRegistry(reg);

    if (ytId) {
      const links = readLinks();
      links[slug] = ytId;
      writeLinks(links);
    }

    // Attach to channel-board.json automatically
    let boardChannel = null;
    try {
      const bDoc = board.read();
      const existingBoard = findBoardMatch(bDoc.channels || [], {slug, yt: ytId, localName: effectiveTitle, displayName: rawName});
      if (existingBoard) {
        boardChannel = board.syncChannelMetadata(c => c.id === existingBoard.id, {
          slug,
          name: effectiveTitle,
          niche,
          handle: effectiveHandle,
          color,
          youtubeId: ytId || null,
          youtubeTitle: matchedYt?.authorized ? matchedYt.title : null,
          assignedNode,
          archived: false,
        });
      } else {
        const newBoardId = randomUUID();
        board.mutate('channel.create', {
          id: newBoardId,
          slug,
          name: effectiveTitle,
          niche,
          handle: effectiveHandle,
          color,
          youtubeId: ytId || null,
          youtubeTitle: matchedYt?.authorized ? matchedYt.title : null,
          assignedNode,
        });
        boardChannel = board.read().channels.find(c => c.id === newBoardId) || null;
      }
    } catch {
      // If board already has a channel with same name, keep workspace created cleanly
    }

    onEmit('channels.changed', {action: 'channel.create', slug});
    onEmit('monitor.changed', {channel: slug, reason: 'channel-created'});
    onEmit('autopilot.changed', {channel: slug, reason: 'channel-created'});

    const resolved = resolveAllChannels({includeArchived: true}).all.find(c => c.id === slug);
    return {
      ok: true,
      channel: resolved,
      boardId: boardChannel?.id || resolved?.boardId || null,
      filesCreated: [
        `production/channels/${slug}/checkpoint.json`,
        `production/channels/${slug}/CHECKPOINT.md`,
        `production/channels/${slug}/WORKFLOW.md`,
        `production/channels/${slug}/AGENTS.md`,
        `production/channels/${slug}/RENDER.md`,
        `production/channels/${slug}/MEMORY.md`,
      ],
    };
  }

  function updateChannel(id, patch = {}) {
    if (!id || typeof id !== 'string') fail('Thiếu mã kênh cần cập nhật.');
    const resolved = resolveAllChannels({includeArchived: true});
    const target = resolved.all.find(c => c.id === id || c.slug === id || (c.boardId && (`board-${c.boardId}` === id || c.boardId === id)));
    if (!target) fail('Không tìm thấy kênh cần cập nhật.', 404);

    const key = target.slug || target.id;
    const reg = readRegistry();
    const prev = reg.channels[key] || {};
    const known = target.slug ? (DEFAULT_KNOWN_CHANNELS[target.slug] || {}) : {};
    const next = {
      ...prev,
      slug: target.slug || null,
      updatedAt: clock().toISOString(),
    };

    if (patch.displayName !== undefined || patch.name !== undefined) {
      const val = String(patch.displayName ?? patch.name ?? '').trim();
      if (val.length > 80) fail('Tên hiển thị tối đa 80 ký tự.');
      if (val) next.displayName = val;
      else delete next.displayName;
    }
    if (patch.niche !== undefined) {
      next.niche = String(patch.niche || '').trim().slice(0, 80);
    }
    if (patch.handle !== undefined) {
      next.youtubeHandle = patch.handle ? normalizeHandle(patch.handle) : '';
    }
    if (patch.color !== undefined) {
      if (!VALID_COLORS.has(patch.color)) fail('Màu nhận diện không hợp lệ.');
      next.color = patch.color;
    }
    if (patch.assignedNode !== undefined) {
      if (!VALID_NODES.has(patch.assignedNode)) fail('Máy phụ trách không hợp lệ.');
      next.assignedNode = patch.assignedNode;
    }
    if (patch.schedule !== undefined && patch.schedule && typeof patch.schedule === 'object') {
      next.schedule = normalizeSchedule(patch.schedule, prev.schedule || known.schedule || {});
    }

    if (patch.youtubeId !== undefined) {
      const rawYt = String(patch.youtubeId || '').trim();
      if (!rawYt) {
        if (target.fixed) fail('Kênh có liên kết cố định trong checkpoint.json, không thể gỡ trực tiếp tại đây.', 409);
        next.youtubeId = null;
        delete next.youtubeTitle;
        const links = readLinks();
        delete links[target.id];
        if (target.slug) delete links[target.slug];
        writeLinks(links);
      } else {
        const parsedYt = parseYoutubeChannelId(rawYt);
        if (!parsedYt) fail('Mã YouTube UC không hợp lệ.');
        if (resolved.active.some(c => c.id !== target.id && (c.cp || c.boardId) && c.yt === parsedYt)) {
          fail('Mã kênh YouTube này đã gắn cho kênh khác.', 409);
        }
        next.youtubeId = parsedYt;
        const ytState = (() => { try { return getYoutubeStatus(); } catch { return {channels: []}; } })();
        const matchedYt = (ytState.channels || []).find(c => c.id === parsedYt);
        if (matchedYt?.authorized && matchedYt.title && matchedYt.title !== parsedYt) {
          next.youtubeTitle = matchedYt.title;
          if (matchedYt.handle) next.youtubeHandle = matchedYt.handle;
          if (matchedYt.thumbnail) next.youtubeThumbnail = matchedYt.thumbnail;
          next.youtubeSyncedAt = matchedYt.syncedAt || clock().toISOString();
        }
        const links = readLinks();
        links[key] = parsedYt;
        writeLinks(links);
      }
    }

    reg.channels[key] = next;
    writeRegistry(reg);

    if (target.boardId) {
      board.syncChannelMetadata(c => c.id === target.boardId, {
        slug: target.slug || undefined,
        name: next.youtubeTitle || next.displayName || undefined,
        niche: next.niche || undefined,
        handle: next.youtubeHandle !== undefined ? next.youtubeHandle : undefined,
        color: next.color || undefined,
        youtubeId: next.youtubeId !== undefined ? next.youtubeId : undefined,
        youtubeTitle: next.youtubeTitle !== undefined ? next.youtubeTitle : undefined,
        assignedNode: next.assignedNode || undefined,
      });
    }

    onEmit('channels.changed', {action: 'channel.update', channel: key});
    onEmit('monitor.changed', {channel: key, reason: 'channel-updated'});
    onEmit('autopilot.changed', {channel: key, reason: 'channel-updated'});

    const updated = resolveAllChannels({includeArchived: true}).all.find(c => c.id === target.id);
    return {ok: true, channel: updated};
  }

  function archiveChannel(id, {reason = ''} = {}) {
    if (!id || typeof id !== 'string') fail('Thiếu mã kênh cần lưu trữ.');
    const resolved = resolveAllChannels({includeArchived: true});
    const target = resolved.all.find(c => c.id === id || c.slug === id || (c.boardId && (`board-${c.boardId}` === id || c.boardId === id)));
    if (!target) fail('Không tìm thấy kênh cần lưu trữ.', 404);
    if (target.kind === 'youtube_unbound') fail('Kênh YouTube chưa gắn không gian xưởng không cần lưu trữ. Bạn có thể ngắt kết nối OAuth trong mục Cài đặt YouTube.', 400);

    const remainingActive = resolved.active.filter(c => c.id !== target.id && (c.cp || c.boardId));
    if (remainingActive.length === 0) {
      fail('Cần giữ lại ít nhất 1 kênh đang hoạt động trên App.', 409);
    }

    const key = target.slug || target.id;
    const now = clock().toISOString();
    const reg = readRegistry();
    reg.channels[key] = {
      ...(reg.channels[key] || {}),
      slug: target.slug || null,
      archived: true,
      archivedAt: now,
      archivedReason: String(reason || '').trim().slice(0, 240),
      updatedAt: now,
    };
    writeRegistry(reg);

    if (target.boardId) {
      try {
        board.mutate('channel.archive', {id: target.boardId, reason});
      } catch {}
    }

    onEmit('channels.changed', {action: 'channel.archive', channel: key});
    onEmit('monitor.changed', {channel: key, reason: 'channel-archived'});
    onEmit('autopilot.changed', {channel: key, reason: 'channel-archived'});

    return {
      ok: true,
      archived: true,
      channelId: target.id,
      slug: target.slug,
      productionPreserved: true,
      nextActiveChannel: remainingActive[0]?.id || 'abyss-fieldnotes',
    };
  }

  function restoreChannel(id) {
    if (!id || typeof id !== 'string') fail('Thiếu mã kênh cần khôi phục.');
    const resolved = resolveAllChannels({includeArchived: true, includeRemoved: true});
    const target = resolved.all.find(c => c.id === id || c.slug === id || (c.boardId && (`board-${c.boardId}` === id || c.boardId === id)));
    if (!target) fail('Không tìm thấy kênh cần khôi phục.', 404);

    const key = target.slug || target.id;
    const now = clock().toISOString();
    const reg = readRegistry();
    const prev = reg.channels[key] || {};
    reg.channels[key] = {
      ...prev,
      slug: target.slug || null,
      archived: false,
      archivedAt: null,
      archivedReason: '',
      removedFromApp: false,
      removedAt: null,
      updatedAt: now,
    };
    writeRegistry(reg);

    if (target.boardId) {
      try {
        board.mutate('channel.restore', {id: target.boardId});
      } catch {}
    }

    onEmit('channels.changed', {action: 'channel.restore', channel: key});
    onEmit('monitor.changed', {channel: key, reason: 'channel-restored'});
    onEmit('autopilot.changed', {channel: key, reason: 'channel-restored'});

    const restored = resolveAllChannels({includeArchived: true}).all.find(c => c.id === target.id);
    return {ok: true, restored: true, channel: restored};
  }

  function deleteChannelFromApp(id, {reason = ''} = {}) {
    if (!id || typeof id !== 'string') fail('Thiếu mã kênh cần xóa khỏi App.');
    const resolved = resolveAllChannels({includeArchived: true});
    const target = resolved.all.find(c => c.id === id || c.slug === id || (c.boardId && (`board-${c.boardId}` === id || c.boardId === id)));
    if (!target) fail('Không tìm thấy kênh cần gỡ khỏi App.', 404);
    if (target.kind === 'youtube_unbound') fail('Dùng Cài đặt YouTube để ngắt kết nối OAuth của tài khoản này.', 400);

    const remainingActive = resolved.active.filter(c => c.id !== target.id && (c.cp || c.boardId));
    if (!target.archived && remainingActive.length === 0) {
      fail('Cần giữ lại ít nhất 1 kênh đang hoạt động trên App.', 409);
    }

    const key = target.slug || target.id;
    const now = clock().toISOString();

    // Save non-destructive snapshot of App metadata & board tasks before removing from App UI
    const bDoc = board.read();
    const boardRow = target.boardId ? (bDoc.channels || []).find(c => c.id === target.boardId) : null;
    const boardTasks = target.boardId ? (bDoc.tasks || []).filter(t => t.channelId === target.boardId) : [];
    const backupFile = path.join(archiveBackupDir, `${key}-${now.replace(/[:.]/g, '-')}.json`);
    atomicWriteJSON(backupFile, {
      removedAt: now,
      reason: String(reason || '').trim().slice(0, 240),
      channelId: target.id,
      slug: target.slug,
      title: target.title,
      localName: target.localName,
      youtubeId: target.yt,
      productionDirUntouched: target.slug ? `production/channels/${target.slug}` : null,
      boardChannel: boardRow,
      boardTasks,
    });

    // Mark hidden/removed in registry — NEVER deletes a single file inside production/!
    const reg = readRegistry();
    reg.channels[key] = {
      ...(reg.channels[key] || {}),
      slug: target.slug || null,
      archived: false,
      removedFromApp: true,
      removedAt: now,
      removedReason: String(reason || '').trim().slice(0, 240),
      updatedAt: now,
    };
    writeRegistry(reg);

    // Unlink channel-links.json entry so background observer stops polling it
    const links = readLinks();
    if (links[target.id] || (target.slug && links[target.slug])) {
      delete links[target.id];
      if (target.slug) delete links[target.slug];
      writeLinks(links);
    }

    // Remove from channel-board.json cleanly (tasks archived inside channel-board.json + backup file)
    if (target.boardId) {
      try {
        board.mutate('channel.delete', {id: target.boardId});
      } catch {}
    }

    onEmit('channels.changed', {action: 'channel.delete', channel: key});
    onEmit('monitor.changed', {channel: key, reason: 'channel-removed'});
    onEmit('autopilot.changed', {channel: key, reason: 'channel-removed'});

    return {
      ok: true,
      deletedFromApp: true,
      productionPreserved: true,
      channelId: target.id,
      slug: target.slug,
      backupPath: path.relative(baseDataRoot, backupFile).replace(/\\/g, '/'),
      nextActiveChannel: remainingActive[0]?.id || resolved.active.find(c => c.id !== target.id)?.id || 'abyss-fieldnotes',
    };
  }

  async function syncYoutubeNames({channel = null, liveApi = true} = {}) {
    const before = resolveAllChannels({includeArchived: true});
    let targetYtIds = null;
    if (channel) {
      if (YT_ID_RE.test(channel)) {
        targetYtIds = [channel];
      } else {
        const hit = before.all.find(c => c.id === channel || c.slug === channel);
        if (!hit) fail('Không tìm thấy kênh cần đồng bộ tên.', 404);
        if (!hit.yt) fail('Kênh này chưa gắn mã YouTube OAuth.', 409);
        targetYtIds = [hit.yt];
      }
    }

    let apiResult = {ok: true, updated: [], errors: []};
    if (liveApi && typeof syncYoutubeFn === 'function') {
      try {
        apiResult = (await syncYoutubeFn(targetYtIds)) || {ok: true, updated: [], errors: []};
      } catch (err) {
        apiResult = {ok: false, updated: [], errors: [{id: targetYtIds?.[0] || 'all', error: err.message}]};
      }
    }

    const afterProfiles = (() => {
      try { return getYoutubeStatus().channels || []; } catch { return []; }
    })();
    const ytMap = new Map(afterProfiles.map(p => [p.id, p]));
    for (const u of apiResult.updated || []) {
      if (u?.id) {
        const prev = ytMap.get(u.id) || {id: u.id, authorized: true};
        ytMap.set(u.id, {
          ...prev,
          title: u.title || prev.title,
          handle: u.handle ?? prev.handle ?? '',
          thumbnail: u.thumbnail ?? prev.thumbnail ?? '',
          syncedAt: u.syncedAt || clock().toISOString(),
          authorized: true,
        });
      }
    }

    const reg = readRegistry();
    const syncedChannels = [];
    const now = clock().toISOString();

    for (const ch of before.all) {
      if (!ch.yt || ch.removedFromApp) continue;
      if (targetYtIds && !targetYtIds.includes(ch.yt)) continue;
      const ytProf = ytMap.get(ch.yt);
      const obs = readJSON(path.join(baseData, 'channel-observations', `${ch.yt}.json`), {}) || {};
      const realTitle = (ytProf?.authorized && ytProf?.title && ytProf.title !== ch.yt)
        ? ytProf.title.trim()
        : (obs.channelTitle || null);
      if (!realTitle) continue;

      const realHandle = ytProf?.handle || obs.channelHandle || ch.youtubeHandle || '';
      const realThumb = ytProf?.thumbnail || obs.channelThumbnail || ch.youtubeThumbnail || '';
      const key = ch.slug || ch.id;
      const prev = reg.channels[key] || {};
      const previousTitle = ch.title;

      reg.channels[key] = {
        ...prev,
        slug: ch.slug || null,
        youtubeId: ch.yt,
        youtubeTitle: realTitle,
        youtubeHandle: realHandle,
        youtubeThumbnail: realThumb,
        youtubeSyncedAt: ytProf?.syncedAt || now,
        updatedAt: now,
      };

      if (ch.boardId) {
        board.syncChannelMetadata(b => b.id === ch.boardId, {
          slug: ch.slug || undefined,
          youtubeId: ch.yt,
          youtubeTitle: realTitle,
          handle: realHandle || undefined,
          // Keep board channel name aligned with real YouTube name when linked cleanly via slug
          name: realTitle,
        });
      }

      syncedChannels.push({
        id: ch.id,
        slug: ch.slug,
        yt: ch.yt,
        previousTitle,
        title: realTitle,
        handle: realHandle,
        changed: previousTitle !== realTitle,
      });
    }

    writeRegistry(reg);
    onEmit('channels.changed', {action: 'channel.sync-youtube', count: syncedChannels.length});
    onEmit('monitor.changed', {reason: 'youtube-names-synced', count: syncedChannels.length});
    onEmit('autopilot.changed', {reason: 'youtube-names-synced', count: syncedChannels.length});

    const refreshed = resolveAllChannels({includeArchived: true});
    return {
      ok: true,
      synced: syncedChannels,
      updatedCount: syncedChannels.length,
      errors: apiResult.errors || [],
      unboundYoutube: refreshed.unboundYoutube,
    };
  }

  function getCatalogSnapshot() {
    const resolved = resolveAllChannels({includeArchived: true});
    const calendar7d = buildCalendar7Days(resolved.active);
    return {
      at: clock().toISOString(),
      today: vnToday(clock),
      templates: CHANNEL_TEMPLATES,
      channels: resolved.active,
      archived: resolved.archived,
      unboundYoutube: resolved.unboundYoutube,
      youtubeConfigured: resolved.youtubeConfigured,
      calendar7d,
    };
  }

  return {
    templates: CHANNEL_TEMPLATES,
    readRegistry,
    resolveAllChannels,
    isChannelHiddenOrArchived,
    buildCalendar7Days,
    createChannel,
    updateChannel,
    archiveChannel,
    restoreChannel,
    deleteChannelFromApp,
    syncYoutubeNames,
    getCatalogSnapshot,
  };
}

export const channelManager = createChannelManager();
