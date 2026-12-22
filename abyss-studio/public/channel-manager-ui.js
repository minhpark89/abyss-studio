/* Channel Manager v2 UI Controller — Add New Channel 1-Click, Edit Channel & Schedule,
 * Safe Non-Destructive Archive/Delete, and Live YouTube OAuth Name Sync. */

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const DEFAULT_TEMPLATES = [
  {id: 'doc-25d', label: '2.5D Documentary (Khoa học / Điều tra)', shortLabel: '2.5D Documentary', market: 'US', language: 'en-US', color: 'sea', defaultPrefix: 'DOC', defaultNiche: 'Phim tài liệu 2.5D giải mã bí ẩn & khoa học (en-US)', defaultNode: 'laptop-burst', defaultSchedule: {cadenceType: 'every_2_days', intervalDays: 2, publishTimeVn: '20:00', shortsPerCycle: 3, dayAPattern: '1 Long', dayBPattern: '', enabled: true, note: '2 ngày / 1 video dài + 3 Companion Shorts'}},
  {id: 'weather-25d', label: 'Weather Casebook (Thảm họa Khí tượng 2.5D)', shortLabel: 'Weather', market: 'US', language: 'en-US', color: 'blue', defaultPrefix: 'WX', defaultNiche: 'Tài liệu điều tra thảm họa khí tượng Mỹ 2.5D (en-US)', defaultNode: 'pc-247-hub', defaultSchedule: {cadenceType: 'every_2_days', intervalDays: 2, publishTimeVn: '20:00', shortsPerCycle: 3, dayAPattern: '1 Long', dayBPattern: '', enabled: true, note: '2 ngày / 1 video dài · Hybrid Doppler 2.5D'}},
  {id: 'roblox-3d', label: 'Roblox 3D Cinema (60fps · PC 24/7)', shortLabel: 'Roblox', market: 'VN/Global', language: 'vi-VN', color: 'sun', defaultPrefix: 'RB', defaultNiche: 'Phim ngắn 3D Roblox Director 60fps', defaultNode: 'pc-247-hub', defaultSchedule: {cadenceType: 'daily', intervalDays: 1, publishTimeVn: '19:00', shortsPerCycle: 0, dayAPattern: '1 Tập Roblox', dayBPattern: '', enabled: true, note: 'Render cố định trên PC 24/7'}},
  {id: 'pip-plunk', label: 'Pip & Plunk (Mô phỏng 4K60 Long + 15s Shorts)', shortLabel: 'Pip & Plunk', market: 'US', language: 'en-US', color: 'iris', defaultPrefix: 'PP', defaultNiche: 'Mô phỏng vật lý 4K60 & Shorts 15s (en-US)', defaultNode: 'laptop-burst', defaultSchedule: {cadenceType: 'alternating_shorts_long', intervalDays: 2, publishTimeVn: '19:30', shortsPerCycle: 3, dayAPattern: '3 Shorts', dayBPattern: '1 Long', enabled: true, note: 'Ngày 1: 3 Shorts → Ngày 2: 1 Long'}},
  {id: 'drama-action', label: 'Drama & Action (Neo-Noir 2.5D Thriller)', shortLabel: 'Drama Action', market: 'US', language: 'en-US', color: 'rose', defaultPrefix: 'DA', defaultNiche: 'Action Thriller & Neo-Noir 2.5D Short Drama (en-US)', defaultNode: 'pc-247-hub', defaultSchedule: {cadenceType: 'every_2_days', intervalDays: 2, publishTimeVn: '20:30', shortsPerCycle: 3, dayAPattern: '1 Long', dayBPattern: '', enabled: true, note: '6-Act Neo-Noir 11–13 phút + 3 Companion Shorts'}},
  {id: 'custom', label: 'Kênh tùy chỉnh (Studio tự do)', shortLabel: 'Tùy chỉnh', market: 'US', language: 'en-US', color: 'sea', defaultPrefix: 'EP', defaultNiche: 'Kênh sản xuất Abyss Studio', defaultNode: 'laptop-burst', defaultSchedule: {cadenceType: 'manual', intervalDays: 2, publishTimeVn: '20:00', shortsPerCycle: 0, dayAPattern: '1 Video', dayBPattern: '', enabled: false, note: 'Đăng tay linh hoạt'}},
];

