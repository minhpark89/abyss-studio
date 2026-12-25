import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {
  computeMetaBundles,
  getChannelDestinations,
  mutateChannelDestinations,
} from '../lib/publishing/destinations.js';
import {
  buildCalendarDotsForChannel,
  computeHealthBadge,
  getEpisodeLedger,
  makeIdempotencyKey,
  upsertLedgerEntry,
} from '../lib/publishing/publish-store.js';
import {adaptMetadataForPlatforms} from '../lib/publishing/metadata-adapter.js';
import {
  ensureFaststartCopy,
  evaluatePlatformReadiness,
  findCompanionShorts,
  probeMediaPreflight,
  recommendedReframeMode,
  reframeVideoTo916,
} from '../lib/publishing/media-preflight.js';
import {
  assertDedicatedDraftProfile,
  detectPlatformChallenge,
  executeChromeAiDraft,
  resolveAdapterForPlatform,
} from '../lib/chrome-publishers/runner.js';
import {runYouTubeStudioDraftAdapter} from '../lib/chrome-publishers/youtube-studio.js';
import {
  executePublishBatch,
  parseScheduledTimeVnToUnix,
} from '../lib/publishing/publish-dispatcher.js';
import {
  buildRemotePublishJobSpec,
  dispatchRemotePublishJob,
  isRemoteTargetNode,
} from '../lib/publishing/fleet-dispatch.js';
import {createCasStore} from '../lib/cas-store.js';
import {detectCapabilities, resolvePythonExe} from '../scripts/fleet-worker.mjs';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localFfmpeg = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffmpeg.exe');

function makeTempDir(prefix = 'abyss-omni-v16-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(dir, 'data'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'production', 'episodes'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'production', 'visual-lab', 'posting'), {recursive: true});
  return dir;
}

function fakeChromeState({codexAutomation = 'draft_only'} = {}) {
  return {
    inventory: [
      {
        id: 'pip-dedicated',
        name: 'Pip Dedicated',
        kind: 'dedicated',
        codexAutomation,
        channelIds: ['pip-and-plunk'],
        proxy: 'http://198.51.100.10:8080',
      },
      {
        id: 'pc-chrome-profile-33',
        name: 'Personal Profile 33',
        kind: 'existing',
        codexAutomation: 'off',
        channelIds: [],
        proxy: '',
      },
    ],
  };
}

