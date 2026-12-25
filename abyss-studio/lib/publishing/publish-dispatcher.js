/* Multi-Platform Publish Batch Dispatcher for Abyss Omni-Post Hub (v1.6.x).
 * Orchestrates `api` | `chrome_ai` | `manual` execution across:
 *   - YouTube (private API draft / headed Studio draft / manual)
 *   - Facebook Page Reels (Meta Graph API DRAFT or SCHEDULED 10m..29d / Meta Suite AI Chrome / manual)
 *   - Facebook Personal Profile Reels (AI Chrome draft-stop / manual — NO API)
 *   - Instagram Reels (Meta Suite AI Chrome / manual; API HARD-BLOCKED 403 unless confirmDirectPublish===true)
 *   - TikTok (Content Posting API v2 Inbox Draft or SELF_ONLY / TikTok Studio AI Chrome / manual)
 * Supports auto-faststart into data/publish-cache/ and 2-PC Tailscale Fleet CAS dispatch. */
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {data, dataRoot, nodeId} from '../config.js';
import {studioBus} from '../event-bus.js';
import {readPostingShelf, startPrivateDraftUpload} from '../posting-shelf.js';
import {channelManager} from '../channel-manager.js';
import {computeMetaBundles, getChannelDestinations, normalizeSlug, platformUploadUrl} from './destinations.js';
import {getEpisodeLedger, makeIdempotencyKey, upsertLedgerEntry} from './publish-store.js';
import {adaptMetadataForPlatforms} from './metadata-adapter.js';
import {autoPrepareFaststartForUpload, probeMediaPreflight} from './media-preflight.js';
import {assertDedicatedDraftProfile, executeChromeAiDraft} from '../chrome-publishers/runner.js';
import {openManualPublishAssist} from '../chrome-publishers/manual-assist.js';
import {dispatchRemotePublishJob, isRemoteTargetNode} from './fleet-dispatch.js';

function fail(message, status = 400, code = undefined) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

export async function loadSocialVaultModule() {
  try {
    return await import('./social-vault.js');
  } catch {
    return null;
  }
}

/* Converts a Vietnam local datetime string ('YYYY-MM-DDTHH:mm') into a UTC Unix timestamp (seconds)
 * and enforces Meta's strict Facebook Reels SCHEDULED window (10 minutes .. 29 days ahead). */
export function parseScheduledTimeVnToUnix(scheduledTimeVn, nowMs = Date.now()) {
  const raw = String(scheduledTimeVn || '').trim();
  if (!raw) {
    throw fail('Chọn thời điểm hẹn lịch (giờ VN) khi đặt chế độ Hẹn lịch Facebook Page.', 400, 'scheduled_time_required');
  }
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw)
    ? `${raw.length === 16 ? raw + ':00' : raw}+07:00`
    : raw;
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    throw fail('Định dạng giờ hẹn lịch không hợp lệ (cần YYYY-MM-DDTHH:mm giờ VN).', 400, 'invalid_scheduled_time');
  }
  const deltaSec = Math.floor((parsedMs - nowMs) / 1000);
  if (deltaSec < 10 * 60) {
    throw fail('Giờ hẹn lịch Facebook Reels phải cách hiện tại ít nhất 10 phút.', 400, 'scheduled_time_too_soon');
  }
  if (deltaSec > 29 * 86400) {
    throw fail('Giờ hẹn lịch Facebook Reels chỉ hỗ trợ tối đa 29 ngày tới.', 400, 'scheduled_time_too_far');
  }
  return Math.floor(parsedMs / 1000);
}

function resolveCopyText(platform, adapted, item = {}) {
  if (platform === 'youtube') {
    const title = item.titleOverride || adapted.youtube.title || '';
    const desc = item.captionOverride || adapted.youtube.description || '';
    const tags = item.tagsOverride || adapted.youtube.tags || '';
    return [title, desc, tags ? `Tags: ${tags}` : ''].filter(Boolean).join('\n\n');
  }
  if (item.captionOverride) return String(item.captionOverride).trim();
  return adapted[platform]?.caption || adapted.facebook_reels?.caption || '';
}

function pickMetaPageAccount(dest, vaultStatus) {
  const pages = Array.isArray(vaultStatus?.meta?.pages) ? vaultStatus.meta.pages : [];
  if (dest.accountRef) {
    const hit = pages.find(p => String(p.id) === String(dest.accountRef));
    if (hit) return hit;
  }
  return pages.length === 1 ? pages[0] : null;
}

