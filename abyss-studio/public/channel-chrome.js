const endpoint = '/api/studio/channel-chrome';
export const chromeOrigin = new URL(import.meta.url).origin;

async function request(url, body, origin = chromeOrigin) {
  const response = await fetch(
    new URL(url, origin),
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Abyss-Client': '1' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' }
  );
  const reply = await response.json();
  if (!response.ok) throw Error(reply.error || 'Chưa đọc được cấu hình.');
  return reply;
}

let profileOrigin = chromeOrigin;

export async function getChromeSettings(channel) {
  const url = endpoint + '?channel=' + encodeURIComponent(channel);
  const production = ['4320', '4321'].includes(new URL(chromeOrigin).port);
  const primary = location.port === '4320' ? location.origin : 'http://127.0.0.1:4320';
  const origins = production ? [primary, 'http://127.0.0.1:4321'] : [chromeOrigin];
  let profileCapable = null;
  let legacy = null;
  let lastError;
  for (const origin of origins) {
    try {
      const data = await request(url, null, origin);
      if (data.supportsInventory) {
        profileOrigin = origin;
        return data;
      }
      if (data.supportsProfileProxy) profileCapable ??= { origin, data };
      else legacy ??= { origin, data };
    } catch (error) {
      lastError = error;
    }
  }
  const chosen = profileCapable || legacy;
  if (chosen) {
    profileOrigin = chosen.origin;
    return chosen.data;
  }
  throw lastError;
}

export const launchChannelChrome = params => request(endpoint + '/open', params, profileOrigin);

export async function syncYoutubeAnalytics(id) {
  const status = await request('/api/studio/youtube?channel=' + encodeURIComponent(id));
  if (status.channel !== id || !status.authorized) {
    throw Error('Cần kết nối Google cho đúng kênh trước khi đồng bộ Analytics.');
  }
  return request('/api/studio/youtube', { action: 'sync', channel: id });
}

async function completeReturn(channel, callback) {
  const url = '/api/studio/youtube?channel=' + encodeURIComponent(channel);
  const status = await request(url);
  if (status.manualReturn) {
    return request('/api/studio/youtube', { action: 'complete-authorization', channel, callback });
  }
  const a = status.authorization;
  if (!a?.url || a.expiresAt <= Date.now()) {
    throw Error('Lượt cấp quyền đã kết thúc. Bấm Chép liên kết Google để bắt đầu lượt mới.');
  }
  let pasted;
  try {
    pasted = new URL(callback);
  } catch {}
  const issued = new URL(a.url).searchParams;
  const target = new URL(issued.get('redirect_uri'));
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    !pasted ||
    pasted.username ||
    pasted.password ||
    pasted.hash ||
    pasted.origin !== target.origin ||
    pasted.pathname !== '/' ||
    target.pathname !== '/' ||
    pasted.searchParams.getAll('state').length !== 1 ||
    pasted.searchParams.get('state') !== issued.get('state')
  ) {
    throw Error(
      'Địa chỉ trả về chưa khớp lượt đang chờ của kênh này. Chép toàn bộ địa chỉ từ lượt Google hiện tại.'
    );
  }
  const q = pasted.searchParams;
  const code = q.get('code');
  const denied = Boolean(q.get('error'));
  if (
    Boolean(code) === denied ||
    q.getAll('code').length > 1 ||
    q.getAll('error').length > 1 ||
    (q.has('iss') && (q.getAll('iss').length !== 1 || q.get('iss') !== 'https://accounts.google.com'))
  ) {
    throw Error('Địa chỉ chưa có mã trả về hợp lệ của Google.');
  }
  let reply;
  try {
    const response = await fetch(new URL('/manual-return', target), {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', 'X-Abyss-Client': '1' },
      body: JSON.stringify({ state: issued.get('state'), code, denied }),
    });
    reply = await response.json();
  } catch {
    /* The automatic callback might already have consumed this return. */
  }
  if (reply && !reply.ok) throw Error(reply.message);
  for (let n = 0; n < 12; n++) {
    const result = await request(url);
    if (result.lastConnection?.id === a.id && result.lastConnection.channels?.length) return result;
    if (!result.authorization) {
      throw Error(result.message || 'Lượt chờ đã kết thúc. Hãy bắt đầu lượt mới.');
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error(
    'App chưa nhận được phản hồi từ lượt Google này. Kiểm tra thời hạn của liên kết rồi thử lại.'
  );
}

export function callbackForm(form, afterSuccess) {
  form.innerHTML =
    '<label>Liên kết Google trả về <input type="text" inputmode="url" autocomplete="off" spellcheck="false" maxlength="8192" placeholder="http://127.0.0.1:…/?state=…"></label> <button type="submit">Hoàn tất kết nối</button><small>Nếu Chrome dừng ở địa chỉ 127.0.0.1 sau khi cấp quyền, dán toàn bộ địa chỉ vào đây.</small><span role="status" aria-live="polite"></span>';
  const input = form.querySelector('input');
  const button = form.querySelector('button');
  const info = form.querySelector('[role=status]');
  let channel = null;
  let version = 0;
  let pending = false;
  function controls() {
    button.disabled = !channel || !input.value.trim() || pending;
    input.disabled = !channel || pending;
  }
  input.oninput = controls;
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    const token = version;
    const callback = input.value.trim();
    input.value = '';
    pending = true;
    controls();
    info.textContent = 'Đang kiểm tra mã trả về với Google…';
    try {
      const result = await completeReturn(channel, callback);
      if (token !== version) return;
      if (result.channel !== channel || !result.lastConnection?.channels?.length) {
        throw Error('App chưa nhận được xác nhận từ Google.');
      }
      const names = result.lastConnection.channels.map(
        id => result.channels.find(c => c.id === id)?.title || id
      );
      info.textContent = 'Đã kết nối ' + names.join(', ') + '. App đang cập nhật số liệu.';
      afterSuccess(result);
    } catch (e) {
      if (token === version) info.textContent = e.message;
    } finally {
      if (token === version) {
        pending = false;
        controls();
      }
    }
  };
  controls();
  return id => {
    if (id === channel) return;
    version++;
    channel = id;
    pending = false;
    input.value = '';
    info.textContent = '';
    controls();
  };
}

export function consentLinks(root) {
  const create = root.querySelector('[data-consent-copy]');
  const box = root.querySelector('[data-consent-box]');
  const input = box.querySelector('input');
  const open = root.querySelector('[data-google-here]');
  const feedback = root.querySelector('[data-consent-status]');
  if (open) open.hidden = /\bElectron\//i.test(navigator.userAgent);
  let channel = null;
  let serial = 0;
  let timer;
  let poll;
  let watchId = '';
  const form = callbackForm(root.querySelector('[data-google-return]'), () => {
    clear();
    feedback.textContent = '';
    clearTimeout(poll);
    watchId = '';
    sessionStorage.removeItem(watchKey());
  });
  const watchKey = () => 'abyss-consent-watch:' + channel?.yt;
  function clear() {
    box.hidden = true;
    input.value = '';
    clearTimeout(timer);
  }
  async function check(ticket = serial) {
    clearTimeout(poll);
    if (!channel?.yt) return;
    const key = watchKey();
    try {
      const s = await request('/api/studio/youtube?channel=' + encodeURIComponent(channel.yt));
      if (ticket !== serial || s.channel !== channel.yt) return;
      if (s.authorization) {
        watchId = s.authorization.id;
        sessionStorage.setItem(key, watchId);
        poll = setTimeout(() => check(ticket), 2000);
      } else {
        const id = watchId || sessionStorage.getItem(key);
        if (!id) return;
        clear();
        watchId = '';
        sessionStorage.removeItem(key);
        feedback.textContent =
          s.lastConnection?.id === id && s.lastConnection.channels.includes(channel.yt)
            ? 'Đã kết nối ' + channel.title + '. App đang cập nhật số liệu.'
            : s.message || 'Lượt chờ đã kết thúc. Bấm Chép liên kết Google để lấy lượt mới.';
      }
    } catch {
      if (ticket === serial && sessionStorage.getItem(key)) {
        poll = setTimeout(() => check(ticket), 4000);
      }
    }
  }
  async function acquire(inThisTab) {
    if (!channel?.yt) return;
    const ticket = ++serial;
    create.disabled = true;
    if (open) open.disabled = true;
    feedback.textContent = 'Đang lấy liên kết Google…';
    try {
      const { authorization: a } = await request('/api/studio/youtube', {
        action: 'authorize',
        channel: channel.yt,
        expected: channel.yt,
      });
      if (ticket !== serial) return;
      if (!a?.url || a.expected !== channel.yt) {
        throw Error('Chưa nhận được liên kết Google cho kênh này.');
      }
      sessionStorage.setItem(watchKey(), a.id);
      check(ticket);
      if (inThisTab) {
        location.assign(a.url);
        return;
      }
      box.hidden = false;
      input.value = a.url;
      clearTimeout(timer);
      timer = setTimeout(() => {
        clear();
        feedback.textContent = 'Liên kết đã hết hạn. Bấm chép để lấy liên kết mới.';
      }, Math.max(0, a.expiresAt - Date.now()));
      const time = new Date(a.expiresAt).toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      try {
        await navigator.clipboard.writeText(a.url);
        if (ticket === serial) {
          feedback.textContent =
            'Đã chép. Dán vào thanh địa chỉ Chrome của kênh trước ' + time + '.';
        }
      } catch {
        if (ticket === serial) {
          input.focus();
          input.select();
          feedback.textContent =
            'Liên kết đã được chọn. Bấm Ctrl+C rồi dán vào Chrome của kênh trước ' + time + '.';
        }
      }
    } catch (e) {
      if (ticket === serial) {
        clear();
        feedback.textContent = e.message;
      }
    } finally {
      if (ticket === serial) {
        create.disabled = false;
        if (open) open.disabled = false;
      }
    }
  }
  create.onclick = () => acquire(false);
  if (open) open.onclick = () => acquire(true);
  const select = selected => {
    if (selected?.id === channel?.id && selected?.yt === channel?.yt) return;
    serial++;
    channel = selected;
    watchId = '';
    clear();
    clearTimeout(poll);
    form(channel?.yt || null);
    feedback.textContent = '';
    create.disabled = !channel?.yt;
    if (open) open.disabled = !channel?.yt;
    if (channel?.yt) check();
  };
  select.refresh = () => check();
  return select;
}

/* ==========================================================================
 * Unified Single-Row Chrome & Proxy Manager (v2)
 * ========================================================================== */

const PROXY_COLORS = [
  { id: 'teal', label: 'Xanh ngọc' },
  { id: 'blue', label: 'Xanh lam' },
  { id: 'violet', label: 'Tím' },
  { id: 'amber', label: 'Hổ phách' },
  { id: 'rose', label: 'Hồng' },
];

const CONNECTION_LABELS = {
  dedicated: { text: 'Chrome riêng', cls: 'is-dedicated', help: 'Áp dụng trực tiếp qua tham số khởi chạy Chrome riêng.' },
  applied: { text: 'Tiện ích đã áp dụng', cls: 'is-ok', help: 'Tiện ích Abyss Proxy đã kết nối và xác nhận proxy.' },
  pending: { text: 'Đang chờ áp dụng', cls: 'is-warn', help: 'Đang chờ tiện ích trong hồ sơ Chrome PC áp dụng cấu hình.' },
  blocked: { text: 'Bị tiện ích khác chặn', cls: 'is-err', help: 'Mở chrome://extensions trong hồ sơ này, tắt VPN/proxy khác và giữ Abyss Proxy bật.' },
  offline: { text: 'Chưa kết nối tiện ích', cls: 'is-muted', help: 'Chưa thấy tiện ích Abyss Proxy kết nối từ hồ sơ PC này.' },
};

const TARGET_LABELS = {
  studio: 'Studio',
  youtube: 'YouTube',
  google: 'Google',
  blank: 'Trống',
};

const esc = v =>
  String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const foldText = value =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('đ', 'd');

function slugifyId(name) {
  return foldText(name)
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_]+$/g, '')
    .slice(0, 44);
}

function parseTagsInput(raw) {
  return [...new Set(String(raw || '').split(',').map(s => s.trim()).filter(Boolean))].slice(0, 16);
}

function countryFlag(code) {
  if (!/^[A-Za-z]{2}$/.test(code || '')) return '🌐';
  const up = code.toUpperCase();
  return String.fromCodePoint(0x1f1e6 + up.charCodeAt(0) - 65, 0x1f1e6 + up.charCodeAt(1) - 65);
}

function formatRam(mb) {
  if (!Number.isFinite(mb) || mb <= 0) return '';
  return mb >= 1024 ? (mb / 1024).toFixed(1).replace('.', ',') + ' GB' : Math.round(mb) + ' MB';
}

function formatClock(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function isValidProxyHost(host) {
  if (!host || host.startsWith('-') || host.endsWith('-')) return false;
  if (host.startsWith('[') && host.endsWith(']')) return /^\[[a-f\d:.]+\]$/i.test(host);
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) && !host.includes('..');
}

