import fs from 'fs';
import path from 'path';
import http from 'http';
import net from 'net';
import { fileURLToPath } from 'url';
import { spawn, execFileSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STUDIO_ROOT = path.resolve(__dirname, '..');
export const WIREPROXY_BIN = path.join(STUDIO_ROOT, 'tools', 'wireproxy', 'wireproxy.exe');
export const VPN_DATA_DIR = path.join(STUDIO_ROOT, 'data', 'muse-vpn');
export const DEFAULT_WG_CONF = path.join(VPN_DATA_DIR, 'muse.conf');
export const CLEAN_WG_CONF = path.join(VPN_DATA_DIR, 'muse.clean.conf');
export const RUNTIME_WP_CONF = path.join(VPN_DATA_DIR, 'wireproxy.conf');

export const DEFAULT_HTTP_PORT = Number(process.env.MUSE_VPN_HTTP_PORT || 18619);
export const DEFAULT_SOCKS_PORT = Number(process.env.MUSE_VPN_SOCKS_PORT || 18618);
export const DEFAULT_INFO_PORT = Number(process.env.MUSE_VPN_INFO_PORT || 18617);

const BLOCKED_COUNTRIES = new Set([
  'VN', 'CN', 'HK', 'RU', 'BY', 'IR', 'KP', 'SY',
  'GB', 'UK', 'DE', 'FR', 'NL', 'BE', 'IT', 'ES', 'PT', 'PL', 'RO',
  'AT', 'SE', 'DK', 'FI', 'IE', 'CZ', 'GR', 'HU', 'SK', 'BG', 'HR',
  'SI', 'LT', 'LV', 'EE', 'CY', 'MT', 'LU',
]);

const ALLOWED_INTERFACE_KEYS = new Set(['privatekey', 'address', 'dns', 'mtu']);
const ALLOWED_PEER_KEYS = new Set(['publickey', 'presharedkey', 'endpoint', 'allowedips', 'persistentkeepalive']);

export function ensureDirs() {
  fs.mkdirSync(VPN_DATA_DIR, { recursive: true });
}

export function findWireGuardConf() {
  ensureDirs();
  if (fs.existsSync(DEFAULT_WG_CONF)) return DEFAULT_WG_CONF;
  const entries = fs.readdirSync(VPN_DATA_DIR)
    .filter((name) => name.toLowerCase().endsWith('.conf'))
    .filter((name) => name !== 'muse.clean.conf' && name !== 'wireproxy.conf')
    .sort();
  return entries.length ? path.join(VPN_DATA_DIR, entries[0]) : null;
}

export function sanitizeWireGuardConf(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let section = '';
  let hasPrivateKey = false;
  let hasPublicKey = false;
  let hasEndpoint = false;
  let hasKeepalive = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const secMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      const secName = secMatch[1].trim().toLowerCase();
      if (secName === 'interface') {
        section = 'interface';
        out.push('[Interface]');
      } else if (secName === 'peer') {
        section = 'peer';
        out.push('[Peer]');
      } else {
        section = 'other';
      }
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const keyLower = key.toLowerCase();
    let val = trimmed.slice(eqIdx + 1).trim();

    if (section === 'interface' && ALLOWED_INTERFACE_KEYS.has(keyLower)) {
      if (keyLower === 'privatekey') hasPrivateKey = Boolean(val);
      if (keyLower === 'address') {
        const parts = val.split(',').map((s) => s.trim()).filter(Boolean);
        const v4 = parts.filter((p) => !p.includes(':'));
        val = (v4.length ? v4 : parts).join(', ');
      }
      if (keyLower === 'dns') {
        const parts = val.split(',').map((s) => s.trim()).filter(Boolean);
        const v4 = parts.filter((p) => !p.includes(':'));
        val = (v4.length ? v4 : ['1.1.1.1']).join(', ');
      }
      out.push(`${key} = ${val}`);
    } else if (section === 'peer' && ALLOWED_PEER_KEYS.has(keyLower)) {
      if (keyLower === 'publickey') hasPublicKey = Boolean(val);
      if (keyLower === 'endpoint') hasEndpoint = Boolean(val);
      if (keyLower === 'persistentkeepalive') hasKeepalive = true;
      if (keyLower === 'allowedips') val = '0.0.0.0/0';
      out.push(`${key} = ${val}`);
    }
  }

  if (section === 'peer' && !hasKeepalive) {
    out.push('PersistentKeepalive = 25');
  }
  if (!hasPrivateKey || !hasPublicKey || !hasEndpoint) {
    throw new Error('File WireGuard .conf thiếu PrivateKey, PublicKey hoặc Endpoint hợp lệ.');
  }
  return out.join('\n') + '\n';
}

