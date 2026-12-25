/* Media Preflight & Non-Destructive Faststart/9:16 Pipeline for Abyss Omni-Post Hub (v1.6.0).
 * Inspects MP4/MOV via ffprobe + top-level MP4 box scan (moov before mdat = faststart).
 * NEVER modifies source files inside production/ — all remuxed/reframed derivatives live under data/publish-cache/. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, data, dataRoot, ffmpeg, ffprobe} from '../config.js';

const execFileAsync = promisify(execFile);
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm']);

function fail(message, status = 400, code = undefined) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function resolvePythonBin() {
  const candidates = [
    process.env.ABYSS_PYTHON,
    path.resolve(codeRoot, '../runtime/python/python.exe'),
    path.resolve(codeRoot, 'runtime/python/python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'python';
}

export function resolveSafeVideoPath(rawPath, {baseDataRoot = dataRoot, allowExternalLocal = true} = {}) {
  const input = String(rawPath || '').trim();
  if (!input || /[\0\r\n]/.test(input)) {
    throw fail('Thiếu đường dẫn tệp video hợp lệ.', 400, 'invalid_media_path');
  }

  let absPath = '';
  let relPath = null;
  let webUrl = null;

  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(input);
  const isPosixAbs = input.startsWith('/') && !input.startsWith('/production/') && !input.startsWith('/data/') && !input.startsWith('/factory/');

  if (isWinAbs || isPosixAbs) {
    if (!allowExternalLocal) {
      throw fail('Chỉ cho phép video trong thư mục dự án.', 403, 'external_path_denied');
    }
    if (input.startsWith('\\\\') || input.startsWith('//')) {
      throw fail('Không hỗ trợ đường dẫn mạng UNC trực tiếp.', 403, 'unc_path_denied');
    }
    absPath = path.resolve(input);
  } else {
    const normalized = input.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) {
      throw fail('Đường dẫn video chứa ký tự điều hướng không hợp lệ.', 403, 'path_traversal');
    }
    absPath = path.resolve(baseDataRoot, normalized);
    const rootNorm = path.resolve(baseDataRoot).toLowerCase();
    const candNorm = absPath.toLowerCase();
    if (candNorm !== rootNorm && !candNorm.startsWith(rootNorm + path.sep)) {
      throw fail('Đường dẫn video vượt ngoài phạm vi workspace.', 403, 'path_outside_workspace');
    }
  }

  if (!fs.existsSync(absPath)) {
    throw fail(`Không tìm thấy tệp video: ${input}`, 404, 'media_not_found');
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile() || stat.size <= 0) {
    throw fail('Tệp video rỗng hoặc không phải tệp hợp lệ.', 400, 'invalid_media_file');
  }
  const ext = path.extname(absPath).toLowerCase();
  if (!ALLOWED_VIDEO_EXTS.has(ext)) {
    throw fail(`Định dạng video không được hỗ trợ (${ext || 'không rõ'}). Hỗ trợ: .mp4, .mov.`, 400, 'unsupported_media_ext');
  }

  const resolvedRoot = path.resolve(baseDataRoot);
  if (absPath.toLowerCase().startsWith(resolvedRoot.toLowerCase() + path.sep)) {
    relPath = path.relative(resolvedRoot, absPath).replace(/\\/g, '/');
    if (relPath.startsWith('production/episodes/') || relPath.startsWith('production/visual-lab/')) {
      webUrl = '/' + relPath;
    } else if (relPath.startsWith('data/publish-cache/')) {
      webUrl = '/api/publish/cache/' + relPath.slice('data/publish-cache/'.length);
    }
  }

  return {absPath, relPath, webUrl, size: stat.size, mtimeMs: stat.mtimeMs, ext};
}

/* Pure Node MP4 top-level box scanner: returns true iff 'moov' atom appears before 'mdat'. */
export function inspectMp4Faststart(filePath) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(16);
    let offset = 0;
    let moovOffset = -1;
    let mdatOffset = -1;
    let guard = 0;

    while (offset + 8 <= totalSize && guard < 128) {
      guard += 1;
      const bytesRead = fs.readSync(fd, header, 0, 16, offset);
      if (bytesRead < 8) break;
      let boxSize = header.readUInt32BE(0);
      const boxType = header.toString('ascii', 4, 8);
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        const big = header.readBigUInt64BE(8);
        boxSize = Number(big);
      } else if (boxSize === 0) {
        boxSize = totalSize - offset;
      }
      if (!Number.isFinite(boxSize) || boxSize < 8) break;

      if (boxType === 'moov' && moovOffset < 0) moovOffset = offset;
      if (boxType === 'mdat' && mdatOffset < 0) mdatOffset = offset;
      if (moovOffset >= 0 && mdatOffset >= 0) break;
      offset += boxSize;
    }

    if (moovOffset < 0 && mdatOffset < 0) return null;
    if (moovOffset >= 0 && mdatOffset < 0) return true;
    if (moovOffset < 0 && mdatOffset >= 0) return false;
    return moovOffset < mdatOffset;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function fastFileFingerprint(filePath) {
  const stat = fs.statSync(filePath);
  const h = createHash('sha256');
  h.update(`${stat.size}:${Math.round(stat.mtimeMs)}`);
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(Math.min(65536, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
    h.update(head);
    if (stat.size > 65536) {
      const tailLen = Math.min(65536, stat.size - head.length);
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
      h.update(tail);
    }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return h.digest('hex');
}

function parseFrameRate(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (text.includes('/')) {
    const [n, d] = text.split('/').map(Number);
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0) return Math.round((n / d) * 100) / 100;
    return null;
  }
  const val = Number(text);
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
}

function formatAspect(width, height) {
  if (!width || !height) return 'unknown';
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.04) return '9:16';
  if (Math.abs(ratio - 16 / 9) < 0.04) return '16:9';
  if (Math.abs(ratio - 1) < 0.04) return '1:1';
  if (Math.abs(ratio - 4 / 5) < 0.04) return '4:5';
  if (Math.abs(ratio - 3 / 4) < 0.04) return '3:4';
  return `${width}:${height}`;
}