function previewSmartProxy(raw) {
  const s = String(raw || '').trim();
  if (!s) return { empty: true };
  if (s.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(s)) {
    return { valid: false, message: 'Chuỗi proxy không được chứa khoảng trắng hoặc ký tự điều khiển.' };
  }
  const text = s.replace(/^socks5h:\/\//i, 'socks5://');
  if (text.includes('://')) {
    const schemeShort =
      /^(https?|socks5):\/\/(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5}):(?<user>[^:@/?#\s\\]+):(?<pass>[^\s]+)$/i.exec(
        text
      );
    if (schemeShort) {
      const scheme = schemeShort[1].toLowerCase();
      const { host, port } = schemeShort.groups;
      const portNum = Number(port);
      if (isValidProxyHost(host) && portNum >= 1 && portNum <= 65535) {
        return { valid: true, protocol: scheme, server: `${scheme}://${host}:${portNum}`, hasAuth: true };
      }
      return { valid: false, message: 'Địa chỉ máy chủ hoặc cổng (1–65535) chưa hợp lệ.' };
    }
    const urlMatch =
      /^(https?|socks5):\/\/(?:(?<login>[^@/?#\s\\]+)@)?(?<host>\[[a-f\d:.]+\]|[\w.-]+):(?<port>\d{1,5})\/?$/i.exec(
        text
      );
    if (!urlMatch) {
      return {
        valid: false,
        message: 'Hỗ trợ http/https/socks5://[user:pass@]host:port hoặc scheme://host:port:user:pass.',
      };
    }
    const { login, host, port } = urlMatch.groups;
    const portNum = Number(port);
    if (!isValidProxyHost(host) || portNum < 1 || portNum > 65535) {
      return { valid: false, message: 'Địa chỉ máy chủ hoặc cổng (1–65535) chưa hợp lệ.' };
    }
    try {
      const u = new URL(text);
      const scheme = u.protocol.slice(0, -1);
      if (login && (!u.username || !u.password)) {
        return { valid: false, message: 'Thiếu tài khoản hoặc mật khẩu trước ký tự @.' };
      }
      return {
        valid: true,
        protocol: scheme,
        server: `${scheme}://${u.hostname}:${portNum}`,
        hasAuth: Boolean(login),
      };
    } catch {
      return { valid: false, message: 'Định dạng URL proxy chưa hợp lệ.' };
    }
  }
  if (text.startsWith('-')) {
    return { valid: false, message: 'Địa chỉ proxy không được bắt đầu bằng dấu gạch ngang.' };
  }
  // Check host:port:user:pass BEFORE user:pass@host:port because password may contain '@' or '#'
  const four =
    /^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5}):(?<user>[^:\s/?#\\]+):(?<pass>[^\s]+)$/i.exec(text);
  if (four) {
    const { host, port } = four.groups;
    const portNum = Number(port);
    if (isValidProxyHost(host) && portNum >= 1 && portNum <= 65535) {
      return { valid: true, protocol: 'http', server: `http://${host}:${portNum}`, hasAuth: true };
    }
  }
  const atIdx = text.lastIndexOf('@');
  if (atIdx > 0) {
    const login = text.slice(0, atIdx);
    const hostPort = text.slice(atIdx + 1);
    const hp = /^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5})$/i.exec(hostPort);
    const colon = login.indexOf(':');
    if (hp && colon > 0 && colon < login.length - 1 && !/[/?#\\]/.test(login.slice(0, colon))) {
      const portNum = Number(hp.groups.port);
      if (isValidProxyHost(hp.groups.host) && portNum >= 1 && portNum <= 65535) {
        return { valid: true, protocol: 'http', server: `http://${hp.groups.host}:${portNum}`, hasAuth: true };
      }
    }
    return { valid: false, message: 'Định dạng user:pass@host:port chưa hợp lệ.' };
  }
  if (!/[/?#\\]/.test(text)) {
    const two = /^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5})$/i.exec(text);
    if (two) {
      const portNum = Number(two.groups.port);
      if (isValidProxyHost(two.groups.host) && portNum >= 1 && portNum <= 65535) {
        return { valid: true, protocol: 'http', server: `http://${two.groups.host}:${portNum}`, hasAuth: false };
      }
    }
  }
  return {
    valid: false,
    message: 'Hỗ trợ: host:port:user:pass · host:port · http://user:pass@host:port · socks5://...',
  };
}

function buildReuseRef(source) {
  if (!source) return null;
  const ref = {
    profileId: source.id,
    revision: source.revision || '',
    hasProxyAuth: Boolean(source.hasProxyAuth),
  };
  if (source.kind === 'existing') ref.profile = source.id;
  else if (source.channelId || source.isDefaultChannelDir) ref.channel = source.channelId || source.id;
  return ref;
}

function normalizeProfile(p) {
  const kind = p.kind === 'existing' ? 'existing' : 'dedicated';
  const running = {
    open: Boolean(p.running?.open),
    pid: p.running?.pid ?? null,
    ramMB: Number(p.running?.ramMB) || 0,
    processCount: Number(p.running?.processCount) || 0,
    sharedProcess: p.running?.sharedProcess ?? kind === 'existing',
    proxyArg: p.running?.proxyArg ?? null,
    proxyDrift: Boolean(p.running?.proxyDrift),
    canClose: p.running?.canClose ?? (kind === 'dedicated' && Boolean(p.running?.open)),
  };
  return {
    id: String(p.id || ''),
    name: String(p.name || p.id || 'Hồ sơ Chrome'),
    email: String(p.email || ''),
    kind,
    directory: p.directory || null,
    dataDir: p.dataDir || null,
    channelId: p.channelId || null,
    channelIds: Array.isArray(p.channelIds) ? p.channelIds : p.channelId ? [p.channelId] : [],
    channelTitle: p.channelTitle || null,
    channelYt: p.channelYt || null,
    proxy: String(p.proxy || ''),
    hasProxyAuth: Boolean(p.hasProxyAuth),
    proxyColor: PROXY_COLORS.some(c => c.id === p.proxyColor) ? p.proxyColor : 'teal',
    connection: p.connection || (kind === 'dedicated' ? 'dedicated' : 'offline'),
    tags: Array.isArray(p.tags) ? p.tags : [],
    note: String(p.note || ''),
    codexAutomation: kind === 'dedicated' && p.codexAutomation === 'draft_only' ? 'draft_only' : 'off',
    lastProxyCheck: p.lastProxyCheck || null,
    running,
    revision: String(p.revision || ''),
    createdAt: p.createdAt || null,
    updatedAt: p.updatedAt || null,
    canClose: p.canClose ?? kind === 'dedicated',
    canDelete: p.canDelete ?? (kind === 'dedicated' && !p.isDefaultChannelDir),
    isDefaultChannelDir: Boolean(p.isDefaultChannelDir),
    sharedWithProfiles: Array.isArray(p.sharedWithProfiles) ? p.sharedWithProfiles : [],
    sharedWithChannels: Array.isArray(p.sharedWithChannels) ? p.sharedWithChannels : [],
  };
}

function synthesizeLegacyInventory(data) {
  const bindings = Array.isArray(data?.bindings) ? data.bindings : [];
  const profiles = Array.isArray(data?.profiles) ? data.profiles : [];
  const list = [];
  for (const b of bindings) {
    if (b.mode === 'dedicated') {
      list.push(
        normalizeProfile({
          id: b.id,
          name: b.title + ' · Chrome riêng',
          kind: 'dedicated',
          channelId: b.id,
          channelIds: [b.id],
          channelTitle: b.title,
          channelYt: data.channel?.id === b.id ? data.channel.yt : null,
          proxy: b.proxy || '',
          hasProxyAuth: b.hasProxyAuth,
          proxyColor: b.proxyColor || 'teal',
          connection: 'dedicated',
          revision: b.revision || '',
          canClose: false,
          canDelete: false,
          isDefaultChannelDir: true,
        })
      );
    }
  }
  for (const p of profiles) {
    const bound = bindings.filter(b => b.mode === 'existing' && b.profile === p.key);
    const primary = bound[0] || null;
    list.push(
      normalizeProfile({
        id: p.key,
        name: p.name,
        email: p.email || '',
        kind: 'existing',
        directory: p.directory,
        channelId: primary?.id || null,
        channelIds: bound.map(b => b.id),
        channelTitle: primary?.title || null,
        channelYt: primary && data.channel?.id === primary.id ? data.channel.yt : null,
        proxy: p.proxy || '',
        hasProxyAuth: p.hasProxyAuth,
        proxyColor: p.proxyColor || 'teal',
        connection: p.connection || 'offline',
        revision: p.revision || '',
        canClose: false,
        canDelete: false,
      })
    );
  }
  return list;
}

function renderSwatchesHtml(selectedColor, attrName = 'data-cm-swatch') {
  return PROXY_COLORS.map(
    c =>
      `<button type="button" class="cm-swatch" ${attrName}="${c.id}" data-color="${c.id}" role="radio" aria-checked="${
        selectedColor === c.id ? 'true' : 'false'
      }" title="${esc(c.label)}" aria-label="Màu ${esc(c.label)}"></button>`
  ).join('');
}

function renderCheckResultHtml(result, compact = false) {
  if (!result) return '';
  if (result.ok) {
    const flag = result.protocol === 'direct' ? '⚡' : countryFlag(result.countryCode);
    const code = result.protocol === 'direct' ? 'Trực tiếp' : result.countryCode || 'OK';
    const ms = Number.isFinite(result.latencyMs) ? Math.round(result.latencyMs) + ' ms' : '';
    const ispShort = result.isp ? String(result.isp).slice(0, compact ? 22 : 42) : '';
    const tooltipParts = [
      result.ip ? 'IP: ' + result.ip : '',
      [result.city, result.country].filter(Boolean).join(', '),
      result.isp ? 'ISP: ' + result.isp : '',
      result.protocol ? 'Giao thức: ' + String(result.protocol).toUpperCase() : '',
      ms ? 'Độ trễ: ' + ms : '',
      result.checkedAt ? 'Kiểm lúc: ' + formatClock(result.checkedAt) : '',
    ].filter(Boolean);
    const pieces = [flag + ' ' + code, ms, ispShort].filter(Boolean);
    return `<span class="cm-check-badge is-ok" title="${esc(tooltipParts.join(' · '))}">${esc(
      pieces.join(' · ')
    )}</span>`;
  }
  const errText = String(result.error || 'Không kết nối được proxy');
  const shortErr = errText.length > (compact ? 26 : 64) ? errText.slice(0, compact ? 25 : 63) + '…' : errText;
  const tooltip = [errText, result.checkedAt ? 'Kiểm lúc: ' + formatClock(result.checkedAt) : '']
    .filter(Boolean)
    .join(' · ');
  return `<span class="cm-check-badge is-err" title="${esc(tooltip)}">✕ ${esc(shortErr)}</span>`;
}

export function chromeManager(root) {
  const el = id => root.querySelector('#chrome-' + id);
  const q = sel => root.querySelector(sel);
  const connect = consentLinks(el('consent'));

  let activeChannel = null;
  let version = 0;
  let authorizationState = '';
  let supportsInventory = false;
  let supportsUnlinkedStudio = true;
  let channels = [];
  let inventory = [];
  let liveStatus = null;
  let rawReply = null;

  let searchQuery = '';
  let activeFilter = 'bound';
  let bulkChecking = false;
  let liveInFlight = false;
  let refreshing = false;
  let feedbackTimer = null;

  const openEditors = new Map();
  const rowBusy = new Map();
  const rowTargets = new Map();

  const kpisEl = el('kpis');
  const tbodyEl = el('tbody');
  const searchEl = el('search');
  const messageEl = el('message');
  const liveBadgeEl = el('live-indicator');
  const codexSummaryEl = el('codex-summary');
  const createBtn = el('btn-create');
  const linkPcBtn = el('btn-link-pc');
  const checkAllBtn = el('btn-check-all');
  const reloadBtn = el('reload');

  const createDialog = el('create-dialog');
  const createForm = el('create-form');
  const linkPcDialog = el('link-pc-dialog');
  const linkPcForm = el('link-pc-form');
  const deleteDialog = el('delete-dialog');
  const deleteForm = el('delete-form');

  // Modal local state
  let createState = { typedProxy: false, reuseProxy: null, customIdEdited: false, checking: false };
  let linkPcState = {
    typedProxy: false,
    colorDirty: false,
    reuseProxy: null,
    baselineProxy: '',
    baselineColor: 'teal',
    checking: false,
  };
  let deleteTargetId = '';

  function setMessage(text, tone = 'info', autoClearMs = 0) {
    clearTimeout(feedbackTimer);
    if (!messageEl) return;
    messageEl.textContent = text || '';
    messageEl.dataset.tone = text ? tone : '';
    if (text && autoClearMs > 0) {
      feedbackTimer = setTimeout(() => {
        if (messageEl.textContent === text) {
          messageEl.textContent = '';
          messageEl.dataset.tone = '';
        }
      }, autoClearMs);
    }
  }

  function channelTitleById(id) {
    if (!id) return '';
    return channels.find(c => c.id === id)?.title || id;
  }

  function computeSharedProxyMap() {
    const byProxy = new Map();
    for (const p of inventory) {
      const key = p.proxy.trim().toLowerCase();
      if (!key) continue;
      if (!byProxy.has(key)) byProxy.set(key, []);
      byProxy.get(key).push(p);
    }
    const result = new Map();
    for (const p of inventory) {
      const key = p.proxy.trim().toLowerCase();
      if (!key) continue;
      const peers = (byProxy.get(key) || []).filter(other => other.id !== p.id);
      const sharedChs = p.sharedWithChannels || [];
      const sharedProfs = p.sharedWithProfiles || [];
      if (!peers.length && !sharedChs.length && !sharedProfs.length) continue;
      const crossChannel =
        sharedChs.length > 0 ||
        p.channelIds.length >= 2 ||
        peers.some(
          other => (other.channelId && p.channelId && other.channelId !== p.channelId) || (other.channelId && !p.channelId)
        );
      const labelSet = new Set([
        ...peers.map(other => other.channelTitle || other.name),
        ...sharedChs.map(cid => channelTitleById(cid)),
        ...sharedProfs.map(pid => {
          const peer = inventory.find(x => x.id === pid);
          return peer?.channelTitle || peer?.name || pid;
        }),
      ]);
      const labels = [...labelSet].filter(Boolean);
      result.set(p.id, { count: Math.max(peers.length, labels.length), crossChannel, labels });
    }
    return result;
  }

  function sortedInventory() {
    const curId = activeChannel?.id || '';
    return [...inventory].sort((a, b) => {
      const rank = p => {
        const isCurrent = curId && (p.channelId === curId || p.channelIds.includes(curId));
        if (isCurrent) return 0;
        if (p.channelId || p.channelIds.length > 0) return 1;
        if (p.kind === 'dedicated' && p.running.open) return 2;
        if (p.kind === 'dedicated') return 3;
        if (p.running.open) return 4;
        if (p.proxy) return 5;
        return 6;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'vi');
    });
  }

  function isMyChannelOrDedicated(p) {
    return Boolean(p.channelId || p.channelIds.length > 0 || p.kind === 'dedicated');
  }

  function matchesFilterAndSearch(p) {
    if (activeFilter === 'bound' && !isMyChannelOrDedicated(p)) return false;
    if (activeFilter === 'running' && !p.running.open) return false;
    if (activeFilter === 'dedicated' && p.kind !== 'dedicated') return false;
    if (activeFilter === 'existing' && p.kind !== 'existing') return false;
    if (activeFilter === 'proxied' && !p.proxy) return false;
    if (searchQuery) {
      const hay = foldText(
        [
          p.name,
          p.email,
          p.id,
          p.directory,
          p.channelTitle,
          p.channelId,
          ...p.tags,
          p.note,
          p.proxy,
          p.lastProxyCheck?.ip,
          p.lastProxyCheck?.country,
          p.lastProxyCheck?.countryCode,
          p.lastProxyCheck?.city,
          p.lastProxyCheck?.isp,
        ].join(' ')
      );
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  }

  function updateFilterCounts() {
    const boundCount = inventory.filter(isMyChannelOrDedicated).length;
    if (activeFilter === 'bound' && boundCount === 0 && inventory.length > 0) {
      activeFilter = 'all';
    }
    const counts = {
      bound: boundCount,
      all: inventory.length,
      running: inventory.filter(p => p.running.open).length,
      dedicated: inventory.filter(p => p.kind === 'dedicated').length,
      existing: inventory.filter(p => p.kind === 'existing').length,
      proxied: inventory.filter(p => Boolean(p.proxy)).length,
    };
    for (const [key, val] of Object.entries(counts)) {
      const node = root.querySelector(`[data-cm-count="${key}"]`);
      if (node) node.textContent = String(val);
    }
    for (const btn of root.querySelectorAll('[data-cm-filter]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.cmFilter === activeFilter));
    }
  }

  function renderKpis() {
    if (!kpisEl) return;
    const dedCount = inventory.filter(p => p.kind === 'dedicated').length;
    const pcCount = inventory.filter(p => p.kind === 'existing').length;
    const openDedicated = inventory.filter(p => p.kind === 'dedicated' && p.running.open);
    const dedOpenCount = liveStatus?.dedicatedOpenCount ?? openDedicated.length;
    const dedRam =
      liveStatus?.dedicatedTotalRamMB ??
      openDedicated.reduce((sum, p) => sum + (Number(p.running.ramMB) || 0), 0);
    const pcLive = liveStatus?.personalChrome || null;
    const proxied = inventory.filter(p => Boolean(p.proxy));
    const healthyProxies = proxied.filter(p => p.lastProxyCheck?.ok === true).length;
    const brokenProxies = proxied.filter(p => p.lastProxyCheck?.ok === false).length;
    const sharedMap = computeSharedProxyMap();
    const sharedCount = [...sharedMap.values()].filter(v => v.crossChannel).length;
    const codexCount = inventory.filter(p => p.kind === 'dedicated' && p.codexAutomation === 'draft_only').length;

    if (codexSummaryEl) {
      codexSummaryEl.textContent =
        codexCount > 0 ? `${codexCount} hồ sơ bật Chỉ nháp` : 'Chưa bật hồ sơ nào (Mặc định Tắt)';
      codexSummaryEl.classList.toggle('is-active', codexCount > 0);
    }

    const pcStatusValue = pcLive
      ? pcLive.open
        ? formatRam(pcLive.ramMB) || 'Đang mở'
        : 'Đang đóng'
      : pcCount
      ? pcCount + ' hồ sơ'
      : '—';
    const pcStatusNote = pcLive
      ? pcLive.open
        ? `${pcLive.processCount || 1} tiến trình chung · Được bảo vệ (không tự đóng)`
        : 'Không chạy tiến trình nền Google Chrome'
      : 'Được bảo vệ · không tự đóng / xóa';

    const proxyNoteParts = [];
    if (healthyProxies) proxyNoteParts.push(`${healthyProxies} hoạt động`);
    if (brokenProxies) proxyNoteParts.push(`${brokenProxies} lỗi`);
    if (sharedCount) proxyNoteParts.push(`⚠ ${sharedCount} trùng IP khác kênh`);
    if (!proxyNoteParts.length) {
      proxyNoteParts.push(proxied.length ? 'Bấm Kiểm tra tất cả proxy' : 'Đang dùng mạng trực tiếp');
    }

    kpisEl.innerHTML =
      `<div class="kpi"><span>Tổng hồ sơ Chrome</span><b>${inventory.length}</b><small class="meta">${dedCount} Chrome riêng · ${pcCount} hồ sơ PC</small></div>` +
      `<div class="kpi"><span>Chrome riêng đang mở</span><b>${dedOpenCount}${
        dedRam > 0 ? ' <small class="cm-kpi-unit">· ' + esc(formatRam(dedRam)) + '</small>' : ''
      }</b><small class="meta">${
        dedOpenCount ? 'Mỗi hồ sơ chạy tách biệt & đóng 1 chạm' : '0 tiến trình Chrome riêng đang chạy'
      }</small></div>` +
      `<div class="kpi"><span>Chrome cá nhân PC</span><b>${esc(pcStatusValue)}</b><small class="meta">${esc(
        pcStatusNote
      )}</small></div>` +
      `<div class="kpi"><span>Proxy đã cấu hình</span><b>${proxied.length}</b><small class="meta${
        brokenProxies || sharedCount ? ' cm-meta-warn' : ''
      }">${esc(proxyNoteParts.join(' · '))}</small></div>`;
  }

  function updateLiveBadge() {
    if (!liveBadgeEl) return;
    if (!supportsInventory) {
      liveBadgeEl.innerHTML = '<i></i> Chế độ tương thích';
      liveBadgeEl.classList.add('is-legacy');
      return;
    }
    liveBadgeEl.classList.remove('is-legacy');
    const stamp = liveStatus?.checkedAt ? formatClock(liveStatus.checkedAt) : '';
    liveBadgeEl.innerHTML = `<i></i> Trực tiếp · 5s${stamp ? ' · ' + esc(stamp) : ''}`;
  }

  function defaultTargetFor(p) {
    const saved = rowTargets.get(p.id);
    if (saved && (saved !== 'google' || p.channelYt)) return saved;
    if (p.channelId && (p.channelYt || supportsUnlinkedStudio)) return 'studio';
    return 'youtube';
  }

  function renderStatusHtml(p) {
    if (p.running.open) {
      if (p.kind === 'dedicated') {
        const ram = formatRam(p.running.ramMB);
        const procTip = p.running.processCount ? `${p.running.processCount} tiến trình` : 'Đang chạy';
        return `<span class="cm-status-pill is-open" title="Đang mở · ${esc(procTip)}${
          p.running.pid ? ' · PID ' + p.running.pid : ''
        }"><i class="cm-dot is-pulse"></i> Đang mở${ram ? ' · ' + esc(ram) : ''}</span>`;
      }
      const pcRam = formatRam(liveStatus?.personalChrome?.ramMB || p.running.ramMB);
      return `<span class="cm-status-pill is-pc-open" title="Chrome cá nhân PC đang mở dùng chung tiến trình Google\\Chrome\\User Data${
        pcRam ? ' (tổng ' + pcRam + ')' : ''
      }. Abyss Studio không tự đóng để bảo vệ tab cá nhân của bạn."><i class="cm-dot is-pc"></i> Đang mở (Chrome PC)</span>`;
    }
    return `<span class="cm-status-pill is-closed"><i class="cm-dot"></i> Đang đóng</span>`;
  }

  function renderConnectionHtml(p) {
    if (p.kind !== 'existing') return '';
    if (!p.proxy && p.connection === 'offline') return '';
    const info = CONNECTION_LABELS[p.connection] || CONNECTION_LABELS.offline;
    return `<span class="cm-conn-pill ${info.cls}" title="${esc(info.help)}">${esc(info.text)}</span>`;
  }

  function renderDriftHtml(p) {
    if (!p.running.proxyDrift) return '';
    return `<span class="cm-drift-pill" title="Proxy vừa đổi khi Chrome riêng đang mở. Bấm Đóng rồi Mở lại để áp dụng proxy mới.">⚠ Cần mở lại để đổi proxy</span>`;
  }

  function renderToggleHtml(p) {
    const busy = rowBusy.get(p.id);
    const target = defaultTargetFor(p);
    const canStudio = Boolean(p.channelYt || supportsUnlinkedStudio);
    const targetOptions = [
      ...(canStudio ? [['studio', TARGET_LABELS.studio]] : []),
      ['youtube', TARGET_LABELS.youtube],
      ...(p.channelYt ? [['google', TARGET_LABELS.google]] : []),
      ['blank', TARGET_LABELS.blank],
    ]
      .map(([val, lbl]) => `<option value="${val}"${val === target ? ' selected' : ''}>${lbl}</option>`)
      .join('');
    const targetSelect = `<select class="cm-target-select" data-cm-target="${esc(
      p.id
    )}" aria-label="Trang mở cho ${esc(p.name)}"${busy ? ' disabled' : ''}>${targetOptions}</select>`;

    if (p.kind === 'dedicated') {
      if (p.running.open && p.canClose) {
        return (
          `<button type="button" class="cm-btn-close" data-cm-action="close" data-cm-id="${esc(p.id)}"${
            busy ? ' disabled' : ''
          }>${busy === 'closing' ? 'Đang đóng…' : 'Đóng'}</button>` +
          `<button type="button" class="cm-btn-ghost" data-cm-action="open" data-cm-id="${esc(
            p.id
          )}" title="Mở thêm tab ${esc(TARGET_LABELS[target] || 'Studio')} trong cửa sổ này"${
            busy ? ' disabled' : ''
          }>${busy === 'opening' ? '…' : '+ ' + esc(TARGET_LABELS[target] || 'Studio')}</button>`
        );
      }
      return (
        targetSelect +
        `<button type="button" class="cm-btn-open" data-cm-action="open" data-cm-id="${esc(p.id)}"${
          busy ? ' disabled' : ''
        }>${busy === 'opening' ? 'Đang mở…' : 'Mở'}</button>`
      );
    }

    // Existing PC Chrome profile: never show Close button!
    return (
      targetSelect +
      `<button type="button" class="cm-btn-open is-pc" data-cm-action="open" data-cm-id="${esc(
        p.id
      )}" title="Mở trong hồ sơ Chrome PC (${esc(p.directory || p.name)})"${busy ? ' disabled' : ''}>${
        busy === 'opening' ? 'Đang mở…' : 'Mở ' + esc(TARGET_LABELS[target] || 'Studio')
      }</button>`
    );
  }

  function renderProfileRowHtml(p, sharedMap) {
    const isSelected = Boolean(activeChannel?.id && (p.channelId === activeChannel.id || p.channelIds.includes(activeChannel.id)));
    const editor = openEditors.get(p.id);
    const busy = rowBusy.get(p.id);
    const shared = sharedMap.get(p.id);

    const kindBadge =
      p.kind === 'dedicated'
        ? `<span class="cm-kind-badge is-dedicated">Chrome riêng</span>`
        : `<span class="cm-kind-badge is-existing" title="Hồ sơ cá nhân trong Google\\Chrome\\User Data (${esc(
            p.directory || ''
          )}) — được bảo vệ, không tự đóng/xóa">Hồ sơ PC${p.directory ? ' · ' + esc(p.directory) : ''}</span>`;

    const channelPill = p.channelId
      ? `<a class="cm-channel-pill${isSelected ? ' is-current' : ''}" href="/control-room?channel=${encodeURIComponent(
          p.channelId
        )}#chrome" title="Chuyển sang kênh ${esc(p.channelTitle || channelTitleById(p.channelId))}">${esc(
          p.channelTitle || channelTitleById(p.channelId)
        )}</a>`
      : `<span class="cm-channel-pill is-unbound">Chưa gắn kênh</span>`;

    const extraChannels =
      p.channelIds.length > 1
        ? `<span class="cm-tag" title="${esc(p.channelIds.map(channelTitleById).join(', '))}">+${
            p.channelIds.length - 1
          } kênh</span>`
        : '';

    const codexBadge =
      p.codexAutomation === 'draft_only'
        ? `<span class="cm-codex-badge" title="Cho phép Codex chuẩn bị bản nháp / A/B thumbnail / End Screen khi cửa sổ này đang đóng (chặn Publish)">Codex · Nháp</span>`
        : '';

    const emailHtml = p.email
      ? `<span class="cm-note" title="Tài khoản Google của hồ sơ Chrome này">${esc(p.email)}</span>`
      : '';
    const tagsHtml = p.tags.length
      ? p.tags.map(t => `<span class="cm-tag">#${esc(t)}</span>`).join('')
      : '';
    const noteHtml = p.note ? `<span class="cm-note" title="${esc(p.note)}">${esc(p.note)}</span>` : '';

    // Proxy cell content
    const proxyMainHtml = p.proxy
      ? `<div class="cm-proxy-line">` +
        `<span class="cm-color-dot" data-color="${esc(p.proxyColor)}" title="Màu nhận diện"></span>` +
        `<code class="cm-proxy-addr" title="${esc(p.proxy)}">${esc(p.proxy)}</code>` +
        (p.hasProxyAuth ? `<span class="cm-auth-chip" title="Đã mã hóa tài khoản proxy bằng Windows DPAPI">Có TK</span>` : '') +
        `</div>`
      : `<div class="cm-proxy-line"><span class="cm-direct-label">Mạng trực tiếp</span></div>`;

    const sharedWarnHtml = shared
      ? `<span class="cm-shared-warn${shared.crossChannel ? ' is-high' : ''}" title="${esc(
          (shared.crossChannel
            ? 'Cảnh báo: Nhiều kênh đang dùng chung 1 địa chỉ IP proxy ('
            : 'Proxy đang dùng chung với ') +
            shared.labels.join(', ') +
            (shared.crossChannel ? '). Nên gán 1 IP cố định riêng cho mỗi kênh.' : '.')
        )}">⚠ Trùng IP: ${esc(shared.labels.slice(0, 2).join(', '))}${
          shared.labels.length > 2 ? ' +' + (shared.labels.length - 2) : ''
        }</span>`
      : '';

    const checkResultHtml =
      busy === 'checking'
        ? `<span class="cm-check-badge is-checking">Đang đo proxy…</span>`
        : renderCheckResultHtml(p.lastProxyCheck, true);

    const deleteBtnHtml =
      p.kind === 'dedicated' && p.canDelete
        ? `<button type="button" class="cm-icon-btn cm-btn-delete" data-cm-action="delete" data-cm-id="${esc(
            p.id
          )}" data-cm-live="delete" title="${
            p.running.open ? 'Đóng Chrome riêng trước khi xóa' : 'Xóa hồ sơ Chrome riêng'
          }" aria-label="Xóa ${esc(p.name)}"${p.running.open || busy ? ' disabled' : ''}>✕</button>`
        : '';

    return (
      `<tr class="cm-row${isSelected ? ' is-selected-channel' : ''}${p.running.open ? ' is-running' : ''}${
        editor ? ' has-drawer' : ''
      }" data-cm-id="${esc(p.id)}">` +
      `<td class="cm-cell-profile">` +
      `<div class="cm-profile-top">` +
      `<span data-cm-live="status">${renderStatusHtml(p)}</span>` +
      `<strong class="cm-profile-name" title="${esc(p.id)}">${esc(p.name)}</strong>` +
      kindBadge +
      channelPill +
      extraChannels +
      codexBadge +
      `</div>` +
      `<div class="cm-profile-sub">` +
      `<span data-cm-live="drift">${renderDriftHtml(p)}</span>` +
      emailHtml +
      tagsHtml +
      noteHtml +
      `</div>` +
      `</td>` +
      `<td class="cm-cell-proxy">` +
      `<div class="cm-proxy-cell-grid">` +
      `<div class="cm-proxy-info">` +
      proxyMainHtml +
      `<div class="cm-proxy-meta">` +
      `<span data-cm-live="proxy-check">${checkResultHtml}</span>` +
      `<span data-cm-live="connection">${renderConnectionHtml(p)}</span>` +
      sharedWarnHtml +
      `</div>` +
      `</div>` +
      `<div class="cm-proxy-tools">` +
      `<button type="button" class="cm-icon-btn" data-cm-action="check-proxy" data-cm-id="${esc(
        p.id
      )}" title="Kiểm tra proxy & IP ngay (1 chạm)" aria-label="Kiểm tra proxy của ${esc(p.name)}"${
        busy === 'checking' || !supportsInventory ? ' disabled' : ''
      }><svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/ui-icons.svg#radar"></use></svg></button>` +
      `<button type="button" class="cm-btn-inline${
        editor?.tab === 'proxy' ? ' is-active' : ''
      }" data-cm-action="toggle-proxy" data-cm-id="${esc(p.id)}" aria-expanded="${
        editor?.tab === 'proxy' ? 'true' : 'false'
      }">${p.proxy ? 'Sửa proxy' : 'Thêm proxy'}</button>` +
      `</div>` +
      `</div>` +
      `</td>` +
      `<td class="cm-cell-actions">` +
      `<div class="cm-actions-row">` +
      `<div class="cm-toggle-group" data-cm-live="toggle">${renderToggleHtml(p)}</div>` +
      `<div class="cm-row-utils">` +
      `<button type="button" class="cm-btn-inline${
        editor?.tab === 'meta' ? ' is-active' : ''
      }" data-cm-action="toggle-meta" data-cm-id="${esc(p.id)}" aria-expanded="${
        editor?.tab === 'meta' ? 'true' : 'false'
      }" title="Sửa tên, kênh gắn, tags, ghi chú và Codex Studio">Sửa</button>` +
      deleteBtnHtml +
      `</div>` +
      `</div>` +
      `</td>` +
      `</tr>`
    );
  }

  function reuseOptionsHtml(excludeId) {
    const counts = new Map();
    for (const p of inventory) {
      if (!p.proxy) continue;
      const key = p.proxy.trim().toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const sources = inventory.filter(p => p.proxy && p.id !== excludeId);
    if (!sources.length) return '';
    return (
      `<option value="">Dùng lại proxy đã lưu…</option>` +
      sources
        .map(s => {
          const cnt = counts.get(s.proxy.trim().toLowerCase()) || 1;
          const label =
            `${s.name} · ${s.proxy}` +
            (s.hasProxyAuth ? ' · Có TK' : '') +
            (cnt > 1 ? ` (${cnt} hồ sơ)` : '');
          return `<option value="${esc(s.id)}">${esc(label)}</option>`;
        })
        .join('')
    );
  }

  function channelOptionsHtml(selectedChannelId, currentProfileId) {
    const ownerByChannel = new Map();
    for (const p of inventory) {
      if (p.channelId && p.id !== currentProfileId) ownerByChannel.set(p.channelId, p.name);
    }
    return (
      `<option value="">— Chưa gắn kênh —</option>` +
      channels
        .map(c => {
          const other = ownerByChannel.get(c.id);
          const suffix = other ? ` (đang gắn: ${other})` : '';
          return `<option value="${esc(c.id)}"${c.id === selectedChannelId ? ' selected' : ''}>${esc(
            c.title + suffix
          )}</option>`;
        })
        .join('')
    );
  }

  function renderDrawerHtml(p, editor) {
    const reuseOpts = reuseOptionsHtml(p.id);
    const isProxyTab = editor.tab === 'proxy';

    const tabsHtml =
      `<div class="cm-drawer-head">` +
      `<div class="cm-drawer-tabs" role="tablist">` +
      `<button type="button" role="tab" aria-selected="${isProxyTab}" class="cm-tab${
        isProxyTab ? ' is-active' : ''
      }" data-cm-drawer-tab="proxy" data-cm-id="${esc(p.id)}">Proxy &amp; Mạng</button>` +
      `<button type="button" role="tab" aria-selected="${!isProxyTab}" class="cm-tab${
        !isProxyTab ? ' is-active' : ''
      }" data-cm-drawer-tab="meta" data-cm-id="${esc(p.id)}">Hồ sơ · Kênh · Codex</button>` +
      `</div>` +
      `<button type="button" class="cm-icon-btn" data-cm-action="close-drawer" data-cm-id="${esc(
        p.id
      )}" aria-label="Đóng khung chỉnh sửa">✕</button>` +
      `</div>`;

    let bodyHtml = '';
    if (isProxyTab) {
      const parsed = editor.typedProxy ? previewSmartProxy(editor.proxyValue) : null;
      let hintHtml = 'Dán nhanh <code>host:port:user:pass</code>, <code>host:port</code>, <code>http://user:pass@host:port</code> hoặc <code>socks5://...</code>.';
      if (editor.reuseProxy) {
        const src = inventory.find(x => x.id === editor.reuseProxy.profileId);
        hintHtml = `Đang dùng lại proxy từ <b>${esc(src?.name || editor.reuseProxy.profileId)}</b>${
          editor.reuseProxy.hasProxyAuth ? ' (giữ nguyên tài khoản mã hóa DPAPI)' : ''
        }.`;
      } else if (parsed && !parsed.empty) {
        hintHtml = parsed.valid
          ? `<span class="cm-hint-ok">Nhận diện: ${esc(parsed.protocol.toUpperCase())} · <code>${esc(
              parsed.server
            )}</code>${parsed.hasAuth ? ' · Có tài khoản (mã hóa DPAPI)' : ''}</span>`
          : `<span class="cm-hint-warn">${esc(parsed.message)}</span>`;
      } else if (p.hasProxyAuth && !editor.typedProxy && !editor.clearedProxy && p.proxy) {
        hintHtml = 'Đang lưu tài khoản proxy được mã hóa DPAPI. Để nguyên ô nhập để giữ tài khoản cũ, hoặc dán chuỗi mới để thay.';
      }

      const extHtml =
        p.kind === 'existing'
          ? `<div class="cm-ext-bar">` +
            `<div><strong>Tiện ích Abyss Proxy (Chrome PC):</strong> <span class="cm-ext-status">${esc(
              (CONNECTION_LABELS[p.connection] || CONNECTION_LABELS.offline).help
            )}</span></div>` +
            `<button type="button" data-cm-action="install-ext" data-cm-id="${esc(p.id)}"${
              editor.saving ? ' disabled' : ''
            }>Cài tiện ích cho hồ sơ</button>` +
            (editor.extensionOpen && editor.extensionDir
              ? `<div class="cm-ext-install"><p>Trong <b>${esc(p.name)}${
                  p.directory ? ' · ' + esc(p.directory) : ''
                }</b>, mở <code>chrome://extensions</code> → bật <b>Chế độ nhà phát triển</b> → <b>Tải tiện ích đã giải nén</b> → dán đường dẫn:</p>` +
                `<div class="cm-proxy-input-row"><input type="text" readonly value="${esc(
                  editor.extensionDir
                )}" data-cm-ext-path="${esc(p.id)}"><button type="button" data-cm-action="copy-ext" data-cm-id="${esc(
                  p.id
                )}">Chép đường dẫn</button></div></div>`
              : '') +
            `</div>`
          : '';

      bodyHtml =
        `<div class="cm-drawer-proxy">` +
        `<div class="cm-drawer-grid">` +
        `<div class="cm-field-grow">` +
        `<div class="cm-proxy-box-head">` +
        `<label for="cm-ep-${esc(p.id)}">Địa chỉ Proxy (${esc(p.name)})</label>` +
        (reuseOpts
          ? `<select class="cm-reuse-select" data-cm-editor-reuse="${esc(p.id)}" aria-label="Dùng lại proxy đã lưu">${reuseOpts}</select>`
          : '') +
        `</div>` +
        `<div class="cm-proxy-input-row">` +
        `<input id="cm-ep-${esc(p.id)}" data-cm-editor-proxy="${esc(p.id)}" type="${
          editor.proxyVisible ? 'text' : 'password'
        }" autocomplete="off" spellcheck="false" maxlength="2048" value="${esc(
          editor.proxyValue
        )}" placeholder="host:port:user:pass hoặc http://user:pass@host:port hoặc socks5://...">` +
        `<button type="button" data-cm-action="toggle-secret" data-cm-id="${esc(p.id)}" aria-pressed="${
          editor.proxyVisible ? 'true' : 'false'
        }">${editor.proxyVisible ? 'Ẩn' : 'Hiện'}</button>` +
        `</div>` +
        `<small class="cm-hint" data-cm-editor-hint="${esc(p.id)}">${hintHtml}</small>` +
        `</div>` +
        `<div class="cm-drawer-color">` +
        `<span class="cm-field-label">Màu nhận diện</span>` +
        `<div class="cm-swatches" role="radiogroup" aria-label="Màu proxy">${renderSwatchesHtml(
          editor.proxyColor,
          `data-cm-editor-color="${esc(p.id)}" data-swatch-val`
        )}</div>` +
        `</div>` +
        `</div>` +
        `<div class="cm-drawer-actions">` +
        `<button type="button" data-cm-action="editor-check" data-cm-id="${esc(p.id)}"${
          editor.checking || editor.saving || !supportsInventory ? ' disabled' : ''
        }>${editor.checking ? 'Đang kiểm tra…' : 'Check thử'}</button>` +
        `<button type="button" class="btn-primary" data-cm-action="save-proxy" data-cm-id="${esc(p.id)}"${
          editor.saving ? ' disabled' : ''
        }>${editor.saving ? 'Đang lưu…' : 'Lưu proxy'}</button>` +
        `<button type="button" class="cm-btn-subtle-danger" data-cm-action="clear-proxy" data-cm-id="${esc(p.id)}"${
          editor.saving || (!p.proxy && !editor.proxyValue) ? ' disabled' : ''
        }>Bỏ proxy</button>` +
        `<div class="cm-drawer-check-out" data-cm-editor-check="${esc(p.id)}">${
          editor.checkPreview ? renderCheckResultHtml(editor.checkPreview, false) : ''
        }</div>` +
        `</div>` +
        extHtml +
        (editor.error ? `<p class="cm-dialog-error" role="alert">${esc(editor.error)}</p>` : '') +
        `</div>`;
    } else {
      const codexFieldHtml =
        p.kind === 'dedicated'
          ? `<label class="cm-field">Ủy quyền Codex Studio` +
            `<select data-cm-meta-codex="${esc(p.id)}">` +
            `<option value="off"${editor.codexAutomation === 'off' ? ' selected' : ''}>Tắt (Mặc định)</option>` +
            `<option value="draft_only"${
              editor.codexAutomation === 'draft_only' ? ' selected' : ''
            }>Chỉ nháp (draft_only)</option>` +
            `</select>` +
            `<small class="cm-hint">Chỉ dùng cho A/B thumbnail, End Screen &amp; Bản nháp khi Chrome riêng đang đóng. Luôn chặn Publish.</small>` +
            `</label>`
          : `<div class="cm-field"><span class="cm-field-label">Ủy quyền Codex Studio</span>` +
            `<div class="cm-locked-field">🔒 Đã khóa Tắt · Bảo vệ Chrome cá nhân PC (${esc(
              p.directory || 'User Data'
            )})</div>` +
            `<small class="cm-hint">Hồ sơ PC không bao giờ được Codex tự động điều khiển hoặc tự đóng.</small></div>`;

      bodyHtml =
        `<div class="cm-drawer-meta">` +
        `<div class="cm-form-grid">` +
        `<label class="cm-field">Tên hiển thị` +
        `<input type="text" maxlength="80" data-cm-meta-name="${esc(p.id)}" value="${esc(editor.name)}">` +
        `</label>` +
        `<label class="cm-field">Gắn với kênh Abyss` +
        `<select data-cm-meta-channel="${esc(p.id)}">${channelOptionsHtml(editor.channelId, p.id)}</select>` +
        `</label>` +
        `<label class="cm-field">Thẻ tag (phân tách bằng dấu phẩy)` +
        `<input type="text" maxlength="160" data-cm-meta-tags="${esc(p.id)}" value="${esc(
          editor.tagsText
        )}" placeholder="vd: us, residential, studio">` +
        `</label>` +
        codexFieldHtml +
        `</div>` +
        `<label class="cm-field">Ghi chú ngắn` +
        `<input type="text" maxlength="240" data-cm-meta-note="${esc(p.id)}" value="${esc(
          editor.note
        )}" placeholder="Thông tin proxy, tài khoản, hạn sử dụng…">` +
        `</label>` +
        `<div class="cm-drawer-actions">` +
        `<button type="button" class="btn-primary" data-cm-action="save-meta" data-cm-id="${esc(p.id)}"${
          editor.saving ? ' disabled' : ''
        }>${editor.saving ? 'Đang lưu…' : 'Lưu thông tin'}</button>` +
        `<button type="button" data-cm-action="close-drawer" data-cm-id="${esc(p.id)}">Hủy</button>` +
        (p.kind === 'existing'
          ? `<button type="button" class="cm-btn-ghost" data-cm-drawer-tab="proxy" data-cm-id="${esc(
              p.id
            )}">Tiện ích &amp; Proxy PC →</button>`
          : '') +
        (p.dataDir ? `<span class="cm-path-chip" title="${esc(p.dataDir)}">📁 ${esc(p.id)}</span>` : '') +
        `</div>` +
        (editor.error ? `<p class="cm-dialog-error" role="alert">${esc(editor.error)}</p>` : '') +
        `</div>`;
    }

    return `<tr class="cm-drawer-row" data-cm-drawer-for="${esc(p.id)}"><td colspan="3"><div class="cm-drawer-card">${tabsHtml}${bodyHtml}</div></td></tr>`;
  }

  function snapshotOpenEditorsFromDom() {
    for (const [id, ed] of openEditors) {
      const drawer = tbodyEl?.querySelector(`tr.cm-drawer-row[data-cm-drawer-for="${CSS.escape(id)}"]`);
      if (!drawer) continue;
      const proxyInput = drawer.querySelector(`[data-cm-editor-proxy]`);
      if (proxyInput) ed.proxyValue = proxyInput.value;
      const nameInput = drawer.querySelector(`[data-cm-meta-name]`);
      if (nameInput) ed.name = nameInput.value;
      const chSel = drawer.querySelector(`[data-cm-meta-channel]`);
      if (chSel) ed.channelId = chSel.value;
      const tagsInput = drawer.querySelector(`[data-cm-meta-tags]`);
      if (tagsInput) ed.tagsText = tagsInput.value;
      const noteInput = drawer.querySelector(`[data-cm-meta-note]`);
      if (noteInput) ed.note = noteInput.value;
      const codexSel = drawer.querySelector(`[data-cm-meta-codex]`);
      if (codexSel) ed.codexAutomation = codexSel.value;
    }
  }

  function createEditorState(p, tab) {
    return {
      tab,
      proxyValue: p.proxy || '',
      proxyColor: p.proxyColor || 'teal',
      proxyVisible: false,
      typedProxy: false,
      clearedProxy: false,
      reuseProxy: null,
      checking: false,
      checkPreview: null,
      extensionDir: '',
      extensionOpen: false,
      name: p.name,
      channelId: p.channelId || '',
      tagsText: p.tags.join(', '),
      note: p.note || '',
      codexAutomation: p.codexAutomation || 'off',
      saving: false,
      error: '',
    };
  }

  function rerenderDrawer(id) {
    const p = inventory.find(x => x.id === id);
    const ed = openEditors.get(id);
    if (!tbodyEl || !p) return;
    const row = tbodyEl.querySelector(`tr.cm-row[data-cm-id="${CSS.escape(id)}"]`);
    const existing = tbodyEl.querySelector(`tr.cm-drawer-row[data-cm-drawer-for="${CSS.escape(id)}"]`);
    if (!ed) {
      if (existing) existing.remove();
      if (row) {
        row.classList.remove('has-drawer');
        for (const b of row.querySelectorAll('[data-cm-action="toggle-proxy"], [data-cm-action="toggle-meta"]')) {
          b.classList.remove('is-active');
          b.setAttribute('aria-expanded', 'false');
        }
      }
      return;
    }
    if (row) {
      row.classList.add('has-drawer');
      const pBtn = row.querySelector('[data-cm-action="toggle-proxy"]');
      const mBtn = row.querySelector('[data-cm-action="toggle-meta"]');
      if (pBtn) {
        pBtn.classList.toggle('is-active', ed.tab === 'proxy');
        pBtn.setAttribute('aria-expanded', String(ed.tab === 'proxy'));
      }
      if (mBtn) {
        mBtn.classList.toggle('is-active', ed.tab === 'meta');
        mBtn.setAttribute('aria-expanded', String(ed.tab === 'meta'));
      }
      const tpl = document.createElement('template');
      tpl.innerHTML = renderDrawerHtml(p, ed);
      const nextDrawer = tpl.content.firstElementChild;
      if (existing) existing.replaceWith(nextDrawer);
      else row.after(nextDrawer);
    }
  }

  function renderTable() {
    if (!tbodyEl) return;
    snapshotOpenEditorsFromDom();
    updateFilterCounts();
    renderKpis();
    updateLiveBadge();

    const sharedMap = computeSharedProxyMap();
    const visible = sortedInventory().filter(matchesFilterAndSearch);
    if (!visible.length) {
      const msg = inventory.length
        ? 'Không có hồ sơ nào khớp bộ lọc hoặc từ khóa tìm kiếm.'
        : 'Chưa có hồ sơ Chrome nào. Bấm "+ Tạo Chrome riêng" để khởi tạo hồ sơ cách ly đầu tiên.';
      tbodyEl.innerHTML = `<tr><td colspan="3" class="cm-empty-cell">${esc(msg)}</td></tr>`;
      return;
    }

    const html = [];
    for (const p of visible) {
      html.push(renderProfileRowHtml(p, sharedMap));
      const ed = openEditors.get(p.id);
      if (ed) html.push(renderDrawerHtml(p, ed));
    }
    tbodyEl.innerHTML = html.join('');
  }

  // Targeted in-place DOM patch for 5s live polling & proxy checks — NEVER touches open drawers!
  function patchRowLive(id, { includeToggle = true, includeCheck = false } = {}) {
    if (!tbodyEl) return;
    const p = inventory.find(x => x.id === id);
    const row = tbodyEl.querySelector(`tr.cm-row[data-cm-id="${CSS.escape(id)}"]`);
    if (!p || !row) return;
    row.classList.toggle('is-running', Boolean(p.running.open));

    const statusSlot = row.querySelector('[data-cm-live="status"]');
    if (statusSlot) statusSlot.innerHTML = renderStatusHtml(p);

    const driftSlot = row.querySelector('[data-cm-live="drift"]');
    if (driftSlot) driftSlot.innerHTML = renderDriftHtml(p);

    const connSlot = row.querySelector('[data-cm-live="connection"]');
    if (connSlot) connSlot.innerHTML = renderConnectionHtml(p);

    if (includeCheck) {
      const checkSlot = row.querySelector('[data-cm-live="proxy-check"]');
      if (checkSlot) {
        checkSlot.innerHTML =
          rowBusy.get(id) === 'checking'
            ? `<span class="cm-check-badge is-checking">Đang đo proxy…</span>`
            : renderCheckResultHtml(p.lastProxyCheck, true);
      }
      const checkBtn = row.querySelector('[data-cm-action="check-proxy"]');
      if (checkBtn) checkBtn.disabled = rowBusy.get(id) === 'checking' || !supportsInventory;
    }

    if (includeToggle) {
      const toggleSlot = row.querySelector('[data-cm-live="toggle"]');
      const activeEl = document.activeElement;
      const focusInsideToggle = toggleSlot && activeEl && toggleSlot.contains(activeEl);
      if (toggleSlot && !focusInsideToggle) {
        const nextHtml = renderToggleHtml(p);
        if (toggleSlot.dataset.sig !== nextHtml) {
          toggleSlot.innerHTML = nextHtml;
          toggleSlot.dataset.sig = nextHtml;
        }
      }
    }

    const delBtn = row.querySelector('[data-cm-live="delete"]');
    if (delBtn) {
      delBtn.disabled = Boolean(p.running.open || rowBusy.get(id));
      delBtn.title = p.running.open ? 'Đóng Chrome riêng trước khi xóa' : 'Xóa hồ sơ Chrome riêng';
    }
  }

  function applyState(data, { preserveOpenDrawers = false } = {}) {
    rawReply = data;
    supportsInventory = Boolean(data?.supportsInventory && Array.isArray(data.inventory));
    supportsUnlinkedStudio = data?.supportsUnlinkedStudio !== false;
    channels = Array.isArray(data?.channels)
      ? data.channels
      : Array.isArray(data?.bindings)
      ? data.bindings.map(b => ({ id: b.id, title: b.title, yt: data.channel?.id === b.id ? data.channel.yt : null }))
      : [];
    inventory = supportsInventory ? data.inventory.map(normalizeProfile) : synthesizeLegacyInventory(data);
    liveStatus = data?.liveStatus || liveStatus;

    // Prune editors for deleted profiles
    for (const id of [...openEditors.keys()]) {
      if (!inventory.some(p => p.id === id)) openEditors.delete(id);
    }

    if (createBtn) createBtn.disabled = !supportsInventory;
    if (linkPcBtn) linkPcBtn.disabled = !supportsInventory || !inventory.some(p => p.kind === 'existing');
    if (checkAllBtn) checkAllBtn.disabled = !supportsInventory || bulkChecking;

    if (preserveOpenDrawers && openEditors.size > 0) {
      updateFilterCounts();
      renderKpis();
      updateLiveBadge();
      for (const p of inventory) patchRowLive(p.id, { includeToggle: true, includeCheck: true });
    } else {
      renderTable();
    }
  }

  async function pollLive(fresh = false) {
    if (liveInFlight || !supportsInventory || !activeChannel) return;
    if (!fresh && (root.hidden || document.hidden)) return;
    liveInFlight = true;
    try {
      const live = await request(endpoint + '/live' + (fresh ? '?fresh=1' : ''), null, profileOrigin);
      liveStatus = live;
      const byId = live?.byId || {};
      for (const p of inventory) {
        const entry = byId[p.id];
        if (!entry) continue;
        p.running = {
          ...p.running,
          open: Boolean(entry.open),
          pid: entry.pid ?? null,
          ramMB: Number(entry.ramMB) || 0,
          processCount: Number(entry.processCount) || 0,
          sharedProcess: entry.sharedProcess ?? p.kind === 'existing',
          proxyArg: entry.proxyArg ?? null,
          proxyDrift: Boolean(entry.proxyDrift),
          canClose: entry.canClose ?? (p.kind === 'dedicated' && Boolean(entry.open)),
        };
        if (entry.connection) p.connection = entry.connection;
      }
      renderKpis();
      updateFilterCounts();
      updateLiveBadge();
      for (const p of inventory) patchRowLive(p.id, { includeToggle: true, includeCheck: false });
    } catch {
      // Silent retry on next 5s tick to avoid noisy banner while idling.
    } finally {
      liveInFlight = false;
    }
  }

  // Start single 5s live polling loop (active ONLY when #chrome is visible)
  setInterval(() => {
    if (!root.hidden && !document.hidden && activeChannel && supportsInventory) {
      pollLive(false);
    }
  }, 5000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !root.hidden && activeChannel && supportsInventory) {
      pollLive(false);
    }
  });

  // =========================================================================
  // Row Actions (Open, Close, Proxy Check, Inline Proxy & Meta Editors)
  // =========================================================================

  async function handleOpen(id) {
    const p = inventory.find(x => x.id === id);
    if (!p || rowBusy.has(id)) return;
    const target = defaultTargetFor(p);
    rowBusy.set(id, 'opening');
    patchRowLive(id, { includeToggle: true });
    setMessage('');
    try {
      const payload = supportsInventory
        ? { profileId: p.id, target, ...(p.channelId ? { channel: p.channelId } : {}) }
        : { channel: p.channelId || activeChannel?.id, revision: rawReply?.settings?.revision, target };
      const res = await launchChannelChrome(payload);
      if (target === 'google') connect.refresh();
      const pv = res.proxyVerified;
      const proxySuffix = pv?.ip ? ` · Proxy HTTPS OK (${pv.ip}${pv.countryCode ? ' · ' + pv.countryCode : ''}${pv.latencyMs ? ' · ' + pv.latencyMs + 'ms' : ''})` : '';
      setMessage(
        res.waitingForProxy
          ? `Đã mở ${p.name}. Làm theo hướng dẫn trong cửa sổ Chrome — YouTube Studio sẽ tự mở khi tiện ích xác nhận proxy.`
          : `Đã mở ${TARGET_LABELS[target] || 'YouTube Studio'} trong hồ sơ "${p.name}"${proxySuffix}.`,
        'ok',
        6500
      );
      setTimeout(() => pollLive(true), 900);
      setTimeout(() => pollLive(true), 2600);
    } catch (e) {
      setMessage(e.message, 'error');
    } finally {
      rowBusy.delete(id);
      patchRowLive(id, { includeToggle: true });
    }
  }

  async function handleClose(id) {
    const p = inventory.find(x => x.id === id);
    if (!p || rowBusy.has(id)) return;
    if (p.kind === 'existing') {
      setMessage(
        'Không thể tự đóng hồ sơ Chrome cá nhân PC vì mọi hồ sơ dùng chung tiến trình Google\\Chrome\\User Data. Hãy đóng trực tiếp trên Chrome.',
        'warn'
      );
      return;
    }
    rowBusy.set(id, 'closing');
    patchRowLive(id, { includeToggle: true });
    setMessage('');
    try {
      const res = await request(endpoint + '/close', { profileId: p.id }, profileOrigin);
      const freed = res.freedRamMB ? ` (giải phóng ~${formatRam(res.freedRamMB)})` : '';
      setMessage(
        res.alreadyClosed
          ? `Hồ sơ "${p.name}" đã được đóng trước đó.`
          : `Đã đóng Chrome riêng "${p.name}"${freed}.`,
        'ok',
        6000
      );
      await pollLive(true);
    } catch (e) {
      setMessage(e.message, 'error');
    } finally {
      rowBusy.delete(id);
      patchRowLive(id, { includeToggle: true });
    }
  }

  async function handleRowCheckProxy(id) {
    const p = inventory.find(x => x.id === id);
    if (!p || !supportsInventory || rowBusy.get(id) === 'checking') return;
    rowBusy.set(id, 'checking');
    patchRowLive(id, { includeToggle: false, includeCheck: true });
    try {
      const res = await request(endpoint + '/proxy-check', { profileId: p.id, saveResult: true }, profileOrigin);
      p.lastProxyCheck = res.result || null;
      if (res.result?.ok) {
        const flag = res.result.protocol === 'direct' ? '⚡' : countryFlag(res.result.countryCode);
        setMessage(
          `${p.name}: ${flag} ${res.result.ip || 'OK'} · ${Math.round(res.result.latencyMs || 0)} ms${
            res.result.isp ? ' · ' + res.result.isp : ''
          }.`,
          'ok',
          6000
        );
      } else {
        setMessage(`${p.name}: Kiểm tra proxy thất bại — ${res.result?.error || 'không phản hồi'}.`, 'error');
      }
    } catch (e) {
      setMessage(`${p.name}: ${e.message}`, 'error');
    } finally {
      rowBusy.delete(id);
      patchRowLive(id, { includeToggle: false, includeCheck: true });
      renderKpis();
    }
  }

  async function handleCheckAllProxies() {
    if (!supportsInventory || bulkChecking) return;
    const proxied = inventory.filter(p => Boolean(p.proxy));
    const targets = proxied.length ? proxied : inventory.slice(0, 1);
    if (!targets.length) {
      setMessage('Chưa có hồ sơ nào để kiểm tra.', 'warn');
      return;
    }
    bulkChecking = true;
    if (checkAllBtn) {
      checkAllBtn.disabled = true;
      checkAllBtn.dataset.origHtml ||= checkAllBtn.innerHTML;
      checkAllBtn.textContent = `Đang kiểm tra (${targets.length})…`;
    }
    for (const p of targets) {
      rowBusy.set(p.id, 'checking');
      patchRowLive(p.id, { includeToggle: false, includeCheck: true });
    }
    let passed = 0;
    let failed = 0;
    try {
      for (let i = 0; i < targets.length; i += 25) {
        const chunk = targets.slice(i, i + 25);
        const res = await request(
          endpoint + '/proxy-check',
          { profileIds: chunk.map(p => p.id), saveResult: true },
          profileOrigin
        );
        const items = Array.isArray(res.results) ? res.results : [];
        for (const item of items) {
          const prof = inventory.find(x => x.id === item.profileId);
          if (prof) {
            prof.lastProxyCheck = item.result || null;
            if (item.result?.ok) passed++;
            else failed++;
            rowBusy.delete(prof.id);
            patchRowLive(prof.id, { includeToggle: false, includeCheck: true });
          }
        }
      }
      setMessage(
        `Đã kiểm tra ${targets.length} ${proxied.length ? 'proxy' : 'kết nối'}: ${passed} hoạt động · ${failed} lỗi.`,
        failed ? 'warn' : 'ok',
        8000
      );
    } catch (e) {
      setMessage(e.message, 'error');
    } finally {
      for (const p of targets) {
        rowBusy.delete(p.id);
        patchRowLive(p.id, { includeToggle: false, includeCheck: true });
      }
      bulkChecking = false;
      if (checkAllBtn) {
        checkAllBtn.disabled = !supportsInventory;
        if (checkAllBtn.dataset.origHtml) checkAllBtn.innerHTML = checkAllBtn.dataset.origHtml;
      }
      renderKpis();
    }
  }

  async function handleEditorCheck(id) {
    const p = inventory.find(x => x.id === id);
    const ed = openEditors.get(id);
    if (!p || !ed || ed.checking) return;
    snapshotOpenEditorsFromDom();
    ed.checking = true;
    ed.error = '';
    rerenderDrawer(id);
    try {
      let body;
      const raw = ed.proxyValue.trim();
      if (!ed.typedProxy && !ed.reuseProxy && !ed.clearedProxy && p.proxy && raw === p.proxy) {
        body = { profileId: p.id, saveResult: true };
      } else if (ed.reuseProxy) {
        body = { profileId: ed.reuseProxy.profileId || ed.reuseProxy.profile || ed.reuseProxy.channel, saveResult: false };
      } else {
        body = { proxy: raw };
      }
      const res = await request(endpoint + '/proxy-check', body, profileOrigin);
      ed.checkPreview = res.result || null;
      if (body.saveResult && res.result) {
        p.lastProxyCheck = res.result;
        patchRowLive(id, { includeToggle: false, includeCheck: true });
        renderKpis();
      }
    } catch (e) {
      ed.checkPreview = { ok: false, error: e.message };
    } finally {
      ed.checking = false;
      rerenderDrawer(id);
    }
  }

  async function handleSaveProxy(id, forceClear = false) {
    const p = inventory.find(x => x.id === id);
    const ed = openEditors.get(id);
    if (!p || !ed || ed.saving) return;
    snapshotOpenEditorsFromDom();
    const rawProxy = forceClear ? '' : ed.proxyValue.trim();
    if (!forceClear && !rawProxy && !p.proxy) {
      openEditors.delete(id);
      rerenderDrawer(id);
      return;
    }
    ed.saving = true;
    ed.error = '';
    rerenderDrawer(id);
    try {
      if (!supportsInventory) {
        throw Error('Khởi động lại dịch vụ Abyss Studio để dùng trình quản lý hồ sơ Chrome v2.');
      }
      const payload = {
        id: p.id,
        revision: p.revision,
        proxy: rawProxy,
        proxyColor: ed.proxyColor,
        replaceProxyAuth: forceClear ? true : ed.typedProxy || ed.clearedProxy,
        ...(ed.reuseProxy && !forceClear ? { reuseProxy: ed.reuseProxy } : {}),
        ...(activeChannel?.id ? { channel: activeChannel.id } : {}),
      };
      const res = await request(endpoint + '/profiles/update', payload, profileOrigin);
      openEditors.delete(id);
      if (res.state) applyState(res.state);
      else await load(activeChannel, true);
      setMessage(
        (forceClear ? `Đã bỏ proxy của "${p.name}".` : `Đã lưu proxy cho "${p.name}".`) +
          (res.proxyRestartRequired ? ' Bấm Đóng rồi Mở lại Chrome riêng này để áp dụng proxy mới.' : ''),
        res.proxyRestartRequired ? 'warn' : 'ok',
        7000
      );
    } catch (e) {
      ed.saving = false;
      ed.error = e.message;
      rerenderDrawer(id);
    }
  }

  async function handleSaveMeta(id) {
    const p = inventory.find(x => x.id === id);
    const ed = openEditors.get(id);
    if (!p || !ed || ed.saving) return;
    snapshotOpenEditorsFromDom();
    const trimmedName = ed.name.trim();
    if (!trimmedName) {
      ed.error = 'Tên hồ sơ không được để trống.';
      rerenderDrawer(id);
      return;
    }
    ed.saving = true;
    ed.error = '';
    rerenderDrawer(id);
    try {
      const payload = {
        id: p.id,
        revision: p.revision,
        name: trimmedName,
        channelId: ed.channelId || null,
        tags: parseTagsInput(ed.tagsText),
        note: ed.note.trim(),
        ...(p.kind === 'dedicated' ? { codexAutomation: ed.codexAutomation } : {}),
        ...(activeChannel?.id ? { channel: activeChannel.id } : {}),
      };
      const res = await request(endpoint + '/profiles/update', payload, profileOrigin);
      openEditors.delete(id);
      if (res.state) applyState(res.state);
      else await load(activeChannel, true);
      setMessage(`Đã cập nhật hồ sơ "${trimmedName}".`, 'ok', 5000);
    } catch (e) {
      ed.saving = false;
      ed.error = e.message;
      rerenderDrawer(id);
    }
  }

  async function handleInstallExtension(id) {
    const p = inventory.find(x => x.id === id);
    const ed = openEditors.get(id);
    if (!p || !ed) return;
    ed.error = '';
    try {
      const res = await request(endpoint + '/extension', { profile: p.id }, profileOrigin);
      ed.extensionDir = res.directory || '';
      ed.extensionOpen = true;
      rerenderDrawer(id);
    } catch (e) {
      ed.error = e.message;
      rerenderDrawer(id);
    }
  }

  // Event delegation on table body (handles rows + inline drawers cleanly)
  if (tbodyEl) {
    tbodyEl.addEventListener('click', async event => {
      const swatch = event.target.closest('[data-cm-editor-color]');
      if (swatch) {
        const id = swatch.dataset.cmEditorColor;
        const color = swatch.dataset.swatchVal;
        const ed = openEditors.get(id);
        if (ed && color) {
          snapshotOpenEditorsFromDom();
          ed.proxyColor = color;
          rerenderDrawer(id);
        }
        return;
      }

      const tabBtn = event.target.closest('[data-cm-drawer-tab]');
      if (tabBtn) {
        const id = tabBtn.dataset.cmId;
        const nextTab = tabBtn.dataset.cmDrawerTab;
        const ed = openEditors.get(id);
        if (ed && nextTab) {
          snapshotOpenEditorsFromDom();
          ed.tab = nextTab;
          ed.error = '';
          rerenderDrawer(id);
        }
        return;
      }

      const btn = event.target.closest('[data-cm-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.cmAction;
      const id = btn.dataset.cmId;
      const p = inventory.find(x => x.id === id);
      if (!p) return;

      if (action === 'open') return handleOpen(id);
      if (action === 'close') return handleClose(id);
      if (action === 'check-proxy') return handleRowCheckProxy(id);

      if (action === 'toggle-proxy' || action === 'toggle-meta') {
        const wantTab = action === 'toggle-proxy' ? 'proxy' : 'meta';
        const cur = openEditors.get(id);
        if (cur && cur.tab === wantTab) {
          openEditors.delete(id);
        } else if (cur) {
          snapshotOpenEditorsFromDom();
          cur.tab = wantTab;
          cur.error = '';
        } else {
          openEditors.set(id, createEditorState(p, wantTab));
        }
        rerenderDrawer(id);
        if (openEditors.has(id)) {
          const drawer = tbodyEl.querySelector(`tr.cm-drawer-row[data-cm-drawer-for="${CSS.escape(id)}"]`);
          drawer?.querySelector(wantTab === 'proxy' ? '[data-cm-editor-proxy]' : '[data-cm-meta-name]')?.focus();
        }
        return;
      }

      if (action === 'close-drawer') {
        openEditors.delete(id);
        rerenderDrawer(id);
        return;
      }

      if (action === 'toggle-secret') {
        const ed = openEditors.get(id);
        if (!ed) return;
        snapshotOpenEditorsFromDom();
        ed.proxyVisible = !ed.proxyVisible;
        rerenderDrawer(id);
        return;
      }

      if (action === 'editor-check') return handleEditorCheck(id);
      if (action === 'save-proxy') return handleSaveProxy(id, false);
      if (action === 'clear-proxy') {
        const ed = openEditors.get(id);
        if (!ed) return;
        if (p.proxy) return handleSaveProxy(id, true);
        ed.proxyValue = '';
        ed.reuseProxy = null;
        ed.typedProxy = true;
        ed.clearedProxy = true;
        ed.checkPreview = null;
        rerenderDrawer(id);
        return;
      }
      if (action === 'save-meta') return handleSaveMeta(id);
      if (action === 'install-ext') return handleInstallExtension(id);

      if (action === 'copy-ext') {
        const pathInput = tbodyEl.querySelector(`[data-cm-ext-path="${CSS.escape(id)}"]`);
        if (!pathInput) return;
        try {
          await navigator.clipboard.writeText(pathInput.value);
          setMessage('Đã chép đường dẫn thư mục tiện ích Abyss Proxy.', 'ok', 4000);
        } catch {
          pathInput.select();
          setMessage('Bấm Ctrl+C để chép đường dẫn thư mục tiện ích.', 'info', 4000);
        }
        return;
      }

      if (action === 'delete') {
        openDeleteDialog(p);
      }
    });

    tbodyEl.addEventListener('input', event => {
      const proxyInput = event.target.closest('[data-cm-editor-proxy]');
      if (!proxyInput) return;
      const id = proxyInput.dataset.cmEditorProxy;
      const ed = openEditors.get(id);
      if (!ed) return;
      ed.proxyValue = proxyInput.value;
      ed.typedProxy = true;
      ed.reuseProxy = null;
      ed.clearedProxy = !proxyInput.value.trim();
      ed.checkPreview = null;
      const hintEl = tbodyEl.querySelector(`[data-cm-editor-hint="${CSS.escape(id)}"]`);
      if (hintEl) {
        const parsed = previewSmartProxy(proxyInput.value);
        if (parsed.empty) {
          hintEl.innerHTML = 'Để trống để chuyển sang mạng trực tiếp.';
        } else if (parsed.valid) {
          hintEl.innerHTML = `<span class="cm-hint-ok">Nhận diện: ${esc(
            parsed.protocol.toUpperCase()
          )} · <code>${esc(parsed.server)}</code>${
            parsed.hasAuth ? ' · Có tài khoản (mã hóa DPAPI)' : ''
          }</span>`;
        } else {
          hintEl.innerHTML = `<span class="cm-hint-warn">${esc(parsed.message)}</span>`;
        }
      }
    });

    tbodyEl.addEventListener('change', event => {
      const targetSel = event.target.closest('[data-cm-target]');
      if (targetSel) {
        const id = targetSel.dataset.cmTarget;
        rowTargets.set(id, targetSel.value);
        const p = inventory.find(x => x.id === id);
        if (p && p.kind === 'existing') {
          const openBtn = targetSel.parentElement?.querySelector('[data-cm-action="open"]');
          if (openBtn && !rowBusy.has(id)) {
            openBtn.textContent = 'Mở ' + (TARGET_LABELS[targetSel.value] || 'Studio');
          }
        }
        return;
      }

      const reuseSel = event.target.closest('[data-cm-editor-reuse]');
      if (reuseSel) {
        const id = reuseSel.dataset.cmEditorReuse;
        const srcId = reuseSel.value;
        const ed = openEditors.get(id);
        const src = inventory.find(x => x.id === srcId);
        if (!ed || !src) return;
        snapshotOpenEditorsFromDom();
        ed.reuseProxy = buildReuseRef(src);
        ed.proxyValue = src.proxy;
        ed.proxyColor = src.proxyColor || 'teal';
        ed.typedProxy = false;
        ed.clearedProxy = false;
        ed.proxyVisible = false;
        ed.checkPreview = null;
        rerenderDrawer(id);
      }
    });

    tbodyEl.addEventListener('keydown', event => {
      const drawer = event.target.closest('tr.cm-drawer-row');
      if (!drawer) return;
      const id = drawer.dataset.cmDrawerFor;
      if (!id || !openEditors.has(id)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        openEditors.delete(id);
        rerenderDrawer(id);
        return;
      }
      if (event.key === 'Enter' && event.target.matches('input')) {
        event.preventDefault();
        const ed = openEditors.get(id);
        if (ed?.tab === 'proxy') handleSaveProxy(id, false);
        else if (ed?.tab === 'meta') handleSaveMeta(id);
      }
    });
  }

  // =========================================================================
  // Top Control Bar (Search, Filters, Reload, Bulk Proxy Check)
  // =========================================================================

  if (searchEl) {
    searchEl.addEventListener('input', () => {
      searchQuery = foldText(searchEl.value.trim());
      renderTable();
    });
  }

  for (const pill of root.querySelectorAll('[data-cm-filter]')) {
    pill.addEventListener('click', () => {
      activeFilter = pill.dataset.cmFilter || 'all';
      renderTable();
    });
  }

  if (reloadBtn) {
    reloadBtn.onclick = () => load(activeChannel, true, authorizationState === 'Cần cấp lại quyền');
  }
  if (checkAllBtn) {
    checkAllBtn.onclick = () => handleCheckAllProxies();
  }

  // Close dialog buttons & Escape
  for (const closeBtn of root.querySelectorAll('[data-cm-close-dialog]')) {
    closeBtn.addEventListener('click', () => {
      closeBtn.closest('dialog')?.close();
    });
  }

  // =========================================================================
  // Modal 1: Create Dedicated Chrome Profile
  // =========================================================================

  function renderCreateSwatches(color) {
    const wrap = q('#cm-create-colors');
    const hidden = q('#cm-create-color');
    if (hidden) hidden.value = color;
    if (wrap) wrap.innerHTML = renderSwatchesHtml(color, 'data-create-swatch');
  }

  function openCreateDialog() {
    if (!createDialog || !supportsInventory) return;
    createState = { typedProxy: false, reuseProxy: null, customIdEdited: false, checking: false };
    createForm.reset();
    q('#cm-create-error').hidden = true;
    q('#cm-create-error').textContent = '';
    q('#cm-create-check-result').hidden = true;
    q('#cm-create-check-result').innerHTML = '';
    q('#cm-create-proxy').type = 'password';
    q('#cm-create-vis').textContent = 'Hiện';
    q('#cm-create-vis').setAttribute('aria-pressed', 'false');
    q('#cm-create-proxy-hint').innerHTML =
      'Hỗ trợ dán nhanh <code>host:port:user:pass</code>, <code>host:port</code>, <code>http://</code>, <code>https://</code>, <code>socks5://</code>. Để trống để dùng mạng trực tiếp.';

    const chSel = q('#cm-create-channel');
    const activeBound = activeChannel?.id && inventory.some(p => p.channelId === activeChannel.id);
    chSel.innerHTML = channelOptionsHtml(activeBound ? '' : activeChannel?.id || '', '');

    const reuseSel = q('#cm-create-reuse');
    const reuseOpts = reuseOptionsHtml('');
    reuseSel.innerHTML = reuseOpts;
    reuseSel.hidden = !reuseOpts;

    renderCreateSwatches('teal');
    if (!createDialog.open) createDialog.showModal();
    q('#cm-create-name')?.focus();
  }

  if (createBtn) createBtn.onclick = openCreateDialog;

  q('#cm-create-name')?.addEventListener('input', e => {
    if (!createState.customIdEdited) {
      const slug = slugifyId(e.target.value);
      const idInput = q('#cm-create-id');
      if (idInput) idInput.placeholder = slug ? `Tự tạo: ${slug}` : 'Tự tạo từ tên, vd: af-studio-us';
    }
  });

  q('#cm-create-id')?.addEventListener('input', e => {
    createState.customIdEdited = Boolean(e.target.value.trim());
  });

  q('#cm-create-colors')?.addEventListener('click', e => {
    const sw = e.target.closest('[data-create-swatch]');
    if (sw) renderCreateSwatches(sw.dataset.createSwatch);
  });

  q('#cm-create-vis')?.addEventListener('click', () => {
    const inp = q('#cm-create-proxy');
    const btn = q('#cm-create-vis');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Ẩn' : 'Hiện';
    btn.setAttribute('aria-pressed', String(show));
  });

  q('#cm-create-proxy')?.addEventListener('input', e => {
    createState.typedProxy = true;
    createState.reuseProxy = null;
    const parsed = previewSmartProxy(e.target.value);
    const hint = q('#cm-create-proxy-hint');
    if (parsed.empty) {
      hint.innerHTML = 'Để trống để dùng mạng trực tiếp.';
    } else if (parsed.valid) {
      hint.innerHTML = `<span class="cm-hint-ok">Nhận diện: ${esc(parsed.protocol.toUpperCase())} · <code>${esc(
        parsed.server
      )}</code>${parsed.hasAuth ? ' · Có tài khoản (mã hóa DPAPI)' : ''}</span>`;
    } else {
      hint.innerHTML = `<span class="cm-hint-warn">${esc(parsed.message)}</span>`;
    }
  });

  q('#cm-create-reuse')?.addEventListener('change', e => {
    const src = inventory.find(p => p.id === e.target.value);
    if (!src) return;
    createState.reuseProxy = buildReuseRef(src);
    createState.typedProxy = false;
    q('#cm-create-proxy').value = src.proxy;
    q('#cm-create-proxy').type = 'password';
    q('#cm-create-vis').textContent = 'Hiện';
    renderCreateSwatches(src.proxyColor || 'teal');
    q('#cm-create-proxy-hint').innerHTML = `Đang dùng lại proxy từ <b>${esc(src.name)}</b>${
      src.hasProxyAuth ? ' (giữ nguyên tài khoản mã hóa DPAPI)' : ''
    }.`;
    e.target.value = '';
  });

  q('#cm-create-check')?.addEventListener('click', async () => {
    if (createState.checking) return;
    const btn = q('#cm-create-check');
    const out = q('#cm-create-check-result');
    createState.checking = true;
    btn.disabled = true;
    btn.textContent = 'Đang đo…';
    out.hidden = false;
    out.innerHTML = `<span class="cm-check-badge is-checking">Đang kiểm tra kết nối proxy…</span>`;
    try {
      const body = createState.reuseProxy
        ? {
            profileId:
              createState.reuseProxy.profileId ||
              createState.reuseProxy.profile ||
              createState.reuseProxy.channel,
            saveResult: false,
          }
        : { proxy: q('#cm-create-proxy').value.trim() };
      const res = await request(endpoint + '/proxy-check', body, profileOrigin);
      out.innerHTML = renderCheckResultHtml(res.result, false);
    } catch (e) {
      out.innerHTML = renderCheckResultHtml({ ok: false, error: e.message }, false);
    } finally {
      createState.checking = false;
      btn.disabled = false;
      btn.textContent = 'Check thử';
    }
  });

  createForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const errEl = q('#cm-create-error');
    const submitBtn = q('#cm-create-submit');
    const name = q('#cm-create-name').value.trim();
    const customId = q('#cm-create-id').value.trim();
    if (!name) {
      errEl.textContent = 'Nhập tên hồ sơ Chrome riêng.';
      errEl.hidden = false;
      q('#cm-create-name').focus();
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang tạo…';
    try {
      const payload = {
        name,
        ...(customId ? { id: customId } : {}),
        channelId: q('#cm-create-channel').value || null,
        proxy: q('#cm-create-proxy').value.trim(),
        proxyColor: q('#cm-create-color').value || 'teal',
        ...(createState.reuseProxy ? { reuseProxy: createState.reuseProxy } : {}),
        tags: parseTagsInput(q('#cm-create-tags').value),
        note: q('#cm-create-note').value.trim(),
        codexAutomation: q('#cm-create-codex').value || 'off',
        ...(activeChannel?.id ? { channel: activeChannel.id } : {}),
      };
      const res = await request(endpoint + '/profiles/create', payload, profileOrigin);
      createDialog.close();
      if (res.state) applyState(res.state);
      else await load(activeChannel, true);
      setMessage(`Đã tạo hồ sơ Chrome riêng "${res.profile?.name || name}".`, 'ok', 6000);
    } catch (e) {
      errEl.textContent = e.message;
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Tạo Chrome riêng';
    }
  });

  // =========================================================================
  // Modal 2: Link Existing PC Chrome Profile
  // =========================================================================

  function renderLinkPcSwatches(color) {
    const wrap = q('#cm-link-pc-colors');
    const hidden = q('#cm-link-pc-color');
    if (hidden) hidden.value = color;
    if (wrap) wrap.innerHTML = renderSwatchesHtml(color, 'data-link-pc-swatch');
  }

  function populateLinkPcFields(pcId) {
    const p = inventory.find(x => x.kind === 'existing' && x.id === pcId);
    if (!p) return;
    linkPcState = {
      typedProxy: false,
      colorDirty: false,
      reuseProxy: null,
      baselineProxy: p.proxy || '',
      baselineColor: p.proxyColor || 'teal',
      checking: false,
    };
    const chSel = q('#cm-link-pc-channel');
    chSel.innerHTML = channelOptionsHtml(p.channelId || activeChannel?.id || '', p.id);
    q('#cm-link-pc-name').value = p.name || '';
    q('#cm-link-pc-tags').value = p.tags.join(', ');
    q('#cm-link-pc-note').value = p.note || '';
    q('#cm-link-pc-proxy').value = p.proxy || '';
    q('#cm-link-pc-proxy').type = 'password';
    q('#cm-link-pc-vis').textContent = 'Hiện';
    q('#cm-link-pc-vis').setAttribute('aria-pressed', 'false');
    q('#cm-link-pc-check-result').hidden = true;
    q('#cm-link-pc-check-result').innerHTML = '';
    q('#cm-link-pc-proxy-hint').innerHTML = p.hasProxyAuth
      ? 'Hồ sơ PC này đã lưu proxy có tài khoản (DPAPI). Giữ nguyên ô nhập để không làm mất tài khoản cũ.'
      : 'Chỉ đổi proxy nếu bạn muốn áp dụng tiện ích Abyss Proxy cho hồ sơ PC này.';
    renderLinkPcSwatches(p.proxyColor || 'teal');
    const reuseSel = q('#cm-link-pc-reuse');
    const reuseOpts = reuseOptionsHtml(p.id);
    reuseSel.innerHTML = reuseOpts;
    reuseSel.hidden = !reuseOpts;
  }

  function openLinkPcDialog() {
    if (!linkPcDialog || !supportsInventory) return;
    const pcProfiles = inventory.filter(p => p.kind === 'existing');
    if (!pcProfiles.length) {
      setMessage('Không tìm thấy hồ sơ Chrome cá nhân nào trên PC này.', 'warn');
      return;
    }
    q('#cm-link-pc-error').hidden = true;
    const sel = q('#cm-link-pc-profile');
    sel.innerHTML = pcProfiles
      .map(p => {
        const extra = [p.directory, p.channelTitle ? 'đang gắn: ' + p.channelTitle : '', p.proxy].filter(Boolean);
        return `<option value="${esc(p.id)}">${esc(p.name)}${extra.length ? ' · ' + esc(extra.join(' · ')) : ''}</option>`;
      })
      .join('');
    const preferred =
      pcProfiles.find(p => p.channelId === activeChannel?.id) ||
      pcProfiles.find(p => !p.channelId) ||
      pcProfiles[0];
    sel.value = preferred.id;
    populateLinkPcFields(preferred.id);
    if (!linkPcDialog.open) linkPcDialog.showModal();
    sel.focus();
  }

  if (linkPcBtn) linkPcBtn.onclick = openLinkPcDialog;

  q('#cm-link-pc-profile')?.addEventListener('change', e => {
    populateLinkPcFields(e.target.value);
  });

  q('#cm-link-pc-colors')?.addEventListener('click', e => {
    const sw = e.target.closest('[data-link-pc-swatch]');
    if (sw) {
      linkPcState.colorDirty = true;
      renderLinkPcSwatches(sw.dataset.linkPcSwatch);
    }
  });

  q('#cm-link-pc-vis')?.addEventListener('click', () => {
    const inp = q('#cm-link-pc-proxy');
    const btn = q('#cm-link-pc-vis');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Ẩn' : 'Hiện';
    btn.setAttribute('aria-pressed', String(show));
  });

  q('#cm-link-pc-proxy')?.addEventListener('input', e => {
    linkPcState.typedProxy = true;
    linkPcState.reuseProxy = null;
    const parsed = previewSmartProxy(e.target.value);
    const hint = q('#cm-link-pc-proxy-hint');
    if (parsed.empty) {
      hint.innerHTML = 'Để trống sẽ bỏ proxy cho hồ sơ PC này.';
    } else if (parsed.valid) {
      hint.innerHTML = `<span class="cm-hint-ok">Nhận diện: ${esc(parsed.protocol.toUpperCase())} · <code>${esc(
        parsed.server
      )}</code>${parsed.hasAuth ? ' · Có tài khoản (mã hóa DPAPI)' : ''}</span>`;
    } else {
      hint.innerHTML = `<span class="cm-hint-warn">${esc(parsed.message)}</span>`;
    }
  });

  q('#cm-link-pc-reuse')?.addEventListener('change', e => {
    const src = inventory.find(p => p.id === e.target.value);
    if (!src) return;
    linkPcState.typedProxy = false;
    linkPcState.colorDirty = true;
    linkPcState.reuseProxy = buildReuseRef(src);
    q('#cm-link-pc-proxy').value = src.proxy;
    q('#cm-link-pc-proxy').type = 'password';
    q('#cm-link-pc-vis').textContent = 'Hiện';
    renderLinkPcSwatches(src.proxyColor || 'teal');
    q('#cm-link-pc-proxy-hint').innerHTML = `Đang dùng lại proxy từ <b>${esc(src.name)}</b>.`;
    e.target.value = '';
  });

  q('#cm-link-pc-check')?.addEventListener('click', async () => {
    if (linkPcState.checking) return;
    const btn = q('#cm-link-pc-check');
    const out = q('#cm-link-pc-check-result');
    const pcId = q('#cm-link-pc-profile').value;
    linkPcState.checking = true;
    btn.disabled = true;
    btn.textContent = 'Đang đo…';
    out.hidden = false;
    out.innerHTML = `<span class="cm-check-badge is-checking">Đang kiểm tra proxy…</span>`;
    try {
      const body =
        !linkPcState.typedProxy && !linkPcState.reuseProxy
          ? { profileId: pcId, saveResult: true }
          : linkPcState.reuseProxy
          ? {
              profileId:
                linkPcState.reuseProxy.profileId ||
                linkPcState.reuseProxy.profile ||
                linkPcState.reuseProxy.channel,
              saveResult: false,
            }
          : { proxy: q('#cm-link-pc-proxy').value.trim() };
      const res = await request(endpoint + '/proxy-check', body, profileOrigin);
      out.innerHTML = renderCheckResultHtml(res.result, false);
      if (body.saveResult && res.result) {
        const target = inventory.find(x => x.id === pcId);
        if (target) {
          target.lastProxyCheck = res.result;
          patchRowLive(pcId, { includeToggle: false, includeCheck: true });
          renderKpis();
        }
      }
    } catch (e) {
      out.innerHTML = renderCheckResultHtml({ ok: false, error: e.message }, false);
    } finally {
      linkPcState.checking = false;
      btn.disabled = false;
      btn.textContent = 'Check thử';
    }
  });

  linkPcForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const errEl = q('#cm-link-pc-error');
    const submitBtn = q('#cm-link-pc-submit');
    const pcId = q('#cm-link-pc-profile').value;
    const target = inventory.find(x => x.kind === 'existing' && x.id === pcId);
    if (!target) {
      errEl.textContent = 'Chọn một hồ sơ Chrome có trên PC.';
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang lưu…';
    try {
      const payload = {
        id: target.id,
        revision: target.revision,
        channelId: q('#cm-link-pc-channel').value || null,
        name: q('#cm-link-pc-name').value.trim() || target.name,
        tags: parseTagsInput(q('#cm-link-pc-tags').value),
        note: q('#cm-link-pc-note').value.trim(),
        ...(activeChannel?.id ? { channel: activeChannel.id } : {}),
      };
      if (linkPcState.typedProxy || linkPcState.reuseProxy || linkPcState.colorDirty) {
        payload.proxyColor = q('#cm-link-pc-color').value || 'teal';
        payload.replaceProxyAuth = Boolean(linkPcState.typedProxy);
        if (linkPcState.typedProxy || linkPcState.reuseProxy) {
          payload.proxy = q('#cm-link-pc-proxy').value.trim();
          if (linkPcState.reuseProxy) payload.reuseProxy = linkPcState.reuseProxy;
        }
      }
      const res = await request(endpoint + '/profiles/update', payload, profileOrigin);
      linkPcDialog.close();
      if (res.state) applyState(res.state);
      else await load(activeChannel, true);
      setMessage(`Đã lưu liên kết cho hồ sơ PC "${target.name}".`, 'ok', 6000);
    } catch (e) {
      errEl.textContent = e.message;
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Lưu liên kết hồ sơ PC';
    }
  });

  // =========================================================================
  // Modal 3: Delete Dedicated Chrome Profile
  // =========================================================================

  function openDeleteDialog(p) {
    if (!deleteDialog || p.kind !== 'dedicated' || !p.canDelete) return;
    if (p.running.open) {
      setMessage(`Hãy bấm Đóng Chrome riêng "${p.name}" trước khi xóa.`, 'warn');
      return;
    }
    deleteTargetId = p.id;
    q('#cm-delete-datadir').checked = false;
    q('#cm-delete-error').hidden = true;
    q('#cm-delete-error').textContent = '';
    q('#cm-delete-desc').innerHTML =
      `Xóa hồ sơ Chrome riêng <strong>${esc(p.name)}</strong> (<code>${esc(p.id)}</code>)` +
      (p.channelTitle ? ` đang gắn với kênh <strong>${esc(p.channelTitle)}</strong>` : '') +
      '? Tài khoản proxy mã hóa và cấu hình gắn với hồ sơ này sẽ bị gỡ bỏ.';
    if (!deleteDialog.open) deleteDialog.showModal();
  }

  deleteForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const p = inventory.find(x => x.id === deleteTargetId);
    if (!p) {
      deleteDialog.close();
      return;
    }
    const errEl = q('#cm-delete-error');
    const submitBtn = q('#cm-delete-submit');
    errEl.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang xóa…';
    try {
      const res = await request(
        endpoint + '/profiles/delete',
        {
          id: p.id,
          revision: p.revision,
          deleteDataDir: Boolean(q('#cm-delete-datadir').checked),
          ...(activeChannel?.id ? { channel: activeChannel.id } : {}),
        },
        profileOrigin
      );
      openEditors.delete(p.id);
      deleteDialog.close();
      if (res.state) applyState(res.state);
      else await load(activeChannel, true);
      setMessage(
        `Đã xóa hồ sơ Chrome riêng "${p.name}"${res.deletedDataDir ? ' (và thư mục dữ liệu trên ổ đĩa)' : ''}.`,
        'ok',
        6000
      );
    } catch (e) {
      errEl.textContent = e.message;
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Xóa hồ sơ';
    }
  });

  // =========================================================================
  // Preserved Background Browser Reaper Card (#chrome-reaper-card)
  // =========================================================================

  const reaperSummary = el('reaper-summary');
  const reaperRefresh = el('reaper-refresh');
  const reaperClean = el('reaper-clean');

  async function refreshReaper() {
    if (!reaperSummary) return;
    try {
      const st = await request('/api/studio/browsers/background', null, profileOrigin);
      const relays = (st.relays?.activeRelays || 0) + (st.bridges?.activeBridges || 0);
      if (!st.count && !relays) {
        reaperSummary.textContent =
          'Sạch gọn · 0 tiến trình Playwright nền của Abyss · 0 cầu nối proxy đang mở.';
      } else {
        const parts = [st.count + ' tiến trình Playwright Abyss (' + st.totalRamMB + ' MB RAM)'];
        if (st.orphanCount) parts.push(st.orphanCount + ' mồ côi');
        if (st.staleCount) parts.push(st.staleCount + ' rảnh lâu');
        if (relays) parts.push(relays + ' cầu nối proxy');
        reaperSummary.textContent = parts.join(' · ') + '.';
      }
    } catch {
      reaperSummary.textContent = 'Chưa đọc được trạng thái tiến trình nền.';
    }
  }

  if (reaperRefresh) reaperRefresh.onclick = () => refreshReaper();
  if (reaperClean) {
    reaperClean.onclick = async () => {
      reaperClean.disabled = true;
      if (reaperSummary) reaperSummary.textContent = 'Đang thu hồi tiến trình Playwright nền của Abyss…';
      try {
        const res = await request('/api/studio/browsers/cleanup', { forceAll: true }, profileOrigin);
        const extra = [];
        if (res.museClosed) extra.push('đã đóng Muse browser');
        if (res.closedRelays) extra.push('đã đóng ' + res.closedRelays + ' cầu nối proxy');
        if (reaperSummary) {
          reaperSummary.textContent =
            'Đã dọn ' +
            res.killedCount +
            ' tiến trình nền Abyss (giải phóng ' +
            res.freedRamMB +
            ' MB RAM)' +
            (extra.length ? ' · ' + extra.join(', ') : '') +
            '. Còn lại: ' +
            (res.remaining?.count || 0) +
            ' tiến trình.';
        }
        pollLive(true);
      } catch (e) {
        if (reaperSummary) reaperSummary.textContent = e.message;
      } finally {
        reaperClean.disabled = false;
      }
    };
  }
  refreshReaper();

  // =========================================================================
  // Lifecycle: load(selected, force, expired) & load.refresh()
  // =========================================================================

  async function load(selected, force = false, expired = false) {
    const sameChannel = activeChannel?.id === selected?.id && activeChannel?.yt === selected?.yt;
    const auth = expired ? 'Cần cấp lại quyền' : selected?.authorized ? 'Đã kết nối' : 'Chưa cấp quyền';
    if (!sameChannel || authorizationState !== auth) {
      el('auth-state').textContent = auth;
      el('consent').open = Boolean(selected?.yt && (expired || !selected.authorized));
      authorizationState = auth;
    }
    if (!force && sameChannel && rawReply) {
      activeChannel = selected;
      if (!root.hidden && supportsInventory) pollLive(false);
      return;
    }

    const token = ++version;
    activeChannel = selected;
    connect(selected);
    el('consent').hidden = !selected?.yt;

    if (!selected) {
      rawReply = null;
      return;
    }

    if (!inventory.length && tbodyEl) {
      tbodyEl.innerHTML = '<tr><td colspan="3" class="cm-empty-cell">Đang tải danh sách hồ sơ Chrome &amp; proxy…</td></tr>';
    }

    try {
      const reply = await getChromeSettings(selected.id);
      if (token !== version) return;
      applyState(reply, { preserveOpenDrawers: !force && openEditors.size > 0 });
    } catch (e) {
      if (token === version) setMessage(e.message, 'error');
    }
  }

  load.refresh = async () => {
    if (!activeChannel || refreshing || root.hidden) return;
    if (createDialog?.open || linkPcDialog?.open || deleteDialog?.open) return;
    const token = version;
    refreshing = true;
    try {
      const reply = await getChromeSettings(activeChannel.id);
      if (token !== version) return;
      applyState(reply, { preserveOpenDrawers: openEditors.size > 0 });
    } catch {
      // Quietly ignore transient refresh failures during background SSE ticks.
    } finally {
      refreshing = false;
    }
  };

  return load;
}
