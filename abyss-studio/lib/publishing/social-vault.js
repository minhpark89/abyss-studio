/* Node.js Bridge to Windows DPAPI Social Vault & Official Meta/TikTok Uploaders (v1.6.2).
 * Zero new npm/pip deps; uses portable Python + stdlib + win32crypt DPAPI.
 * NEVER exposes raw OAuth/Page tokens to HTTP responses or frontend callers. */
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {codeRoot} from '../config.js';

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

function makeErr(message, status = 400, code = 'social_vault_error') {
  return Object.assign(new Error(message), {status, code});
}

function runPythonJson(scriptName, args = [], payload = {}, {timeoutMs = 35_000, env = null, onProgress = null} = {}) {
  const scriptPath = path.join(codeRoot, 'scripts', scriptName);
  const childEnv = env ? {...process.env, ...env} : process.env;

  return new Promise((resolve, reject) => {
    const worker = spawn(resolvePythonBin(), ['-X', 'utf8', scriptPath, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
    });

    let settled = false;
    let lastJson = null;
    let lastErrorObj = null;
    let stderr = '';

    const finishErr = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const finishOk = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const timer = setTimeout(() => {
      try { worker.kill(); } catch {}
      finishErr(makeErr(`Tác vụ ${scriptName} vượt quá thời gian chờ (${Math.round(timeoutMs / 1000)}s).`, 504, 'python_timeout'));
    }, timeoutMs);
    timer.unref?.();

    worker.stdout.setEncoding('utf8');
    createInterface({input: worker.stdout, crlfDelay: Infinity}).on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }
      if (msg.error) {
        lastErrorObj = msg;
        if (onProgress) {
          try { onProgress({stage: 'error', error: msg.error, code: msg.code}); } catch {}
        }
      } else if (msg.stage && !msg.ok) {
        if (onProgress) {
          try { onProgress(msg); } catch {}
        }
      } else {
        lastJson = msg;
        if (onProgress && msg.ok) {
          try { onProgress({stage: 'done', pct: 100, result: msg}); } catch {}
        }
      }
    });

    worker.stderr.setEncoding('utf8');
    worker.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1024); });

    worker.once('error', err => {
      finishErr(makeErr(`Không khởi chạy được Python (${scriptName}): ${err.message}`, 500, 'python_spawn_failed'));
    });

    worker.once('close', code => {
      if (settled) return;
      if (code === 0 && lastJson) return finishOk(lastJson);
      if (lastErrorObj) {
        return finishErr(makeErr(
          lastErrorObj.error || `Tác vụ ${scriptName} thất bại.`,
          Number(lastErrorObj.status) || 400,
          lastErrorObj.code || 'vault_error',
        ));
      }
      const msg = stderr.trim() || `Tiến trình ${scriptName} dừng với mã ${code}.`;
      finishErr(makeErr(msg, 500, 'python_exit_error'));
    });

    worker.stdin.on('error', () => {});
    worker.stdin.end(JSON.stringify(payload || {}));
  });
}

export async function getVaultStatus(opts = {}) {
  return runPythonJson('social_vault.py', ['status'], {}, {timeoutMs: 15_000, env: opts.env});
}

export async function connectMetaViaToken(input = {}, opts = {}) {
  return runPythonJson('social_vault.py', ['meta-connect'], {
    appId: input.appId || '',
    appSecret: input.appSecret || '',
    userAccessToken: input.userAccessToken || '',
    graphVersion: input.graphVersion || '',
  }, {timeoutMs: 35_000, env: opts.env});
}

export async function saveTikTokConfig(input = {}, opts = {}) {
  return runPythonJson('social_vault.py', ['tiktok-config'], {
    clientKey: input.clientKey || '',
    clientSecret: input.clientSecret || '',
    redirectUri: input.redirectUri || '',
  }, {timeoutMs: 15_000, env: opts.env});
}

export async function createTikTokAuthUrl(input = {}, opts = {}) {
  return runPythonJson('social_vault.py', ['tiktok-auth-url'], {
    redirectUri: input.redirectUri || '',
    scopes: input.scopes || '',
  }, {timeoutMs: 15_000, env: opts.env});
}

