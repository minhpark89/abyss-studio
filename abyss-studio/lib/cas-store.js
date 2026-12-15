import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {data} from './config.js';

const SHA256_RE = /^[a-f0-9]{64}$/;

export function createCasStore({
  rootDir = path.join(data, 'cas/blobs'),
  seaweedFilerUrl = process.env.ABYSS_SEAWEEDFS_URL || '',
} = {}) {
  const filer = seaweedFilerUrl ? seaweedFilerUrl.replace(/\/+$/, '') : '';

  function validateHash(sha) {
    const clean = String(sha || '').trim().toLowerCase();
    if (!SHA256_RE.test(clean)) throw Object.assign(new Error('Mã SHA-256 không hợp lệ.'), {status: 400});
    return clean;
  }

  function blobPath(sha) {
    const clean = validateHash(sha);
    return path.join(rootDir, clean.slice(0, 2), clean);
  }

  function filerUrl(sha) {
    return `${filer}/cas/${sha.slice(0, 2)}/${sha}`;
  }

  async function has(sha) {
    const clean = validateHash(sha);
    const local = blobPath(clean);
    if (fs.existsSync(local)) {
      const stat = fs.statSync(local);
      return {exists: true, sha256: clean, bytes: stat.size, backend: 'local-nvme'};
    }
    if (filer) {
      try {
        const res = await fetch(filerUrl(clean), {method: 'HEAD', signal: AbortSignal.timeout(4000)});
        if (res.ok) {
          return {exists: true, sha256: clean, bytes: Number(res.headers.get('content-length') || 0), backend: 'seaweedfs'};
        }
      } catch {}
    }
    return {exists: false, sha256: clean, bytes: 0, backend: filer ? 'seaweedfs+nvme' : 'local-nvme'};
  }

  async function putStream(expectedSha, readable) {
    const clean = validateHash(expectedSha);
    const dest = blobPath(clean);
    if (fs.existsSync(dest)) {
      readable.resume();
      const stat = fs.statSync(dest);
      return {sha256: clean, bytes: stat.size, deduplicated: true, backend: 'local-nvme'};
    }
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    const tmp = `${dest}.${process.pid}.${randomUUID()}.tmp`;
    const hash = createHash('sha256');
    let bytes = 0;
    const hasher = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(readable, hasher, fs.createWriteStream(tmp, {flags: 'wx'}));
      const actual = hash.digest('hex');
      if (actual !== clean) {
        throw Object.assign(new Error(`SHA-256 không khớp: mong đợi ${clean}, nhận được ${actual}.`), {status: 400});
      }
      if (!fs.existsSync(dest)) {
        fs.renameSync(tmp, dest);
      }
      let mirrored = false;
      if (filer) {
        try {
          const uploadRes = await fetch(filerUrl(clean), {
            method: 'PUT',
            body: fs.createReadStream(dest),
            duplex: 'half',
            signal: AbortSignal.timeout(30000),
          });
          mirrored = uploadRes.ok;
        } catch {}
      }
      return {sha256: clean, bytes, deduplicated: false, backend: mirrored ? 'seaweedfs+nvme' : 'local-nvme'};
    } finally {
      fs.rmSync(tmp, {force: true});
    }
  }

  async function ensureLocal(sha) {
    const clean = validateHash(sha);
    const local = blobPath(clean);
    if (fs.existsSync(local)) return local;
    if (!filer) return null;
    try {
      const res = await fetch(filerUrl(clean), {signal: AbortSignal.timeout(30000)});
      if (!res.ok || !res.body) return null;
      const {Readable} = await import('node:stream');
      await putStream(clean, Readable.fromWeb(res.body));
      return fs.existsSync(local) ? local : null;
    } catch {
      return null;
    }
  }

  async function serve(req, res, sha, contentType = 'application/octet-stream') {
    const local = await ensureLocal(sha);
    if (!local) {
      res.writeHead(404, {'Content-Type': 'application/json; charset=utf-8'});
      return res.end(JSON.stringify({error: 'Không tìm thấy blob CAS.'}));
    }
    const stat = fs.statSync(local);
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Accept-Ranges': 'bytes',
      ETag: `"${sha}"`,
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, {...headers, 'Content-Length': stat.size});
      return res.end();
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const pipeRange = opts => {
      const stream = fs.createReadStream(local, opts);
      res.once('close', () => stream.destroy());
      stream.once('error', () => res.destroy());
      stream.pipe(res);
    };
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : stat.size - 1, stat.size - 1);
      if (start > end || start >= stat.size) {
        res.writeHead(416, {'Content-Range': 'bytes */' + stat.size});
        return res.end();
      }
      res.writeHead(206, {...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1});
      return pipeRange({start, end});
    }
    res.writeHead(200, {...headers, 'Content-Length': stat.size});
    return pipeRange();
  }

  async function stats() {
    let blobs = 0, totalBytes = 0;
    if (fs.existsSync(rootDir)) {
      for (const prefix of fs.readdirSync(rootDir, {withFileTypes: true})) {
        if (!prefix.isDirectory()) continue;
        const sub = path.join(rootDir, prefix.name);
        for (const item of fs.readdirSync(sub, {withFileTypes: true})) {
          if (!item.isFile() || !SHA256_RE.test(item.name)) continue;
          blobs++;
          totalBytes += fs.statSync(path.join(sub, item.name)).size;
        }
      }
    }
    let seaweedOnline = false;
    if (filer) {
      try {
        const res = await fetch(filer + '/', {method: 'HEAD', signal: AbortSignal.timeout(2000)});
        seaweedOnline = res.ok || res.status === 404;
      } catch {}
    }
    return {
      rootDir,
      blobs,
      totalBytes,
      seaweedConfigured: Boolean(filer),
      seaweedOnline,
    };
  }

  async function hasBatch(shas) {
    if (!Array.isArray(shas)) throw Object.assign(new Error('Danh sách SHA-256 không hợp lệ.'), {status: 400});
    const unique = [...new Set(shas.slice(0, 500).map(s => String(s || '').trim().toLowerCase()))].filter(s => SHA256_RE.test(s));
    const results = {};
    const missing = [];
    await Promise.all(unique.map(async sha => {
      const info = await has(sha);
      results[sha] = info.exists;
      if (!info.exists) missing.push(sha);
    }));
    return {checked: unique.length, existing: unique.length - missing.length, missing, results};
  }

  return {rootDir, blobPath, has, hasBatch, putStream, ensureLocal, serve, stats};
}

export const casStore = createCasStore();
