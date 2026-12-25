/* Modular HTTP Route Handler for /api/publish/* (Omni-Post Hub v1.6.x).
 * Keeps native-server.js lean (~5-line mount hook) while enforcing Abyss CSRF & Fleet auth invariants. */
import path from 'node:path';
import {data, dataRoot, role} from '../config.js';
import {studioBus} from '../event-bus.js';
import {channelManager} from '../channel-manager.js';
import {getPostingStatus, readPostingShelf, syncPostingShelf} from '../posting-shelf.js';
import {authorizeFleetRequest} from '../fleet-auth.js';
import {getChannelDestinations, mutateChannelDestinations, normalizeSlug} from './destinations.js';
import {buildCalendarDotsForChannel, getEpisodeLedger, upsertLedgerEntry} from './publish-store.js';
import {adaptMetadataForPlatforms} from './metadata-adapter.js';
import {
  ensureFaststartCopy,
  findCompanionShorts,
  probeMediaPreflight,
  recommendedReframeMode,
  reframeVideoTo916,
} from './media-preflight.js';
import {executePublishBatch, loadSocialVaultModule} from './publish-dispatcher.js';
import {listFleetPublishNodes} from './fleet-dispatch.js';

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(Object.assign(new Error('Nội dung yêu cầu quá lớn.'), {status: 413}));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        reject(Object.assign(new Error('Nội dung JSON không hợp lệ.'), {status: 400}));
      }
    });
    req.on('error', reject);
  });
}

function toWebUrl(relPath) {
  if (!relPath) return null;
  const clean = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.startsWith('production/episodes/') || clean.startsWith('production/visual-lab/')) return '/' + clean;
  if (clean.startsWith('data/publish-cache/')) return '/api/publish/cache/' + clean.slice('data/publish-cache/'.length);
  return null;
}

function emptyVaultStatus() {
  return {
    ok: true,
    available: false,
    meta: {connected: false, appConfigured: false, pages: [], instagramAccounts: []},
    tiktok: {configured: false, connected: false, accounts: []},
  };
}

async function readVaultStatusSafe() {
  const mod = await loadSocialVaultModule();
  if (!mod?.getVaultStatus) return emptyVaultStatus();
  try {
    const st = await mod.getVaultStatus();
    return {available: true, ...st};
  } catch (err) {
    return {...emptyVaultStatus(), available: true, error: err?.message || 'Chưa đọc được Social Vault.'};
  }
}

export function buildStaggerHint({format = 'short', hasCompanionShorts = false} = {}) {
  if (format === 'long') {
    return hasCompanionShorts
      ? 'Nhịp phân phối chuẩn: Đẩy YouTube Long trước → chờ 12–24h đẩy Short 9:16 kèm Related Video → sau đó đẩy TikTok & Facebook Reels.'
      : 'Video dài 16:9: Đẩy YouTube Long (Nháp Private) trước, rồi cắt 1–3 clip dọc 9:16 (Cinema-Band/Blur-BG) giãn cách 12–24h sang TikTok & Reels.';
  }
  return 'Nhịp phân phối Shorts/Reels: Giãn cách 12–24h giữa các nền tảng (ưu tiên TikTok / YouTube Shorts trước → Facebook Reels) và tránh xả đồng loạt trên cùng 1 IP.';
}

export async function buildCalendarDotsSnapshot({baseData = data} = {}) {
  const vaultStatus = await readVaultStatusSafe();
  const resolved = channelManager.resolveAllChannels({includeArchived: false});
  const byChannel = {};
  for (const ch of resolved.active || []) {
    const slug = ch.slug || ch.id;
    if (!slug || !/^[a-z0-9-]+$/.test(slug)) continue;
    const destState = getChannelDestinations(slug, {baseData, channelMeta: ch, vaultStatus});
    byChannel[slug] = buildCalendarDotsForChannel(slug, {
      episodeKey: ch.cp?.episode || '',
      destinations: destState.destinations,
      baseData,
    });
  }
  return {ok: true, byChannel};
}

