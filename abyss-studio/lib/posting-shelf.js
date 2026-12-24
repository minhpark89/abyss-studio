/* Posting Shelf Auto-Sync + Hybrid Private-Draft Receipt Store.
 * Automatically scans completed episodes under production/episodes/ and merges
 * missing packages into production/visual-lab/posting/<channel>.json without
 * ever deleting or overwriting curated/archived records. */
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {data, dataRoot, production, root} from './config.js';
import {channelManager} from './channel-manager.js';
import {youtubeStatus} from './youtube-dashboard.js';

const postingDir = path.join(production, 'visual-lab', 'posting');
const draftsFile = path.join(data, 'posting-drafts.json');

const BUILTIN_PATTERNS = {
  'abyss-fieldnotes': /^(?:D\d{3}|S\d{2}E\d{2})$/i,
  'pip-and-plunk': /^PPS?\d+$/i,
  'weather-casebook': /^WC\d+$/i,
  'drama-action': /^DA\d+$/i,
  robolox: /^(?:RB\d+|EP\d+)$/i,
  'second-bell': /^SB\d+$/i,
};

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, {force: true});
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function toRel(absPath, rootDir = dataRoot) {
  return path.relative(rootDir, absPath).replace(/\\/g, '/');
}

export function episodePatternForChannel(channel) {
  const slug = String(channel?.slug || channel?.id || channel || '').trim().toLowerCase();
  if (BUILTIN_PATTERNS[slug]) return BUILTIN_PATTERNS[slug];
  const prefix = String(channel?.prefix || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (prefix && prefix.length >= 2) {
    return new RegExp(`^${prefix}S?\\d+$`, 'i');
  }
  return null;
}

function findDeliveryDirs(epDir) {
  const found = [];
  const direct = path.join(epDir, 'delivery');
  if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
    found.push({dir: direct, priority: 1, mtime: fs.statSync(direct).mtimeMs});
  }
  let entries = [];
  try { entries = fs.readdirSync(epDir, {withFileTypes: true}); } catch { return found; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const subDelivery = path.join(epDir, ent.name, 'delivery');
    if (fs.existsSync(subDelivery) && fs.statSync(subDelivery).isDirectory()) {
      const lower = ent.name.toLowerCase();
      // Prefer full/master/flat deliveries over proof/trial/opening prototypes
      let priority = 2;
      if (/^(full|master|flat)-?v?\d*/.test(lower) || /^v\d+/.test(lower)) priority = 4;
      else if (/delivery/.test(lower)) priority = 3;
      else if (/proof|trial|opening|smoke|test/.test(lower)) priority = 0;
      found.push({dir: subDelivery, priority, mtime: fs.statSync(subDelivery).mtimeMs});
    }
  }
  return found.sort((a, b) => (b.priority - a.priority) || (b.mtime - a.mtime));
}

function pickBestMp4(deliveryDir) {
  const mp4s = fs.readdirSync(deliveryDir)
    .filter(name => name.toLowerCase().endsWith('.mp4'))
    .map(name => {
      const full = path.join(deliveryDir, name);
      const stat = fs.statSync(full);
      const lower = name.toLowerCase();
      const score = (lower.includes('proxy') || lower.includes('preview') ? -10 : 0)
        + (lower.includes('4k') || lower.includes('master') ? 5 : 0);
      return {name, full, size: stat.size, mtime: stat.mtimeMs, score};
    })
    .filter(item => item.size > 10_000)
    .sort((a, b) => (b.score - a.score) || (b.size - a.size) || (b.mtime - a.mtime));
  return mp4s[0] || null;
}

