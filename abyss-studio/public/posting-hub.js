/* Abyss Studio — Omni-Post Studio Controller (#posting · Wave 3)
 * Modular 1-video -> multi-platform publisher (YouTube, Facebook Page Reels,
 * Facebook Personal Reels [AI Chrome/Manual], TikTok, optional Instagram Reels).
 * Supports API / AI Chrome (Draft-Only) / Manual modes, Windows DPAPI Vault Dialog,
 * Media Preflight + Companion Shorts 1-click switch + Cinema-Band 9:16 Reframe,
 * FB Page Draft/Schedule (VN time), Fleet 2-PC remote dispatch chip, Stagger Hint,
 * 3-color Viral Health traffic-light + 5 North-Star micro-form, and live SSE progress. */

import {onStudioEvent} from './sse-client.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const icon = (id, cls = 'ui-icon') =>
  `<svg class="${cls}" aria-hidden="true" focusable="false"><use href="/ui-icons.svg#${esc(id)}"></use></svg>`;

const PLATFORM_META = {
  youtube: {
    short: 'YT',
    name: 'YouTube',
    icon: 'platform-youtube',
    maxChars: 5000,
    maxHashtags: 15,
    draftLabel: 'Nháp (Riêng tư)',
    studioUrl: 'https://studio.youtube.com/',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    chromeTarget: 'studio',
  },
  facebook_reels: {
    short: 'FB',
    name: 'Facebook Page',
    icon: 'platform-facebook',
    maxChars: 2200,
    maxHashtags: 10,
    draftLabel: 'Nháp (Page)',
    studioUrl: 'https://business.facebook.com/latest/reels_composer',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    chromeTarget: 'meta-suite',
  },
  facebook_profile_reels: {
    short: 'FB cá nhân',
    name: 'Facebook Cá nhân',
    icon: 'platform-facebook',
    maxChars: 2200,
    maxHashtags: 10,
    draftLabel: 'Nháp · Chrome riêng',
    studioUrl: 'https://www.facebook.com/reels/create',
    supportedModes: ['chrome_ai', 'manual'],
    chromeTarget: 'facebook-profile-reels',
  },
  instagram_reels: {
    short: 'IG',
    name: 'Instagram Reels',
    icon: 'platform-instagram',
    maxChars: 2200,
    maxHashtags: 5,
    draftLabel: 'Nháp (Meta Suite)',
    studioUrl: 'https://business.facebook.com/latest/reels_composer',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    chromeTarget: 'meta-suite',
  },
  tiktok: {
    short: 'TT',
    name: 'TikTok',
    icon: 'platform-tiktok',
    maxChars: 2200,
    maxHashtags: 5,
    draftLabel: 'Nháp (Inbox / Riêng tư)',
    studioUrl: 'https://www.tiktok.com/tiktokstudio/upload',
    supportedModes: ['api', 'chrome_ai', 'manual'],
    chromeTarget: 'tiktok-studio',
  },
};

const MODE_OPTIONS = [
  {id: 'api', label: 'API', icon: 'mode-api'},
  {id: 'chrome_ai', label: 'AI Chrome', icon: 'mode-chrome-ai'},
  {id: 'manual', label: 'Đăng tay', icon: 'mode-manual'},
];

function normalizeMode(raw, platform = '') {
  const m = String(raw || '').toLowerCase();
  const allowed = PLATFORM_META[platform]?.supportedModes || ['api', 'chrome_ai', 'manual'];
  let mode = 'manual';
  if (m === 'api' || m === 'api_draft' || m === 'api_direct') mode = 'api';
  else if (m === 'chrome_ai' || m === 'chrome_ai_draft' || m === 'ai_chrome') mode = 'chrome_ai';
  if (!allowed.includes(mode)) return allowed[0] || 'manual';
  return mode;
}