export function evaluatePlatformReadiness(probe) {
  const {width, height, isVertical, durationSec, vcodec, acodec, sizeMB, faststart} = probe;
  const h264OrHevc = /^(h264|hevc|avc1|hvc1)$/i.test(vcodec || '');
  const aacOk = /^(aac)$/i.test(acodec || '');

  // YouTube
  const ytIssues = [];
  const ytNotes = [];
  if (isVertical && durationSec > 0 && durationSec <= 180) {
    ytNotes.push('Định dạng dọc 9:16 <= 3 phút — đủ điều kiện YouTube Shorts.');
  } else if (width && height) {
    ytNotes.push(`Định dạng ${probe.aspect} — YouTube Long/Standard.`);
  }
  const youtube = {ready: true, level: 'ok', issues: ytIssues, notes: ytNotes};

  // Facebook Reels
  const fbIssues = [];
  const fbNotes = [];
  if (!isVertical) fbIssues.push('Video đang là khung ngang — Facebook Reels yêu cầu khung dọc 9:16 (dùng nút Cắt 9:16).');
  if (durationSec > 0 && durationSec < 3) fbIssues.push('Video quá ngắn (< 3 giây) so với chuẩn Facebook Reels.');
  if (durationSec > 90) {
    fbIssues.push(`Dài ${durationSec.toFixed(1)}s vượt trần 90s của Facebook Reels API (Meta Business Suite web vẫn hỗ trợ linh hoạt hơn).`);
  } else if (durationSec > 88) {
    fbNotes.push(`Dài ${durationSec.toFixed(1)}s gần sát trần 90s của Facebook Reels API — nên giữ <= 88s để an toàn.`);
  }
  if (faststart === false) fbNotes.push('moov atom ở cuối file — nên bấm Chuẩn hóa Faststart để tránh ProcessingFailedError.');
  if (vcodec && !h264OrHevc) fbNotes.push(`Codec ${vcodec} — khuyến nghị H.264/HEVC.`);
  const facebook_reels = {
    ready: fbIssues.length === 0,
    level: fbIssues.length ? 'error' : (fbNotes.length ? 'warn' : 'ok'),
    issues: fbIssues,
    notes: fbNotes,
  };

  // Instagram Reels
  const igIssues = [];
  const igNotes = [];
  if (!isVertical) igIssues.push('Video đang là khung ngang — Instagram Reels yêu cầu khung dọc 9:16.');
  if (durationSec > 0 && durationSec < 5) igIssues.push('Video ngắn hơn 5 giây (ngưỡng tối thiểu Instagram Reels API).');
  if (durationSec > 90) {
    igIssues.push(`Dài ${durationSec.toFixed(1)}s vượt trần 90s của Instagram Reels API.`);
  } else if (durationSec > 88) {
    igNotes.push(`Dài ${durationSec.toFixed(1)}s gần sát trần 90s của Instagram Reels.`);
  }
  if (sizeMB > 300) {
    igIssues.push(`Dung lượng ${sizeMB} MB vượt trần cứng 300 MB của Instagram Reels.`);
  } else if (sizeMB > 280) {
    igNotes.push(`Dung lượng ${sizeMB} MB vượt ngưỡng an toàn 280 MB — khuyến nghị nén nhẹ 8–12 Mbps.`);
  }
  if (faststart === false) igNotes.push('Thiếu faststart (moov đầu file) — cần chuẩn hóa trước khi đẩy Meta.');
  if (acodec && !aacOk) igNotes.push(`Âm thanh ${acodec} — Instagram khuyến nghị AAC-LC 48kHz.`);
  const instagram_reels = {
    ready: igIssues.length === 0,
    level: igIssues.length ? 'error' : (igNotes.length ? 'warn' : 'ok'),
    issues: igIssues,
    notes: igNotes,
  };

  // TikTok
  const ttIssues = [];
  const ttNotes = [];
  if (!isVertical) ttNotes.push('Video ngang 16:9 vẫn đăng được trên TikTok nhưng reach thấp hơn nhiều so với 9:16.');
  if (durationSec > 600) ttIssues.push(`Dài ${durationSec.toFixed(1)}s vượt giới hạn 10 phút của TikTok Content Posting API.`);
  if (sizeMB > 4000) ttIssues.push(`Dung lượng ${sizeMB} MB vượt giới hạn 4 GB.`);
  if (faststart === false) ttNotes.push('Khuyến nghị bật faststart để TikTok xử lý nhanh hơn.');
  const tiktok = {
    ready: ttIssues.length === 0,
    level: ttIssues.length ? 'error' : (ttNotes.length ? 'warn' : 'ok'),
    issues: ttIssues,
    notes: ttNotes,
  };

  // Facebook Personal Profile Reels (web composer via AI Chrome / Manual — more flexible than FB Page API 90s cap)
  const fbpIssues = [];
  const fbpNotes = [];
  if (!isVertical) fbpIssues.push('Video đang là khung ngang — Facebook Cá nhân Reels khuyến nghị khung dọc 9:16.');
  if (durationSec > 180) fbpNotes.push(`Dài ${durationSec.toFixed(1)}s — nên giữ <= 90–180s cho Reels cá nhân.`);
  if (faststart === false) fbpNotes.push('Nên bật faststart để trình duyệt tải video nhanh hơn.');
  const facebook_profile_reels = {
    ready: fbpIssues.length === 0,
    level: fbpIssues.length ? 'error' : (fbpNotes.length ? 'warn' : 'ok'),
    issues: fbpIssues,
    notes: fbpNotes,
  };

  return {youtube, facebook_reels, facebook_profile_reels, instagram_reels, tiktok};
}

