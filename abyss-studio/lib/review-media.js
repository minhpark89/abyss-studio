/* Review Media Backend (0 USD, local FFmpeg):
 * Lists playable episode MP4s & thumbnails, computes cached normalized audio peaks JSON for
 * wavesurfer.js v7, and generates cached 5x4 contact-sheet sprite JPEGs + timestamp maps. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, data, production, ffmpeg} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';

const execFileAsync = promisify(execFile);
const ffprobe = path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const SAFE_REL_RE = /^production\/(?:episodes|visual-lab|channels)\/[\w./ -]+\.(?:mp4|mov|mkv)$/i;

function readJSON(fp, fallback = null) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}

function resolveMediaPath(relPath) {
  const clean = decodeURIComponent(String(relPath || '')).replace(/^\/+/, '').replace(/\\/g, '/');
  if (!SAFE_REL_RE.test(clean) || clean.includes('..')) {
    throw Object.assign(new Error('Đường dẫn media review không hợp lệ.'), {status: 403});
  }
  const abs = path.resolve(dataRoot, clean);
  if (!abs.startsWith(path.resolve(dataRoot)) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw Object.assign(new Error('Không tìm thấy tệp video trên đĩa.'), {status: 404});
  }
  return {clean, abs, stat: fs.statSync(abs)};
}

function cacheKey(clean, stat) {
  return createHash('sha256').update(`${clean}:${stat.size}:${Math.round(stat.mtimeMs)}`).digest('hex').slice(0, 16);
}

const KNOWN_CHANNEL_PREFIXES = {
  'abyss-fieldnotes': /^(?:D\d+|S\d{2}E\d{2}|abyss-)/i,
  'pip-and-plunk': /^PPS?\d+/i,
  'robolox': /^RB\d+/i,
  'second-bell': /^SB\d+/i,
  'weather-casebook': /^WC\d+/i,
};
const SKIP_SCAN_DIRS = new Set([
  'assets', 'cuts', 'clips', 'shots', 'takes', 'web', 'raw', 'tmp', 'temp',
  'frames', 'renders', 'previs', 'music', 'audio', 'subs', 'node_modules',
]);
const SKIP_SCAN_FILES = /^(?:picture|shot-|clip-|scene-|cut-|seg-|raw-|tmp-)/i;

function buildChannelMatchers() {
  const matchers = new Map(Object.entries(KNOWN_CHANNEL_PREFIXES));
  const channelsDir = path.join(production, 'channels');
  if (fs.existsSync(channelsDir)) {
    for (const e of fs.readdirSync(channelsDir, {withFileTypes: true})) {
      if (!e.isDirectory() || matchers.has(e.name)) continue;
      const cp = readJSON(path.join(channelsDir, e.name, 'checkpoint.json'), null);
      const pref = /^([A-Za-z]+)\d+/.exec(String(cp?.episode || ''))?.[1];
      if (pref) matchers.set(e.name, new RegExp(`^${pref}\\d+`, 'i'));
    }
  }
  return matchers;
}

function inferChannelForEpisode(epFolder, matchers) {
  const name = String(epFolder || '');
  for (const [slug, re] of matchers.entries()) {
    if (re.test(name)) return slug;
  }
  return '';
}

export function listReviewAssets(channel = '') {
  const filterSlug = (!channel || channel === 'all') ? '' : String(channel).trim();
  const matchers = buildChannelMatchers();
  const assets = [];
  const seen = new Set();
  const addAsset = (rel, meta = {}) => {
    const clean = String(rel || '').replace(/^\/+/, '').replace(/\\/g, '/');
    if (!clean || seen.has(clean) || !SAFE_REL_RE.test(clean)) return;
    const abs = path.resolve(dataRoot, clean);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return;
    seen.add(clean);
    const stat = fs.statSync(abs);
    assets.push({
      path: clean,
      url: '/' + clean,
      bytes: stat.size,
      mtime: new Date(stat.mtimeMs).toISOString(),
      priority: 1,
      ...meta,
    });
  };

  // 1. Collect authoritative master & checkpoint links for target channel(s)
  const channelsDir = path.join(production, 'channels');
  if (fs.existsSync(channelsDir)) {
    const slugs = filterSlug
      ? [filterSlug]
      : fs.readdirSync(channelsDir, {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name);
    for (const slug of slugs) {
      const cp = readJSON(path.join(channelsDir, slug, 'checkpoint.json'), null);
      if (!cp) continue;
      const masterFile = typeof cp.master === 'string' ? cp.master : cp.master?.file;
      if (masterFile) {
        addAsset(masterFile, {
          channel: slug,
          episode: cp.episode || 'EP',
          isMaster: true,
          priority: 3,
          label: `★ ${cp.episode} · Master (${path.basename(masterFile)})`,
        });
      }
      for (const [k, v] of Object.entries(cp.links || {})) {
        if (typeof v === 'string' && /\.mp4$/i.test(v)) {
          const epMatch = /([A-Z]+\d+|S\d{2}E\d{2})/i.exec(v) || /([A-Z]+\d+|S\d{2}E\d{2})/i.exec(k);
          addAsset(v, {
            channel: slug,
            episode: epMatch?.[1] || cp.episode || 'EP',
            priority: 2,
            label: filterSlug ? k : `[${slug}] ${k}`,
          });
        }
      }
    }
  }

  // 2. Scan matching channel episode folders only (skip raw/clip scratch subfolders)
  const epRoot = path.join(production, 'episodes');
  if (fs.existsSync(epRoot)) {
    let epFolders = [];
    try {
      epFolders = fs.readdirSync(epRoot, {withFileTypes: true}).filter(e => e.isDirectory());
    } catch {}
    for (const epDir of epFolders) {
      const ownerSlug = inferChannelForEpisode(epDir.name, matchers);
      if (filterSlug && ownerSlug !== filterSlug) continue;
      const walk = (dir, depth) => {
        if (depth > 3) return;
        let entries = [];
        try { entries = fs.readdirSync(dir, {withFileTypes: true}); } catch { return; }
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (SKIP_SCAN_DIRS.has(e.name.toLowerCase())) continue;
            walk(full, depth + 1);
          } else if (e.isFile() && /\.mp4$/i.test(e.name)) {
            if (SKIP_SCAN_FILES.test(e.name)) continue;
            const rel = path.relative(dataRoot, full).replace(/\\/g, '/');
            const isDelivery = /\/(?:delivery|final)\//i.test(rel);
            const relFromEp = path.relative(path.join(epRoot, epDir.name), full).replace(/\\/g, '/');
            addAsset(rel, {
              channel: ownerSlug || filterSlug || 'studio',
              episode: epDir.name,
              priority: isDelivery ? 2 : 1,
              label: filterSlug ? `${epDir.name} · ${relFromEp}` : `[${ownerSlug || 'studio'}] ${epDir.name} · ${relFromEp}`,
            });
          }
        }
      };
      walk(path.join(epRoot, epDir.name), 0);
    }
  }

  assets.sort((a, b) => {
    if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
    return String(b.mtime).localeCompare(String(a.mtime));
  });
  const limit = filterSlug ? 60 : 80;
  return {channel: filterSlug || 'all', count: assets.length, assets: assets.slice(0, limit)};
}

async function probeVideo(absPath) {
  if (!fs.existsSync(ffprobe)) return {duration: 0, fps: 30, width: 1920, height: 1080};
  const {stdout} = await execFileAsync(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', absPath,
  ], {windowsHide: true, timeout: 10000});
  const parsed = JSON.parse(stdout);
  const vStream = (parsed.streams || []).find(s => s.codec_type === 'video') || {};
  let fps = 30;
  if (typeof vStream.avg_frame_rate === 'string' && vStream.avg_frame_rate.includes('/')) {
    const [n, d] = vStream.avg_frame_rate.split('/').map(Number);
    if (n > 0 && d > 0) fps = Math.round((n / d) * 100) / 100;
  }
  return {
    duration: Number(parsed.format?.duration || 0),
    fps,
    width: Number(vStream.width || 0),
    height: Number(vStream.height || 0),
  };
}

export async function getWaveformPeaks(relPath, {bars = 360} = {}) {
  const {clean, abs, stat} = resolveMediaPath(relPath);
  const cacheDir = path.join(data, 'review-cache');
  const key = cacheKey(clean, stat);
  const cacheFile = path.join(cacheDir, `${key}.peaks.json`);
  if (fs.existsSync(cacheFile)) {
    return readJSON(cacheFile, {peaks: [], duration: 0, cached: true});
  }
  if (!fs.existsSync(ffmpeg)) {
    return {path: clean, duration: 0, fps: 30, peaks: new Array(60).fill(0.2), note: 'ffmpeg unavailable'};
  }
  const meta = await probeVideo(abs);
  let peaks = [];
  try {
    const {stdout} = await execFileAsync(ffmpeg, [
      '-v', 'error', '-i', abs, '-vn', '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1',
    ], {windowsHide: true, timeout: 25000, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024});
    const sampleCount = Math.floor(stdout.length / 2);
    if (sampleCount > 0) {
      const count = Math.min(bars, sampleCount);
      const step = Math.max(1, Math.floor(sampleCount / count));
      let globalMax = 1;
      const raw = [];
      for (let i = 0; i < count; i++) {
        let peak = 0;
        const start = i * step;
        const end = Math.min(sampleCount, start + step);
        for (let s = start; s < end; s++) {
          const v = Math.abs(stdout.readInt16LE(s * 2));
          if (v > peak) peak = v;
        }
        if (peak > globalMax) globalMax = peak;
        raw.push(peak);
      }
      peaks = raw.map(v => Math.round((v / globalMax) * 1000) / 1000);
    }
  } catch {
    peaks = new Array(80).fill(0.15);
  }
  const doc = {path: clean, ...meta, bars: peaks.length, peaks, generated_at: new Date().toISOString()};
  atomicWriteJSON(cacheFile, doc);
  return doc;
}

export async function getContactSheet(relPath, {cols = 5, rows = 4} = {}) {
  const {clean, abs, stat} = resolveMediaPath(relPath);
  const cacheDir = path.join(data, 'review-cache');
  fs.mkdirSync(cacheDir, {recursive: true});
  const key = cacheKey(clean, stat);
  const metaFile = path.join(cacheDir, `${key}.sheet.json`);
  const imgFile = path.join(cacheDir, `${key}.sheet.jpg`);
  if (fs.existsSync(metaFile) && fs.existsSync(imgFile)) {
    return readJSON(metaFile);
  }
  const meta = await probeVideo(abs);
  const totalTiles = cols * rows;
  const dur = Math.max(1, meta.duration || 10);
  const fpsExpr = `${totalTiles}/${dur.toFixed(3)}`;
  if (fs.existsSync(ffmpeg)) {
    await execFileAsync(ffmpeg, [
      '-v', 'error', '-y', '-i', abs,
      '-vf', `fps=${fpsExpr},scale=320:-2,tile=${cols}x${rows}`,
      '-frames:v', '1', '-q:v', '5', imgFile,
    ], {windowsHide: true, timeout: 30000});
  }
  const tiles = Array.from({length: totalTiles}, (_, i) => ({
    index: i,
    col: i % cols,
    row: Math.floor(i / cols),
    time_s: Math.round(((i + 0.5) * (dur / totalTiles)) * 100) / 100,
  }));
  const doc = {
    path: clean,
    key,
    image_url: `/api/review/sheet-image/${key}.jpg`,
    cols,
    rows,
    duration: meta.duration,
    fps: meta.fps,
    tiles,
    generated_at: new Date().toISOString(),
  };
  atomicWriteJSON(metaFile, doc);
  return doc;
}

export function resolveSheetImage(filename) {
  if (!/^[a-f0-9]{16}\.jpg$/.test(filename || '')) {
    throw Object.assign(new Error('Mã contact sheet không hợp lệ.'), {status: 400});
  }
  const key = filename.slice(0, 16);
  return path.join(data, 'review-cache', `${key}.sheet.jpg`);
}

export function saveQaFunnelCache(relPath, qaDoc) {
  const {clean, stat} = resolveMediaPath(relPath);
  const key = cacheKey(clean, stat);
  const cacheFile = path.join(data, 'review-cache', `${key}.qa.json`);
  const wrapped = {
    path: clean,
    cached_at: new Date().toISOString(),
    ...qaDoc,
  };
  atomicWriteJSON(cacheFile, wrapped);
  return wrapped;
}

function extractFaultsFromDoc(doc, sourceName) {
  if (!doc || typeof doc !== 'object') return [];
  const faults = [];
  if (Array.isArray(doc.defects)) {
    for (const d of doc.defects) {
      faults.push({
        time_s: Number(d.timestamp_s ?? d.time_s ?? 0),
        code: String(d.code || 'qa_defect'),
        tier: String(d.tier || sourceName),
        message: String(d.message || d.code || 'Lỗi QA'),
      });
    }
  }
  if (Array.isArray(doc.issues)) {
    for (const d of doc.issues) {
      faults.push({
        time_s: Number(d.timestamp_s ?? d.time_s ?? d.at_s ?? 0),
        code: String(d.code || d.kind || 'qa_issue'),
        tier: sourceName,
        message: String(d.message || d.detail || JSON.stringify(d).slice(0, 120)),
      });
    }
  }
  return faults;
}

export function getReviewContext(relPath) {
  const {clean, abs, stat} = resolveMediaPath(relPath);
  const key = cacheKey(clean, stat);
  const dir = path.dirname(abs);
  const parentDir = path.dirname(dir);
  const stem = path.basename(abs, path.extname(abs)).toLowerCase();

  // 1. Discover matching subtitle (.vtt / .srt) next to video or in parent
  let subtitleRel = null;
  for (const searchDir of [dir, parentDir]) {
    if (!fs.existsSync(searchDir)) continue;
    let files = [];
    try { files = fs.readdirSync(searchDir, {withFileTypes: true}).filter(e => e.isFile()); } catch { continue; }
    const subs = files.filter(e => /\.(?:vtt|srt)$/i.test(e.name));
    if (!subs.length) continue;
    const exact = subs.find(e => path.basename(e.name, path.extname(e.name)).toLowerCase().includes(stem))
      || subs.find(e => /\.vtt$/i.test(e.name))
      || subs[0];
    if (exact) {
      subtitleRel = path.relative(dataRoot, path.join(searchDir, exact.name)).replace(/\\/g, '/');
      break;
    }
  }

  // 2. Discover thumbnails/covers for A/B image comparison slider
  const thumbnails = [];
  const seenImg = new Set();
  for (const searchDir of [dir, parentDir, path.join(parentDir, 'thumbnails'), path.join(parentDir, 'covers')]) {
    if (!fs.existsSync(searchDir)) continue;
    let files = [];
    try { files = fs.readdirSync(searchDir, {withFileTypes: true}).filter(e => e.isFile()); } catch { continue; }
    for (const f of files) {
      if (!/\.(?:png|jpg|jpeg|webp)$/i.test(f.name)) continue;
      if (/^(?:frame|shot|mask|tmp|contact)/i.test(f.name)) continue;
      const full = path.join(searchDir, f.name);
      const rel = path.relative(dataRoot, full).replace(/\\/g, '/');
      if (seenImg.has(rel)) continue;
      seenImg.add(rel);
      thumbnails.push({path: rel, url: '/' + rel, label: f.name});
      if (thumbnails.length >= 10) break;
    }
    if (thumbnails.length >= 10) break;
  }

  // 3. Load QA faults (cached qa_funnel first, then sibling qa/*.json)
  let qaFaults = [];
  let qaPassed = null;
  let qaSource = null;
  const cachedQa = readJSON(path.join(data, 'review-cache', `${key}.qa.json`), null);
  if (cachedQa) {
    qaSource = 'qa_funnel';
    qaPassed = cachedQa.passed ?? (extractFaultsFromDoc(cachedQa, 'qa_funnel').length === 0);
    qaFaults = extractFaultsFromDoc(cachedQa, 'qa_funnel');
  } else {
    const qaCandidates = [
      path.join(dir, 'QA.json'),
      path.join(parentDir, 'qa', 'media-qa.json'),
      path.join(parentDir, 'qa', 'encoded.json'),
    ];
    for (const qf of qaCandidates) {
      const qd = readJSON(qf, null);
      if (!qd) continue;
      qaSource = path.basename(qf);
      const extracted = extractFaultsFromDoc(qd, qaSource);
      qaFaults.push(...extracted);
      if (qaPassed === null && typeof qd.ok === 'boolean') qaPassed = qd.ok;
      if (qaPassed === null && typeof qd.passed === 'boolean') qaPassed = qd.passed;
    }
    if (qaSource && qaPassed === null) qaPassed = qaFaults.length === 0;
  }

  return {
    path: clean,
    subtitles_url: subtitleRel ? `/api/review/subtitle?path=${encodeURIComponent(subtitleRel)}` : null,
    subtitle_path: subtitleRel,
    thumbnails,
    qa_source: qaSource,
    qa_passed: qaPassed,
    qa_faults: qaFaults,
  };
}

const SAFE_SUB_RE = /^production\/(?:episodes|visual-lab|channels)\/[\w./ -]+\.(?:vtt|srt)$/i;
export function readSubtitleAsVtt(relPath) {
  const clean = decodeURIComponent(String(relPath || '')).replace(/^\/+/, '').replace(/\\/g, '/');
  if (!SAFE_SUB_RE.test(clean) || clean.includes('..')) {
    throw Object.assign(new Error('Đường dẫn phụ đề không hợp lệ.'), {status: 403});
  }
  const abs = path.resolve(dataRoot, clean);
  if (!abs.startsWith(path.resolve(dataRoot)) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw Object.assign(new Error('Không tìm thấy tệp phụ đề.'), {status: 404});
  }
  const raw = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
  if (/\.vtt$/i.test(clean) && raw.trimStart().startsWith('WEBVTT')) return raw;
  // Convert SRT timestamps (00:00:01,500 --> 00:00:04,200) to valid WebVTT
  const body = raw
    .replace(/\r\n/g, '\n')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return 'WEBVTT\n\n' + body;
}

export function discoverChannelSceneDag(channelSlug) {
  const slug = String(channelSlug || 'abyss-fieldnotes').trim();
  const cp = readJSON(path.join(production, 'channels', slug, 'checkpoint.json'), null);
  const episode = cp?.episode || 'EP01';
  const epDir = path.join(production, 'episodes', episode);
  const scenes = [];

  // 1. Prefer real storyboard / scene manifest inside active episode folder
  const manifestCandidates = [
    path.join(epDir, 'storyboard.json'),
    path.join(epDir, 'scenes.json'),
    path.join(epDir, 'full-v1', 'storyboard.json'),
    path.join(epDir, 'full-v2', 'storyboard.json'),
  ];
  for (const mf of manifestCandidates) {
    const doc = readJSON(mf, null);
    const list = Array.isArray(doc) ? doc : (Array.isArray(doc?.scenes) ? doc.scenes : (Array.isArray(doc?.shots) ? doc.shots : null));
    if (list && list.length) {
      for (const item of list.slice(0, 10)) {
        const sid = String(item.id || item.scene_id || item.shot_id || `scene_${scenes.length + 1}`);
        scenes.push({
          id: sid,
          template: String(item.template || item.type || item.style || 'scene'),
          props: {channel: slug, episode, label: String(item.title || item.caption || item.prompt || sid).slice(0, 60)},
          duration_s: Number(item.duration_s || item.duration || 15),
        });
      }
      break;
    }
  }

  // 2. Fallback: inspect actual cut/take clips or episode checklist items
  if (!scenes.length) {
    const checklist = readJSON(path.join(data, 'checklists', slug, `${episode}.json`), null);
    if (Array.isArray(checklist?.items) && checklist.items.length) {
      for (const it of checklist.items.slice(0, 8)) {
        scenes.push({
          id: String(it.id || `stage_${scenes.length + 1}`),
          template: String(it.stage || it.kind || 'stage'),
          props: {channel: slug, episode, status: it.status || 'pending'},
          duration_s: 20,
        });
      }
    }
  }

  // 3. Channel-aware episode stages tied to actual active episode code
  if (!scenes.length) {
    const masterFile = typeof cp?.master === 'string' ? cp.master : (cp?.master?.file || '');
    scenes.push(
      {id: `${episode}_hook`, template: 'hook', props: {channel: slug, episode, master: path.basename(masterFile)}, duration_s: 15},
      {id: `${episode}_setup`, template: 'mechanism', props: {channel: slug, episode}, duration_s: 45},
      {id: `${episode}_climax`, template: 'climax', props: {channel: slug, episode}, duration_s: 40},
      {id: `${episode}_delivery`, template: 'delivery', props: {channel: slug, episode, verified: Boolean(masterFile)}, duration_s: 20},
    );
  }

  return {
    channel: slug,
    episode,
    title: cp?.title || episode,
    scenes,
  };
}
