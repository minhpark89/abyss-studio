const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const VIEW_STORAGE_KEY = 'abyss.muse.accountViewMode';
const SORT_STORAGE_KEY = 'abyss.muse.accountSort';
const AUTO_PAUSE_THRESHOLD = 90;

export const stateLabels = {
  expired: 'Hết hạn',
  active: 'Hoạt động',
  needs_check: 'Cần kiểm tra',
};

export const stateLongLabels = {
  expired: 'Phiên hết hạn',
  active: 'Phiên hoạt động',
  needs_check: 'Cần kiểm tra phiên',
};

export function accountState(a) {
  return a?.session_state || (a?.status === 'expired' ? 'expired' : a?.session_live ? 'active' : 'needs_check');
}

export function isRotatingAccount(a) {
  return Boolean(a && !a.video_paused && a.video_ready === true);
}

export function hasAvailableQuota(a) {
  if (!a || accountState(a) === 'expired') return false;
  const w = a.quota?.weekly_used_pct;
  const e = a.quota?.extra_used_pct;
  if (Number.isFinite(w)) return w < 100 || (Number.isFinite(e) && e < 100);
  return Boolean(a.session_live || a.video_ready);
}

export function isHighWeeklyAccount(a, threshold = AUTO_PAUSE_THRESHOLD) {
  return Boolean(a && !a.video_paused && Number.isFinite(a.quota?.weekly_used_pct) && a.quota.weekly_used_pct >= threshold);
}

export function quotaTone(pct) {
  if (!Number.isFinite(pct)) return 'unknown';
  if (pct >= 95) return 'danger';
  if (pct >= 80) return 'warn';
  return 'ok';
}

export function computeAccountKpis(accounts = [], threshold = AUTO_PAUSE_THRESHOLD) {
  const list = Array.isArray(accounts) ? accounts : [];
  let rotating = 0, paused = 0, available = 0, expired = 0, needsCheck = 0, highWeekly = 0;
  for (const a of list) {
    const st = accountState(a);
    if (isRotatingAccount(a)) rotating++;
    if (a.video_paused === true) paused++;
    if (hasAvailableQuota(a)) available++;
    if (st === 'expired') expired++;
    else if (st === 'needs_check') needsCheck++;
    if (isHighWeeklyAccount(a, threshold)) highWeekly++;
  }
  return { total: list.length, rotating, paused, available, expired, needsCheck, highWeekly };
}

function statusRank(a) {
  const st = accountState(a);
  if (isRotatingAccount(a)) return 0;
  if (a.video_paused && a.session_live) return 1;
  if (st === 'active') return 2;
  if (st === 'needs_check') return 3;
  return 4;
}

