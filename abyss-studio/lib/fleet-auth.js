import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {role} from './config.js';

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/i;
const TS_NET_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?$/i;
export const SESSION_COOKIE_NAME = 'abyss_fleet_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function isTailscaleIPv4(hostname) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname || '');
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some(n => n < 0 || n > 255)) return false;
  // Tailscale CGNAT range: 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

export function isTailscaleIPv6(hostname) {
  const clean = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  return clean.startsWith('fd7a:115c:a1e0:');
}

export function extractHostname(hostHeader) {
  const raw = String(hostHeader || '').trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 0 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(':')[0];
}

export function isLoopbackHost(hostHeader) {
  return LOOPBACK_HOST.test(String(hostHeader || '').trim());
}

export function isAllowedHost(hostHeader, activeRole = role) {
  const raw = String(hostHeader || '').trim();
  if (!raw) return false;
  if (isLoopbackHost(raw)) return true;
  if (activeRole === 'standalone') return false;
  const hostname = extractHostname(raw);
  if (isTailscaleIPv4(hostname) || isTailscaleIPv6(hostname) || TS_NET_HOST.test(raw)) return true;
  const extra = (process.env.ABYSS_FLEET_ALLOW_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return extra.includes(hostname.toLowerCase()) || extra.includes(raw.toLowerCase());
}

export function defaultTokenFile() {
  if (process.env.ABYSS_FLEET_TOKEN_FILE) return path.resolve(process.env.ABYSS_FLEET_TOKEN_FILE);
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'AbyssStudio', 'Fleet', 'node-token.json');
}

export function getOrCreateFleetToken(tokenFile = defaultTokenFile()) {
  if (process.env.ABYSS_FLEET_TOKEN && /^[a-f0-9]{64}$/i.test(process.env.ABYSS_FLEET_TOKEN.trim())) {
    return process.env.ABYSS_FLEET_TOKEN.trim().toLowerCase();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    if (typeof parsed.token === 'string' && /^[a-f0-9]{64}$/i.test(parsed.token)) return parsed.token.toLowerCase();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(tokenFile), {recursive: true});
  const token = randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(tokenFile, JSON.stringify({token, created_at: new Date().toISOString()}, null, 2) + '\n', {flag: 'wx'});
    return token;
  } catch (error) {
    if (error.code === 'EEXIST') return JSON.parse(fs.readFileSync(tokenFile, 'utf8')).token;
    throw error;
  }
}

export function verifyBearerToken(authHeader, expectedToken = getOrCreateFleetToken()) {
  const raw = String(authHeader || '');
  if (!/^Bearer [a-f0-9]{64}$/i.test(raw)) return false;
  const supplied = Buffer.from(raw.slice(7).toLowerCase(), 'utf8');
  const expected = Buffer.from(String(expectedToken).toLowerCase(), 'utf8');
  if (supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
}

export function verifyRawToken(candidate, expectedToken = getOrCreateFleetToken()) {
  const raw = String(candidate || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(raw)) return false;
  const supplied = Buffer.from(raw, 'utf8');
  const expected = Buffer.from(String(expectedToken).toLowerCase(), 'utf8');
  if (supplied.length !== expected.length) return false;
  return timingSafeEqual(supplied, expected);
}

export function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function signSessionCookie(expectedToken = getOrCreateFleetToken(), nowMs = Date.now()) {
  const exp = nowMs + SESSION_TTL_MS;
  const nonce = randomBytes(8).toString('hex');
  const body = `${exp}.${nonce}`;
  const sig = createHmac('sha256', String(expectedToken).toLowerCase()).update(body).digest('hex');
  return `${body}.${sig}`;
}

export function verifySessionCookie(cookieHeader, expectedToken = getOrCreateFleetToken(), nowMs = Date.now()) {
  const cookies = parseCookies(cookieHeader);
  const val = cookies[SESSION_COOKIE_NAME];
  if (!val || typeof val !== 'string') return false;
  const parts = val.split('.');
  if (parts.length !== 3) return false;
  const [expRaw, nonce, sig] = parts;
  if (!/^\d{10,16}$/.test(expRaw) || !/^[a-f0-9]{16}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(sig)) return false;
  if (Number(expRaw) < nowMs) return false;
  const expected = createHmac('sha256', String(expectedToken).toLowerCase()).update(`${expRaw}.${nonce}`).digest('hex');
  return timingSafeEqual(Buffer.from(sig.toLowerCase(), 'utf8'), Buffer.from(expected, 'utf8'));
}

export function buildSessionSetCookieHeader(expectedToken = getOrCreateFleetToken()) {
  const value = signSessionCookie(expectedToken);
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export function buildPairingUrl(baseUrl, expectedToken = getOrCreateFleetToken()) {
  const clean = String(baseUrl || 'http://127.0.0.1:4320').replace(/\/+$/, '');
  return `${clean}/api/fleet/pair?token=${encodeURIComponent(expectedToken)}&next=${encodeURIComponent('/control-room#fleet')}`;
}

export function authorizeFleetRequest(req, {activeRole = role, expectedToken} = {}) {
  const host = req.headers?.host || '';
  if (!isAllowedHost(host, activeRole)) {
    throw Object.assign(new Error('Chỉ cho phép truy cập cục bộ hoặc mạng Tailscale đã cấp quyền.'), {status: 403});
  }
  const token = expectedToken || getOrCreateFleetToken();
  // 1. Bearer token always authorizes fleet-to-fleet calls (Worker -> Hub over Tailscale)
  if (verifyBearerToken(req.headers?.authorization, token)) {
    return {via: 'bearer'};
  }
  // 2. Paired Tailscale browser session cookie (HttpOnly; SameSite=Lax)
  const hasSession = verifySessionCookie(req.headers?.cookie, token);
  if (hasSession) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return {via: 'session-cookie'};
    }
    if (req.headers?.['x-abyss-client'] === '1') {
      return {via: 'session-cookie-client'};
    }
    throw Object.assign(new Error('Thiếu header X-Abyss-Client cho thao tác ghi.'), {status: 403});
  }
  // 3. Local interactive browser client on loopback
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (isLoopbackHost(host)) return {via: 'loopback'};
    throw Object.assign(new Error('Thiếu mã xác thực nút mạng (Bearer Node Token hoặc phiên ghép nối Tailscale).'), {status: 401});
  }
  if (isLoopbackHost(host) && req.headers?.['x-abyss-client'] === '1') {
    return {via: 'loopback-client'};
  }
  throw Object.assign(new Error('Yêu cầu Fleet chưa được xác thực.'), {status: 403});
}
