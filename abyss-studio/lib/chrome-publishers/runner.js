/* Safe Headed Dedicated-Chrome Draft-Only Runner for Abyss Omni-Post Hub (v1.6.0).
 *
 * HARD SAFETY INVARIANTS:
 * 1. NEVER touches personal Chrome (Profile 30/33, kind === 'existing', pc-chrome-*). Hard 403 refusal.
 * 2. NEVER runs headless on Meta/TikTok (headed real Chrome default: headless = false).
 * 3. NEVER solves, clicks through, or bypasses CAPTCHAs / 2FA / login walls (immediate AUTH_OR_CAPTCHA_STOP HITL handoff).
 * 4. NEVER clicks Publish / Post publicly — Draft-Only guard (Save Draft / Private only). */
import fs from 'node:fs';
import path from 'node:path';
import {data, requireResearch} from '../config.js';
import {chromeSettings, resolveCodexProfile} from '../channel-chrome.js';
import {isPersonalChromeDir, isValidDedicatedDir} from '../chrome-process.js';
import {isAuthOrBotChallenge} from '../channel-browser.js';
import {chromeExecutable} from '../native-profiles.js';
import {activeChannelProfiles} from '../browser-reaper.js';
import {computeMetaBundles, platformUploadUrl} from '../publishing/destinations.js';
import {runMetaSuiteDraftAdapter} from './meta-suite.js';
import {runFbProfileReelsDraftAdapter} from './fb-profile.js';
import {runTikTokStudioDraftAdapter} from './tiktok-studio.js';
import {runYouTubeStudioDraftAdapter} from './youtube-studio.js';

const profileLocks = new Map(); // chromeProfileId -> Promise tail

const META_AUTH_PATH_RE = /\/(?:login|checkpoint|two_step_verification|accounts\/login|challenge)\b/i;
const META_CHALLENGE_TEXT_RE = /confirm your identity|two-factor authentication|enter login code|suspicious login|security check|log in to facebook|log in to instagram|xác nhận danh tính|xác thực hai yếu tố|phê duyệt đăng nhập|kiểm tra bảo mật|đăng nhập vào facebook/i;

const TIKTOK_AUTH_PATH_RE = /\/(?:login|verify)\b/i;
const TIKTOK_CHALLENGE_TEXT_RE = /drag the slider|verify to continue|log in to tiktok|puzzle piece|fit the puzzle|kéo thanh trượt|xác minh để tiếp tục|đăng nhập vào tiktok/i;

function fail(message, status = 403, code = 'CHROME_RUNNER_FORBIDDEN', extra = {}) {
  return Object.assign(new Error(message), {status, code, ...extra});
}

export function detectPlatformChallenge(platform, urlString = '', bodyText = '', domSignals = {}) {
  const plat = String(platform || '').toLowerCase();
  const urlStr = String(urlString || '');
  const text = String(bodyText || '');

  if (domSignals?.hasCaptcha || domSignals?.has2FA || domSignals?.hasLoginForm) {
    return {
      blocked: true,
      platform: plat,
      code: 'AUTH_OR_CAPTCHA_STOP',
      reason: domSignals.hasCaptcha
        ? 'Phát hiện CAPTCHA / xác minh người dùng.'
        : (domSignals.has2FA ? 'Phát hiện màn hình xác minh 2 bước (2FA).' : 'Phát hiện trang yêu cầu đăng nhập.'),
    };
  }

  if (plat === 'youtube' || plat === 'google') {
    if (isAuthOrBotChallenge(urlStr, text)) {
      return {
        blocked: true,
        platform: plat,
        code: 'AUTH_OR_CAPTCHA_STOP',
        reason: 'Google yêu cầu đăng nhập, 2FA, passkey hoặc CAPTCHA.',
      };
    }
    return {blocked: false, platform: plat, code: null, reason: ''};
  }

  if (plat === 'facebook_reels' || plat === 'facebook_profile_reels' || plat === 'instagram_reels' || plat === 'meta_suite') {
    let host = '';
    let pathname = '';
    try {
      const parsed = new URL(urlStr);
      host = parsed.hostname.toLowerCase();
      pathname = parsed.pathname;
    } catch {}
    if (META_AUTH_PATH_RE.test(pathname) || /checkpoint/i.test(urlStr) || (host.includes('facebook.com') && pathname === '/login.php')) {
      return {
        blocked: true,
        platform: plat,
        code: 'AUTH_OR_CAPTCHA_STOP',
        reason: 'Meta yêu cầu đăng nhập, 2FA hoặc checkpoint bảo mật.',
      };
    }
    if (text && META_CHALLENGE_TEXT_RE.test(text)) {
      return {
        blocked: true,
        platform: plat,
        code: 'AUTH_OR_CAPTCHA_STOP',
        reason: 'Meta hiển thị yêu cầu xác minh danh tính hoặc đăng nhập.',
      };
    }
    return {blocked: false, platform: plat, code: null, reason: ''};
  }

  if (plat === 'tiktok') {
    let host = '';
    let pathname = '';
    try {
      const parsed = new URL(urlStr);
      host = parsed.hostname.toLowerCase();
      pathname = parsed.pathname;
    } catch {}
    if (host.includes('verify.tiktok.com') || TIKTOK_AUTH_PATH_RE.test(pathname)) {
      return {
        blocked: true,
        platform: plat,
        code: 'AUTH_OR_CAPTCHA_STOP',
        reason: 'TikTok yêu cầu đăng nhập hoặc xác minh bảo mật.',
      };
    }
    if (text && TIKTOK_CHALLENGE_TEXT_RE.test(text)) {
      return {
        blocked: true,
        platform: plat,
        code: 'AUTH_OR_CAPTCHA_STOP',
        reason: 'TikTok hiển thị CAPTCHA hoặc màn hình đăng nhập.',
      };
    }
    return {blocked: false, platform: plat, code: null, reason: ''};
  }

  // Fallback conservative check
  if (isAuthOrBotChallenge(urlStr, text)) {
    return {blocked: true, platform: plat, code: 'AUTH_OR_CAPTCHA_STOP', reason: 'Phát hiện cổng đăng nhập hoặc xác minh bảo mật.'};
  }
  return {blocked: false, platform: plat, code: null, reason: ''};
}

