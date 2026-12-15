import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {data, production, requireResearch} from './config.js';
import {monitorIdentities} from './channel-monitor.js';
import {activeChannelProfiles, reapProfileProcesses} from './browser-reaper.js';
import {resolveCodexProfile} from './channel-chrome.js';
import {chromeExecutable} from './native-profiles.js';

const {chromium} = requireResearch('playwright');
export {activeChannelProfiles};

async function workspace(channel, surface) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(channel)) throw Error('Mã kênh không hợp lệ.');
  if (process.env.ABYSS_BACKGROUND_CHANNEL && process.env.ABYSS_BACKGROUND_CHANNEL !== channel)
    throw Error('Tác vụ thuộc một phiên kênh khác.');
  const file = path.join(production, 'channels', channel, 'checkpoint.json');
  const cp = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (cp.slug !== channel) throw Error('Checkpoint khác kênh.');
  const profiles = path.join(data, 'channel-browsers');
  const profile = path.join(profiles, channel);
  await fs.mkdir(profiles, {recursive:true});
  const base = await fs.realpath(data);
  if (path.relative(base, await fs.realpath(profiles)) !== 'channel-browsers')
    throw Error('Thư mục hồ sơ trình duyệt phải nằm trong data của Studio.');
  await fs.mkdir(profile, {recursive:true});
  if (path.relative(base, await fs.realpath(profile)) !== path.join('channel-browsers',channel))
    throw Error('Thư mục hồ sơ phải nằm trong data/channel-browsers của Studio.');
  if (surface === 'app') {
    const url = new URL('/control-room', 'http://127.0.0.1:' + (process.env.NATIVE_STUDIO_PORT || '4320'));
    url.searchParams.set('channel', channel);
    return {url:url.href, profile};
  }
  if (surface !== 'studio') throw Error('Chọn app hoặc studio.');
  const id = monitorIdentities().find(entry=>entry.id===channel)?.yt;
  if (!/^UC[A-Za-z0-9_-]{22}$/.test(id || '')) throw Error('Chưa gắn mã kênh YouTube cho không gian này.');
  return {url:'https://studio.youtube.com/channel/' + id, profile, id};
}

// The callback runs only after the account or local app has selected this channel.
export async function withChannelPage(channel, surface, work) {
  const {profile, url, id} = await workspace(channel, surface);
  activeChannelProfiles.add(profile);
  let context = null;
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath:chromium.executablePath(), headless:true, acceptDownloads:false,
      args:['--disk-cache-size=33554432','--disable-background-mode','--disable-component-update','--disable-background-networking']
    });
    const page = context.pages()[0] || await context.newPage();
    await page.goto(url, {waitUntil:'domcontentloaded', timeout:45000});
    if (surface === 'app') {
      await page.waitForFunction(slug => document.querySelector('#channel')?.value === slug, channel);
    } else {
      try {
        await page.waitForFunction(expected => location.origin === 'https://studio.youtube.com' &&
          (location.pathname + '/').startsWith('/channel/' + expected + '/') &&
          [...document.querySelectorAll('ytcp-navigation-drawer a[href]')].some(link =>
            (new URL(link.href).pathname + '/').startsWith('/channel/' + expected + '/')), id,
          {timeout:12000});
      } catch {
        throw Error('Chưa xác nhận được đúng kênh trong hồ sơ vận hành. Có thể cần chủ kênh đăng nhập hoặc cấp quyền.');
      }
    }
    return await work(page);
  } finally {
    if (context) {
      await Promise.race([
        context.close().catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 10_000)),
      ]);
    }
    activeChannelProfiles.delete(profile);
    await reapProfileProcesses(profile).catch(() => {});
  }
}

// Called only by the owner-facing login command. Use the same binary and isolated
// directory as the worker so sessions can be reused after the login window closes.
export async function openChannelLogin(channel) {
  if (process.env.ABYSS_BACKGROUND_CHANNEL) throw Error('Đăng nhập là thao tác của chủ kênh ngoài phiên chạy nền.');
  const {profile, url} = await workspace(channel, 'studio');
  const child = spawn(chromium.executablePath(), [
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--new-window', url
  ], {detached:true, stdio:'ignore'});
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}