export async function completeTikTokAuth(input = {}, opts = {}) {
  return runPythonJson('social_vault.py', ['tiktok-complete'], {
    callbackUrlOrCode: input.callbackUrlOrCode || input.callback || input.code || '',
    state: input.state || '',
    redirectUri: input.redirectUri || '',
  }, {timeoutMs: 30_000, env: opts.env});
}

export async function disconnectAccount(input = {}, opts = {}) {
  return runPythonJson('social_vault.py', ['disconnect'], {
    provider: input.provider || '',
    accountId: input.accountId || '',
    clearConfig: Boolean(input.clearConfig),
  }, {timeoutMs: 15_000, env: opts.env});
}

/* Safe public hint for a Meta Page or linked IG Business account (ZERO secret leakage). */
export async function getMetaPageTokenHint(accountId = '', opts = {}) {
  const status = await getVaultStatus(opts);
  const pages = status?.meta?.pages || [];
  const wanted = String(accountId || '').trim();
  const matched = wanted
    ? pages.find(p => p.id === wanted || p.instagramBusiness?.id === wanted) || null
    : (pages.length === 1 ? pages[0] : null);
  return {
    ok: true,
    connected: Boolean(status?.meta?.connected && matched?.hasPageToken),
    pageId: matched?.id || null,
    pageName: matched?.name || null,
    hasPageToken: Boolean(matched?.hasPageToken),
    instagramBusiness: matched?.instagramBusiness || null,
    tokenType: status?.meta?.tokenType || '',
    expiresAt: status?.meta?.expiresAt || null,
    graphVersion: status?.meta?.graphVersion || 'v21.0',
  };
}

export async function startMetaReelsUpload(payload = {}, {onProgress = null, env = null, timeoutMs = 420_000} = {}) {
  const platform = String(payload.platform || 'facebook_reels').trim().toLowerCase();
  if (platform === 'instagram_reels' && payload.confirmDirectPublish !== true) {
    throw makeErr(
      'Instagram Graph API KHÔNG hỗ trợ Bản nháp (đăng công khai ngay). Cần xác nhận rõ confirmDirectPublish: true.',
      403,
      'ig_direct_publish_confirmation_required',
    );
  }
  const videoState = String(payload.videoState || 'DRAFT').trim().toUpperCase();
  if (platform === 'facebook_reels' && videoState === 'PUBLISHED') {
    throw makeErr(
      'Chính sách an toàn: Facebook Page Reels API chỉ cho phép DRAFT hoặc SCHEDULED, cấm PUBLISHED trực tiếp.',
      403,
      'fb_published_forbidden',
    );
  }
  return runPythonJson('meta_reels_upload.py', [], {
    platform,
    accountId: payload.accountId || payload.pageId || payload.igUserId || '',
    videoPath: payload.videoPath || '',
    caption: payload.caption || '',
    videoState,
    scheduledPublishTime: payload.scheduledPublishTime ?? null,
    confirmDirectPublish: payload.confirmDirectPublish === true,
    dryRun: payload.dryRun === true,
  }, {timeoutMs, env, onProgress});
}

export async function startTikTokUpload(payload = {}, {onProgress = null, env = null, timeoutMs = 480_000} = {}) {
  const mode = String(payload.mode || 'inbox_draft').trim().toLowerCase();
  if (mode !== 'inbox_draft' && mode !== 'self_only') {
    throw makeErr('Chế độ TikTok chỉ hỗ trợ inbox_draft hoặc self_only.', 400, 'invalid_tiktok_mode');
  }
  if (payload.privacyLevel && String(payload.privacyLevel).toUpperCase() !== 'SELF_ONLY') {
    throw makeErr('TikTok API khóa cứng SELF_ONLY (Riêng tư), cấm tự công khai.', 403, 'tiktok_public_forbidden');
  }
  return runPythonJson('tiktok_upload.py', [], {
    openId: payload.openId || payload.accountId || '',
    videoPath: payload.videoPath || '',
    caption: payload.caption || '',
    mode,
    privacyLevel: mode === 'self_only' ? 'SELF_ONLY' : undefined,
    chunkSize: payload.chunkSize || undefined,
    dryRun: payload.dryRun === true,
  }, {timeoutMs, env, onProgress});
}