export function filterAndSortAccounts(accounts = [], { query = '', status = 'all', sort = 'weekly_asc', threshold = AUTO_PAUSE_THRESHOLD } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const filtered = (Array.isArray(accounts) ? accounts : []).filter(a => {
    const st = accountState(a);
    if (status === 'rotating' && !isRotatingAccount(a)) return false;
    if (status === 'paused' && a.video_paused !== true) return false;
    if (status === 'available' && !hasAvailableQuota(a)) return false;
    if (status === 'expired' && st !== 'expired') return false;
    if (status === 'needs_check' && st !== 'needs_check') return false;
    if (status === 'high_weekly' && !isHighWeeklyAccount(a, threshold)) return false;
    if (q) {
      const hay = [
        a.label,
        a.id,
        stateLabels[st],
        stateLongLabels[st],
        a.video_paused ? 'dự phòng' : isRotatingAccount(a) ? 'luân phiên' : 'tạm chờ',
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const numOrInf = v => (Number.isFinite(v) ? v : Number.POSITIVE_INFINITY);
  const numOrNegInf = v => (Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY);
  const cmpName = (a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'vi', { numeric: true, sensitivity: 'base' });

  return filtered.sort((a, b) => {
    const wa = a.quota?.weekly_used_pct;
    const wb = b.quota?.weekly_used_pct;
    const ea = a.quota?.extra_used_pct;
    const eb = b.quota?.extra_used_pct;
    switch (sort) {
      case 'weekly_desc':
        return (numOrNegInf(wb) - numOrNegInf(wa)) || (numOrNegInf(eb) - numOrNegInf(ea)) || cmpName(a, b);
      case 'extra_asc':
        return (numOrInf(ea) - numOrInf(eb)) || (numOrInf(wa) - numOrInf(wb)) || cmpName(a, b);
      case 'status':
        return (statusRank(a) - statusRank(b)) || (numOrInf(wa) - numOrInf(wb)) || cmpName(a, b);
      case 'name_asc':
        return cmpName(a, b);
      case 'weekly_asc':
      default:
        return (numOrInf(wa) - numOrInf(wb)) || (numOrInf(ea) - numOrInf(eb)) || (statusRank(a) - statusRank(b)) || cmpName(a, b);
    }
  });
}

export function describeNetworkBadge(gateway, proxyStatus) {
  const st = proxyStatus || gateway?.proxy || null;
  const vpn = st?.vpn_bridge?.active ? st.vpn_bridge : (gateway?.vpn?.active ? gateway.vpn : null);
  if (st?.configured) {
    const hostPort = st.host && st.port ? `${st.host}:${st.port}` : (st.masked || 'HTTP Proxy');
    return {
      mode: 'proxy',
      tone: 'ok',
      shortLabel: `Proxy · ${hostPort}`,
      detail: `Đang dùng proxy HTTP: ${st.masked || hostPort}`,
    };
  }
  if (vpn?.active) {
    const place = [vpn.country_code, vpn.city].filter(Boolean).join(' · ');
    const detailLoc = [vpn.country_code, vpn.city, vpn.exit_ip].filter(Boolean).join(' · ');
    return {
      mode: 'vpn',
      tone: 'ok',
      shortLabel: `VPN tách luồng · ${place || ':18619'}`,
      detail: `VPN tách luồng Muse đang bật (${detailLoc || '127.0.0.1:18619'}) — Codex & Chrome cá nhân vẫn dùng IP gốc.`,
    };
  }
  return {
    mode: 'direct',
    tone: 'warn',
    shortLabel: 'Mạng gốc (chưa VPN)',
    detail: 'Muse đang đi thẳng mạng gốc (không proxy/VPN). Nhấn để cấu hình Proxy HTTP hoặc kiểm tra VPN.',
  };
}

export function accountBadge(a) {
  const state = accountState(a);
  return '<span class="badge session-' + state + '">' + stateLongLabels[state] + '</span>';
}

export function accountWarning(accounts = []) {
  const expired = accounts.filter(a => accountState(a) === 'expired').length;
  const uncertain = accounts.filter(a => accountState(a) === 'needs_check').length;
  return [expired && expired + ' phiên hết hạn. Hãy thay cookie.', uncertain && uncertain + ' phiên cần kiểm tra.'].filter(Boolean).join(' ');
}

const shortTime = stamp => {
  if (!stamp) return 'Chưa kiểm';
  try {
    return new Date(stamp * 1000).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return 'Chưa kiểm'; }
};

const formatCooldown = secs => {
  if (!Number.isFinite(secs) || secs <= 0) return '';
  if (secs >= 3600) return `${Math.ceil(secs / 3600)}g`;
  return `${Math.max(1, Math.ceil(secs / 60))}p`;
};

const actions = {
  'account-session': { title: 'Thay cookie phiên Muse', save: 'Lưu cookie', busy: 'Đang lưu cookie…' },
  'account-rename': { title: 'Đổi tên tài khoản', save: 'Lưu tên', busy: 'Đang lưu tên…' },
  'account-delete': { title: 'Xóa tài khoản Muse', save: 'Xóa khỏi Abyss', busy: 'Đang xóa…' },
};

export function accountControls(a) {
  const id = escapeHTML(a.id);
  return `<section class="account-controls" data-owner="${id}"><small class="muted">${a.checked_at ? 'Kiểm phiên · ' + shortTime(a.checked_at) : 'Chưa kiểm tra phiên'}</small>
  <div class="account-actions"><button type="button" class="quiet" data-action="account-check">Kiểm tra</button>
  <button type="button" class="quiet" data-action="account-session" data-session-id="${id}">Thay cookie</button>
  <button type="button" class="quiet" data-action="account-rename">Đổi tên</button>
  <button type="button" class="quiet danger" data-action="account-delete">Xóa</button></div></section>`;
}

function readStored(key, fallback, allowed) {
  try {
    const val = localStorage.getItem(key);
    return val && allowed.includes(val) ? val : fallback;
  } catch { return fallback; }
}

function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function miniQuotaBar(pct, digits, titleText) {
  const known = Number.isFinite(pct);
  const clamped = known ? Math.min(100, Math.max(0, pct)) : 0;
  const tone = quotaTone(pct);
  const display = known ? `${pct.toFixed(digits)}%` : '—';
  return `<div class="ma-quota-cell tone-${tone}" title="${escapeHTML(titleText)}">
    <div class="ma-quota-head"><span class="ma-quota-num">${display}</span></div>
    <div class="ma-mini-track"><i style="width:${known ? clamped : 0}%"></i></div>
  </div>`;
}

function routeButtonHtml(a, busyIds) {
  const id = escapeHTML(a.id);
  const paused = a.video_paused === true;
  const rotating = isRotatingAccount(a);
  const busy = busyIds.has(a.id);
  const disabled = busy || (paused && !a.session_live);
  const cls = paused ? 'is-paused' : rotating ? 'is-rotating' : 'is-standby';
  const label = paused ? 'Dự phòng' : rotating ? 'Luân phiên' : 'Tạm chờ';
  const tip = paused
    ? (a.session_live ? 'Nhấn để bật luân phiên nhận job video mới' : 'Cần phiên hoạt động trước khi bật luân phiên')
    : 'Nhấn để chuyển sang chế độ Dự phòng';
  return `<button type="button" class="ma-route-toggle ${cls}" data-route-id="${id}" data-pause="${!paused}" ${disabled ? 'disabled' : ''} title="${escapeHTML(tip)}"><i aria-hidden="true"></i><span>${label}</span></button>`;
}

function renderTableRow(a, { selectedIds, busyRouteIds, busyCheckIds, busyQuotaIds }) {
  const id = escapeHTML(a.id);
  const state = accountState(a);
  const checked = selectedIds.has(a.id);
  const weekly = a.quota?.weekly_used_pct;
  const extra = a.quota?.extra_used_pct;
  const quotaStamp = a.quota?.checked_at ? `Hạn mức cập nhật lúc ${shortTime(a.quota.checked_at)}` : 'Chưa đọc hạn mức';
  const sessionStamp = a.checked_at ? `Kiểm phiên lúc ${shortTime(a.checked_at)}` : 'Chưa kiểm tra phiên';
  const cooldownTag = a.cooldown_left > 0 ? `<span class="ma-chip is-cooldown" title="Đang tạm nghỉ hạn mức">Nghỉ ${formatCooldown(a.cooldown_left)}</span>` : '';
  const stateChip = state === 'expired'
    ? '<span class="ma-chip is-expired">Hết hạn</span>'
    : state === 'needs_check'
      ? '<span class="ma-chip is-check">Cần kiểm</span>'
      : '';
  const checking = busyCheckIds.has(a.id);
  const refreshingQuota = busyQuotaIds.has(a.id);
  return `<tr class="ma-row api-account ${checked ? 'is-selected' : ''} state-${state}" data-owner="${id}" data-label="${escapeHTML(a.label)}">
    <td class="ma-col-check"><input type="checkbox" class="ma-checkbox" data-select-id="${id}" ${checked ? 'checked' : ''} aria-label="Chọn ${escapeHTML(a.label)}"></td>
    <td class="ma-col-name">
      <div class="ma-identity" title="${escapeHTML(stateLongLabels[state] + ' · ' + sessionStamp)}">
        <span class="ma-dot dot-${state}" aria-label="${escapeHTML(stateLongLabels[state])}"></span>
        <strong class="ma-name">${escapeHTML(a.label)}</strong>
        ${stateChip}${cooldownTag}
      </div>
    </td>
    <td class="ma-col-quota" data-mobile-label="Tuần">${miniQuotaBar(weekly, 1, `Hạn mức tuần · ${quotaStamp}`)}</td>
    <td class="ma-col-extra" data-mobile-label="Extra">${miniQuotaBar(extra, 1, `Token bổ sung · ${quotaStamp}`)}</td>
    <td class="ma-col-route">${routeButtonHtml(a, busyRouteIds)}</td>
    <td class="ma-col-actions">
      <div class="ma-row-actions" data-owner="${id}">
        <button type="button" class="quiet ma-act" data-account-refresh="${id}" ${refreshingQuota ? 'disabled' : ''} title="Làm mới hạn mức tuần &amp; extra (${escapeHTML(quotaStamp)})" aria-label="Làm mới hạn mức ${escapeHTML(a.label)}">${refreshingQuota ? '…' : '↻'}</button>
        <button type="button" class="quiet ma-act" data-action="account-check" ${checking ? 'disabled' : ''} title="Kiểm tra phiên Muse (${escapeHTML(sessionStamp)})">${checking ? 'Đang kiểm…' : 'Kiểm tra'}</button>
        <button type="button" class="quiet ma-act" data-action="account-session" data-session-id="${id}" title="Thay cookie phiên Muse">Cookie</button>
        <button type="button" class="quiet ma-act" data-action="account-rename" title="Đổi tên hiển thị">Tên</button>
        <button type="button" class="quiet ma-act danger" data-action="account-delete" title="Xóa tài khoản khỏi Abyss" aria-label="Xóa ${escapeHTML(a.label)}">✕</button>
      </div>
    </td>
  </tr>`;
}

function renderCardItem(a, { selectedIds, busyRouteIds, busyCheckIds, busyQuotaIds }) {
  const id = escapeHTML(a.id);
  const state = accountState(a);
  const checked = selectedIds.has(a.id);
  const weekly = a.quota?.weekly_used_pct;
  const extra = a.quota?.extra_used_pct;
  const wTone = quotaTone(weekly);
  const eTone = quotaTone(extra);
  const checking = busyCheckIds.has(a.id);
  const refreshingQuota = busyQuotaIds.has(a.id);
  const initial = (String(a.label || 'M').trim()[0] || 'M').toUpperCase();
  return `<article class="api-account ma-card ${checked ? 'is-selected' : ''} state-${state}" data-owner="${id}" data-label="${escapeHTML(a.label)}">
    <div class="ma-card-head">
      <label class="ma-card-select"><input type="checkbox" class="ma-checkbox" data-select-id="${id}" ${checked ? 'checked' : ''} aria-label="Chọn ${escapeHTML(a.label)}"><span class="ma-card-avatar">${escapeHTML(initial)}</span></label>
      <div class="ma-card-title">
        <h3 class="ma-name">${escapeHTML(a.label)}</h3>
        <div class="ma-card-badges">${accountBadge(a)}${a.cooldown_left > 0 ? `<span class="ma-chip is-cooldown">Nghỉ ${formatCooldown(a.cooldown_left)}</span>` : ''}</div>
      </div>
      ${routeButtonHtml(a, busyRouteIds)}
    </div>
    <div class="ma-card-quotas">
      <div class="ma-card-metric tone-${wTone}">
        <div class="ma-quota-head"><span>Tuần</span><strong>${Number.isFinite(weekly) ? weekly.toFixed(1) + '%' : 'Chưa đọc'}</strong></div>
        <div class="ma-mini-track"><i style="width:${Number.isFinite(weekly) ? Math.min(100, Math.max(0, weekly)) : 0}%"></i></div>
      </div>
      <div class="ma-card-metric tone-${eTone}">
        <div class="ma-quota-head"><span>Extra</span><strong>${Number.isFinite(extra) ? extra.toFixed(1) + '%' : 'Chưa đọc'}</strong></div>
        <div class="ma-mini-track"><i style="width:${Number.isFinite(extra) ? Math.min(100, Math.max(0, extra)) : 0}%"></i></div>
      </div>
    </div>
    <div class="ma-card-meta">
      <small>Hạn mức: ${shortTime(a.quota?.checked_at)}</small>
      <small>Phiên: ${shortTime(a.checked_at)}</small>
    </div>
    <div class="ma-card-actions" data-owner="${id}">
      <button type="button" class="quiet ma-act" data-account-refresh="${id}" ${refreshingQuota ? 'disabled' : ''}>${refreshingQuota ? 'Đang đọc…' : '↻ Hạn mức'}</button>
      <button type="button" class="quiet ma-act" data-action="account-check" ${checking ? 'disabled' : ''}>${checking ? 'Đang kiểm…' : 'Kiểm tra'}</button>
      <button type="button" class="quiet ma-act" data-action="account-session" data-session-id="${id}">Cookie</button>
      <button type="button" class="quiet ma-act" data-action="account-rename">Đổi tên</button>
      <button type="button" class="quiet ma-act danger" data-action="account-delete">Xóa</button>
    </div>
  </article>`;
}

function createSessionDialog(post, refresh, notice) {
  let dialog = document.getElementById('muse-session-edit');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'muse-session-edit';
  dialog.className = 'ma-dialog ma-dialog-sm';
  dialog.setAttribute('aria-labelledby', 'session-heading');
  dialog.innerHTML = `<form class="ma-dialog-shell" autocomplete="off">
    <div class="ma-dialog-head">
      <div><p class="eyebrow">TÀI KHOẢN MUSE AI</p><h2 id="session-heading"></h2><small class="muted">Tài khoản: <strong id="session-account-name"></strong></small></div>
      <button type="button" class="quiet ma-dialog-x" data-close aria-label="Đóng">✕</button>
    </div>
    <div class="ma-dialog-body">
      <div data-fields="account-session">
        <label for="muse-new-session">Cookie phiên mới</label>
        <input id="muse-new-session" name="session" type="password" maxlength="15500" autocomplete="off" spellcheck="false" aria-describedby="session-format" placeholder="hatch_sess=…; hatch_vml=…">
        <p id="session-format" class="muted small">Dán chuỗi Cookie hoặc danh sách JSON có <code>hatch_sess</code> và <code>hatch_vml</code>. Muse sẽ xác minh lại sau khi lưu.</p>
      </div>
      <div data-fields="account-rename">
        <label for="muse-new-label">Tên hiển thị mới</label>
        <input id="muse-new-label" name="label" type="text" maxlength="64" placeholder="Ví dụ: Studio 02">
      </div>
      <p data-fields="account-delete" class="ma-delete-warn">Xóa tài khoản này và cookie đã lưu khỏi Abyss Studio? Hành động này không xóa tệp video đã tải.</p>
      <output role="status" class="ma-dialog-output"></output>
    </div>
    <div class="ma-dialog-foot">
      <button type="button" class="quiet" data-close>Hủy</button>
      <button type="submit"></button>
    </div>
  </form>`;
  document.body.append(dialog);

  const form = dialog.querySelector('form');
  const save = form.querySelector('[type=submit]');
  const closeBtns = [...dialog.querySelectorAll('[data-close]')];
  const feedback = form.querySelector('output');
  let selected = null, saving = false;

  const closeDialog = () => { if (!saving) dialog.close(); };
  closeBtns.forEach(btn => { btn.onclick = closeDialog; });
  dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
  dialog.addEventListener('click', e => { if (e.target === dialog && !saving) dialog.close(); });
  dialog.addEventListener('close', () => { form.reset(); selected = null; feedback.textContent = ''; });

  dialog._openFor = ({ id, label, action }) => {
    const spec = actions[action];
    if (!spec) return;
    selected = { id, label, action };
    form.reset();
    dialog.querySelector('#session-heading').textContent = spec.title;
    dialog.querySelector('#session-account-name').textContent = label;
    for (const section of form.querySelectorAll('[data-fields]')) {
      section.hidden = section.dataset.fields !== action;
      const input = section.querySelector('input');
      if (input) { input.disabled = section.hidden; input.required = !section.hidden; }
    }
    feedback.textContent = '';
    save.textContent = spec.save;
    save.className = action === 'account-delete' ? 'danger' : 'primary';
    if (action === 'account-rename') form.elements.label.value = label;
    dialog.showModal();
    const target = form.querySelector('input:enabled') || closeBtns[0];
    target?.focus();
    if (action === 'account-rename' && target?.select) target.select();
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (!selected || saving) return;
    const { id, label, action } = selected;
    const body = { id };
    if (action === 'account-session') body.session = form.elements.session.value;
    if (action === 'account-rename') body.label = form.elements.label.value;
    saving = true;
    save.disabled = true;
    closeBtns.forEach(b => { b.disabled = true; });
    const input = form.querySelector('input:enabled');
    if (input) input.readOnly = true;
    feedback.textContent = actions[action].busy;
    try {
      const result = await post(action, body);
      dialog.close();
      form.reset();
      if (action === 'account-session') notice('Đã lưu cookie cho ' + label + '.' + (result.checking ? ' Muse đang xác minh phiên.' : ''));
      if (action === 'account-rename') notice('Đã đổi tên thành ' + result.label + '.');
      if (action === 'account-delete') notice('Đã xóa ' + label + ' khỏi Abyss.');
      await refresh();
    } catch (e) {
      feedback.textContent = e.message;
      if (input) input.focus();
    } finally {
      saving = false;
      save.disabled = false;
      closeBtns.forEach(b => { b.disabled = false; });
      if (input) input.readOnly = false;
    }
  };
  return dialog;
}

function createAddAccountDialog(post, refresh, notice) {
  let dialog = document.getElementById('muse-add-dialog');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'muse-add-dialog';
  dialog.className = 'ma-dialog';
  dialog.setAttribute('aria-labelledby', 'muse-add-heading');
  dialog.innerHTML = `<div class="ma-dialog-shell">
    <div class="ma-dialog-head">
      <div><p class="eyebrow">KẾT NỐI TÀI KHOẢN MUSE</p><h2 id="muse-add-heading">Thêm tài khoản Muse AI</h2><small class="muted">Mọi tài khoản mới được lưu ở chế độ Dự phòng an toàn cho đến khi bạn bật Luân phiên.</small></div>
      <button type="button" class="quiet ma-dialog-x" data-close aria-label="Đóng">✕</button>
    </div>
    <div class="ma-dialog-tabs" role="tablist">
      <button type="button" role="tab" class="ma-tab is-active" data-add-tab="single" aria-selected="true">Thêm 1 tài khoản</button>
      <button type="button" role="tab" class="ma-tab" data-add-tab="bulk" aria-selected="false">Nhập nhiều (Bulk / JSON)</button>
    </div>
    <form id="muse-add-single-form" class="ma-dialog-body" autocomplete="off">
      <label class="ma-field">Tên hiển thị *<input name="label" maxlength="64" required placeholder="Ví dụ: Studio 05"></label>
      <label class="ma-field">Cookie phiên Muse *<input name="session" type="password" required maxlength="15500" spellcheck="false" autocomplete="off" placeholder="hatch_sess=…; hatch_vml=… hoặc mảng JSON cookie"></label>
      <p class="muted small">Cần đủ <code>hatch_sess</code> và <code>hatch_vml</code>. Tài khoản mới sẽ nằm ở trạng thái <strong>Dự phòng</strong> để tránh nhận nhầm job trước khi kiểm tra.</p>
      <output role="status" class="ma-dialog-output"></output>
      <div class="ma-dialog-foot"><button type="button" class="quiet" data-close>Đóng</button><button type="submit" class="primary">Thêm tài khoản dự phòng</button></div>
    </form>
    <form id="muse-add-bulk-form" class="ma-dialog-body" autocomplete="off" hidden>
      <div class="ma-bulk-import-head">
        <label class="ma-field-label" for="muse-bulk-raw">Danh sách tài khoản (mỗi dòng <code>Tên | cookie</code> hoặc JSON <code>[{label, session}]</code>)</label>
        <label class="button quiet ma-file-btn">Nạp tệp JSON/TXT<input id="muse-bulk-file" type="file" accept=".json,.txt,application/json,text/plain" hidden></label>
      </div>
      <textarea id="muse-bulk-raw" name="raw" rows="8" spellcheck="false" placeholder="Studio 01 | hatch_sess=...; hatch_vml=...&#10;Studio 02 | hatch_sess=...; hatch_vml=...&#10;hoặc dán JSON từ accounts.json"></textarea>
      <p class="muted small">Hỗ trợ tối đa 100 tài khoản/lượt. Tự bỏ qua tên bị trùng và giữ mọi tài khoản mới ở chế độ <strong>Dự phòng</strong>.</p>
      <output role="status" class="ma-dialog-output"></output>
      <div class="ma-dialog-foot"><button type="button" class="quiet" data-close>Đóng</button><button type="submit" class="primary">Nhập hàng loạt</button></div>
    </form>
  </div>`;
  document.body.append(dialog);

  const singleForm = dialog.querySelector('#muse-add-single-form');
  const bulkForm = dialog.querySelector('#muse-add-bulk-form');
  const tabs = [...dialog.querySelectorAll('[data-add-tab]')];
  const closeBtns = [...dialog.querySelectorAll('[data-close]')];
  const fileInput = dialog.querySelector('#muse-bulk-file');
  let working = false;

  const setTab = mode => {
    tabs.forEach(t => {
      const active = t.dataset.addTab === mode;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    singleForm.hidden = mode !== 'single';
    bulkForm.hidden = mode !== 'bulk';
    const focusEl = mode === 'single' ? singleForm.elements.label : bulkForm.elements.raw;
    focusEl?.focus();
  };
  tabs.forEach(t => { t.onclick = () => { if (!working) setTab(t.dataset.addTab); }; });
  closeBtns.forEach(b => { b.onclick = () => { if (!working) dialog.close(); }; });
  dialog.addEventListener('cancel', e => { if (working) e.preventDefault(); });
  dialog.addEventListener('click', e => { if (e.target === dialog && !working) dialog.close(); });
  dialog.addEventListener('close', () => {
    singleForm.reset();
    bulkForm.reset();
    singleForm.querySelector('output').textContent = '';
    bulkForm.querySelector('output').textContent = '';
  });

  fileInput.onchange = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 1.8 * 1024 * 1024) {
      bulkForm.querySelector('output').textContent = 'Tệp quá lớn (tối đa 1.8 MB).';
      event.target.value = '';
      return;
    }
    try {
      bulkForm.elements.raw.value = await file.text();
      bulkForm.querySelector('output').textContent = `Đã nạp ${file.name}. Nhấn “Nhập hàng loạt” để thêm.`;
    } catch {
      bulkForm.querySelector('output').textContent = 'Không đọc được tệp đã chọn.';
    }
    event.target.value = '';
  };

  singleForm.onsubmit = async event => {
    event.preventDefault();
    if (working) return;
    const out = singleForm.querySelector('output');
    const submit = singleForm.querySelector('[type=submit]');
    working = true; submit.disabled = true; out.textContent = 'Đang kết nối…';
    try {
      const res = await post('accounts', { label: singleForm.elements.label.value, session: singleForm.elements.session.value });
      singleForm.reset();
      notice(`Đã thêm tài khoản dự phòng “${res.label}”.`);
      dialog.close();
      await refresh();
    } catch (e) {
      out.textContent = e.message;
    } finally {
      working = false; submit.disabled = false;
      singleForm.elements.session.value = '';
    }
  };

  bulkForm.onsubmit = async event => {
    event.preventDefault();
    if (working) return;
    const out = bulkForm.querySelector('output');
    const submit = bulkForm.querySelector('[type=submit]');
    working = true; submit.disabled = true; out.textContent = 'Đang kiểm tra và nhập danh sách tài khoản…';
    try {
      const res = await post('accounts-bulk-import', { raw: bulkForm.elements.raw.value });
      const parts = [
        `Đã thêm ${res.added.length}/${res.total} tài khoản (Dự phòng)`,
        res.skipped.length ? `bỏ qua ${res.skipped.length} trùng tên` : '',
        res.errors.length ? `${res.errors.length} lỗi` : '',
      ].filter(Boolean);
      const summary = parts.join(' · ') + '.';
      if (res.errors.length) {
        const firstErr = res.errors.slice(0, 3).map(e => `${e.label}: ${e.error}`).join(' | ');
        out.textContent = `${summary} Chi tiết: ${firstErr}`;
      } else {
        out.textContent = summary;
      }
      if (res.added.length) {
        notice(summary);
        await refresh();
        if (!res.errors.length) dialog.close();
      }
    } catch (e) {
      out.textContent = e.message;
    } finally {
      working = false; submit.disabled = false;
    }
  };

  dialog._openMode = (mode = 'single') => {
    dialog.showModal();
    setTab(mode);
  };
  return dialog;
}

function createProxyDialog(post, refresh, notice, onProxyChanged) {
  let dialog = document.getElementById('muse-proxy-dialog');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'muse-proxy-dialog';
  dialog.className = 'ma-dialog';
  dialog.setAttribute('aria-labelledby', 'muse-proxy-heading');
  dialog.innerHTML = `<form class="ma-dialog-shell" autocomplete="off">
    <div class="ma-dialog-head">
      <div><p class="eyebrow">MẠNG RIÊNG CHO MUSE GATEWAY</p><h2 id="muse-proxy-heading">VPN tách luồng &amp; Proxy HTTP</h2></div>
      <button type="button" class="quiet ma-dialog-x" data-close aria-label="Đóng">✕</button>
    </div>
    <div class="ma-dialog-body">
      <div id="muse-proxy-live-box" class="ma-vpn-detail-box">
        <span class="ma-dot dot-needs_check"></span>
        <div><strong id="muse-proxy-summary">Đang kiểm tra cấu hình…</strong><small id="muse-proxy-sub" class="muted">Chỉ áp dụng cho Muse Gateway (:18610), không ảnh hưởng Windows / Codex / Chrome cá nhân.</small></div>
      </div>
      <label class="ma-field">Proxy HTTP thay thế (Mỹ US / Nhật JP / Úc AU / Singapore SG)
        <input name="proxy" type="text" maxlength="512" spellcheck="false" autocomplete="off" placeholder="Ví dụ: 1.2.3.4:5803:user:pass hoặc http://user:pass@1.2.3.4:5803">
      </label>
      <p class="muted small">Để trống nếu dùng <strong>VPN tách luồng <code>wireproxy :18619</code></strong>. Tránh IP Việt Nam (VN) và khối Châu Âu (DE/NL/FR/GB) vì Meta Muse chặn vùng. Mật khẩu chỉ lưu cục bộ trong <code>data/muse-api-vip/.env</code>.</p>
      <output role="status" class="ma-dialog-output"></output>
    </div>
    <div class="ma-dialog-foot ma-proxy-foot">
      <button type="button" class="quiet" data-proxy-btn="test">Kiểm tra IP &amp; Vùng</button>
      <button type="button" class="quiet danger" data-proxy-btn="clear">Gỡ Proxy</button>
      <span class="ma-spacer"></span>
      <button type="button" class="quiet" data-close>Đóng</button>
      <button type="submit" class="primary" data-proxy-btn="save">Lưu &amp; Khởi động lại Muse</button>
    </div>
  </form>`;
  document.body.append(dialog);

  const form = dialog.querySelector('form');
  const input = form.elements.proxy;
  const out = form.querySelector('output');
  const summary = dialog.querySelector('#muse-proxy-summary');
  const sub = dialog.querySelector('#muse-proxy-sub');
  const dot = dialog.querySelector('#muse-proxy-live-box .ma-dot');
  const buttons = [...dialog.querySelectorAll('button')];
  const closeBtns = [...dialog.querySelectorAll('[data-close]')];
  let busy = false;

  const setBusy = v => { busy = v; buttons.forEach(b => { b.disabled = v; }); };
  closeBtns.forEach(b => { b.onclick = () => { if (!busy) dialog.close(); }; });
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  dialog.addEventListener('click', e => { if (e.target === dialog && !busy) dialog.close(); });

  const syncStatus = async () => {
    try {
      const r = await fetch('/api/studio/muse/proxy', { cache: 'no-store' });
      if (!r.ok) throw Error();
      const st = await r.json();
      const desc = describeNetworkBadge(null, st);
      summary.textContent = desc.shortLabel;
      sub.textContent = desc.detail;
      dot.className = 'ma-dot ' + (desc.tone === 'ok' ? 'dot-active' : 'dot-needs_check');
      onProxyChanged?.(st);
      return st;
    } catch {
      summary.textContent = 'Chưa đọc được cấu hình mạng Muse';
      dot.className = 'ma-dot dot-needs_check';
      return null;
    }
  };

  dialog.querySelector('[data-proxy-btn="test"]').onclick = async () => {
    if (busy) return;
    setBusy(true); out.textContent = 'Đang kiểm tra IP và vùng qua đường dẫn hiện tại…';
    try {
      const res = await post('proxy', { action: 'test', proxy: input.value });
      if (!res.ok) { out.textContent = 'Lỗi kết nối proxy: ' + (res.error || 'không phản hồi'); return; }
      const place = [res.city, res.country || res.countryCode].filter(Boolean).join(', ');
      const tag = res.region_verdict === 'ok' ? 'Hợp lệ' : 'Cảnh báo';
      out.textContent = `[${tag}] IP ${res.ip} · ${place || 'Không rõ vùng'} (${res.latencyMs}ms) — ${res.region_note}`;
    } catch (e) { out.textContent = e.message; } finally { setBusy(false); }
  };

  dialog.querySelector('[data-proxy-btn="clear"]').onclick = async () => {
    if (busy) return;
    setBusy(true); out.textContent = 'Đang gỡ proxy và khởi động lại Muse Gateway…';
    try {
      const res = await post('proxy', { action: 'clear' });
      input.value = '';
      out.textContent = res.online ? 'Đã gỡ proxy và khởi động lại Muse Gateway thành công.' : 'Đã gỡ proxy (hãy mở lại App nếu cổng 18610 chưa lên).';
      notice('Đã gỡ proxy của Muse Gateway.');
      await syncStatus(); await refresh();
    } catch (e) { out.textContent = e.message; } finally { setBusy(false); }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    if (!input.value.trim()) { out.textContent = 'Nhập chuỗi proxy HTTP (US/JP/AU/SG) trước khi lưu.'; return; }
    setBusy(true); out.textContent = 'Đang lưu proxy và khởi động lại Muse Gateway…';
    try {
      const res = await post('proxy', { action: 'save', proxy: input.value });
      input.value = '';
      out.textContent = res.online ? `Đã lưu (${res.proxy.masked}) và khởi động lại Muse Gateway thành công.` : `Đã lưu (${res.proxy.masked}). Hãy khởi động lại App để áp dụng.`;
      notice('Đã cập nhật Proxy cho Muse Gateway.');
      await syncStatus(); await refresh();
    } catch (e) { out.textContent = e.message; } finally { setBusy(false); }
  };

  dialog._syncStatus = syncStatus;
  dialog._open = () => {
    out.textContent = '';
    dialog.showModal();
    syncStatus();
  };
  return dialog;
}

export function mountAccountManager(panel, { post, refresh, notice, setGateway }) {
  const ui = {
    gateway: null,
    proxyStatus: null,
    viewMode: readStored(VIEW_STORAGE_KEY, 'table', ['table', 'cards']),
    statusFilter: 'all',
    searchQuery: '',
    sortBy: readStored(SORT_STORAGE_KEY, 'weekly_asc', ['weekly_asc', 'weekly_desc', 'extra_asc', 'status', 'name_asc']),
    selectedIds: new Set(),
    busyRouteIds: new Set(),
    busyCheckIds: new Set(),
    busyQuotaIds: new Set(),
    bulkJob: null, // { kind, total, done, label, aborted }
    legacy: false,
  };

  panel.classList.add('ma-panel');
  panel.innerHTML = `
    <div class="ma-header">
      <div class="ma-header-title">
        <span id="ma-service-dot" class="service-indicator"></span>
        <div>
          <div class="ma-title-line">
            <h2>Quản lý Tài khoản Muse AI</h2>
            <span id="ma-service-badge" class="badge neutral">Đang kết nối…</span>
          </div>
          <small id="ma-service-sub" class="muted">Quản lý tập trung nhiều tài khoản, hạn mức và chế độ luân phiên trên 1 màn hình.</small>
        </div>
      </div>
      <div class="ma-header-actions">
        <button type="button" id="ma-open-add" class="primary">＋ Thêm tài khoản</button>
        <button type="button" id="ma-open-proxy" class="quiet">⚙ Proxy / VPN</button>
        <a href="#production" class="button quiet">Tạo cảnh →</a>
      </div>
    </div>

    <div id="ma-kpi-bar" class="ma-kpi-bar" role="region" aria-label="Tổng quan tài khoản Muse">
      <button type="button" class="ma-kpi is-active" data-kpi="all"><span class="ma-kpi-label">Tổng acc</span><strong data-kpi-val="total">0</strong></button>
      <button type="button" class="ma-kpi tone-teal" data-kpi="rotating"><span class="ma-kpi-label">Luân phiên</span><strong data-kpi-val="rotating">0</strong></button>
      <button type="button" class="ma-kpi tone-slate" data-kpi="paused"><span class="ma-kpi-label">Dự phòng</span><strong data-kpi-val="paused">0</strong></button>
      <button type="button" class="ma-kpi tone-blue" data-kpi="available"><span class="ma-kpi-label">Còn quota</span><strong data-kpi-val="available">0</strong></button>
      <button type="button" class="ma-kpi tone-rose" data-kpi="expired"><span class="ma-kpi-label">Hết hạn</span><strong data-kpi-val="expired">0</strong></button>
      <button type="button" id="ma-vpn-pill" class="ma-vpn-pill tone-warn" title="Mở cấu hình VPN tách luồng &amp; Proxy HTTP">
        <i aria-hidden="true"></i><span id="ma-vpn-text">Đang kiểm tra mạng…</span>
      </button>
    </div>

    <div id="ma-warning" class="ma-warning" role="status" hidden></div>

    <div class="ma-toolbar">
      <div class="ma-search-wrap">
        <input id="ma-search" type="search" placeholder="Tìm tài khoản…" aria-label="Tìm tài khoản Muse">
        <button type="button" id="ma-search-clear" class="ma-clear-btn" aria-label="Xóa từ khóa" hidden>✕</button>
      </div>
      <div id="ma-filter-pills" class="ma-filter-pills" role="group" aria-label="Lọc theo trạng thái">
        <button type="button" class="ma-pill is-active" data-filter="all">Tất cả <b data-pill-count="all">0</b></button>
        <button type="button" class="ma-pill" data-filter="rotating">Luân phiên <b data-pill-count="rotating">0</b></button>
        <button type="button" class="ma-pill" data-filter="paused">Dự phòng <b data-pill-count="paused">0</b></button>
        <button type="button" class="ma-pill" data-filter="available">Còn quota <b data-pill-count="available">0</b></button>
        <button type="button" class="ma-pill" data-filter="expired">Hết hạn <b data-pill-count="expired">0</b></button>
        <button type="button" class="ma-pill" data-filter="needs_check" hidden>Cần kiểm <b data-pill-count="needs_check">0</b></button>
      </div>
      <div class="ma-toolbar-right">
        <select id="ma-sort" aria-label="Sắp xếp tài khoản" title="Sắp xếp danh sách tài khoản">
          <option value="weekly_asc">% Tuần thấp nhất</option>
          <option value="weekly_desc">% Tuần cao nhất</option>
          <option value="extra_asc">% Extra thấp nhất</option>
          <option value="status">Trạng thái ưu tiên</option>
          <option value="name_asc">Tên A → Z</option>
        </select>
        <div class="ma-view-toggle" role="group" aria-label="Chế độ hiển thị">
          <button type="button" data-view="table" aria-pressed="true" title="Chế độ Bảng mật độ cao">Bảng</button>
          <button type="button" data-view="cards" aria-pressed="false" title="Chế độ Thẻ chi tiết">Thẻ</button>
        </div>
      </div>
    </div>

    <div class="ma-bulk-bar">
      <div class="ma-bulk-left">
        <span id="ma-visible-summary" class="muted small">0 tài khoản</span>
        <button type="button" id="ma-clear-selection" class="link-button" hidden>Bỏ chọn</button>
      </div>
      <div class="ma-bulk-actions">
        <button type="button" id="ma-bulk-check" class="quiet ma-bulk-btn" title="Kiểm tra phiên các tài khoản đang chọn (hoặc tất cả đang hiển thị)">Kiểm tra phiên</button>
        <button type="button" id="ma-bulk-quota" class="quiet ma-bulk-btn" title="Làm mới hạn mức tuần &amp; extra cho các tài khoản đang chọn (hoặc đang hiển thị)">Làm mới quota</button>
        <button type="button" id="ma-auto-pause" class="quiet ma-bulk-btn is-amber" title="Tự động chuyển mọi tài khoản đang luân phiên có hạn mức tuần từ 90% trở lên sang Dự phòng">Dự phòng ≥90% <b id="ma-auto-pause-count">0</b></button>
        <button type="button" id="ma-bulk-enable" class="quiet ma-bulk-btn" hidden>Bật luân phiên</button>
        <button type="button" id="ma-bulk-pause" class="quiet ma-bulk-btn" hidden>Chuyển dự phòng</button>
      </div>
    </div>

    <div id="ma-bulk-progress" class="ma-bulk-progress" hidden>
      <div class="ma-bulk-progress-info">
        <span class="spinner ma-mini-spin" aria-hidden="true"></span>
        <span id="ma-bulk-progress-text">Đang xử lý…</span>
        <button type="button" id="ma-bulk-stop" class="quiet danger ma-act">Dừng</button>
      </div>
      <div class="ma-mini-track ma-bulk-track"><i id="ma-bulk-progress-fill" style="width:0%"></i></div>
    </div>

    <div id="ma-list-host" class="ma-list-host"><p class="empty-state">Đang đọc danh sách tài khoản Muse…</p></div>
    <div id="ma-proof" class="api-proof" hidden></div>
  `;

  const sessionDialog = createSessionDialog(post, refresh, notice);
  const addDialog = createAddAccountDialog(post, refresh, notice);
  const proxyDialog = createProxyDialog(post, refresh, notice, st => {
    ui.proxyStatus = st;
    renderNetworkPill();
  });

  const $p = sel => panel.querySelector(sel);
  const searchInput = $p('#ma-search');
  const searchClear = $p('#ma-search-clear');
  const sortSelect = $p('#ma-sort');
  sortSelect.value = ui.sortBy;

  // Legacy backend detection (keeps compatibility with older running servers)
  panel.addEventListener('click', event => {
    if (!ui.legacy || !event.target.closest('button[data-action]')) return;
    event.stopImmediatePropagation();
    notice('Để sửa tài khoản ngay, mở Open-Muse-Accounts.cmd trong thư mục abyss-studio.');
  }, true);
  fetch('/api/studio/muse/account-management', { cache: 'no-store' }).then(r => {
    if (r.status !== 404) return;
    ui.legacy = true;
    const warn = $p('#ma-warning');
    warn.hidden = false;
    warn.textContent = 'Dịch vụ web đang dùng bản cũ. Mở Open-Muse-Accounts.cmd trong thư mục abyss-studio để chỉnh tài khoản ngay trong cửa sổ Abyss.';
  }).catch(() => {});

  function getAccounts() {
    return Array.isArray(ui.gateway?.accounts) ? ui.gateway.accounts : [];
  }

  function getVisibleAccounts() {
    return filterAndSortAccounts(getAccounts(), {
      query: ui.searchQuery,
      status: ui.statusFilter,
      sort: ui.sortBy,
      threshold: AUTO_PAUSE_THRESHOLD,
    });
  }

  function renderNetworkPill() {
    const pill = $p('#ma-vpn-pill');
    const text = $p('#ma-vpn-text');
    const desc = describeNetworkBadge(ui.gateway, ui.proxyStatus);
    pill.className = 'ma-vpn-pill tone-' + desc.tone;
    pill.title = desc.detail;
    text.textContent = desc.shortLabel;
  }

  function renderProgress() {
    const box = $p('#ma-bulk-progress');
    const job = ui.bulkJob;
    if (!job) { box.hidden = true; return; }
    box.hidden = false;
    const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
    $p('#ma-bulk-progress-text').textContent = `${job.title} (${job.done}/${job.total})${job.current ? ' · ' + job.current : ''}${job.aborted ? ' — đang dừng…' : ''}`;
    $p('#ma-bulk-progress-fill').style.width = pct + '%';
    $p('#ma-bulk-stop').disabled = job.aborted;
  }

  function renderAll() {
    const g = ui.gateway;
    const accounts = getAccounts();
    const idSet = new Set(accounts.map(a => a.id));
    for (const id of [...ui.selectedIds]) {
      if (!idSet.has(id)) ui.selectedIds.delete(id);
    }

    // Header service status
    const dot = $p('#ma-service-dot');
    const badge = $p('#ma-service-badge');
    const sub = $p('#ma-service-sub');
    dot.classList.toggle('ready', Boolean(g?.ready_for_generation));
    if (!g) {
      badge.className = 'badge neutral';
      badge.textContent = 'Đang kết nối…';
    } else if (g.running) {
      badge.className = g.ready_for_generation ? 'badge good' : 'badge';
      badge.textContent = g.ready_for_generation ? 'API Sẵn sàng' : 'API Hoạt động · Chưa có acc sẵn';
      sub.textContent = `Chạy nền cục bộ (${g.account_count ?? accounts.length} tài khoản) · tự luân phiên khi tạo cảnh.`;
    } else {
      badge.className = 'badge session-expired';
      badge.textContent = 'API Ngoại tuyến';
      sub.textContent = g.error || 'Mở Open-Muse-API.cmd hoặc tải lại sau vài giây để tự khởi động.';
    }

    // KPIs & Filter counts
    const kpi = computeAccountKpis(accounts, AUTO_PAUSE_THRESHOLD);
    $p('[data-kpi-val="total"]').textContent = String(kpi.total);
    $p('[data-kpi-val="rotating"]').textContent = String(kpi.rotating);
    $p('[data-kpi-val="paused"]').textContent = String(kpi.paused);
    $p('[data-kpi-val="available"]').textContent = String(kpi.available);
    $p('[data-kpi-val="expired"]').textContent = String(kpi.expired);
    $p('[data-kpi="expired"]').classList.toggle('has-alert', kpi.expired > 0);

    for (const btn of panel.querySelectorAll('.ma-kpi[data-kpi]')) {
      btn.classList.toggle('is-active', btn.dataset.kpi === ui.statusFilter);
    }

    $p('[data-pill-count="all"]').textContent = String(kpi.total);
    $p('[data-pill-count="rotating"]').textContent = String(kpi.rotating);
    $p('[data-pill-count="paused"]').textContent = String(kpi.paused);
    $p('[data-pill-count="available"]').textContent = String(kpi.available);
    $p('[data-pill-count="expired"]').textContent = String(kpi.expired);
    const needsBtn = $p('.ma-pill[data-filter="needs_check"]');
    needsBtn.hidden = kpi.needsCheck === 0 && ui.statusFilter !== 'needs_check';
    $p('[data-pill-count="needs_check"]').textContent = String(kpi.needsCheck);
    for (const btn of panel.querySelectorAll('.ma-pill[data-filter]')) {
      btn.classList.toggle('is-active', btn.dataset.filter === ui.statusFilter);
    }

    renderNetworkPill();

    // View toggle buttons
    for (const btn of panel.querySelectorAll('[data-view]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.view === ui.viewMode));
    }

    // Compact warning bar
    const warn = $p('#ma-warning');
    const warnMsg = accountWarning(accounts);
    if (!ui.legacy) {
      if (warnMsg) {
        warn.hidden = false;
        warn.innerHTML = `<span>${escapeHTML(warnMsg)}</span>${kpi.expired ? '<button type="button" class="quiet ma-act" data-quick-filter="expired">Xem hết hạn</button>' : ''}${kpi.needsCheck ? '<button type="button" class="quiet ma-act" data-quick-filter="needs_check">Xem cần kiểm</button>' : ''}`;
      } else {
        warn.hidden = true;
        warn.textContent = '';
      }
    }

    // Visible list & bulk bar
    const visible = getVisibleAccounts();
    const selCount = ui.selectedIds.size;
    const bulkBusy = Boolean(ui.bulkJob);
    const targetCount = selCount || visible.length;
    $p('#ma-visible-summary').textContent = selCount
      ? `Đã chọn ${selCount} / ${accounts.length} tài khoản`
      : (visible.length === accounts.length ? `${accounts.length} tài khoản` : `Hiển thị ${visible.length} / ${accounts.length} tài khoản`);
    $p('#ma-clear-selection').hidden = selCount === 0;

    const btnCheck = $p('#ma-bulk-check');
    const btnQuota = $p('#ma-bulk-quota');
    const btnAutoPause = $p('#ma-auto-pause');
    const btnEnable = $p('#ma-bulk-enable');
    const btnPause = $p('#ma-bulk-pause');
    btnCheck.textContent = selCount ? `Kiểm tra phiên (${selCount})` : `Kiểm tra phiên (${visible.length})`;
    btnQuota.textContent = selCount ? `Làm mới quota (${selCount})` : `Làm mới quota (${visible.length})`;
    btnCheck.disabled = bulkBusy || !g?.running || targetCount === 0;
    btnQuota.disabled = bulkBusy || !g?.running || targetCount === 0;
    $p('#ma-auto-pause-count').textContent = String(kpi.highWeekly);
    btnAutoPause.disabled = bulkBusy || !g?.running || kpi.highWeekly === 0;
    btnEnable.hidden = selCount === 0;
    btnPause.hidden = selCount === 0;
    btnEnable.disabled = bulkBusy || !g?.running;
    btnPause.disabled = bulkBusy || !g?.running;
    renderProgress();

    // Main list body (preserve table scroll offset across updates)
    const host = $p('#ma-list-host');
    const prevScrollTop = host.querySelector('.ma-table-wrap')?.scrollTop || 0;
    if (!g) {
      host.innerHTML = '<p class="empty-state">Đang tải danh sách tài khoản Muse…</p>';
    } else if (!accounts.length) {
      host.innerHTML = g.running
        ? '<div class="ma-empty"><p>Chưa có tài khoản Muse nào được kết nối.</p><button type="button" class="primary" data-empty-add>＋ Thêm tài khoản đầu tiên</button></div>'
        : '<div class="ma-empty"><p>Muse API đang ngoại tuyến. Mở <code>Open-Muse-API.cmd</code> hoặc tải lại sau vài giây.</p></div>';
    } else if (!visible.length) {
      host.innerHTML = '<div class="ma-empty"><p>Không có tài khoản nào khớp bộ lọc hiện tại.</p><button type="button" class="quiet" data-reset-filter>Hiện tất cả tài khoản</button></div>';
    } else if (ui.viewMode === 'table') {
      const allVisibleSelected = visible.every(a => ui.selectedIds.has(a.id));
      const someVisibleSelected = !allVisibleSelected && visible.some(a => ui.selectedIds.has(a.id));
      host.innerHTML = `<div class="ma-table-wrap"><table class="ma-table">
        <thead><tr>
          <th class="ma-col-check"><input type="checkbox" class="ma-checkbox" data-select-all ${allVisibleSelected ? 'checked' : ''} aria-label="Chọn tất cả tài khoản đang hiển thị"></th>
          <th class="ma-col-name">Tài khoản</th>
          <th class="ma-col-quota">Tuần</th>
          <th class="ma-col-extra">Extra</th>
          <th class="ma-col-route">Chế độ</th>
          <th class="ma-col-actions">Thao tác</th>
        </tr></thead>
        <tbody>${visible.map(a => renderTableRow(a, ui)).join('')}</tbody>
      </table></div>`;
      const selectAll = host.querySelector('[data-select-all]');
      if (selectAll) selectAll.indeterminate = someVisibleSelected;
      const wrap = host.querySelector('.ma-table-wrap');
      if (wrap && prevScrollTop) wrap.scrollTop = prevScrollTop;
    } else {
      host.innerHTML = `<div class="ma-cards-grid">${visible.map(a => renderCardItem(a, ui)).join('')}</div>`;
    }

    // Proof footer
    const proof = g?.preflight;
    const proofEl = $p('#ma-proof');
    if (proof?.verified) {
      proofEl.hidden = false;
      proofEl.innerHTML = `<span>✓ Luồng tạo → tải đã kiểm</span><strong>${proof.end_to_end_seconds.toFixed(1)} giây</strong><small>Clip 10 giây · 720p</small><a href="#production" class="text-link">Xem thư viện →</a>`;
    } else {
      proofEl.hidden = true;
    }
  }

  // Filter / search / sort / view events
  searchInput.oninput = () => {
    ui.searchQuery = searchInput.value;
    searchClear.hidden = !ui.searchQuery;
    renderAll();
  };
  searchClear.onclick = () => {
    searchInput.value = '';
    ui.searchQuery = '';
    searchClear.hidden = true;
    searchInput.focus();
    renderAll();
  };
  sortSelect.onchange = () => {
    ui.sortBy = sortSelect.value;
    writeStored(SORT_STORAGE_KEY, ui.sortBy);
    renderAll();
  };

  $p('#ma-open-add').onclick = () => addDialog._openMode('single');
  $p('#ma-open-proxy').onclick = () => proxyDialog._open();
  $p('#ma-vpn-pill').onclick = () => proxyDialog._open();
  $p('#ma-clear-selection').onclick = () => { ui.selectedIds.clear(); renderAll(); };
  $p('#ma-bulk-stop').onclick = () => { if (ui.bulkJob) { ui.bulkJob.aborted = true; renderProgress(); } };

  // Bulk Auto-Pause >= 90% weekly
  $p('#ma-auto-pause').onclick = async () => {
    if (ui.bulkJob) return;
    const btn = $p('#ma-auto-pause');
    btn.disabled = true;
    try {
      const ids = ui.selectedIds.size ? [...ui.selectedIds] : null;
      const res = await post('accounts-auto-pause', { threshold: AUTO_PAUSE_THRESHOLD, ...(ids ? { ids } : {}) });
      if (!res.paused.length) {
        notice(`Không có tài khoản luân phiên nào đạt ≥${res.threshold}% hạn mức tuần.`);
      } else {
        const names = res.paused.slice(0, 4).map(a => `${a.label} (${a.weekly_used_pct.toFixed(0)}%)`).join(', ');
        notice(`Đã chuyển ${res.paused.length} tài khoản ≥${res.threshold}% tuần sang Dự phòng: ${names}${res.paused.length > 4 ? '…' : ''}.`);
      }
      await refresh();
    } catch (e) {
      notice(e.message);
    } finally {
      renderAll();
    }
  };

  // Bulk routing for selected accounts
  const runBulkRouting = async paused => {
    if (ui.bulkJob || !ui.selectedIds.size) return;
    try {
      const res = await post('accounts-bulk-routing', { ids: [...ui.selectedIds], paused });
      const parts = [
        res.updated.length ? (paused ? `Đã chuyển ${res.updated.length} tài khoản sang Dự phòng` : `Đã bật luân phiên ${res.updated.length} tài khoản`) : 'Không có tài khoản nào đổi trạng thái',
        res.skipped.length ? `bỏ qua ${res.skipped.length}` : '',
        res.failed.length ? `${res.failed.length} lỗi` : '',
      ].filter(Boolean);
      notice(parts.join(' · ') + '.');
      ui.selectedIds.clear();
      await refresh();
    } catch (e) {
      notice(e.message);
    } finally {
      renderAll();
    }
  };
  $p('#ma-bulk-enable').onclick = () => runBulkRouting(false);
  $p('#ma-bulk-pause').onclick = () => runBulkRouting(true);

  // Sequential progressive bulk check / quota refresh (safe for 10–50+ accounts, never times out)
  async function runSequentialBulk(kind) {
    if (ui.bulkJob) return;
    const accounts = getAccounts();
    const byId = new Map(accounts.map(a => [a.id, a]));
    const targets = ui.selectedIds.size
      ? [...ui.selectedIds].map(id => byId.get(id)).filter(Boolean)
      : getVisibleAccounts();
    if (!targets.length) { notice('Không có tài khoản nào để thực hiện.'); return; }

    const isCheck = kind === 'check';
    ui.bulkJob = {
      kind,
      title: isCheck ? 'Đang kiểm tra phiên hàng loạt' : 'Đang làm mới hạn mức hàng loạt',
      total: targets.length,
      done: 0,
      current: targets[0].label,
      aborted: false,
    };
    renderAll();

    let okCount = 0, expiredCount = 0, failCount = 0;
    for (const acc of targets) {
      if (ui.bulkJob.aborted) break;
      ui.bulkJob.current = acc.label;
      if (isCheck) ui.busyCheckIds.add(acc.id); else ui.busyQuotaIds.add(acc.id);
      renderAll();
      try {
        if (isCheck) {
          const res = await post('account-check', { id: acc.id });
          if (res.state === 'expired') expiredCount++; else okCount++;
        } else {
          const res = await post('account-refresh', { id: acc.id });
          if (res.gateway && setGateway) setGateway(res.gateway);
          if (res.refreshed) okCount++; else failCount++;
        }
      } catch {
        failCount++;
      } finally {
        ui.busyCheckIds.delete(acc.id);
        ui.busyQuotaIds.delete(acc.id);
        ui.bulkJob.done++;
        renderProgress();
      }
    }
    const stopped = ui.bulkJob.aborted;
    const processed = ui.bulkJob.done;
    ui.bulkJob = null;
    await refresh();
    renderAll();

    if (isCheck) {
      notice(`${stopped ? 'Đã dừng kiểm tra' : 'Hoàn tất kiểm tra phiên'} (${processed}/${targets.length}): ${okCount} ổn · ${expiredCount} hết hạn${failCount ? ' · ' + failCount + ' lỗi' : ''}.`);
    } else {
      notice(`${stopped ? 'Đã dừng làm mới' : 'Hoàn tất làm mới quota'} (${processed}/${targets.length}): cập nhật ${okCount}${failCount ? ' · chưa có số liệu mới ' + failCount : ''}.`);
    }
  }
  $p('#ma-bulk-check').onclick = () => runSequentialBulk('check');
  $p('#ma-bulk-quota').onclick = () => runSequentialBulk('quota');

  // Delegated click & change handlers inside panel
  panel.addEventListener('change', event => {
    const selAll = event.target.closest('[data-select-all]');
    if (selAll) {
      const visible = getVisibleAccounts();
      if (selAll.checked) visible.forEach(a => ui.selectedIds.add(a.id));
      else visible.forEach(a => ui.selectedIds.delete(a.id));
      renderAll();
      return;
    }
    const selOne = event.target.closest('[data-select-id]');
    if (selOne) {
      const id = selOne.dataset.selectId;
      if (selOne.checked) ui.selectedIds.add(id);
      else ui.selectedIds.delete(id);
      renderAll();
    }
  });

  panel.addEventListener('click', async event => {
    const kpiBtn = event.target.closest('.ma-kpi[data-kpi]');
    if (kpiBtn) {
      const next = kpiBtn.dataset.kpi;
      ui.statusFilter = (ui.statusFilter === next && next !== 'all') ? 'all' : next;
      renderAll();
      return;
    }
    const pillBtn = event.target.closest('.ma-pill[data-filter]');
    if (pillBtn) {
      ui.statusFilter = pillBtn.dataset.filter;
      renderAll();
      return;
    }
    const quickFilter = event.target.closest('[data-quick-filter]');
    if (quickFilter) {
      ui.statusFilter = quickFilter.dataset.quickFilter;
      renderAll();
      return;
    }
    if (event.target.closest('[data-reset-filter]')) {
      ui.statusFilter = 'all';
      ui.searchQuery = '';
      searchInput.value = '';
      searchClear.hidden = true;
      renderAll();
      return;
    }
    if (event.target.closest('[data-empty-add]')) {
      addDialog._openMode('single');
      return;
    }
    const viewBtn = event.target.closest('[data-view]');
    if (viewBtn) {
      ui.viewMode = viewBtn.dataset.view;
      writeStored(VIEW_STORAGE_KEY, ui.viewMode);
      renderAll();
      return;
    }

    // 1-click rotation / backup toggle
    const routeBtn = event.target.closest('[data-route-id]');
    if (routeBtn) {
      const id = routeBtn.dataset.routeId;
      if (ui.busyRouteIds.has(id)) return;
      ui.busyRouteIds.add(id);
      routeBtn.disabled = true;
      try {
        const paused = routeBtn.dataset.pause === 'true';
        await post('video-routing', { id, paused });
        notice(paused ? 'Đã chuyển sang dự phòng.' : 'Đã bật luân phiên cho job video mới.');
        await refresh();
      } catch (e) {
        notice(e.message);
      } finally {
        ui.busyRouteIds.delete(id);
        renderAll();
      }
      return;
    }

    // Single-account quota refresh
    const refreshBtn = event.target.closest('[data-account-refresh]');
    if (refreshBtn) {
      const id = refreshBtn.dataset.accountRefresh;
      if (ui.busyQuotaIds.has(id)) return;
      ui.busyQuotaIds.add(id);
      renderAll();
      try {
        const result = await post('account-refresh', { id });
        if (result.gateway && setGateway) setGateway(result.gateway);
        notice(result.refreshed ? 'Đã cập nhật hạn mức từ Muse.' : 'Chưa có số liệu mới từ Muse; giữ lần kiểm gần nhất.');
      } catch (e) {
        notice(e.message);
      } finally {
        ui.busyQuotaIds.delete(id);
        renderAll();
      }
      return;
    }

    // Account actions: check, cookie, rename, delete
    const actionBtn = event.target.closest('button[data-action]');
    if (!actionBtn || sessionDialog.open) return;
    const ownerEl = actionBtn.closest('[data-owner]');
    const rowEl = actionBtn.closest('.api-account');
    const id = ownerEl?.dataset.owner || rowEl?.dataset.owner;
    if (!id) return;
    const label = rowEl?.dataset.label || rowEl?.querySelector('h3, .ma-name')?.textContent || id;
    const action = actionBtn.dataset.action;

    if (action === 'account-check') {
      if (ui.busyCheckIds.has(id)) return notice('Đang kiểm tra phiên của ' + label + '…');
      ui.busyCheckIds.add(id);
      renderAll();
      notice('Đang kiểm tra phiên của ' + label + '…');
      try {
        const result = await post(action, { id });
        notice(label + ' · ' + stateLongLabels[result.state] + (result.state === 'expired' ? '. Hãy thay cookie.' : result.state === 'needs_check' ? '. Muse chưa xác minh được phiên.' : ' (vừa kiểm tra).'));
        await refresh();
      } catch (e) {
        notice(label + ' · Chưa kiểm tra được phiên. ' + e.message);
      } finally {
        ui.busyCheckIds.delete(id);
        renderAll();
      }
      return;
    }

    sessionDialog._openFor({ id, label, action });
  });

  // Initial lightweight proxy status fetch
  proxyDialog._syncStatus().catch(() => {});

  return {
    update(nextGateway) {
      ui.gateway = nextGateway;
      if (nextGateway?.proxy) ui.proxyStatus = nextGateway.proxy;
      renderAll();
    },
    openAddDialog(mode = 'single') { addDialog._openMode(mode); },
    openProxyDialog() { proxyDialog._open(); },
  };
}

// Backwards-compatible exports
export function mountAccountForm(panel, post, refresh, notice, setGateway) {
  return mountAccountManager(panel, { post, refresh, notice, setGateway });
}
export function mountAccountActions(panel, post, refresh, notice) {
  return createSessionDialog(post, refresh, notice);
}
export function mountAddAccount(panel, post, refresh, notice = () => {}) {
  return createAddAccountDialog(post, refresh, notice);
}
export function mountMuseProxy(panel, post, refresh, notice = () => {}) {
  return createProxyDialog(post, refresh, notice);
}