function parseUploadMarkdown(mdText) {
  const out = {title: '', description: '', tags: ''};
  const titleMatch = mdText.match(/##\s*(?:Title|Tiêu đề)[^\n]*\n+([^\n#]+)/i);
  if (titleMatch) out.title = titleMatch[1].replace(/^[-*`"\s]+|[`"\s]+$/g, '').trim();
  const descMatch = mdText.match(/##\s*(?:Description|Mô tả)[^\n]*\n+([\s\S]*?)(?=\n##\s|$)/i);
  if (descMatch) out.description = descMatch[1].trim().replace(/^```[^\n]*\n|\r?\n```$/g, '').trim();
  const tagsMatch = mdText.match(/##\s*(?:Tags|Thẻ từ khóa)[^\n]*\n+([\s\S]*?)(?=\n##\s|$)/i);
  if (tagsMatch) out.tags = tagsMatch[1].trim().replace(/^```[^\n]*\n|\r?\n```$/g, '').trim();
  return out;
}

function collectCovers(deliveryDir, manifest, rootDir) {
  const candidates = [];
  const addIfExists = relOrAbs => {
    if (!relOrAbs || typeof relOrAbs !== 'string') return;
    const abs = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(deliveryDir, relOrAbs);
    const altAbs = path.resolve(rootDir, relOrAbs.replace(/^\/+/, ''));
    const chosen = fs.existsSync(abs) ? abs : (fs.existsSync(altAbs) ? altAbs : null);
    if (!chosen || !/\.(jpg|jpeg|png)$/i.test(chosen)) return;
    const base = path.basename(chosen).toLowerCase();
    if (base.includes('160x90') || base.includes('grid') || base.includes('contact') || base.includes('sheet')) return;
    const rel = toRel(chosen, rootDir);
    if (!candidates.includes(rel)) candidates.push(rel);
  };

  if (manifest) {
    if (Array.isArray(manifest.covers)) manifest.covers.forEach(c => addIfExists(typeof c === 'string' ? c : c?.path));
    if (Array.isArray(manifest.thumbnails)) manifest.thumbnails.forEach(c => addIfExists(typeof c === 'string' ? c : c?.path));
    if (manifest.thumbnail) addIfExists(typeof manifest.thumbnail === 'string' ? manifest.thumbnail : manifest.thumbnail?.path);
    if (manifest.cover) addIfExists(manifest.cover);
  }

  for (const name of fs.readdirSync(deliveryDir).sort()) {
    if (!/\.(jpg|jpeg|png)$/i.test(name)) continue;
    const lower = name.toLowerCase();
    if (/^(thumbnail|cover|.*-[awd][1-3])/.test(lower) && !lower.includes('160x90') && !lower.includes('grid')) {
      addIfExists(path.join(deliveryDir, name));
    }
  }
  const coversSub = path.join(path.dirname(deliveryDir), 'covers');
  if (fs.existsSync(coversSub) && fs.statSync(coversSub).isDirectory()) {
    for (const name of fs.readdirSync(coversSub).sort()) {
      if (/\.(jpg|jpeg|png)$/i.test(name) && !/grid|160x90|preview/i.test(name)) {
        addIfExists(path.join(coversSub, name));
      }
    }
  }
  return candidates.slice(0, 6);
}

function collectCaptions(deliveryDir, rootDir) {
  return fs.readdirSync(deliveryDir)
    .filter(name => /\.(srt|vtt)$/i.test(name))
    .sort()
    .map(name => toRel(path.join(deliveryDir, name), rootDir));
}

export function scanEpisodePackage(epId, epDir, {rootDir = dataRoot} = {}) {
  const deliveryDirs = findDeliveryDirs(epDir);
  for (const candidate of deliveryDirs) {
    const mp4 = pickBestMp4(candidate.dir);
    if (!mp4) continue;
    const manifest = readJsonSafe(path.join(candidate.dir, 'manifest.json'), null);
    let title = '';
    let description = '';
    let tags = '';

    for (const tf of ['title-en.txt', 'title.txt']) {
      const fp = path.join(candidate.dir, tf);
      if (!title && fs.existsSync(fp)) title = fs.readFileSync(fp, 'utf8').trim();
    }
    for (const df of ['description-en.txt', 'description.txt']) {
      const fp = path.join(candidate.dir, df);
      if (!description && fs.existsSync(fp)) description = fs.readFileSync(fp, 'utf8').trim();
    }
    for (const tgf of ['tags-en.txt', 'tags.txt']) {
      const fp = path.join(candidate.dir, tgf);
      if (!tags && fs.existsSync(fp)) tags = fs.readFileSync(fp, 'utf8').trim();
    }
    const uploadMd = path.join(candidate.dir, 'YOUTUBE_UPLOAD.md');
    if (fs.existsSync(uploadMd) && (!title || !description)) {
      const parsed = parseUploadMarkdown(fs.readFileSync(uploadMd, 'utf8'));
      if (!title) title = parsed.title;
      if (!description) description = parsed.description;
      if (!tags) tags = parsed.tags;
    }
    if (manifest) {
      if (!title && typeof manifest.title === 'string') title = manifest.title.trim();
      if (!title && typeof manifest.title_en === 'string') title = manifest.title_en.trim();
      if (!description && typeof manifest.description === 'string') description = manifest.description.trim();
      if (!tags && Array.isArray(manifest.tags)) tags = manifest.tags.join(', ');
      if (!tags && typeof manifest.tags === 'string') tags = manifest.tags.trim();
    }
    if (!title) title = `${epId} · ${path.basename(mp4.name, '.mp4')}`;

    const isShort = /^PPS\d+/i.test(epId)
      || /#shorts\b/i.test(title)
      || manifest?.format === 'short'
      || (Number(manifest?.width) > 0 && Number(manifest?.height) > Number(manifest?.width));

    const covers = collectCovers(candidate.dir, manifest, rootDir);
    const captions = collectCaptions(candidate.dir, rootDir);

    const pack = {
      title,
      description,
      video: toRel(mp4.full, rootDir),
      covers,
      captions,
      format: isShort ? 'short' : 'long',
      label: manifest?.label_vi || manifest?.label || `${epId} · ${isShort ? 'Short' : 'Video dài'}`,
      syncedAt: new Date(mp4.mtime).toISOString(),
    };
    if (tags) pack.tags = tags;
    if (manifest?.related_video_id) pack.related_video_id = manifest.related_video_id;
    return pack;
  }
  return null;
}

export function syncPostingShelf(channelSlug, {
  rootDir = dataRoot,
  episodesDir = path.join(rootDir, 'production', 'episodes'),
  shelfDir = path.join(rootDir, 'production', 'visual-lab', 'posting'),
  channelMeta = null,
} = {}) {
  const slug = String(channelSlug || '').trim().toLowerCase();
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
  }
  let meta = channelMeta;
  if (!meta) {
    try {
      const resolved = channelManager.resolveAllChannels({includeArchived: true});
      meta = resolved.list.find(c => c.slug === slug || c.id === slug) || {slug};
    } catch {
      meta = {slug};
    }
  }
  const pattern = episodePatternForChannel(meta);
  const shelfPath = path.join(shelfDir, `${slug}.json`);
  const existingDoc = readJsonSafe(shelfPath, null);
  const episodes = (existingDoc && typeof existingDoc.episodes === 'object' && existingDoc.episodes)
    ? {...existingDoc.episodes}
    : {};

  const added = [];
  const updated = [];
  const skipped = [];

  if (pattern && fs.existsSync(episodesDir)) {
    const dirEntries = fs.readdirSync(episodesDir, {withFileTypes: true})
      .filter(d => d.isDirectory() && pattern.test(d.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', {numeric: true}));

    for (const ent of dirEntries) {
      const epId = ent.name;
      const scanned = scanEpisodePackage(epId, path.join(episodesDir, epId), {rootDir});
      if (!scanned) {
        skipped.push(epId);
        continue;
      }
      const prev = episodes[epId];
      if (!prev) {
        episodes[epId] = scanned;
        added.push(epId);
        continue;
      }
      // Never touch archived/published entries or clobber curated metadata
      if (prev.archivedAt) continue;
      const prevVideoMissing = prev.video && !fs.existsSync(path.resolve(rootDir, prev.video));
      const merged = {...prev};
      let changed = false;
      if (prevVideoMissing || !prev.video) {
        merged.video = scanned.video;
        changed = true;
      }
      if ((!Array.isArray(prev.covers) || !prev.covers.length) && scanned.covers.length) {
        merged.covers = scanned.covers;
        changed = true;
      }
      if ((!Array.isArray(prev.captions) || !prev.captions.length) && scanned.captions.length) {
        merged.captions = scanned.captions;
        changed = true;
      }
      if (!prev.tags && scanned.tags) {
        merged.tags = scanned.tags;
        changed = true;
      }
      if (!prev.format && scanned.format) {
        merged.format = scanned.format;
        changed = true;
      }
      if (changed) {
        episodes[epId] = merged;
        updated.push(epId);
      }
    }
  }

  const nextDoc = {
    channel: slug,
    autoSyncedAt: new Date().toISOString(),
    episodes,
  };
  if (added.length || updated.length || (!existingDoc && Object.keys(episodes).length)) {
    atomicWriteJson(shelfPath, nextDoc);
  }

  return {
    ok: true,
    channel: slug,
    shelfPath: toRel(shelfPath, rootDir),
    total: Object.keys(episodes).length,
    added,
    updated,
    skippedCount: skipped.length,
    episodes,
  };
}

export function syncAllPostingShelves(opts = {}) {
  const resolved = channelManager.resolveAllChannels({includeArchived: false});
  const results = {};
  let totalAdded = 0;
  let totalUpdated = 0;
  for (const ch of resolved.active) {
    const res = syncPostingShelf(ch.slug, {...opts, channelMeta: ch});
    results[ch.slug] = {total: res.total, added: res.added, updated: res.updated};
    totalAdded += res.added.length;
    totalUpdated += res.updated.length;
  }
  return {ok: true, channels: results, totalAdded, totalUpdated, syncedAt: new Date().toISOString()};
}

export function readDraftReceipts(filePath = draftsFile) {
  return readJsonSafe(filePath, {drafts: {}});
}

export function recordDraftReceipt(channelSlug, episodeId, receipt, filePath = draftsFile) {
  const doc = readDraftReceipts(filePath);
  if (!doc.drafts || typeof doc.drafts !== 'object') doc.drafts = {};
  if (!doc.drafts[channelSlug] || typeof doc.drafts[channelSlug] !== 'object') doc.drafts[channelSlug] = {};
  doc.drafts[channelSlug][episodeId] = {
    ...receipt,
    privacyStatus: 'private',
    recordedAt: new Date().toISOString(),
  };
  atomicWriteJson(filePath, doc);
  return doc.drafts[channelSlug][episodeId];
}

export function getChannelDraftReceipts(channelSlug, filePath = draftsFile) {
  const doc = readDraftReceipts(filePath);
  return (doc.drafts && doc.drafts[channelSlug]) || {};
}

export function readPostingShelf(channelSlug, {rootDir = dataRoot, shelfDir = postingDir} = {}) {
  const slug = String(channelSlug || '').trim().toLowerCase();
  const shelfPath = path.join(shelfDir, `${slug}.json`);
  const doc = readJsonSafe(shelfPath, null);
  return doc && typeof doc.episodes === 'object' ? doc : {channel: slug, episodes: {}};
}

const activeUploads = new Map(); // key = `${slug}:${epId}` -> { channel, episode, stage, pct, sent, total, startedAt, error, done, result }

function resolvePythonBin() {
  const candidates = [
    process.env.ABYSS_PYTHON,
    path.resolve(root, '../runtime/python/python.exe'),
    path.resolve(root, 'runtime/python/python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'python';
}

export function getPostingStatus(channelSlug, {autoSync = false, rootDir = dataRoot} = {}) {
  const slug = String(channelSlug || '').trim().toLowerCase();
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
  }
  const resolved = channelManager.resolveAllChannels({includeArchived: true});
  const ch = resolved.list.find(c => c.slug === slug || c.id === slug) || {slug, yt: null, title: slug};
  const syncResult = autoSync ? syncPostingShelf(slug, {rootDir, channelMeta: ch}) : null;
  const shelf = syncResult ? {channel: slug, episodes: syncResult.episodes} : readPostingShelf(slug, {
    rootDir,
    shelfDir: path.join(rootDir, 'production', 'visual-lab', 'posting'),
  });
  const drafts = getChannelDraftReceipts(slug);
  let ytInfo = {authorized: false, uploadAuthorized: false, configured: false};
  if (ch.yt) {
    try {
      const st = youtubeStatus(ch.yt);
      ytInfo = {authorized: Boolean(st.authorized), uploadAuthorized: Boolean(st.uploadAuthorized), configured: Boolean(st.configured)};
    } catch {}
  }
  const uploads = {};
  for (const [key, state] of activeUploads.entries()) {
    if (state.channel === slug) uploads[state.episode] = state;
  }
  return {
    ok: true,
    channel: slug,
    youtubeChannelId: ch.yt || null,
    ...ytInfo,
    studioUploadUrl: ch.yt ? `https://studio.youtube.com/channel/${ch.yt}/videos/upload` : 'https://studio.youtube.com/',
    episodeCount: Object.keys(shelf.episodes || {}).length,
    synced: syncResult ? {added: syncResult.added, updated: syncResult.updated} : null,
    drafts,
    activeUploads: uploads,
  };
}

export function startPrivateDraftUpload(input = {}, {onProgress} = {}) {
  const slug = String(input.channel || '').trim().toLowerCase();
  const episode = String(input.episode || '').trim();
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
  if (!episode || !/^[A-Za-z0-9_-]{2,40}$/.test(episode)) throw Object.assign(new Error('Mã tập không hợp lệ.'), {status: 400});
  // Hard safety guard: reject any attempt to request non-private visibility
  if (input.privacyStatus && String(input.privacyStatus).toLowerCase() !== 'private') {
    throw Object.assign(new Error('Chính sách an toàn: API chỉ cho phép đẩy Nháp Riêng tư (private), cấm tự công khai.'), {status: 403});
  }

  const key = `${slug}:${episode}`;
  const running = activeUploads.get(key);
  if (running && !running.done) {
    return {ok: true, started: false, alreadyRunning: true, upload: running};
  }

  const resolved = channelManager.resolveAllChannels({includeArchived: true});
  const ch = resolved.list.find(c => c.slug === slug || c.id === slug);
  if (!ch?.yt) {
    throw Object.assign(new Error('Kênh chưa gắn mã YouTube OAuth (UC…). Hãy kết nối YouTube ở mục Phân tích trước.'), {status: 409});
  }
  const yt = youtubeStatus(ch.yt);
  if (!yt.authorized) {
    throw Object.assign(new Error('Kênh chưa cấp quyền OAuth trên máy này.'), {status: 409});
  }
  if (!yt.uploadAuthorized && !input.forceAttempt) {
    throw Object.assign(new Error('Kênh mới có quyền đọc số liệu. Bấm “Cấp quyền Đẩy Nháp (Private)” 1 lần để bật tải Nháp API.'), {status: 403, code: 'upload_scope_required'});
  }

  const shelf = readPostingShelf(slug);
  const pack = shelf.episodes?.[episode];
  if (!pack || !pack.video) {
    throw Object.assign(new Error(`Không tìm thấy gói đăng cho tập ${episode}. Hãy bấm “Đồng bộ Gói đăng” trước.`), {status: 404});
  }
  if (pack.archivedAt) {
    throw Object.assign(new Error(`Tập ${episode} đã được dọn MP4 sau khi đăng.`), {status: 409});
  }

  const videoAbs = path.resolve(dataRoot, pack.video);
  if (!videoAbs.startsWith(path.resolve(dataRoot)) || !fs.existsSync(videoAbs)) {
    throw Object.assign(new Error('Không tìm thấy tệp MP4 trên ổ đĩa. Hãy đồng bộ lại Gói đăng.'), {status: 404});
  }
  const coverRel = input.uploadCover === false ? null : (pack.covers?.[0] || null);
  const coverAbs = coverRel ? path.resolve(dataRoot, coverRel) : null;
  const captionRel = input.uploadCaptions === false ? null : (pack.captions?.find(c => /\.srt$/i.test(c)) || pack.captions?.[0] || null);
  const captionAbs = captionRel ? path.resolve(dataRoot, captionRel) : null;

  const jobState = {
    id: randomUUID(),
    channel: slug,
    episode,
    youtubeChannelId: ch.yt,
    privacyStatus: 'private',
    stage: 'starting',
    pct: 0,
    sent: 0,
    total: fs.statSync(videoAbs).size,
    startedAt: new Date().toISOString(),
    done: false,
    error: null,
    result: null,
  };
  activeUploads.set(key, jobState);

  const payload = {
    channelId: ch.yt,
    videoPath: videoAbs,
    coverPath: coverAbs && fs.existsSync(coverAbs) ? coverAbs : null,
    captionPath: captionAbs && fs.existsSync(captionAbs) ? captionAbs : null,
    title: pack.title,
    description: pack.description || '',
    tags: pack.tags || '',
    language: ch.language || 'en',
    privacyStatus: 'private',
  };

  const worker = spawn(resolvePythonBin(), ['-X', 'utf8', path.join(root, 'scripts', 'youtube_draft_upload.py')], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let lastError = '';
  worker.stdout.setEncoding('utf8');
  createInterface({input: worker.stdout, crlfDelay: Infinity}).on('line', line => {
    try {
      const msg = JSON.parse(line);
      if (msg.error) {
        lastError = msg.error;
        jobState.error = msg.error;
      } else if (msg.ok && msg.videoId) {
        jobState.stage = 'done';
        jobState.pct = 100;
        jobState.done = true;
        jobState.result = msg;
        recordDraftReceipt(slug, episode, {
          videoId: msg.videoId,
          studioUrl: msg.studioUrl,
          watchUrl: msg.watchUrl,
          thumbnailSet: Boolean(msg.thumbnailSet),
          thumbnailNote: msg.thumbnailNote || '',
          captionsUploaded: Boolean(msg.captionsUploaded),
          captionsNote: msg.captionsNote || '',
          title: pack.title,
        });
      } else if (msg.stage) {
        jobState.stage = msg.stage;
        if (Number.isFinite(msg.pct)) jobState.pct = msg.pct;
        if (Number.isFinite(msg.sent)) jobState.sent = msg.sent;
        if (Number.isFinite(msg.total)) jobState.total = msg.total;
      }
      onProgress?.(jobState);
    } catch {}
  });
  let stderr = '';
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1024); });
  worker.once('close', code => {
    if (!jobState.done) {
      jobState.done = true;
      jobState.stage = 'error';
      jobState.error = lastError || (stderr.trim() ? stderr.trim() : `Tiến trình tải Nháp dừng với mã ${code}.`);
      onProgress?.(jobState);
    }
  });
  worker.stdin.end(JSON.stringify(payload));

  return {ok: true, started: true, upload: jobState};
}