export async function probeMediaPreflight(rawPath, {baseDataRoot = dataRoot, baseData = data, ffprobeBin = ffprobe} = {}) {
  const resolved = resolveSafeVideoPath(rawPath, {baseDataRoot});
  const sha256 = fastFileFingerprint(resolved.absPath);
  const sizeMB = Math.round((resolved.size / (1024 * 1024)) * 100) / 100;
  const faststart = resolved.ext === '.mp4' || resolved.ext === '.mov'
    ? inspectMp4Faststart(resolved.absPath)
    : null;

  let width = 0;
  let height = 0;
  let durationSec = 0;
  let fps = null;
  let vcodec = '';
  let acodec = '';
  let audioLang = null;
  let ffprobeError = null;

  try {
    const {stdout} = await execFileAsync(ffprobeBin, [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      resolved.absPath,
    ], {windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024});
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find(s => s.codec_type === 'video') || null;
    const aStream = streams.find(s => s.codec_type === 'audio') || null;
    if (vStream) {
      width = Number(vStream.width || 0);
      height = Number(vStream.height || 0);
      // Respect rotation side_data / tags if portrait video uses rotation matrix
      const rot = Number(vStream.tags?.rotate || vStream.side_data_list?.find(d => d.rotation !== undefined)?.rotation || 0);
      if (Math.abs(rot) === 90 || Math.abs(rot) === 270) {
        [width, height] = [height, width];
      }
      vcodec = String(vStream.codec_name || '').toLowerCase();
      fps = parseFrameRate(vStream.avg_frame_rate) || parseFrameRate(vStream.r_frame_rate);
    }
    if (aStream) {
      acodec = String(aStream.codec_name || '').toLowerCase();
      const lang = String(aStream.tags?.language || '').trim().toLowerCase();
      if (lang && lang !== 'und') audioLang = lang;
    }
    const durRaw = Number(parsed.format?.duration || vStream?.duration || 0);
    if (Number.isFinite(durRaw) && durRaw > 0) durationSec = Math.round(durRaw * 10) / 10;
  } catch (err) {
    ffprobeError = err?.message || 'Chưa đọc được thông số ffprobe.';
  }

  const aspect = formatAspect(width, height);
  const isVertical = Boolean(width > 0 && height > 0 && height > width);

  // Check if a faststart cache derivative already exists
  const cacheSub = path.join(baseData, 'publish-cache', sha256.slice(0, 16));
  const cachedFile = path.join(cacheSub, `${path.basename(resolved.absPath, resolved.ext)}-faststart.mp4`);
  const hasCached = fs.existsSync(cachedFile);
  const cachedFaststartPath = hasCached
    ? path.relative(baseDataRoot, cachedFile).replace(/\\/g, '/')
    : null;
  const cachedFaststartUrl = hasCached
    ? `/api/publish/cache/${sha256.slice(0, 16)}/${encodeURIComponent(path.basename(cachedFile))}`
    : null;

  const summary = {
    ok: !ffprobeError,
    checked: true,
    mediaPath: resolved.relPath || resolved.absPath,
    absPath: resolved.absPath,
    webUrl: resolved.webUrl,
    sha256,
    width,
    height,
    aspect,
    isVertical,
    durationSec,
    fps,
    vcodec,
    acodec,
    audioLang,
    sizeMB,
    faststart: hasCached ? true : faststart,
    sourceFaststart: faststart,
    cachedFaststartPath,
    cachedFaststartUrl,
    ffprobeError,
  };
  summary.platforms = evaluatePlatformReadiness(summary);
  return summary;
}