function slugify(name) {
  return String(name || '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function derivePrefix(name, fallback = 'CH') {
  const words = String(name || '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]+/g, ' ')
    .trim().split(/\s+/).filter(Boolean);
  let code = words.length >= 2
    ? words.slice(0, 3).map(w => w[0]).join('').toUpperCase().replace(/[^A-Z]/g, '')
    : '';
  if (code.length < 2 && words[0]) code = words[0].replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
  return (code.length >= 2 ? code : fallback).slice(0, 4);
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi máy chủ (${res.status})`);
  return data;
}

async function fetchCatalog() {
  const res = await fetch('/api/studio/channels/catalog', {cache: 'no-store'});
  if (!res.ok) throw new Error('Không đọc được danh mục kênh.');
  return res.json();
}

export function mountChannelManagerUI({
  onChanged = async () => {},
  onSwitchChannel = () => {},
  onNotify = () => {},
} = {}) {
  const createDlg = document.getElementById('cm2-create-dialog');
  const editDlg = document.getElementById('cm2-edit-dialog');
  const retireDlg = document.getElementById('cm2-retire-dialog');

  let cachedCatalog = null;
  let createSlugTouched = false;
  let createPrefixTouched = false;
  let activeEditChannel = null;
  let activeRetireChannel = null;

  function templates() {
    return cachedCatalog?.templates?.length ? cachedCatalog.templates : DEFAULT_TEMPLATES;
  }

  function showErr(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function syncCadenceVisibility(prefix) {
    const cadenceEl = document.getElementById(`${prefix}-cadence`);
    if (!cadenceEl) return;
    const type = cadenceEl.value;
    const intervalWrap = document.getElementById(`${prefix}-interval-wrap`);
    const altWrap = document.getElementById(`${prefix}-alt-wrap`);
    const timingWrap = document.getElementById(`${prefix}-timing-wrap`);
    if (intervalWrap) intervalWrap.hidden = type !== 'custom';
    if (altWrap) altWrap.hidden = type !== 'alternating_shorts_long';
    if (timingWrap) timingWrap.hidden = type === 'manual';
  }

  function applyCreateTemplate(templateId) {
    const tpl = templates().find(t => t.id === templateId) || templates()[0];
    if (!tpl) return;
    const nicheEl = document.getElementById('cm2-c-niche');
    const marketEl = document.getElementById('cm2-c-market');
    const langEl = document.getElementById('cm2-c-lang');
    const nodeEl = document.getElementById('cm2-c-node');
    const colorEl = document.getElementById('cm2-c-color');
    const cadenceEl = document.getElementById('cm2-c-cadence');
    const timeEl = document.getElementById('cm2-c-time');
    const noteEl = document.getElementById('cm2-c-sched-note');
    const dayAEl = document.getElementById('cm2-c-daya');
    const dayBEl = document.getElementById('cm2-c-dayb');
    const prefixEl = document.getElementById('cm2-c-prefix');
    if (nicheEl) nicheEl.value = tpl.defaultNiche || '';
    if (marketEl) marketEl.value = tpl.market || 'US';
    if (langEl) langEl.value = tpl.language || 'en-US';
    if (nodeEl) nodeEl.value = tpl.defaultNode || 'laptop-burst';
    if (colorEl) colorEl.value = tpl.color || 'sea';
    const sc = tpl.defaultSchedule || {};
    if (cadenceEl) cadenceEl.value = sc.cadenceType || 'every_2_days';
    if (timeEl) timeEl.value = sc.publishTimeVn || '20:00';
    if (noteEl) noteEl.value = sc.note || '';
    if (dayAEl) dayAEl.value = sc.dayAPattern || '3 Shorts';
    if (dayBEl) dayBEl.value = sc.dayBPattern || '1 Long';
    if (prefixEl && !createPrefixTouched) {
      const nameVal = document.getElementById('cm2-c-name')?.value || '';
      prefixEl.value = nameVal ? derivePrefix(nameVal, tpl.defaultPrefix) : tpl.defaultPrefix;
    }
    syncCadenceVisibility('cm2-c');
  }

  async function openCreateModal(prefill = null) {
    if (!createDlg) return;
    showErr('cm2-c-error', '');
    createSlugTouched = false;
    createPrefixTouched = false;
    try {
      cachedCatalog = await fetchCatalog();
    } catch {}

    const tplSel = document.getElementById('cm2-c-template');
    if (tplSel) {
      tplSel.innerHTML = templates().map(t => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('');
      tplSel.value = prefill?.template || 'doc-25d';
    }

    const oauthWrap = document.getElementById('cm2-c-oauth-wrap');
    const oauthList = document.getElementById('cm2-c-oauth-chips');
    const unbound = cachedCatalog?.unboundYoutube || [];
    if (oauthWrap && oauthList) {
      oauthWrap.hidden = unbound.length === 0;
      oauthList.innerHTML = unbound.map(u => `
        <button type="button" class="cm2-oauth-chip" data-pick-oauth="${esc(u.id)}" data-pick-title="${esc(u.title)}" data-pick-handle="${esc(u.handle || '')}">
          <strong>${esc(u.title)}</strong>
          <small>${esc(u.handle || u.id)}</small>
        </button>`).join('');
    }

    const form = document.getElementById('cm2-create-form');
    if (form) form.reset();
    if (tplSel) tplSel.value = prefill?.template || 'doc-25d';
    applyCreateTemplate(prefill?.template || 'doc-25d');

    const today = cachedCatalog?.today || new Date().toISOString().slice(0, 10);
    const startEl = document.getElementById('cm2-c-start');
    if (startEl) startEl.value = today;

    if (prefill) {
      const nameEl = document.getElementById('cm2-c-name');
      const slugEl = document.getElementById('cm2-c-slug');
      const prefixEl = document.getElementById('cm2-c-prefix');
      const ytEl = document.getElementById('cm2-c-yt');
      const handleEl = document.getElementById('cm2-c-handle');
      if (nameEl && prefill.name) nameEl.value = prefill.name;
      if (slugEl && prefill.name) slugEl.value = slugify(prefill.name);
      if (prefixEl && prefill.name) prefixEl.value = derivePrefix(prefill.name);
      if (ytEl && prefill.youtubeId) ytEl.value = prefill.youtubeId;
      if (handleEl && prefill.handle) handleEl.value = prefill.handle;
    }

    if (!createDlg.open) createDlg.showModal();
    document.getElementById('cm2-c-name')?.focus();
  }

  async function openEditModal(channelId) {
    if (!editDlg || !channelId) return;
    showErr('cm2-e-error', '');
    try {
      cachedCatalog = await fetchCatalog();
    } catch (err) {
      onNotify(err.message, true);
      return;
    }
    const all = [...(cachedCatalog.channels || []), ...(cachedCatalog.archived || [])];
    const ch = all.find(c => c.id === channelId || c.slug === channelId);
    if (!ch) {
      onNotify('Không tìm thấy thông tin kênh để chỉnh sửa.', true);
      return;
    }
    activeEditChannel = ch;

    const sub = document.getElementById('cm2-e-subtitle');
    if (sub) {
      sub.textContent = ch.slug
        ? `Thư mục cục bộ: production/channels/${ch.slug} · Nguồn tên: ${ch.nameSource === 'youtube_oauth' ? 'YouTube OAuth' : ch.nameSource === 'youtube_observed' ? 'YouTube Feed/API' : 'Hồ sơ cục bộ'}`
        : `ID bảng kênh: ${ch.id}`;
    }

    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val ?? ''; };
    setVal('cm2-e-name', ch.title || '');
    setVal('cm2-e-niche', ch.niche || '');
    setVal('cm2-e-handle', ch.youtubeHandle || '');
    setVal('cm2-e-color', ch.color || 'sea');
    setVal('cm2-e-node', ch.assignedNode || 'laptop-burst');

    const ytSel = document.getElementById('cm2-e-yt');
    const ytFixedHint = document.getElementById('cm2-e-yt-hint');
    if (ytSel) {
      const opts = ['<option value="">Chưa gắn YouTube OAuth</option>'];
      if (ch.yt) {
        opts.push(`<option value="${esc(ch.yt)}" selected>${esc(ch.youtubeTitle || ch.title)} (${esc(ch.yt)})</option>`);
      }
      for (const u of cachedCatalog.unboundYoutube || []) {
        if (u.id === ch.yt) continue;
        opts.push(`<option value="${esc(u.id)}">${esc(u.title)} (${esc(u.id)}) · Đã OAuth</option>`);
      }
      ytSel.innerHTML = opts.join('');
      ytSel.value = ch.yt || '';
      ytSel.disabled = Boolean(ch.fixed);
    }
    if (ytFixedHint) {
      ytFixedHint.textContent = ch.fixed
        ? 'Kênh đã khóa youtube_channel_id trong checkpoint.json — bấm "Đồng bộ tên từ YouTube" để cập nhật tên thật mới nhất.'
        : 'Chọn 1 kênh YouTube đã cấp quyền OAuth trên máy này để tự hiển thị đúng tên kênh thật (vd: reukechuyen).';
    }

    const sc = ch.schedule || {};
    const enEl = document.getElementById('cm2-e-enabled');
    if (enEl) enEl.checked = Boolean(sc.enabled);
    setVal('cm2-e-cadence', sc.cadenceType || 'manual');
    setVal('cm2-e-interval', String(sc.intervalDays || 2));
    setVal('cm2-e-daya', sc.dayAPattern || '3 Shorts');
    setVal('cm2-e-dayb', sc.dayBPattern || '1 Long');
    setVal('cm2-e-anchor', sc.anchorDate || cachedCatalog.today || '');
    setVal('cm2-e-start', sc.startDate || '');
    setVal('cm2-e-time', sc.publishTimeVn || '20:00');
    setVal('cm2-e-lead', String(sc.autoPrepareLeadDays ?? 1));
    setVal('cm2-e-sched-note', sc.note || '');
    syncCadenceVisibility('cm2-e');

    if (!editDlg.open) editDlg.showModal();
    document.getElementById('cm2-e-name')?.focus();
  }

  async function openRetireModal(channelId, defaultAction = 'archive') {
    if (!retireDlg || !channelId) return;
    showErr('cm2-r-error', '');
    try {
      cachedCatalog = await fetchCatalog();
    } catch {}
    const all = [...(cachedCatalog?.channels || []), ...(cachedCatalog?.archived || [])];
    const ch = all.find(c => c.id === channelId || c.slug === channelId) || {id: channelId, slug: channelId, title: channelId};
    activeRetireChannel = ch;

    const titleEl = document.getElementById('cm2-r-title');
    const descEl = document.getElementById('cm2-r-desc');
    const pathEl = document.getElementById('cm2-r-safe-path');
    const reasonEl = document.getElementById('cm2-r-reason');
    const modeArchive = document.getElementById('cm2-r-mode-archive');
    const modeDelete = document.getElementById('cm2-r-mode-delete');
    const submitBtn = document.getElementById('cm2-r-submit');

    if (titleEl) titleEl.textContent = `Lưu trữ hoặc gỡ kênh "${ch.title}"`;
    if (descEl) {
      descEl.textContent = ch.archived
        ? `Kênh "${ch.title}" đang ở trạng thái Lưu trữ. Bạn có thể gỡ hẳn khỏi giao diện App (vẫn giữ nguyên 100% file gốc trên ổ đĩa).`
        : `Chọn Lưu trữ để ẩn tạm khỏi bảng theo dõi & lịch chạy (khôi phục 1 chạm bất cứ lúc nào), hoặc Gỡ khỏi App.`;
    }
    if (pathEl) {
      pathEl.textContent = ch.slug
        ? `production/channels/${ch.slug}/ và toàn bộ MP4 trong production/episodes/`
        : 'toàn bộ tệp MP4 và dữ liệu gốc trong production/';
    }
    if (reasonEl) reasonEl.value = '';
    const pickDelete = defaultAction === 'delete' || Boolean(ch.archived);
    if (modeArchive) {
      modeArchive.checked = !pickDelete;
      modeArchive.disabled = Boolean(ch.archived);
    }
    if (modeDelete) modeDelete.checked = pickDelete;
    if (submitBtn) submitBtn.textContent = pickDelete ? 'Gỡ kênh khỏi App (giữ file gốc)' : 'Lưu trữ kênh an toàn';

    if (!retireDlg.open) retireDlg.showModal();
  }

  async function syncYoutubeNames(channel = null) {
    try {
      onNotify('Đang đồng bộ tên kênh & @handle thật từ YouTube OAuth…');
      const res = await apiPost('/api/studio/channels/sync-youtube', {channel});
      const updated = res.synced || [];
      const changed = updated.filter(x => x.changed);
      const errCount = (res.errors || []).length;
      let msg;
      if (changed.length > 0) {
        msg = `Đã cập nhật tên YouTube thật cho ${changed.map(c => `${c.title} (${c.slug || c.id})`).join(', ')}.`;
      } else if (updated.length > 0) {
        msg = `Đã đối chiếu ${updated.length} kênh với YouTube OAuth — tất cả đều đúng tên thật mới nhất (${updated.map(c => c.title).join(', ')}).`;
      } else if ((res.unboundYoutube || []).length > 0) {
        msg = `Tìm thấy ${res.unboundYoutube.length} kênh YouTube OAuth chưa gắn vào xưởng (${res.unboundYoutube.map(u => u.title).join(', ')}). Bấm gắn ở thanh gợi ý phía trên.`;
      } else {
        msg = 'Chưa có kênh YouTube OAuth nào trên máy này để đồng bộ tên.';
      }
      if (errCount > 0) msg += ` (${errCount} kênh chưa gọi được API: ${res.errors[0]?.error || 'lỗi mạng'})`;
      onNotify(msg, errCount > 0 && updated.length === 0);
      await onChanged();
      return res;
    } catch (err) {
      onNotify(err.message, true);
      throw err;
    }
  }

  async function restoreChannel(channelId) {
    try {
      const res = await apiPost('/api/studio/channels/restore', {id: channelId});
      onNotify(`Đã khôi phục kênh "${res.channel?.title || channelId}" trở lại danh sách hoạt động.`);
      await onChanged();
      return res;
    } catch (err) {
      onNotify(err.message, true);
      throw err;
    }
  }

  async function bindYoutubeToWorkspace(workspaceSlug, youtubeId) {
    try {
      await apiPost('/api/studio/control-room/link', {channel: workspaceSlug, youtube: youtubeId});
      onNotify(`Đã gắn kênh YouTube (${youtubeId}) vào ${workspaceSlug} và đồng bộ tên thật!`);
      await onChanged();
    } catch (err) {
      onNotify(err.message, true);
      throw err;
    }
  }

  // Bind Create Dialog interactions
  if (createDlg) {
    const form = document.getElementById('cm2-create-form');
    const nameEl = document.getElementById('cm2-c-name');
    const slugEl = document.getElementById('cm2-c-slug');
    const prefixEl = document.getElementById('cm2-c-prefix');
    const tplEl = document.getElementById('cm2-c-template');
    const cadenceEl = document.getElementById('cm2-c-cadence');

    nameEl?.addEventListener('input', () => {
      if (!createSlugTouched && slugEl) slugEl.value = slugify(nameEl.value);
      if (!createPrefixTouched && prefixEl) {
        const tpl = templates().find(t => t.id === tplEl?.value);
        prefixEl.value = derivePrefix(nameEl.value, tpl?.defaultPrefix || 'CH');
      }
    });
    slugEl?.addEventListener('input', () => { createSlugTouched = Boolean(slugEl.value.trim()); });
    prefixEl?.addEventListener('input', () => { createPrefixTouched = Boolean(prefixEl.value.trim()); });
    tplEl?.addEventListener('change', () => applyCreateTemplate(tplEl.value));
    cadenceEl?.addEventListener('change', () => syncCadenceVisibility('cm2-c'));

    createDlg.addEventListener('click', e => {
      if (e.target === createDlg || e.target.closest('[data-cm2-close]')) {
        createDlg.close();
        return;
      }
      const chip = e.target.closest('[data-pick-oauth]');
      if (chip) {
        const ytId = chip.dataset.pickOauth;
        const ytTitle = chip.dataset.pickTitle;
        const ytHandle = chip.dataset.pickHandle;
        if (nameEl) nameEl.value = ytTitle;
        if (slugEl) { slugEl.value = slugify(ytTitle); createSlugTouched = false; }
        if (prefixEl) { prefixEl.value = derivePrefix(ytTitle); createPrefixTouched = false; }
        const ytEl = document.getElementById('cm2-c-yt');
        const hEl = document.getElementById('cm2-c-handle');
        if (ytEl) ytEl.value = ytId;
        if (hEl) hEl.value = ytHandle;
        for (const b of createDlg.querySelectorAll('.cm2-oauth-chip')) b.setAttribute('aria-pressed', String(b === chip));
      }
    });

    form?.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = document.getElementById('cm2-c-submit');
      if (btn?.disabled) return;
      showErr('cm2-c-error', '');
      if (btn) { btn.disabled = true; btn.textContent = 'Đang khởi tạo kênh…'; }
      try {
        const cadenceType = document.getElementById('cm2-c-cadence')?.value || 'every_2_days';
        const startDate = document.getElementById('cm2-c-start')?.value || '';
        const payload = {
          name: document.getElementById('cm2-c-name')?.value.trim(),
          slug: document.getElementById('cm2-c-slug')?.value.trim(),
          prefix: document.getElementById('cm2-c-prefix')?.value.trim().toUpperCase(),
          template: document.getElementById('cm2-c-template')?.value || 'doc-25d',
          niche: document.getElementById('cm2-c-niche')?.value.trim(),
          market: document.getElementById('cm2-c-market')?.value.trim(),
          language: document.getElementById('cm2-c-lang')?.value.trim(),
          youtubeId: document.getElementById('cm2-c-yt')?.value.trim(),
          handle: document.getElementById('cm2-c-handle')?.value.trim(),
          color: document.getElementById('cm2-c-color')?.value || 'sea',
          assignedNode: document.getElementById('cm2-c-node')?.value || 'laptop-burst',
          schedule: {
            cadenceType,
            intervalDays: Number(document.getElementById('cm2-c-interval')?.value || 2),
            dayAPattern: document.getElementById('cm2-c-daya')?.value.trim() || '3 Shorts',
            dayBPattern: document.getElementById('cm2-c-dayb')?.value.trim() || '1 Long',
            anchorDate: startDate || undefined,
            startDate,
            publishTimeVn: document.getElementById('cm2-c-time')?.value || '20:00',
            enabled: cadenceType !== 'manual',
            note: document.getElementById('cm2-c-sched-note')?.value.trim() || '',
          },
        };
        const out = await apiPost('/api/studio/channels/create', payload);
        createDlg.close();
        onNotify(`Đã khởi tạo kênh "${out.channel?.title || payload.name}" (${out.channel?.slug}) kèm checkpoint.json, WORKFLOW.md & AGENTS.md!`);
        await onChanged();
        if (out.channel?.id) onSwitchChannel(out.channel.id);
      } catch (err) {
        showErr('cm2-c-error', err.message);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Tạo kênh mới'; }
      }
    });
  }

  // Bind Edit Dialog interactions
  if (editDlg) {
    const form = document.getElementById('cm2-edit-form');
    document.getElementById('cm2-e-cadence')?.addEventListener('change', e => {
      const enEl = document.getElementById('cm2-e-enabled');
      if (enEl && e.target.value !== 'manual') enEl.checked = true;
      if (enEl && e.target.value === 'manual') enEl.checked = false;
      syncCadenceVisibility('cm2-e');
    });
    editDlg.addEventListener('click', e => {
      if (e.target === editDlg || e.target.closest('[data-cm2-close]')) editDlg.close();
    });
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!activeEditChannel) return;
      const btn = document.getElementById('cm2-e-submit');
      if (btn?.disabled) return;
      showErr('cm2-e-error', '');
      if (btn) { btn.disabled = true; btn.textContent = 'Đang lưu…'; }
      try {
        const cadenceType = document.getElementById('cm2-e-cadence')?.value || 'manual';
        const payload = {
          id: activeEditChannel.id,
          displayName: document.getElementById('cm2-e-name')?.value.trim(),
          niche: document.getElementById('cm2-e-niche')?.value.trim(),
          handle: document.getElementById('cm2-e-handle')?.value.trim(),
          color: document.getElementById('cm2-e-color')?.value || 'sea',
          assignedNode: document.getElementById('cm2-e-node')?.value || 'laptop-burst',
          schedule: {
            enabled: Boolean(document.getElementById('cm2-e-enabled')?.checked) && cadenceType !== 'manual',
            cadenceType,
            intervalDays: Number(document.getElementById('cm2-e-interval')?.value || 2),
            dayAPattern: document.getElementById('cm2-e-daya')?.value.trim() || '3 Shorts',
            dayBPattern: document.getElementById('cm2-e-dayb')?.value.trim() || '1 Long',
            anchorDate: document.getElementById('cm2-e-anchor')?.value || '',
            startDate: document.getElementById('cm2-e-start')?.value || '',
            publishTimeVn: document.getElementById('cm2-e-time')?.value || '20:00',
            autoPrepareLeadDays: Number(document.getElementById('cm2-e-lead')?.value || 1),
            note: document.getElementById('cm2-e-sched-note')?.value.trim() || '',
          },
        };
        const ytSel = document.getElementById('cm2-e-yt');
        if (ytSel && !ytSel.disabled) {
          payload.youtubeId = ytSel.value;
        }
        const out = await apiPost('/api/studio/channels/update', payload);
        editDlg.close();
        onNotify(`Đã lưu cấu hình & lịch đăng cho "${out.channel?.title || activeEditChannel.title}".`);
        await onChanged();
      } catch (err) {
        showErr('cm2-e-error', err.message);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Lưu thay đổi'; }
      }
    });
  }

  // Bind Safe Retire (Archive / Delete) Dialog interactions
  if (retireDlg) {
    const form = document.getElementById('cm2-retire-form');
    const submitBtn = document.getElementById('cm2-r-submit');
    retireDlg.addEventListener('change', e => {
      if (e.target.name === 'retireMode' && submitBtn) {
        submitBtn.textContent = e.target.value === 'delete' ? 'Gỡ kênh khỏi App (giữ file gốc)' : 'Lưu trữ kênh an toàn';
        submitBtn.classList.toggle('cm-btn-danger', e.target.value === 'delete');
      }
    });
    retireDlg.addEventListener('click', e => {
      if (e.target === retireDlg || e.target.closest('[data-cm2-close]')) retireDlg.close();
    });
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!activeRetireChannel) return;
      if (submitBtn?.disabled) return;
      showErr('cm2-r-error', '');
      const mode = form.querySelector('input[name="retireMode"]:checked')?.value || 'archive';
      const reason = document.getElementById('cm2-r-reason')?.value.trim() || '';
      if (submitBtn) submitBtn.disabled = true;
      try {
        const endpoint = mode === 'delete' ? '/api/studio/channels/delete' : '/api/studio/channels/archive';
        const out = await apiPost(endpoint, {id: activeRetireChannel.id, reason});
        retireDlg.close();
        onNotify(
          mode === 'delete'
            ? `Đã gỡ kênh "${activeRetireChannel.title}" khỏi App. Toàn bộ dữ liệu gốc & MP4 trong production/ được giữ nguyên 100%.`
            : `Đã lưu trữ kênh "${activeRetireChannel.title}" (ẩn khỏi lịch chạy, giữ nguyên 100% file gốc trong production/).`
        );
        await onChanged(out.nextActiveChannel || null, activeRetireChannel.id);
      } catch (err) {
        showErr('cm2-r-error', err.message);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  return {
    openCreateModal,
    openEditModal,
    openRetireModal,
    syncYoutubeNames,
    restoreChannel,
    bindYoutubeToWorkspace,
  };
}
