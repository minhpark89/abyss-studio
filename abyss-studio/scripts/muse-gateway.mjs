import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { root, data } from '../lib/config.js';
import {
  WIREPROXY_BIN,
  VPN_DATA_DIR,
  DEFAULT_HTTP_PORT,
  DEFAULT_INFO_PORT,
  findWireGuardConf,
  buildWireproxyConfig,
  validateWireproxyConfig,
  isPortListening,
  httpGetJsonViaProxy,
  evaluateMuseRegion,
} from '../lib/muse-vpn.js';

const vipHome = path.join(data, 'muse-api-vip');
const czgHome = path.join(data, 'muse-api-czg');
const configFile = path.join(vipHome, 'local-credentials.json');
fs.mkdirSync(vipHome, { recursive: true });
fs.mkdirSync(czgHome, { recursive: true });

if (!fs.existsSync(configFile)) {
  const created = {
    api_key: randomBytes(32).toString('hex'),
    admin_username: 'abyss',
    admin_password: randomBytes(24).toString('base64url'),
    credential_key: randomBytes(32).toString('base64'),
  };
  fs.writeFileSync(configFile, JSON.stringify(created), { mode: 0o600 });
}

const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const base = 'http://127.0.0.1:18610';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findPlaywrightChromium() {
  const configured = (process.env.MUSE2API_CHROMIUM || '').trim();
  if (configured && fs.existsSync(configured)) return configured;
  const localApp = process.env.LOCALAPPDATA || '';
  const pwRoot = path.join(localApp, 'ms-playwright');
  if (!localApp || !fs.existsSync(pwRoot)) return '';
  const dirs = fs.readdirSync(pwRoot)
    .filter((d) => /^chromium-\d+$/i.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    for (const sub of ['chrome-win64', 'chrome-win']) {
      const candidate = path.join(pwRoot, d, sub, 'chrome.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return '';
}

async function ensureWireproxyBridge() {
  const conf = findWireGuardConf();
  if (!conf || !fs.existsSync(WIREPROXY_BIN)) {
    return { active: false, reason: !conf ? 'no_conf' : 'no_wireproxy' };
  }
  let pid = null;
  let already = await isPortListening(DEFAULT_HTTP_PORT);
  if (!already) {
    const built = buildWireproxyConfig(conf, { httpPort: DEFAULT_HTTP_PORT });
    validateWireproxyConfig(built.runtimeConfigPath);
    const vpnLog = fs.openSync(path.join(VPN_DATA_DIR, 'wireproxy.log'), 'a');
    const wpChild = spawn(WIREPROXY_BIN, [
      '-c', built.runtimeConfigPath,
      '-i', `127.0.0.1:${DEFAULT_INFO_PORT}`,
    ], {
      cwd: VPN_DATA_DIR,
      windowsHide: true,
      detached: true,
      stdio: ['ignore', vpnLog, vpnLog],
    });
    await new Promise((resolve, reject) => {
      wpChild.once('spawn', resolve);
      wpChild.once('error', reject);
    });
    pid = wpChild.pid;
    wpChild.unref();
    fs.closeSync(vpnLog);
    for (let i = 0; i < 20; i += 1) {
      if (await isPortListening(DEFAULT_HTTP_PORT)) {
        already = true;
        break;
      }
      await sleep(300);
    }
  }
  if (!already) {
    return { active: false, reason: 'listen_timeout' };
  }
  let geo = null;
  let verdict = { allowed: true, reason: 'proxy_listening' };
  try {
    geo = await httpGetJsonViaProxy(DEFAULT_HTTP_PORT);
    verdict = evaluateMuseRegion(geo);
  } catch (err) {
    verdict = { allowed: true, reason: 'geo_probe_skipped: ' + err.message };
  }
  const state = {
    active: true,
    pid,
    conf_file: path.basename(conf),
    http_proxy: `http://127.0.0.1:${DEFAULT_HTTP_PORT}`,
    exit_ip: geo?.query || null,
    country_code: geo?.countryCode || null,
    country: geo?.country || null,
    city: geo?.city || null,
    isp: geo?.isp || null,
    verdict,
    checked_at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(VPN_DATA_DIR, 'runtime.json'), JSON.stringify(state, null, 2));
  return state;
}

const vpn = await ensureWireproxyBridge().catch((err) => ({ active: false, error: err.message }));

try {
  const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) });
  if (r.ok) {
    console.log(JSON.stringify({ already_running: true, url: base, vpn }));
    process.exit(0);
  }
} catch {}

