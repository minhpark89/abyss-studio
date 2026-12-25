/* Multi-Platform Destination Registry for Abyss Omni-Post Hub (v1.6.x).
 * Stores per-channel publishing destinations (YouTube, Facebook Page Reels, Facebook Personal Profile Reels,
 * TikTok, and opt-in Instagram Reels) in data/publish-destinations.json.
 * Default auto-seed: YouTube + Facebook Page + Facebook Cá nhân + TikTok (Instagram hidden until explicitly added). */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {data, nodeId} from '../config.js';
import {atomicWriteJSON} from '../atomic-fs.js';
import {channelManager} from '../channel-manager.js';
import {chromeSettings} from '../channel-chrome.js';
import {youtubeStatus} from '../youtube-dashboard.js';

export const VALID_PLATFORMS = Object.freeze([
  'youtube',
  'facebook_reels',
  'facebook_profile_reels',
  'instagram_reels',
  'tiktok',
]);

export const VALID_MODES = Object.freeze(['api', 'chrome_ai', 'manual']);

const PLATFORM_META = {
  youtube: {
    name: 'YouTube',
    shortName: 'YT',
    aspectRule: 'any',
    defaultVisibility: 'private',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    uploadUrl: ytId => (ytId ? `https://studio.youtube.com/channel/${ytId}/videos/upload` : 'https://studio.youtube.com/'),
  },
  facebook_reels: {
    name: 'Facebook Page (Reels)',
    shortName: 'FB',
    aspectRule: 'vertical_9_16',
    defaultVisibility: 'draft',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    uploadUrl: () => 'https://business.facebook.com/latest/reels_composer',
  },
  facebook_profile_reels: {
    name: 'Facebook Cá nhân (Reels)',
    shortName: 'FBP',
    aspectRule: 'vertical_9_16',
    defaultVisibility: 'draft',
    supportedModes: ['chrome_ai', 'manual'], // Official Meta API does NOT support personal profiles
    uploadUrl: () => 'https://www.facebook.com/reels/create',
  },
  instagram_reels: {
    name: 'Instagram Reels',
    shortName: 'IG',
    aspectRule: 'vertical_9_16',
    defaultVisibility: 'draft',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    uploadUrl: () => 'https://business.facebook.com/latest/reels_composer',
    directUrl: 'https://www.instagram.com/',
  },
  tiktok: {
    name: 'TikTok',
    shortName: 'TT',
    aspectRule: 'vertical_9_16',
    defaultVisibility: 'inbox_draft',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    uploadUrl: () => 'https://www.tiktok.com/tiktokstudio/upload',
  },
};

function fail(message, status = 400, code = undefined) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function destinationsFilePath(baseData = data) {
  return path.join(baseData, 'publish-destinations.json');
}

export function normalizeSlug(channelSlug) {
  const slug = String(channelSlug || '').trim().toLowerCase();
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    throw fail('Mã kênh không hợp lệ.', 400, 'invalid_channel');
  }
  return slug;
}

export function platformUploadUrl(platform, destination = {}, channelYt = null) {
  const meta = PLATFORM_META[platform];
  if (!meta) return 'https://studio.youtube.com/';
  if (platform === 'youtube') {
    const yt = destination?.accountRef && /^UC[A-Za-z0-9_-]{22}$/.test(destination.accountRef)
      ? destination.accountRef
      : channelYt;
    return meta.uploadUrl(yt);
  }
  if (platform === 'instagram_reels' && destination?.useDirectInstagramWeb) {
    return meta.directUrl;
  }
  return meta.uploadUrl();
}

export function chromeTargetForPlatform(platform, destination = {}) {
  if (platform === 'youtube') return 'studio';
  if (platform === 'facebook_reels') return 'meta-suite';
  if (platform === 'facebook_profile_reels') return 'facebook-profile-reels';
  if (platform === 'instagram_reels') {
    return destination?.useDirectInstagramWeb ? 'instagram' : 'meta-suite';
  }
  if (platform === 'tiktok') return 'tiktok-studio';
  return 'studio';
}

function normalizeDestinationId(rawId, platform, slug) {
  const cleaned = String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (cleaned) return cleaned;
  const prefix = PLATFORM_META[platform]?.shortName?.toLowerCase() || 'dest';
  return `${prefix}-${slug}-${randomUUID().slice(0, 6)}`;
}