function pickInstagramAccount(dest, vaultStatus) {
  const pages = Array.isArray(vaultStatus?.meta?.pages) ? vaultStatus.meta.pages : [];
  const igList = Array.isArray(vaultStatus?.meta?.instagramAccounts)
    ? vaultStatus.meta.instagramAccounts
    : pages.filter(p => (p.instagramBusiness || p.instagramBusinessAccount)?.id).map(p => {
      const ig = p.instagramBusiness || p.instagramBusinessAccount;
      return {id: ig.id, username: ig.username || '', pageId: p.id};
    });
  if (dest.accountRef) {
    const hit = igList.find(a => String(a.id) === String(dest.accountRef));
    if (hit) return hit;
  }
  return igList.length === 1 ? igList[0] : null;
}

function pickTikTokAccount(dest, vaultStatus) {
  const accounts = Array.isArray(vaultStatus?.tiktok?.accounts) ? vaultStatus.tiktok.accounts : [];
  if (dest.accountRef) {
    const hit = accounts.find(a => String(a.openId || a.id) === String(dest.accountRef));
    if (hit) return hit;
  }
  return accounts.length === 1 ? accounts[0] : null;
}

export async function executePublishBatch(input = {}, deps = {}) {
  const baseData = deps.baseData || data;
  const baseDataRoot = deps.baseDataRoot || dataRoot;
  const emit = deps.emit || ((topic, payload) => { try { studioBus.emit(topic, payload); } catch {} });
  const port = Number(deps.port || process.env.NATIVE_STUDIO_PORT || 4320);
  const localNodeId = deps.localNodeId || nodeId;

  const slug = normalizeSlug(input.channel);
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) {
    throw fail('Chọn ít nhất 1 đích xuất bản trước khi thực thi.', 400, 'no_items_selected');
  }

  const vaultMod = deps.socialVault || await loadSocialVaultModule();
  let vaultStatus = deps.vaultStatus || null;
  if (!vaultStatus && vaultMod?.getVaultStatus) {
    try { vaultStatus = await vaultMod.getVaultStatus(); } catch { vaultStatus = null; }
  }

  const destState = getChannelDestinations(slug, {
    baseData,
    channelMeta: deps.channelMeta || null,
    chromeState: deps.chromeState || null,
    youtubeStatusFn: deps.youtubeStatusFn,
    vaultStatus,
  });
  const destMap = new Map(destState.destinations.map(d => [d.id, d]));

  const channelMeta = deps.channelMeta || (() => {
    try {
      return channelManager.resolveAllChannels({includeArchived: true}).list.find(c => c.slug === slug || c.id === slug) || {slug, yt: null};
    } catch {
      return {slug, yt: null};
    }
  })();

  // Resolve episode / video source
  const episode = String(input.episode || '').trim();
  const shelf = readPostingShelf(slug, {
    rootDir: baseDataRoot,
    shelfDir: path.join(baseDataRoot, 'production', 'visual-lab', 'posting'),
  });
  const pack = episode ? shelf.episodes?.[episode] : null;
  const rawMediaPath = String(input.mediaPath || pack?.video || '').trim();

  let preflight = null;
  let mediaAbsPath = '';
  let sourceHash = '';
  if (rawMediaPath) {
    try {
      const probeFn = deps.probeMediaPreflight || probeMediaPreflight;
      preflight = await probeFn(rawMediaPath, {baseDataRoot, baseData});
      mediaAbsPath = preflight.absPath || '';
      sourceHash = preflight.sha256 || '';
    } catch (err) {
      if (input.requireMedia !== false) throw err;
    }
  }

  const episodeKey = episode || (sourceHash ? `file-${sourceHash.slice(0, 12)}` : `ad-hoc-${randomUUID().slice(0, 8)}`);

  const master = {
    title: input.master?.title ?? pack?.title ?? '',
    description: input.master?.description ?? pack?.description ?? '',
    tags: input.master?.tags ?? pack?.tags ?? '',
    format: input.master?.format ?? (preflight?.isVertical ? 'short' : (pack?.format || 'short')),
  };
  const adapted = adaptMetadataForPlatforms(master);

  // PHASE 1: UPFRONT HARD SAFETY VALIDATION (fail before any side effects!)
  const normalizedItems = [];
  for (const rawItem of items) {
    const destId = String(rawItem?.destinationId || '').trim();
    const dest = destMap.get(destId);
    if (!dest) {
      throw fail(`Không tìm thấy đích xuất bản: ${destId || '(trống)'}.`, 404, 'destination_not_found');
    }
    const mode = String(rawItem?.mode || dest.defaultMode || 'manual').trim().toLowerCase();
    if (!['api', 'chrome_ai', 'manual'].includes(mode)) {
      throw fail(`Chế độ xuất bản không hợp lệ: ${mode}.`, 400, 'invalid_mode');
    }

    // HARD GUARD 0: Facebook Personal Profile Reels NEVER supports Official API
    if (dest.platform === 'facebook_profile_reels' && mode === 'api') {
      throw fail(
        'Facebook Cá nhân (Reels) không hỗ trợ Official API — chỉ dùng AI Chrome (Chrome riêng) hoặc Đăng tay.',
        400,
        'unsupported_platform_mode',
      );
    }

    // HARD GUARD 1: YouTube API is locked strictly to private drafts.
    if (dest.platform === 'youtube' && mode === 'api' && rawItem.privacyStatus && String(rawItem.privacyStatus).toLowerCase() !== 'private') {
      throw fail('Chính sách an toàn: YouTube API chỉ cho phép đẩy Nháp Riêng tư (private), cấm tự công khai.', 403, 'youtube_private_only');
    }

    // HARD GUARD 2: Instagram Graph API has NO draft mode -> hard-block 403 unless explicit 2-step confirmation is sent!
    if (dest.platform === 'instagram_reels' && mode === 'api' && rawItem.confirmDirectPublish !== true) {
      throw fail(
        'Instagram Graph API KHÔNG hỗ trợ Bản nháp (gọi media_publish sẽ đăng công khai ngay lập tức). Hãy chuyển sang AI Chrome (Meta Business Suite Draft), Đăng tay, hoặc xác nhận rõ 2 bước (confirmDirectPublish: true).',
        403,
        'ig_direct_publish_confirmation_required',
      );
    }

    // HARD GUARD 3: Facebook Page API allows ONLY DRAFT or SCHEDULED (10m..29d) — NEVER direct PUBLISHED!
    let fbVideoState = 'DRAFT';
    let fbScheduledUnix = null;
    if (dest.platform === 'facebook_reels' && mode === 'api') {
      fbVideoState = String(rawItem.videoState || 'DRAFT').trim().toUpperCase();
      if (fbVideoState === 'PUBLISHED') {
        throw fail('Chính sách Draft-First: Facebook Page API chỉ cho phép Lưu Nháp (DRAFT) hoặc Hẹn lịch (SCHEDULED), cấm tự đăng công khai ngay.', 403, 'fb_publish_forbidden');
      }
      if (fbVideoState !== 'DRAFT' && fbVideoState !== 'SCHEDULED') {
        throw fail(`Trạng thái video Facebook Page không hợp lệ: ${fbVideoState}.`, 400, 'invalid_video_state');
      }
      if (fbVideoState === 'SCHEDULED') {
        fbScheduledUnix = parseScheduledTimeVnToUnix(rawItem.scheduledTimeVn, deps.nowMs || Date.now());
      }
    }

    // HARD GUARD 4: TikTok API v2 allows ONLY inbox_draft or self_only — NEVER public!
    let tiktokMode = 'inbox_draft';
    if (dest.platform === 'tiktok' && mode === 'api') {
      tiktokMode = String(rawItem.tiktokMode || 'inbox_draft').trim().toLowerCase();
      if (tiktokMode !== 'inbox_draft' && tiktokMode !== 'self_only') {
        throw fail('Chính sách Draft-First: TikTok API v2 chỉ hỗ trợ Inbox Draft (inbox_draft) hoặc Riêng tư (self_only).', 403, 'tiktok_draft_only');
      }
    }

    const isRemote = !input.forceLocal && isRemoteTargetNode(dest.assignedNode, localNodeId);

    // HARD GUARD 5: AI Chrome MUST use a dedicated profile (NEVER pc-chrome-*).
    // Local executions also verify local Chrome inventory + codexAutomation==='draft_only'.
    if (mode === 'chrome_ai') {
      if (String(dest.chromeProfileId || '').toLowerCase().startsWith('pc-chrome-')) {
        throw fail(
          'Cấm tuyệt đối dùng AI Chrome trên hồ sơ Chrome cá nhân của PC (Profile 30/33 / pc-chrome-*).',
          403,
          'personal_chrome_forbidden',
        );
      }
      if (!isRemote) {
        assertDedicatedDraftProfile(slug, dest.chromeProfileId, {chromeState: deps.chromeState || null});
      }
    }

    normalizedItems.push({
      ...rawItem,
      destination: dest,
      destinationId: dest.id,
      mode,
      isRemote,
      fbVideoState,
      fbScheduledUnix,
      tiktokMode,
    });
  }

  // Auto-prepare faststart copy in data/publish-cache/ (<1s) when pushing to Meta/TikTok if moov is at end
  let preparedUploadAbs = mediaAbsPath;
  const needsFaststartForBatch = Boolean(
    rawMediaPath
    && preflight?.checked
    && preflight.faststart === false
    && normalizedItems.some(i => ['facebook_reels', 'facebook_profile_reels', 'instagram_reels', 'tiktok'].includes(i.destination.platform) && i.mode !== 'manual'),
  );
  if (needsFaststartForBatch && input.dryRun !== true) {
    try {
      const autoPrepFn = deps.autoPrepareFaststartForUpload || autoPrepareFaststartForUpload;
      const prep = await autoPrepFn(rawMediaPath, {baseDataRoot, baseData});
      if (prep?.uploadAbsPath) preparedUploadAbs = prep.uploadAbsPath;
    } catch {}
  }

  // PHASE 2: DETECT 1-SESSION META BUSINESS SUITE BUNDLES (local FB Reels + IG Reels on same dedicated profile)
  const localChromeItems = normalizedItems.filter(i => !i.isRemote && i.mode === 'chrome_ai');
  const mergedMetaBundles = computeMetaBundles(
    destState.destinations,
    localChromeItems.map(i => ({destinationId: i.destinationId, mode: i.mode})),
  );
  const bundledDestToGroup = new Map();
  for (const bundle of mergedMetaBundles) {
    for (const did of bundle.destinationIds) bundledDestToGroup.set(did, bundle);
  }
  const executedBundles = new Set();

  const batchId = `batch-${randomUUID().slice(0, 12)}`;
  const results = [];

  for (const item of normalizedItems) {
    const dest = item.destination;
    const mode = item.mode;
    const idempotencyKey = makeIdempotencyKey({
      sourceHash: sourceHash || rawMediaPath || episodeKey,
      channel: slug,
      episodeKey,
      destinationId: dest.id,
      mode,
    });
    const copyText = resolveCopyText(dest.platform, adapted, item);
    const activeMediaAbs = ['facebook_reels', 'facebook_profile_reels', 'instagram_reels', 'tiktok'].includes(dest.platform)
      ? (preparedUploadAbs || mediaAbsPath)
      : mediaAbsPath;

    // 0) REMOTE FLEET DISPATCH (Laptop -> PC 24/7 over Tailscale CAS + SQLite-WAL Lease Queue)
    if (item.isRemote) {
      const dispatchRemoteFn = deps.dispatchRemotePublishJob || dispatchRemotePublishJob;
      try {
        const remoteOut = await dispatchRemoteFn({
          targetNodeId: dest.assignedNode,
          channel: slug,
          episodeKey,
          destination: dest,
          item,
          master,
          mediaAbsPath: activeMediaAbs,
          idempotencyKey,
          dryRun: input.dryRun === true,
        }, deps.fleetDeps || {});

        upsertLedgerEntry({
          channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode,
          status: 'queued', visibility: dest.platform === 'youtube' ? 'private' : 'draft',
          pct: 10, stage: `fleet:${dest.assignedNode}`, idempotencyKey,
          externalUrl: platformUploadUrl(dest.platform, dest, channelMeta?.yt),
          note: remoteOut.message,
        }, {baseData});
        emit('publish.changed', {channel: slug, episodeKey, destinationId: dest.id, reason: 'fleet-dispatched', status: 'queued', targetNode: dest.assignedNode});

        results.push({
          destinationId: dest.id,
          platform: dest.platform,
          mode,
          ok: true,
          remote: true,
          targetNodeId: dest.assignedNode,
          jobId: remoteOut.jobId,
          casSha256: remoteOut.casSha256,
          casDeduplicated: remoteOut.casDeduplicated,
          status: 'queued',
          externalUrl: platformUploadUrl(dest.platform, dest, channelMeta?.yt),
          copyText,
          message: remoteOut.message,
          idempotencyKey,
        });
      } catch (err) {
        const msg = err?.message || `Không gửi được lệnh sang node ${dest.assignedNode}.`;
        upsertLedgerEntry({
          channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode,
          status: 'error', idempotencyKey, error: msg, note: msg,
        }, {baseData});
        results.push({
          destinationId: dest.id, platform: dest.platform, mode, ok: false, remote: true,
          targetNodeId: dest.assignedNode, status: 'error', code: err?.code || 'fleet_dispatch_error',
          message: msg, idempotencyKey,
        });
      }
      continue;
    }

    // A) OFFICIAL API MODE
    if (mode === 'api') {
      if (dest.platform === 'youtube') {
        if (!episode || !pack) {
          const msg = 'YouTube API hiện cần tập đã có trong Gói đăng (hãy bấm Đồng bộ gói đăng hoặc dùng Đăng tay cho tệp MP4 ngoài).';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode,
            status: 'error', visibility: 'private', idempotencyKey, error: msg, note: msg,
          }, {baseData});
          results.push({destinationId: dest.id, platform: dest.platform, mode, ok: false, status: 'error', code: 'episode_package_required', message: msg, idempotencyKey});
          continue;
        }
        try {
          const uploadFn = deps.startPrivateDraftUpload || startPrivateDraftUpload;
          const up = uploadFn({
            channel: slug,
            episode,
            privacyStatus: 'private',
            uploadCover: item.uploadCover !== false,
            uploadCaptions: item.uploadCaptions !== false,
          }, {
            onProgress: st => {
              const mappedStatus = st.stage === 'done' ? 'draft_ready' : (st.stage === 'error' ? 'error' : 'uploading');
              upsertLedgerEntry({
                channel: slug,
                episodeKey,
                destinationId: dest.id,
                platform: 'youtube',
                mode: 'api',
                status: mappedStatus,
                visibility: 'private',
                pct: st.pct,
                stage: st.stage,
                idempotencyKey,
                remoteId: st.result?.videoId || '',
                externalUrl: st.result?.studioUrl || '',
                error: st.error || null,
                title: master.title,
                mirrorLegacyDraft: st.stage === 'done',
              }, {baseData});
              emit('publish.changed', {channel: slug, episodeKey, destinationId: dest.id, reason: 'upload-progress', status: mappedStatus, pct: st.pct});
              emit('monitor.changed', {channel: slug, episode, reason: 'posting-draft', stage: st.stage, pct: st.pct});
            },
          });

          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: 'youtube', mode: 'api',
            status: 'uploading', visibility: 'private', pct: up.upload?.pct || 0, stage: up.upload?.stage || 'starting',
            idempotencyKey, externalUrl: platformUploadUrl('youtube', dest, channelMeta?.yt),
            note: 'Đang đẩy Nháp Riêng tư (private) qua YouTube API…',
          }, {baseData});
          emit('publish.changed', {channel: slug, episodeKey, destinationId: dest.id, reason: 'upload-started', status: 'uploading', pct: 0});
          results.push({
            destinationId: dest.id,
            platform: 'youtube',
            mode: 'api',
            ok: true,
            status: 'uploading',
            alreadyRunning: Boolean(up.alreadyRunning),
            externalUrl: platformUploadUrl('youtube', dest, channelMeta?.yt),
            message: up.alreadyRunning ? 'Đang có lượt đẩy Nháp YouTube cho tập này.' : 'Đã bắt đầu đẩy Nháp YouTube (Riêng tư / Private).',
            idempotencyKey,
          });
        } catch (err) {
          const msg = err?.message || 'Chưa đẩy được Nháp YouTube API.';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: 'youtube', mode: 'api',
            status: 'error', visibility: 'private', idempotencyKey, error: msg, note: msg,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: 'youtube', mode: 'api', ok: false, status: 'error',
            code: err?.code || 'youtube_api_error', message: msg, suggestedModes: ['chrome_ai', 'manual'], idempotencyKey,
          });
        }
        continue;
      }

      // Facebook Page Reels API (`DRAFT` or `SCHEDULED`) & Instagram Reels API (only when confirmDirectPublish===true)
      if (dest.platform === 'facebook_reels' || dest.platform === 'instagram_reels') {
        const matched = dest.platform === 'facebook_reels'
          ? pickMetaPageAccount(dest, vaultStatus)
          : pickInstagramAccount(dest, vaultStatus);
        const startMetaFn = deps.startMetaReelsUpload || vaultMod?.startMetaReelsUpload;

        if (!matched || !startMetaFn) {
          const msg = dest.platform === 'facebook_reels'
            ? 'Chưa nối Facebook Page qua nút “Kết nối API” (hoặc chưa chọn Page cho đích này). Chuyển 1 chạm sang AI Chrome (Meta Business Suite Draft) hoặc Đăng tay!'
            : 'Chưa nối Instagram Business Account qua Facebook Page trong “Kết nối API”. Khuyến nghị dùng Meta Business Suite (AI Chrome Draft).';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode: 'api',
            status: 'vault_not_configured',
            visibility: dest.platform === 'instagram_reels' ? 'direct_public' : 'draft',
            idempotencyKey,
            externalUrl: platformUploadUrl(dest.platform, dest, channelMeta?.yt),
            note: msg,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: dest.platform, mode: 'api', ok: false,
            status: 'vault_not_configured', code: 'vault_not_configured',
            suggestedModes: ['chrome_ai', 'manual'],
            externalUrl: platformUploadUrl(dest.platform, dest, channelMeta?.yt),
            copyText, filePath: activeMediaAbs, message: msg, idempotencyKey,
          });
          continue;
        }

        if (!activeMediaAbs && input.dryRun !== true) {
          const msg = 'Thiếu tệp MP4 trên ổ đĩa để đẩy lên Meta Graph API.';
          results.push({destinationId: dest.id, platform: dest.platform, mode: 'api', ok: false, status: 'error', code: 'media_required', message: msg, idempotencyKey});
          continue;
        }

        try {
          const finalStatusOnDone = dest.platform === 'instagram_reels'
            ? 'published'
            : (item.fbVideoState === 'SCHEDULED' ? 'scheduled' : 'draft_ready');
          const visibilityLabel = dest.platform === 'instagram_reels'
            ? 'direct_public'
            : (item.fbVideoState === 'SCHEDULED' ? 'scheduled' : 'draft');

          const metaOut = await startMetaFn({
            platform: dest.platform,
            accountId: String(matched.id),
            videoPath: activeMediaAbs,
            caption: copyText,
            videoState: dest.platform === 'facebook_reels' ? item.fbVideoState : undefined,
            scheduledPublishTime: dest.platform === 'facebook_reels' ? item.fbScheduledUnix : undefined,
            confirmDirectPublish: dest.platform === 'instagram_reels' ? item.confirmDirectPublish === true : undefined,
            dryRun: input.dryRun === true,
          }, {
            onProgress: st => {
              const mapped = st.stage === 'done' ? finalStatusOnDone : (st.stage === 'error' ? 'error' : 'uploading');
              upsertLedgerEntry({
                channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode: 'api',
                status: mapped, visibility: visibilityLabel, pct: st.pct, stage: st.stage, idempotencyKey,
                remoteId: st.result?.videoId || st.result?.mediaId || st.videoId || '',
                externalUrl: st.result?.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
                note: st.result?.note || st.message || '',
                error: st.error || null,
              }, {baseData});
              emit('publish.changed', {channel: slug, episodeKey, destinationId: dest.id, reason: 'upload-progress', status: mapped, pct: st.pct});
            },
          });

          const isDone = Boolean(metaOut?.done || metaOut?.ok);
          const initialStatus = isDone ? finalStatusOnDone : 'uploading';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode: 'api',
            status: initialStatus, visibility: visibilityLabel,
            pct: isDone ? 100 : (metaOut?.pct || 0), stage: isDone ? 'done' : (metaOut?.stage || 'starting'),
            idempotencyKey,
            remoteId: metaOut?.videoId || metaOut?.mediaId || metaOut?.video_id || '',
            externalUrl: metaOut?.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
            note: metaOut?.note || metaOut?.message || (item.fbVideoState === 'SCHEDULED' ? `Đã hẹn lịch FB Page Reels (${item.scheduledTimeVn} VN).` : 'Đã đẩy Nháp lên Meta Graph API (rupload).'),
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: dest.platform, mode: 'api', ok: true,
            status: initialStatus,
            videoState: dest.platform === 'facebook_reels' ? item.fbVideoState : 'PUBLISHED',
            scheduledPublishTime: item.fbScheduledUnix,
            remoteId: metaOut?.videoId || metaOut?.mediaId || metaOut?.video_id || '',
            externalUrl: metaOut?.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
            message: metaOut?.note || metaOut?.message || 'Đã hoàn tất đẩy binary tới Meta Graph API.',
            idempotencyKey,
          });
        } catch (err) {
          const msg = err?.message || 'Lỗi đẩy video lên Meta Graph API.';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode: 'api',
            status: 'error', idempotencyKey, error: msg, note: msg,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: dest.platform, mode: 'api', ok: false, status: 'error',
            code: err?.code || 'meta_api_error', message: msg, suggestedModes: ['chrome_ai', 'manual'], idempotencyKey,
          });
        }
        continue;
      }

      // TikTok Content Posting API v2 (`inbox_draft` or `self_only`)
      if (dest.platform === 'tiktok') {
        const matchedTt = pickTikTokAccount(dest, vaultStatus);
        const startTtFn = deps.startTikTokUpload || vaultMod?.startTikTokUpload;
        if (!matchedTt || !startTtFn) {
          const msg = 'Chưa nối TikTok Content Posting API v2 trong nút “Kết nối API”. Chuyển 1 chạm sang AI Chrome (TikTok Studio Draft) hoặc Đăng tay!';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: 'tiktok', mode: 'api',
            status: 'vault_not_configured', visibility: item.tiktokMode, idempotencyKey,
            externalUrl: platformUploadUrl('tiktok', dest, channelMeta?.yt), note: msg,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: 'tiktok', mode: 'api', ok: false,
            status: 'vault_not_configured', code: 'vault_not_configured',
            suggestedModes: ['chrome_ai', 'manual'],
            externalUrl: platformUploadUrl('tiktok', dest, channelMeta?.yt),
            copyText, filePath: activeMediaAbs, message: msg, idempotencyKey,
          });
          continue;
        }

        if (!activeMediaAbs && input.dryRun !== true) {
          const msg = 'Thiếu tệp MP4 trên ổ đĩa để đẩy lên TikTok API v2.';
          results.push({destinationId: dest.id, platform: 'tiktok', mode: 'api', ok: false, status: 'error', code: 'media_required', message: msg, idempotencyKey});
          continue;
        }

        try {
          const ttOut = await startTtFn({
            openId: String(matchedTt.openId || matchedTt.id),
            videoPath: activeMediaAbs,
            caption: copyText,
            mode: item.tiktokMode,
            dryRun: input.dryRun === true,
          }, {
            onProgress: st => {
              const mapped = st.stage === 'done' ? 'draft_ready' : (st.stage === 'error' ? 'error' : 'uploading');
              upsertLedgerEntry({
                channel: slug, episodeKey, destinationId: dest.id, platform: 'tiktok', mode: 'api',
                status: mapped, visibility: item.tiktokMode, pct: st.pct, stage: st.stage, idempotencyKey,
                remoteId: st.result?.publishId || st.publishId || '',
                externalUrl: platformUploadUrl('tiktok', dest, channelMeta?.yt),
                note: st.result?.message || st.message || '',
                error: st.error || null,
              }, {baseData});
              emit('publish.changed', {channel: slug, episodeKey, destinationId: dest.id, reason: 'upload-progress', status: mapped, pct: st.pct});
            },
          });

          const isTtDone = Boolean(ttOut?.done || ttOut?.ok);
          const initialStatus = isTtDone ? 'draft_ready' : 'uploading';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: 'tiktok', mode: 'api',
            status: initialStatus, visibility: item.tiktokMode,
            pct: isTtDone ? 100 : (ttOut?.pct || 0), stage: isTtDone ? 'done' : (ttOut?.stage || 'starting'),
            idempotencyKey, remoteId: ttOut?.publishId || ttOut?.publish_id || '',
            externalUrl: platformUploadUrl('tiktok', dest, channelMeta?.yt),
            note: ttOut?.note || ttOut?.message || `Đã đẩy TikTok API v2 (${item.tiktokMode}).`,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: 'tiktok', mode: 'api', ok: true,
            status: initialStatus, tiktokMode: item.tiktokMode,
            remoteId: ttOut?.publishId || ttOut?.publish_id || '',
            externalUrl: platformUploadUrl('tiktok', dest, channelMeta?.yt),
            message: ttOut?.note || ttOut?.message || `Đã đẩy TikTok API v2 (${item.tiktokMode}).`,
            idempotencyKey,
          });
        } catch (err) {
          const msg = err?.message || 'Lỗi đẩy video lên TikTok API v2.';
          upsertLedgerEntry({
            channel: slug, episodeKey, destinationId: dest.id, platform: 'tiktok', mode: 'api',
            status: 'error', idempotencyKey, error: msg, note: msg,
          }, {baseData});
          results.push({
            destinationId: dest.id, platform: 'tiktok', mode: 'api', ok: false, status: 'error',
            code: err?.code || 'tiktok_api_error', message: msg, suggestedModes: ['chrome_ai', 'manual'], idempotencyKey,
          });
        }
        continue;
      }
    }

    // B) AI CHROME MODE (Headed Dedicated Profile + Draft-Only + Real Adapters + 1-Session Meta Suite Merge)
    if (mode === 'chrome_ai') {
      const bundle = bundledDestToGroup.get(dest.id) || null;
      if (bundle && executedBundles.has(bundle.bundleKey)) {
        const siblingResult = results.find(r => bundle.destinationIds.includes(r.destinationId));
        const sharedStatus = siblingResult?.status || 'draft_ready';
        upsertLedgerEntry({
          channel: slug, episodeKey, destinationId: dest.id, platform: dest.platform, mode: 'chrome_ai',
          status: sharedStatus, visibility: 'draft', idempotencyKey,
          externalUrl: siblingResult?.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
          handoffUrl: siblingResult?.handoffUrl || null,
          note: 'Đã gộp chung 1 phiên Meta Business Suite (FB + IG · Chỉ Nháp).',
        }, {baseData});
        results.push({
          destinationId: dest.id, platform: dest.platform, mode: 'chrome_ai',
          ok: Boolean(siblingResult?.ok), status: sharedStatus, mergedMetaBundle: true,
          bundleKey: bundle.bundleKey,
          externalUrl: siblingResult?.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
          handoffUrl: siblingResult?.handoffUrl || null,
          copyText, filePath: activeMediaAbs,
          message: 'Đã gộp chung 1 phiên Meta Business Suite (FB Reels + IG Reels · Chỉ Nháp).',
          idempotencyKey,
        });
        continue;
      }

      const bundledDests = bundle
        ? bundle.destinationIds.map(did => destMap.get(did)).filter(Boolean)
        : null;
      if (bundle) executedBundles.add(bundle.bundleKey);

      const existingLedger = getEpisodeLedger(slug, episodeKey, {destinations: destState.destinations, baseData});
      const existingDraftUrl = dest.platform === 'youtube' ? (existingLedger.entries?.[dest.id]?.externalUrl || '') : '';

      const runChromeFn = deps.executeChromeAiDraft || executeChromeAiDraft;
      const chromeOut = await runChromeFn({
        channel: slug,
        destination: dest,
        bundledDestinations: bundledDests,
        channelYt: channelMeta?.yt || null,
        mediaAbsPath: activeMediaAbs,
        copyText,
        title: item.titleOverride || adapted.youtube.title,
        description: item.captionOverride || adapted.youtube.description,
        existingDraftUrl,
        port,
        dryRun: input.dryRun === true,
      }, {
        chromeState: deps.chromeState || null,
        resolveCodexProfile: deps.resolveCodexProfile,
        runHeadedDedicatedDraft: deps.runHeadedDedicatedDraft,
      });

      upsertLedgerEntry({
        channel: slug,
        episodeKey,
        destinationId: dest.id,
        platform: dest.platform,
        mode: 'chrome_ai',
        status: chromeOut.status || (chromeOut.ok ? 'draft_ready' : 'error'),
        visibility: dest.platform === 'youtube' ? 'private' : 'draft',
        idempotencyKey,
        externalUrl: chromeOut.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
        handoffUrl: chromeOut.handoffUrl || null,
        note: chromeOut.message || '',
        error: chromeOut.ok ? null : (chromeOut.message || 'AI Chrome tạm dừng.'),
      }, {baseData});

      results.push({
        destinationId: dest.id,
        platform: dest.platform,
        mode: 'chrome_ai',
        adapter: chromeOut.adapter || null,
        ok: Boolean(chromeOut.ok),
        status: chromeOut.status || (chromeOut.ok ? 'draft_ready' : 'error'),
        code: chromeOut.code,
        mergedMetaBundle: Boolean(bundle),
        bundleKey: bundle?.bundleKey || null,
        externalUrl: chromeOut.externalUrl || platformUploadUrl(dest.platform, dest, channelMeta?.yt),
        handoffUrl: chromeOut.handoffUrl || null,
        copyText,
        filePath: activeMediaAbs,
        message: chromeOut.message || '',
        idempotencyKey,
      });
      continue;
    }

    // C) MANUAL 1-CLICK ASSIST MODE
    const manualFn = deps.openManualPublishAssist || openManualPublishAssist;
    const revealOnce = results.every(r => !r.explorerRevealed) && item.revealExplorer !== false;
    const manOut = await manualFn({
      channel: slug,
      destination: dest,
      channelYt: channelMeta?.yt || null,
      mediaAbsPath: activeMediaAbs,
      copyText,
      revealExplorer: revealOnce,
      port,
    }, {
      openChrome: deps.openChrome,
      revealFile: deps.revealFile,
    });

    upsertLedgerEntry({
      channel: slug,
      episodeKey,
      destinationId: dest.id,
      platform: dest.platform,
      mode: 'manual',
      status: 'manual_opened',
      visibility: dest.platform === 'youtube' ? 'private' : 'draft',
      idempotencyKey,
      externalUrl: manOut.externalUrl,
      note: manOut.message,
    }, {baseData});

    results.push({
      destinationId: dest.id,
      platform: dest.platform,
      mode: 'manual',
      ok: true,
      status: 'manual_opened',
      browserOpened: manOut.browserOpened,
      explorerRevealed: manOut.explorerRevealed,
      externalUrl: manOut.externalUrl,
      copyText,
      filePath: activeMediaAbs,
      message: manOut.message,
      idempotencyKey,
    });
  }

  emit('publish.changed', {channel: slug, episodeKey, reason: 'batch-executed', batchId, count: results.length});

  const ledger = getEpisodeLedger(slug, episodeKey, {destinations: destState.destinations, baseData});
  return {
    ok: true,
    batchId,
    channel: slug,
    episodeKey,
    mergedMetaBundles,
    results,
    ledger,
  };
}