const serviceCzgDir = path.join(root, 'services/muse-backend');
const legacyCzgDir = path.join(root, 'research/muse-backends-2026-11-16/czg86389-hub');
const czgDir = fs.existsSync(path.join(serviceCzgDir, 'app.py')) ? serviceCzgDir : legacyCzgDir;
const czgApp = path.join(czgDir, 'app.py');
const forceVip = (process.env.ABYSS_MUSE_BACKEND || '').trim().toLowerCase() === 'vip0014';

if (!forceVip && fs.existsSync(czgApp)) {
  const chromium = findPlaywrightChromium();
  const profileRoot = path.join(czgHome, 'profiles');
  fs.mkdirSync(profileRoot, { recursive: true });
  const log = fs.openSync(path.join(czgHome, 'runtime.log'), 'a');
  const env = {
    ...process.env,
    MUSE2API_HOME: czgHome,
    MUSE2API_PROFILE_ROOT: profileRoot,
    MUSE2API_HOST: '127.0.0.1',
    MUSE2API_PORT: '18610',
    MUSE2API_CDP_PORT: '19210',
    MUSE2API_KEY: config.api_key,
    MUSE2API_ADMIN_USERNAME: config.admin_username,
    MUSE2API_ADMIN_PASSWORD: config.admin_password,
    MUSE2API_CONCURRENCY: '1',
    PYTHONUTF8: '1',
  };
  if (chromium) env.MUSE2API_CHROMIUM = chromium;
  if (vpn.active && vpn.http_proxy) env.MUSE2API_DEFAULT_PROXY = vpn.http_proxy;

  const child = spawn('python', ['-X', 'utf8', '-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', '18610'], {
    cwd: czgDir,
    env,
    windowsHide: true,
    detached: true,
    stdio: ['ignore', log, log],
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  fs.closeSync(log);

  let ready = false;
  for (let i = 0; i < 25; i += 1) {
    try {
      const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) });
      if (r.ok) { ready = true; break; }
    } catch {}
    await sleep(400);
  }

  fs.writeFileSync(path.join(vipHome, 'runtime.json'), JSON.stringify({
    pid: child.pid,
    url: base,
    ready,
    started_at: new Date().toISOString(),
    backend: 'czg86389-hub-v1.6.17+pr92',
    vpn_bridge: vpn.active ? vpn.http_proxy : null,
    vpn_country: vpn.country_code || null,
    vpn_city: vpn.city || null,
    chromium: chromium || 'auto',
  }, null, 2));
  console.log(JSON.stringify({ started: true, ready, pid: child.pid, url: base, production_backend: 'czg86389-hub-v1.6.17+pr92', vpn }));
  process.exit(0);
}

const exe = path.join(root, 'research/muse-backends-2026-11-16/bin/muse2api-gateway-recovery.exe');
if (!fs.existsSync(exe)) throw Error('Build the pinned Go backend first.');
const log = fs.openSync(path.join(vipHome, 'runtime.log'), 'a');
const vipEnv = {
  ...process.env,
  MUSE2API_HOME: vipHome,
  MUSE2API_HOST: '127.0.0.1',
  MUSE2API_PORT: '18610',
  MUSE2API_KEY: config.api_key,
  MUSE2API_ADMIN_USERNAME: config.admin_username,
  MUSE2API_ADMIN_PASSWORD: config.admin_password,
  MUSE2API_CREDENTIAL_KEY: config.credential_key,
  MUSE2API_CONCURRENCY: '1',
  MUSE2API_VIDEO_CONCURRENCY: '1',
  MUSE2API_KEEPALIVE_INTERVAL_HOURS: '0',
};
if (vpn.active && vpn.http_proxy) vipEnv.MUSE2API_PROXY = vpn.http_proxy;
const child = spawn(exe, [], { cwd: vipHome, env: vipEnv, windowsHide: true, detached: true, stdio: ['ignore', log, log] });
await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
child.unref();
fs.closeSync(log);
fs.writeFileSync(path.join(vipHome, 'runtime.json'), JSON.stringify({
  pid: child.pid,
  url: base,
  started_at: new Date().toISOString(),
  backend: 'vip0014-fallback',
  vpn_bridge: vpn.active ? vpn.http_proxy : null,
}));
console.log(JSON.stringify({ started: true, pid: child.pid, url: base, production_backend: 'abyss-direct-api', vpn }));