export async function ensureFaststartCopy(rawPath, {
  baseDataRoot = dataRoot,
  baseData = data,
  ffmpegBin = ffmpeg,
  ffprobeBin = ffprobe,
  fallbackAudioLang = 'eng',
} = {}) {
  const probe = await probeMediaPreflight(rawPath, {baseDataRoot, baseData, ffprobeBin});
  const cacheDir = path.join(baseData, 'publish-cache', probe.sha256.slice(0, 16));
  fs.mkdirSync(cacheDir, {recursive: true});

  const baseName = path.basename(probe.absPath, path.extname(probe.absPath)).replace(/[^\w.-]+/g, '_');
  const outAbs = path.join(cacheDir, `${baseName}-faststart.mp4`);
  const targetAudioLang = probe.audioLang || fallbackAudioLang || 'eng';

  if (!fs.existsSync(outAbs)) {
    // Non-destructive stream copy to data/publish-cache ONLY.
    // Strips container editor metadata while explicitly preserving/re-tagging audio stream language!
    const args = [
      '-y', '-v', 'error',
      '-i', probe.absPath,
      '-map', '0:v:0',
      '-map', '0:a?',
      '-c', 'copy',
      '-map_metadata', '-1',
      '-metadata:s:a:0', `language=${targetAudioLang}`,
      '-movflags', '+faststart',
      '-use_editlist', '0',
      outAbs,
    ];
    await execFileAsync(ffmpegBin, args, {windowsHide: true, timeout: 120000});
  }

  const stat = fs.statSync(outAbs);
  const rel = path.relative(baseDataRoot, outAbs).replace(/\\/g, '/');
  const url = `/api/publish/cache/${probe.sha256.slice(0, 16)}/${encodeURIComponent(path.basename(outAbs))}`;
  const afterProbe = await probeMediaPreflight(outAbs, {baseDataRoot, baseData, ffprobeBin});
  return {
    ok: true,
    path: rel,
    absPath: outAbs,
    url,
    sizeMB: Math.round((stat.size / (1024 * 1024)) * 100) / 100,
    audioLang: afterProbe.audioLang || targetAudioLang,
    faststart: afterProbe.faststart === true,
    preflight: afterProbe,
  };
}

