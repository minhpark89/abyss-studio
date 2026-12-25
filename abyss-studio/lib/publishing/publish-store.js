/* Unified Multi-Platform Publish Ledger (v1.6.0).
 * Stores idempotent per-destination publishing receipts, 5 North-Star metric slots,
 * 3-color health badges, and mirrors YouTube private-draft receipts with data/posting-drafts.json. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {data} from '../config.js';
import {atomicWriteJSON} from '../atomic-fs.js';
import {getChannelDraftReceipts, recordDraftReceipt} from '../posting-shelf.js';

export const VALID_LEDGER_STATUSES = Object.freeze([
  'queued',
  'uploading',
  'draft_ready',
  'manual_opened',
  'needs_human',
  'scheduled',
  'published',
  'skipped',
  'vault_not_configured',
  'error',
]);

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function ledgerFilePath(baseData = data) {
  return path.join(baseData, 'publish-ledger.json');
}

export function draftsMirrorPath(baseData = data) {
  return path.join(baseData, 'posting-drafts.json');
}

export function makeIdempotencyKey({sourceHash = '', channel = '', episodeKey = '', destinationId = '', mode = '', slot = 'default'} = {}) {
  const raw = [
    String(sourceHash || '').trim(),
    String(channel || '').trim().toLowerCase(),
    String(episodeKey || '').trim(),
    String(destinationId || '').trim(),
    String(mode || '').trim().toLowerCase(),
    String(slot || 'default').trim(),
  ].join('|');
  return createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 24);
}

export function normalizeMetrics(raw = {}) {
  const num = v => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  return {
    hold3s: num(raw.hold3s),             // 3-second hold / Stayed-to-Watch (%)
    apvPct: num(raw.apvPct),             // Average Percentage Viewed (%)
    sharesRate: num(raw.sharesRate),     // Shares / Reach (%)
    engagedRatio: num(raw.engagedRatio), // YT Shorts Engaged Views / Public Views (0..1 or %)
    bridgeCtr: num(raw.bridgeCtr),       // Shorts -> Long bridge CTR (%)
  };
}

export function computeHealthBadge(metrics, platform = 'youtube') {
  const m = normalizeMetrics(metrics || {});
  const values = Object.values(m).filter(v => v !== null);
  if (!values.length) return 'none';

  const holdGreen = platform === 'youtube' ? 80 : 60;
  const holdYellow = platform === 'youtube' ? 65 : 45;

  let score = 0;
  let checks = 0;

  if (m.hold3s !== null) {
    checks += 1;
    if (m.hold3s >= holdGreen) score += 2;
    else if (m.hold3s >= holdYellow) score += 1;
  }
  if (m.apvPct !== null) {
    checks += 1;
    if (m.apvPct >= 85) score += 2;
    else if (m.apvPct >= 65) score += 1;
  }
  if (m.sharesRate !== null) {
    checks += 1;
    if (m.sharesRate >= 1.0) score += 2;
    else if (m.sharesRate >= 0.4) score += 1;
  }
  if (m.engagedRatio !== null) {
    const pct = m.engagedRatio <= 1 ? m.engagedRatio * 100 : m.engagedRatio;
    checks += 1;
    if (pct >= 60) score += 2;
    else if (pct >= 40) score += 1;
  }
  if (m.bridgeCtr !== null) {
    checks += 1;
    if (m.bridgeCtr >= 1.5) score += 2;
    else if (m.bridgeCtr >= 0.6) score += 1;
  }

  if (!checks) return 'none';
  const avg = score / checks;
  if (avg >= 1.5) return 'green';
  if (avg >= 0.8) return 'yellow';
  return 'red';
}

export function readLedgerDoc(baseData = data) {
  const doc = readJsonSafe(ledgerFilePath(baseData), null);
  if (!doc || typeof doc !== 'object') {
    return {schema: 1, channels: {}, idempotency: {}};
  }
  return {
    schema: 1,
    channels: doc.channels && typeof doc.channels === 'object' ? doc.channels : {},
    idempotency: doc.idempotency && typeof doc.idempotency === 'object' ? doc.idempotency : {},
    updatedAt: doc.updatedAt || null,
  };
}

function writeLedgerDoc(doc, baseData = data) {
  const next = {
    schema: 1,
    channels: doc.channels || {},
    idempotency: doc.idempotency || {},
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJSON(ledgerFilePath(baseData), next);
  return next;
}

export function findByIdempotencyKey(idempotencyKey, {baseData = data} = {}) {
  if (!idempotencyKey) return null;
  const doc = readLedgerDoc(baseData);
  return doc.idempotency[idempotencyKey] || null;
}

export function upsertLedgerEntry({
  channel,
  episodeKey,
  destinationId,
  platform = 'youtube',
  mode = 'manual',
  status = 'draft_ready',
  visibility = 'draft',
  pct = null,
  stage = '',
  idempotencyKey = '',
  remoteId = '',
  externalUrl = '',
  handoffUrl = null,
  note = '',
  error = null,
  metrics = undefined,
  title = '',
  mirrorLegacyDraft = false,
} = {}, {baseData = data} = {}) {
  const slug = String(channel || '').trim().toLowerCase();
  const epKey = String(episodeKey || '').trim();
  const destId = String(destinationId || '').trim();
  if (!slug || !epKey || !destId) {
    throw Object.assign(new Error('Thiếu thông tin channel, episodeKey hoặc destinationId để lưu biên nhận.'), {status: 400});
  }
  const normalizedStatus = VALID_LEDGER_STATUSES.includes(status) ? status : 'error';

  const doc = readLedgerDoc(baseData);
  if (!doc.channels[slug] || typeof doc.channels[slug] !== 'object') doc.channels[slug] = {};
  if (!doc.channels[slug][epKey] || typeof doc.channels[slug][epKey] !== 'object') doc.channels[slug][epKey] = {};

  const prev = doc.channels[slug][epKey][destId] || {};
  const now = new Date().toISOString();
  const mergedMetrics = metrics !== undefined ? normalizeMetrics({...prev.metrics, ...metrics}) : normalizeMetrics(prev.metrics || {});
  const health = computeHealthBadge(mergedMetrics, platform || prev.platform || 'youtube');

  const entry = {
    destinationId: destId,
    platform: platform || prev.platform || 'youtube',
    mode: mode || prev.mode || 'manual',
    status: normalizedStatus,
    visibility: visibility || prev.visibility || (platform === 'youtube' ? 'private' : 'draft'),
    pct: Number.isFinite(Number(pct)) ? Number(pct) : (normalizedStatus === 'draft_ready' || normalizedStatus === 'published' ? 100 : (prev.pct ?? 0)),
    stage: stage || prev.stage || normalizedStatus,
    idempotencyKey: idempotencyKey || prev.idempotencyKey || '',
    remoteId: remoteId || prev.remoteId || '',
    externalUrl: externalUrl || prev.externalUrl || '',
    handoffUrl: handoffUrl !== undefined ? handoffUrl : (prev.handoffUrl || null),
    note: note !== undefined && note !== '' ? String(note).slice(0, 400) : (prev.note || ''),
    error: error !== undefined ? (error ? String(error).slice(0, 400) : null) : (prev.error || null),
    metrics: mergedMetrics,
    health,
    createdAt: prev.createdAt || now,
    updatedAt: now,
  };

  doc.channels[slug][epKey][destId] = entry;
  if (entry.idempotencyKey) {
    doc.idempotency[entry.idempotencyKey] = {
      channel: slug,
      episodeKey: epKey,
      destinationId: destId,
      status: entry.status,
      remoteId: entry.remoteId,
      externalUrl: entry.externalUrl,
      updatedAt: now,
    };
  }
  writeLedgerDoc(doc, baseData);

  // Backward-compatible mirror for YouTube private drafts into data/posting-drafts.json
  if (mirrorLegacyDraft && entry.platform === 'youtube' && entry.remoteId) {
    recordDraftReceipt(slug, epKey, {
      videoId: entry.remoteId,
      studioUrl: entry.externalUrl || `https://studio.youtube.com/video/${entry.remoteId}/edit`,
      watchUrl: `https://www.youtube.com/watch?v=${entry.remoteId}`,
      title: title || '',
    }, draftsMirrorPath(baseData));
  }

  return entry;
}

export function getEpisodeLedger(channel, episodeKey, {destinations = [], baseData = data} = {}) {
  const slug = String(channel || '').trim().toLowerCase();
  const epKey = String(episodeKey || '').trim();
  const doc = readLedgerDoc(baseData);
  const rawEntries = (epKey && doc.channels[slug]?.[epKey]) ? {...doc.channels[slug][epKey]} : {};

  // Hydrate legacy YouTube draft receipt from data/posting-drafts.json if not yet mirrored in ledger
  if (epKey) {
    const legacyDrafts = getChannelDraftReceipts(slug, draftsMirrorPath(baseData));
    const legacy = legacyDrafts?.[epKey];
    if (legacy && legacy.videoId) {
      const ytDest = destinations.find(d => d.platform === 'youtube');
      const ytKey = ytDest?.id || `yt-${slug}`;
      if (!rawEntries[ytKey]) {
        rawEntries[ytKey] = {
          destinationId: ytKey,
          platform: 'youtube',
          mode: 'api',
          status: 'draft_ready',
          visibility: 'private',
          pct: 100,
          stage: 'done',
          idempotencyKey: '',
          remoteId: legacy.videoId,
          externalUrl: legacy.studioUrl || `https://studio.youtube.com/video/${legacy.videoId}/edit`,
          handoffUrl: null,
          note: 'Đồng bộ từ biên nhận Nháp YouTube (private).',
          error: null,
          metrics: normalizeMetrics({}),
          health: 'none',
          createdAt: legacy.recordedAt || null,
          updatedAt: legacy.recordedAt || null,
        };
      }
    }
  }

  return {
    channel: slug,
    episodeKey: epKey,
    entries: rawEntries,
  };
}

export function getChannelPlatformSummary(channel, episodeKey, {destinations = [], baseData = data} = {}) {
  const ledger = getEpisodeLedger(channel, episodeKey, {destinations, baseData});
  const byPlatform = {
    youtube: 'none',
    facebook_reels: 'none',
    facebook_profile_reels: 'none',
    instagram_reels: 'none',
    tiktok: 'none',
  };
  const rank = {none: 0, error: 1, vault_not_configured: 1, needs_human: 2, manual_opened: 3, uploading: 3, queued: 3, draft_ready: 4, scheduled: 5, published: 6};
  for (const entry of Object.values(ledger.entries)) {
    const p = entry.platform;
    if (!(p in byPlatform)) continue;
    if ((rank[entry.status] || 0) >= (rank[byPlatform[p]] || 0)) {
      byPlatform[p] = entry.status;
    }
  }
  return byPlatform;
}

export function normalizeCalendarDotState(rawStatus) {
  const st = String(rawStatus || '').toLowerCase();
  if (st === 'published') return 'published';
  if (st === 'scheduled') return 'scheduled';
  if (st === 'draft_ready' || st === 'uploading' || st === 'queued' || st === 'manual_opened') return 'draft';
  return 'pending';
}

export function buildCalendarDotsForChannel(channel, {episodeKey = '', destinations = [], baseData = data} = {}) {
  const enabledPlatforms = [];
  for (const d of destinations) {
    if (d.enabled === false) continue;
    const p = d.platform === 'facebook_profile_reels' ? 'facebook_reels' : d.platform;
    if (!enabledPlatforms.includes(p)) enabledPlatforms.push(p);
  }
  if (!enabledPlatforms.length) enabledPlatforms.push('youtube', 'facebook_reels', 'tiktok');

  const doc = readLedgerDoc(baseData);
  const slug = String(channel || '').trim().toLowerCase();
  const chEpisodes = doc.channels[slug] || {};
  const targetEp = episodeKey || Object.keys(chEpisodes).sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))[0] || '';
  const summary = getChannelPlatformSummary(slug, targetEp, {destinations, baseData});

  const latestByPlatform = {};
  for (const p of enabledPlatforms) {
    if (p === 'facebook_reels') {
      const fbDot = normalizeCalendarDotState(summary.facebook_reels);
      const fbpDot = normalizeCalendarDotState(summary.facebook_profile_reels);
      const order = {pending: 0, draft: 1, scheduled: 2, published: 3};
      latestByPlatform[p] = (order[fbpDot] > order[fbDot]) ? fbpDot : fbDot;
    } else {
      latestByPlatform[p] = normalizeCalendarDotState(summary[p]);
    }
  }
  return {
    episodeKey: targetEp || null,
    platforms: enabledPlatforms,
    latestByPlatform,
  };
}
