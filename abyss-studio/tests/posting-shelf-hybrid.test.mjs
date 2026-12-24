import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {
  episodePatternForChannel,
  scanEpisodePackage,
  syncPostingShelf,
  recordDraftReceipt,
  getChannelDraftReceipts,
} from '../lib/posting-shelf.js';
import {resolvePythonExe} from '../scripts/fleet-worker.mjs';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-posting-hybrid-'));
  fs.mkdirSync(path.join(dir, 'data'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'production', 'episodes'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'production', 'visual-lab', 'posting'), {recursive: true});
  return dir;
}

test('Posting Shelf Auto-Sync discovers new Long/Short/custom-POV packages and merges non-destructively', () => {
  const dir = makeTempWorkspace();
  try {
    // 1) Plant a finished Long-Form episode PP19 + a finished Short PPS42 + an incomplete folder PPS99 (no MP4)
    const pp19Del = path.join(dir, 'production', 'episodes', 'PP19', 'full-v1', 'delivery');
    fs.mkdirSync(pp19Del, {recursive: true});
    fs.writeFileSync(path.join(pp19Del, 'PP19-musical-4k60.mp4'), Buffer.alloc(32768, 1));
    fs.writeFileSync(path.join(pp19Del, 'title-en.txt'), 'Can You Hear the Escape? Musical Marbles');
    fs.writeFileSync(path.join(pp19Del, 'description-en.txt'), 'Pick a color and listen to the rings.');
    fs.writeFileSync(path.join(pp19Del, 'thumbnail.jpg'), Buffer.alloc(1024, 2));
    fs.writeFileSync(path.join(pp19Del, 'thumbnail-B.jpg'), Buffer.alloc(1024, 3));
    fs.writeFileSync(path.join(pp19Del, 'captions.srt'), '1\n00:00:00,000 --> 00:00:02,000\nHello\n');

    const pps42Del = path.join(dir, 'production', 'episodes', 'PPS42', 'delivery');
    fs.mkdirSync(pps42Del, {recursive: true});
    fs.writeFileSync(path.join(pps42Del, 'PPS42-escape-short.mp4'), Buffer.alloc(24576, 4));
    fs.writeFileSync(path.join(pps42Del, 'title-en.txt'), 'Can 1 Marble Escape 18 Rings? #Shorts');
    fs.writeFileSync(path.join(pps42Del, 'description-en.txt'), 'Short musical physics loop.');
    fs.writeFileSync(path.join(pps42Del, 'cover-frame.jpg'), Buffer.alloc(1024, 5));

    // Incomplete episode without MP4 must be skipped cleanly
    const pps99Del = path.join(dir, 'production', 'episodes', 'PPS99', 'delivery');
    fs.mkdirSync(pps99Del, {recursive: true});
    fs.writeFileSync(path.join(pps99Del, 'title-en.txt'), 'Draft Only');

    // Existing curated archived entry must NEVER be overwritten or deleted
    const shelfPath = path.join(dir, 'production', 'visual-lab', 'posting', 'pip-and-plunk.json');
    fs.writeFileSync(shelfPath, JSON.stringify({
      channel: 'pip-and-plunk',
      episodes: {
        PP14: {
          title: 'Curated Published PP14',
          description: 'Keep intact',
          video: 'production/episodes/PP14/old.mp4',
          covers: [],
          captions: [],
          archivedAt: '2026-12-19T00:00:00Z',
          videoId: '8MSSxENAOTg',
        },
      },
    }, null, 2));

    const res = syncPostingShelf('pip-and-plunk', {rootDir: dir});
    assert.equal(res.ok, true);
    assert.deepEqual(res.added.sort(), ['PP19', 'PPS42']);
    assert.equal(res.skippedCount, 1);
    assert.equal(res.total, 3);
    assert.equal(res.episodes.PP14.archivedAt, '2026-12-19T00:00:00Z', 'Archived record must be preserved');
    assert.equal(res.episodes.PP19.format, 'long');
    assert.equal(res.episodes.PP19.covers.length, 2);
    assert.equal(res.episodes.PP19.captions.length, 1);
    assert.equal(res.episodes.PPS42.format, 'short');

    // Custom channel prefix (e.g. POV channel on PC 24/7 with prefix POV)
    const povPat = episodePatternForChannel({slug: 'pov-muse', prefix: 'POV'});
    assert.ok(povPat.test('POV01'));
    assert.ok(povPat.test('POVS03'));
    assert.equal(povPat.test('PP19'), false);

    const povDel = path.join(dir, 'production', 'episodes', 'POV01', 'delivery');
    fs.mkdirSync(povDel, {recursive: true});
    fs.writeFileSync(path.join(povDel, 'pov01-master.mp4'), Buffer.alloc(20000, 7));
    fs.writeFileSync(path.join(povDel, 'YOUTUBE_UPLOAD.md'), '## Title\nPOV You Wake Up on Mars\n\n## Description\nFirst-person survival clip.\n\n## Tags\npov, sci-fi, shorts\n');
    const povPack = scanEpisodePackage('POV01', path.join(dir, 'production', 'episodes', 'POV01'), {rootDir: dir});
    assert.equal(povPack.title, 'POV You Wake Up on Mars');
    assert.equal(povPack.tags, 'pov, sci-fi, shorts');

    // Draft receipt store always forces privacyStatus = 'private'
    const receiptPath = path.join(dir, 'data', 'posting-drafts.json');
    const rec = recordDraftReceipt('pip-and-plunk', 'PP19', {videoId: 'abc12345678', studioUrl: 'https://studio.youtube.com/video/abc12345678/edit', privacyStatus: 'public'}, receiptPath);
    assert.equal(rec.privacyStatus, 'private');
    assert.equal(getChannelDraftReceipts('pip-and-plunk', receiptPath).PP19.videoId, 'abc12345678');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('youtube_draft_upload.py hard-locks privacyStatus=private and refuses public/unlisted uploads', () => {
  const dir = makeTempWorkspace();
  const mp4 = path.join(dir, 'sample.mp4');
  fs.writeFileSync(mp4, Buffer.alloc(16384, 9));
  const scriptPath = path.join(studioRoot, 'scripts', 'youtube_draft_upload.py');
  try {
    // Dry-run private succeeds cleanly
    const okOut = execFileSync(resolvePythonExe(), ['-X', 'utf8', scriptPath], {
      input: JSON.stringify({
        channelId: 'UCD_UdLU7Pl6BrkgiIbAApiw',
        videoPath: mp4,
        title: 'Test Private Draft #Shorts',
        description: 'Dry run check',
        tags: '#shorts, physics, satisfying',
        privacyStatus: 'private',
        dryRun: true,
      }),
      encoding: 'utf8',
    });
    const parsed = JSON.parse(okOut.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.privacyStatus, 'private');
    assert.equal(parsed.metadata.status.privacyStatus, 'private');
    assert.equal(parsed.metadata.status.selfDeclaredMadeForKids, false);
    assert.deepEqual(parsed.metadata.snippet.tags, ['shorts', 'physics', 'satisfying']);

    // Attempting privacyStatus="public" MUST fail hard!
    let failed = false;
    try {
      execFileSync(resolvePythonExe(), ['-X', 'utf8', scriptPath], {
        input: JSON.stringify({
          channelId: 'UCD_UdLU7Pl6BrkgiIbAApiw',
          videoPath: mp4,
          title: 'Forbidden Public Attempt',
          privacyStatus: 'public',
          dryRun: true,
        }),
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err) {
      failed = true;
      assert.match(String(err.stdout || ''), /private|Riêng tư/i);
    }
    assert.equal(failed, true, 'public upload MUST be hard-rejected');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const {port} = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('native-server exposes Posting Auto-Sync & Hybrid Private-Draft routes with strict guards', async () => {
  const dir = makeTempWorkspace();
  const ppDel = path.join(dir, 'production', 'episodes', 'PP20', 'full-v1', 'delivery');
  fs.mkdirSync(ppDel, {recursive: true});
  fs.writeFileSync(path.join(ppDel, 'PP20-test-4k60.mp4'), Buffer.alloc(24576, 3));
  fs.writeFileSync(path.join(ppDel, 'title-en.txt'), 'PP20 Test Episode');
  fs.writeFileSync(path.join(ppDel, 'description-en.txt'), 'Auto synced description.');

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: {...process.env, ABYSS_DATA_DIR: dir, NATIVE_STUDIO_PORT: String(port), ABYSS_DISABLE_AUTO_MUSE: '1'},
    windowsHide: true,
    stdio: 'ignore',
  });

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/studio/posting/status?channel=pip-and-plunk`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated native-server should respond');

    // Control Room HTML includes hybrid posting UI
    const crHtml = await (await fetch(`${base}/control-room`)).text();
    assert.match(crHtml, /id="post-auto-sync"/);
    assert.match(crHtml, /id="post-upload-draft"/);
    assert.match(crHtml, /id="post-open-chrome-studio"/);

    // CSRF guard rejects POST without X-Abyss-Client
    assert.equal((await fetch(`${base}/api/studio/posting/sync`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({channel: 'pip-and-plunk'}),
    })).status, 403);

    // Sync finds PP20 automatically
    const syncRes = await fetch(`${base}/api/studio/posting/sync`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({channel: 'pip-and-plunk'}),
    });
    assert.equal(syncRes.status, 200);
    const synced = await syncRes.json();
    assert.deepEqual(synced.added, ['PP20']);

    // Upload-draft hard-rejects privacyStatus="public" with 403
    const forbidden = await fetch(`${base}/api/studio/posting/upload-draft`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({channel: 'pip-and-plunk', episode: 'PP20', privacyStatus: 'public'}),
    });
    assert.equal(forbidden.status, 403);
  } finally {
    proc.kill();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
