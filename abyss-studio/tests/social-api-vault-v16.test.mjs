import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {
  getVaultStatus,
  saveTikTokConfig,
  createTikTokAuthUrl,
  disconnectAccount,
  getMetaPageTokenHint,
  startMetaReelsUpload,
  startTikTokUpload,
} from '../lib/publishing/social-vault.js';
import {inspectMp4Faststart} from '../lib/publishing/media-preflight.js';
import {resolvePythonExe} from '../scripts/fleet-worker.mjs';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(studioRoot, 'scripts');
const localFfmpeg = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffmpeg.exe');
const localFfprobe = path.join(studioRoot, 'tools/ffmpeg-nvenc/ffprobe.exe');

function makeTempDir(prefix = 'abyss-social-vault-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Windows DPAPI Social Vault encrypts Meta & TikTok secrets, uses hex PKCE, and atomically rotates TikTok refresh_token', async () => {
  const vaultDir = makeTempDir('abyss-vault-dpapi-');
  const env = {ABYSS_SOCIAL_VAULT_DIR: vaultDir};

  try {
    // 1) Empty vault via Node bridge
    const initial = await getVaultStatus({env});
    assert.equal(initial.ok, true);
    assert.equal(initial.meta.connected, false);
    assert.equal(initial.tiktok.configured, false);
    assert.equal(initial.tiktok.connected, false);

    // 2) TikTok config + auth URL via Node bridge
    const cfg = await saveTikTokConfig({
      clientKey: 'tt_client_key_demo',
      clientSecret: 'tt_client_secret_super_secret',
      redirectUri: 'http://127.0.0.1:4320/api/publish/vault/tiktok-callback',
    }, {env});
    assert.equal(cfg.ok, true);
    assert.equal(cfg.configured, true);

    // Ensure plaintext client_secret is NEVER present on disk
    const appBinRaw = fs.readFileSync(path.join(vaultDir, 'tiktok', 'app.bin'));
    assert.equal(appBinRaw.includes(Buffer.from('tt_client_secret_super_secret')), false, 'DPAPI blob must not contain plaintext secret');

    const auth = await createTikTokAuthUrl({}, {env});
    assert.equal(auth.ok, true);
    const parsedAuth = new URL(auth.authUrl);
    assert.equal(parsedAuth.origin, 'https://www.tiktok.com');
    assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256');
    // TikTok Desktop PKCE requires 64-char lowercase HEX SHA-256 (not base64url)
    assert.match(parsedAuth.searchParams.get('code_challenge') || '', /^[0-9a-f]{64}$/);

    // 3) Full mocked Meta connect (60d exchange + /me/accounts + IG discovery) & TikTok complete + refresh rotation
    const pyResult = execFileSync(resolvePythonExe(), ['-X', 'utf8', '-c', `
import json, os, sys, time
os.environ['ABYSS_SOCIAL_VAULT_DIR'] = r'${vaultDir}'
sys.path.insert(0, r'${scriptsDir}')
import social_vault as sv

class FakeResp:
    def __init__(self, obj, status=200):
        self.status = status
        self._raw = json.dumps(obj).encode('utf-8')
    def read(self): return self._raw
    def __enter__(self): return self
    def __exit__(self, *a): return False

def meta_opener(req, timeout=25):
    u = req.full_url
    if 'fb_exchange_token' in u:
        return FakeResp({'access_token': 'LONG_USER_TOK_60D', 'expires_in': 5184000})
    if '/me?' in u:
        return FakeResp({'id': 'u_via_1', 'name': 'Abyss Via Owner'})
    if '/me/accounts' in u:
        return FakeResp({
            'data': [
                {
                    'id': 'page_101',
                    'name': 'Pip & Plunk Page',
                    'category': 'Entertainment',
                    'access_token': 'PAGE_SECRET_TOKEN_101',
                    'instagram_business_account': {'id': 'ig_1784001', 'username': 'pipandplunk.ig'},
                },
                {
                    'id': 'page_202',
                    'name': 'Abyss Fieldnotes Page',
                    'category': 'Science',
                    'access_token': 'PAGE_SECRET_TOKEN_202',
                },
            ]
        })
    raise AssertionError('Unexpected Meta URL: ' + u)

mres = sv.meta_connect({
    'appId': '123456789',
    'appSecret': 'META_APP_SECRET_XYZ',
    'userAccessToken': 'SHORT_VIA_TOKEN',
}, opener=meta_opener)

assert mres['ok'] is True
assert mres['tokenType'] == 'long'
assert len(mres['pages']) == 2
assert len(mres['instagramAccounts']) == 1
assert mres['instagramAccounts'][0]['id'] == 'ig_1784001'

# Verify DPAPI token lookup by both Page ID and linked IG Business ID
tok_fb = sv.meta_token({'accountId': 'page_101', 'platform': 'facebook_reels'})
assert tok_fb['accessToken'] == 'PAGE_SECRET_TOKEN_101'
tok_ig = sv.meta_token({'accountId': 'ig_1784001', 'platform': 'instagram_reels'})
assert tok_ig['accessToken'] == 'PAGE_SECRET_TOKEN_101'
assert tok_ig['instagramBusinessId'] == 'ig_1784001'

# Verify TikTok PKCE exchange + atomic refresh_token rotation
pending = sv.load_secret_bin('tiktok/pending_auth.bin')
state = pending['state']
refresh_calls = []

def tt_opener(req, timeout=25):
    u = req.full_url
    body = (req.data or b'').decode('utf-8') if req.data else ''
    if '/v2/oauth/token/' in u and 'grant_type=authorization_code' in body:
        assert 'code_verifier=' + pending['codeVerifier'] in body
        return FakeResp({
            'open_id': 'tt_open_999',
            'access_token': 'TT_ACCESS_V1',
            'refresh_token': 'TT_REFRESH_V1',
            'expires_in': 120,  # < 5 minutes left -> next tiktok_token() must auto-refresh!
            'refresh_expires_in': 31536000,
            'scope': 'user.info.basic,video.upload,video.publish',
        })
    if '/v2/user/info/' in u:
        return FakeResp({'data': {'user': {'open_id': 'tt_open_999', 'display_name': 'Pip TikTok', 'username': 'pip.tt'}}})
    if '/v2/oauth/token/' in u and 'grant_type=refresh_token' in body:
        refresh_calls.append(body)
        if 'TT_REFRESH_V1' in body:
            return FakeResp({
                'open_id': 'tt_open_999',
                'access_token': 'TT_ACCESS_V2',
                'refresh_token': 'TT_REFRESH_V2_ROTATED',
                'expires_in': 86400,
                'refresh_expires_in': 31536000,
            })
        if 'TT_REFRESH_V2_ROTATED' in body:
            return FakeResp({
                'open_id': 'tt_open_999',
                'access_token': 'TT_ACCESS_V3',
                'refresh_token': 'TT_REFRESH_V3_ROTATED',
                'expires_in': 86400,
                'refresh_expires_in': 31536000,
            })
    raise AssertionError('Unexpected TikTok URL/body: ' + u + ' ' + body)

cres = sv.tiktok_complete({
    'callbackUrlOrCode': f'http://127.0.0.1:4320/api/publish/vault/tiktok-callback?code=AUTH_CODE_123&state={state}',
}, opener=tt_opener)
assert cres['ok'] is True
assert cres['account']['openId'] == 'tt_open_999'

# First tiktok_token() sees <5 min left -> refreshes V1 -> V2 and persists TT_REFRESH_V2_ROTATED atomically
t2 = sv.tiktok_token({'openId': 'tt_open_999'}, opener=tt_opener)
assert t2['refreshed'] is True
assert t2['accessToken'] == 'TT_ACCESS_V2'

# Forced second refresh MUST send TT_REFRESH_V2_ROTATED (proving rotated refresh_token was persisted!)
t3 = sv.tiktok_token({'openId': 'tt_open_999', 'forceRefresh': True}, opener=tt_opener)
assert t3['refreshed'] is True
assert t3['accessToken'] == 'TT_ACCESS_V3'
assert len(refresh_calls) == 2

print(json.dumps({'ok': True}))
`], {encoding: 'utf8'});
    assert.equal(JSON.parse(pyResult.trim()).ok, true);

    // 4) Verify disk files contain ZERO plaintext tokens & Node getVaultStatus / getMetaPageTokenHint never leak secrets
    const pagesDisk = fs.readFileSync(path.join(vaultDir, 'meta', 'pages.json'), 'utf8');
    assert.equal(pagesDisk.includes('PAGE_SECRET_TOKEN_101'), false, 'pages.json must never store plaintext Page token');
    const ttAccDisk = fs.readFileSync(path.join(vaultDir, 'tiktok', 'accounts', 'tt_open_999.json'), 'utf8');
    assert.equal(ttAccDisk.includes('TT_ACCESS_V3'), false);
    assert.equal(ttAccDisk.includes('TT_REFRESH_V3_ROTATED'), false);

    const status = await getVaultStatus({env});
    const statusText = JSON.stringify(status);
    assert.equal(status.meta.connected, true);
    assert.equal(status.meta.pages.length, 2);
    assert.equal(status.meta.instagramAccounts.length, 1);
    assert.equal(status.tiktok.connected, true);
    assert.equal(status.tiktok.accounts[0].openId, 'tt_open_999');
    assert.equal(statusText.includes('PAGE_SECRET_TOKEN_101'), false);
    assert.equal(statusText.includes('TT_ACCESS_V3'), false);
    assert.equal(statusText.includes('META_APP_SECRET_XYZ'), false);

    const hint = await getMetaPageTokenHint('page_101', {env});
    assert.equal(hint.connected, true);
    assert.equal(hint.pageName, 'Pip & Plunk Page');
    assert.equal(hint.instagramBusiness.id, 'ig_1784001');
    assert.equal('accessToken' in hint, false);

    // 5) Disconnect single Page and TikTok account cleanly
    const afterDiscMeta = await disconnectAccount({provider: 'meta', accountId: 'page_202'}, {env});
    assert.equal(afterDiscMeta.status.meta.pages.length, 1);
    const afterDiscTt = await disconnectAccount({provider: 'tiktok', accountId: 'tt_open_999'}, {env});
    assert.equal(afterDiscTt.status.tiktok.connected, false);
  } finally {
    fs.rmSync(vaultDir, {recursive: true, force: true});
  }
});