export function buildWireproxyConfig(sourceConfPath, opts = {}) {
  const httpPort = Number(opts.httpPort || DEFAULT_HTTP_PORT);
  const socksPort = Number(opts.socksPort || DEFAULT_SOCKS_PORT);
  const raw = fs.readFileSync(sourceConfPath, 'utf8');
  const cleanWg = sanitizeWireGuardConf(raw);
  ensureDirs();
  fs.writeFileSync(CLEAN_WG_CONF, cleanWg, 'utf8');

  const wpText = [
    `WGConfig = ${CLEAN_WG_CONF}`,
    '',
    '[http]',
    `BindAddress = 127.0.0.1:${httpPort}`,
    '',
    '[Socks5]',
    `BindAddress = 127.0.0.1:${socksPort}`,
    '',
  ].join('\n');
  fs.writeFileSync(RUNTIME_WP_CONF, wpText, 'utf8');
  return {
    sourceConfPath,
    cleanWgPath: CLEAN_WG_CONF,
    runtimeConfigPath: RUNTIME_WP_CONF,
    httpProxyUrl: `http://127.0.0.1:${httpPort}`,
    socksProxyUrl: `socks5://127.0.0.1:${socksPort}`,
  };
}

export function validateWireproxyConfig(runtimeConfigPath = RUNTIME_WP_CONF) {
  if (!fs.existsSync(WIREPROXY_BIN)) {
    throw new Error(`Chưa cài wireproxy.exe tại ${WIREPROXY_BIN}`);
  }
  execFileSync(WIREPROXY_BIN, ['-n', '-c', runtimeConfigPath], {
    stdio: 'pipe',
    timeout: 10000,
    windowsHide: true,
  });
  return true;
}

export function isPortListening(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(val);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

export function httpGetJsonViaProxy(proxyPort, targetUrl = 'http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,timezone,isp,org,as,proxy,hosting,query', timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'GET',
      path: targetUrl,
      headers: {
        Host: new URL(targetUrl).host,
        'User-Agent': 'AbyssStudio-MuseVPN/1.0',
      },
      timeout: timeoutMs,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error(`Invalid GeoIP JSON (${res.statusCode}): ${body.slice(0, 160)}`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('GeoIP via wireproxy timeout')));
    req.on('error', reject);
    req.end();
  });
}

export function httpGetJsonDirect(targetUrl = 'http://ip-api.com/json/?fields=status,country,countryCode,regionName,city,timezone,isp,org,as,query', timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = http.get(targetUrl, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error(`Invalid direct GeoIP JSON (${res.statusCode})`));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Direct GeoIP timeout')));
    req.on('error', reject);
  });
}

export function evaluateMuseRegion(geo) {
  const code = String(geo?.countryCode || '').toUpperCase();
  if (!code) return { allowed: false, reason: 'Không xác định được mã quốc gia đầu ra VPN.' };
  if (BLOCKED_COUNTRIES.has(code)) {
    return {
      allowed: false,
      reason: `Quốc gia ${code} (${geo.country || ''}) thuộc vùng bị Meta Muse chặn hoặc hạn chế EU/VN. Hãy đổi sang file .conf Mỹ (US), Nhật (JP), Úc (AU) hoặc Canada (CA).`,
    };
  }
  return { allowed: true, reason: `Hợp lệ cho Muse Video 2 (${code} · ${geo.city || ''} · ${geo.isp || ''}).` };
}

export function spawnWireproxy(opts = {}) {
  const httpPort = Number(opts.httpPort || DEFAULT_HTTP_PORT);
  const infoPort = Number(opts.infoPort || DEFAULT_INFO_PORT);
  const sourceConf = opts.confPath || findWireGuardConf();
  if (!sourceConf) {
    throw new Error(`Chưa có file WireGuard .conf trong ${VPN_DATA_DIR} (hãy lưu file tại ${DEFAULT_WG_CONF}).`);
  }
  const built = buildWireproxyConfig(sourceConf, { httpPort, socksPort: opts.socksPort || DEFAULT_SOCKS_PORT });
  validateWireproxyConfig(built.runtimeConfigPath);
  const child = spawn(WIREPROXY_BIN, [
    '-c', built.runtimeConfigPath,
    '-i', `127.0.0.1:${infoPort}`,
  ], {
    cwd: VPN_DATA_DIR,
    windowsHide: true,
    stdio: opts.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  return { child, ...built, infoUrl: `http://127.0.0.1:${infoPort}` };
}
