/* Split-Pane Unified Approval Inbox (#inbox, G I) + Frame.io-Grade Review Workbench (#review, G R)
 * Features: J/K/A/R/X keyboard triage, requestVideoFrameCallback SMPTE timecode, J/K/L shuttle,
 * 1-frame step, synced wavesurfer.js v7 (cached FFmpeg peaks), click-on-frame (x,y) + [I..O]
 * Frame-Anchored Steering -> /api/daemon/steering, Dual-Video A/B Wipe + Thumbnail Slider,
 * and clickable FFmpeg 5x4 Contact-Sheet scrubber. */
import {morphHTML, onStudioEvent} from './sse-client.js';
import {showToast} from './command-palette.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function fmtSmpte(sec, fps = 30) {
  const s = Math.max(0, Number(sec) || 0);
  const totalFrames = Math.floor(s * fps);
  const f = totalFrames % Math.round(fps);
  const whole = Math.floor(s);
  const hh = String(Math.floor(whole / 3600)).padStart(2, '0');
  const mm = String(Math.floor((whole % 3600) / 60)).padStart(2, '0');
  const ss = String(whole % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}:${String(f).padStart(2, '0')}`;
}

function isEditable(el) {
  return Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
}

async function postJSON(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
    body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

export function mountInboxAndReview({getChannel, onNavigate, onSelectChannel} = {}) {
  /* ======================================================================
   * A. Split-Pane Unified Approval Inbox (#inbox, G I)
   * ====================================================================== */
  const inboxSec = document.getElementById('inbox');
  let approvals = [];
  let filterMode = 'pending';
  let selectedId = null;
  const proposalEvidenceCache = new Map();

  async function ensureGate1Evidence(cur) {
    if (!cur || cur.gate_kind !== 'brief_hook') return;
    const key = `${cur.channel_slug}:${cur.episode}`;
    if (proposalEvidenceCache.has(key)) return;
    proposalEvidenceCache.set(key, {loading: true});
    try {
      const prop = await (await fetch(`/api/radar/proposal?channel=${encodeURIComponent(cur.channel_slug)}&episode=${encodeURIComponent(cur.episode)}`, {cache: 'no-store'})).json();
      let ev = prop?.evidence || null;
      const kw = prop?.keyword || /Key:\s*"([^"]+)"/.exec(cur.summary || '')?.[1] || '';
      if (!ev && kw) {
        ev = await (await fetch(`/api/radar/evidence?keyword=${encodeURIComponent(kw)}&channel=${encodeURIComponent(cur.channel_slug)}`, {cache: 'no-store'})).json();
      }
      proposalEvidenceCache.set(key, {loading: false, proposal: prop, evidence: ev});
      if (selectedId === cur.approval_id && inboxSec && !inboxSec.hidden) renderInbox();
    } catch {
      proposalEvidenceCache.set(key, {loading: false, proposal: null, evidence: null});
    }
  }

  function filteredApprovals() {
    return approvals.filter(a => {
      if (filterMode === 'pending') return a.status === 'pending';
      if (filterMode === 'all') return true;
      return a.gate_kind === filterMode;
    });
  }

  function updateInboxBadge() {
    const pending = approvals.filter(a => a.status === 'pending').length;
    const badge = document.getElementById('inbox-nav-badge');
    if (badge) {
      badge.textContent = pending > 0 ? String(pending) : '';
      badge.hidden = pending === 0;
    }
    const railBadge = document.getElementById('rail-pending-count');
    if (railBadge) railBadge.textContent = String(pending);
  }

  function renderInbox() {
    const listEl = document.getElementById('inbox-list');
    const detailEl = document.getElementById('inbox-detail');
    if (!listEl || !detailEl) return;

    const list = filteredApprovals();
    if (!list.some(a => a.approval_id === selectedId)) {
      selectedId = list[0]?.approval_id || null;
    }

    morphHTML(listEl, list.length
      ? list.map(a => {
          const active = a.approval_id === selectedId ? ' is-selected' : '';
          const badge = a.status === 'pending'
            ? '<span class="badge b-scheduled">Chờ duyệt</span>'
            : a.status === 'approved'
              ? '<span class="badge b-public">Đã duyệt</span>'
              : `<span class="badge b-private">${esc(a.status)}</span>`;
          return `<button type="button" class="inbox-row${active}" id="inb-${esc(a.approval_id)}" data-inbox-select="${esc(a.approval_id)}">
            <div class="inbox-row-top">
              <span class="badge b-local">${esc(a.channel_slug)} · ${esc(a.episode)}</span>
              <span class="badge">${esc(a.gate_kind)}</span>
              ${badge}
            </div>
            <strong>${esc(a.title)}</strong>
            <small>${esc((a.summary || '').slice(0, 110))}</small>
          </button>`;
        }).join('')
      : '<p class="empty" style="padding:18px">Hộp thư sạch! Không có mục nào khớp bộ lọc hiện tại.</p>');

    const cur = list.find(a => a.approval_id === selectedId);
    if (!cur) {
      morphHTML(detailEl, '<div class="inbox-empty-pane"><h3>Chưa chọn mục duyệt</h3><p class="sub">Dùng phím <kbd>J</kbd> / <kbd>K</kbd> chuyển mục, <kbd>A</kbd> Duyệt, <kbd>R</kbd> Yêu cầu sửa tại khung hình, <kbd>X</kbd> Từ chối.</p></div>');
      return;
    }
    const isPending = cur.status === 'pending';
    const isGate1 = cur.gate_kind === 'brief_hook';
    if (isGate1) ensureGate1Evidence(cur);
    const evCache = proposalEvidenceCache.get(`${cur.channel_slug}:${cur.episode}`);
    const ev = evCache?.evidence;
    const prop = evCache?.proposal;

    const previewHtml = cur.preview_url && /\.mp4($|\?)/i.test(cur.preview_url)
      ? `<video controls playsinline preload="metadata" src="${esc(cur.preview_url)}" class="inbox-video"></video>`
      : (!isGate1 && cur.preview_url && /\.(png|jpe?g|webp)($|\?)/i.test(cur.preview_url))
        ? `<img src="${esc(cur.preview_url)}" alt="Bản xem trước" class="inbox-img">`
        : '';

    let gate1EvidenceHtml = '';
    if (isGate1) {
      if (evCache?.loading) {
        gate1EvidenceHtml = '<p class="sub" style="margin:10px 0">Đang tổng hợp lưới ảnh bằng chứng YouTube thật (0 USD) cho đề xuất Gate 1 này…</p>';
      } else if (ev?.videos?.length) {
        const v = ev.verdict || {};
        const st = ev.stats || {};
        const thumbs = ev.videos.slice(0, 6).map(vid => `
          <a class="ev-vid-card" href="${esc(vid.url)}" target="_blank" rel="noopener noreferrer">
            <div class="ev-thumb-wrap">
              <img src="${esc(vid.thumbnail)}" loading="lazy" alt="${esc(vid.title)}">
              <span class="ev-len">${esc(vid.length)}</span>
              ${vid.is_recent ? '<span class="ev-hot">Mới &lt;6T</span>' : ''}
            </div>
            <div class="ev-vid-info">
              <strong>${esc(vid.title)}</strong>
              <small>${esc(vid.channel)}</small>
              <small class="ev-vid-meta">${esc(vid.views_text)} · ${esc(vid.published)}</small>
            </div>
          </a>`).join('');
        gate1EvidenceHtml = `
          <div class="ev-verdict-box" style="margin-top:10px">
            <div class="rk-tags" style="margin-bottom:4px">
              <span class="badge b-public">${esc(v.badge || 'Bằng chứng thị trường')}</span>
              <span class="badge">${esc(v.action_label || '')}</span>
              ${prop?.decision_scope ? `<span class="badge b-local">${esc(prop.decision_scope)}</span>` : ''}
            </div>
            <p>${esc(v.reason || '')}</p>
            <div class="ev-kpi-row">
              <span>Trung vị: <b>${new Intl.NumberFormat('vi-VN').format(st.median_views || 0)}</b> lượt</span>
              <span>Hot &lt;6T: <b>${st.recent_hot_6m ?? 0}</b> video</span>
              <span>Kênh ăn view: <b>${st.distinct_channels ?? 0}</b></span>
              <span>Độ dài TB: <b>${esc(st.avg_duration || '—')}</b></span>
            </div>
          </div>
          <div class="inbox-ev-strip">${thumbs}</div>`;
      }
    }

    const guideHtml = isGate1
      ? `<div class="inbox-guide-box">
          <b>Gate 1 (Duyệt Ý tưởng &amp; Hook):</b> Xem lưới ảnh bằng chứng đối thủ ở trên. Bấm <b>Duyệt Gate 1</b> để chốt chủ đề &amp; mở khóa checklist sản xuất cho tập <b>${esc(cur.episode)}</b> (hệ thống <b>chưa tự render hay tự đăng YouTube</b>). Nếu muốn chỉnh góc tiếp cận/tách kênh, ghi chú bên dưới rồi bấm <b>Yêu cầu chỉnh sửa</b>, hoặc bấm <b>Từ chối</b> để bỏ qua key này.
        </div>`
      : '';

    morphHTML(detailEl, `<div class="inbox-pane-inner">
      <div class="inbox-pane-head">
        <div>
          <div class="rk-tags" style="margin-bottom:6px">
            <span class="badge b-local">${esc(cur.channel_slug)} · ${esc(cur.episode)}</span>
            <span class="badge">${isGate1 ? 'Gate 1 · Ý tưởng & Hook' : esc(cur.gate_kind)}</span>
            <span class="badge ${isPending ? 'b-scheduled' : cur.status === 'approved' ? 'b-public' : 'b-private'}">${isPending ? 'Chờ duyệt' : cur.status === 'approved' ? 'Đã duyệt' : esc(cur.status)}</span>
          </div>
          <h2>${esc(cur.title)}</h2>
          <p class="sub">Yêu cầu bởi: ${esc(cur.requested_by || 'system')} · ${cur.created_at ? new Date(cur.created_at).toLocaleString('vi-VN') : ''}</p>
        </div>
      </div>
      ${previewHtml}
      ${gate1EvidenceHtml}
      <div class="inbox-summary-box">${esc(cur.summary || 'Không có ghi chú bổ sung.')}</div>
      ${guideHtml}
      ${isPending ? `<div class="inbox-note-row">
        <input id="inbox-decision-note" type="text" placeholder="Ghi chú quyết định hoặc hướng chỉnh Hook/Bìa/Tách kênh (tùy chọn)…">
      </div>
      <div class="inbox-triage-bar">
        <button type="button" class="btn-primary" data-inbox-decide="approved">${isGate1 ? '✓ Duyệt Gate 1 (Chốt làm tập này)' : '✓ Duyệt'} <kbd>A</kbd></button>
        ${isGate1
          ? '<button type="button" data-inbox-decide="revised">✎ Yêu cầu chỉnh Hook / Góc</button>'
          : '<button type="button" data-inbox-pickup="1">Sửa tại khung hình (Frame.io) <kbd>R</kbd></button>'}
        <button type="button" data-inbox-decide="rejected">✕ Từ chối <kbd>X</kbd></button>
      </div>` : `<p class="sub">Đã xử lý bởi <b>${esc(cur.decided_by || 'owner')}</b>${cur.decision_note ? ' · Ghi chú: ' + esc(cur.decision_note) : ''}</p>`}
    </div>`);
  }

  async function decideSelected(decision) {
    const cur = filteredApprovals().find(a => a.approval_id === selectedId);
    if (!cur || cur.status !== 'pending') return;
    const note = document.getElementById('inbox-decision-note')?.value?.trim() || '';
    try {
      await postJSON('/api/fleet/approvals/decide', {
        approval_id: cur.approval_id,
        decision,
        decision_note: note,
        decided_by: 'owner-inbox',
      });
      if (decision === 'revised' && note) {
        await postJSON('/api/daemon/steering', {
          channel: cur.channel_slug,
          episode: cur.episode,
          message: `[Gate 1 Revision] ${note}`,
        }).catch(() => {});
      }
      showToast(`Đã ${decision === 'approved' ? 'duyệt chốt Gate 1' : decision === 'revised' ? 'gửi yêu cầu chỉnh sửa' : 'từ chối'} [${cur.channel_slug} · ${cur.episode}].`, 'ok');
      await refreshInbox();
    } catch (err) { showToast(err.message, 'error'); }
  }

  function openPickupInReview() {
    const cur = filteredApprovals().find(a => a.approval_id === selectedId);
    if (!cur) return;
    if (cur.channel_slug && cur.channel_slug !== getChannel?.()) {
      onSelectChannel?.(cur.channel_slug);
    }
    const chEl = document.getElementById('rv-steer-ch');
    const epEl = document.getElementById('rv-steer-ep');
    if (chEl) chEl.value = cur.channel_slug;
    if (epEl) epEl.value = cur.episode;
    onNavigate?.('review');
    showToast(`Đã nạp ${cur.channel_slug}/${cur.episode} vào Phòng duyệt Frame.io để ghim tọa độ sửa.`, 'info');
  }

  async function refreshInbox() {
    try {
      const r = await fetch('/api/fleet/overview', {cache: 'no-store'});
      if (!r.ok) return;
      const d = await r.json();
      approvals = d.approvals || [];
      updateInboxBadge();
      if (inboxSec && !inboxSec.hidden) renderInbox();
    } catch {}
  }

  if (inboxSec) {
    inboxSec.addEventListener('click', e => {
      const fBtn = e.target.closest('[data-inbox-filter]');
      if (fBtn) {
        filterMode = fBtn.dataset.inboxFilter;
        for (const b of inboxSec.querySelectorAll('[data-inbox-filter]')) b.setAttribute('aria-pressed', String(b === fBtn));
        renderInbox();
        return;
      }
      const row = e.target.closest('[data-inbox-select]');
      if (row) {
        selectedId = row.dataset.inboxSelect;
        renderInbox();
        return;
      }
      const dec = e.target.closest('[data-inbox-decide]');
      if (dec) { decideSelected(dec.dataset.inboxDecide); return; }
      if (e.target.closest('[data-inbox-pickup]')) openPickupInReview();
    });
  }

  document.addEventListener('keydown', e => {
    if (!inboxSec || inboxSec.hidden || isEditable(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) return;
    const list = filteredApprovals();
    if (!list.length) return;
    const idx = Math.max(0, list.findIndex(a => a.approval_id === selectedId));
    const k = e.key.toLowerCase();
    if (k === 'j') {
      e.preventDefault();
      selectedId = list[(idx + 1) % list.length].approval_id;
      renderInbox();
    } else if (k === 'k') {
      e.preventDefault();
      selectedId = list[(idx - 1 + list.length) % list.length].approval_id;
      renderInbox();
    } else if (k === 'a') {
      e.preventDefault();
      decideSelected('approved');
    } else if (k === 'r') {
      e.preventDefault();
      openPickupInReview();
    } else if (k === 'x') {
      e.preventDefault();
      decideSelected('rejected');
    }
  });

  /* ======================================================================
   * B. Frame.io-Grade Review Workbench (#review, G R)
   * ====================================================================== */
  const reviewSec = document.getElementById('review');
  let reviewAssets = [];
  let currentPath = '';
  let currentFps = 30;
  let markIn = null;
  let markOut = null;
  let anchorXY = null;
  let waveInstance = null;
  let waveModPromise = null;
  let sliderLoaded = false;
  let currentQaFaults = [];
  let currentThumbnails = [];

  const videoEl = () => document.getElementById('rv-video');

  function updateTcDisplay() {
    const v = videoEl();
    const tcEl = document.getElementById('rv-tc');
    if (v && tcEl) tcEl.textContent = `${fmtSmpte(v.currentTime, currentFps)} / ${fmtSmpte(v.duration || 0, currentFps)} · ${currentFps}fps`;
  }

  function updateRangeBadges() {
    const inEl = document.getElementById('rv-mark-in');
    const outEl = document.getElementById('rv-mark-out');
    const pinEl = document.getElementById('rv-pin-readout');
    if (inEl) inEl.textContent = markIn != null ? fmtSmpte(markIn, currentFps) : '—';
    if (outEl) outEl.textContent = markOut != null ? fmtSmpte(markOut, currentFps) : '—';
    if (pinEl) pinEl.textContent = anchorXY ? `(${Math.round(anchorXY.x * 100)}%, ${Math.round(anchorXY.y * 100)}%)` : 'Bấm lên khung hình để ghim';
  }

  function bindFrameCallback() {
    const v = videoEl();
    if (!v || v.dataset.rvBound) return;
    v.dataset.rvBound = '1';
    const loop = () => {
      updateTcDisplay();
      if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(loop);
    };
    if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(loop);
    v.addEventListener('timeupdate', updateTcDisplay);
    v.addEventListener('loadedmetadata', updateTcDisplay);
  }

  async function mountWaveform(relPath) {
    const container = document.getElementById('rv-waveform');
    const v = videoEl();
    if (!container || !v || !relPath) return;
    try {
      const peaksDoc = await (await fetch('/api/review/peaks?path=' + encodeURIComponent(relPath), {cache: 'no-store'})).json();
      if (peaksDoc.fps) currentFps = peaksDoc.fps;
      updateTcDisplay();
      if (!waveModPromise) waveModPromise = import('/vendor/wavesurfer.esm.js').catch(() => null);
      const WaveSurfer = (await waveModPromise)?.default;
      if (waveInstance) { try { waveInstance.destroy(); } catch {} waveInstance = null; }
      container.innerHTML = '';
      if (WaveSurfer && Array.isArray(peaksDoc.peaks) && peaksDoc.peaks.length) {
        waveInstance = WaveSurfer.create({
          container,
          media: v,
          peaks: [peaksDoc.peaks],
          duration: peaksDoc.duration || undefined,
          height: 54,
          waveColor: '#416b78',
          progressColor: '#3fd4b6',
          cursorColor: '#f2b938',
          barWidth: 2,
          barGap: 1,
          barRadius: 2,
        });
      }
    } catch {}
  }

  async function loadReviewContext(relPath) {
    currentQaFaults = [];
    currentThumbnails = [];
    const qaBadge = document.getElementById('rv-qa-badge');
    const coverBox = document.getElementById('rv-cover-ab');
    const v = videoEl();
    if (v) {
      for (const old of v.querySelectorAll('track[data-rv-sub]')) old.remove();
    }
    if (!relPath) return;
    try {
      const ctx = await (await fetch('/api/review/context?path=' + encodeURIComponent(relPath), {cache: 'no-store'})).json();
      if (relPath !== currentPath) return;
      currentQaFaults = ctx.qa_faults || [];
      currentThumbnails = ctx.thumbnails || [];

      // Attach auto-discovered WebVTT/SRT subtitle track to HTML5 video player
      if (v && ctx.subtitles_url) {
        const track = document.createElement('track');
        track.dataset.rvSub = '1';
        track.kind = 'subtitles';
        const language = ctx.subtitle_path?.match(/\.(en-US|en|vi-VN|vi)\.(?:vtt|srt)$/i)?.[1];
        track.srclang = language || 'vi';
        track.label = /^en/i.test(track.srclang) ? 'English' : 'Phụ đề tập';
        track.src = ctx.subtitles_url;
        track.default = true;
        v.appendChild(track);
      }

      // Render QA status badge
      if (qaBadge) {
        if (ctx.qa_passed === true && !currentQaFaults.length) {
          qaBadge.className = 'badge b-public';
          qaBadge.textContent = `● QA Đạt (${ctx.qa_source || '0 USD'})`;
        } else if (currentQaFaults.length > 0) {
          qaBadge.className = 'badge b-private';
          qaBadge.textContent = `▲ ${currentQaFaults.length} lỗi QA`;
          qaBadge.title = currentQaFaults.map(f => `[${f.time_s}s] ${f.message}`).join('\n');
        } else {
          qaBadge.className = 'badge';
          qaBadge.textContent = ctx.subtitles_url ? '○ Chưa QA · Có phụ đề' : '○ Chưa chạy QA';
        }
      }

      // Populate Thumbnail A/B comparison slider if >= 2 covers found
      if (coverBox) {
        if (currentThumbnails.length >= 2) {
          coverBox.hidden = false;
          const selA = document.getElementById('rv-cover-a-sel');
          const selB = document.getElementById('rv-cover-b-sel');
          const imgA = document.getElementById('rv-cover-a-img');
          const imgB = document.getElementById('rv-cover-b-img');
          const optHtml = currentThumbnails.map(t => `<option value="${esc(t.url)}">${esc(t.label)}</option>`).join('');
          if (selA) { selA.innerHTML = optHtml; selA.value = currentThumbnails[0].url; }
          if (selB) { selB.innerHTML = optHtml; selB.value = currentThumbnails[1].url; }
          if (imgA) imgA.src = currentThumbnails[0].url;
          if (imgB) imgB.src = currentThumbnails[1].url;
        } else {
          coverBox.hidden = true;
        }
      }
    } catch {}
  }

  async function loadContactSheet(relPath) {
    const box = document.getElementById('rv-sheet-box');
    if (!box || !relPath) return;
    box.innerHTML = '<p class="sub">Đang tạo Contact-Sheet 5×4 bằng FFmpeg cục bộ…</p>';
    try {
      const doc = await (await fetch('/api/review/contact-sheet?path=' + encodeURIComponent(relPath), {cache: 'no-store'})).json();
      if (!doc.image_url) throw new Error(doc.error || 'Chưa tạo được contact sheet.');
      const tiles = doc.tiles || [];
      const dur = Math.max(1, doc.duration || 10);
      const step = dur / Math.max(1, tiles.length);
      const tilesHtml = tiles.map((t, i) => {
        const tStart = i * step;
        const tEnd = (i + 1) * step;
        const hits = currentQaFaults.filter(f => f.time_s >= tStart && f.time_s <= tEnd + 0.05);
        const faultBadge = hits.length
          ? `<i class="sheet-fault-dot" title="${esc(hits.map(h => h.message).join(' | '))}">! ${hits.length}</i>`
          : '';
        const seekAt = hits[0] ? hits[0].time_s : t.time_s;
        return `<button type="button" class="sheet-tile${hits.length ? ' has-fault' : ''}" data-seek="${seekAt}" title="${esc(hits.length ? `Lỗi QA tại ${fmtSmpte(seekAt, doc.fps || 30)}: ${hits[0].message}` : `Nhảy tới ${fmtSmpte(t.time_s, doc.fps || 30)}`)}">${faultBadge}<span>${fmtSmpte(t.time_s, doc.fps || 30)}</span></button>`;
      }).join('');
      const faultSummary = currentQaFaults.length
        ? `<p class="sub" style="margin-bottom:8px;color:var(--danger)">Phát hiện <b>${currentQaFaults.length} lỗi QA</b> — bấm vào các ô viền đỏ để nhảy thẳng tới khung hình lỗi.</p>`
        : '';
      box.innerHTML = `${faultSummary}<div class="sheet-stage">
        <img src="${esc(doc.image_url)}" alt="Contact sheet 5x4">
        <div class="sheet-grid" style="grid-template-columns:repeat(${doc.cols || 5},1fr);grid-template-rows:repeat(${doc.rows || 4},1fr)">${tilesHtml}</div>
      </div>`;
    } catch (err) {
      box.innerHTML = `<p class="empty">${esc(err.message)}</p>`;
    }
  }

  function clearReviewStage(channelSlug) {
    currentPath = '';
    markIn = null;
    markOut = null;
    anchorXY = null;
    const dot = document.getElementById('rv-pin-dot');
    if (dot) dot.hidden = true;
    const v = videoEl();
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    const abA = document.getElementById('rv-ab-a');
    if (abA) { abA.pause(); abA.removeAttribute('src'); abA.load(); }
    if (waveInstance) { try { waveInstance.destroy(); } catch {} waveInstance = null; }
    const waveBox = document.getElementById('rv-waveform');
    if (waveBox) waveBox.innerHTML = '';
    const sheetBox = document.getElementById('rv-sheet-box');
    if (sheetBox) sheetBox.innerHTML = '';
    const tcEl = document.getElementById('rv-tc');
    if (tcEl) tcEl.textContent = '00:00:00:00 · 30fps';
    const note = document.getElementById('rv-empty-note');
    if (note) {
      note.hidden = false;
      note.textContent = `Kênh "${channelSlug}" hiện chưa có bản dựng MP4 cục bộ trên máy này (có thể đã dọn MP4 sau khi đăng hoặc đang render trên PC khác). Bạn có thể tích "Tất cả kênh" nếu muốn xem video toàn xưởng.`;
    }
    updateRangeBadges();
  }

  async function selectAsset(relPath) {
    const v = videoEl();
    if (!v || !relPath) return;
    const note = document.getElementById('rv-empty-note');
    if (note) note.hidden = true;
    currentPath = relPath;
    markIn = null;
    markOut = null;
    anchorXY = null;
    const dot = document.getElementById('rv-pin-dot');
    if (dot) dot.hidden = true;
    updateRangeBadges();

    v.src = '/' + relPath.replace(/^\/+/, '');
    bindFrameCallback();
    const matched = reviewAssets.find(a => a.path === relPath);
    if (matched) {
      const chEl = document.getElementById('rv-steer-ch');
      const epEl = document.getElementById('rv-steer-ep');
      if (chEl && matched.channel && matched.channel !== 'studio') chEl.value = matched.channel;
      if (epEl && matched.episode) epEl.value = matched.episode;
    }
    // Also populate A/B video A source
    const abA = document.getElementById('rv-ab-a');
    if (abA) abA.src = v.src;
    mountWaveform(relPath);
    await loadReviewContext(relPath);
    // Refresh contact-sheet automatically if user is currently on sheet tab
    const sheetPane = reviewSec?.querySelector('[data-rv-pane="sheet"]');
    if (sheetPane && !sheetPane.hidden) loadContactSheet(relPath);
  }

  let reviewRequestSeq = 0;
  async function refreshReview() {
    if (!reviewSec) return;
    const seq = ++reviewRequestSeq;
    try {
      const ch = getChannel?.() || '';
      const showAll = !!document.getElementById('rv-all-channels')?.checked;
      const queryChannel = showAll ? 'all' : ch;
      const r = await fetch('/api/review/assets?channel=' + encodeURIComponent(queryChannel), {cache: 'no-store'});
      if (!r.ok || seq !== reviewRequestSeq) return;
      const d = await r.json();
      reviewAssets = d.assets || [];

      const scopeMeta = document.getElementById('rv-scope-meta');
      if (scopeMeta) {
        scopeMeta.textContent = showAll
          ? `Toàn xưởng (Tất cả kênh) · ${reviewAssets.length} video`
          : `Đang lọc kênh: ${ch || 'mặc định'} · ${reviewAssets.length} video`;
      }

      const sel = document.getElementById('rv-asset-select');
      const selB = document.getElementById('rv-ab-b-select');
      const chEl = document.getElementById('rv-steer-ch');
      if (chEl && ch && !showAll) chEl.value = ch;

      if (sel) {
        const opts = reviewAssets.map(asset => {
          const opening = asset.isMaster && /\/opening-v\d+\/delivery\//i.test(asset.path);
          const label = opening ? `${asset.episode} · Bản thử mở đầu (${asset.path.split('/').at(-1)})` : asset.label || asset.path;
          return `<option value="${esc(asset.path)}">${esc(label)}</option>`;
        }).join('');
        sel.innerHTML = opts || `<option value="">Chưa có MP4 cục bộ cho ${esc(ch || 'kênh này')}</option>`;
        if (selB) selB.innerHTML = opts || '<option value="">Chọn bản so sánh B…</option>';

        const stillValid = currentPath && reviewAssets.some(a => a.path === currentPath);
        if (stillValid) {
          sel.value = currentPath;
        } else if (reviewAssets[0]) {
          sel.value = reviewAssets[0].path;
          await selectAsset(reviewAssets[0].path);
        } else {
          clearReviewStage(ch || 'hiện tại');
        }
      }
    } catch {}
  }

  if (reviewSec) {
    reviewSec.addEventListener('change', e => {
      if (e.target.id === 'rv-all-channels') { refreshReview(); return; }
      if (e.target.id === 'rv-asset-select' && e.target.value) selectAsset(e.target.value);
      if (e.target.id === 'rv-ab-b-select' && e.target.value) {
        const abB = document.getElementById('rv-ab-b');
        if (abB) abB.src = '/' + e.target.value.replace(/^\/+/, '');
      }
      if (e.target.id === 'rv-cover-a-sel' && e.target.value) {
        const imgA = document.getElementById('rv-cover-a-img');
        if (imgA) imgA.src = e.target.value;
      }
      if (e.target.id === 'rv-cover-b-sel' && e.target.value) {
        const imgB = document.getElementById('rv-cover-b-img');
        if (imgB) imgB.src = e.target.value;
      }
    });

    reviewSec.addEventListener('input', e => {
      if (e.target.id === 'rv-ab-wipe') {
        const pct = Number(e.target.value || 50);
        const abB = document.getElementById('rv-ab-b');
        if (abB) abB.style.clipPath = `inset(0 0 0 ${pct}%)`;
      }
    });

    reviewSec.addEventListener('click', async e => {
      const tab = e.target.closest('[data-rv-tab]');
      if (tab) {
        const name = tab.dataset.rvTab;
        for (const b of reviewSec.querySelectorAll('[data-rv-tab]')) b.setAttribute('aria-pressed', String(b === tab));
        for (const p of reviewSec.querySelectorAll('[data-rv-pane]')) p.hidden = p.dataset.rvPane !== name;
        if (name === 'sheet' && currentPath) loadContactSheet(currentPath);
        if (name === 'ab' && !sliderLoaded) {
          sliderLoaded = true;
          import('/vendor/img-comparison-slider.mjs').catch(() => {});
        }
        return;
      }
      const seekBtn = e.target.closest('[data-seek]');
      if (seekBtn) {
        const v = videoEl();
        if (v) {
          v.currentTime = Number(seekBtn.dataset.seek || 0);
          v.pause();
          updateTcDisplay();
          // Switch back to main player tab so user sees exact frame immediately
          reviewSec.querySelector('[data-rv-tab="player"]')?.click();
        }
        return;
      }
      const v = videoEl();
      if (e.target.closest('#rv-step-back') && v) { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1 / currentFps); updateTcDisplay(); return; }
      if (e.target.closest('#rv-step-fwd') && v) { v.pause(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 1 / currentFps); updateTcDisplay(); return; }
      if (e.target.closest('#rv-set-in') && v) { markIn = v.currentTime; updateRangeBadges(); return; }
      if (e.target.closest('#rv-set-out') && v) { markOut = v.currentTime; updateRangeBadges(); return; }
      const qaBtn = e.target.closest('#rv-run-qa');
      if (qaBtn && currentPath) {
        qaBtn.disabled = true;
        qaBtn.textContent = 'Đang chạy QA 3-tầng…';
        try {
          const ch = document.getElementById('rv-steer-ch')?.value.trim() || getChannel?.() || 'studio';
          const ep = document.getElementById('rv-steer-ep')?.value.trim() || 'EP';
          await postJSON('/api/fleet/jobs/enqueue', {
            channel: ch,
            episode: ep,
            kind: 'qa_funnel',
            capabilities: ['qa'],
            priority: 85,
            payload: {video_path: currentPath, channel: ch},
          });
          const runRes = await postJSON('/api/fleet/worker/run-once', {lease_seconds: 90});
          await loadReviewContext(currentPath);
          const sheetPane = reviewSec?.querySelector('[data-rv-pane="sheet"]');
          if (sheetPane && !sheetPane.hidden) await loadContactSheet(currentPath);
          const defects = runRes?.result?.defects ?? currentQaFaults.length;
          showToast(defects === 0 ? 'QA 3-tầng hoàn tất: Đạt 0 lỗi!' : `QA 3-tầng phát hiện ${defects} lỗi (đã ghim trên Contact-Sheet).`, defects === 0 ? 'ok' : 'warn');
        } catch (err) {
          showToast('Lỗi chạy QA: ' + err.message, 'error');
        } finally {
          qaBtn.disabled = false;
          qaBtn.textContent = 'Chạy QA 3-tầng (0 USD)';
        }
        return;
      }
      if (e.target.closest('#rv-ab-play')) {
        const a = document.getElementById('rv-ab-a');
        const b = document.getElementById('rv-ab-b');
        if (a && b) {
          if (a.paused) { b.currentTime = a.currentTime; a.play().catch(() => {}); b.play().catch(() => {}); }
          else { a.pause(); b.pause(); }
        }
        return;
      }
      // Click directly on video frame overlay -> drop (x,y) coordinate pin!
      const overlay = e.target.closest('#rv-pin-overlay');
      if (overlay) {
        const rect = overlay.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
        anchorXY = {x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000};
        const dot = document.getElementById('rv-pin-dot');
        if (dot) {
          dot.hidden = false;
          dot.style.left = `${anchorXY.x * 100}%`;
          dot.style.top = `${anchorXY.y * 100}%`;
        }
        updateRangeBadges();
        document.getElementById('rv-steer-msg')?.focus();
      }
    });

    const steerForm = document.getElementById('rv-steering-form');
    if (steerForm) {
      steerForm.addEventListener('submit', async e => {
        e.preventDefault();
        const v = videoEl();
        const channel = document.getElementById('rv-steer-ch')?.value.trim();
        const episode = document.getElementById('rv-steer-ep')?.value.trim();
        const message = document.getElementById('rv-steer-msg')?.value.trim();
        if (!channel || !episode || !message) return;
        try {
          const tcIn = fmtSmpte(markIn ?? (v?.currentTime || 0), currentFps);
          const tcOut = markOut != null ? fmtSmpte(markOut, currentFps) : null;
          await postJSON('/api/daemon/steering', {
            channel,
            episode,
            message,
            tc_in: tcIn,
            tc_out: tcOut,
            anchor_xy: anchorXY,
            frame_ref: currentPath || null,
          });
          document.getElementById('rv-steer-msg').value = '';
          showToast(`Đã gửi Frame-Anchored Steering [${tcIn}] tới ${channel}/${episode}!`, 'ok');
        } catch (err) { showToast(err.message, 'error'); }
      });
      document.getElementById('rv-steer-msg')?.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          steerForm.requestSubmit();
        }
      });
    }
  }

  // Frame.io J/K/L, ArrowLeft/Right, I/O keyboard controls when on #review
  document.addEventListener('keydown', e => {
    if (!reviewSec || reviewSec.hidden || isEditable(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) return;
    const v = videoEl();
    if (!v || !v.src) return;
    const k = e.key.toLowerCase();
    if (k === 'k' || e.code === 'Space') { e.preventDefault(); if (v.paused) v.play().catch(() => {}); else v.pause(); }
    else if (k === 'l') { e.preventDefault(); v.playbackRate = v.paused ? 1 : Math.min(4, v.playbackRate * 2); v.play().catch(() => {}); }
    else if (k === 'j') { e.preventDefault(); v.pause(); v.currentTime = Math.max(0, v.currentTime - 2); updateTcDisplay(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); v.pause(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 1 / currentFps); updateTcDisplay(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); v.pause(); v.currentTime = Math.max(0, v.currentTime - 1 / currentFps); updateTcDisplay(); }
    else if (k === 'i') { e.preventDefault(); markIn = v.currentTime; updateRangeBadges(); }
    else if (k === 'o') { e.preventDefault(); markOut = v.currentTime; updateRangeBadges(); }
  });

  onStudioEvent(['fleet', 'daemon'], () => { refreshInbox(); });
  refreshInbox();

  return {refreshInbox, refreshReview};
}