test('Meta Reels uploader enforces FB DRAFT/SCHEDULED bounds, hard-rejects PUBLISHED, and hard-blocks IG without confirmDirectPublish', async () => {
  const dir = makeTempDir('abyss-meta-upload-');
  const sampleMp4 = path.join(dir, 'reel.mp4');
  fs.writeFileSync(sampleMp4, Buffer.alloc(4096, 7));

  try {
    // 1) Node wrapper hard-rejects FB PUBLISHED with 403
    await assert.rejects(
      () => startMetaReelsUpload({platform: 'facebook_reels', videoPath: sampleMp4, videoState: 'PUBLISHED', dryRun: true}),
      err => err.status === 403 && err.code === 'fb_published_forbidden',
    );

    // 2) Node wrapper hard-rejects IG without confirmDirectPublish === true with 403
    await assert.rejects(
      () => startMetaReelsUpload({platform: 'instagram_reels', videoPath: sampleMp4, dryRun: true}),
      err => err.status === 403 && err.code === 'ig_direct_publish_confirmation_required',
    );

    // 3) Dry-run FB DRAFT & SCHEDULED succeed via Node bridge
    const fbDraft = await startMetaReelsUpload({
      platform: 'facebook_reels',
      accountId: 'page_101',
      videoPath: sampleMp4,
      caption: 'Curiosity hook #science',
      videoState: 'DRAFT',
      dryRun: true,
    });
    assert.equal(fbDraft.ok, true);
    assert.equal(fbDraft.videoState, 'DRAFT');
    assert.match(fbDraft.devModeNote, /Development Mode/i);

    const validSched = Math.floor(Date.now() / 1000) + 3600;
    const fbSched = await startMetaReelsUpload({
      platform: 'facebook_reels',
      accountId: 'page_101',
      videoPath: sampleMp4,
      caption: 'Scheduled Reel',
      videoState: 'SCHEDULED',
      scheduledPublishTime: validSched,
      dryRun: true,
    });
    assert.equal(fbSched.ok, true);
    assert.equal(fbSched.videoState, 'SCHEDULED');
    assert.equal(fbSched.scheduledPublishTime, validSched);

    // 4) IG dry-run WITH explicit confirmDirectPublish: true succeeds
    const igDry = await startMetaReelsUpload({
      platform: 'instagram_reels',
      accountId: 'ig_1784001',
      videoPath: sampleMp4,
      caption: 'IG Confirmed',
      confirmDirectPublish: true,
      dryRun: true,
    });
    assert.equal(igDry.ok, true);
    assert.equal(igDry.confirmDirectPublish, true);

    // 5) Python unit checks: schedule bounds (<10m, >29d), PUBLISHED hard-block, IG hard-block, & mocked rupload binary flows
    const pyOut = execFileSync(resolvePythonExe(), ['-X', 'utf8', '-c', `
import json, sys
sys.path.insert(0, r'${scriptsDir}')
import meta_reels_upload as mru

now = 1_750_000_000

# Reject PUBLISHED
try:
    mru.validate_fb_video_state('PUBLISHED', now_ts=now)
    raise AssertionError('PUBLISHED should fail')
except mru.MetaUploadError as e:
    assert e.code == 'fb_published_forbidden'

# Reject < 10 minutes
try:
    mru.validate_fb_video_state('SCHEDULED', now + 120, now_ts=now)
    raise AssertionError('<10m should fail')
except mru.MetaUploadError as e:
    assert e.code == 'schedule_time_out_of_range'

# Reject > 29 days
try:
    mru.validate_fb_video_state('SCHEDULED', now + 30 * 86400, now_ts=now)
    raise AssertionError('>29d should fail')
except mru.MetaUploadError as e:
    assert e.code == 'schedule_time_out_of_range'

# Reject IG without confirmDirectPublish=True
try:
    mru.upload_instagram_reel({'videoPath': r'${sampleMp4}', 'confirmDirectPublish': False})
    raise AssertionError('IG without confirm should fail')
except mru.MetaUploadError as e:
    assert e.code == 'ig_direct_publish_confirmation_required'

class FakeResp:
    def __init__(self, obj, status=200):
        self.status = status
        self._raw = json.dumps(obj).encode('utf-8')
    def read(self): return self._raw
    def __enter__(self): return self
    def __exit__(self, *a): return False

calls = []
ig_polls = {'n': 0}

def fake_opener(req, timeout=60):
    u = req.full_url
    calls.append((req.get_method(), u, dict(req.header_items())))
    if '/page_101/video_reels' in u:
        body = (req.data or b'').decode('utf-8')
        if 'upload_phase=start' in body:
            return FakeResp({'video_id': 'fb_vid_777', 'upload_url': 'https://rupload.facebook.com/video-upload/v21.0/fb_vid_777'})
        if 'upload_phase=finish' in body:
            assert 'video_state=DRAFT' in body
            return FakeResp({'success': True})
    if 'rupload.facebook.com/video-upload' in u:
        assert req.get_header('Authorization') == 'OAuth PAGE_TOK_MOCK'
        assert req.get_header('Offset') == '0'
        assert req.get_header('File_size') == '4096'
        assert len(req.data) == 4096
        return FakeResp({'success': True})
    if '/ig_1784001/media?' in u or u.endswith('/ig_1784001/media'):
        body = (req.data or b'').decode('utf-8')
        assert 'upload_type=resumable' in body
        assert 'media_type=REELS' in body
        return FakeResp({'id': 'ig_cont_888', 'uri': 'https://rupload.facebook.com/ig-api-upload/v21.0/ig_cont_888'})
    if 'rupload.facebook.com/ig-api-upload' in u:
        assert len(req.data) == 4096
        return FakeResp({'success': True})
    if '/ig_cont_888?' in u:
        ig_polls['n'] += 1
        return FakeResp({'status_code': 'IN_PROGRESS' if ig_polls['n'] == 1 else 'FINISHED'})
    if '/ig_1784001/media_publish' in u:
        return FakeResp({'id': 'ig_media_999'})
    raise AssertionError('Unexpected Meta call: ' + u)

tok_fn = lambda req: {'pageId': 'page_101', 'pageName': 'Pip Page', 'instagramBusinessId': 'ig_1784001', 'accessToken': 'PAGE_TOK_MOCK', 'graphVersion': 'v21.0'}

fb_res = mru.upload_facebook_reel({'accountId': 'page_101', 'videoPath': r'${sampleMp4}', 'caption': 'Draft caption', 'videoState': 'DRAFT'}, opener=fake_opener, token_fn=tok_fn)
assert fb_res['ok'] is True and fb_res['videoId'] == 'fb_vid_777' and fb_res['videoState'] == 'DRAFT'

ig_res = mru.upload_instagram_reel({'accountId': 'ig_1784001', 'videoPath': r'${sampleMp4}', 'caption': 'IG cap', 'confirmDirectPublish': True}, opener=fake_opener, token_fn=tok_fn, sleep_fn=lambda s: None)
assert ig_res['ok'] is True and ig_res['mediaId'] == 'ig_media_999' and ig_polls['n'] == 2

print(json.dumps({'ok': True, 'calls': len(calls)}))
`], {encoding: 'utf8'});
    const lastLine = pyOut.trim().split('\n').at(-1);
    assert.equal(JSON.parse(lastLine).ok, true);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('TikTok v2 uploader computes exact floor chunking (<5MB, 12MB, 65MB, 130MB), locks SELF_ONLY, and runs mocked upload', async () => {
  const dir = makeTempDir('abyss-tt-upload-');
  const sampleMp4 = path.join(dir, 'clip.mp4');
  fs.writeFileSync(sampleMp4, Buffer.alloc(10240, 3));

  try {
    // 1) Node wrapper hard-rejects PUBLIC_TO_EVERYONE with 403
    await assert.rejects(
      () => startTikTokUpload({videoPath: sampleMp4, mode: 'self_only', privacyLevel: 'PUBLIC_TO_EVERYONE', dryRun: true}),
      err => err.status === 403 && err.code === 'tiktok_public_forbidden',
    );

    // 2) Dry-run inbox_draft & self_only succeed via Node bridge
    const inboxDry = await startTikTokUpload({videoPath: sampleMp4, caption: 'SEO hook #physics', mode: 'inbox_draft', dryRun: true});
    assert.equal(inboxDry.ok, true);
    assert.equal(inboxDry.mode, 'inbox_draft');
    assert.equal(inboxDry.chunkPlan.total_chunk_count, 1);
    assert.equal(inboxDry.chunkPlan.chunk_size, 10240);

    const selfDry = await startTikTokUpload({videoPath: sampleMp4, caption: 'Private test', mode: 'self_only', dryRun: true});
    assert.equal(selfDry.ok, true);
    assert.equal(selfDry.visibility, 'SELF_ONLY');

    // 3) Exhaustive chunking math + mocked creator_info -> init -> PUT chunks (206/201) -> status/fetch
    const pyOut = execFileSync(resolvePythonExe(), ['-X', 'utf8', '-c', `
import json, sys
sys.path.insert(0, r'${scriptsDir}')
import tiktok_upload as tu

# Edge case 1: < 5MB -> single chunk, chunk_size == video_size
c_small = tu.compute_tiktok_chunks(2_500_000)
assert c_small['chunk_size'] == 2_500_000
assert c_small['total_chunk_count'] == 1
assert c_small['ranges'] == [(0, 2_499_999)]

# Edge case 2: 12MB with default 10MB chunk -> floor(12/10) == 1 chunk absorbing 2MB tail (12MB <= 128MB)
c_12 = tu.compute_tiktok_chunks(12_000_000, 10_000_000)
assert c_12['total_chunk_count'] == 1
assert c_12['chunk_size'] == 10_000_000
assert c_12['ranges'] == [(0, 11_999_999)]

# Edge case 3: 65MB with 64MB chunk -> floor(65/64) == 1 chunk (65MB <= 128MB)
c_65 = tu.compute_tiktok_chunks(65_000_000, 64_000_000)
assert c_65['total_chunk_count'] == 1
assert c_65['chunk_size'] == 64_000_000
assert c_65['ranges'] == [(0, 64_999_999)]

# Edge case 4: 130MB with 64MB chunk -> floor(130/64) == 2 chunks: [0..63,999,999] (64MB) + [64,000,000..129,999,999] (66MB <= 128MB)
c_130 = tu.compute_tiktok_chunks(130_000_000, 64_000_000)
assert c_130['total_chunk_count'] == 2
assert c_130['ranges'] == [(0, 63_999_999), (64_000_000, 129_999_999)]
assert (c_130['ranges'][-1][1] - c_130['ranges'][-1][0] + 1) == 66_000_000 <= 128_000_000

# Edge case 5: 130MB with 10MB chunk -> 13 exact chunks
c_130_10 = tu.compute_tiktok_chunks(130_000_000, 10_000_000)
assert c_130_10['total_chunk_count'] == 13
assert c_130_10['ranges'][0] == (0, 9_999_999)
assert c_130_10['ranges'][-1] == (120_000_000, 129_999_999)

# Reject non-SELF_ONLY privacy in Python directly
try:
    tu.validate_tiktok_mode_and_privacy({'mode': 'self_only', 'privacy_level': 'PUBLIC_TO_EVERYONE'})
    raise AssertionError('PUBLIC_TO_EVERYONE should fail')
except tu.TikTokUploadError as e:
    assert e.code == 'tiktok_public_forbidden'

# Mock full self_only upload flow
class FakeResp:
    def __init__(self, obj=None, status=200):
        self.status = status
        self._raw = json.dumps(obj).encode('utf-8') if obj is not None else b''
    def read(self): return self._raw
    def __enter__(self): return self
    def __exit__(self, *a): return False

seen = []
def fake_opener(req, timeout=30):
    u = req.full_url
    seen.append(u)
    if 'creator_info/query' in u:
        return FakeResp({'data': {'creator_username': 'pip.tt', 'privacy_level_options': ['SELF_ONLY']}, 'error': {'code': 'ok'}})
    if 'publish/video/init' in u:
        body = json.loads(req.data.decode('utf-8'))
        assert body['post_info']['privacy_level'] == 'SELF_ONLY'
        assert body['source_info']['source'] == 'FILE_UPLOAD'
        return FakeResp({'data': {'publish_id': 'v_pub_555', 'upload_url': 'https://open-upload.tiktokapis.com/video/?id=555'}, 'error': {'code': 'ok'}})
    if 'open-upload.tiktokapis.com' in u:
        assert req.get_header('Content-range') == 'bytes 0-10239/10240'
        return FakeResp(None, status=201)
    if 'status/fetch' in u:
        return FakeResp({'data': {'status': 'PUBLISH_COMPLETE'}, 'error': {'code': 'ok'}})
    raise AssertionError('Unexpected TikTok call: ' + u)

tok_fn = lambda req: {'openId': 'tt_open_999', 'accessToken': 'TT_MOCK_TOK'}
res = tu.run_upload({'openId': 'tt_open_999', 'videoPath': r'${sampleMp4}', 'caption': 'Test #physics', 'mode': 'self_only'}, opener=fake_opener, token_fn=tok_fn, sleep_fn=lambda s: None)
assert res['ok'] is True and res['publishId'] == 'v_pub_555' and res['visibility'] == 'SELF_ONLY'
assert any('creator_info/query' in u for u in seen)

print(json.dumps({'ok': True}))
`], {encoding: 'utf8'});
    const lastLine = pyOut.trim().split('\n').at(-1);
    assert.equal(JSON.parse(lastLine).ok, true);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('content_multiplier.py cinema-band produces 1080x1920 faststart Rec.709 AAC 48kHz with preserved audio language & dark #060A10 canvas', () => {
  if (!fs.existsSync(localFfmpeg) || !fs.existsSync(localFfprobe)) return;
  const dir = makeTempDir('abyss-cinema-band-');
  const srcMp4 = path.join(dir, 'map-16x9.mp4');
  const outMp4 = path.join(dir, 'cinema-band-9x16.mp4');

  try {
    // Generate bright 16:9 test video (so top dark #060A10 bar is distinguishable from active band) with audio language 'eng'
    execFileSync(localFfmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0xE0F0FF:s=640x360:r=24:d=1.0',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
      '-t', '1.0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-metadata:s:a:0', 'language=eng',
      srcMp4,
    ]);

    const res = JSON.parse(execFileSync(resolvePythonExe(), [
      '-X', 'utf8', path.join(scriptsDir, 'content_multiplier.py'),
      'extract-short', srcMp4,
      '--start', '0', '--duration', '0.9',
      '--out', outMp4,
      '--mode', 'cinema-band',
      '--width', '1080', '--height', '1920',
    ], {encoding: 'utf8'}).trim());

    assert.equal(res.ok, true);
    assert.equal(res.mode, 'cinema-band');
    assert.equal(res.resolution, '1080x1920');
    assert.equal(res.audio_lang, 'eng');
    assert.equal(res.fb_reels_over_88s, false);
    assert.equal(inspectMp4Faststart(outMp4), true, 'cinema-band output MUST have moov before mdat (faststart)');

    const probe = JSON.parse(execFileSync(localFfprobe, [
      '-v', 'error', '-print_format', 'json', '-show_streams', outMp4,
    ], {encoding: 'utf8'}));
    const vStream = probe.streams.find(s => s.codec_type === 'video');
    const aStream = probe.streams.find(s => s.codec_type === 'audio');
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.codec_name, 'h264');
    assert.equal(vStream.pix_fmt, 'yuv420p');
    assert.equal(vStream.color_primaries, 'bt709');
    assert.equal(aStream.codec_name, 'aac');
    assert.equal(String(aStream.sample_rate), '48000');
    assert.equal(String(aStream.tags?.language || '').toLowerCase(), 'eng', 'Audio language tag must be preserved (not und)');

    // Verify top canvas (y=80) is dark #060A10 while center cinema band (y=600, inside y:280..940) is bright 16:9 content
    const rawTop = execFileSync(localFfmpeg, [
      '-v', 'error', '-i', outMp4, '-vframes', '1', '-vf', 'format=rgb24,crop=1:1:540:80', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]);
    const rawBand = execFileSync(localFfmpeg, [
      '-v', 'error', '-i', outMp4, '-vframes', '1', '-vf', 'format=rgb24,crop=1:1:540:600', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]);
    const rawBottom = execFileSync(localFfmpeg, [
      '-v', 'error', '-i', outMp4, '-vframes', '1', '-vf', 'format=rgb24,crop=1:1:540:1400', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ]);
    assert.ok(rawTop[0] < 25 && rawTop[1] < 25 && rawTop[2] < 35, `Expected dark #060A10 top bar, got RGB(${rawTop[0]},${rawTop[1]},${rawTop[2]})`);
    assert.ok(rawBand[0] > 180 && rawBand[1] > 180 && rawBand[2] > 180, `Expected bright 16:9 content inside y:280..940, got RGB(${rawBand[0]},${rawBand[1]},${rawBand[2]})`);
    assert.ok(rawBottom[0] < 25 && rawBottom[1] < 25 && rawBottom[2] < 35, `Expected dark #060A10 bottom backdrop, got RGB(${rawBottom[0]},${rawBottom[1]},${rawBottom[2]})`);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('sync-release-tree.py includes social_vault.py, meta_reels_upload.py, and tiktok_upload.py in RELEASE_SCRIPTS', () => {
  const syncSrc = fs.readFileSync(path.join(scriptsDir, 'sync-release-tree.py'), 'utf8');
  assert.match(syncSrc, /"social_vault\.py"/);
  assert.match(syncSrc, /"meta_reels_upload\.py"/);
  assert.match(syncSrc, /"tiktok_upload\.py"/);
});