export async function buildPublishWorkspace({channel, episode = '', mediaPath = '', autoSync = false} = {}, deps = {}) {
  const baseData = deps.baseData || data;
  const baseDataRoot = deps.baseDataRoot || dataRoot;
  const slug = normalizeSlug(channel || 'abyss-fieldnotes');

  const resolvedAll = channelManager.resolveAllChannels({includeArchived: true});
  const ch = resolvedAll.list.find(c => c.slug === slug || c.id === slug) || {slug, id: slug, title: slug, yt: null};

  const shelfDir = path.join(baseDataRoot, 'production', 'visual-lab', 'posting');
  if (autoSync) {
    try { syncPostingShelf(slug, {rootDir: baseDataRoot, shelfDir, channelMeta: ch}); } catch {}
  }
  const shelf = readPostingShelf(slug, {rootDir: baseDataRoot, shelfDir});
  const episodesMap = shelf.episodes || {};
  const episodes = Object.entries(episodesMap)
    .map(([id, pack]) => ({
      id,
      label: pack.label || id,
      title: pack.title || id,
      description: pack.description || '',
      tags: pack.tags || '',
      video: pack.video || '',
      videoUrl: toWebUrl(pack.video),
      covers: Array.isArray(pack.covers) ? pack.covers : [],
      captions: Array.isArray(pack.captions) ? pack.captions : [],
      format: pack.format || 'short',
      archivedAt: pack.archivedAt || null,
      syncedAt: pack.syncedAt || null,
    }))
    .sort((a, b) => {
      if (Boolean(a.archivedAt) !== Boolean(b.archivedAt)) return a.archivedAt ? 1 : -1;
      return b.id.localeCompare(a.id, 'en', {numeric: true});
    });

  const activeFirst = episodes.find(e => !e.archivedAt) || episodes[0] || null;
  const selectedEpObj = episode
    ? episodes.find(e => e.id === episode) || null
    : (!mediaPath ? activeFirst : null);
  const selectedEpisode = selectedEpObj?.id || (episode || null);
  const selectedMediaPath = String(mediaPath || selectedEpObj?.video || '').trim();

  const [vault, fleetNodes, companionShorts] = await Promise.all([
    deps.vaultStatus ? Promise.resolve(deps.vaultStatus) : readVaultStatusSafe(),
    deps.fleetNodes ? Promise.resolve(deps.fleetNodes) : listFleetPublishNodes(),
    selectedEpisode ? findCompanionShorts(slug, selectedEpisode, {baseDataRoot}) : Promise.resolve([]),
  ]);

  const destState = getChannelDestinations(slug, {baseData, channelMeta: ch, vaultStatus: vault});
  const postingStatus = (() => {
    try { return getPostingStatus(slug, {autoSync: false, rootDir: baseDataRoot}); } catch { return {activeUploads: {}, drafts: {}}; }
  })();

  let preflight = {
    ok: false,
    checked: false,
    mediaPath: selectedMediaPath || '',
    platforms: {
      youtube: {ready: true, level: 'ok', issues: [], notes: []},
      facebook_reels: {ready: false, level: 'warn', issues: ['Chưa chọn tệp video.'], notes: []},
      facebook_profile_reels: {ready: false, level: 'warn', issues: ['Chưa chọn tệp video.'], notes: []},
      instagram_reels: {ready: false, level: 'warn', issues: ['Chưa chọn tệp video.'], notes: []},
      tiktok: {ready: false, level: 'warn', issues: ['Chưa chọn tệp video.'], notes: []},
    },
  };
  let selectedMediaUrl = toWebUrl(selectedMediaPath);

  if (selectedMediaPath) {
    try {
      preflight = await probeMediaPreflight(selectedMediaPath, {baseDataRoot, baseData});
      selectedMediaUrl = preflight.webUrl || selectedMediaUrl;
    } catch (err) {
      preflight = {
        ok: false,
        checked: false,
        mediaPath: selectedMediaPath,
        error: err.message,
        platforms: preflight.platforms,
      };
    }
  }

  const format = preflight.checked ? (preflight.isVertical ? 'short' : 'long') : (selectedEpObj?.format || 'short');
  const master = {
    title: selectedEpObj?.title || (selectedMediaPath ? path.basename(selectedMediaPath, path.extname(selectedMediaPath)) : ''),
    description: selectedEpObj?.description || '',
    tags: selectedEpObj?.tags || '',
    format,
  };
  const adapted = adaptMetadataForPlatforms(master);
  const episodeKey = selectedEpisode || (preflight.sha256 ? `file-${preflight.sha256.slice(0, 12)}` : '');
  const ledger = getEpisodeLedger(slug, episodeKey, {destinations: destState.destinations, baseData});
  const reframeRec = recommendedReframeMode(slug, {isVertical: Boolean(preflight.isVertical)});

  return {
    ok: true,
    channel: slug,
    channelTitle: ch.title || slug,
    youtubeChannelId: ch.yt || null,
    studioUploadUrl: ch.yt ? `https://studio.youtube.com/channel/${ch.yt}/videos/upload` : 'https://studio.youtube.com/',
    youtube: destState.youtube,
    episodes,
    selectedEpisode,
    selectedMediaPath,
    selectedMediaUrl,
    companionShorts,
    recommendedReframeMode: reframeRec,
    staggerHint: buildStaggerHint({format, hasCompanionShorts: companionShorts.length > 0}),
    vault,
    fleetNodes,
    master,
    adapted,
    preflight,
    destinations: destState.destinations,
    chromeProfiles: destState.chromeProfiles,
    metaBundlePreview: destState.metaBundlePreview,
    ledger,
    activeUploads: postingStatus.activeUploads || {},
  };
}