export function recommendedReframeMode(channelSlug = '', {isVertical = false} = {}) {
  if (isVertical) return 'center-crop';
  const slug = String(channelSlug || '').trim().toLowerCase();
  if (slug === 'abyss-fieldnotes' || slug === 'weather-casebook') return 'cinema-band';
  if (slug === 'robolox' || slug === 'drama-action') return 'blur-bg';
  return 'blur-bg';
}

/* Read-only discovery of existing 9:16 Companion Shorts for an episode.
 * NEVER writes or deletes anything inside production/. */
export async function findCompanionShorts(channelSlug, episodeId, {
  baseDataRoot = dataRoot,
  ffprobeBin = ffprobe,
} = {}) {
  const epId = String(episodeId || '').trim();
  if (!epId) return [];
  const episodesRoot = path.join(baseDataRoot, 'production', 'episodes');
  if (!fs.existsSync(episodesRoot)) return [];

  const found = [];
  const seenAbs = new Set();

  const addCandidate = (absMp4, labelHint = '') => {
    const key = absMp4.toLowerCase();
    if (seenAbs.has(key) || !fs.existsSync(absMp4)) return;
    let stat;
    try { stat = fs.statSync(absMp4); } catch { return; }
    if (!stat.isFile() || stat.size < 10_000) return;
    seenAbs.add(key);
    const rel = path.relative(baseDataRoot, absMp4).replace(/\\/g, '/');
    const url = rel.startsWith('production/episodes/') || rel.startsWith('production/visual-lab/')
      ? '/' + rel
      : null;
    const baseName = path.basename(absMp4, path.extname(absMp4));
    found.push({
      id: `${epId}-short-${found.length + 1}`,
      label: labelHint || baseName,
      path: rel,
      absPath: absMp4,
      url,
      sizeMB: Math.round((stat.size / (1024 * 1024)) * 100) / 100,
      durationSec: null,
    });
  };

  // 1) Scan subdirs inside production/episodes/<epId>/ (shorts/, companion-shorts/, reels/, clips/)
  const epDir = path.join(episodesRoot, epId);
  if (fs.existsSync(epDir) && fs.statSync(epDir).isDirectory()) {
    const subEntries = fs.readdirSync(epDir, {withFileTypes: true});
    for (const ent of subEntries) {
      if (!ent.isDirectory()) continue;
      if (!/(?:short|reel|clip|vertical|9x16)/i.test(ent.name)) continue;
      const subDir = path.join(epDir, ent.name);
      const scanDirs = [subDir, path.join(subDir, 'delivery')];
      for (const d of scanDirs) {
        if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) continue;
        for (const f of fs.readdirSync(d).sort()) {
          if (f.toLowerCase().endsWith('.mp4') && !/proxy|preview/i.test(f)) {
            addCandidate(path.join(d, f), `${ent.name} · ${path.basename(f, '.mp4')}`);
          }
        }
      }
    }
  }

  // 2) Scan sibling episode folders matching Companion Short naming (e.g. D004-short1, D004S01, WC02_reel)
  const epEsc = epId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const siblingRe = new RegExp(`^${epEsc}(?:[-_]?(?:short|reel|clip|s\\d+))`, 'i');
  try {
    for (const ent of fs.readdirSync(episodesRoot, {withFileTypes: true})) {
      if (!ent.isDirectory() || ent.name.toLowerCase() === epId.toLowerCase()) continue;
      if (!siblingRe.test(ent.name)) continue;
      const sibDir = path.join(episodesRoot, ent.name);
      for (const candDir of [path.join(sibDir, 'delivery'), sibDir]) {
        if (!fs.existsSync(candDir) || !fs.statSync(candDir).isDirectory()) continue;
        for (const f of fs.readdirSync(candDir).sort()) {
          if (f.toLowerCase().endsWith('.mp4') && !/proxy|preview/i.test(f)) {
            addCandidate(path.join(candDir, f), `${ent.name} · ${path.basename(f, '.mp4')}`);
          }
        }
      }
    }
  } catch {}

  // Quick ffprobe duration check (capped at first 6 candidates to keep workspace load fast)
  const limited = found.slice(0, 6);
  await Promise.all(limited.map(async item => {
    try {
      const {stdout} = await execFileAsync(ffprobeBin, [
        '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', item.absPath,
      ], {windowsHide: true, timeout: 4000});
      const dur = Number(String(stdout || '').trim());
      if (Number.isFinite(dur) && dur > 0) item.durationSec = Math.round(dur * 10) / 10;
    } catch {}
    delete item.absPath;
  }));

  return limited;
}

