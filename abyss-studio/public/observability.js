/* Sprint 3 Observability UI Backbone:
 * 1. Fleet uPlot GPU/VRAM/Temp Sparklines + Pure-SVG Multi-PC Render Queue Gantt + Accelerator Matrix (#fleet)
 * 2. Interactive SVG Scene DAG Graph (#pipeline)
 * 3. Always-On Collapsible Bottom Live Status Rail & Agent Trace/Quick-Steering Drawer (Ctrl+J) */
import {morphHTML, onStudioEvent} from './sse-client.js';
import {showToast} from './command-palette.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

let uPlotModPromise = null;
async function loadUPlot() {
  if (!uPlotModPromise) uPlotModPromise = import('/vendor/uPlot.esm.js').then(m => m?.default || m).catch(() => null);
  return uPlotModPromise;
}

export function mountObservability({getChannel} = {}) {
  let uPlotInstances = [];
  let drawerOpen = false;
  let lastDagNodes = [];

  /* ======================================================================
   * 1. Fleet uPlot Sparklines + SVG Render Queue Gantt + Accelerator Probe
   * ====================================================================== */
  async function refreshFleetObservability() {
    const sparkHost = document.getElementById('fleet-sparklines');
    const ganttHost = document.getElementById('fleet-gantt');
    const accelHost = document.getElementById('fleet-accelerators');
    const vmafHost = document.getElementById('fleet-vmaf-profile');
    if (!sparkHost && !ganttHost && !accelHost && !vmafHost) return;

    try {
      const [histRes, jobsRes, accelRes, vmafRes] = await Promise.all([
        fetch('/api/fleet/telemetry-history', {cache: 'no-store'}),
        fetch('/api/fleet/jobs', {cache: 'no-store'}),
        accelHost && !accelHost.dataset.loaded ? fetch('/api/fleet/accelerators', {cache: 'no-store'}) : Promise.resolve(null),
        vmafHost ? fetch('/api/fleet/hardware-profile', {cache: 'no-store'}) : Promise.resolve(null),
      ]);
      if (histRes.ok && sparkHost) {
        const {history} = await histRes.json();
        await renderSparklines(sparkHost, history || {});
      }
      if (jobsRes.ok && ganttHost) {
        const {jobs} = await jobsRes.json();
        renderGantt(ganttHost, jobs || []);
        const railJobs = document.getElementById('rail-jobs-count');
        if (railJobs) railJobs.textContent = String((jobs || []).filter(j => j.status === 'leased' || j.status === 'queued').length);
      }
      if (accelRes && accelRes.ok && accelHost) {
        accelHost.dataset.loaded = '1';
        renderAccelerators(accelHost, await accelRes.json());
      }
      if (vmafRes && vmafRes.ok && vmafHost) {
        renderVmafProfile(vmafHost, await vmafRes.json());
      }
    } catch {}
  }

  async function renderSparklines(host, historyMap) {
    const entries = Object.entries(historyMap);
    for (const inst of uPlotInstances) { try { inst.destroy(); } catch {} }
    uPlotInstances = [];
    if (!entries.length) {
      host.innerHTML = '<p class="sub">Chưa đủ điểm mẫu GPU (tự thu thập theo nhịp heartbeat).</p>';
      return;
    }
    const uPlot = await loadUPlot();
    host.innerHTML = entries.map(([nId, samples]) => {
      const last = samples.at(-1) || {};
      return `<div class="spark-card">
        <div class="spark-head">
          <strong>${esc(nId)}</strong>
          <span>GPU <b>${last.util ?? 0}%</b> · Temp <b>${last.temp ?? '—'}°C</b> · VRAM <b>${last.vram ?? 0} MB</b> (${samples.length} mẫu)</span>
        </div>
        <div class="spark-canvas" data-spark-node="${esc(nId)}"></div>
      </div>`;
    }).join('');

    if (!uPlot) return;
    for (const [nId, samples] of entries) {
      const target = host.querySelector(`[data-spark-node="${CSS.escape(nId)}"]`);
      if (!target) continue;
      // Ensure at least 2 points for uPlot line rendering
      const pts = samples.length >= 2 ? samples : [
        {...(samples[0] || {t: Math.floor(Date.now() / 1000) - 15, util: 0, temp: 0}), t: (samples[0]?.t || Math.floor(Date.now() / 1000)) - 15},
        samples[0] || {t: Math.floor(Date.now() / 1000), util: 0, temp: 0},
      ];
      const xs = pts.map(p => p.t);
      const util = pts.map(p => p.util);
      const temp = pts.map(p => p.temp);
      const chart = new uPlot({
        width: Math.max(280, (target.clientWidth || 520) - 8),
        height: 110,
        legend: {show: false},
        cursor: {show: true},
        axes: [
          {show: false},
          {stroke: '#7a8d97', grid: {stroke: 'rgba(120,145,160,0.14)'}, font: '11px "JetBrains Mono Variable", Consolas, monospace'},
        ],
        scales: {x: {time: true}, y: {range: [0, 100]}},
        series: [
          {},
          {label: 'GPU %', stroke: '#3fd4b6', width: 2, fill: 'rgba(63,212,182,0.12)'},
          {label: 'Temp °C', stroke: '#f2b938', width: 1.8},
        ],
      }, [xs, util, temp], target);
      uPlotInstances.push(chart);
    }
  }

  function renderGantt(host, jobs) {
    if (!jobs.length) {
      morphHTML(host, '<p class="empty">Hàng đợi Work-Stealing đa PC đang trống. Bấm "Xếp thử Job mẫu" để kiểm chứng lease &amp; fencing_token.</p>');
      return;
    }
    const lanes = [...new Set(jobs.map(j => j.worker_id || 'hàng-đợi'))];
    const rowH = 34;
    const svgH = Math.max(80, lanes.length * rowH + 28);
    const tone = {leased: '#3fd4b6', queued: '#f2b938', completed: '#5ea8f5', failed: '#eb6370'};

    const bars = jobs.slice(0, 16).map((j, idx) => {
      const laneIdx = Math.max(0, lanes.indexOf(j.worker_id || 'hàng-đợi'));
      const y = 18 + laneIdx * rowH;
      const x = 132 + (idx % 4) * 148;
      const fill = tone[j.status] || '#7a8d97';
      return `<g>
        <rect x="${x}" y="${y}" width="138" height="24" rx="5" fill="${fill}" fill-opacity="0.22" stroke="${fill}" stroke-width="1.2"></rect>
        <text x="${x + 7}" y="${y + 15}" fill="#edf3f5" font-size="11" font-family="Segoe UI,sans-serif">${esc(`${j.channel_slug.slice(0, 6)}·${j.kind.slice(0, 8)} #${j.fencing_token}`)}</text>
      </g>`;
    }).join('');

    const labels = lanes.map((lane, i) =>
      `<text x="8" y="${34 + i * rowH}" fill="#9fb0b8" font-size="12" font-weight="600" font-family="Segoe UI,sans-serif">${esc(lane)}</text>
       <line x1="0" y1="${47 + i * rowH}" x2="760" y2="${47 + i * rowH}" stroke="rgba(120,145,160,0.16)" stroke-width="1"></line>`
    ).join('');

    morphHTML(host, `<div class="gantt-wrap">
      <svg viewBox="0 0 760 ${svgH}" class="gantt-svg" role="img" aria-label="Biểu đồ Gantt hàng đợi đa PC">${labels}${bars}</svg>
    </div>`);
  }

  function renderAccelerators(host, doc) {
    const cdcOk = Boolean(doc.cli_tools?.desync || doc.cli_tools?.fastcdc_builtin);
    const cdcNote = doc.cli_tools?.desync ? 'desync CLI' : 'FastCDC tích hợp';
    const pills = [
      ['NVENC 8 phiên', (doc.nvidia?.max_nvenc_sessions || 0) >= 8, `Driver ${doc.nvidia?.driver_version || '?'}`],
      ['scale_cuda', Boolean(doc.ffmpeg_filters?.scale_cuda), 'FFmpeg GPU'],
      ['overlay_cuda', Boolean(doc.ffmpeg_filters?.overlay_cuda), 'FFmpeg GPU'],
      ['libvmaf CPU', Boolean(doc.ffmpeg_filters?.libvmaf_cpu), 'Auto-tuner'],
      ['pynvml', Boolean(doc.python_accelerators?.pynvml), 'Telemetry <2ms'],
      ['OpenCV QA', Boolean(doc.python_accelerators?.cv2), '3-tier QA'],
      ['Tailscale', Boolean(doc.cli_tools?.tailscale), 'Mesh VPN'],
      ['rtk CLI', Boolean(doc.cli_tools?.rtk), 'Nén 60-90% log'],
      ['FastCDC Delta', cdcOk, cdcNote],
      ['PyNvVideoCodec', Boolean(doc.python_accelerators?.PyNvVideoCodec), 'NVDEC GPU'],
      ['kokoro-onnx', Boolean(doc.python_accelerators?.kokoro_onnx), '0 USD CPU TTS'],
      ['faster-whisper', Boolean(doc.python_accelerators?.faster_whisper), '0 USD ASR'],
    ];
    host.innerHTML = `<div class="accel-grid">${pills.map(([name, ok, note]) =>
      `<div class="accel-pill ${ok ? 'is-ready' : 'is-opt'}">
        <strong>${ok ? '●' : '○'} ${esc(name)}</strong>
        <small>${esc(ok ? note : 'Tùy chọn · ' + note)}</small>
      </div>`
    ).join('')}</div>`;
  }

  function renderVmafProfile(host, doc) {
    if (!doc?.exists || !doc?.recommended) {
      host.innerHTML = '<p class="sub">Chưa có hồ sơ chuẩn NVENC VMAF cục bộ — bấm <b>Đo NVENC VMAF</b> để tự tìm thông số tối ưu cho GPU này (read-only 3 giây).</p>';
      return;
    }
    const r = doc.recommended;
    host.innerHTML = `<div class="vmaf-card">
      <strong>Hồ sơ GPU tối ưu (NVENC + CPU libvmaf): ${esc(doc.gpu_name || 'GPU')}</strong>
      <span>Khuyên dùng: <code>${esc(r.id)}</code> · VMAF <b>${r.vmaf}</b> · <b>${r.bitrate_mbps} Mbps</b> · Tốc độ <b>${r.speed_x}× realtime</b> (${esc(r.multipass)}, lookahead ${r.lookahead})</span>
    </div>`;
  }

  /* ======================================================================
   * 2. Interactive SVG Scene DAG Graph (#pipeline)
   * ====================================================================== */
  let lastDagMeta = {channel: '', episode: ''};
  async function refreshSceneDag() {
    const host = document.getElementById('scene-dag-svg-host');
    if (!host) return;
    const ch = getChannel?.() || 'abyss-fieldnotes';
    try {
      const r = await fetch('/api/daemon/scene-dag/channel?channel=' + encodeURIComponent(ch), {cache: 'no-store'});
      if (!r.ok) return;
      const plan = await r.json();
      const scenes = plan.scenes || [];
      lastDagNodes = scenes;
      lastDagMeta = {channel: plan.channel || ch, episode: plan.episode || 'EP'};
      const w = Math.max(620, scenes.length * 168 + 40);
      const colors = {hit: '#3fd4b6', miss: '#f2b938', running: '#5ea8f5', failed: '#eb6370'};

      const edges = scenes.slice(0, -1).map((_, i) => {
        const x1 = 20 + i * 168 + 136;
        const x2 = 20 + (i + 1) * 168;
        return `<line x1="${x1}" y1="48" x2="${x2}" y2="48" stroke="#4b6472" stroke-width="2" stroke-dasharray="4 3"></line>`;
      }).join('');

      const nodes = scenes.map((s, i) => {
        const x = 20 + i * 168;
        const hit = Boolean(s.hit ?? s.cache_hit);
        const col = colors[hit ? 'hit' : 'miss'];
        return `<g class="dag-node" data-dag-idx="${i}" style="cursor:pointer">
          <rect x="${x}" y="16" width="136" height="64" rx="9" fill="#10171d" stroke="${col}" stroke-width="1.6"></rect>
          <text x="${x + 12}" y="38" fill="#edf3f5" font-size="12" font-weight="700" font-family="Segoe UI,sans-serif">${esc(String(s.id).slice(0, 16))}</text>
          <text x="${x + 12}" y="55" fill="${col}" font-size="11" font-family="Segoe UI,sans-serif">${hit ? '● CAS Cached' : '○ Cần render'}</text>
          <text x="${x + 12}" y="70" fill="#7a8d97" font-size="10" font-family="Consolas,monospace">${esc(String(s.action_key || '').slice(0, 12))}</text>
        </g>`;
      }).join('');

      host.innerHTML = `<svg viewBox="0 0 ${w} 96" class="dag-svg">${edges}${nodes}</svg>
        <div id="dag-node-detail" class="sub" style="margin-top:8px">Tập hiện hành: <b>${esc(plan.episode || '')}</b> · Hit rate CAS: <b>${plan.hit_rate_pct ?? 0}%</b> · Bấm vào 1 node cảnh để xem SHA-256, gửi Steering hoặc đẩy Job Re-render đa PC.</div>`;
    } catch {}
  }

  document.getElementById('scene-dag-svg-host')?.addEventListener('click', async e => {
    const steerBtn = e.target.closest('[data-dag-steer]');
    if (steerBtn) {
      const sid = steerBtn.dataset.dagSteer;
      const d = document.getElementById('abyss-trace-drawer');
      if (d && d.hidden) toggleDrawer();
      const chEl = document.getElementById('ds-ch');
      const epEl = document.getElementById('ds-ep');
      const msgEl = document.getElementById('ds-msg');
      if (chEl) chEl.value = lastDagMeta.channel;
      if (epEl) epEl.value = lastDagMeta.episode;
      if (msgEl) { msgEl.value = `[Scene ${sid}] `; msgEl.focus(); }
      return;
    }
    const rerenderBtn = e.target.closest('[data-dag-rerender]');
    if (rerenderBtn) {
      const sid = rerenderBtn.dataset.dagRerender;
      try {
        await fetch('/api/fleet/jobs/enqueue', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
          body: JSON.stringify({
            channel: lastDagMeta.channel,
            episode: lastDagMeta.episode,
            kind: 'scene_render',
            capabilities: ['gpu:nvenc'],
            priority: 75,
            payload: {scene_id: sid},
          }),
        });
        showToast(`Đã đẩy Job Re-render cảnh ${sid} (${lastDagMeta.episode}) vào Lease Queue đa PC!`, 'ok');
        refreshDrawer();
      } catch (err) { showToast(err.message, 'error'); }
      return;
    }
    const node = e.target.closest('[data-dag-idx]');
    if (!node) return;
    const s = lastDagNodes[Number(node.dataset.dagIdx)];
    const out = document.getElementById('dag-node-detail');
    if (s && out) {
      const hit = Boolean(s.hit ?? s.cache_hit);
      out.innerHTML = `<div class="pf-toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <span>Cảnh <b>${esc(s.id)}</b> · <b>${hit ? 'CAS Hit (bỏ qua render)' : 'Dirty (cần render)'}</b> · SHA-256: <code>${esc(String(s.action_key || '').slice(0, 24))}…</code></span>
        <span class="pf-toolbar">
          <button type="button" data-dag-steer="${esc(s.id)}">Steering cảnh này</button>
          <button type="button" class="btn-primary" data-dag-rerender="${esc(s.id)}">Xếp Job Re-render (Lease)</button>
        </span>
      </div>`;
    }
  });

  document.getElementById('fleet-enqueue-demo')?.addEventListener('click', async () => {
    try {
      const ch = getChannel?.() || 'robolox';
      await fetch('/api/fleet/jobs/enqueue', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
        body: JSON.stringify({channel: ch, episode: 'DEMO', kind: 'demo_verify', capabilities: ['qa'], priority: 60}),
      });
      showToast(`Đã đẩy 1 job thử nghiệm vào hàng đợi Work-Stealing (${ch}).`, 'ok');
      refreshFleetObservability();
    } catch (err) { showToast(err.message, 'error'); }
  });

  document.getElementById('fleet-run-worker')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await fetch('/api/fleet/worker/run-once', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
        body: JSON.stringify({lease_seconds: 60}),
      });
      const out = await r.json();
      if (out.claimed) {
        showToast(`Worker thực thi xong job ${out.kind} (#${out.fencing_token}) -> ${out.status}.`, out.status === 'completed' ? 'ok' : 'warn');
      } else if (out.drained) {
        showToast(`Worker đang tạm nghỉ bảo vệ nhiệt: ${out.reason}`, 'warn');
      } else {
        showToast('Hàng đợi Lease Queue hiện đang trống. Hãy bấm "Xếp thử Job mẫu" trước.', 'info');
      }
      refreshFleetObservability();
    } catch (err) { showToast(err.message, 'error'); }
    finally { btn.disabled = false; }
  });

  document.getElementById('fleet-run-vmaf')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang đo NVENC VMAF…';
    try {
      await fetch('/api/fleet/jobs/enqueue', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
        body: JSON.stringify({channel: 'studio', episode: 'GPU', kind: 'nvenc_benchmark', capabilities: ['gpu:nvenc'], priority: 90}),
      });
      const r = await fetch('/api/fleet/worker/run-once', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
        body: JSON.stringify({lease_seconds: 120}),
      });
      const out = await r.json();
      const rec = out?.result?.profile?.recommended;
      showToast(rec ? `Đo xong NVENC: ${rec.id} · VMAF ${rec.vmaf} · ${rec.speed_x}× realtime!` : 'Đã hoàn tất lượt đo NVENC.', 'ok');
      refreshFleetObservability();
    } catch (err) { showToast(err.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Đo NVENC VMAF'; }
  });

  /* ======================================================================
   * 3. Collapsible Bottom Live Status Rail & Agent Trace Drawer (Ctrl+J)
   * ====================================================================== */
  function mountBottomDrawer() {
    if (document.getElementById('abyss-live-rail')) return;
    const wrap = document.createElement('div');
    wrap.id = 'abyss-live-rail';
    wrap.className = 'live-rail-wrap is-compact';
    wrap.innerHTML = `
      <div class="live-drawer" id="abyss-trace-drawer" hidden>
        <div class="live-drawer-head">
          <strong>Trạng thái &amp; Chỉ đạo nhanh</strong>
          <div class="pf-toolbar">
            <button type="button" id="drawer-refresh">Làm mới</button>
            <button type="button" id="drawer-close">Thu gọn (Ctrl+J)</button>
          </div>
        </div>
        <div class="live-drawer-grid">
          <div id="drawer-spans" class="drawer-col"><p class="sub">Đang đọc telemetry…</p></div>
          <div id="drawer-events" class="drawer-col"><p class="sub">Đang đọc sự kiện Fleet…</p></div>
        </div>
        <form id="drawer-quick-steer" class="drawer-steer-bar">
          <input id="ds-ch" placeholder="Kênh (vd: robolox)" required>
          <input id="ds-ep" placeholder="Tập (vd: RB013)" required>
          <input id="ds-msg" placeholder="Chỉ đạo nhanh 1 dòng bơm vào lượt Codex tiếp theo…" required>
          <button type="submit" class="btn-primary">Gửi chỉ đạo</button>
        </form>
      </div>
      <div class="live-status-bar" id="abyss-status-bar" role="region" aria-label="Thanh trạng thái trực tiếp">
        <button type="button" class="rail-pill" id="rail-toggle-drawer" aria-expanded="false" title="Mở / thu gọn Trace &amp; trạng thái máy (Ctrl+J)"><span class="rail-dot"></span> <b>Trace</b> <kbd>Ctrl+J</kbd></button>
        <div class="rail-details-strip" id="rail-details-strip">
          <span class="rail-sep">·</span>
          <span class="rail-metric">GPU: <b id="rail-gpu">—</b></span>
          <span class="rail-sep">·</span>
          <span class="rail-metric">Pool: <b id="rail-pool">0</b></span>
          <span class="rail-sep">·</span>
          <span class="rail-metric">Jobs: <b id="rail-jobs-count">0</b></span>
          <span class="rail-sep">·</span>
          <a class="rail-link" href="#inbox">Chờ duyệt: <b id="rail-pending-count">0</b></a>
          <span class="rail-spacer"></span>
          <span class="rail-hint"><kbd>Ctrl+K</kbd> Bảng lệnh</span>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
    document.body.classList.add('has-live-rail');

    const toggle = () => {
      drawerOpen = !drawerOpen;
      const d = document.getElementById('abyss-trace-drawer');
      if (d) d.hidden = !drawerOpen;
      wrap.classList.toggle('is-compact', !drawerOpen);
      document.getElementById('rail-toggle-drawer')?.setAttribute('aria-expanded', String(drawerOpen));
      if (drawerOpen) refreshDrawer();
    };
    document.getElementById('rail-toggle-drawer')?.addEventListener('click', toggle);
    document.getElementById('drawer-close')?.addEventListener('click', toggle);
    document.getElementById('drawer-refresh')?.addEventListener('click', refreshDrawer);
    document.getElementById('drawer-quick-steer')?.addEventListener('submit', async e => {
      e.preventDefault();
      const ch = document.getElementById('ds-ch').value.trim();
      const ep = document.getElementById('ds-ep').value.trim();
      const msg = document.getElementById('ds-msg').value.trim();
      if (!ch || !ep || !msg) return;
      try {
        const r = await fetch('/api/daemon/steering', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
          body: JSON.stringify({channel: ch, episode: ep, message: msg}),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        document.getElementById('ds-msg').value = '';
        showToast(`Đã xếp Steering nhanh cho ${ch}/${ep}.`, 'ok');
        refreshDrawer();
      } catch (err) { showToast(err.message, 'error'); }
    });
    return toggle;
  }

  async function refreshDrawer() {
    try {
      const [fl, dm] = await Promise.all([
        fetch('/api/fleet/overview', {cache: 'no-store'}).then(r => r.ok ? r.json() : null),
        fetch('/api/daemon/overview', {cache: 'no-store'}).then(r => r.ok ? r.json() : null),
      ]);
      const selfNode = (fl?.nodes || []).find(n => n.node_id === fl?.self?.node_id) || (fl?.nodes || [])[0];
      const gpuEl = document.getElementById('rail-gpu');
      if (gpuEl && selfNode?.gpu) {
        gpuEl.textContent = `${selfNode.gpu.temp_c ?? '—'}°C · ${selfNode.gpu.vram_used_mb ?? 0}MB`;
      }
      const poolEl = document.getElementById('rail-pool');
      if (poolEl) poolEl.textContent = String(dm?.thread_pool?.active_threads ?? 0);

      if (!drawerOpen) return;
      const spansEl = document.getElementById('drawer-spans');
      const eventsEl = document.getElementById('drawer-events');
      if (spansEl && dm) {
        const t = dm.telemetry || {};
        spansEl.innerHTML = `<div class="drawer-kv">
          <span>OTel Spans: <b>${t.total_spans ?? 0}</b> (lỗi: ${t.error_spans ?? 0})</span>
          <span>p50: <b>${t.p50_ms ?? '—'} ms</b> · p95: <b>${t.p95_ms ?? '—'} ms</b></span>
          <span>Warm Codex Threads: <b>${dm.thread_pool?.active_threads ?? 0}</b></span>
          <span>Scene CAS Cached: <b>${dm.scene_dag?.cached_actions ?? 0}</b></span>
        </div>`;
      }
      if (eventsEl && fl) {
        const evs = (fl.events || []).slice(0, 8);
        eventsEl.innerHTML = evs.length
          ? evs.map(ev => `<div class="drawer-ev"><code>${esc(ev.kind)}</code> <span>${esc(ev.channel_slug || ev.node_id || ev.actor)}</span> <small>${ev.at ? new Date(ev.at).toLocaleTimeString('vi-VN') : ''}</small></div>`).join('')
          : '<p class="sub">Chưa có sự kiện Fleet.</p>';
      }
      const dsCh = document.getElementById('ds-ch');
      if (dsCh && !dsCh.value && getChannel?.()) dsCh.value = getChannel();
    } catch {}
  }

  const toggleDrawer = mountBottomDrawer();
  onStudioEvent(['fleet', 'daemon'], () => {
    refreshDrawer();
    if (!document.getElementById('fleet')?.hidden) refreshFleetObservability();
  });
  refreshDrawer();

  return {refreshFleetObservability, refreshSceneDag, refreshDrawer, toggleDrawer};
}