export function assertDedicatedDraftProfile(channelSlug, profileId, {chromeState = null} = {}) {
  const pid = String(profileId || '').trim();
  if (!pid) {
    throw fail(
      'Đích này chưa gắn hồ sơ Chrome riêng (dedicated). Vào mục Chrome & Proxy tạo hồ sơ riêng và bật Codex chỉ nháp (draft_only).',
      403,
      'dedicated_profile_required',
    );
  }
  if (pid.toLowerCase().startsWith('pc-chrome-')) {
    throw fail(
      'Cấm tuyệt đối dùng AI Chrome trên hồ sơ Chrome cá nhân của PC (Profile 30/33 / pc-chrome-*). Hãy chuyển sang hồ sơ Chrome riêng hoặc chế độ Đăng tay.',
      403,
      'personal_chrome_forbidden',
    );
  }

  const snap = chromeState || chromeSettings(channelSlug || null);
  const item = (snap?.inventory || []).find(p => p.id === pid);
  if (!item) {
    throw fail(`Không tìm thấy hồ sơ Chrome riêng "${pid}". Hãy kiểm tra lại mục Chrome & Proxy.`, 404, 'profile_not_found');
  }
  if (item.kind !== 'dedicated') {
    throw fail(
      'Chỉ hồ sơ Chrome riêng (dedicated) mới được phép chạy AI Chrome. Hồ sơ cá nhân của PC luôn bị khóa cứng.',
      403,
      'personal_chrome_forbidden',
    );
  }
  if (item.codexAutomation !== 'draft_only') {
    throw fail(
      `Hồ sơ Chrome riêng "${item.name || pid}" chưa bật opt-in "Codex chỉ nháp (draft_only)". Hãy bật trong mục Chrome & Proxy.`,
      403,
      'codex_opt_in_required',
    );
  }
  if (item.dataDir && (isPersonalChromeDir(item.dataDir) || !isValidDedicatedDir(item.dataDir))) {
    throw fail(
      'Thư mục hồ sơ Chrome không nằm trong vùng cách ly hợp lệ của Abyss Studio.',
      403,
      'invalid_dedicated_dir',
    );
  }
  return item;
}

export async function withProfileMutex(profileId, taskFn) {
  const key = String(profileId || 'default').trim();
  const prev = profileLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const tail = prev.catch(() => {}).then(() => current);
  profileLocks.set(key, tail);
  await prev.catch(() => {});
  try {
    return await taskFn();
  } finally {
    release();
    if (profileLocks.get(key) === tail) {
      profileLocks.delete(key);
    }
  }
}

export function planMetaSuiteBundles(destinations = [], items = []) {
  return computeMetaBundles(destinations, items);
}