const AUTH_HOSTS = new Set(['accounts.google.com', 'myaccount.google.com', 'consent.google.com']);
const AUTH_PATH_RE = /\/(?:v\d+\/)?(?:signin|servicelogin|challenge|checkcookie|sorry|accountchooser)\b/i;
const CHALLENGE_TEXT_RE = /2-step verification|verify it['’]?s you|confirm it['’]?s you|unusual activity|passkey|recaptcha|i['’]?m not a robot|choose an account|sign in to continue|xác minh danh tính|xác minh 2 bước|mã xác minh|hoạt động bất thường|chọn tài khoản/i;

export function isAuthOrBotChallenge(urlString, bodyText = '') {
  try {
    const parsed = new URL(String(urlString || ''));
    if (AUTH_HOSTS.has(parsed.hostname.toLowerCase())) return true;
    if (AUTH_PATH_RE.test(parsed.pathname)) return true;
  } catch {
    if (/accounts\.google\.com/i.test(String(urlString || ''))) return true;
  }
  if (bodyText && CHALLENGE_TEXT_RE.test(String(bodyText))) return true;
  return false;
}

// Opt-in delegated YouTube Studio automation (draft-only) using an isolated dedicated Chrome profile.
// NEVER touches personal Chrome (Profile 30/33) and immediately aborts on Google login / 2FA / CAPTCHA / passkey.
export async function withDelegatedStudioPage(channel, work, {headless = true} = {}) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(channel)) throw Error('Mã kênh không hợp lệ.');
  if (process.env.ABYSS_BACKGROUND_CHANNEL && process.env.ABYSS_BACKGROUND_CHANNEL !== channel) {
    throw Error('Tác vụ thuộc một phiên kênh khác.');
  }
  const ytId = monitorIdentities().find(entry => entry.id === channel)?.yt;
  if (!/^UC[A-Za-z0-9_-]{22}$/.test(ytId || '')) {
    throw Error('Chưa gắn mã kênh YouTube cho không gian này.');
  }
  const port = process.env.NATIVE_STUDIO_PORT || '4320';
  const handoffUrl = `http://127.0.0.1:${port}/control-room?channel=${encodeURIComponent(channel)}#chrome`;
  const delegated = await resolveCodexProfile(channel);

  let context = null;
  activeChannelProfiles.add(delegated.userDataDir);
  try {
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
      headless,
      acceptDownloads: false,
      args,
    });
    const page = context.pages()[0] || await context.newPage();
    const targetUrl = 'https://studio.youtube.com/channel/' + ytId;
    await page.goto(targetUrl, {waitUntil: 'domcontentloaded', timeout: 45000});

    const assertNoAuthChallenge = async () => {
      const currentUrl = page.url();
      const hasChallengeDom = await page.evaluate(() => Boolean(
        document.querySelector('iframe[src*="recaptcha"], #captchaimg, [data-challengetype], input[name="totpPin"], input[name="Passwd"]')
      )).catch(() => false);
      const visibleText = await page.evaluate(() => (document.body?.innerText || '').slice(0, 4000)).catch(() => '');
      if (hasChallengeDom || isAuthOrBotChallenge(currentUrl, visibleText)) {
        throw Object.assign(
          Error(`Google yêu cầu đăng nhập, 2FA, passkey hoặc CAPTCHA. Codex đã dừng ngay lập tức — chủ kênh vui lòng mở Chrome riêng tại ${handoffUrl} để xác nhận thủ công.`),
          {status: 403, code: 'AUTH_CHALLENGE', handoffUrl},
        );
      }
    };

    await assertNoAuthChallenge();
    try {
      await page.waitForFunction(expected => location.origin === 'https://studio.youtube.com' &&
        (location.pathname + '/').startsWith('/channel/' + expected + '/') &&
        [...document.querySelectorAll('ytcp-navigation-drawer a[href]')].some(link =>
          (new URL(link.href).pathname + '/').startsWith('/channel/' + expected + '/')), ytId,
        {timeout: 15000});
    } catch {
      await assertNoAuthChallenge();
      throw Error(`Chưa xác nhận được đúng kênh YouTube Studio trong hồ sơ Chrome riêng. Chủ kênh vui lòng kiểm tra phiên đăng nhập tại ${handoffUrl}.`);
    }

    return await work(page, {
      mode: 'draft_only',
      humanPublishGate: true,
      profileId: delegated.profileId,
      channelId: channel,
      channelYt: ytId,
      handoffUrl,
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
}