test('Destinations default-seeds YT + FB Page + FB Profile + TikTok (IG hidden by default), rejects FB Profile API, blocks pc-chrome-*, and bundles FB+IG when IG is added', () => {
  const dir = makeTempDir();
  const baseData = path.join(dir, 'data');
  const chMeta = {slug: 'pip-and-plunk', id: 'pip-and-plunk', title: 'Pip & Plunk', yt: 'UCD_UdLU7Pl6BrkgiIbAApiw', assignedNode: 'laptop-burst'};
  const chromeState = fakeChromeState({codexAutomation: 'draft_only'});
  const ytFn = () => ({configured: true, authorized: true, uploadAuthorized: true});

  try {
    const seeded = getChannelDestinations('pip-and-plunk', {baseData, channelMeta: chMeta, chromeState, youtubeStatusFn: ytFn});
    assert.equal(seeded.ok, true);
    assert.equal(seeded.destinations.length, 4);
    assert.deepEqual(
      seeded.destinations.map(d => d.platform),
      ['youtube', 'facebook_reels', 'facebook_profile_reels', 'tiktok'],
    );
    // Instagram is HIDDEN by default until user adds it explicitly
    assert.equal(seeded.destinations.some(d => d.platform === 'instagram_reels'), false);
    // Facebook Personal Profile supports ONLY chrome_ai & manual (NO api)
    const fbProf = seeded.destinations.find(d => d.platform === 'facebook_profile_reels');
    assert.deepEqual(fbProf.supportedModes, ['chrome_ai', 'manual']);
    assert.equal(fbProf.apiReady, false);
    assert.equal(seeded.destinations.find(d => d.platform === 'youtube').apiReady, true);

    // Reject facebook_profile_reels with defaultMode='api'
    assert.throws(
      () => mutateChannelDestinations({
        channel: 'pip-and-plunk',
        action: 'upsert',
        destination: {
          id: 'fbp-bad',
          platform: 'facebook_profile_reels',
          label: 'Bad Profile API',
          defaultMode: 'api',
        },
      }, {baseData, channelMeta: chMeta, chromeState, youtubeStatusFn: ytFn}),
      err => err.status === 400 && err.code === 'unsupported_platform_mode',
    );

    // HARD GUARD: pc-chrome-* MUST be rejected with 403 for chrome_ai mode
    assert.throws(
      () => mutateChannelDestinations({
        channel: 'pip-and-plunk',
        action: 'upsert',
        destination: {
          id: 'tt-bad',
          platform: 'tiktok',
          label: 'Bad Personal Chrome',
          chromeProfileId: 'pc-chrome-profile-33',
          defaultMode: 'chrome_ai',
        },
      }, {baseData, channelMeta: chMeta, chromeState, youtubeStatusFn: ytFn}),
      err => err.status === 403 && err.code === 'personal_chrome_forbidden',
    );

    // Explicitly adding Instagram Reels on same dedicated profile enables Meta Business Suite 1-session bundle
    const afterIg = mutateChannelDestinations({
      channel: 'pip-and-plunk',
      action: 'upsert',
      destination: {
        id: 'ig-pip-and-plunk',
        platform: 'instagram_reels',
        label: '@pip.ig',
        chromeProfileId: 'pip-dedicated',
        defaultMode: 'chrome_ai',
      },
    }, {baseData, channelMeta: chMeta, chromeState, youtubeStatusFn: ytFn});
    assert.equal(afterIg.destinations.length, 5);
    assert.equal(afterIg.destinations.find(d => d.platform === 'instagram_reels').allowDirectPublishApi, false);
    assert.equal(afterIg.metaBundlePreview.length, 1);
    assert.deepEqual(afterIg.metaBundlePreview[0].platforms.sort(), ['facebook_reels', 'instagram_reels']);

    // Compute bundles respects manual mode
    const afterRm = mutateChannelDestinations({
      channel: 'pip-and-plunk',
      action: 'remove',
      destinationId: 'ig-pip-and-plunk',
    }, {baseData, channelMeta: chMeta, chromeState, youtubeStatusFn: ytFn});
    assert.equal(afterRm.destinations.length, 4);
    assert.equal(computeMetaBundles(afterRm.destinations).length, 0);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Metadata adapter enforces TikTok hard 5-hashtag cap, 150-char SEO lead, IG 3:4 grid note, and FB Page + Profile captions', () => {
  const adapted = adaptMetadataForPlatforms({
    title: 'Can 1 Marble Escape 18 Spinning Musical Rings? #fyp #viral #shorts #physics #satisfying #marbles #asmr',
    description: 'Watch until ring 18 breaks the tempo barrier. Every bounce plays a real harmonic note.',
    tags: 'physics, marbles, satisfying, simulation, music, viral, fyp, trending, neon, loop',
    format: 'short',
  });

  assert.ok(adapted.tiktok.hashtagCount <= 5);
  assert.equal(adapted.tiktok.maxHashtags, 5);
  assert.ok(adapted.tiktok.seoLead.length <= 150);
  assert.ok(adapted.tiktok.charCount <= 2200);

  assert.ok(adapted.instagram_reels.hashtags.length >= 3 && adapted.instagram_reels.hashtags.length <= 5);
  assert.equal(adapted.instagram_reels.hashtags.some(t => /#fyp|#viral|#trending/i.test(t)), false);
  assert.match(adapted.instagram_reels.gridNote, /3:4/);

  assert.ok(adapted.facebook_reels.pinnedComment.length > 10);
  assert.ok(adapted.facebook_profile_reels.caption.length > 10);
  assert.ok(adapted.youtube.title.length <= 100);
  assert.ok(adapted.youtube.tags.length <= 480);
});

test('Publish store enforces deterministic idempotency, 3-color health badges, calendar dots, and posting-drafts.json mirror', () => {
  const dir = makeTempDir();
  const baseData = path.join(dir, 'data');
  try {
    const k1 = makeIdempotencyKey({sourceHash: 'abc', channel: 'pip-and-plunk', episodeKey: 'PPS42', destinationId: 'yt-pip', mode: 'api'});
    const k2 = makeIdempotencyKey({sourceHash: 'abc', channel: 'pip-and-plunk', episodeKey: 'PPS42', destinationId: 'yt-pip', mode: 'api'});
    const k3 = makeIdempotencyKey({sourceHash: 'abc', channel: 'pip-and-plunk', episodeKey: 'PPS42', destinationId: 'tt-pip', mode: 'api'});
    assert.equal(k1, k2);
    assert.notEqual(k1, k3);

    assert.equal(computeHealthBadge({hold3s: 84, apvPct: 92, sharesRate: 1.8}, 'youtube'), 'green');
    assert.equal(computeHealthBadge({hold3s: 68, apvPct: 70, sharesRate: 0.5}, 'youtube'), 'yellow');
    assert.equal(computeHealthBadge({hold3s: 30, apvPct: 40, sharesRate: 0.1}, 'tiktok'), 'red');
    assert.equal(computeHealthBadge({}, 'tiktok'), 'none');

    upsertLedgerEntry({
      channel: 'pip-and-plunk',
      episodeKey: 'PPS42',
      destinationId: 'yt-pip',
      platform: 'youtube',
      mode: 'api',
      status: 'draft_ready',
      visibility: 'private',
      idempotencyKey: k1,
      remoteId: 'vid99999999',
      externalUrl: 'https://studio.youtube.com/video/vid99999999/edit',
      title: 'PPS42 Test',
      metrics: {hold3s: 85, apvPct: 95},
      mirrorLegacyDraft: true,
    }, {baseData});
    upsertLedgerEntry({
      channel: 'pip-and-plunk',
      episodeKey: 'PPS42',
      destinationId: 'fb-pip',
      platform: 'facebook_reels',
      mode: 'api',
      status: 'scheduled',
    }, {baseData});

    const ledger = getEpisodeLedger('pip-and-plunk', 'PPS42', {baseData});
    assert.equal(ledger.entries['yt-pip'].remoteId, 'vid99999999');
    assert.equal(ledger.entries['yt-pip'].health, 'green');

    const dots = buildCalendarDotsForChannel('pip-and-plunk', {
      episodeKey: 'PPS42',
      destinations: [
        {id: 'yt-pip', platform: 'youtube', enabled: true},
        {id: 'fb-pip', platform: 'facebook_reels', enabled: true},
        {id: 'tt-pip', platform: 'tiktok', enabled: true},
      ],
      baseData,
    });
    assert.deepEqual(dots.platforms, ['youtube', 'facebook_reels', 'tiktok']);
    assert.equal(dots.latestByPlatform.youtube, 'draft');
    assert.equal(dots.latestByPlatform.facebook_reels, 'scheduled');
    assert.equal(dots.latestByPlatform.tiktok, 'pending');

    const mirrored = JSON.parse(fs.readFileSync(path.join(baseData, 'posting-drafts.json'), 'utf8'));
    assert.equal(mirrored.drafts['pip-and-plunk'].PPS42.privacyStatus, 'private');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Media preflight discovers Companion Shorts read-only, recommends cinema-band for docs/weather, preserves audio lang, and reframes 9:16', async () => {
  assert.equal(recommendedReframeMode('abyss-fieldnotes'), 'cinema-band');
  assert.equal(recommendedReframeMode('weather-casebook'), 'cinema-band');
  assert.equal(recommendedReframeMode('robolox'), 'blur-bg');
  assert.equal(recommendedReframeMode('drama-action'), 'blur-bg');
  assert.equal(recommendedReframeMode('pip-and-plunk', {isVertical: true}), 'center-crop');

  const longWarn = evaluatePlatformReadiness({
    width: 1080, height: 1920, aspect: '9:16', isVertical: true,
    durationSec: 89.2, vcodec: 'h264', acodec: 'aac', sizeMB: 290, faststart: false,
  });
  assert.equal(longWarn.facebook_reels.ready, true);
  assert.equal(longWarn.facebook_reels.level, 'warn');
  assert.equal(longWarn.facebook_profile_reels.ready, true);

  const dir = makeTempDir();
  const baseData = path.join(dir, 'data');
  const epShortsDir = path.join(dir, 'production', 'episodes', 'D004', 'companion-shorts');
  const sibShortDir = path.join(dir, 'production', 'episodes', 'D004-short1', 'delivery');
  fs.mkdirSync(epShortsDir, {recursive: true});
  fs.mkdirSync(sibShortDir, {recursive: true});
  fs.writeFileSync(path.join(epShortsDir, 'hook-01.mp4'), Buffer.alloc(16384, 1));
  fs.writeFileSync(path.join(sibShortDir, 'D004-short1.mp4'), Buffer.alloc(16384, 2));

  try {
    const foundShorts = await findCompanionShorts('abyss-fieldnotes', 'D004', {baseDataRoot: dir});
    assert.equal(foundShorts.length, 2);
    assert.ok(foundShorts.some(s => s.path.includes('companion-shorts/hook-01.mp4')));
    assert.ok(foundShorts.some(s => s.path.includes('D004-short1/delivery/D004-short1.mp4')));

    if (!fs.existsSync(localFfmpeg)) return;
    const srcEpDir = path.join(dir, 'production', 'episodes', 'PP77', 'delivery');
    fs.mkdirSync(srcEpDir, {recursive: true});
    const srcMp4 = path.join(srcEpDir, 'pp77-horizontal.mp4');

    execFileSync(localFfmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
      '-t', '1.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-metadata:s:a:0', 'language=eng',
      srcMp4,
    ]);
    const origMtime = fs.statSync(srcMp4).mtimeMs;

    const probe = await probeMediaPreflight('production/episodes/PP77/delivery/pp77-horizontal.mp4', {baseDataRoot: dir, baseData});
    assert.equal(probe.faststart, false);
    assert.equal(probe.audioLang, 'eng');

    const fast = await ensureFaststartCopy('production/episodes/PP77/delivery/pp77-horizontal.mp4', {baseDataRoot: dir, baseData});
    assert.equal(fast.faststart, true);
    assert.equal(fast.audioLang, 'eng');
    assert.ok(fast.path.startsWith('data/publish-cache/'));
    assert.equal(fs.statSync(srcMp4).mtimeMs, origMtime);

    const reframed = await reframeVideoTo916({
      channel: 'abyss-fieldnotes',
      episode: 'PP77',
      mediaPath: 'production/episodes/PP77/delivery/pp77-horizontal.mp4',
      startSec: 0,
      durationSec: 1.0,
      mode: 'cinema-band',
    }, {baseDataRoot: dir, baseData});
    assert.equal(reframed.ok, true);
    assert.equal(reframed.mode, 'cinema-band');
    assert.equal(reframed.preflight.aspect, '9:16');
    assert.equal(reframed.preflight.faststart, true);
    assert.equal(reframed.audioLang, 'eng');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Dispatcher validates FB SCHEDULED VN->UTC window, routes all 4 AI Chrome adapters, enforces IG/pc-chrome/FB-Profile guards, and supports Meta Suite merge', async () => {
  const nowMs = Date.parse('2026-12-25T10:00:00+07:00');
  const okUnix = parseScheduledTimeVnToUnix('2026-12-25T10:30', nowMs);
  assert.equal(okUnix, Math.floor(Date.parse('2026-12-25T10:30:00+07:00') / 1000));
  // Too soon (< 10 min)
  assert.throws(() => parseScheduledTimeVnToUnix('2026-12-25T10:05', nowMs), err => err.code === 'scheduled_time_too_soon');
  // Too far (> 29 days)
  assert.throws(() => parseScheduledTimeVnToUnix('2027-02-01T10:00', nowMs), err => err.code === 'scheduled_time_too_far');

  // Adapter resolution covers all 4 headed adapters
  assert.equal(resolveAdapterForPlatform('facebook_reels').name, 'meta-suite');
  assert.equal(resolveAdapterForPlatform('instagram_reels', {isMetaBundle: true}).name, 'meta-suite');
  assert.equal(resolveAdapterForPlatform('facebook_profile_reels').name, 'fb-profile');
  assert.equal(resolveAdapterForPlatform('tiktok').name, 'tiktok-studio');
  assert.equal(resolveAdapterForPlatform('youtube').name, 'youtube-studio');

  const dir = makeTempDir();
  const baseData = path.join(dir, 'data');
  const chMeta = {slug: 'pip-and-plunk', id: 'pip-and-plunk', title: 'Pip & Plunk', yt: 'UCD_UdLU7Pl6BrkgiIbAApiw'};
  const chromeState = fakeChromeState({codexAutomation: 'draft_only'});

  try {
    // Explicitly add IG so we can test IG guards + Meta Suite 1-session bundle
    mutateChannelDestinations({
      channel: 'pip-and-plunk',
      action: 'upsert',
      destination: {id: 'ig-pip-and-plunk', platform: 'instagram_reels', label: '@pip.ig', chromeProfileId: 'pip-dedicated', defaultMode: 'chrome_ai'},
    }, {baseData, channelMeta: chMeta, chromeState});

    // 1) FB Page API rejects videoState="PUBLISHED" with 403
    await assert.rejects(
      () => executePublishBatch({
        channel: 'pip-and-plunk', episode: 'PPS42', requireMedia: false,
        items: [{destinationId: 'fb-pip-and-plunk', mode: 'api', videoState: 'PUBLISHED'}],
      }, {baseData, baseDataRoot: dir, channelMeta: chMeta, chromeState}),
      err => err.status === 403 && err.code === 'fb_publish_forbidden',
    );

    // 2) Facebook Personal Profile rejects API mode with 400
    await assert.rejects(
      () => executePublishBatch({
        channel: 'pip-and-plunk', episode: 'PPS42', requireMedia: false,
        items: [{destinationId: 'fbp-pip-and-plunk', mode: 'api'}],
      }, {baseData, baseDataRoot: dir, channelMeta: chMeta, chromeState}),
      err => err.status === 400 && err.code === 'unsupported_platform_mode',
    );

    // 3) IG Graph API without confirmDirectPublish === true MUST throw 403
    await assert.rejects(
      () => executePublishBatch({
        channel: 'pip-and-plunk', episode: 'PPS42', requireMedia: false,
        items: [{destinationId: 'ig-pip-and-plunk', mode: 'api'}],
      }, {baseData, baseDataRoot: dir, channelMeta: chMeta, chromeState}),
      err => err.status === 403 && err.code === 'ig_direct_publish_confirmation_required',
    );

    // 4) AI Chrome guards & CAPTCHA stop detector
    assert.throws(() => assertDedicatedDraftProfile('pip-and-plunk', 'pc-chrome-profile-33', {chromeState}), err => err.status === 403);
    assert.throws(() => assertDedicatedDraftProfile('pip-and-plunk', 'pip-dedicated', {chromeState: fakeChromeState({codexAutomation: 'off'})}), err => err.status === 403);
    assert.equal(detectPlatformChallenge('youtube', 'https://accounts.google.com/v3/signin', '').code, 'AUTH_OR_CAPTCHA_STOP');
    assert.equal(detectPlatformChallenge('facebook_profile_reels', 'https://www.facebook.com/checkpoint/1234', '').code, 'AUTH_OR_CAPTCHA_STOP');
    assert.equal(detectPlatformChallenge('tiktok', 'https://www.tiktok.com/tiktokstudio/upload', 'Drag the slider to fit the puzzle').code, 'AUTH_OR_CAPTCHA_STOP');

    // Dry-run executeChromeAiDraft routes fb-profile cleanly
    const dryFbp = await executeChromeAiDraft({
      channel: 'pip-and-plunk',
      destination: {id: 'fbp-pip', platform: 'facebook_profile_reels', chromeProfileId: 'pip-dedicated'},
      dryRun: true,
    }, {chromeState});
    assert.equal(dryFbp.adapter, 'fb-profile');
    assert.equal(dryFbp.headless, false);

    // 5) Meta Business Suite 1-session merge + FB Page API SCHEDULED mock
    let chromeCalls = 0;
    const batch = await executePublishBatch({
      channel: 'pip-and-plunk',
      episode: 'PPS42',
      requireMedia: false,
      dryRun: true,
      master: {title: 'Test Bundle', description: 'Desc', tags: 'physics,marbles', format: 'short'},
      items: [
        {destinationId: 'fb-pip-and-plunk', mode: 'chrome_ai'},
        {destinationId: 'ig-pip-and-plunk', mode: 'chrome_ai'},
        {destinationId: 'fbp-pip-and-plunk', mode: 'chrome_ai'},
      ],
    }, {
      baseData, baseDataRoot: dir, channelMeta: chMeta, chromeState,
      executeChromeAiDraft: async opts => {
        chromeCalls += 1;
        return {ok: true, status: 'draft_ready', adapter: resolveAdapterForPlatform(opts.destination.platform, {isMetaBundle: Boolean(opts.bundledDestinations?.length >= 2)}).name};
      },
    });
    assert.equal(batch.mergedMetaBundles.length, 1);
    assert.equal(chromeCalls, 2, 'FB+IG merge into 1 call + FB Profile = 2 calls total');

    // 6) FB Page API SCHEDULED passes validated Unix timestamp to startMetaReelsUpload
    let metaCall = null;
    const schedBatch = await executePublishBatch({
      channel: 'pip-and-plunk',
      episode: 'PPS42',
      requireMedia: false,
      dryRun: true,
      master: {title: 'Sched Reel', description: 'Desc', format: 'short'},
      items: [{destinationId: 'fb-pip-and-plunk', mode: 'api', videoState: 'SCHEDULED', scheduledTimeVn: '2026-12-25T12:00'}],
    }, {
      baseData, baseDataRoot: dir, channelMeta: chMeta, chromeState, nowMs,
      vaultStatus: {meta: {connected: true, pages: [{id: 'page_123', name: 'Pip Page', hasPageToken: true}]}},
      startMetaReelsUpload: async payload => {
        metaCall = payload;
        return {ok: true, done: true, videoId: 'fb_vid_1', note: 'Scheduled OK'};
      },
    });
    assert.equal(metaCall.videoState, 'SCHEDULED');
    assert.equal(metaCall.scheduledPublishTime, Math.floor(Date.parse('2026-12-25T12:00:00+07:00') / 1000));
    assert.equal(schedBatch.results[0].status, 'scheduled');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('Fleet publish_destination job serialization, CAS ingest, remote dispatch, and worker publish capability', async () => {
  assert.equal(isRemoteTargetNode('local', 'laptop-burst'), false);
  assert.equal(isRemoteTargetNode('laptop-burst', 'laptop-burst'), false);
  assert.equal(isRemoteTargetNode('pc-247-hub', 'laptop-burst'), true);
  assert.ok(detectCapabilities({}).includes('publish'));

  const dir = makeTempDir();
  const sampleMp4 = path.join(dir, 'clip.mp4');
  fs.writeFileSync(sampleMp4, Buffer.from('FAKE-MP4-CONTENT-FOR-FLEET-CAS', 'utf8'));
  const store = createCasStore({rootDir: path.join(dir, 'cas')});

  try {
    const spec = buildRemotePublishJobSpec({
      targetNodeId: 'pc-247-hub',
      channel: 'pip-and-plunk',
      episodeKey: 'PPS42',
      destination: {id: 'tt-pip', platform: 'tiktok', chromeProfileId: 'Pip-Dedicated', assignedNode: 'pc-247-hub'},
      item: {mode: 'chrome_ai', captionOverride: 'Hello'},
      master: {title: 'Test'},
      casSha256: 'a'.repeat(64),
      mediaFileName: 'clip.mp4',
      idempotencyKey: 'idem123',
    });
    assert.equal(spec.kind, 'publish_destination');
    assert.deepEqual(spec.capabilities, ['publish', 'node:pc-247-hub', 'chrome-profile:pip-dedicated']);
    assert.equal(spec.payload.cas_sha256, 'a'.repeat(64));

    // Verify YouTube Studio adapter refuses clicking #done-button if labeled "Publish" or if PRIVATE is not verified checked
    const makeMockYtPage = ({privateChecked, doneLabel}) => {
      let doneClicked = false;
      const loc = selector => ({
        first: () => ({
          count: async () => (selector.includes('input[type="file"]') ? 1 : 1),
          setInputFiles: async () => {},
          isVisible: async () => selector.includes('PRIVATE') || selector.includes('#done-button'),
          isEnabled: async () => true,
          click: async () => { if (selector.includes('#done-button')) doneClicked = true; },
          evaluate: async fn => fn({
            getAttribute: attr => (attr === 'aria-checked' ? String(privateChecked) : null),
            checked: privateChecked,
            hasAttribute: () => privateChecked,
          }),
          innerText: async () => doneLabel,
          getAttribute: async () => doneLabel,
        }),
      });
      return {
        page: {
          locator: loc,
          waitForTimeout: async () => {},
          url: () => 'https://studio.youtube.com/channel/UC123/videos/upload',
          keyboard: {press: async () => {}, insertText: async () => {}},
        },
        wasDoneClicked: () => doneClicked,
      };
    };
    const mockCtx = {
      channel: 'pip-and-plunk',
      profileId: 'pip-dedicated',
      handoffUrl: 'http://127.0.0.1:4320/control-room#chrome',
      assertSafeSession: async () => {},
      captureScreenshot: async () => null,
    };

    // Publish button label MUST NEVER be clicked -> falls through cleanly to needs_human
    const pubCase = makeMockYtPage({privateChecked: true, doneLabel: 'Publish'});
    const pubOut = await runYouTubeStudioDraftAdapter(pubCase.page, mockCtx, {mediaAbsPath: sampleMp4});
    assert.equal(pubCase.wasDoneClicked(), false, 'YouTube adapter MUST NEVER click a Publish button');
    assert.equal(pubOut.status, 'needs_human');

    // Unchecked PRIVATE radio MUST NOT click Save -> falls through to needs_human
    const unchkCase = makeMockYtPage({privateChecked: false, doneLabel: 'Save'});
    const unchkOut = await runYouTubeStudioDraftAdapter(unchkCase.page, mockCtx, {mediaAbsPath: sampleMp4});
    assert.equal(unchkCase.wasDoneClicked(), false, 'YouTube adapter MUST verify PRIVATE is checked before Save');
    assert.equal(unchkOut.status, 'needs_human');

    // Verified PRIVATE + Save button -> clicks Save cleanly -> draft_ready
    const okCase = makeMockYtPage({privateChecked: true, doneLabel: 'Save'});
    const okOut = await runYouTubeStudioDraftAdapter(okCase.page, mockCtx, {mediaAbsPath: sampleMp4});
    assert.equal(okCase.wasDoneClicked(), true);
    assert.equal(okOut.status, 'draft_ready');

    let enqueuedSpec = null;
    const dispatched = await dispatchRemotePublishJob({
      targetNodeId: 'pc-247-hub',
      channel: 'pip-and-plunk',
      episodeKey: 'PPS42',
      destination: {id: 'tt-pip', platform: 'tiktok', chromeProfileId: 'pip-dedicated', assignedNode: 'pc-247-hub'},
      item: {mode: 'chrome_ai'},
      master: {title: 'Test'},
      mediaAbsPath: sampleMp4,
      idempotencyKey: 'idem123',
      dryRun: true,
    }, {
      casStore: store,
      fleetHub: {
        overview: async () => ({nodes: [{node_id: 'pc-247-hub', online: true, endpoint_url: 'http://100.64.0.2:4320'}]}),
        enqueueJob: async jobSpec => { enqueuedSpec = jobSpec; return {ok: true, job: {job_id: 'job-fleet-99'}}; },
      },
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.remote, true);
    assert.equal(dispatched.jobId, 'job-fleet-99');
    assert.match(dispatched.casSha256, /^[a-f0-9]{64}$/);
    assert.equal(enqueuedSpec.kind, 'publish_destination');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('youtube_draft_upload.py honors HTTP 308 Range offset and recovers from transient 503 with exponential backoff', () => {
  const dir = makeTempDir();
  const sampleFile = path.join(dir, 'sample12.mp4');
  fs.writeFileSync(sampleFile, Buffer.from('ABCDEFGHIJKL', 'ascii'));
  try {
    const pyOut = execFileSync(resolvePythonExe(), ['-X', 'utf8', '-c', `
import io, json, sys
from urllib.error import HTTPError
sys.path.insert(0, r'${path.join(studioRoot, 'scripts')}')
import youtube_draft_upload as ydu

assert ydu.parse_range_offset('bytes=0-1023') == 1024
assert ydu.parse_range_offset(None) is None

received = bytearray()
sleeps = []
step = {'n': 0}

class FakeResp:
    def __init__(self, status, body, headers=None):
        self.status = status
        self._body = body
        self.headers = headers or {}
    def read(self): return self._body
    def __enter__(self): return self
    def __exit__(self, *a): return False

def fake_opener(req, timeout=30):
    cr = req.get_header('Content-range') or req.get_header('Content-Range') or ''
    step['n'] += 1
    if cr == 'bytes */12':
        raise HTTPError(req.full_url, 308, 'Resume Incomplete', {'Range': 'bytes=0-7'}, io.BytesIO(b''))
    data = req.data or b''
    if step['n'] == 1:
        received.extend(data[:4])
        raise HTTPError(req.full_url, 308, 'Resume Incomplete', {'Range': 'bytes=0-3'}, io.BytesIO(b''))
    if step['n'] == 2:
        assert cr == 'bytes 4-11/12'
        received.extend(data[:4])
        raise HTTPError(req.full_url, 503, 'Service Unavailable', {'Retry-After': '1'}, io.BytesIO(b''))
    assert cr == 'bytes 8-11/12'
    received.extend(data)
    return FakeResp(200, json.dumps({'id': 'yt_ok_12345'}).encode('utf-8'))

res = ydu.upload_video_chunks('https://upload.example/session', r'${sampleFile}', 12, chunk_bytes=8, opener=fake_opener, sleep_fn=lambda s: sleeps.append(s))
print(json.dumps({'id': res['id'], 'assembled': received.decode('ascii'), 'sleeps': sleeps}))
`], {encoding: 'utf8'});

    const parsed = JSON.parse(pyOut.trim().split('\n').at(-1));
    assert.equal(parsed.id, 'yt_ok_12345');
    assert.equal(parsed.assembled, 'ABCDEFGHIJKL');
    assert.ok(parsed.sleeps.length >= 1);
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

test('native-server exposes extended /api/publish/workspace, /api/publish/vault/*, and /api/publish/calendar-dots', async () => {
  const dir = makeTempDir();
  const vaultDir = path.join(dir, 'vault-test');
  const ppDel = path.join(dir, 'production', 'episodes', 'PPS88', 'delivery');
  fs.mkdirSync(ppDel, {recursive: true});
  fs.writeFileSync(path.join(ppDel, 'PPS88-demo.mp4'), Buffer.alloc(16384, 5));
  fs.writeFileSync(path.join(ppDel, 'title-en.txt'), 'PPS88 Spinning Rings #Shorts');
  fs.writeFileSync(path.join(ppDel, 'description-en.txt'), 'Physics loop demo.');

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: {
      ...process.env,
      ABYSS_DATA_DIR: dir,
      ABYSS_SOCIAL_VAULT_DIR: vaultDir,
      NATIVE_STUDIO_PORT: String(port),
      ABYSS_DISABLE_AUTO_MUSE: '1',
    },
    windowsHide: true,
    stdio: 'ignore',
  });

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/publish/workspace?channel=pip-and-plunk&sync=1`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'native-server /api/publish/workspace should respond');

    const ws = await (await fetch(`${base}/api/publish/workspace?channel=pip-and-plunk&sync=1`)).json();
    assert.equal(ws.ok, true);
    assert.equal(ws.selectedEpisode, 'PPS88');
    assert.ok(Array.isArray(ws.companionShorts));
    assert.ok(['cinema-band', 'blur-bg', 'center-crop'].includes(ws.recommendedReframeMode));
    assert.equal(typeof ws.staggerHint, 'string');
    assert.ok(ws.vault && typeof ws.vault === 'object');
    assert.ok(Array.isArray(ws.fleetNodes) && ws.fleetNodes.length >= 1);
    assert.equal(ws.destinations.some(d => d.platform === 'instagram_reels'), false, 'IG hidden by default');
    assert.equal(ws.destinations.some(d => d.platform === 'facebook_profile_reels'), true);

    // GET /api/publish/vault/status
    const vSt = await (await fetch(`${base}/api/publish/vault/status`)).json();
    assert.equal(vSt.ok, true);
    assert.equal(vSt.meta.connected, false);
    assert.equal(vSt.tiktok.configured, false);

    // POST /api/publish/vault/tiktok-config + tiktok-auth-url
    const cfgRes = await fetch(`${base}/api/publish/vault/tiktok-config`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({clientKey: 'tt_key_demo', clientSecret: 'tt_sec_demo'}),
    });
    assert.equal(cfgRes.status, 200);
    const authUrlRes = await fetch(`${base}/api/publish/vault/tiktok-auth-url`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({}),
    });
    assert.equal(authUrlRes.status, 200);
    const authDoc = await authUrlRes.json();
    assert.match(authDoc.authUrl, /tiktok\.com/);

    // GET /api/publish/calendar-dots
    const dotsRes = await fetch(`${base}/api/publish/calendar-dots`);
    assert.equal(dotsRes.status, 200);
    const dotsDoc = await dotsRes.json();
    assert.equal(dotsDoc.ok, true);
    assert.equal(typeof dotsDoc.byChannel, 'object');

    // Mark ledger & verify reflected in calendar-dots
    const markRes = await fetch(`${base}/api/publish/ledger/mark`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
      body: JSON.stringify({
        channel: 'pip-and-plunk',
        episodeKey: 'PPS88',
        destinationId: 'tt-pip-and-plunk',
        status: 'published',
        metrics: {hold3s: 72, apvPct: 91, sharesRate: 1.5},
      }),
    });
    assert.equal(markRes.status, 200);
    assert.equal((await markRes.json()).entry.health, 'green');
  } finally {
    proc.kill();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