/* Automatic <1s non-destructive faststart copy into data/publish-cache/ before Meta/TikTok upload if moov is at end. */
export async function autoPrepareFaststartForUpload(rawPath, opts = {}) {
  const probe = await probeMediaPreflight(rawPath, opts);
  if (probe.faststart === true) {
    const chosenAbs = probe.cachedFaststartPath
      ? path.resolve(opts.baseDataRoot || dataRoot, probe.cachedFaststartPath)
      : probe.absPath;
    return {
      prepared: Boolean(probe.cachedFaststartPath),
      uploadAbsPath: chosenAbs,
      uploadRelPath: probe.cachedFaststartPath || probe.mediaPath,
      preflight: probe,
    };
  }
  const fast = await ensureFaststartCopy(rawPath, opts);
  return {
    prepared: true,
    uploadAbsPath: fast.absPath,
    uploadRelPath: fast.path,
    preflight: fast.preflight,
  };
}

export async function reframeVideoTo916({
  channel = 'studio',
  episode = 'clip',
  mediaPath,
  startSec = 0,
  durationSec = 30,
  mode = 'blur-bg',
  audioLang = null,
} = {}, {
  baseDataRoot = dataRoot,
  baseData = data,
  ffprobeBin = ffprobe,
} = {}) {
  const probe = await probeMediaPreflight(mediaPath, {baseDataRoot, baseData, ffprobeBin});
  const allowedModes = new Set(['cinema-band', 'blur-bg', 'center-crop']);
  const safeMode = allowedModes.has(mode) ? mode : recommendedReframeMode(channel, {isVertical: probe.isVertical});
  const start = Math.max(0, Number(startSec) || 0);
  const maxDur = probe.durationSec > 0 ? Math.min(180, Math.max(1, probe.durationSec - start)) : 180;
  const dur = Math.max(1, Math.min(maxDur, Number(durationSec) || 30));
  const lang = audioLang || probe.audioLang || 'eng';

  const safeCh = String(channel || 'studio').replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
  const safeEp = String(episode || 'clip').replace(/[^a-z0-9_-]+/gi, '-');
  const hash = createHash('sha256')
    .update(`${probe.sha256}:${start}:${dur}:${safeMode}:${lang}`)
    .digest('hex')
    .slice(0, 12);

  const outDir = path.join(baseData, 'publish-cache', 'reframed');
  fs.mkdirSync(outDir, {recursive: true});
  const outName = `${safeCh}-${safeEp}-9x16-${hash}.mp4`;
  const outAbs = path.join(outDir, outName);

  const scriptPath = path.join(codeRoot, 'scripts', 'content_multiplier.py');
  const {stdout} = await execFileAsync(resolvePythonBin(), [
    '-X', 'utf8', scriptPath,
    'extract-short', probe.absPath,
    '--start', String(start),
    '--duration', String(dur),
    '--out', outAbs,
    '--mode', safeMode,
    '--audio-lang', lang,
  ], {
    windowsHide: true,
    timeout: 240000,
    env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: baseDataRoot},
  });

  const result = JSON.parse(String(stdout || '{}').trim());
  const rel = path.relative(baseDataRoot, outAbs).replace(/\\/g, '/');
  const url = `/api/publish/cache/reframed/${encodeURIComponent(outName)}`;
  const outPreflight = await probeMediaPreflight(outAbs, {baseDataRoot, baseData, ffprobeBin});

  return {
    ok: true,
    outputPath: rel,
    outputAbs: outAbs,
    outputUrl: url,
    durationSec: dur,
    resolution: result.resolution || '1080x1920',
    mode: safeMode,
    audioLang: result.audio_lang || lang,
    fbReelsOver88s: Boolean(result.fb_reels_over_88s || dur > 88),
    preflight: outPreflight,
  };
}