export async function handlePublishRoute(req, res, route, {json, file, server}) {
  const host = req.headers.host || '127.0.0.1';
  authorizeFleetRequest(req, {activeRole: role});

  // Stream cached faststart / 9:16 reframed previews safely from data/publish-cache/
  if (route.startsWith('/api/publish/cache/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, {error: 'Phương thức không hợp lệ.'}, 405);
    }
    const rel = decodeURIComponent(route.slice('/api/publish/cache/'.length)).replace(/^\/+/, '');
    if (!rel || rel.includes('..') || !/\.(mp4|mov|jpe?g|png)$/i.test(rel)) {
      return json(res, {error: 'Đường dẫn tệp cache không hợp lệ.'}, 403);
    }
    const cacheBase = path.resolve(data, 'publish-cache');
    const target = path.resolve(cacheBase, rel);
    if (!target.toLowerCase().startsWith(cacheBase.toLowerCase() + path.sep)) {
      return json(res, {error: 'Đường dẫn vượt ngoài thư mục cache.'}, 403);
    }
    return file(req, res, target);
  }

  if (req.method === 'GET') {
    if (route === '/api/publish/workspace') {
      const params = new URL(req.url, 'http://' + host).searchParams;
      const out = await buildPublishWorkspace({
        channel: params.get('channel') || 'abyss-fieldnotes',
        episode: params.get('episode') || '',
        mediaPath: params.get('mediaPath') || '',
        autoSync: params.get('sync') === '1',
      });
      return json(res, out);
    }
    if (route === '/api/publish/vault/status') {
      return json(res, await readVaultStatusSafe());
    }
    if (route === '/api/publish/calendar-dots') {
      return json(res, await buildCalendarDotsSnapshot());
    }
    return json(res, {error: 'Không tìm thấy endpoint xuất bản.'}, 404);
  }

  if (req.method === 'POST') {
    const input = await readJsonBody(req);
    const port = server?.address?.()?.port || Number(process.env.NATIVE_STUDIO_PORT || 4320);

    // DPAPI Social Vault endpoints (Meta Via -> Page & TikTok OAuth v2)
    if (route.startsWith('/api/publish/vault/')) {
      const vaultMod = await loadSocialVaultModule();
      if (!vaultMod) {
        return json(res, {error: 'Social Vault DPAPI chưa được cài đặt trên máy này.'}, 503);
      }
      if (route === '/api/publish/vault/meta-connect') {
        const out = await vaultMod.connectMetaViaToken(input);
        studioBus.emit('publish.changed', {reason: 'vault-meta-connected'});
        return json(res, out);
      }
      if (route === '/api/publish/vault/tiktok-config') {
        const out = await vaultMod.saveTikTokConfig(input);
        studioBus.emit('publish.changed', {reason: 'vault-tiktok-configured'});
        return json(res, out);
      }
      if (route === '/api/publish/vault/tiktok-auth-url') {
        return json(res, await vaultMod.createTikTokAuthUrl(input));
      }
      if (route === '/api/publish/vault/tiktok-complete') {
        const out = await vaultMod.completeTikTokAuth(input);
        studioBus.emit('publish.changed', {reason: 'vault-tiktok-connected'});
        return json(res, out);
      }
      if (route === '/api/publish/vault/disconnect') {
        const out = await vaultMod.disconnectAccount(input);
        studioBus.emit('publish.changed', {reason: 'vault-disconnected', provider: input.provider || ''});
        return json(res, out);
      }
      return json(res, {error: 'Không có thao tác Social Vault này.'}, 404);
    }

    if (route === '/api/publish/destinations') {
      const vaultStatus = await readVaultStatusSafe();
      const out = mutateChannelDestinations(input, {vaultStatus});
      studioBus.emit('publish.changed', {channel: out.channel, reason: 'destinations-updated'});
      return json(res, out);
    }

    if (route === '/api/publish/preflight') {
      const slug = input.channel ? normalizeSlug(input.channel) : 'abyss-fieldnotes';
      let targetMedia = String(input.mediaPath || '').trim();
      if (!targetMedia && input.episode) {
        const shelf = readPostingShelf(slug);
        targetMedia = shelf.episodes?.[input.episode]?.video || '';
      }
      if (!targetMedia) {
        return json(res, {error: 'Thiếu đường dẫn mediaPath hoặc mã tập có MP4.'}, 400);
      }
      if (input.forceFaststart === true) {
        const fast = await ensureFaststartCopy(targetMedia);
        studioBus.emit('publish.changed', {channel: slug, reason: 'preflight-faststart', path: fast.path});
        return json(res, {ok: true, preflight: fast.preflight, faststartOutput: fast});
      }
      const preflight = await probeMediaPreflight(targetMedia);
      return json(res, {ok: true, preflight});
    }

    if (route === '/api/publish/adapt-metadata') {
      const adapted = adaptMetadataForPlatforms({
        title: input.title,
        description: input.description,
        tags: input.tags,
        format: input.format,
      });
      return json(res, {ok: true, adapted});
    }

    if (route === '/api/publish/execute') {
      const out = await executePublishBatch(input, {port});
      return json(res, out);
    }

    if (route === '/api/publish/ledger/mark') {
      const slug = normalizeSlug(input.channel);
      const episodeKey = String(input.episodeKey || input.episode || '').trim();
      const destinationId = String(input.destinationId || '').trim();
      if (!episodeKey || !destinationId) {
        return json(res, {error: 'Thiếu episodeKey hoặc destinationId.'}, 400);
      }
      const vaultStatus = await readVaultStatusSafe();
      const destState = getChannelDestinations(slug, {vaultStatus});
      const dest = destState.destinations.find(d => d.id === destinationId);
      const entry = upsertLedgerEntry({
        channel: slug,
        episodeKey,
        destinationId,
        platform: dest?.platform || input.platform || 'youtube',
        mode: input.mode || dest?.defaultMode || 'manual',
        status: input.status || 'published',
        note: input.note ?? '',
        externalUrl: input.externalUrl ?? '',
        metrics: input.metrics,
      });
      const ledger = getEpisodeLedger(slug, episodeKey, {destinations: destState.destinations});
      studioBus.emit('publish.changed', {channel: slug, episodeKey, destinationId, reason: 'ledger-marked', status: entry.status});
      return json(res, {ok: true, entry, ledger});
    }

    if (route === '/api/publish/reframe-916') {
      const slug = normalizeSlug(input.channel || 'abyss-fieldnotes');
      let targetMedia = String(input.mediaPath || '').trim();
      if (!targetMedia && input.episode) {
        const shelf = readPostingShelf(slug);
        targetMedia = shelf.episodes?.[input.episode]?.video || '';
      }
      if (!targetMedia) {
        return json(res, {error: 'Thiếu tệp video nguồn để cắt 9:16.'}, 400);
      }
      const out = await reframeVideoTo916({
        channel: slug,
        episode: input.episode || 'clip',
        mediaPath: targetMedia,
        startSec: input.startSec ?? 0,
        durationSec: input.durationSec ?? 30,
        mode: input.mode || recommendedReframeMode(slug),
        audioLang: input.audioLang || null,
      });
      studioBus.emit('publish.changed', {channel: slug, episodeKey: input.episode || '', reason: 'reframed-916', outputPath: out.outputPath});
      return json(res, out);
    }

    return json(res, {error: 'Không có thao tác xuất bản này.'}, 404);
  }

  return json(res, {error: 'Phương thức không hợp lệ.'}, 405);
}