export function sanitizeDestination(raw, {slug, defaultNode = 'local', fallbackChromeProfileId = ''} = {}) {
  if (!raw || typeof raw !== 'object') {
    throw fail('Cấu hình đích xuất bản không hợp lệ.', 400, 'invalid_destination');
  }
  const platform = String(raw.platform || '').trim().toLowerCase();
  if (!VALID_PLATFORMS.includes(platform)) {
    throw fail(`Nền tảng không hỗ trợ: ${platform || '(trống)'}.`, 400, 'invalid_platform');
  }

  const meta = PLATFORM_META[platform];
  const rawMode = String(raw.defaultMode || '').trim().toLowerCase();
  let defaultMode = VALID_MODES.includes(rawMode) ? rawMode : (platform === 'youtube' ? 'api' : 'manual');

  // facebook_profile_reels NEVER supports official API (Meta Graph API is Pages only)
  if (!meta.supportedModes.includes(defaultMode)) {
    if (platform === 'facebook_profile_reels' && rawMode === 'api') {
      throw fail(
        'Facebook Cá nhân (Reels) không có Official API từ Meta — chỉ hỗ trợ AI Chrome (Chrome riêng) hoặc Đăng tay.',
        400,
        'unsupported_platform_mode',
      );
    }
    defaultMode = 'manual';
  }

  const chromeProfileId = String(raw.chromeProfileId ?? fallbackChromeProfileId ?? '').trim();
  // HARD SAFETY GUARD: personal PC Chrome profiles (pc-chrome-*) can NEVER be selected for AI Chrome automation.
  if (defaultMode === 'chrome_ai' && chromeProfileId.toLowerCase().startsWith('pc-chrome-')) {
    throw fail(
      'Cấm bật AI Chrome trên hồ sơ Chrome cá nhân của PC (pc-chrome-*). Hãy chọn hồ sơ Chrome riêng (dedicated) hoặc chuyển sang Đăng tay.',
      403,
      'personal_chrome_forbidden',
    );
  }

  const label = String(raw.label || '').trim().slice(0, 80) || `${meta.name} · ${slug}`;
  const accountRef = String(raw.accountRef || '').trim().slice(0, 120);
  const rawNode = String(raw.assignedNode || defaultNode || 'local').trim().toLowerCase().slice(0, 64);
  const assignedNode = rawNode && /^[a-z0-9-]+$/.test(rawNode) ? rawNode : 'local';
  const metaBundleGroup = (platform === 'facebook_reels' || platform === 'instagram_reels')
    ? String(raw.metaBundleGroup || (chromeProfileId ? `meta-${chromeProfileId}` : '')).trim().slice(0, 64) || null
    : null;

  // IG Graph API has NO draft mode; allowDirectPublishApi defaults strictly to false.
  const allowDirectPublishApi = platform === 'instagram_reels' ? raw.allowDirectPublishApi === true : false;
  if (platform === 'instagram_reels' && defaultMode === 'api' && !allowDirectPublishApi) {
    defaultMode = 'manual';
  }

  return {
    id: normalizeDestinationId(raw.id, platform, slug),
    platform,
    label,
    accountRef,
    chromeProfileId,
    assignedNode,
    defaultMode,
    supportedModes: [...meta.supportedModes],
    defaultVisibility: meta.defaultVisibility,
    allowDirectPublishApi,
    metaBundleGroup,
    useDirectInstagramWeb: platform === 'instagram_reels' ? raw.useDirectInstagramWeb === true : false,
    enabled: raw.enabled !== false,
    updatedAt: new Date().toISOString(),
  };
}

function readRegistryDoc(baseData = data) {
  const fp = destinationsFilePath(baseData);
  const doc = readJsonSafe(fp, null);
  if (!doc || typeof doc !== 'object') return {schema: 2, channels: {}};
  return {
    schema: Number(doc.schema || 1),
    channels: doc.channels && typeof doc.channels === 'object' ? doc.channels : {},
    updatedAt: doc.updatedAt || null,
  };
}

