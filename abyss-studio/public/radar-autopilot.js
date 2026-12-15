/* 5-Channel Portfolio Matrix, Daily Key & Outlier Radar UI,
 * Per-Channel Workflow & Optimization Studio, and Growth-in-Analytics Panel. */
import {morphHTML, onStudioEvent} from './sse-client.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmt = n => n === null || n === undefined ? '—' : new Intl.NumberFormat('vi-VN').format(n);

const MODE_LABELS = {
  semi_auto: 'Semi-Auto 2 cổng',
  manual: 'Thủ công',
  overnight_pilot: 'Overnight Pilot',
};

const VELOCITY_LABELS = {
  breakout: {label: 'Đột phá', cls: 'b-public'},
  rising: {label: 'Đang tăng', cls: 'b-scheduled'},
  evergreen: {label: 'Bền vững', cls: 'b-local'},
};

async function postJSON(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
    body: JSON.stringify(body || {}),
  });
  const doc = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(doc.error || `Lỗi yêu cầu (${res.status})`);
  return doc;
}

export function mountRadarAutopilot({getChannel, switchChannel}) {
  const portfolioSection = document.getElementById('portfolio');
  const dailyRadarCard = document.getElementById('daily-radar-card');
  const workflowStudioCard = document.getElementById('channel-workflow-studio');
  const analyticsGrowthCard = document.getElementById('analytics-growth-card');

  let radarScopeMode = 'channel'; // 'channel' | 'all' | '_new-niches'
  let latestRadarCache = null;
  let lastWorkflowChannel = '';
  let workflowDirty = false;
  let activeEvidenceState = null;

  function ensureEvidenceDialog() {
    let dlg = document.getElementById('radar-evidence-dialog');
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.id = 'radar-evidence-dialog';
    dlg.className = 'evidence-dialog';
    dlg.innerHTML = `<div class="ev-shell">
      <div class="ev-head">
        <div>
          <p class="overline" id="ev-overline">HỒ SƠ BẰNG CHỨNG TRỰC QUAN (0 USD)</p>
          <h2 id="ev-title">Đang tổng hợp bằng chứng…</h2>
        </div>
        <div class="pf-toolbar">
          <button type="button" id="ev-refresh-btn"><svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#refresh"></use></svg> Quét lại</button>
          <button type="button" id="ev-close-btn">Đóng</button>
        </div>
      </div>
      <div id="ev-body" class="ev-body"></div>
      <div id="ev-footer" class="ev-footer"></div>
    </div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => {
      if (e.target === dlg || e.target.closest('#ev-close-btn')) { dlg.close(); return; }
      if (e.target.closest('#ev-refresh-btn') && activeEvidenceState) {
        openEvidenceModal(activeEvidenceState.slug, activeEvidenceState.keyObj, true);
        return;
      }
      if (e.target.closest('#ev-goto-inbox')) {
        dlg.close();
        location.hash = 'inbox';
        return;
      }
      if (e.target.closest('#ev-confirm-launch') && activeEvidenceState) {
        launchFromEvidenceDialog();
      }
    });
    return dlg;
  }

  async function openEvidenceModal(slug, keyObj, forceRefresh = false) {
    const dlg = ensureEvidenceDialog();
    activeEvidenceState = {slug, keyObj, evidence: null};
    const titleEl = dlg.querySelector('#ev-title');
    const overEl = dlg.querySelector('#ev-overline');
    const bodyEl = dlg.querySelector('#ev-body');
    const footEl = dlg.querySelector('#ev-footer');
    if (overEl) overEl.textContent = `HỒ SƠ BẰNG CHỨNG YOUTUBE LIVE (0 USD) · ${slug === '_new-niches' ? 'KHÁM PHÁ NICHE / KÊNH MỚI' : slug.toUpperCase()}`;
    if (titleEl) titleEl.textContent = `"${keyObj.keyword}" (Điểm cơ hội: ${keyObj.opportunity_score}/100)`;
    if (bodyEl) bodyEl.innerHTML = '<p class="sub" style="padding:20px 0">Đang quét trực tiếp hình ảnh bìa, lượt xem, kênh đối thủ và đánh giá tiềm năng làm video / mở kênh mới (mất ~1–2 giây, 0 USD)…</p>';
    if (footEl) footEl.innerHTML = '';
    if (!dlg.open) dlg.showModal();

    try {
      const url = `/api/radar/evidence?keyword=${encodeURIComponent(keyObj.keyword)}&channel=${encodeURIComponent(slug)}${forceRefresh ? '&refresh=1' : ''}`;
      const ev = await (await fetch(url, {cache: 'no-store'})).json();
      if (!ev.ok) throw new Error(ev.error || 'Chưa tải được bằng chứng.');
      activeEvidenceState.evidence = ev;

      const v = ev.verdict || {};
      const st = ev.stats || {};
      const vTone = v.code === 'new_channel_or_series' ? 'b-public' : v.code === 'make_episode' ? 'b-local' : 'b-scheduled';
      const cardsHtml = (ev.videos || []).map(vid => `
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
        </a>`).join('') || '<p class="empty">Không tìm thấy video tham khảo trên YouTube cho từ khóa này.</p>';

      const patternsHtml = (ev.visual_patterns || []).map(p => `<li>${esc(p)}</li>`).join('');
      if (bodyEl) {
        bodyEl.innerHTML = `
          <div class="ev-verdict-box">
            <div class="rk-tags" style="margin-bottom:6px">
              <span class="badge ${vTone}">${esc(v.badge || 'Đánh giá cơ hội')}</span>
              <span class="badge">${esc(v.action_label || '')}</span>
              <span class="sub">${ev.cached ? 'Từ bộ đệm' : 'Quét sống'} · ${esc(ev.source)}</span>
            </div>
            <p>${esc(v.reason || '')}</p>
            <div class="ev-kpi-row">
              <span>Trung vị view: <b>${fmt(st.median_views)}</b></span>
              <span>Cao nhất: <b>${fmt(st.max_views)}</b></span>
              <span>Video hot &lt;6 tháng: <b>${st.recent_hot_6m ?? 0}</b></span>
              <span>Số kênh ăn view: <b>${st.distinct_channels ?? 0}</b></span>
              <span>Độ dài TB: <b>${esc(st.avg_duration || '—')}</b></span>
            </div>
          </div>
          <h3 class="wf-subhead">Bằng chứng hình ảnh &amp; Video thật trên YouTube (bấm ảnh để mở xem gốc)</h3>
          <div class="ev-grid">${cardsHtml}</div>
          <div class="ev-patterns">
            <strong>Mẫu bìa &amp; Góc khai thác rút ra từ ${st.videos_found || 0} video dẫn đầu:</strong>
            <ul>${patternsHtml}</ul>
            <p class="sub" style="margin-top:6px"><b>Tiêu đề gợi ý:</b> ${esc(keyObj.suggested_title || '')} · <b>Hook 15s:</b> ${esc(keyObj.hook_angle || '')}</p>
          </div>`;
      }

      const defaultTarget = slug === '_new-niches' ? (getChannel() || 'abyss-fieldnotes') : slug;
      const defaultScope = v.code === 'new_channel_or_series' ? 'new_channel_seed' : 'single_episode';
      const channelOpts = ['abyss-fieldnotes', 'weather-casebook', 'second-bell', 'pip-and-plunk', 'robolox']
        .map(c => `<option value="${c}"${c === defaultTarget ? ' selected' : ''}>${c}</option>`).join('');

      if (footEl) {
        footEl.innerHTML = keyObj.launched
          ? `<div class="ev-launch-controls"><span class="sub">Key này đã được lập đề xuất Gate 1 (${esc(keyObj.launched_episode || 'đang chờ')}).</span>
             <button type="button" class="btn-primary" id="ev-goto-inbox">Mở Hộp thư Duyệt (Gate 1) ngay →</button></div>`
          : `<div class="ev-launch-controls">
              <label>Gắn vào kênh <select id="ev-target-channel">${channelOpts}</select></label>
              <label>Hướng thực hiện
                <select id="ev-decision-scope">
                  <option value="single_episode"${defaultScope === 'single_episode' ? ' selected' : ''}>Làm 1 tập test trên kênh</option>
                  <option value="new_series">Mở Series nhiều tập</option>
                  <option value="new_channel_seed"${defaultScope === 'new_channel_seed' ? ' selected' : ''}>Lưu làm hạt giống mở Kênh mới</option>
                </select>
              </label>
              <button type="button" class="btn-primary" id="ev-confirm-launch"><svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#sparkles"></use></svg> Chốt lập đề xuất Gate 1 (kèm ảnh)</button>
            </div>
            <p class="sub" style="margin-top:6px">Bước sau: Đề xuất + ảnh bằng chứng sẽ vào <b>Hộp thư Duyệt (Gate 1)</b> để bạn bấm Duyệt chốt ý tưởng. Hệ thống <b>chưa tự render hay tự đăng</b>.</p>`;
      }
    } catch (err) {
      if (bodyEl) bodyEl.innerHTML = `<p class="empty">${esc(err.message)}</p>`;
    }
  }

  async function launchFromEvidenceDialog() {
    if (!activeEvidenceState) return;
    const dlg = document.getElementById('radar-evidence-dialog');
    const btn = dlg?.querySelector('#ev-confirm-launch');
    const footEl = dlg?.querySelector('#ev-footer');
    const targetCh = dlg?.querySelector('#ev-target-channel')?.value || activeEvidenceState.slug;
    const scope = dlg?.querySelector('#ev-decision-scope')?.value || 'single_episode';
    const k = activeEvidenceState.keyObj;
    if (btn) { btn.disabled = true; btn.textContent = 'Đang tạo đề xuất Gate 1…'; }
    try {
      const out = await postJSON('/api/radar/launch', {
        channel: targetCh,
        key_id: k.key_id,
        keyword: k.keyword,
        suggested_title: k.suggested_title,
        hook_angle: k.hook_angle,
        thumbnail_concept: k.thumbnail_concept,
        recommended_archetype: k.recommended_archetype,
        opportunity_score: k.opportunity_score,
        decision_scope: scope,
        evidence: activeEvidenceState.evidence,
      });
      k.launched = true;
      k.launched_episode = out.episode;
      setMsg('daily-radar-feedback', `Đã lập đề xuất ${out.episode} (${targetCh}) kèm ảnh bằng chứng! Mở Hộp thư Duyệt (#inbox) để bấm Duyệt Gate 1.`);
      if (footEl) {
        footEl.innerHTML = `<div class="ev-launch-controls">
          <span class="badge b-public">✓ Đã tạo đề xuất Gate 1: ${esc(targetCh)} · ${esc(out.episode)}</span>
          <button type="button" class="btn-primary" id="ev-goto-inbox">Đi tới Hộp thư Duyệt (Gate 1) ngay →</button>
        </div>`;
      }
      await refreshDailyRadar();
    } catch (err) {
      setMsg('daily-radar-feedback', err.message, true);
      if (btn) { btn.disabled = false; btn.textContent = 'Chốt lập đề xuất Gate 1'; }
    }
  }

  const setMsg = (id, msg, isErr = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', Boolean(isErr && msg));
  };

  /* ----------------------------------------------------------------------
   * 1. 5-Channel Portfolio Matrix & Autopilot Master Control (#portfolio)
   * ---------------------------------------------------------------------- */
  async function refreshPortfolio() {
    if (!portfolioSection) return;
    try {
      const res = await fetch('/api/autopilot/portfolio', {cache: 'no-store'});
      if (!res.ok) throw new Error(`Không đọc được ma trận 5 kênh (${res.status})`);
      const data = await res.json();
      renderPortfolio(data);
    } catch (err) {
      setMsg('portfolio-feedback', err.message, true);
    }
  }

  function renderPortfolio(data) {
    const kpisEl = document.getElementById('portfolio-kpis');
    const gridEl = document.getElementById('portfolio-grid');
    const cycleEl = document.getElementById('portfolio-cycle-meta');
    if (!kpisEl || !gridEl) return;

    const t = data.totals || {};
    morphHTML(kpisEl, [
      `<div class="kpi" id="pk-ch"><strong>${fmt(t.channels || 0)}</strong><small>Kênh đang quản trị · ${fmt(t.semi_auto_channels || 0)} kênh bật Auto</small></div>`,
      `<div class="kpi" id="pk-ap"><strong>${fmt(t.pending_approvals || 0)}</strong><small>Mục chờ duyệt (Gate 1 / Gate 2)</small></div>`,
      `<div class="kpi" id="pk-brk"><strong>${fmt(t.breakout_keys || 0)}</strong><small>Key đột phá hôm nay (${esc(data.radar_day || 'chưa quét')})</small></div>`,
      `<div class="kpi" id="pk-opt"><strong>${fmt(t.pending_optimizations || 0)}</strong><small>Đề xuất tối ưu WORKFLOW.md chờ áp dụng</small></div>`,
    ].join(''));

    if (cycleEl) {
      const lc = data.last_cycle;
      cycleEl.textContent = lc
        ? `Chu kỳ Auto gần nhất: ${new Date(lc.finished_at).toLocaleString('vi-VN')} · ${lc.channels_processed} kênh · Radar ${data.radar_day || '—'}`
        : `Chưa chạy Chu kỳ Auto hôm nay · Radar mới nhất: ${data.radar_day || 'chưa có'}`;
    }

    morphHTML(gridEl, (data.channels || []).map(ch => {
      const modeOpts = ['semi_auto', 'manual', 'overnight_pilot'].map(m =>
        `<option value="${m}"${ch.mode === m ? ' selected' : ''}>${esc(MODE_LABELS[m])}</option>`
      ).join('');
      const prioCls = ch.priority_kind === 'approval' ? 'prio-approval'
        : ch.priority_kind === 'optimize' ? 'prio-opt'
          : ch.priority_kind === 'radar' ? 'prio-radar' : 'prio-normal';
      const keyBlock = ch.top_key
        ? `<div class="pf-key">
             <span class="score-pill ${ch.top_key.score >= 72 ? 'score-high' : ch.top_key.score >= 58 ? 'score-mid' : ''}">${ch.top_key.score}</span>
             <span class="pf-key-text" title="${esc(ch.top_key.keyword)}">${esc(ch.top_key.keyword)}</span>
             ${ch.top_key.launched ? '<span class="badge b-public">Đã lập</span>' : ''}
           </div>`
        : '<div class="pf-key"><small>Chưa quét Radar Key hôm nay</small></div>';

      return `<article class="card pf-card" id="pf-${esc(ch.slug)}">
        <div class="pf-head">
          <div>
            <h3>${esc(ch.name)}</h3>
            <small>${esc(ch.engine_label)}</small>
          </div>
          <select class="pf-mode-select" data-pf-mode="${esc(ch.slug)}" aria-label="Chế độ Auto cho ${esc(ch.name)}">${modeOpts}</select>
        </div>
        <div class="pf-badges">
          <span class="badge b-local">${esc(ch.episode)}</span>
          <span class="badge">${esc(ch.owner_node)}</span>
          ${ch.youtube_authorized ? '<span class="badge b-public">YouTube API</span>' : '<span class="badge">Chưa gắn API</span>'}
          ${ch.pending_approvals > 0 ? `<span class="badge b-scheduled">${ch.pending_approvals} chờ duyệt</span>` : ''}
          ${ch.pending_optimizations > 0 ? `<span class="badge b-scheduled">${ch.pending_optimizations} tối ưu</span>` : ''}
        </div>
        <p class="pf-ep-title">${esc(ch.title || 'Chưa có tiêu đề tập hiện hành')}</p>
        <div class="pf-stats">
          <span><b>${fmt(ch.public_videos)}</b> video công khai</span>
          <span>Trung vị: <b>${ch.median_views != null ? fmt(ch.median_views) : '—'}</b></span>
          <span>Bìa ưu tiên: <b>${esc(ch.best_archetype || '—')}</b></span>
          <span><b>${fmt(ch.open_tasks)}</b> việc mở</span>
        </div>
        ${keyBlock}
        <div class="pf-priority ${prioCls}">
          <small>ƯU TIÊN #1 HÔM NAY</small>
          <span>${esc(ch.priority_action)}</span>
        </div>
        <div class="pf-actions">
          <button type="button" data-pf-open="${esc(ch.slug)}" data-pf-hash="overview">Vào kênh</button>
          <button type="button" data-pf-open="${esc(ch.slug)}" data-pf-hash="radar">Radar Key</button>
          <button type="button" data-pf-open="${esc(ch.slug)}" data-pf-hash="pipeline">Tối ưu quy trình</button>
        </div>
      </article>`;
    }).join(''));
  }

  /* ----------------------------------------------------------------------
   * 2. Daily Key & Outlier Radar (0 USD, ALL 5 channels + _new-niches)
   * ---------------------------------------------------------------------- */
  async function refreshDailyRadar() {
    if (!dailyRadarCard) return;
    try {
      const scopeKey = radarScopeMode === 'channel' ? (getChannel() || 'abyss-fieldnotes') : radarScopeMode;
      const res = await fetch('/api/radar/latest?channel=' + encodeURIComponent(scopeKey), {cache: 'no-store'});
      if (!res.ok) throw new Error(`Không đọc được dữ liệu Daily Radar (${res.status})`);
      latestRadarCache = await res.json();
      renderDailyRadar(latestRadarCache, scopeKey);
    } catch (err) {
      setMsg('daily-radar-feedback', err.message, true);
    }
  }

  function renderKeyCard(slug, k) {
    const vel = VELOCITY_LABELS[k.velocity_tag] || VELOCITY_LABELS.evergreen;
    const scoreCls = k.opportunity_score >= 72 ? 'score-high' : k.opportunity_score >= 58 ? 'score-mid' : '';
    const inspectBtn = `<button type="button" class="${k.launched ? '' : 'btn-primary'}" data-inspect-key="${esc(slug)}" data-key-id="${esc(k.key_id)}"><svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#eye"></use></svg> Soi bằng chứng &amp; Ảnh</button>`;
    const launchBtn = k.launched
      ? `<a class="text-link" href="#inbox">✓ Đã lập Gate 1${k.launched_episode ? ' (' + esc(k.launched_episode) + ')' : ''} → Mở Hộp thư Duyệt</a>`
      : (slug !== '_new-niches'
          ? `<button type="button" data-launch-key="${esc(slug)}" data-key-id="${esc(k.key_id)}">Lập Gate 1 nhanh</button>`
          : `<span class="badge b-local">Soi ảnh để chọn hướng</span>`);
    const comp = k.signals?.top_competitor_video;
    return `<div class="radar-key-card" id="rk-${esc(slug)}-${esc(k.key_id)}">
      <div class="rk-top">
        <div class="rk-score-wrap">
          <span class="score-pill ${scoreCls}">${k.opportunity_score}</span>
          <div>
            <strong>${esc(k.keyword)}</strong>
            <div class="rk-tags">
              <span class="badge ${vel.cls}">${esc(vel.label)}</span>
              ${slug === '_new-niches' ? '<span class="badge">Khám phá Niche</span>' : `<span class="badge b-local">${esc(slug)}</span>`}
              ${k.is_new_today ? '<span class="badge b-public">Mới hôm nay</span>' : ''}
              ${k.covered_already ? '<span class="badge b-private">Đã gần giống tập cũ</span>' : ''}
              ${k.recommended_archetype ? `<span class="badge">Bìa: ${esc(k.recommended_archetype)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="rk-cta">${inspectBtn} ${launchBtn}</div>
      </div>
      <div class="rk-details">
        <div><small>Tiêu đề gợi ý:</small> <b>${esc(k.suggested_title)}</b></div>
        <div><small>Góc Hook 15s:</small> <span>${esc(k.hook_angle)}</span></div>
        ${comp ? `<div><small>Đối thủ đối chiếu:</small> <a class="text-link" href="${esc(comp.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(comp.title)}</a> <small>(${esc(comp.channel || '')}${comp.views ? ' · ' + fmt(comp.views) + ' lượt' : ''}${comp.outlier_ratio ? ' · ' + comp.outlier_ratio + 'x' : ''})</small></div>` : ''}
      </div>
    </div>`;
  }

  function renderDailyRadar(doc, scopeKey) {
    const metaEl = document.getElementById('daily-radar-meta');
    const listEl = document.getElementById('daily-radar-keys');
    const seedsInput = document.getElementById('radar-seeds-input');
    const seedsWrap = document.getElementById('radar-seeds-details');
    if (!listEl) return;

    const scopeSel = document.getElementById('daily-radar-scope');
    if (scopeSel && scopeSel.value !== radarScopeMode) scopeSel.value = radarScopeMode;

    if (seedsWrap) seedsWrap.hidden = radarScopeMode === 'all';
    if (seedsInput && document.activeElement !== seedsInput && radarScopeMode !== 'all') {
      const prof = doc.profile || doc.profiles?.[scopeKey] || {};
      seedsInput.value = (prof.seeds || []).join('\n');
    }

    if (!doc.has_data) {
      if (metaEl) metaEl.textContent = 'Chưa có dữ liệu Radar Key hôm nay. Bấm "Quét Key mới ngay (0 USD)" để quét YouTube Suggest + Đối thủ.';
      morphHTML(listEl, '<p class="empty">Chưa có danh sách key. Bấm nút quét ở trên (mất ~3 giây, 0 USD).</p>');
      return;
    }

    if (scopeKey === 'all') {
      const allCards = [];
      for (const [slug, block] of Object.entries(doc.channels || {})) {
        if (slug === '_new-niches') continue;
        for (const k of (block.keys || []).slice(0, 3)) {
          allCards.push(renderKeyCard(slug, k));
        }
      }
      if (metaEl) metaEl.textContent = `Ngày ${doc.day} · Tổng hợp Top 3 key nóng nhất của từng kênh · Cập nhật ${new Date(doc.generated_at).toLocaleTimeString('vi-VN')}`;
      morphHTML(listEl, allCards.join('') || '<p class="empty">Chưa có key nào.</p>');
      return;
    }

    const block = doc.data;
    if (!block) {
      if (metaEl) metaEl.textContent = `Kênh ${scopeKey} chưa có bản quét hôm nay.`;
      morphHTML(listEl, '<p class="empty">Bấm "Quét Key mới ngay (0 USD)" để thu thập key cho kênh này.</p>');
      return;
    }
    if (metaEl) {
      metaEl.textContent = `Ngày ${doc.day} · Nguồn: ${block.source} · ${block.breakout_count || 0} đột phá · ${block.new_today_count || 0} key mới · Đối thủ theo dõi: ${block.competitors_tracked || 0}`;
    }
    morphHTML(listEl, (block.keys || []).map(k => renderKeyCard(scopeKey, k)).join('') || '<p class="empty">Chưa tìm thấy key phù hợp.</p>');
  }

  /* ----------------------------------------------------------------------
   * 3. Per-Channel Workflow & Optimization Studio (inside #pipeline)
   * ---------------------------------------------------------------------- */
  async function refreshWorkflowStudio(forceResetEditor = false) {
    if (!workflowStudioCard) return;
    const ch = getChannel();
    if (!ch) return;
    try {
      const res = await fetch('/api/autopilot/workflow?channel=' + encodeURIComponent(ch), {cache: 'no-store'});
      if (!res.ok) throw new Error(`Không đọc được cấu hình quy trình (${res.status})`);
      const doc = await res.json();
      renderWorkflowStudio(doc, forceResetEditor || lastWorkflowChannel !== ch);
      lastWorkflowChannel = ch;
    } catch (err) {
      setMsg('wf-studio-feedback', err.message, true);
    }
  }

  function renderWorkflowStudio(doc, resetEditor) {
    const titleEl = document.getElementById('wf-engine-label');
    const modeEl = document.getElementById('wf-mode');
    const radarChk = document.getElementById('wf-daily-radar');
    const growthChk = document.getElementById('wf-auto-growth');
    const maxPropEl = document.getElementById('wf-max-proposals');
    const minScoreEl = document.getElementById('wf-min-score');
    const rawEl = document.getElementById('wf-raw-editor');
    const optsEl = document.getElementById('wf-optimizations-list');

    if (titleEl) titleEl.textContent = `${doc.engine_label} · ${doc.path}`;
    const cfg = doc.config || {};
    if (modeEl && document.activeElement !== modeEl) modeEl.value = cfg.mode || 'semi_auto';
    if (radarChk && document.activeElement !== radarChk) radarChk.checked = cfg.daily_radar_enabled !== false;
    if (growthChk && document.activeElement !== growthChk) growthChk.checked = cfg.auto_compile_growth !== false;
    if (maxPropEl && document.activeElement !== maxPropEl) maxPropEl.value = String(cfg.max_daily_proposals ?? 1);
    if (minScoreEl && document.activeElement !== minScoreEl) minScoreEl.value = String(cfg.min_breakout_score ?? 65);
    if (rawEl && (resetEditor || (!workflowDirty && document.activeElement !== rawEl))) {
      rawEl.value = doc.raw || '';
      workflowDirty = false;
    }

    if (optsEl) {
      const items = doc.optimizations || [];
      morphHTML(optsEl, items.length
        ? items.map(it => {
            const impactCls = it.impact === 'high' ? 'b-scheduled' : 'b-local';
            const btn = it.status === 'applied'
              ? '<span class="badge b-public">✓ Đã áp dụng</span>'
              : `<button type="button" class="btn-primary" data-apply-opt="${esc(it.id)}">Áp dụng vào WORKFLOW.md</button>`;
            return `<div class="fleet-row" id="opt-${esc(it.id)}">
              <div class="fleet-main">
                <div class="fleet-title-line">
                  <strong>${esc(it.title)}</strong>
                  <span class="badge ${impactCls}">${it.impact === 'high' ? 'Tác động cao' : 'Cải thiện'}</span>
                  <span class="badge">Stage: ${esc(it.target_stage)}</span>
                  <span class="badge">${esc(it.source)}</span>
                </div>
                <div class="fleet-meta"><span>${esc(it.rationale)}</span></div>
                <div class="fleet-meta"><code>${esc(it.workflow_rule)}</code></div>
              </div>
              <div class="fleet-actions">${btn}</div>
            </div>`;
          }).join('')
        : '<p class="empty">Bấm "Phân tích tối ưu kênh này" để quét dữ liệu Growth + Radar + Quy trình đặc thù và tạo đề xuất cập nhật WORKFLOW.md.</p>');
    }
  }

  /* ----------------------------------------------------------------------
   * 4. Growth Compiler & Packaging Bandit Card (inside #analytics)
   * ---------------------------------------------------------------------- */
  async function refreshAnalyticsGrowth() {
    if (!analyticsGrowthCard) return;
    const ch = getChannel();
    if (!ch) return;
    try {
      const res = await fetch('/api/growth/overview', {cache: 'no-store'});
      if (!res.ok) return;
      const data = await res.json();
      const plan = (data.plans || []).find(p => p.channel === ch);
      const bodyEl = document.getElementById('analytics-growth-body');
      if (!bodyEl) return;
      if (!plan) {
        morphHTML(bodyEl, '<p class="empty">Kênh này chưa chạy Growth Compiler. Bấm nút bên trên để phân tích Outlier, điểm chống clickbait & Thompson Sampling Packaging Bandit (0 USD).</p>');
        return;
      }
      const b = plan.packaging_bandit || {};
      const dirs = (plan.gepa_pareto_directives || []).slice(0, 3);
      morphHTML(bodyEl, `
        <div class="kpis" style="margin-bottom:12px">
          <div class="kpi"><strong>${fmt(plan.public_videos_analyzed)}</strong><small>Video công khai phân tích</small></div>
          <div class="kpi"><strong>${fmt(plan.median_views)}</strong><small>Trung vị lượt xem kênh</small></div>
          <div class="kpi"><strong>${esc(b.exploit_best || '—')}</strong><small>Khuôn bìa dẫn đầu (Anti-Clickbait)</small></div>
          <div class="kpi"><strong>${esc(b.thompson_pick || '—')}</strong><small>Gợi ý thử nghiệm (Thompson Bandit)</small></div>
        </div>
        ${dirs.length ? dirs.map(d => `<div class="queue-line"><b>GEPA · Chặng ${esc(d.target_stage || 'brief_hook')}</b><p>${esc(d.mutation)}</p><small class="meta">${esc(d.evidence || '')}</small></div>`).join('') : '<p class="sub">Chưa có chỉ thị GEPA mới.</p>'}
      `);
    } catch {}
  }

  /* ----------------------------------------------------------------------
   * Event Listeners
   * ---------------------------------------------------------------------- */
  if (portfolioSection) {
    portfolioSection.addEventListener('click', async e => {
      const openBtn = e.target.closest('[data-pf-open]');
      if (openBtn) {
        switchChannel(openBtn.dataset.pfOpen, openBtn.dataset.pfHash || 'overview');
        return;
      }
      if (e.target.closest('#portfolio-run-cycle')) {
        const btn = e.target.closest('#portfolio-run-cycle');
        btn.disabled = true;
        try {
          setMsg('portfolio-feedback', 'Đang chạy Chu kỳ Auto (Daily Radar 5 kênh + Growth Compiler + AutoDream MEMORY.md + Đề xuất tối ưu + Gate 1)…');
          const r = await postJSON('/api/autopilot/cycle', {});
          const launched = Object.values(r.per_channel || {}).filter(x => x.proposal_launched).length;
          setMsg('portfolio-feedback', `Hoàn tất Chu kỳ Auto cho ${r.channels_processed} kênh · Lập mới ${launched} đề xuất Gate 1 chờ bạn duyệt.`);
          await refreshPortfolio();
        } catch (err) { setMsg('portfolio-feedback', err.message, true); }
        finally { btn.disabled = false; }
        return;
      }
      if (e.target.closest('#portfolio-scan-radar')) {
        const btn = e.target.closest('#portfolio-scan-radar');
        btn.disabled = true;
        try {
          setMsg('portfolio-feedback', 'Đang quét YouTube Suggest & Đối thủ (0 USD) cho 5 kênh + Niche mới…');
          const r = await postJSON('/api/radar/scan', {channel: 'all'});
          setMsg('portfolio-feedback', `Quét xong Radar ngày ${r.day} cho ${(r.channels_scanned || []).length} mục.`);
          await refreshPortfolio();
        } catch (err) { setMsg('portfolio-feedback', err.message, true); }
        finally { btn.disabled = false; }
        return;
      }
      if (e.target.closest('#portfolio-copy-task')) {
        const cmd = 'powershell -ExecutionPolicy Bypass -File .\\abyss-studio\\scripts\\install-daily-autopilot.ps1 -Time 07:30';
        try { await navigator.clipboard?.writeText(cmd); } catch {}
        setMsg('portfolio-feedback', 'Đã chép lệnh cài lịch Windows Task Scheduler chạy tự động 07:30 mỗi sáng.');
      }
    });

    portfolioSection.addEventListener('change', async e => {
      const sel = e.target.closest('[data-pf-mode]');
      if (!sel) return;
      const slug = sel.dataset.pfMode;
      try {
        await postJSON('/api/autopilot/config', {channel: slug, mode: sel.value});
        setMsg('portfolio-feedback', `Đã chuyển ${slug} sang chế độ ${MODE_LABELS[sel.value] || sel.value}.`);
      } catch (err) { setMsg('portfolio-feedback', err.message, true); }
    });
  }

  if (dailyRadarCard) {
    dailyRadarCard.addEventListener('change', e => {
      if (e.target.id === 'daily-radar-scope') {
        radarScopeMode = e.target.value;
        refreshDailyRadar();
      }
    });
    dailyRadarCard.addEventListener('click', async e => {
      if (e.target.closest('#daily-radar-scan-btn')) {
        const btn = e.target.closest('#daily-radar-scan-btn');
        btn.disabled = true;
        const target = radarScopeMode === 'channel' ? (getChannel() || 'abyss-fieldnotes') : radarScopeMode;
        try {
          setMsg('daily-radar-feedback', `Đang quét YouTube Suggest + Đối thủ (0 USD) cho ${target === 'all' ? 'tất cả 5 kênh + Niche mới' : target}…`);
          const r = await postJSON('/api/radar/scan', {channel: target});
          setMsg('daily-radar-feedback', `Đã quét xong ngày ${r.day}. Chọn 1 key bên dưới để lập tập ngay!`);
          await refreshDailyRadar();
        } catch (err) { setMsg('daily-radar-feedback', err.message, true); }
        finally { btn.disabled = false; }
        return;
      }
      if (e.target.closest('#radar-seeds-save')) {
        const target = radarScopeMode === 'channel' ? (getChannel() || 'abyss-fieldnotes') : radarScopeMode;
        const raw = document.getElementById('radar-seeds-input')?.value || '';
        try {
          await postJSON('/api/radar/seeds', {channel: target, seeds: raw});
          setMsg('daily-radar-feedback', `Đã lưu từ khóa hạt giống cho ${target}. Bấm "Quét Key mới ngay" để áp dụng.`);
        } catch (err) { setMsg('daily-radar-feedback', err.message, true); }
        return;
      }
      const inspectBtn = e.target.closest('[data-inspect-key]');
      if (inspectBtn) {
        const slug = inspectBtn.dataset.inspectKey;
        const keyId = inspectBtn.dataset.keyId;
        const list = latestRadarCache?.data?.keys || latestRadarCache?.channels?.[slug]?.keys || [];
        const k = list.find(item => item.key_id === keyId);
        if (k) openEvidenceModal(slug, k, false);
        return;
      }
      const launchBtn = e.target.closest('[data-launch-key]');
      if (launchBtn) {
        const slug = launchBtn.dataset.launchKey;
        const keyId = launchBtn.dataset.keyId;
        const list = latestRadarCache?.data?.keys || latestRadarCache?.channels?.[slug]?.keys || [];
        const k = list.find(item => item.key_id === keyId);
        if (!k) return;
        launchBtn.disabled = true;
        try {
          const out = await postJSON('/api/radar/launch', {
            channel: slug,
            key_id: k.key_id,
            keyword: k.keyword,
            suggested_title: k.suggested_title,
            hook_angle: k.hook_angle,
            thumbnail_concept: k.thumbnail_concept,
            recommended_archetype: k.recommended_archetype,
            opportunity_score: k.opportunity_score,
          });
          setMsg('daily-radar-feedback', `Đã lập đề xuất ${out.episode} (${slug}) + xếp Gate 1 chờ duyệt! Hãy bấm "Mở Hộp thư Duyệt" (hoặc phím G I) để xem & duyệt.`);
          await refreshDailyRadar();
        } catch (err) {
          setMsg('daily-radar-feedback', err.message, true);
          launchBtn.disabled = false;
        }
      }
    });
  }

  if (workflowStudioCard) {
    document.getElementById('wf-raw-editor')?.addEventListener('input', () => { workflowDirty = true; });
    workflowStudioCard.addEventListener('click', async e => {
      const ch = getChannel();
      if (e.target.closest('#wf-save-config')) {
        try {
          await postJSON('/api/autopilot/config', {
            channel: ch,
            mode: document.getElementById('wf-mode')?.value,
            daily_radar_enabled: document.getElementById('wf-daily-radar')?.checked,
            auto_compile_growth: document.getElementById('wf-auto-growth')?.checked,
            max_daily_proposals: Number(document.getElementById('wf-max-proposals')?.value || 1),
            min_breakout_score: Number(document.getElementById('wf-min-score')?.value || 65),
          });
          setMsg('wf-studio-feedback', `Đã lưu cấu hình Auto riêng cho kênh ${ch}.`);
        } catch (err) { setMsg('wf-studio-feedback', err.message, true); }
        return;
      }
      if (e.target.closest('#wf-synthesize-opts')) {
        const btn = e.target.closest('#wf-synthesize-opts');
        btn.disabled = true;
        try {
          setMsg('wf-studio-feedback', `Đang phân tích Growth + Radar + Quy trình đặc thù của ${ch}…`);
          const out = await postJSON('/api/autopilot/optimize', {channel: ch});
          setMsg('wf-studio-feedback', `Phát hiện ${out.pending_count} đề xuất tối ưu chờ áp dụng cho ${ch}.`);
          await refreshWorkflowStudio(false);
        } catch (err) { setMsg('wf-studio-feedback', err.message, true); }
        finally { btn.disabled = false; }
        return;
      }
      const applyBtn = e.target.closest('[data-apply-opt]');
      if (applyBtn) {
        applyBtn.disabled = true;
        try {
          await postJSON('/api/autopilot/optimize/apply', {channel: ch, opt_id: applyBtn.dataset.applyOpt});
          setMsg('wf-studio-feedback', `Đã cập nhật WORKFLOW.md (có bản sao lưu) và hợp nhất lại MEMORY.md cho ${ch}.`);
          await refreshWorkflowStudio(true);
        } catch (err) {
          setMsg('wf-studio-feedback', err.message, true);
          applyBtn.disabled = false;
        }
        return;
      }
      if (e.target.closest('#wf-save-raw')) {
        const content = document.getElementById('wf-raw-editor')?.value || '';
        try {
          await postJSON('/api/autopilot/workflow', {channel: ch, content});
          workflowDirty = false;
          setMsg('wf-studio-feedback', `Đã lưu WORKFLOW.md cho ${ch} (bản cũ đã sao lưu tự động).`);
          await refreshWorkflowStudio(true);
        } catch (err) { setMsg('wf-studio-feedback', err.message, true); }
      }
    });
  }

  if (analyticsGrowthCard) {
    analyticsGrowthCard.addEventListener('click', async e => {
      if (e.target.closest('#analytics-growth-compile')) {
        const btn = e.target.closest('#analytics-growth-compile');
        const ch = getChannel();
        btn.disabled = true;
        try {
          setMsg('analytics-growth-feedback', `Đang biên dịch Growth Compiler (0 USD) cho ${ch}…`);
          await postJSON('/api/growth/compile', {channel: ch});
          setMsg('analytics-growth-feedback', `Đã cập nhật kế hoạch tăng trưởng & Packaging Bandit cho ${ch}.`);
          await refreshAnalyticsGrowth();
        } catch (err) { setMsg('analytics-growth-feedback', err.message, true); }
        finally { btn.disabled = false; }
      }
    });
  }

  // Subscribe to real-time SSE deltas
  onStudioEvent(['radar', 'autopilot', 'growth', 'fleet'], () => {
    if (document.hidden) return;
    if (portfolioSection && !portfolioSection.hidden) refreshPortfolio();
    if (dailyRadarCard && !document.getElementById('radar')?.hidden) refreshDailyRadar();
    if (workflowStudioCard && !document.getElementById('pipeline')?.hidden) refreshWorkflowStudio(false);
    if (analyticsGrowthCard && !document.getElementById('analytics')?.hidden) refreshAnalyticsGrowth();
  });

  return {refreshPortfolio, refreshDailyRadar, refreshWorkflowStudio, refreshAnalyticsGrowth};
}