async function probePageChallengeDom(page, platform) {
  return page.evaluate(plat => {
    const hasCaptcha = Boolean(
      document.querySelector(
        'iframe[src*="recaptcha"], iframe[src*="captcha"], #captchaimg, #captcha-verify-image, .secsdk-captcha-drag-wrapper, [id*="captcha_verify"], [class*="captcha_verify"]',
      ),
    );
    const has2FA = Boolean(
      document.querySelector(
        'input[name="totpPin"], input[name="approvals_code"], [data-challengetype], form[action*="checkpoint"]',
      ),
    );
    const hasLoginForm = Boolean(
      (plat === 'youtube' && document.querySelector('input[name="Passwd"], input[type="password"]'))
      || ((plat === 'facebook_reels' || plat === 'instagram_reels' || plat === 'meta_suite') && document.querySelector('form[action*="login"] input[type="password"]'))
      || (plat === 'tiktok' && document.querySelector('form input[type="password"]')),
    );
    const bodyText = (document.body?.innerText || '').slice(0, 4000);
    return {hasCaptcha, has2FA, hasLoginForm, bodyText};
  }, platform).catch(() => ({hasCaptcha: false, has2FA: false, hasLoginForm: false, bodyText: ''}));
}

async function captureFailureScreenshot(page, taskId, baseData = data) {
  try {
    const dir = path.join(baseData, 'publish-logs');
    fs.mkdirSync(dir, {recursive: true});
    const safeId = String(taskId || Date.now()).replace(/[^a-zA-Z0-9_-]+/g, '-');
    const out = path.join(dir, `${safeId}.png`);
    await page.screenshot({path: out, fullPage: false});
    return out;
  } catch {
    return null;
  }
}

/* Executes a headed, isolated, draft-only Playwright session on a dedicated Chrome profile.
 * NEVER touches personal Chrome and NEVER attempts to bypass login/2FA/CAPTCHA. */
export async function runHeadedDedicatedDraft({
  channel,
  profileId,
  platform,
  targetUrl,
  work,
  headless = false,
  port = Number(process.env.NATIVE_STUDIO_PORT || 4320),
  taskId = '',
} = {}, deps = {}) {
  const handoffUrl = `http://127.0.0.1:${port}/control-room?channel=${encodeURIComponent(channel)}#chrome`;
  const verifiedProfile = assertDedicatedDraftProfile(channel, profileId, {chromeState: deps.chromeState || null});

  return withProfileMutex(verifiedProfile.id, async () => {
    const resolveFn = deps.resolveCodexProfile || resolveCodexProfile;
    const delegated = await resolveFn(channel, {profileId: verifiedProfile.id});

    let context = null;
    activeChannelProfiles.add(delegated.userDataDir);
    try {
      const {chromium} = deps.playwright || requireResearch('playwright');
      let executablePath;
      try { executablePath = chromeExecutable(); } catch { executablePath = chromium.executablePath(); }

      const args = [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--disable-component-update',
      ];
      if (delegated.proxyServer) {
        args.push(
          '--proxy-server=' + delegated.proxyServer,
          '--proxy-bypass-list=localhost;127.0.0.1;[::1]',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        );
      }

      context = await chromium.launchPersistentContext(delegated.userDataDir, {
        executablePath,
        headless: Boolean(headless), // defaults to false (headed real Chrome)
        acceptDownloads: false,
        viewport: null,
        args,
      });

      const page = context.pages()[0] || await context.newPage();
      const assertSafeSession = async () => {
        const currentUrl = page.url();
        const signals = await probePageChallengeDom(page, platform);
        const verdict = detectPlatformChallenge(platform, currentUrl, signals.bodyText, signals);
        if (verdict.blocked) {
          const screenshotPath = await captureFailureScreenshot(page, taskId || `${channel}-${platform}-hitl`);
          throw fail(
            `${verdict.reason} AI Chrome đã dừng ngay lập tức (không giải CAPTCHA/2FA tự động). Chủ kênh vui lòng xác nhận thủ công trên Chrome riêng tại ${handoffUrl}.`,
            403,
            'AUTH_OR_CAPTCHA_STOP',
            {handoffUrl, screenshotPath, platform},
          );
        }
      };

      await page.goto(targetUrl, {waitUntil: 'domcontentloaded', timeout: 45000});
      await page.waitForTimeout(1200);
      await assertSafeSession();

      if (typeof work !== 'function') {
        return {
          ok: true,
          mode: 'draft_only',
          humanPublishGate: true,
          profileId: verifiedProfile.id,
          url: page.url(),
          handoffUrl,
        };
      }

      return await work(page, {
        mode: 'draft_only',
        humanPublishGate: true,
        profileId: verifiedProfile.id,
        channel,
        platform,
        handoffUrl,
        assertSafeSession,
        captureScreenshot: name => captureFailureScreenshot(page, name || taskId),
      });
    } finally {
      if (context) {
        await Promise.race([
          context.close().catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 10_000)),
        ]);
      }
      activeChannelProfiles.delete(delegated.userDataDir);
      await delegated.cleanup().catch(() => {});
    }
  });
}