function writeRegistryDoc(doc, baseData = data) {
  const fp = destinationsFilePath(baseData);
  const next = {
    schema: 2,
    channels: doc.channels || {},
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJSON(fp, next);
  return next;
}

function resolveChromeInventorySafe(slug, chromeOverride = null) {
  if (chromeOverride) return chromeOverride;
  try {
    const snap = chromeSettings(slug);
    return {
      inventory: Array.isArray(snap.inventory) ? snap.inventory : [],
      settings: snap.settings || {},
    };
  } catch {
    return {inventory: [], settings: {}};
  }
}

function resolveChannelMetaSafe(slug, channelOverride = null) {
  if (channelOverride) return channelOverride;
  try {
    const all = channelManager.resolveAllChannels({includeArchived: true});
    return all.list.find(c => c.slug === slug || c.id === slug) || {slug, id: slug, title: slug, yt: null, assignedNode: 'local'};
  } catch {
    return {slug, id: slug, title: slug, yt: null, assignedNode: 'local'};
  }
}

function resolveYoutubeAuthSafe(ytId, youtubeStatusFn = youtubeStatus) {
  if (!ytId || !/^UC[A-Za-z0-9_-]{22}$/.test(ytId)) {
    return {configured: false, authorized: false, uploadAuthorized: false};
  }
  try {
    const st = youtubeStatusFn(ytId);
    return {
      configured: Boolean(st?.configured),
      authorized: Boolean(st?.authorized),
      uploadAuthorized: Boolean(st?.uploadAuthorized),
    };
  } catch {
    return {configured: false, authorized: false, uploadAuthorized: false};
  }
}

/* Default auto-seeded destinations: YouTube + Facebook Page + Facebook Cá nhân + TikTok.
 * Instagram Reels is intentionally HIDDEN by default and added via `+ Thêm đích` when ready. */
function defaultSeedDestinations(ch, dedicatedProfileId) {
  const slug = ch.slug || ch.id;
  const chTitle = ch.title || slug;
  const defaultNode = ch.assignedNode && !['hybrid', 'any'].includes(ch.assignedNode)
    ? ch.assignedNode
    : 'local';
  const hasDedicated = Boolean(dedicatedProfileId);
  return [
    {
      id: `yt-${slug}`,
      platform: 'youtube',
      label: ch.youtubeHandle ? `YouTube · ${ch.youtubeHandle}` : `YouTube · ${chTitle}`,
      accountRef: ch.yt || '',
      chromeProfileId: dedicatedProfileId || '',
      assignedNode: defaultNode,
      defaultMode: ch.yt ? 'api' : 'manual',
      supportedModes: ['api', 'chrome_ai', 'manual'],
      defaultVisibility: 'private',
      allowDirectPublishApi: false,
      metaBundleGroup: null,
      useDirectInstagramWeb: false,
      enabled: true,
    },
    {
      id: `fb-${slug}`,
      platform: 'facebook_reels',
      label: `Facebook Page · ${chTitle}`,
      accountRef: '',
      chromeProfileId: dedicatedProfileId || '',
      assignedNode: defaultNode,
      defaultMode: hasDedicated ? 'chrome_ai' : 'manual',
      supportedModes: ['api', 'chrome_ai', 'manual'],
      defaultVisibility: 'draft',
      allowDirectPublishApi: false,
      metaBundleGroup: dedicatedProfileId ? `meta-${dedicatedProfileId}` : `meta-${slug}`,
      useDirectInstagramWeb: false,
      enabled: true,
    },
    {
      id: `fbp-${slug}`,
      platform: 'facebook_profile_reels',
      label: `Facebook Cá nhân · ${chTitle}`,
      accountRef: '',
      chromeProfileId: dedicatedProfileId || '',
      assignedNode: defaultNode,
      defaultMode: hasDedicated ? 'chrome_ai' : 'manual',
      supportedModes: ['chrome_ai', 'manual'],
      defaultVisibility: 'draft',
      allowDirectPublishApi: false,
      metaBundleGroup: null,
      useDirectInstagramWeb: false,
      enabled: true,
    },
    {
      id: `tt-${slug}`,
      platform: 'tiktok',
      label: `TikTok · ${chTitle}`,
      accountRef: '',
      chromeProfileId: dedicatedProfileId || '',
      assignedNode: defaultNode,
      defaultMode: hasDedicated ? 'chrome_ai' : 'manual',
      supportedModes: ['api', 'chrome_ai', 'manual'],
      defaultVisibility: 'inbox_draft',
      allowDirectPublishApi: false,
      metaBundleGroup: null,
      useDirectInstagramWeb: false,
      enabled: true,
    },
  ];
}

export function enrichDestination(dest, {channelMeta, chromeInventory = [], youtubeAuth = null, vaultStatus = null} = {}) {
  const meta = PLATFORM_META[dest.platform] || PLATFORM_META.youtube;
  const byProfile = new Map(chromeInventory.map(p => [p.id, p]));
  const profile = dest.chromeProfileId ? byProfile.get(dest.chromeProfileId) : null;
  const chromeProfileKind = profile?.kind || (dest.chromeProfileId?.startsWith('pc-chrome-') ? 'existing' : (dest.chromeProfileId ? 'unknown' : 'none'));
  const chromeAutomationReady = Boolean(profile && profile.kind === 'dedicated' && profile.codexAutomation === 'draft_only');

  const metaPages = Array.isArray(vaultStatus?.meta?.pages) ? vaultStatus.meta.pages : [];
  const igAccounts = Array.isArray(vaultStatus?.meta?.instagramAccounts)
    ? vaultStatus.meta.instagramAccounts
    : metaPages.filter(p => (p.instagramBusiness || p.instagramBusinessAccount)?.id).map(p => {
      const ig = p.instagramBusiness || p.instagramBusinessAccount;
      return {
        id: ig.id,
        username: ig.username || '',
        pageId: p.id,
        pageName: p.name,
      };
    });
  const tiktokAccounts = Array.isArray(vaultStatus?.tiktok?.accounts) ? vaultStatus.tiktok.accounts : [];

  let apiReady = false;
  let apiStatus = 'vault_not_configured';
  let apiNote = 'Chưa kết nối API — bấm “Kết nối API” hoặc dùng AI Chrome / Đăng tay.';

  if (dest.platform === 'youtube') {
    const ytAuth = youtubeAuth || resolveYoutubeAuthSafe(dest.accountRef || channelMeta?.yt);
    if (!dest.accountRef && !channelMeta?.yt) {
      apiStatus = 'not_linked';
      apiNote = 'Chưa gắn mã YouTube (UC…) cho kênh.';
    } else if (!ytAuth.authorized) {
      apiStatus = 'oauth_required';
      apiNote = 'Cần kết nối OAuth YouTube trong mục Phân tích.';
    } else if (!ytAuth.uploadAuthorized) {
      apiStatus = 'upload_scope_required';
      apiNote = 'Cần bấm “Cấp quyền Đẩy Nháp (Private)” 1 lần.';
    } else {
      apiReady = true;
      apiStatus = 'ready';
      apiNote = 'API sẵn sàng · Khóa cứng Nháp Riêng tư (private).';
    }
  } else if (dest.platform === 'facebook_reels') {
    const matchedPage = dest.accountRef
      ? metaPages.find(p => String(p.id) === String(dest.accountRef))
      : (metaPages.length === 1 ? metaPages[0] : null);
    if (matchedPage) {
      apiReady = true;
      apiStatus = 'ready';
      apiNote = `Meta Page API sẵn sàng (${matchedPage.name}) · Hỗ trợ Lưu Nháp / Hẹn lịch.`;
    } else if (metaPages.length > 0) {
      apiStatus = 'select_page_required';
      apiNote = `Đã kết nối ${metaPages.length} Facebook Page — chọn Page trong mục sửa đích để bật API.`;
    } else {
      apiStatus = 'vault_not_configured';
      apiNote = 'Bấm “Kết nối API” dán User Access Token (Via → Page) hoặc dùng AI Chrome Draft.';
    }
  } else if (dest.platform === 'facebook_profile_reels') {
    apiReady = false;
    apiStatus = 'unsupported';
    apiNote = 'Facebook Cá nhân không có API chính thức — dùng AI Chrome (Chrome riêng · Chỉ Nháp) hoặc Đăng tay.';
  } else if (dest.platform === 'instagram_reels') {
    const matchedIg = dest.accountRef
      ? igAccounts.find(a => String(a.id) === String(dest.accountRef))
      : (igAccounts.length === 1 ? igAccounts[0] : null);
    if (matchedIg) {
      apiReady = true;
      apiStatus = 'direct_publish_only';
      apiNote = `IG Business API sẵn sàng (@${matchedIg.username || matchedIg.id}) · LƯU Ý: KHÔNG có Nháp, đăng công khai ngay!`;
    } else {
      apiStatus = 'no_draft_api';
      apiNote = 'Instagram API KHÔNG hỗ trợ Nháp. Nối Facebook Page có IG Business hoặc dùng Meta Business Suite (AI Chrome Draft).';
    }
  } else if (dest.platform === 'tiktok') {
    const matchedTt = dest.accountRef
      ? tiktokAccounts.find(a => String(a.openId || a.id) === String(dest.accountRef))
      : (tiktokAccounts.length === 1 ? tiktokAccounts[0] : null);
    if (matchedTt) {
      apiReady = true;
      apiStatus = 'ready';
      apiNote = `TikTok API v2 sẵn sàng (${matchedTt.displayName || matchedTt.username || matchedTt.openId}) · Inbox Draft / SELF_ONLY.`;
    } else {
      apiStatus = 'vault_not_configured';
      apiNote = 'Bấm “Kết nối API” cấu hình TikTok API v2 (Inbox Draft) hoặc dùng AI Chrome Draft.';
    }
  }

  let effectiveDefaultMode = dest.defaultMode;
  if (!meta.supportedModes.includes(effectiveDefaultMode)) {
    effectiveDefaultMode = 'manual';
  }
  if (effectiveDefaultMode === 'chrome_ai' && !chromeAutomationReady) {
    effectiveDefaultMode = 'manual';
  }
  if (effectiveDefaultMode === 'api' && dest.platform === 'youtube' && !apiReady) {
    if (!dest.accountRef && !channelMeta?.yt) effectiveDefaultMode = 'manual';
  }

  const assignedNode = dest.assignedNode || 'local';
  const isRemoteNode = Boolean(assignedNode && !['local', 'any', 'hybrid', nodeId].includes(assignedNode));

  return {
    ...dest,
    supportedModes: [...meta.supportedModes],
    defaultMode: effectiveDefaultMode,
    assignedNode,
    isRemoteNode,
    chromeProfileKind,
    chromeProfileName: profile?.name || null,
    chromeAutomationReady,
    apiReady,
    apiStatus,
    apiNote,
    studioUrl: platformUploadUrl(dest.platform, dest, channelMeta?.yt || null),
    aspectRule: meta.aspectRule || 'any',
  };
}

export function computeMetaBundles(destinations = [], selectedItems = null) {
  const modeById = new Map();
  if (Array.isArray(selectedItems)) {
    for (const item of selectedItems) {
      if (item?.destinationId) {
        modeById.set(item.destinationId, String(item.mode || '').toLowerCase());
      }
    }
  }

  const groups = new Map();
  for (const dest of destinations) {
    if (dest.platform !== 'facebook_reels' && dest.platform !== 'instagram_reels') continue;
    if (selectedItems && !modeById.has(dest.id)) continue;
    const mode = selectedItems ? modeById.get(dest.id) : dest.defaultMode;
    if (mode !== 'chrome_ai') continue;
    if (!dest.chromeProfileId || dest.chromeProfileId.toLowerCase().startsWith('pc-chrome-')) continue;
    const key = `${dest.chromeProfileId}::${dest.metaBundleGroup || dest.chromeProfileId}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = {
        bundleKey: key,
        chromeProfileId: dest.chromeProfileId,
        assignedNode: dest.assignedNode || 'local',
        destinationIds: [],
        platforms: [],
      };
      groups.set(key, bucket);
    }
    bucket.destinationIds.push(dest.id);
    if (!bucket.platforms.includes(dest.platform)) bucket.platforms.push(dest.platform);
  }

  return [...groups.values()].filter(g => g.platforms.includes('facebook_reels') && g.platforms.includes('instagram_reels'));
}

export function getChannelDestinations(channelSlug, {
  baseData = data,
  channelMeta = null,
  chromeState = null,
  youtubeStatusFn = youtubeStatus,
  vaultStatus = null,
} = {}) {
  const slug = normalizeSlug(channelSlug);
  const ch = resolveChannelMetaSafe(slug, channelMeta);
  const chrome = resolveChromeInventorySafe(slug, chromeState);
  const inventory = chrome.inventory || [];
  const boundDedicated = inventory.find(p => p.kind === 'dedicated' && Array.isArray(p.channelIds) && p.channelIds.includes(slug));
  const fallbackProfileId = boundDedicated?.id || '';

  const doc = readRegistryDoc(baseData);
  const savedList = Array.isArray(doc.channels[slug]) && doc.channels[slug].length
    ? doc.channels[slug]
    : defaultSeedDestinations(ch, fallbackProfileId);

  const hydrated = savedList.map(raw => {
    if (raw.platform === 'youtube' && !raw.accountRef && ch.yt) {
      return {...raw, accountRef: ch.yt};
    }
    return raw;
  });

  const ytAuth = resolveYoutubeAuthSafe(ch.yt, youtubeStatusFn);
  const destinations = hydrated.map(dest => enrichDestination(dest, {
    channelMeta: ch,
    chromeInventory: inventory,
    vaultStatus,
    youtubeAuth: dest.platform === 'youtube' && (!dest.accountRef || dest.accountRef === ch.yt)
      ? ytAuth
      : resolveYoutubeAuthSafe(dest.accountRef, youtubeStatusFn),
  }));

  const chromeProfiles = inventory.map(p => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    codexAutomation: p.codexAutomation || 'off',
    proxy: p.proxy || '',
    channelIds: p.channelIds || [],
  }));

  return {
    ok: true,
    channel: slug,
    destinations,
    chromeProfiles,
    metaBundlePreview: computeMetaBundles(destinations),
    youtube: ytAuth,
  };
}

export function mutateChannelDestinations(input = {}, {
  baseData = data,
  channelMeta = null,
  chromeState = null,
  youtubeStatusFn = youtubeStatus,
  vaultStatus = null,
} = {}) {
  const slug = normalizeSlug(input.channel);
  const action = String(input.action || 'upsert').trim().toLowerCase();
  const ch = resolveChannelMetaSafe(slug, channelMeta);
  const chrome = resolveChromeInventorySafe(slug, chromeState);
  const inventory = chrome.inventory || [];
  const boundDedicated = inventory.find(p => p.kind === 'dedicated' && Array.isArray(p.channelIds) && p.channelIds.includes(slug));
  const fallbackChromeProfileId = boundDedicated?.id || '';

  const doc = readRegistryDoc(baseData);
  const current = Array.isArray(doc.channels[slug]) && doc.channels[slug].length
    ? [...doc.channels[slug]]
    : defaultSeedDestinations(ch, fallbackChromeProfileId);

  let nextList = current;
  if (action === 'upsert') {
    const sanitized = sanitizeDestination(input.destination, {
      slug,
      defaultNode: ch.assignedNode || 'local',
      fallbackChromeProfileId,
    });
    const idx = nextList.findIndex(d => d.id === sanitized.id);
    if (idx >= 0) nextList[idx] = sanitized;
    else nextList.push(sanitized);
  } else if (action === 'remove') {
    const destId = String(input.destinationId || input.destination?.id || '').trim();
    if (!destId) throw fail('Thiếu mã đích xuất bản cần xóa.', 400, 'missing_destination_id');
    nextList = nextList.filter(d => d.id !== destId);
    if (nextList.length === 0) {
      throw fail('Mỗi kênh cần giữ lại ít nhất 1 đích xuất bản.', 409, 'last_destination_required');
    }
  } else if (action === 'save_all') {
    if (!Array.isArray(input.destinations) || !input.destinations.length) {
      throw fail('Danh sách đích xuất bản không được rỗng.', 400, 'empty_destinations');
    }
    const seen = new Set();
    nextList = input.destinations.map(item => {
      const s = sanitizeDestination(item, {
        slug,
        defaultNode: ch.assignedNode || 'local',
        fallbackChromeProfileId,
      });
      if (seen.has(s.id)) throw fail(`Trùng mã đích xuất bản: ${s.id}`, 409, 'duplicate_destination_id');
      seen.add(s.id);
      return s;
    });
  } else {
    throw fail(`Thao tác đích xuất bản không hợp lệ: ${action}`, 400, 'invalid_action');
  }

  doc.channels[slug] = nextList;
  writeRegistryDoc(doc, baseData);

  return getChannelDestinations(slug, {baseData, channelMeta: ch, chromeState: chrome, youtubeStatusFn, vaultStatus});
}