function countHashtags(text) {
  const matches = String(text || '').match(/#[\p{L}\p{N}_]+/gu);
  return matches ? matches.length : 0;
}

function defaultDestinationsForChannel(doc) {
  // Instagram is intentionally hidden by default (user adds via "+ Thêm đích" when ready)
  const ch = doc?.channel || {};
  const label = ch.title || ch.id || 'Kênh hiện tại';
  const handle = ch.youtubeHandle ? ` (${ch.youtubeHandle})` : '';
  return [
    {
      id: `yt-${ch.id || 'main'}`,
      platform: 'youtube',
      label: `${label}${handle}`,
      accountRef: ch.yt || '',
      defaultMode: ch.authorized ? 'api' : 'manual',
      apiReady: Boolean(ch.authorized && ch.yt),
      chromeAutomationReady: true,
      enabled: true,
    },
    {
      id: `fb-${ch.id || 'main'}`,
      platform: 'facebook_reels',
      label: `Page ${label}`,
      defaultMode: 'chrome_ai',
      apiReady: false,
      chromeAutomationReady: false,
      enabled: false,
    },
    {
      id: `fbp-${ch.id || 'main'}`,
      platform: 'facebook_profile_reels',
      label: `FB Cá nhân · ${label}`,
      defaultMode: 'chrome_ai',
      apiReady: false,
      chromeAutomationReady: false,
      enabled: false,
    },
    {
      id: `tt-${ch.id || 'main'}`,
      platform: 'tiktok',
      label: `@${(ch.slug || ch.id || 'channel').replace(/[^a-z0-9._]/gi, '')}`,
      defaultMode: 'chrome_ai',
      apiReady: false,
      chromeAutomationReady: false,
      enabled: false,
    },
  ];
}

function defaultVnScheduleInput() {
  const d = new Date(Date.now() + 2 * 3600 * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildSafeZoneSvg() {
  // Universal 9:16 1080x1920 Safe Zone: x: 90..910 (820px), y: 270..1248 (978px)
  return `<svg viewBox="0 0 1080 1920" aria-hidden="true">
    <rect x="0" y="0" width="1080" height="270" fill="rgba(239,68,68,0.28)"/>
    <rect x="0" y="1248" width="1080" height="672" fill="rgba(239,68,68,0.32)"/>
    <rect x="0" y="270" width="90" height="978" fill="rgba(239,68,68,0.20)"/>
    <rect x="910" y="270" width="170" height="978" fill="rgba(239,68,68,0.28)"/>
    <rect x="90" y="270" width="820" height="978" fill="none" stroke="#5eead4" stroke-width="8" stroke-dasharray="24 14"/>
    <text x="540" y="155" text-anchor="middle" fill="#fecaca" font-size="44" font-weight="700" font-family="sans-serif">THANH TRÊN (0–270px)</text>
    <text x="500" y="340" text-anchor="middle" fill="#a7f3d0" font-size="42" font-weight="700" font-family="sans-serif">VÙNG AN TOÀN 4 NỀN TẢNG</text>
    <text x="500" y="1195" text-anchor="middle" fill="#a7f3d0" font-size="36" font-weight="600" font-family="sans-serif">820 × 978 px · PHỤ ĐỀ / HOOK</text>
    <text x="540" y="1560" text-anchor="middle" fill="#fecaca" font-size="44" font-weight="700" font-family="sans-serif">CAPTION / NÚT CTA (1248–1920px)</text>
  </svg>`;
}

export function mountPostingHub({
  getDoc,
  getChannel,
  reloadMonitor,
  renderActions,
  olderFieldnotesPackage,
  dateFmt,
  onNavigate,
} = {}) {
  const $ = id => document.getElementById(id);
  const root = $('posting');
  if (!root) return null;

  const state = {
    channelId: '',
    episode: '',
    mediaPath: '',
    mediaUrl: '',
    pack: null,
    postingSignature: '',
    workspace: null,
    destinations: [],
    selected: new Set(),
    modes: new Map(),           // destId -> 'api' | 'chrome_ai' | 'manual'
    fbVideoState: new Map(),    // destId -> 'DRAFT' | 'SCHEDULED'
    fbScheduleVn: new Map(),    // destId -> 'YYYY-MM-DDTHH:mm'
    tiktokMode: new Map(),      // destId -> 'inbox_draft' | 'self_only'
    igConfirmed: new Set(),     // destId with explicit user confirmation for IG direct publish
    overrides: new Map(),       // destId -> { caption, title, pinnedComment, customized }
    expandedRows: new Set(),    // destId with open caption override drawer
    metricsOpenRows: new Set(), // destId with open 5-metric viral micro-form
    rowRuntime: new Map(),      // destId -> { status, pct, message, url, handoffUrl, copyText, hitl, error }
    adapted: null,
    preflight: null,
    safeZoneOn: false,
    executing: false,
    hybridTimer: null,
    lastHybrid: null,
    chromeProfiles: [],
    vault: null,
    fleetNodes: [],
    companionShorts: [],
    recommendedReframeMode: 'cinema-band',
    staggerHint: '',
    vaultTab: 'meta',
    tiktokOauthState: '',
  };

  function setFeedback(msg, isError = false) {
    const el = $('post-feedback');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', Boolean(msg && isError));
  }

  function setVaultMsg(msg, isError = false) {
    const el = $('op-vault-msg');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', Boolean(msg && isError));
  }

  async function postJSON(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || data.message || `Lỗi máy chủ (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function getMasterPayload() {
    const title = ($('post-title')?.value || '').trim();
    const description = ($('post-description')?.value || '').trim();
    const tags = ($('post-tags')?.value || '').trim();
    const aspect = state.preflight?.aspect || (state.pack?.format === 'short' ? '9:16' : '16:9');
    return {
      title,
      description,
      tags,
      format: aspect === '9:16' || state.pack?.format === 'short' ? 'short' : 'long',
    };
  }

  function fallbackAdaptPlatform(platform, master) {
    const title = master.title || '';
    const desc = master.description || '';
    const rawTags = (master.tags || '')
      .split(/[,\n]+/)
      .map(s => s.trim().replace(/^#+/, '').replace(/\s+/g, ''))
      .filter(Boolean);
    const hashtags = rawTags.slice(0, platform === 'tiktok' || platform === 'instagram_reels' ? 5 : 8).map(t => `#${t}`);
    const firstPara = desc.split(/\n{2,}/)[0] || desc.slice(0, 220);

    if (platform === 'youtube') {
      return {title, caption: desc, tags: master.tags};
    }
    if (platform === 'tiktok') {
      const hook = [title, firstPara].filter(Boolean).join('\n').slice(0, 1950);
      const ttTags = hashtags.slice(0, 5).join(' ');
      return {caption: [hook, ttTags].filter(Boolean).join('\n\n').slice(0, 2200)};
    }
    if (platform === 'instagram_reels') {
      const body = [title, firstPara, 'Lưu lại hoặc gửi cho người cần xem clip này!'].filter(Boolean).join('\n\n');
      const igTags = hashtags.slice(0, 5).join(' ');
      return {caption: [body, igTags].filter(Boolean).join('\n\n').slice(0, 2200)};
    }
    const fbBody = [title, firstPara, 'Bạn nghĩ sao về khoảnh khắc này? Bình luận bên dưới nhé!'].filter(Boolean).join('\n\n');
    const fbTags = hashtags.slice(0, 4).join(' ');
    return {
      caption: [fbBody, fbTags].filter(Boolean).join('\n\n').slice(0, 2200),
      pinnedComment: title ? `Xem bản đầy đủ & chi tiết hơn trên kênh: ${title}` : '',
    };
  }

  function getEffectiveCaption(dest) {
    const ov = state.overrides.get(dest.id);
    if (ov?.customized) return ov;
    const adaptedMap = state.adapted?.platforms || state.adapted || {};
    const adaptedKey = dest.platform === 'facebook_profile_reels' ? 'facebook_reels' : dest.platform;
    const adaptedEntry = adaptedMap[dest.platform] || adaptedMap[adaptedKey];
    if (adaptedEntry && (adaptedEntry.caption || adaptedEntry.description)) {
      return {
        title: adaptedEntry.title || getMasterPayload().title,
        caption: adaptedEntry.caption || adaptedEntry.description || '',
        pinnedComment: adaptedEntry.pinnedComment || adaptedEntry.firstComment || '',
        customized: false,
      };
    }
    return {...fallbackAdaptPlatform(adaptedKey, getMasterPayload()), customized: false};
  }

  function computeMetaBundleGroups() {
    const byKey = new Map();
    for (const d of state.destinations) {
      if (!state.selected.has(d.id)) continue;
      if (d.platform !== 'facebook_reels' && d.platform !== 'instagram_reels') continue;
      if ((state.modes.get(d.id) || normalizeMode(d.defaultMode, d.platform)) !== 'chrome_ai') continue;
      const key = `${d.chromeProfileId || state.channelId || 'default'}::${d.metaBundleGroup || 'meta'}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(d);
    }
    const bundledIds = new Set();
    let bundleCount = 0;
    for (const list of byKey.values()) {
      const hasFb = list.some(d => d.platform === 'facebook_reels');
      const hasIg = list.some(d => d.platform === 'instagram_reels');
      if (hasFb && hasIg) {
        bundleCount++;
        for (const d of list) bundledIds.add(d.id);
      }
    }
    return {bundledIds, bundleCount};
  }

  function remoteNodeBadgeLabel(dest) {
    const node = String(dest.assignedNode || '').trim().toLowerCase();
    if (!node || node === 'local' || node === 'any' || node === 'hybrid') return '';
    const localNode = state.fleetNodes.find(n => n.isLocal);
    const localRole = String(localNode?.role || '').toLowerCase();
    const localId = String(localNode?.id || '').toLowerCase();
    if (node === localId) return '';
    if (node === 'laptop-burst' && localRole !== 'hub' && localRole !== 'hybrid' && !localId.includes('pc-247')) return '';
    const match = state.fleetNodes.find(n => String(n.id || '').toLowerCase() === node);
    if (match?.isLocal) return '';
    if (match) return match.label || (node === 'pc-247-hub' ? 'PC 24/7' : node);
    return node === 'pc-247-hub' ? 'PC 24/7' : '';
  }

  function renderPreflight() {
    const bar = $('op-preflight-strip');
    if (!bar) return;
    const pf = state.preflight;
    const hasMedia = Boolean(state.mediaPath || state.pack?.video);
    if (!hasMedia) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    if (!pf) {
      bar.className = 'op-preflight-strip';
      bar.innerHTML = `<div class="op-preflight-info">${icon('film')}<span>Đang kiểm tra thông số video (ffprobe)…</span></div>`;
      return;
    }

    const w = pf.width || 0;
    const h = pf.height || 0;
    const isVertical = pf.isVertical ?? (pf.aspect === '9:16' || (h > w && w > 0));
    const aspectLabel = pf.aspect || (w && h ? (isVertical ? '9:16' : '16:9') : '—');
    const dur = Number.isFinite(pf.durationSec) ? `${pf.durationSec.toFixed(1)}s` : '';
    const size = Number.isFinite(pf.sizeMB) ? `${pf.sizeMB.toFixed(1)} MB` : '';
    const codecs = [pf.vcodec, pf.acodec].filter(Boolean).join('/').toUpperCase();
    const faststart = pf.faststart !== false;
    const verticalChecked = state.destinations.some(
      d => state.selected.has(d.id) && d.platform !== 'youtube',
    );
    const needs916 = !isVertical && verticalChecked;
    const overFb90 = isVertical && Number.isFinite(pf.durationSec) && pf.durationSec > 88;
    const overIgSize = isVertical && Number.isFinite(pf.sizeMB) && pf.sizeMB > 280;
    const hasWarn = !faststart || needs916 || overFb90 || overIgSize || Boolean(pf.warnings?.length);

    bar.className = `op-preflight-strip ${hasWarn ? 'is-warn' : 'is-ok'}`;
    const chips = [
      w && h ? `<span>${w}×${h}</span>` : '',
      `<span class="${needs916 ? 'is-warn' : ''}">${esc(aspectLabel)}</span>`,
      dur ? `<span class="${overFb90 ? 'is-warn' : ''}">${esc(dur)}</span>` : '',
      size ? `<span class="${overIgSize ? 'is-warn' : ''}">${esc(size)}</span>` : '',
      codecs ? `<span>${esc(codecs)}</span>` : '',
      `<span class="${faststart ? '' : 'is-warn'}">${faststart ? 'faststart ✓' : 'thiếu faststart'}</span>`,
    ].filter(Boolean).join('');

    const warnNote = needs916
      ? 'Video ngang 16:9 — Reels/TikTok cần bản dọc 9:16.'
      : overFb90 && overIgSize
        ? 'Video >88s (FB Reels API giới hạn 90s) và >280 MB (vượt ngưỡng an toàn IG Reels).'
        : overFb90
          ? 'Video >88s (FB Reels API giới hạn 90s).'
          : overIgSize
            ? 'File >280 MB (vượt ngưỡng an toàn IG Reels).'
            : !faststart
              ? 'Nên chuẩn hóa faststart (<1s, không giảm chất lượng) cho Meta/IG.'
              : !isVertical
                ? 'Sẵn sàng cho YouTube Long (dùng “Cắt nhanh 9:16” cho Reels/TikTok).'
                : 'Sẵn sàng xuất bản đa nền tảng.';

    const btns = [];
    if (!isVertical && state.companionShorts.length > 0) {
      const firstShort = state.companionShorts[0];
      btns.push(`<button type="button" class="op-companion-pill" data-op-companion="0" title="Chuyển ngay sang bản Short 9:16 đã dựng sẵn cho tập này">${icon('sparkles')} Có sẵn Short 9:16: ${esc(firstShort.label || firstShort.id)} — Dùng ngay</button>`);
    }
    if (!faststart) {
      btns.push(`<button type="button" id="op-btn-faststart">${icon('wrench')} Chuẩn hóa Faststart</button>`);
    }
    if (!isVertical) {
      btns.push(`<button type="button" id="op-btn-reframe">${icon('scissors')} Cắt nhanh 9:16</button>`);
    }

    bar.innerHTML = `
      <div class="op-preflight-info">
        ${icon(hasWarn ? 'alert-triangle' : 'check-circle')}
        <div class="op-spec-chips">${chips}</div>
        <span>${esc(warnNote)}</span>
      </div>
      ${btns.length ? `<div class="op-preflight-actions">${btns.join('')}</div>` : ''}
    `;

    const frame = $('op-player-frame');
    if (frame) frame.classList.toggle('is-vertical', Boolean(isVertical));

    // Sync default reframe mode selector
    const modeSel = $('op-reframe-mode');
    if (modeSel && state.recommendedReframeMode && !modeSel.dataset.userTouched) {
      modeSel.value = state.recommendedReframeMode;
    }
  }

  function renderSafeZone() {
    const host = $('op-safezone-overlay');
    const btn = $('op-safezone-toggle');
    if (btn) btn.setAttribute('aria-pressed', String(state.safeZoneOn));
    if (!host) return;
    host.hidden = !state.safeZoneOn;
    if (state.safeZoneOn && !host.innerHTML) {
      host.innerHTML = buildSafeZoneSvg();
    }
  }

  function renderStaggerHint() {
    const el = $('op-stagger-hint');
    if (!el) return;
    if (!state.staggerHint) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = `${icon('clock')}<span>${esc(state.staggerHint)}</span>`;
  }

  function vaultTabForPlatform(platform) {
    if (platform === 'youtube') return 'youtube';
    if (platform === 'facebook_reels') return 'meta';
    if (platform === 'facebook_profile_reels') return 'fb_profile';
    if (platform === 'tiktok') return 'tiktok';
    if (platform === 'instagram_reels') return 'instagram';
    return 'meta';
  }

  function renderConnectDock() {
    const dock = $('op-connect-dock');
    if (!dock) return;
    const doc = getDoc?.();
    const ws = state.workspace || {};
    const v = state.vault || {};
    const ytAuth = ws.youtube || state.lastHybrid?.status || {};
    const ytLinked = Boolean(doc?.channel?.yt || ws.youtubeChannelId);
    const ytAuthorized = Boolean(ytAuth.authorized || doc?.channel?.authorized);
    const ytUploadReady = Boolean(ytAuth.uploadAuthorized);

    const fbPages = v.meta?.pages || v.facebookPages || [];
    const ttAccs = v.tiktok?.accounts || v.tiktokAccounts || [];
    const igAccs = (v.meta?.instagramAccounts?.length ? v.meta.instagramAccounts : null)
      || fbPages.filter(p => (p.instagramBusiness || p.instagramBusinessAccount)?.id).map(p => p.instagramBusiness || p.instagramBusinessAccount);

    const fbDest = state.destinations.find(d => d.platform === 'facebook_reels');
    const fbpDest = state.destinations.find(d => d.platform === 'facebook_profile_reels');
    const ttDest = state.destinations.find(d => d.platform === 'tiktok');
    const igDest = state.destinations.find(d => d.platform === 'instagram_reels');

    const ytState = ytUploadReady
      ? {dot: 'is-green', text: 'API Nháp sẵn sàng', ready: true}
      : ytAuthorized
        ? {dot: 'is-amber', text: 'Cấp quyền 1 lần', ready: false}
        : ytLinked
          ? {dot: 'is-amber', text: 'Cần xác nhận OAuth', ready: false}
          : {dot: 'is-muted', text: 'Chưa nối OAuth', ready: false};

    const fbState = fbPages.length
      ? {dot: 'is-green', text: `${fbPages.length} Page đã nối`, ready: true}
      : fbDest?.chromeAutomationReady
        ? {dot: 'is-cyan', text: 'AI Chrome sẵn', ready: true}
        : {dot: 'is-muted', text: 'Kết nối API / Chrome', ready: false};

    const fbpState = fbpDest?.chromeAutomationReady
      ? {dot: 'is-cyan', text: 'Chrome riêng sẵn', ready: true}
      : {dot: 'is-muted', text: 'Gắn Chrome riêng', ready: false};

    const ttState = ttAccs.length
      ? {dot: 'is-green', text: ttAccs.length === 1 ? `@${ttAccs[0].username || ttAccs[0].displayName || 'TikTok'}` : `${ttAccs.length} TK đã nối`, ready: true}
      : ttDest?.chromeAutomationReady
        ? {dot: 'is-cyan', text: 'AI Chrome sẵn', ready: true}
        : {dot: 'is-muted', text: 'Kết nối API / Chrome', ready: false};

    const igConnected = Boolean(igAccs.length || igDest);
    const igText = igAccs.length ? `@${igAccs[0].username || 'IG'}` : (igDest ? 'Instagram · Đã bật' : '+ Instagram');

    const tile = (tab, platCls, iconId, label, st) => `
      <button type="button" class="op-dock-tile${st.ready ? ' is-ready' : ''}" data-dock-tab="${tab}" title="Bấm để kết nối hoặc cài đặt ${esc(label)}">
        <span class="op-dock-icon is-${platCls}">${icon(iconId)}</span>
        <span class="op-dock-meta">
          <strong>${esc(label)}</strong>
          <span class="op-dock-state"><i class="op-dock-dot ${st.dot}"></i><span>${esc(st.text)}</span></span>
        </span>
      </button>`;

    dock.innerHTML = [
      tile('youtube', 'youtube', 'platform-youtube', 'YouTube', ytState),
      tile('meta', 'facebook_reels', 'platform-facebook', 'Facebook Page', fbState),
      tile('fb_profile', 'facebook_profile_reels', 'platform-facebook', 'FB Cá nhân', fbpState),
      tile('tiktok', 'tiktok', 'platform-tiktok', 'TikTok', ttState),
      `<button type="button" class="op-dock-ig-pill${igConnected ? ' is-connected' : ''}" data-dock-tab="instagram" title="Mở rộng sang Instagram Reels khi sẵn sàng">${icon('platform-instagram')}<span>${esc(igText)}</span></button>`,
    ].join('');
  }

  function renderDestinations() {
    const host = $('op-dest-list');
    if (!host) return;
    if (!state.destinations.length) {
      host.innerHTML = '<p class="empty">Chưa có đích xuất bản nào. Bấm "+ Thêm đích" hoặc "Kết nối API" để bắt đầu.</p>';
      renderStaggerHint();
      renderStickyBar();
      return;
    }

    const {bundledIds} = computeMetaBundleGroups();
    const ledgerEntries = state.workspace?.ledger?.entries || state.workspace?.ledger || state.workspace?.receipts || {};

    host.innerHTML = state.destinations.map(dest => {
      const meta = PLATFORM_META[dest.platform] || PLATFORM_META.youtube;
      const supportedModes = dest.supportedModes || meta.supportedModes || ['api', 'chrome_ai', 'manual'];
      const checked = state.selected.has(dest.id);
      const mode = normalizeMode(state.modes.get(dest.id) || dest.defaultMode, dest.platform);
      const isIgDirect = dest.platform === 'instagram_reels' && mode === 'api';
      const isFbPageApi = dest.platform === 'facebook_reels' && mode === 'api';
      const isTikTokApi = dest.platform === 'tiktok' && mode === 'api';
      const fbState = state.fbVideoState.get(dest.id) || 'DRAFT';
      const fbSched = state.fbScheduleVn.get(dest.id) || defaultVnScheduleInput();
      const ttMode = state.tiktokMode.get(dest.id) || 'inbox_draft';
      const igConfirmed = state.igConfirmed.has(dest.id);
      const expanded = state.expandedRows.has(dest.id);
      const metricsOpen = state.metricsOpenRows.has(dest.id);
      const bundled = bundledIds.has(dest.id);
      const remoteNode = remoteNodeBadgeLabel(dest);
      const runtime = state.rowRuntime.get(dest.id);
      const receipt = ledgerEntries[dest.id] || dest.lastReceipt || null;
      const eff = getEffectiveCaption(dest);
      const charCount = (eff.caption || '').length;
      const hashCount = countHashtags(eff.caption || '');
      const hashOver = hashCount > meta.maxHashtags;
      const charOver = charCount > meta.maxChars;
      const chromeReady = dest.chromeAutomationReady ?? (dest.chromeReady !== false);

      const connHtml = mode === 'api'
        ? (dest.apiReady
            ? 'API sẵn sàng'
            : `<span>${esc(dest.platform === 'youtube' ? 'Cần cấp quyền Đẩy Nháp' : 'Chưa nối API')}</span><button type="button" class="op-inline-connect" data-dock-tab="${vaultTabForPlatform(dest.platform)}">Kết nối →</button>`)
        : mode === 'chrome_ai'
          ? (chromeReady
              ? esc(`Chrome riêng${dest.chromeProfileId ? ' · ' + dest.chromeProfileId : ''}`)
              : `<span>Chưa bật Chrome riêng</span><button type="button" class="op-inline-connect" data-dock-tab="${vaultTabForPlatform(dest.platform)}">Cài đặt →</button>`)
          : 'Mở Chrome & chép nhanh';

      const safetyBadge = isIgDirect
        ? `<span class="badge b-private">${icon('alert-triangle')} Công khai ngay</span>`
        : isFbPageApi && fbState === 'SCHEDULED'
          ? `<span class="badge b-scheduled">Hẹn lịch (VN)</span>`
          : `<span class="badge">${esc(meta.draftLabel)}</span>`;

      const receiptUrl = runtime?.url || receipt?.externalUrl || receipt?.studioUrl || '';
      const handoffUrl = runtime?.handoffUrl || receipt?.handoffUrl || '#chrome';
      const receiptStatus = runtime?.status || receipt?.status || '';
      const isDone = ['draft_ready', 'uploaded', 'published', 'marked_done', 'done', 'private_draft', 'scheduled'].includes(receiptStatus);
      const isRemote = Boolean(runtime?.remote || String(receipt?.stage || '').startsWith('fleet:') || receiptStatus === 'dispatched_remote' || receiptStatus === 'queued_remote');
      const health = receipt?.health || 'none';
      const healthLabel = health === 'green' ? 'Tốt' : health === 'yellow' ? 'Trung bình' : health === 'red' ? 'Cần tối ưu' : 'Ghi chỉ số';
      const m = receipt?.metrics || {};

      let statusHtml = '';
      if (runtime?.hitl || receiptStatus === 'needs_human' || receiptStatus === 'needs_human_review') {
        statusHtml = `
          <div class="op-row-status is-hitl">
            <div class="op-row-status-line">
              <span>${icon('alert-triangle')} <strong>Chờ xác nhận thủ công:</strong> ${esc(runtime?.message || receipt?.note || 'Kiểm tra trên cửa sổ Chrome riêng rồi bấm Đăng hoặc lưu Nháp.')}</span>
              <a class="text-link" href="${esc(handoffUrl)}">Mở Chrome xác nhận</a>
            </div>
          </div>`;
      } else if (runtime?.error || runtime?.message || isRemote || (Number.isFinite(runtime?.pct) && runtime.pct > 0 && runtime.pct < 100)) {
        statusHtml = `
          <div class="op-row-status">
            <div class="op-row-status-line">
              <span>${esc(runtime?.error || runtime?.message || (isRemote ? `Đã chuyển job qua Tailscale sang ${remoteNode || 'PC 24/7'}…` : ''))}</span>
              <div style="display:flex;align-items:center;gap:8px">
                ${runtime?.copyText ? `<button type="button" class="op-copy-btn" data-op-copy-raw="${esc(dest.id)}">${icon('copy-check')} Chép caption</button>` : ''}
                ${Number.isFinite(runtime?.pct) ? `<b>${Math.round(runtime.pct)}%</b>` : ''}
              </div>
            </div>
            ${Number.isFinite(runtime?.pct) && !runtime?.error ? `<div class="op-row-meter"><i style="width:${Math.min(100, Math.max(4, runtime.pct))}%"></i></div>` : ''}
          </div>`;
      } else if (isDone) {
        statusHtml = `
          <div class="op-row-status">
            <div class="op-row-status-line">
              <span style="color:var(--accent-teal)">${icon('check-circle')} Đã ghi nhận: ${esc(receiptStatus === 'marked_done' || receiptStatus === 'published' ? 'Đã đăng xong' : receiptStatus === 'scheduled' ? 'Đã hẹn lịch' : 'Đã tạo Nháp')}</span>
              <div style="display:flex;align-items:center;gap:8px">
                <button type="button" class="op-health-btn" data-op-metrics-toggle="${esc(dest.id)}" title="Ghi 5 chỉ số Viral North-Star (3s Hold · APV · Shares · Engaged · Bridge CTR)"><i class="op-health-dot is-${esc(health)}"></i><span>${healthLabel}</span></button>
                ${receiptUrl ? `<a class="text-link" href="${esc(receiptUrl)}" target="_blank" rel="noopener noreferrer">Mở nháp ${icon('external-link')}</a>` : ''}
              </div>
            </div>
          </div>`;
      }

      const metricsPopHtml = metricsOpen ? `
        <form class="op-metrics-pop" data-op-metrics-form="${esc(dest.id)}">
          <div class="op-override-head">
            <strong>5 chỉ số Viral North-Star · ${esc(meta.name)}</strong>
            <span class="sub">Tự tính đèn sức khỏe 🟢 / 🟡 / 🔴</span>
          </div>
          <div class="op-metrics-grid">
            <label>3s Hold (%)<input name="hold3s" type="number" min="0" max="100" step="0.1" value="${esc(m.hold3s ?? '')}" placeholder="80"></label>
            <label>APV (%)<input name="apvPct" type="number" min="0" max="300" step="0.1" value="${esc(m.apvPct ?? '')}" placeholder="90"></label>
            <label>Shares/Reach %<input name="sharesRate" type="number" min="0" max="100" step="0.01" value="${esc(m.sharesRate ?? '')}" placeholder="1.5"></label>
            <label>Engaged Ratio<input name="engagedRatio" type="number" min="0" max="1" step="0.01" value="${esc(m.engagedRatio ?? '')}" placeholder="0.72"></label>
            <label>Bridge CTR %<input name="bridgeCtr" type="number" min="0" max="100" step="0.1" value="${esc(m.bridgeCtr ?? '')}" placeholder="3.2"></label>
          </div>
          <div class="op-override-foot">
            <span>Ghi nhẹ vào sổ xuất bản — không tạo tab thống kê thừa.</span>
            <div style="display:flex;gap:6px">
              <button type="button" data-op-metrics-toggle="${esc(dest.id)}">Đóng</button>
              <button type="submit" class="btn-primary">Lưu chỉ số</button>
            </div>
          </div>
        </form>` : '';

      const modePills = MODE_OPTIONS
        .filter(opt => supportedModes.includes(opt.id))
        .map(opt => {
          const active = mode === opt.id;
          const igDirectCls = dest.platform === 'instagram_reels' && opt.id === 'api' ? ' is-ig-direct' : '';
          return `<button type="button" class="${igDirectCls}" data-op-mode="${esc(dest.id)}" data-mode="${opt.id}" aria-pressed="${active}" title="${esc(opt.label)}">${icon(opt.icon)}<span>${opt.label}</span></button>`;
        }).join('');

      const fbApiSubbar = isFbPageApi ? `
        <div class="op-api-subbar">
          <div class="op-mode-pills" role="group" aria-label="Trạng thái Facebook Page Reels">
            <button type="button" data-op-fb-state="${esc(dest.id)}" data-val="DRAFT" aria-pressed="${fbState === 'DRAFT'}">Lưu Nháp</button>
            <button type="button" data-op-fb-state="${esc(dest.id)}" data-val="SCHEDULED" aria-pressed="${fbState === 'SCHEDULED'}">Hẹn lịch (VN)</button>
          </div>
          ${fbState === 'SCHEDULED' ? `<input type="datetime-local" data-op-fb-time="${esc(dest.id)}" value="${esc(fbSched)}" aria-label="Giờ hẹn lịch Facebook Page (VN)">` : '<span class="sub">Mặc định tạo bản nháp an toàn trên Page.</span>'}
        </div>` : '';

      const tiktokApiSubbar = isTikTokApi ? `
        <div class="op-api-subbar">
          <div class="op-mode-pills" role="group" aria-label="Chế độ TikTok API">
            <button type="button" data-op-tt-mode="${esc(dest.id)}" data-val="inbox_draft" aria-pressed="${ttMode === 'inbox_draft'}">Inbox Draft</button>
            <button type="button" data-op-tt-mode="${esc(dest.id)}" data-val="self_only" aria-pressed="${ttMode === 'self_only'}">Riêng tư (SELF_ONLY)</button>
          </div>
        </div>` : '';

      const igGuardHtml = checked && isIgDirect ? `
        <div class="op-ig-guard">
          <span>${icon('alert-triangle')} Instagram Graph API <strong>KHÔNG có chế độ Nháp</strong> — gọi API sẽ đăng công khai ngay! Khuyên chuyển sang <strong>AI Chrome (Meta Suite)</strong>.</span>
          <label><input type="checkbox" data-op-ig-confirm="${esc(dest.id)}" ${igConfirmed ? 'checked' : ''}> Tôi xác nhận đăng công khai IG ngay</label>
        </div>` : '';

      const overrideHtml = expanded ? `
        <div class="op-override-drawer">
          <div class="op-override-head">
            <strong>Caption riêng cho ${esc(meta.name)}${eff.customized ? ' · Đã tùy chỉnh' : ' · Tự tối ưu từ bản gốc'}</strong>
            <div class="op-counters">
              <span class="${charOver ? 'is-over' : ''}">${charCount}/${meta.maxChars} ký tự</span>
              <span class="${hashOver ? 'is-over' : ''}">${hashCount}/${meta.maxHashtags} #hashtag</span>
            </div>
          </div>
          <textarea data-op-caption="${esc(dest.id)}" rows="3" placeholder="Caption cho ${esc(meta.name)}…">${esc(eff.caption || '')}</textarea>
          ${(dest.platform === 'facebook_reels' || dest.platform === 'facebook_profile_reels') && eff.pinnedComment ? `<small class="sub">Gợi ý Bình luận ghim đầu: <code>${esc(eff.pinnedComment)}</code></small>` : ''}
          <div class="op-override-foot">
            <span>${dest.platform === 'tiktok' ? 'TikTok 2026 giới hạn tối đa 5 hashtag & từ khóa SEO trong 150 ký tự đầu.' : dest.platform === 'instagram_reels' ? 'Lưới IG hiển thị tỷ lệ 3:4 — giữ chữ bìa ở vùng giữa.' : 'Nhấn "Dùng lại bản gốc" để đồng bộ lại theo cột trái.'}</span>
            <div style="display:flex;gap:6px">
              <button type="button" data-op-copy-caption="${esc(dest.id)}">${icon('copy-check')} Chép caption</button>
              <button type="button" data-op-reset-caption="${esc(dest.id)}">Dùng lại bản gốc</button>
            </div>
          </div>
        </div>` : '';

      return `
        <div class="op-dest-row${checked ? ' is-selected' : ''}${checked && isIgDirect ? ' is-danger-mode' : ''}" data-dest-id="${esc(dest.id)}">
          <div class="op-dest-top">
            <input type="checkbox" class="op-dest-check" data-op-toggle="${esc(dest.id)}" ${checked ? 'checked' : ''} aria-label="Chọn ${esc(dest.label)}">
            <span class="op-brand-badge is-${esc(dest.platform)}" title="${esc(meta.name)}">${icon(meta.icon)}</span>
            <div class="op-dest-info">
              <div class="op-dest-title-line">
                <strong>${esc(dest.label || meta.name)}</strong>
                ${safetyBadge}
                ${bundled ? `<span class="op-bundle-chip">Gộp 1 phiên Meta Suite</span>` : ''}
                ${remoteNode ? `<span class="op-node-chip" title="Tự đẩy qua Tailscale Fleet sang ${esc(remoteNode)}">${esc(remoteNode)}</span>` : ''}
              </div>
            </div>
            <div class="op-dest-controls">
              <button type="button" class="op-row-icon-btn" data-op-edit="${esc(dest.id)}" aria-expanded="${expanded}" title="Sửa caption riêng">${icon('sliders')}</button>
              <button type="button" class="op-row-icon-btn" data-op-mark="${esc(dest.id)}" title="Đánh dấu đã đăng xong">${icon('check-circle')}</button>
              <button type="button" class="op-row-icon-btn" data-op-open="${esc(dest.id)}" title="Mở Studio / Trang đăng">${icon('external-link')}</button>
            </div>
          </div>
          <div class="op-dest-bottom">
            <div class="op-mode-pills" role="group" aria-label="Chế độ xuất bản cho ${esc(dest.label)}">${modePills}</div>
            <span class="op-dest-conn">${connHtml}</span>
          </div>
          ${fbApiSubbar}
          ${tiktokApiSubbar}
          ${igGuardHtml}
          ${overrideHtml}
          ${statusHtml}
          ${metricsPopHtml}
        </div>`;
    }).join('');

    renderConnectDock();
    renderStaggerHint();
    renderStickyBar();
    renderPreflight();
  }

  function renderStickyBar() {
    const btn = $('op-execute-btn');
    const summaryEl = $('op-sticky-summary');
    const receiptEl = $('op-receipt-strip');
    if (!btn || !summaryEl) return;

    const chosen = state.destinations.filter(d => state.selected.has(d.id));
    const apiCount = chosen.filter(d => normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'api').length;
    const chromeCount = chosen.filter(d => normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'chrome_ai').length;
    const manualCount = chosen.filter(d => normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'manual').length;
    const {bundleCount} = computeMetaBundleGroups();

    const blockedByIg = chosen.some(
      d => d.platform === 'instagram_reels' &&
        normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'api' &&
        !state.igConfirmed.has(d.id),
    );
    const hasConfirmedIgDirect = chosen.some(
      d => d.platform === 'instagram_reels' &&
        normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'api' &&
        state.igConfirmed.has(d.id),
    );
    const hasFbScheduled = chosen.some(
      d => d.platform === 'facebook_reels' &&
        normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform) === 'api' &&
        (state.fbVideoState.get(d.id) || 'DRAFT') === 'SCHEDULED',
    );
    const hasMedia = Boolean(state.mediaPath || state.pack?.video);

    const parts = [];
    if (apiCount) parts.push(`${apiCount} API ngầm`);
    if (chromeCount) parts.push(`${chromeCount} AI Chrome${bundleCount ? ` (gộp ${bundleCount} phiên Meta)` : ''}`);
    if (manualCount) parts.push(`${manualCount} Đăng tay`);
    summaryEl.textContent = !chosen.length
      ? 'Tick chọn ít nhất 1 nền tảng phía trên để bắt đầu.'
      : blockedByIg
        ? 'Cần tick xác nhận ở dòng Instagram API (hoặc chuyển IG sang AI Chrome · Chỉ Nháp).'
        : hasConfirmedIgDirect
          ? `${parts.join(' · ')} · Cảnh báo: IG API sẽ đăng công khai ngay!`
          : parts.join(' · ');

    btn.disabled = state.executing || !chosen.length || blockedByIg || !hasMedia;
    btn.classList.toggle('is-direct-warn', Boolean(hasConfirmedIgDirect && !blockedByIg));
    const labelSpan = btn.querySelector('span');
    if (labelSpan) {
      labelSpan.textContent = state.executing
        ? 'Đang thực thi đa nền tảng…'
        : chosen.length
          ? hasConfirmedIgDirect
            ? `Đẩy ${chosen.length} nền tảng (Gồm IG Công khai!)`
            : hasFbScheduled
              ? `Đẩy ${chosen.length} nền tảng (Nháp / Hẹn lịch)`
              : `Đẩy ${chosen.length} nền tảng đã chọn (Chỉ Nháp)`
          : 'Chọn nền tảng để đẩy';
    }

    if (receiptEl) {
      const ledgerEntries = state.workspace?.ledger?.entries || state.workspace?.ledger || state.workspace?.receipts || {};
      const pills = state.destinations.map(d => {
        const meta = PLATFORM_META[d.platform] || {short: d.platform};
        const rt = state.rowRuntime.get(d.id);
        const rec = ledgerEntries[d.id] || d.lastReceipt;
        const st = rt?.error ? 'error' : rt?.hitl ? 'hitl' : (rt?.remote || String(rec?.stage || '').startsWith('fleet:') ? 'dispatched_remote' : (rt?.status || rec?.status || ''));
        if (!st) return '';
        const cls = st === 'error' ? 'is-err' : (st === 'hitl' || st === 'needs_human' || st === 'needs_human_review' || st === 'manual_opened' || st === 'running' || st === 'uploading' || st === 'dispatched_remote') ? 'is-warn' : 'is-ok';
        const txt = st === 'error' ? 'Lỗi' : (st === 'hitl' || st === 'needs_human' || st === 'needs_human_review') ? 'Chờ xác nhận' : st === 'dispatched_remote' ? 'Gửi PC 24/7' : st === 'manual_opened' ? 'Đã mở' : st === 'scheduled' ? 'Hẹn lịch ✓' : (st === 'marked_done' || st === 'published') ? 'Đã đăng' : 'Nháp ✓';
        return `<span class="op-receipt-pill ${cls}">${esc(meta.short)} · ${txt}</span>`;
      }).filter(Boolean);
      receiptEl.innerHTML = pills.join('');
    }
  }

  function populateFormSelectors() {
    // Dedicated Chrome profiles only (never pc-chrome-*)
    const chromeSel = $('op-dest-chrome');
    if (chromeSel) {
      const opts = ['<option value="">Tự chọn Chrome riêng của kênh</option>'];
      for (const p of state.chromeProfiles) {
        if (p.kind === 'existing' || String(p.id || '').startsWith('pc-chrome-')) continue;
        opts.push(`<option value="${esc(p.id)}">${esc(p.name || p.id)}</option>`);
      }
      chromeSel.innerHTML = opts.join('');
    }

    // Fleet nodes selector
    const nodeSel = $('op-dest-node');
    if (nodeSel && state.fleetNodes.length) {
      const opts = ['<option value="local">Máy hiện tại (Local)</option>'];
      for (const n of state.fleetNodes) {
        if (n.isLocal) continue;
        opts.push(`<option value="${esc(n.id)}">${esc(n.label || n.id)}${n.online ? ' · Trực tuyến' : ' · Ngoại tuyến'}</option>`);
      }
      nodeSel.innerHTML = opts.join('');
    }

    syncAddDestPlatformFields();
  }

  function syncAddDestPlatformFields() {
    const plat = $('op-dest-platform')?.value || 'youtube';
    const modeSel = $('op-dest-mode');
    if (modeSel) {
      const apiOpt = modeSel.querySelector('option[value="api"]');
      const noApi = plat === 'facebook_profile_reels';
      if (apiOpt) {
        apiOpt.hidden = noApi;
        apiOpt.disabled = noApi;
      }
      if (noApi && modeSel.value === 'api') modeSel.value = 'chrome_ai';
    }

    // Populate API account/page selector from DPAPI vault
    const accSel = $('op-dest-account');
    if (!accSel) return;
    const opts = ['<option value="">Chưa chọn (hoặc dùng Chrome riêng)</option>'];
    const v = state.vault || {};
    const fbPages = v.meta?.pages || v.facebookPages || [];
    const ttAccs = v.tiktok?.accounts || v.tiktokAccounts || [];
    const igAccs = (v.meta?.instagramAccounts?.length ? v.meta.instagramAccounts : null)
      || (v.instagramAccounts?.length ? v.instagramAccounts : null)
      || fbPages
        .filter(p => (p.instagramBusiness || p.instagramBusinessAccount)?.id)
        .map(p => {
          const ig = p.instagramBusiness || p.instagramBusinessAccount;
          return {id: ig.id, username: ig.username || '', pageId: p.id, pageName: p.name || p.id};
        });
    if (plat === 'facebook_reels') {
      for (const pg of fbPages) {
        opts.push(`<option value="${esc(pg.id)}">${esc(pg.name || pg.id)} (Page API)</option>`);
      }
    } else if (plat === 'tiktok') {
      for (const acc of ttAccs) {
        opts.push(`<option value="${esc(acc.openId || acc.id)}">${esc(acc.displayName || acc.username || acc.openId || acc.id)} (TikTok API)</option>`);
      }
    } else if (plat === 'instagram_reels') {
      for (const ig of igAccs) {
        opts.push(`<option value="${esc(ig.id)}">@${esc(ig.username || ig.id)} (IG Business)</option>`);
      }
    }
    accSel.innerHTML = opts.join('');
  }

  /* ---- Social API DPAPI Vault & Platform Connect Dialog ---- */
  function renderVaultDialog() {
    const doc = getDoc?.();
    const ws = state.workspace || {};
    const v = state.vault || {};
    const fbPages = v.meta?.pages || v.facebookPages || [];
    const igAccs = (v.meta?.instagramAccounts?.length ? v.meta.instagramAccounts : null)
      || (v.instagramAccounts?.length ? v.instagramAccounts : null)
      || fbPages
        .filter(p => (p.instagramBusiness || p.instagramBusinessAccount)?.id)
        .map(p => {
          const ig = p.instagramBusiness || p.instagramBusinessAccount;
          return {id: ig.id, username: ig.username || '', pageId: p.id, pageName: p.name || p.id};
        });
    const ttAccs = v.tiktok?.accounts || v.tiktokAccounts || [];
    const ttConfigured = Boolean(v.tiktok?.configured || v.tiktok?.appConfigured || v.tiktokConfigured);
    const ttRedirInput = $('op-vault-tt-redirect');
    if (ttRedirInput && !ttRedirInput.value && v.tiktok?.redirectUri) {
      ttRedirInput.value = v.tiktok.redirectUri;
    }

    // Tab 1: YouTube live OAuth status
    const ytAuth = ws.youtube || state.lastHybrid?.status || {};
    const ytId = ws.youtubeChannelId || doc?.channel?.yt || '';
    const ytAuthorized = Boolean(ytAuth.authorized || doc?.channel?.authorized);
    const ytUpload = Boolean(ytAuth.uploadAuthorized);
    const ytBadge = $('op-vault-yt-badge');
    if (ytBadge) {
      ytBadge.className = ytUpload ? 'badge b-public' : ytAuthorized ? 'badge b-scheduled' : 'badge';
      ytBadge.textContent = ytUpload
        ? 'API Đẩy Nháp sẵn sàng (Private)'
        : ytAuthorized ? 'Đã nối Đọc · Cần cấp quyền Đẩy Nháp' : 'Chưa kết nối YouTube OAuth';
    }
    const ytCard = $('op-vault-yt-card');
    if (ytCard) {
      const title = ws.channelTitle || doc?.channel?.title || state.channelId || 'Kênh hiện tại';
      const handle = doc?.channel?.youtubeHandle ? ` · ${doc.channel.youtubeHandle}` : '';
      ytCard.innerHTML = `
        <strong>${esc(title + handle)}</strong>
        <span>Mã kênh YouTube: <code>${esc(ytId || 'Chưa gắn mã UC…')}</code></span>
        <span>${ytUpload ? 'Sẵn sàng tải ngầm MP4 + bìa + phụ đề .srt ở chế độ Riêng tư (private).' : ytAuthorized ? 'Bấm nút bên dưới 1 lần để cấp quyền tải video Nháp (youtube.upload).' : 'Vào mục Phân tích để gắn mã kênh & cấp quyền Google OAuth cho kênh này.'}</span>
      `;
    }
    if ($('op-vault-yt-grant')) $('op-vault-yt-grant').hidden = !(ytId && ytAuthorized && !ytUpload);
    if ($('op-vault-yt-link')) $('op-vault-yt-link').hidden = Boolean(ytId && ytAuthorized);

    // Tab 3: Facebook Personal Profile (Chrome-only)
    const fbpDest = state.destinations.find(d => d.platform === 'facebook_profile_reels');
    const fbpReady = Boolean(fbpDest?.chromeAutomationReady);
    const fbpBadge = $('op-vault-fbp-badge');
    if (fbpBadge) {
      fbpBadge.className = fbpReady ? 'badge b-public' : 'badge';
      fbpBadge.textContent = fbpReady ? 'Chrome riêng · Sẵn sàng Chỉ Nháp' : 'Chưa bật Chrome riêng (Chỉ Nháp)';
    }
    const fbpCard = $('op-vault-fbp-card');
    if (fbpCard) {
      const profName = fbpDest?.chromeProfileName || fbpDest?.chromeProfileId || 'Chưa gắn hồ sơ Chrome riêng';
      fbpCard.innerHTML = `
        <strong>Hồ sơ Chrome cho Facebook Cá nhân</strong>
        <span>Hồ sơ đang gắn: <code>${esc(profName)}</code></span>
        <span>${fbpReady ? 'Đã bật chế độ Chỉ nháp (draft_only) trên Chrome tách biệt. AI sẽ điền video & caption rồi dừng trước nút Đăng.' : 'Vào mục Chrome & Proxy để tạo hoặc bật chế độ "Chỉ nháp (draft_only)" cho hồ sơ Chrome riêng của kênh này.'}</span>
      `;
    }

    const fbBadge = $('op-vault-fb-badge');
    if (fbBadge) {
      fbBadge.className = fbPages.length ? 'badge b-public' : 'badge';
      fbBadge.textContent = fbPages.length
        ? `DPAPI Đã mã hóa · ${fbPages.length} Facebook Page`
        : 'Chưa kết nối Meta';
    }

    const fbList = $('op-vault-fb-pages');
    if (fbList) {
      fbList.innerHTML = fbPages.length
        ? fbPages.map(pg => {
            const igRef = pg.instagramBusiness?.username || pg.instagramBusiness?.id || pg.instagramUsername || pg.instagramBusinessId || '';
            return `
          <div class="op-vault-item">
            <div class="op-vault-item-info">
              <strong>${esc(pg.name || pg.id)}</strong>
              <small>Page ID: ${esc(pg.id)}${igRef ? ` · IG: @${esc(igRef)}` : ''}</small>
            </div>
            <div class="op-vault-item-acts">
              <button type="button" class="btn-primary" data-vault-attach="facebook_reels" data-acc-id="${esc(pg.id)}" data-acc-label="${esc(pg.name || pg.id)}">Gắn vào kênh</button>
              <button type="button" data-vault-disconnect="meta" data-acc-id="${esc(pg.id)}">Ngắt</button>
            </div>
          </div>`;
          }).join('')
        : '<p class="sub" style="margin:0">Dán User Access Token phía trên để quét toàn bộ Page bạn đang quản trị.</p>';
    }

    const ttBadge = $('op-vault-tt-badge');
    if (ttBadge) {
      ttBadge.className = ttAccs.length ? 'badge b-public' : ttConfigured ? 'badge b-local' : 'badge';
      ttBadge.textContent = ttAccs.length
        ? `DPAPI Đã mã hóa · ${ttAccs.length} tài khoản TikTok`
        : ttConfigured ? 'Đã lưu App · Chờ cấp quyền OAuth' : 'Chưa kết nối TikTok';
    }

    const ttList = $('op-vault-tt-accounts');
    if (ttList) {
      ttList.innerHTML = ttAccs.length
        ? ttAccs.map(acc => {
            const id = acc.openId || acc.id;
            const name = acc.displayName || acc.username || id;
            return `
              <div class="op-vault-item">
                <div class="op-vault-item-info">
                  <strong>${esc(name)}</strong>
                  <small>Open ID: ${esc(id)}</small>
                </div>
                <div class="op-vault-item-acts">
                  <button type="button" class="btn-primary" data-vault-attach="tiktok" data-acc-id="${esc(id)}" data-acc-label="${esc(name)}">Gắn vào kênh</button>
                  <button type="button" data-vault-disconnect="tiktok" data-acc-id="${esc(id)}">Ngắt</button>
                </div>
              </div>`;
          }).join('')
        : '<p class="sub" style="margin:0">Chưa có tài khoản TikTok nào được ủy quyền.</p>';
    }

    const igList = $('op-vault-ig-accounts');
    if (igList) {
      igList.innerHTML = igAccs.length
        ? igAccs.map(ig => `
          <div class="op-vault-item">
            <div class="op-vault-item-info">
              <strong>@${esc(ig.username || ig.id)}</strong>
              <small>IG Business ID: ${esc(ig.id)}${ig.pageName ? ` · Liên kết Page: ${esc(ig.pageName)}` : ''}</small>
            </div>
            <div class="op-vault-item-acts">
              <button type="button" class="btn-primary" data-vault-attach="instagram_reels" data-acc-id="${esc(ig.id)}" data-acc-label="@${esc(ig.username || ig.id)}">+ Thêm đích Instagram</button>
            </div>
          </div>`).join('')
        : '<p class="sub" style="margin:0">Chưa phát hiện tài khoản Instagram Business liên kết. Bạn vẫn có thể thêm Instagram dùng <strong>AI Chrome (Meta Suite)</strong> bằng nút "+ Thêm đích".</p>';
    }
  }

  async function refreshVaultStatus() {
    try {
      const res = await fetch('/api/publish/vault/status', {cache: 'no-store'});
      if (!res.ok) return;
      const out = await res.json();
    if (out.status || out.vault || out) {
      state.vault = out.status || out.vault || out;
      renderConnectDock();
      renderVaultDialog();
      syncAddDestPlatformFields();
    }
    } catch {}
  }

  function setVaultTab(tab) {
    state.vaultTab = tab;
    const dlg = $('op-vault-dialog');
    if (!dlg) return;
    for (const btn of dlg.querySelectorAll('[data-vault-tab]')) {
      btn.setAttribute('aria-selected', String(btn.dataset.vaultTab === tab));
    }
    for (const pane of dlg.querySelectorAll('[data-vault-pane]')) {
      pane.hidden = pane.dataset.vaultPane !== tab;
    }
  }

  async function loadWorkspace() {
    const chId = state.channelId;
    if (!chId) return;
    const qs = new URLSearchParams({channel: chId});
    if (state.episode) qs.set('episode', state.episode);
    if (state.mediaPath) qs.set('mediaPath', state.mediaPath);
    try {
      const res = await fetch('/api/publish/workspace?' + qs.toString(), {cache: 'no-store'});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const ws = await res.json();
      if (state.channelId !== chId) return;
      state.workspace = ws;
      state.chromeProfiles = ws.chromeProfiles || ws.profiles || [];
      state.vault = ws.vault || state.vault;
      state.fleetNodes = ws.fleetNodes || [];
      state.companionShorts = ws.companionShorts || [];
      state.recommendedReframeMode = ws.recommendedReframeMode || 'cinema-band';
      state.staggerHint = ws.staggerHint || '';

      const incoming = Array.isArray(ws.destinations) && ws.destinations.length
        ? ws.destinations
        : defaultDestinationsForChannel(getDoc?.());
      state.destinations = incoming;

      for (const d of incoming) {
        if (!state.modes.has(d.id)) {
          state.modes.set(d.id, normalizeMode(d.defaultMode, d.platform));
        }
        if (state.selected.size === 0 && (d.enabled !== false)) {
          state.selected.add(d.id);
        }
      }
      if (ws.preflight) state.preflight = ws.preflight;
      if (ws.adapted || ws.metadata) state.adapted = ws.adapted || ws.metadata;
      populateFormSelectors();
      renderVaultDialog();
      renderDestinations();
      renderPreflight();
    } catch {
      const fallback = defaultDestinationsForChannel(getDoc?.());
      state.destinations = fallback;
      for (const d of fallback) {
        if (!state.modes.has(d.id)) state.modes.set(d.id, normalizeMode(d.defaultMode, d.platform));
      }
      if (state.selected.size === 0 && fallback[0]) state.selected.add(fallback[0].id);
      renderDestinations();
      renderPreflight();
    }
  }

  async function runPreflight(forceFaststart = false) {
    if (!state.channelId || (!state.episode && !state.mediaPath)) return;
    try {
      const out = await postJSON('/api/publish/preflight', {
        channel: state.channelId,
        episode: state.episode || undefined,
        mediaPath: state.mediaPath || undefined,
        forceFaststart,
      });
      state.preflight = out.preflight || out;
      const fsPath = out.faststartOutput?.path || out.faststartPath || out.outputPath || state.preflight?.cachedFaststartPath;
      if (forceFaststart && fsPath) {
        state.mediaPath = fsPath;
        setFeedback('Đã chuẩn hóa faststart (<1s, giữ nguyên chất lượng) trong bộ đệm xuất bản.');
      }
      renderPreflight();
    } catch (err) {
      if (forceFaststart) setFeedback(err.message, true);
    }
  }

  async function runAdaptMetadata(showToastMsg = false) {
    const master = getMasterPayload();
    if (!master.title && !master.description) return;
    try {
      const out = await postJSON('/api/publish/adapt-metadata', {
        channel: state.channelId,
        ...master,
      });
      state.adapted = out.adapted || out.platforms || out;
      if (showToastMsg) setFeedback('Đã tự tối ưu caption & hashtag chuẩn cho từng nền tảng.');
      renderDestinations();
    } catch {
      state.adapted = null;
      if (showToastMsg) setFeedback('Đã áp dụng bộ chuyển thể caption cục bộ.');
      renderDestinations();
    }
  }

  async function runExecuteBatch() {
    const chosen = state.destinations.filter(d => state.selected.has(d.id));
    if (!chosen.length || state.executing) return;
    const master = getMasterPayload();
    const items = chosen.map(d => {
      const mode = normalizeMode(state.modes.get(d.id) || d.defaultMode, d.platform);
      const ov = state.overrides.get(d.id);
      const eff = getEffectiveCaption(d);
      const item = {
        destinationId: d.id,
        mode,
        captionOverride: ov?.customized ? ov.caption : eff.caption,
        titleOverride: ov?.customized && ov.title ? ov.title : master.title,
        tagsOverride: master.tags,
        confirmDirectPublish: d.platform === 'instagram_reels' && mode === 'api'
          ? state.igConfirmed.has(d.id)
          : false,
      };
      if (d.platform === 'facebook_reels' && mode === 'api') {
        const vs = state.fbVideoState.get(d.id) || 'DRAFT';
        item.videoState = vs;
        if (vs === 'SCHEDULED') {
          item.scheduledTimeVn = state.fbScheduleVn.get(d.id) || defaultVnScheduleInput();
        }
      }
      if (d.platform === 'tiktok' && mode === 'api') {
        item.tiktokMode = state.tiktokMode.get(d.id) || 'inbox_draft';
      }
      return item;
    });

    state.executing = true;
    for (const it of items) {
      state.rowRuntime.set(it.destinationId, {status: 'running', pct: 12, message: 'Đang khởi chạy…'});
    }
    renderDestinations();
    setFeedback(`Đang thực thi ${items.length} đích xuất bản ở chế độ an toàn…`);

    try {
      const out = await postJSON('/api/publish/execute', {
        channel: state.channelId,
        episode: state.episode || undefined,
        mediaPath: state.mediaPath || undefined,
        master,
        items,
      });
      if (out.ledger && state.workspace) state.workspace.ledger = out.ledger;
      const results = out.results || out.items || [];
      let okCount = 0;
      let hitlCount = 0;
      for (const r of results) {
        const id = r.destinationId || r.id;
        if (!id) continue;
        const isHitl = r.code === 'AUTH_OR_CAPTCHA_STOP' || r.status === 'needs_human' || r.status === 'needs_human_review';
        if (isHitl) hitlCount++;
        if (r.ok || ['draft_ready', 'uploaded', 'queued', 'manual_opened', 'private_draft', 'uploading', 'scheduled', 'dispatched_remote'].includes(r.status)) okCount++;
        state.rowRuntime.set(id, {
          remote: Boolean(r.remote),
          status: r.status || (r.ok ? 'draft_ready' : 'error'),
          pct: r.status === 'uploading' ? (r.pct || 20) : (r.ok ? 100 : 0),
          message: r.message || r.note || (r.ok ? 'Đã xử lý xong' : ''),
          error: !r.ok && !isHitl ? (r.error || r.message || 'Chưa thực thi được') : '',
          hitl: isHitl,
          url: r.externalUrl || r.studioUrl || '',
          handoffUrl: r.handoffUrl || '',
          copyText: r.copyText || '',
        });
      }
      setFeedback(
        hitlCount
          ? `Hoàn tất ${okCount}/${items.length} đích · ${hitlCount} đích đang chờ bạn xác nhận tay trên Chrome riêng.`
          : `Đã thực thi ${okCount}/${items.length} đích xuất bản.`,
        okCount === 0 && results.length > 0,
      );
      await loadWorkspace();
    } catch (err) {
      for (const it of items) {
        state.rowRuntime.set(it.destinationId, {status: 'error', pct: 0, error: err.message});
      }
      setFeedback(err.message, true);
    } finally {
      state.executing = false;
      renderDestinations();
    }
  }

  /* ---- Backward-compatible YouTube Hybrid Draft Status Bar ---- */
  function renderHybridState(status, episode, pack) {
    state.lastHybrid = {status, episode, pack};
    const badge = $('post-draft-badge');
    const note = $('post-draft-note');
    const btnUpload = $('post-upload-draft');
    const btnGrant = $('post-grant-upload');
    const linkDraft = $('post-open-draft-link');
    const prog = $('post-upload-progress');
    if (!badge || !btnUpload) return;

    const archived = Boolean(pack?.archivedAt);
    const receipt = status?.drafts?.[episode] || null;
    const active = status?.activeUploads?.[episode] || null;
    const uploading = Boolean(active && !active.done);

    if (uploading) {
      badge.className = 'badge b-scheduled';
      badge.textContent = `Đang tải Nháp YT · ${Math.round(active.pct || 0)}%`;
      note.textContent = active.stage === 'thumbnail'
        ? 'Đang gắn bìa chính…'
        : active.stage === 'captions'
          ? 'Đang tải phụ đề .srt…'
          : 'Đang tải MP4 lên YouTube ở chế độ Riêng tư (private)…';
      if (prog) prog.hidden = false;
      if ($('post-upload-progress-text')) $('post-upload-progress-text').textContent = `${note.textContent} (${Math.round(active.pct || 0)}%)`;
      if ($('post-upload-progress-fill')) $('post-upload-progress-fill').style.width = `${Math.min(100, Math.max(2, active.pct || 0))}%`;
    } else {
      if (prog) prog.hidden = true;
      if (active?.error) {
        badge.className = 'badge b-private';
        badge.textContent = 'Lỗi đẩy Nháp YT';
        note.textContent = active.error;
      } else if (receipt?.videoId) {
        badge.className = 'badge b-public';
        badge.textContent = `YouTube Nháp · ${receipt.videoId}`;
        note.textContent = `Đã đẩy Riêng tư${receipt.thumbnailSet ? ' · có bìa A1' : ''}${receipt.captionsUploaded ? ' · có phụ đề' : ''}.`;
      } else if (archived) {
        badge.className = 'badge';
        badge.textContent = 'Đã dọn MP4';
        note.textContent = 'Giữ lại tư liệu đối chiếu.';
      } else if (!status?.youtubeChannelId || !status?.authorized) {
        badge.className = 'badge';
        badge.textContent = 'YouTube chưa OAuth';
        note.textContent = 'Dùng Chrome kênh hoặc kết nối YouTube ở mục Phân tích.';
      } else if (!status?.uploadAuthorized) {
        badge.className = 'badge b-local';
        badge.textContent = 'Cần cấp quyền tải Nháp YT';
        note.textContent = 'Chỉ đẩy bản Riêng tư (private), không bao giờ tự công khai.';
      } else {
        badge.className = 'badge b-local';
        badge.textContent = 'YouTube API sẵn sàng';
        note.textContent = 'Đẩy ngầm MP4 + tiêu đề + mô tả + bìa + .srt ở chế độ Riêng tư.';
      }
    }

    if (linkDraft) {
      linkDraft.hidden = !receipt?.studioUrl;
      if (receipt?.studioUrl) linkDraft.href = receipt.studioUrl;
    }
    const needGrant = Boolean(!archived && status?.youtubeChannelId && status?.authorized && !status?.uploadAuthorized);
    if (btnGrant) btnGrant.hidden = !needGrant;
    btnUpload.hidden = archived || needGrant;
    btnUpload.disabled = uploading || archived || !status?.authorized;
    btnUpload.textContent = uploading
      ? 'Đang đẩy Nháp…'
      : receipt?.videoId
        ? 'Đẩy lại Nháp YT'
        : 'Đẩy Nháp YouTube (API)';
    if ($('post-open-chrome-studio')) $('post-open-chrome-studio').disabled = false;

    const ytDest = state.destinations.find(d => d.platform === 'youtube');
    if (ytDest && uploading) {
      state.rowRuntime.set(ytDest.id, {status: 'uploading', pct: active.pct || 5, message: note.textContent});
      renderDestinations();
    } else {
      renderConnectDock();
      renderVaultDialog();
    }

    if (uploading && !state.hybridTimer) {
      state.hybridTimer = setTimeout(() => {
        state.hybridTimer = null;
        if (state.channelId && $('post-episode')?.value === episode) {
          refreshHybridStatus(state.channelId, episode, pack);
        }
      }, 1800);
    }
  }

  async function refreshHybridStatus(channelId, episode, pack) {
    if (state.hybridTimer) {
      clearTimeout(state.hybridTimer);
      state.hybridTimer = null;
    }
    try {
      const r = await fetch('/api/studio/posting/status?channel=' + encodeURIComponent(channelId), {cache: 'no-store'});
      if (!r.ok) return;
      const status = await r.json();
      if (state.channelId === channelId && $('post-episode')?.value === episode) {
        renderHybridState(status, episode, pack);
      }
    } catch {}
  }

  function postingItemsFromDoc(doc) {
    const items = new Map(Object.entries(doc?.postingShelf || {}));
    const archived = new Map();
    for (const row of (doc?.rows || [])) {
      if (row.localArchived) {
        const pack = items.get(row.episode);
        if (pack) {
          archived.set(row.episode, {...pack, archivedAt: row.localArchived, videoId: row.id});
          items.delete(row.episode);
        }
        continue;
      }
      if (row.posting === '/fieldnotes?episode=' + row.episode && !items.has(row.episode)) {
        items.set(row.episode, {title: row.title, existing: row.posting});
      }
    }
    return new Map([...items, ...archived]);
  }

  function resetChannelState() {
    state.postingSignature = '';
    state.episode = '';
    state.mediaPath = '';
    state.mediaUrl = '';
    state.pack = null;
    state.preflight = null;
    state.adapted = null;
    state.companionShorts = [];
    state.staggerHint = '';
    state.selected.clear();
    state.modes.clear();
    state.fbVideoState.clear();
    state.fbScheduleVn.clear();
    state.tiktokMode.clear();
    state.overrides.clear();
    state.expandedRows.clear();
    state.metricsOpenRows.clear();
    state.rowRuntime.clear();
    state.igConfirmed.clear();
    const modeSel = $('op-reframe-mode');
    if (modeSel) delete modeSel.dataset.userTouched;
  }

  async function render(doc) {
    if (!doc) return;
    const chId = doc.channel.id;
    if (state.channelId !== chId) {
      resetChannelState();
      state.channelId = chId;
    }

    const items = postingItemsFromDoc(doc);
    const select = $('post-episode');
    const fromLink = location.hash.split('/')[1];
    const preferred = chId === 'abyss-fieldnotes' ? doc.checkpoint?.episode : null;
    const current = items.has(fromLink)
      ? fromLink
      : [select?.value, preferred].find(id => items.has(id) && !items.get(id).archivedAt) || items.keys().next().value || '';

    const sig = JSON.stringify([chId, current, [...items], doc.postingError, state.mediaPath]);
    if (sig === state.postingSignature) return;
    state.postingSignature = sig;
    state.episode = current;

    if (select) {
      const historyGroup = document.createElement('optgroup');
      historyGroup.label = 'Tư liệu sau khi dọn MP4';
      select.replaceChildren();
      for (const [id, pack] of items) {
        const target = pack.archivedAt ? historyGroup : select;
        target.append(new Option(`${id} · ${pack.title}`, id));
      }
      if (historyGroup.childElementCount) select.append(historyGroup);
      select.disabled = !items.size;
      if (current) select.value = current;
    }

    const emptyEl = $('post-empty');
    if (emptyEl) {
      emptyEl.textContent = doc.postingError || (items.size || state.mediaPath ? '' : 'Kênh chưa có tập sẵn sàng — bấm "Đồng bộ" hoặc "+ Chọn MP4 khác".');
    }
    setFeedback('');

    const content = $('post-content');
    if (content) content.hidden = !current && !state.mediaPath;
    if (!current && !state.mediaPath) {
      await loadWorkspace();
      return;
    }

    let pack = current ? items.get(current) : null;
    if (pack?.archivedAt && !doc.postingError && emptyEl) {
      emptyEl.textContent = `Đã dọn MP4 trên máy ngày ${dateFmt ? dateFmt(pack.archivedAt, false) : pack.archivedAt}.`;
    }

    const existingLink = $('post-existing');
    const pkgWrap = $('post-package');
    if (existingLink) existingLink.hidden = !pack?.existing;
    if (pkgWrap) pkgWrap.hidden = Boolean(pack?.existing);

    if (pack?.existing) {
      if (existingLink) existingLink.href = pack.existing;
      try {
        pack = olderFieldnotesPackage ? await olderFieldnotesPackage(current) : null;
        if (state.postingSignature !== sig || !pack) return;
        if (pkgWrap) pkgWrap.hidden = false;
      } catch {
        if (state.postingSignature === sig) setFeedback('Có thể mở gói của tập bằng liên kết bên trên.');
        return;
      }
    }

    state.pack = pack || {
      title: state.mediaPath ? state.mediaPath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') : '',
      description: '',
      tags: '',
      video: state.mediaPath,
      covers: [],
      captions: [],
    };
    state.preflight = null;
    state.overrides.clear();
    state.rowRuntime.clear();

    if ($('post-title')) $('post-title').value = state.pack.title || '';
    if ($('post-description')) $('post-description').value = state.pack.description || '';
    if ($('post-tags-row')) $('post-tags-row').hidden = false;
    if ($('post-tags')) $('post-tags').value = state.pack.tags || '';

    const download = (label, file) => {
      const link = document.createElement('a');
      link.className = 'text-link';
      link.href = '/' + file.split('/').map(encodeURIComponent).join('/');
      link.download = file.split('/').at(-1);
      link.textContent = label;
      return link;
    };

    const preview = $('post-preview');
    const files = $('post-files');
    const covers = $('post-covers');
    if (preview) preview.replaceChildren();
    if (files) files.replaceChildren();
    if (covers) covers.replaceChildren();

    if (state.pack.archivedAt) {
      if (preview) {
        preview.innerHTML = `<div class="op-player-empty">${icon('archive')}<span>MP4 đã lưu trữ sau khi đăng.</span></div>`;
      }
      if (/^[\w-]{11}$/.test(state.pack.videoId || '') && files) {
        const watch = document.createElement('a');
        watch.className = 'text-link';
        watch.href = 'https://www.youtube.com/watch?v=' + state.pack.videoId;
        watch.target = '_blank';
        watch.rel = 'noopener noreferrer';
        watch.textContent = 'Xem trên YouTube';
        files.append(watch);
      }
    } else if (state.mediaUrl && preview) {
      const player = document.createElement('video');
      player.controls = true;
      player.playsInline = true;
      player.preload = 'metadata';
      player.src = state.mediaUrl;
      preview.append(player);
    } else if (state.pack.video && !state.mediaPath) {
      const mp4 = download('Tải MP4', state.pack.video);
      if (files) {
        files.append(mp4);
        if (renderActions) {
          files.append(renderActions(mp4.getAttribute('href'), msg => {
            if (state.postingSignature === sig) setFeedback(msg);
          }));
        }
      }
      if (preview) {
        const player = document.createElement('video');
        player.controls = true;
        player.playsInline = true;
        player.preload = 'metadata';
        player.src = mp4.href;
        if (state.pack.covers?.[0]) player.poster = '/' + state.pack.covers[0];
        player.setAttribute('aria-label', state.pack.title || 'Video xem trước');
        preview.append(player);
      }
    } else if (state.mediaPath && preview) {
      preview.innerHTML = `<div class="op-player-empty">${icon('play-circle')}<span>Đã nạp tệp máy cục bộ:<br><code>${esc(state.mediaPath.split(/[\\/]/).pop())}</code></span></div>`;
    }

    if (files && Array.isArray(state.pack.captions)) {
      files.append(...state.pack.captions.map(file => download('Phụ đề · ' + file.split('/').at(-1), file)));
    }

    if (covers && Array.isArray(state.pack.covers)) {
      const fieldnotes = chId === 'abyss-fieldnotes';
      covers.replaceChildren(...state.pack.covers.map((file, i) => {
        const label = fieldnotes ? (i === 0 ? 'Bìa A1' : `Bìa A${i + 1}`) : `Bìa ${i + 1}`;
        const link = download('', file);
        if (i === 0) link.classList.add('is-selected');
        const img = document.createElement('img');
        img.src = link.href;
        img.alt = `Thumbnail ${current} · ${label}`;
        const cap = document.createElement('span');
        cap.className = 'op-cover-label';
        cap.textContent = label;
        link.append(img, cap);
        return link;
      }));
    }

    renderSafeZone();
    await Promise.all([
      loadWorkspace(),
      current ? refreshHybridStatus(chId, current, state.pack) : Promise.resolve(),
      runPreflight(false),
    ]);
  }

  /* ---- Wire Clean Single-Bound Listeners ---- */
  $('post-episode')?.addEventListener('change', () => {
    state.mediaPath = '';
    state.mediaUrl = '';
    const customBox = $('op-custom-media');
    if (customBox) customBox.hidden = true;
    const refPop = $('op-reframe-popover');
    if (refPop) refPop.hidden = true;
    location.hash = 'posting/' + $('post-episode').value;
  });

  $('post-auto-sync')?.addEventListener('click', async () => {
    const chId = getDoc?.()?.channel?.id || getChannel?.();
    if (!chId) return;
    const btn = $('post-auto-sync');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    setFeedback('Đang quét tập đã render trong production/episodes/…');
    try {
      const out = await postJSON('/api/studio/posting/sync', {channel: chId});
      state.postingSignature = '';
      if (reloadMonitor) await reloadMonitor(false);
      setFeedback(`Đã đồng bộ Gói đăng (${out.total} tập): thêm mới ${out.added.length}${out.added.length ? ' (' + out.added.join(', ') + ')' : ''}, cập nhật ${out.updated.length}.`);
    } catch (e) {
      setFeedback(e.message, true);
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
  });

  $('op-custom-toggle')?.addEventListener('click', () => {
    const box = $('op-custom-media');
    if (!box) return;
    box.hidden = !box.hidden;
    if (!box.hidden) $('op-media-path')?.focus();
  });

  $('op-load-media')?.addEventListener('click', async () => {
    const p = ($('op-media-path')?.value || '').trim().replace(/^["']|["']$/g, '');
    if (!p) {
      setFeedback('Dán đường dẫn tệp MP4 cục bộ (vd: E:\\Videos\\clip.mp4).', true);
      return;
    }
    state.mediaPath = p;
    state.mediaUrl = '';
    state.postingSignature = '';
    const doc = getDoc?.();
    if (doc) await render(doc);
  });

  $('op-reframe-mode')?.addEventListener('change', e => {
    e.target.dataset.userTouched = '1';
  });

  $('op-reframe-cancel')?.addEventListener('click', () => {
    const pop = $('op-reframe-popover');
    if (pop) pop.hidden = true;
  });

  $('op-reframe-run')?.addEventListener('click', async () => {
    const btn = $('op-reframe-run');
    const mode = $('op-reframe-mode')?.value || state.recommendedReframeMode || 'cinema-band';
    const startSec = Number($('op-reframe-start')?.value || 0);
    const durationSec = Number($('op-reframe-dur')?.value || 58);
    btn.disabled = true;
    setFeedback(`Đang tạo bản dọc 9:16 (${mode}) vào bộ đệm xuất bản…`);
    try {
      const out = await postJSON('/api/publish/reframe-916', {
        channel: state.channelId,
        episode: state.episode || undefined,
        mediaPath: state.mediaPath || state.pack?.video,
        startSec,
        durationSec,
        mode,
      });
      if (out.outputPath || out.mediaPath) {
        state.mediaPath = out.outputPath || out.mediaPath;
        state.mediaUrl = out.outputUrl || '';
        state.preflight = out.preflight || null;
        if (out.outputUrl && $('post-preview')) {
          const player = document.createElement('video');
          player.controls = true;
          player.playsInline = true;
          player.preload = 'metadata';
          player.src = out.outputUrl;
          $('post-preview').replaceChildren(player);
        }
        if ($('op-reframe-popover')) $('op-reframe-popover').hidden = true;
        setFeedback(
          out.fbReelsOver88s
            ? `Đã tạo bản 9:16 (${mode}, lưu ý >88s vượt giới hạn FB Reels API 90s).`
            : `Đã tạo bản dọc 9:16 (${mode}) sẵn sàng cho Reels & TikTok!`,
        );
        await runPreflight(false);
      }
    } catch (err) {
      setFeedback(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('op-safezone-toggle')?.addEventListener('click', () => {
    state.safeZoneOn = !state.safeZoneOn;
    renderSafeZone();
  });

  $('op-btn-adapt')?.addEventListener('click', () => runAdaptMetadata(true));

  $('op-select-all')?.addEventListener('click', () => {
    const allSelected = state.destinations.length > 0 && state.destinations.every(d => state.selected.has(d.id));
    if (allSelected) {
      state.selected.clear();
    } else {
      for (const d of state.destinations) state.selected.add(d.id);
    }
    renderDestinations();
  });

  $('op-add-dest-toggle')?.addEventListener('click', () => {
    const form = $('op-add-dest-form');
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) {
      syncAddDestPlatformFields();
      $('op-dest-label')?.focus();
    }
  });

  $('op-add-dest-cancel')?.addEventListener('click', () => {
    const form = $('op-add-dest-form');
    if (form) form.hidden = true;
  });

  $('op-dest-platform')?.addEventListener('change', syncAddDestPlatformFields);

  $('op-add-dest-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const platform = $('op-dest-platform')?.value || 'tiktok';
    const label = ($('op-dest-label')?.value || '').trim();
    const defaultMode = normalizeMode($('op-dest-mode')?.value || 'chrome_ai', platform);
    const assignedNode = $('op-dest-node')?.value || 'local';
    const accountRef = $('op-dest-account')?.value || '';
    const chromeProfileId = $('op-dest-chrome')?.value || '';
    if (!label) {
      setFeedback('Nhập tên tài khoản / Page để thêm đích xuất bản.', true);
      return;
    }
    try {
      await postJSON('/api/publish/destinations', {
        channel: state.channelId,
        action: 'upsert',
        destination: {
          platform,
          label,
          defaultMode,
          assignedNode: assignedNode !== 'local' ? assignedNode : undefined,
          accountRef: accountRef || undefined,
          chromeProfileId: chromeProfileId || undefined,
          enabled: true,
        },
      });
      $('op-dest-label').value = '';
      $('op-add-dest-form').hidden = true;
      setFeedback(`Đã lưu đích xuất bản: ${label}.`);
      await loadWorkspace();
    } catch (err) {
      setFeedback(err.message, true);
    }
  });

  /* ---- Social API DPAPI Vault & Platform Connect Dialog Events ---- */
  const vaultDlg = $('op-vault-dialog');
  async function openVaultTab(tab = 'meta') {
    if (!vaultDlg) return;
    setVaultMsg('');
    setVaultTab(tab || state.vaultTab || 'meta');
    renderVaultDialog();
    if (!vaultDlg.open) vaultDlg.showModal();
    await refreshVaultStatus();
  }
  $('op-vault-open')?.addEventListener('click', () => openVaultTab('meta'));
  $('op-vault-close')?.addEventListener('click', () => vaultDlg?.close());
  $('op-vault-done')?.addEventListener('click', () => vaultDlg?.close());

  $('op-vault-yt-grant')?.addEventListener('click', async () => {
    const doc = getDoc?.();
    const ytId = state.workspace?.youtubeChannelId || state.lastHybrid?.status?.youtubeChannelId || doc?.channel?.yt;
    if (!ytId) return;
    const btn = $('op-vault-yt-grant');
    btn.disabled = true;
    try {
      const out = await postJSON('/api/studio/youtube', {action: 'authorize-upload', channel: ytId, expected: ytId});
      if (out.authorization?.url) {
        try { await navigator.clipboard.writeText(out.authorization.url); } catch {}
        setVaultMsg('Đã tạo & chép liên kết cấp quyền Đẩy Nháp YouTube. Dán vào Chrome kênh rồi hoàn tất tại mục Phân tích.');
        vaultDlg?.close();
        onNavigate?.('analytics');
      }
    } catch (err) {
      setVaultMsg(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('op-vault-yt-link')?.addEventListener('click', () => {
    vaultDlg?.close();
    onNavigate?.('analytics');
  });

  $('op-vault-yt-studio')?.addEventListener('click', async () => {
    try {
      await postJSON('/api/studio/channel-chrome/open', {channel: state.channelId, target: 'studio'});
      setVaultMsg('Đã mở YouTube Studio trên Chrome riêng của kênh.');
    } catch {
      window.open(state.workspace?.studioUploadUrl || 'https://studio.youtube.com/', '_blank', 'noopener,noreferrer');
    }
  });

  $('op-vault-fbp-chrome')?.addEventListener('click', () => {
    vaultDlg?.close();
    onNavigate?.('chrome');
  });

  $('op-vault-fbp-open')?.addEventListener('click', async () => {
    const fbpDest = state.destinations.find(d => d.platform === 'facebook_profile_reels');
    try {
      await postJSON('/api/studio/channel-chrome/open', {
        channel: state.channelId,
        profileId: fbpDest?.chromeProfileId || undefined,
        target: 'facebook-profile-reels',
      });
      setVaultMsg('Đã mở Facebook Reels cá nhân trên Chrome riêng.');
    } catch {
      window.open('https://www.facebook.com/reels/create', '_blank', 'noopener,noreferrer');
    }
  });

  $('op-vault-ig-add-chrome')?.addEventListener('click', async () => {
    const chTitle = state.workspace?.channelTitle || getDoc?.()?.channel?.title || state.channelId;
    try {
      await postJSON('/api/publish/destinations', {
        channel: state.channelId,
        action: 'upsert',
        destination: {
          platform: 'instagram_reels',
          label: `Instagram Reels · ${chTitle}`,
          defaultMode: 'chrome_ai',
          enabled: true,
        },
      });
      setVaultMsg('Đã bật đích Instagram Reels (AI Chrome Meta Suite · Chỉ Nháp) vào bảng đăng.');
      await loadWorkspace();
    } catch (err) {
      setVaultMsg(err.message, true);
    }
  });
  vaultDlg?.addEventListener('click', async e => {
    if (e.target === vaultDlg) { vaultDlg.close(); return; }
    const tabBtn = e.target.closest('[data-vault-tab]');
    if (tabBtn) {
      setVaultTab(tabBtn.dataset.vaultTab);
      return;
    }
    const attachBtn = e.target.closest('[data-vault-attach]');
    if (attachBtn) {
      const platform = attachBtn.dataset.vaultAttach;
      const accountRef = attachBtn.dataset.accId;
      const label = attachBtn.dataset.accLabel;
      try {
        await postJSON('/api/publish/destinations', {
          channel: state.channelId,
          action: 'upsert',
          destination: {
            platform,
            label,
            accountRef,
            defaultMode: platform === 'instagram_reels' ? 'chrome_ai' : 'api',
            enabled: true,
          },
        });
        setVaultMsg(`Đã gắn "${label}" vào kênh ${state.channelId}.`);
        await loadWorkspace();
      } catch (err) {
        setVaultMsg(err.message, true);
      }
      return;
    }
    const discBtn = e.target.closest('[data-vault-disconnect]');
    if (discBtn) {
      try {
        await postJSON('/api/publish/vault/disconnect', {
          provider: discBtn.dataset.vaultDisconnect,
          accountId: discBtn.dataset.accId || undefined,
        });
        setVaultMsg('Đã ngắt kết nối và xóa token khỏi DPAPI Vault.');
        await refreshVaultStatus();
        await loadWorkspace();
      } catch (err) {
        setVaultMsg(err.message, true);
      }
    }
  });

  $('op-vault-fb-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const userAccessToken = ($('op-vault-fb-token')?.value || '').trim();
    const appId = ($('op-vault-fb-appid')?.value || '').trim();
    const appSecret = ($('op-vault-fb-secret')?.value || '').trim();
    if (!userAccessToken) {
      setVaultMsg('Vui lòng dán User Access Token từ tài khoản Via quản trị Meta App.', true);
      return;
    }
    const btn = $('op-vault-fb-connect');
    btn.disabled = true;
    setVaultMsg('Đang lấy danh sách Facebook Page & mã hóa Windows DPAPI…');
    try {
      const out = await postJSON('/api/publish/vault/meta-connect', {
        userAccessToken,
        appId: appId || undefined,
        appSecret: appSecret || undefined,
      });
      $('op-vault-fb-token').value = '';
      if (out.status || out.vault) state.vault = out.status || out.vault;
      else await refreshVaultStatus();
      renderVaultDialog();
      await loadWorkspace();
      const cnt = (out.pages || state.vault?.meta?.pages || []).length;
      setVaultMsg(`Đã kết nối thành công ${cnt} Facebook Page (mã hóa DPAPI).`);
    } catch (err) {
      setVaultMsg(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('op-vault-tt-cfg-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const clientKey = ($('op-vault-tt-key')?.value || '').trim();
    const clientSecret = ($('op-vault-tt-secret')?.value || '').trim();
    const redirectUri = ($('op-vault-tt-redirect')?.value || '').trim();
    if (!clientKey || !clientSecret) {
      setVaultMsg('Nhập đủ Client Key và Client Secret của TikTok App.', true);
      return;
    }
    try {
      await postJSON('/api/publish/vault/tiktok-config', {
        clientKey,
        clientSecret,
        redirectUri: redirectUri || undefined,
      });
      $('op-vault-tt-secret').value = '';
      setVaultMsg('Đã lưu cấu hình TikTok App (mã hóa DPAPI). Bấm "Chép link OAuth TikTok" để cấp quyền.');
      await refreshVaultStatus();
    } catch (err) {
      setVaultMsg(err.message, true);
    }
  });

  $('op-vault-tt-auth')?.addEventListener('click', async () => {
    const redirectUri = ($('op-vault-tt-redirect')?.value || '').trim();
    try {
      const out = await postJSON('/api/publish/vault/tiktok-auth-url', {
        redirectUri: redirectUri || undefined,
      });
      const url = out.url || out.authUrl || '';
      state.tiktokOauthState = out.state || '';
      if (url) {
        if ($('op-vault-tt-url')) $('op-vault-tt-url').value = url;
        if ($('op-vault-tt-linkbox')) $('op-vault-tt-linkbox').hidden = false;
        try { await navigator.clipboard.writeText(url); } catch {}
        setVaultMsg('Đã tạo & chép link OAuth TikTok. Mở trong Chrome đang đăng nhập TikTok rồi dán URL trả về bên dưới.');
      }
    } catch (err) {
      setVaultMsg(err.message, true);
    }
  });

  $('op-vault-tt-complete-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const callbackUrlOrCode = ($('op-vault-tt-callback')?.value || '').trim();
    if (!callbackUrlOrCode) {
      setVaultMsg('Dán URL trả về hoặc mã code TikTok trước khi hoàn tất.', true);
      return;
    }
    try {
      await postJSON('/api/publish/vault/tiktok-complete', {
        callbackUrlOrCode,
        state: state.tiktokOauthState || undefined,
      });
      $('op-vault-tt-callback').value = '';
      setVaultMsg('Đã kết nối tài khoản TikTok (API v2 · mã hóa DPAPI thành công).');
      await refreshVaultStatus();
      await loadWorkspace();
    } catch (err) {
      setVaultMsg(err.message, true);
    }
  });

  $('op-execute-btn')?.addEventListener('click', runExecuteBatch);

  // Backward-compatible YouTube buttons inside #post-hybrid-bar
  $('post-upload-draft')?.addEventListener('click', async () => {
    const episode = $('post-episode')?.value;
    if (!state.channelId || !episode) return;
    const btn = $('post-upload-draft');
    btn.disabled = true;
    setFeedback('Đang tải Nháp Riêng tư (private) lên YouTube API…');
    try {
      await postJSON('/api/studio/posting/upload-draft', {
        channel: state.channelId,
        episode,
        privacyStatus: 'private',
      });
      setFeedback('Đang tải MP4 lên YouTube ở chế độ Riêng tư (private). Bạn vẫn có thể làm việc bình thường.');
      await refreshHybridStatus(state.channelId, episode, state.lastHybrid?.pack);
    } catch (e) {
      setFeedback(e.message, true);
      btn.disabled = false;
    }
  });

  $('post-grant-upload')?.addEventListener('click', async () => {
    const doc = getDoc?.();
    const ytId = state.lastHybrid?.status?.youtubeChannelId || doc?.channel?.yt;
    if (!ytId) return;
    const btn = $('post-grant-upload');
    btn.disabled = true;
    try {
      const out = await postJSON('/api/studio/youtube', {
        action: 'authorize-upload',
        channel: ytId,
        expected: ytId,
      });
      if (out.authorization?.url) {
        try { await navigator.clipboard.writeText(out.authorization.url); } catch {}
        setFeedback('Đã chép liên kết cấp quyền Đẩy Nháp YouTube. Dán vào Chrome kênh rồi hoàn tất tại mục Phân tích.');
        onNavigate?.('analytics');
      }
    } catch (e) {
      setFeedback(e.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $('post-open-chrome-studio')?.addEventListener('click', async () => {
    if (!state.channelId) return;
    const receipt = state.lastHybrid?.status?.drafts?.[$('post-episode')?.value];
    const fallbackUrl = receipt?.studioUrl || state.lastHybrid?.status?.studioUploadUrl || 'https://studio.youtube.com/';
    const btn = $('post-open-chrome-studio');
    btn.disabled = true;
    try {
      await postJSON('/api/studio/channel-chrome/open', {channel: state.channelId, target: 'studio'});
      setFeedback('Đã mở YouTube Studio bằng Chrome riêng của kênh.');
    } catch {
      window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
      setFeedback('Đã mở YouTube Studio trong tab mới.');
    } finally {
      btn.disabled = false;
    }
  });

  // Delegated interactions inside #posting
  root.addEventListener('click', async event => {
    const dockBtn = event.target.closest('[data-dock-tab]');
    if (dockBtn) {
      await openVaultTab(dockBtn.dataset.dockTab);
      return;
    }

    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      const field = $(copyBtn.dataset.copy);
      if (!field) return;
      try {
        await navigator.clipboard.writeText(field.value);
        setFeedback(`Đã chép ${copyBtn.dataset.copy === 'post-title' ? 'tiêu đề' : copyBtn.dataset.copy === 'post-tags' ? 'tags' : 'mô tả'}.`);
      } catch {
        field.focus();
        field.select();
        setFeedback('Nhấn Ctrl+C để chép phần đã chọn.');
      }
      return;
    }

    const compBtn = event.target.closest('[data-op-companion]');
    if (compBtn) {
      const idx = Number(compBtn.dataset.opCompanion);
      const item = state.companionShorts[idx];
      if (!item) return;
      state.mediaPath = item.path;
      state.mediaUrl = item.url || '';
      if (item.url && $('post-preview')) {
        const player = document.createElement('video');
        player.controls = true;
        player.playsInline = true;
        player.preload = 'metadata';
        player.src = item.url;
        $('post-preview').replaceChildren(player);
      }
      setFeedback(`Đã chuyển sang Short 9:16 có sẵn: ${item.label || item.id}.`);
      await runPreflight(false);
      return;
    }

    if (event.target.closest('#op-btn-faststart')) {
      const btn = event.target.closest('#op-btn-faststart');
      btn.disabled = true;
      setFeedback('Đang chuẩn hóa faststart (copy stream, <1 giây)…');
      try { await runPreflight(true); } finally { btn.disabled = false; }
      return;
    }

    if (event.target.closest('#op-btn-reframe')) {
      const pop = $('op-reframe-popover');
      if (pop) {
        pop.hidden = !pop.hidden;
        if (!pop.hidden) {
          const sel = $('op-reframe-mode');
          if (sel && state.recommendedReframeMode && !sel.dataset.userTouched) {
            sel.value = state.recommendedReframeMode;
          }
        }
      }
      return;
    }

    const modeBtn = event.target.closest('[data-op-mode]');
    if (modeBtn) {
      const id = modeBtn.dataset.opMode;
      const mode = modeBtn.dataset.mode;
      state.modes.set(id, mode);
      if (mode !== 'api') state.igConfirmed.delete(id);
      renderDestinations();
      return;
    }

    const fbStBtn = event.target.closest('[data-op-fb-state]');
    if (fbStBtn) {
      const id = fbStBtn.dataset.opFbState;
      state.fbVideoState.set(id, fbStBtn.dataset.val);
      if (fbStBtn.dataset.val === 'SCHEDULED' && !state.fbScheduleVn.has(id)) {
        state.fbScheduleVn.set(id, defaultVnScheduleInput());
      }
      renderDestinations();
      return;
    }

    const ttModeBtn = event.target.closest('[data-op-tt-mode]');
    if (ttModeBtn) {
      state.tiktokMode.set(ttModeBtn.dataset.opTtMode, ttModeBtn.dataset.val);
      renderDestinations();
      return;
    }

    const editBtn = event.target.closest('[data-op-edit]');
    if (editBtn) {
      const id = editBtn.dataset.opEdit;
      if (state.expandedRows.has(id)) state.expandedRows.delete(id);
      else state.expandedRows.add(id);
      renderDestinations();
      return;
    }

    const metricsBtn = event.target.closest('[data-op-metrics-toggle]');
    if (metricsBtn) {
      const id = metricsBtn.dataset.opMetricsToggle;
      if (state.metricsOpenRows.has(id)) state.metricsOpenRows.delete(id);
      else state.metricsOpenRows.add(id);
      renderDestinations();
      return;
    }

    const copyCapBtn = event.target.closest('[data-op-copy-caption]');
    if (copyCapBtn) {
      const dest = state.destinations.find(d => d.id === copyCapBtn.dataset.opCopyCaption);
      if (!dest) return;
      const eff = getEffectiveCaption(dest);
      try {
        await navigator.clipboard.writeText(eff.caption || '');
        setFeedback(`Đã chép caption chuẩn cho ${PLATFORM_META[dest.platform]?.name || dest.label}.`);
      } catch {
        setFeedback('Không thể truy cập clipboard tự động.', true);
      }
      return;
    }

    const resetCapBtn = event.target.closest('[data-op-reset-caption]');
    if (resetCapBtn) {
      state.overrides.delete(resetCapBtn.dataset.opResetCaption);
      renderDestinations();
      return;
    }

    const copyRawBtn = event.target.closest('[data-op-copy-raw]');
    if (copyRawBtn) {
      const rt = state.rowRuntime.get(copyRawBtn.dataset.opCopyRaw);
      if (rt?.copyText) {
        try {
          await navigator.clipboard.writeText(rt.copyText);
          setFeedback('Đã chép caption tối ưu vào clipboard.');
        } catch {
          setFeedback('Không thể truy cập clipboard tự động.', true);
        }
      }
      return;
    }

    const markBtn = event.target.closest('[data-op-mark]');
    if (markBtn) {
      const id = markBtn.dataset.opMark;
      const dest = state.destinations.find(d => d.id === id);
      if (!dest) return;
      try {
        const epKey = state.workspace?.ledger?.episodeKey || state.episode || state.mediaPath || 'custom';
        const res = await postJSON('/api/publish/ledger/mark', {
          channel: state.channelId,
          episodeKey: epKey,
          destinationId: id,
          status: 'published',
        });
        if (res.ledger && state.workspace) state.workspace.ledger = res.ledger;
        state.rowRuntime.set(id, {status: 'published', pct: 100, message: 'Đã đánh dấu hoàn tất.'});
        setFeedback(`Đã đánh dấu hoàn tất cho ${dest.label}.`);
        renderDestinations();
      } catch (err) {
        setFeedback(err.message, true);
      }
      return;
    }

    const openBtn = event.target.closest('[data-op-open]');
    if (openBtn) {
      const id = openBtn.dataset.opOpen;
      const dest = state.destinations.find(d => d.id === id);
      if (!dest) return;
      const meta = PLATFORM_META[dest.platform] || PLATFORM_META.youtube;
      try {
        await postJSON('/api/studio/channel-chrome/open', {
          channel: state.channelId,
          profileId: dest.chromeProfileId || undefined,
          target: meta.chromeTarget || 'studio',
        });
        setFeedback(`Đã mở ${meta.name} trên Chrome riêng.`);
      } catch {
        window.open(meta.studioUrl || 'https://studio.youtube.com/', '_blank', 'noopener,noreferrer');
      }
    }
  });

  root.addEventListener('submit', async event => {
    const mForm = event.target.closest('[data-op-metrics-form]');
    if (!mForm) return;
    event.preventDefault();
    const id = mForm.dataset.opMetricsForm;
    const fd = new FormData(mForm);
    const metrics = {};
    for (const [k, v] of fd.entries()) {
      const s = String(v).trim();
      if (s !== '' && Number.isFinite(Number(s))) metrics[k] = Number(s);
    }
    try {
      const epKey = state.workspace?.ledger?.episodeKey || state.episode || state.mediaPath || 'custom';
      const res = await postJSON('/api/publish/ledger/mark', {
        channel: state.channelId,
        episodeKey: epKey,
        destinationId: id,
        status: 'published',
        metrics,
      });
      if (res.ledger && state.workspace) state.workspace.ledger = res.ledger;
      state.metricsOpenRows.delete(id);
      setFeedback('Đã lưu 5 chỉ số Viral & cập nhật đèn sức khỏe.');
      renderDestinations();
    } catch (err) {
      setFeedback(err.message, true);
    }
  });

  root.addEventListener('change', event => {
    const toggle = event.target.closest('[data-op-toggle]');
    if (toggle) {
      const id = toggle.dataset.opToggle;
      if (toggle.checked) state.selected.add(id);
      else state.selected.delete(id);
      renderDestinations();
      return;
    }
    const igConfirm = event.target.closest('[data-op-ig-confirm]');
    if (igConfirm) {
      const id = igConfirm.dataset.opIgConfirm;
      if (igConfirm.checked) state.igConfirmed.add(id);
      else state.igConfirmed.delete(id);
      renderStickyBar();
      return;
    }
    const fbTime = event.target.closest('[data-op-fb-time]');
    if (fbTime) {
      state.fbScheduleVn.set(fbTime.dataset.opFbTime, fbTime.value);
    }
  });

  root.addEventListener('input', event => {
    const ta = event.target.closest('[data-op-caption]');
    if (ta) {
      const id = ta.dataset.opCaption;
      const prev = state.overrides.get(id) || {};
      state.overrides.set(id, {...prev, caption: ta.value, customized: true});
      const row = ta.closest('.op-dest-row');
      const dest = state.destinations.find(d => d.id === id);
      const meta = PLATFORM_META[dest?.platform] || PLATFORM_META.youtube;
      const counters = row?.querySelector('.op-counters');
      if (counters) {
        const chars = ta.value.length;
        const hashes = countHashtags(ta.value);
        counters.innerHTML = `<span class="${chars > meta.maxChars ? 'is-over' : ''}">${chars}/${meta.maxChars} ký tự</span>
          <span class="${hashes > meta.maxHashtags ? 'is-over' : ''}">${hashes}/${meta.maxHashtags} #hashtag</span>`;
      }
    }
  });

  // Live SSE updates from publish-dispatcher
  onStudioEvent(['publish', 'publish.changed', 'posting'], ev => {
    if (root.hidden || !state.channelId) return;
    if (ev?.channel && ev.channel !== state.channelId) return;
    if (ev?.destinationId) {
      state.rowRuntime.set(ev.destinationId, {
        status: ev.status || 'running',
        pct: ev.pct,
        message: ev.message || '',
        error: ev.error || '',
        hitl: ev.code === 'AUTH_OR_CAPTCHA_STOP' || ev.status === 'needs_human' || ev.status === 'needs_human_review',
        url: ev.externalUrl || ev.studioUrl || '',
        handoffUrl: ev.handoffUrl || '',
      });
      renderDestinations();
    } else {
      loadWorkspace();
    }
  });

  return {
    render,
    reset: resetChannelState,
    pauseVideo: () => $('post-preview')?.querySelector('video')?.pause(),
  };
}