export function resolveAdapterForPlatform(platform, {isMetaBundle = false} = {}) {
  const plat = String(platform || '').toLowerCase();
  if (isMetaBundle || plat === 'facebook_reels' || plat === 'instagram_reels' || plat === 'meta_suite') {
    return {name: 'meta-suite', fn: runMetaSuiteDraftAdapter};
  }
  if (plat === 'facebook_profile_reels') {
    return {name: 'fb-profile', fn: runFbProfileReelsDraftAdapter};
  }
  if (plat === 'tiktok') {
    return {name: 'tiktok-studio', fn: runTikTokStudioDraftAdapter};
  }
  if (plat === 'youtube') {
    return {name: 'youtube-studio', fn: runYouTubeStudioDraftAdapter};
  }
  return {name: 'meta-suite', fn: runMetaSuiteDraftAdapter};
}

/* High-level safe draft runner for Omni-Post Hub v1.6.x.
 * Validates dedicated profile + draft-only guards, supports Meta Business Suite 1-session FB+IG bundling,
 * and delegates to the exact platform-specific headed Playwright draft-only adapter. */
export async function executeChromeAiDraft({
  channel,
  destination,
  bundledDestinations = null,
  channelYt = null,
  mediaAbsPath = '',
  copyText = '',
  title = '',
  description = '',
  existingDraftUrl = '',
  port = Number(process.env.NATIVE_STUDIO_PORT || 4320),
  dryRun = false,
} = {}, deps = {}) {
  const isMetaBundle = Array.isArray(bundledDestinations) && bundledDestinations.length >= 2;
  const effectivePlatform = isMetaBundle ? 'meta_suite' : destination.platform;
  const adapter = resolveAdapterForPlatform(effectivePlatform, {isMetaBundle});
  const verifiedProfile = assertDedicatedDraftProfile(channel, destination.chromeProfileId, {
    chromeState: deps.chromeState || null,
  });
  const targetUrl = isMetaBundle
    ? 'https://business.facebook.com/latest/reels_composer'
    : (existingDraftUrl || platformUploadUrl(destination.platform, destination, channelYt));
  const handoffUrl = `http://127.0.0.1:${port}/control-room?channel=${encodeURIComponent(channel)}#chrome`;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      mode: 'chrome_ai',
      adapter: adapter.name,
      visibility: destination.platform === 'youtube' ? 'private' : 'draft',
      humanPublishGate: true,
      headless: false,
      profileId: verifiedProfile.id,
      platform: effectivePlatform,
      mergedMetaBundle: isMetaBundle,
      bundledDestinationIds: isMetaBundle ? bundledDestinations.map(d => d.id) : [destination.id],
      targetUrl,
      handoffUrl,
      copyText,
      filePath: mediaAbsPath,
      status: 'draft_ready',
      message: isMetaBundle
        ? `Gộp 1 phiên Meta Business Suite (FB + IG · Chỉ Nháp) trên Chrome riêng "${verifiedProfile.name}".`
        : `Sẵn sàng chạy adapter ${adapter.name} (Chỉ Nháp · headed) trên Chrome riêng "${verifiedProfile.name}".`,
    };
  }

  const runnerFn = deps.runHeadedDedicatedDraft || runHeadedDedicatedDraft;
  try {
    const outcome = await runnerFn({
      channel,
      profileId: verifiedProfile.id,
      platform: effectivePlatform,
      targetUrl,
      headless: false,
      port,
      taskId: `${channel}-${destination.id}`,
      work: async (page, ctx) => adapter.fn(page, ctx, {
        mediaAbsPath,
        copyText,
        title,
        description,
        existingDraftUrl,
        isMetaBundle,
      }),
    }, deps);

    return {
      ok: true,
      mode: 'chrome_ai',
      adapter: adapter.name,
      visibility: destination.platform === 'youtube' ? 'private' : 'draft',
      humanPublishGate: true,
      profileId: verifiedProfile.id,
      mergedMetaBundle: isMetaBundle,
      copyText,
      filePath: mediaAbsPath,
      ...outcome,
    };
  } catch (err) {
    if (err?.code === 'AUTH_OR_CAPTCHA_STOP') {
      return {
        ok: false,
        status: 'needs_human',
        code: 'AUTH_OR_CAPTCHA_STOP',
        mode: 'chrome_ai',
        adapter: adapter.name,
        profileId: verifiedProfile.id,
        mergedMetaBundle: isMetaBundle,
        handoffUrl: err.handoffUrl || handoffUrl,
        screenshotPath: err.screenshotPath || null,
        externalUrl: targetUrl,
        copyText,
        filePath: mediaAbsPath,
        message: err.message,
      };
    }
    throw err;
  }
}
