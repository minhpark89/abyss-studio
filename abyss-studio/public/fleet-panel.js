import {morphHTML, onStudioEvent} from './sse-client.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmtBytes = b => {
  if (!Number.isFinite(b) || b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = b, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
};

async function postFleet(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Lỗi Fleet (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function gpuMetersHtml(gpu) {
  if (!gpu || (!gpu.name && gpu.temp_c == null)) {
    return '<div class="fleet-meta"><span>Chưa có cảm biến GPU NVIDIA</span></div>';
  }
  const temp = Number(gpu.temp_c);
  const util = Number(gpu.util_pct ?? 0);
  const vramUsed = Number(gpu.vram_used_mb ?? 0);
  const vramTotal = Number(gpu.vram_total_mb ?? 0);
  const vramPct = vramTotal > 0 ? Math.min(100, Math.round((vramUsed / vramTotal) * 100)) : 0;
  const tempPct = Number.isFinite(temp) ? Math.min(100, Math.max(0, Math.round((temp / 95) * 100))) : 0;
  const tempTone = temp >= 85 ? 'is-hot' : temp >= 75 ? 'is-warn' : '';
  const vramTone = vramPct >= 90 ? 'is-hot' : vramPct >= 75 ? 'is-warn' : '';
  return `<div class="gpu-meters">
    <div class="gpu-meter">
      <div class="gpu-meter-head"><span>GPU · ${esc(gpu.name || 'NVIDIA')}</span><strong>${util}%</strong></div>
      <div class="gpu-meter-bar"><i style="width:${Math.min(100, Math.max(0, util))}%"></i></div>
    </div>
    <div class="gpu-meter">
      <div class="gpu-meter-head"><span>VRAM</span><strong>${vramUsed}/${vramTotal || '—'} MB</strong></div>
      <div class="gpu-meter-bar ${vramTone}"><i style="width:${vramPct}%"></i></div>
    </div>
    <div class="gpu-meter">
      <div class="gpu-meter-head"><span>Nhiệt độ</span><strong>${Number.isFinite(temp) ? temp + '°C' : '—'}</strong></div>
      <div class="gpu-meter-bar ${tempTone}"><i style="width:${tempPct}%"></i></div>
    </div>
  </div>`;
}

export function mountFleetPanel(root) {
  let latest = null;
  let busy = false;
  let needsPairing = false;
  const feedback = () => root.querySelector('#fleet-feedback');
  const setFeedback = (msg, isError = false) => {
    const el = feedback();
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', Boolean(isError && msg));
  };

  function renderPairingPrompt() {
    const nodesEl = root.querySelector('#fleet-nodes');
    if (!nodesEl) return;
    morphHTML(nodesEl, `<form id="fleet-pair-form" class="fleet-pair-box">
      <strong>Ghép nối trình duyệt qua Tailscale:</strong>
      <input id="fleet-pair-token" type="password" autocomplete="off" spellcheck="false" placeholder="Dán mã 64 ký tự từ Hub (node-token.json) hoặc mở link ghép nối…">
      <button type="submit" class="btn-primary">Ghép nối phiên này</button>
    </form>`);
  }

  function render(data) {
    latest = data;
    const summaryEl = root.querySelector('#fleet-summary');
    const nodesEl = root.querySelector('#fleet-nodes');
    const ownersEl = root.querySelector('#fleet-owners');
    const approvalsEl = root.querySelector('#fleet-approvals');
    const bundlesEl = root.querySelector('#fleet-bundles');

    const onlineCount = (data.nodes || []).filter(n => n.online).length;
    const pendingCount = (data.approvals || []).filter(a => a.status === 'pending').length;
    const casInfo = data.cas || {};
    const tg = data.telegram || {};
    const sqlMode = data.self?.sqlite_backend ? ` · ${data.self.sqlite_backend}` : '';

    morphHTML(summaryEl, [
      `<div class="kpi" id="kpi-self"><strong>${esc(data.self?.node_id || '—')}</strong><small>Nút hiện tại · ${esc(data.self?.role || 'standalone')} · v${esc(data.self?.app_version || '—')}${esc(sqlMode)}</small></div>`,
      `<div class="kpi" id="kpi-nodes"><strong>${onlineCount} / ${(data.nodes || []).length}</strong><small>PC trực tuyến trong cụm</small></div>`,
      `<div class="kpi" id="kpi-approvals"><strong>${pendingCount}</strong><small>Mục chờ duyệt (HITL)</small></div>`,
      `<div class="kpi" id="kpi-cas"><strong>${fmtBytes(casInfo.totalBytes || 0)}</strong><small>CAS (${casInfo.blobs || 0} blobs · ${casInfo.seaweedConfigured ? (casInfo.seaweedOnline ? 'SeaweedFS online' : 'SeaweedFS offline') : 'NVMe cục bộ'})</small></div>`,
      `<div class="kpi" id="kpi-tg"><strong>${tg.enabled ? 'Đang bật' : 'Chưa bật'}</strong><small>Telegram HITL (0 USD)</small></div>`,
    ].join(''));

    morphHTML(nodesEl, (data.nodes || []).length
      ? data.nodes.map(n => {
          const stateBadge = n.online
            ? (n.drain_requested ? '<span class="badge b-scheduled">Đang Drain</span>' : '<span class="badge b-public">Trực tuyến</span>')
            : '<span class="badge b-private">Ngoại tuyến</span>';
          const jobsText = (n.active_jobs || []).length ? `${n.active_jobs.length} job đang render` : 'Đang rảnh';
          return `<div class="fleet-row" id="node-${esc(n.node_id)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>${esc(n.node_id)}</strong>
                ${stateBadge}
                <span class="badge b-local">${esc(n.role)}</span>
                <span class="badge">v${esc(n.app_version || '—')} · ${esc(n.git_sha || 'local')}</span>
              </div>
              <div class="fleet-meta">
                <span>Tailscale: <b>${esc(n.tailscale_ip || 'cục bộ')}</b></span>
                <span>Ổ trống: <b>${n.disk_free_gb ?? '—'} GB</b></span>
                <span>${esc(jobsText)}</span>
                ${n.drain_reason ? `<span>Lý do drain: <b>${esc(n.drain_reason)}</b></span>` : ''}
                ${n.update_target ? `<span>Chờ cập nhật: <b>${esc(n.update_target)}</b></span>` : ''}
              </div>
              ${gpuMetersHtml(n.gpu)}
            </div>
            <div class="fleet-actions">
              <button type="button" data-fleet-drain="${esc(n.node_id)}" data-drain-next="${n.drain_requested ? '0' : '1'}">${n.drain_requested ? 'Mở nhận việc' : 'Tạm xả (Drain)'}</button>
            </div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa có PC nào báo nhịp (heartbeat).</p>');

    const nodeOptions = [...new Set([...(data.nodes || []).map(n => n.node_id), data.self?.node_id].filter(Boolean))];
    morphHTML(ownersEl, (data.channel_owners || []).length
      ? data.channel_owners.map(o => {
          const opts = [...new Set([o.owner_node_id, ...nodeOptions])].map(id =>
            `<option value="${esc(id)}"${id === o.owner_node_id ? ' selected' : ''}>${esc(id)}</option>`
          ).join('');
          return `<div class="fleet-row" id="owner-${esc(o.channel_slug)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>${esc(o.channel_name || o.channel_slug)}</strong>
                <span class="badge b-local">${esc(o.episode || '—')}</span>
              </div>
              <div class="fleet-meta"><span>${esc(o.title || '')}</span></div>
            </div>
            <div class="fleet-actions">
              <select id="owner-sel-${esc(o.channel_slug)}" data-owner-select="${esc(o.channel_slug)}">${opts}</select>
              <button type="button" data-transfer-owner="${esc(o.channel_slug)}" data-owner-version="${esc(o.version)}">Chuyển chủ ghi</button>
            </div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa đồng bộ được danh sách kênh.</p>');

    morphHTML(approvalsEl, (data.approvals || []).length
      ? data.approvals.map(a => {
          const badge = a.status === 'pending'
            ? '<span class="badge b-scheduled">Chờ duyệt</span>'
            : a.status === 'approved'
              ? '<span class="badge b-public">Đã duyệt</span>'
              : '<span class="badge b-private">' + esc(a.status) + '</span>';
          const actions = a.status === 'pending'
            ? `<button type="button" class="btn-primary" data-approve="${esc(a.approval_id)}" data-decision="approved">Duyệt</button>
               <button type="button" data-approve="${esc(a.approval_id)}" data-decision="revised">Sửa / Pickup</button>
               <button type="button" data-approve="${esc(a.approval_id)}" data-decision="rejected">Từ chối</button>`
            : `<small>${esc(a.decided_by || '')}</small>`;
          return `<div class="fleet-row" id="ap-${esc(a.approval_id)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>[${esc(a.channel_slug)} · ${esc(a.episode)}] ${esc(a.title)}</strong>
                ${badge}
                <span class="badge">${esc(a.gate_kind)}</span>
              </div>
              <div class="fleet-meta"><span>${esc(a.summary || '')}</span></div>
            </div>
            <div class="fleet-actions">${actions}</div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa có yêu cầu duyệt nào trong hàng đợi.</p>');

    morphHTML(bundlesEl, (data.bundles || []).length
      ? data.bundles.map(b => {
          const filesCount = b.manifest?.files?.length || 0;
          const pullCmd = `python -X utf8 abyss-studio/scripts/universal-handoff.py pull ${b.bundle_id} ./posting-${b.episode}`;
          return `<div class="fleet-row" id="bundle-${esc(b.bundle_id)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>${esc(b.channel_slug)} · ${esc(b.episode)}</strong>
                <span class="badge b-local">${esc(b.kind)}</span>
              </div>
              <div class="fleet-meta">
                <span>Từ node: <b>${esc(b.node_id || '—')}</b></span>
                <span>${filesCount} tệp</span>
                <span>SHA: <code>${esc(String(b.manifest_sha256 || '').slice(0, 12))}</code></span>
              </div>
              <div class="fleet-meta"><code>${esc(pullCmd)}</code></div>
            </div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa có gói bàn giao CAS nào. Dùng universal-handoff.py push từ PC phụ để đẩy bản duyệt mà không cần chép ZIP.</p>');
  }

  function renderDaemon(daemon) {
    const wfEl = root.querySelector('#daemon-workflows');
    const clEl = root.querySelector('#daemon-checklists');
    const telEl = root.querySelector('#daemon-telemetry');
    if (!wfEl || !clEl || !telEl) return;

    morphHTML(wfEl, (daemon.workflows || []).length
      ? daemon.workflows.map(w => `<div class="fleet-row" id="wf-${esc(w.channel)}">
          <div class="fleet-main">
            <div class="fleet-title-line">
              <strong>${esc(w.channel)}</strong>
              <span class="badge b-local">${esc(w.engine)}</span>
            </div>
            <div class="fleet-meta">
              <span>Tối đa ${esc(w.max_qa_retries)} vòng QA</span>
              <span>VLM trả phí: ${w.paid_vlm_enabled ? 'BẬT' : 'TẮT (0 USD)'}</span>
              <span>Cổng duyệt: ${esc((w.approval_gates || []).join(' → '))}</span>
            </div>
          </div>
          <div class="fleet-actions">${w.exists ? '<span class="badge b-public">WORKFLOW.md</span>' : '<span class="badge b-private">Mặc định</span>'}</div>
        </div>`).join('')
      : '<p class="empty">Chưa có WORKFLOW.md nào.</p>');

    morphHTML(clEl, (daemon.checklists || []).length
      ? daemon.checklists.map(c => {
          const passed = (c.items || []).filter(i => i.status === 'passed').length;
          return `<div class="fleet-row" id="cl-${esc(c.channel)}-${esc(c.episode)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>${esc(c.channel)} · ${esc(c.episode)}</strong>
                <span class="badge b-scheduled">${esc(c.status)}</span>
              </div>
              <div class="fleet-meta"><span>${esc(c.title)} · Hoàn thành ${passed}/${(c.items || []).length} hạng mục</span></div>
            </div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa có episode_checklist nào đang chạy.</p>');

    const t = daemon.telemetry || {};
    const dag = daemon.scene_dag || {};
    morphHTML(telEl, `<p class="sub">OTel Spans: <b>${esc(t.total_spans ?? 0)}</b> (lỗi: ${esc(t.error_spans ?? 0)}) · p50: ${esc(t.p50_ms ?? '—')} ms · p95: ${esc(t.p95_ms ?? '—')} ms · Scene Action Cache: <b>${esc(dag.cached_actions ?? 0)}</b> cảnh đã đệm.</p>`);
  }

  function renderGrowth(growth) {
    const plansEl = root.querySelector('#growth-plans');
    const arEl = root.querySelector('#growth-autoresearch');
    if (!plansEl || !arEl) return;
    morphHTML(plansEl, (growth.plans || []).length
      ? growth.plans.map(p => {
          const rec = p.packaging_bandit || {};
          const topDir = (p.gepa_pareto_directives || [])[0];
          return `<div class="fleet-row" id="gp-${esc(p.channel)}">
            <div class="fleet-main">
              <div class="fleet-title-line">
                <strong>${esc(p.channel)}</strong>
                <span class="badge b-local">${esc(p.public_videos_analyzed)} video công khai</span>
              </div>
              <div class="fleet-meta">
                <span>Trung vị: <b>${esc(p.median_views)}</b> lượt xem</span>
                <span>Bao bì ưu tiên: <b>${esc(rec.exploit_best || '—')}</b> (khám phá: ${esc(rec.thompson_pick || '—')})</span>
              </div>
              ${topDir ? `<div class="fleet-meta"><span>GEPA [${esc(topDir.target_stage)}]: ${esc(topDir.mutation)}</span></div>` : ''}
            </div>
          </div>`;
        }).join('')
      : '<p class="empty">Chưa có kế hoạch tăng trưởng nào. Bấm "Chạy Growth Compiler" để phân tích số liệu kênh (0 USD).</p>');
    const ar = growth.autoresearch || {};
    morphHTML(arEl, `<p class="sub">Autoresearch Git-Ratchet: <b>${ar.overnight_auto_enabled ? 'Đang bật lịch đêm' : 'Thủ công (tắt lịch đêm mặc định)'}</b> · Nhật ký: ${(ar.runs || []).length} nhánh thí nghiệm.</p>`);
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const [fleetRes, daemonRes, growthRes] = await Promise.all([
        fetch('/api/fleet/overview', {cache: 'no-store'}),
        fetch('/api/daemon/overview', {cache: 'no-store'}),
        fetch('/api/growth/overview', {cache: 'no-store'}),
      ]);
      if (fleetRes.status === 401 || fleetRes.status === 403) {
        needsPairing = true;
        setFeedback('Phiên trình duyệt qua Tailscale chưa được ghép nối. Dán mã nút hoặc mở liên kết ghép nối từ Hub.', true);
        renderPairingPrompt();
        return;
      }
      if (!fleetRes.ok) throw new Error(`Không đọc được trạng thái cụm (${fleetRes.status})`);
      needsPairing = false;
      render(await fleetRes.json());
      if (daemonRes.ok) renderDaemon(await daemonRes.json());
      if (growthRes.ok) renderGrowth(await growthRes.json());
    } catch (err) {
      setFeedback(err.message, true);
    } finally {
      busy = false;
    }
  }

  // Subscribe to real-time SSE deltas instead of polling!
  let sseRefreshTimer = null;
  onStudioEvent(['fleet', 'daemon', 'growth'], () => {
    if (root.hidden || document.hidden || needsPairing) return;
    if (sseRefreshTimer) clearTimeout(sseRefreshTimer);
    sseRefreshTimer = setTimeout(() => { sseRefreshTimer = null; refresh(); }, 180);
  });

  root.addEventListener('click', async event => {
    const drainBtn = event.target.closest('[data-fleet-drain]');
    if (drainBtn) {
      try {
        setFeedback('Đang cập nhật trạng thái drain…');
        await postFleet('/api/fleet/drain', {node_id: drainBtn.dataset.fleetDrain, drain: drainBtn.dataset.drainNext === '1'});
        setFeedback('Đã cập nhật trạng thái node.');
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    const transferBtn = event.target.closest('[data-transfer-owner]');
    if (transferBtn) {
      const slug = transferBtn.dataset.transferOwner;
      const select = root.querySelector(`[data-owner-select="${CSS.escape(slug)}"]`);
      try {
        setFeedback(`Đang chuyển chủ ghi kênh ${slug}…`);
        await postFleet('/api/fleet/transfer-owner', {
          channel: slug,
          owner_node_id: select.value,
          expected_version: Number(transferBtn.dataset.ownerVersion),
        });
        setFeedback(`Đã chuyển quyền ghi kênh ${slug} sang ${select.value}.`);
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    const approveBtn = event.target.closest('[data-approve]');
    if (approveBtn) {
      try {
        setFeedback('Đang ghi nhận quyết định duyệt…');
        await postFleet('/api/fleet/approvals/decide', {
          approval_id: approveBtn.dataset.approve,
          decision: approveBtn.dataset.decision,
          decided_by: 'control-room',
        });
        setFeedback('Đã lưu quyết định duyệt.');
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#fleet-refresh')) {
      setFeedback('Đang làm mới trạng thái đội máy…');
      await refresh();
      if (!needsPairing) setFeedback('');
      return;
    }
    if (event.target.closest('#fleet-copy-pair')) {
      try {
        const r = await fetch('/api/fleet/pairing-link', {cache: 'no-store'});
        const doc = await r.json();
        if (!r.ok) throw new Error(doc.error || 'Không lấy được liên kết ghép nối.');
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(doc.url);
        setFeedback(`Đã chép liên kết ghép nối Tailscale (mở 1 lần trên Laptop/Điện thoại để lưu cookie phiên 30 ngày).`);
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#fleet-telegram-test')) {
      try {
        const result = await postFleet('/api/fleet/telegram/test', {});
        setFeedback(result.sent ? 'Đã gửi tin nhắn kiểm tra tới Telegram chủ kênh.' : (result.message || 'Chưa cấu hình Telegram.'));
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#daemon-scan-failures')) {
      try {
        setFeedback('Đang quét phân loại lỗi từ nhật ký hooks, session trees và telemetry…');
        const res = await fetch('/api/daemon/failure-taxonomy', {cache: 'no-store'});
        const scan = await res.json();
        const top = (scan.taxonomy || []).slice(0, 4).map(t => `${t.category}: ${t.count}`).join(' · ');
        setFeedback(`Quét xong (${scan.total_incidents || 0} sự cố, ${scan.total_spans || 0} spans)${top ? ' — ' + top : ' — hệ thống sạch.'}`);
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    const activeSlug = () => document.getElementById('channel')?.value || 'abyss-fieldnotes';
    if (event.target.closest('#growth-compile-btn')) {
      try {
        const ch = activeSlug();
        setFeedback(`Đang chạy Growth Compiler (0 USD) cho kênh ${ch}…`);
        const plan = await postFleet('/api/growth/compile', {channel: ch});
        setFeedback(`Growth Compiler ${ch}: ${plan.public_videos_analyzed} video · trung vị ${plan.median_views} lượt · gợi ý bao bì ${plan.packaging_bandit?.thompson_pick}.`);
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#growth-autodream-btn')) {
      try {
        const ch = activeSlug();
        setFeedback(`Đang chạy AutoDream nén MEMORY.md cho kênh ${ch}…`);
        const r = await postFleet('/api/growth/autodream', {channel: ch});
        setFeedback(`Đã hợp nhất MEMORY.md cho ${ch} (${r.lines} dòng, giữ ${r.decisions_kept} quyết định, rút gọn ${r.decisions_pruned}, SHA ${r.source_sha16}).`);
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#growth-gc-btn')) {
      try {
        setFeedback('Đang chạy Repo GC Scan (chỉ đọc)…');
        const r = await (await fetch('/api/growth/gc-scan', {cache: 'no-store'})).json();
        const detail = (r.findings || []).map(f => `${f.category}: ${f.count}`).join(' · ');
        setFeedback(`GC Scan xong (${r.findings_count} nhóm ghi nhận)${detail ? ' — ' + detail : ' — không phát hiện rác.'}`);
      } catch (err) { setFeedback(err.message, true); }
      return;
    }
    if (event.target.closest('#growth-roblox-ci-btn')) {
      try {
        setFeedback('Đang chạy Roblox Headless CI (CPU <1s)…');
        const r = await (await fetch('/api/growth/roblox-ci', {cache: 'no-store'})).json();
        setFeedback(r.passed ? `Roblox CI ĐẠT: ${r.checked_lua} tệp Lua + ${r.checked_json} tệp JSON hợp lệ.` : `Roblox CI phát hiện ${(r.issues || []).length} lỗi: ${(r.issues || []).slice(0, 2).join('; ')}`, !r.passed);
      } catch (err) { setFeedback(err.message, true); }
    }
  });

  root.addEventListener('submit', async event => {
    if (event.target.id === 'fleet-pair-form') {
      event.preventDefault();
      const tok = root.querySelector('#fleet-pair-token')?.value.trim();
      if (!tok) return;
      try {
        await postFleet('/api/fleet/pair', {token: tok});
        needsPairing = false;
        setFeedback('Đã ghép nối phiên Tailscale thành công.');
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
    }
  });

  const steerForm = root.querySelector('#daemon-steering-form');
  if (steerForm) {
    steerForm.addEventListener('submit', async event => {
      event.preventDefault();
      const channel = root.querySelector('#steer-channel').value.trim();
      const episode = root.querySelector('#steer-episode').value.trim();
      const message = root.querySelector('#steer-message').value.trim();
      if (!channel || !episode || !message) return;
      try {
        await postFleet('/api/daemon/steering', {channel, episode, message});
        root.querySelector('#steer-message').value = '';
        setFeedback(`Đã xếp hàng Steering cho ${channel}/${episode} ở lượt kế tiếp.`);
      } catch (err) { setFeedback(err.message, true); }
    });
  }

  const updateForm = root.querySelector('#fleet-update-form');
  if (updateForm) {
    updateForm.addEventListener('submit', async event => {
      event.preventDefault();
      const target = root.querySelector('#fleet-update-target').value.trim();
      if (!target) return;
      try {
        setFeedback(`Đang gửi lệnh Rolling Update tới ${target}…`);
        const res = await postFleet('/api/fleet/update', {target});
        setFeedback(`Đã xếp hàng cập nhật không reboot (${target}) cho ${(res.nodes || []).length} node.`);
        await refresh();
      } catch (err) { setFeedback(err.message, true); }
    });
  }

  return {refresh};
}
