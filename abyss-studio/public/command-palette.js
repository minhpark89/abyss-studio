/* Zero-dep Preact/HTM <dialog> Ctrl+K Command Palette, G+<key> Navigation Chords,
 * and Floating Toast Notification Rail (100% offline via importmap). */
import {h, render} from 'preact';
import {useState, useEffect, useRef} from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

let toastHost = null;
export function showToast(message, tone = 'info') {
  if (!message) return;
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.id = 'abyss-toast-rail';
    toastHost.className = 'toast-rail';
    toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastHost);
  }
  const el = document.createElement('div');
  el.className = `toast-item toast-${tone}`;
  el.textContent = message;
  toastHost.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

function isEditable(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

export function mountCommandPalette({getChannels = () => [], onSelectChannel, onNavigate, onToggleDrawer} = {}) {
  const host = document.createElement('div');
  host.id = 'abyss-palette-host';
  document.body.appendChild(host);

  const postAction = async (url, body, okMsg) => {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'},
        body: JSON.stringify(body || {}),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      showToast(typeof okMsg === 'function' ? okMsg(d) : okMsg, 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  let openApi = () => {};

  function PaletteApp() {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [activeIdx, setActiveIdx] = useState(0);
    const dialogRef = useRef(null);
    const inputRef = useRef(null);

    openApi = () => {
      setQuery('');
      setActiveIdx(0);
      setOpen(true);
    };

    const navItems = [
      {id: 'nav-inbox', group: 'Điều hướng', title: 'Hộp thư Duyệt (Gate 1 · Gate 2 · HITL)', hint: 'G I', run: () => onNavigate?.('inbox')},
      {id: 'nav-review', group: 'Điều hướng', title: 'Phòng duyệt Frame.io (Timecode · Waveform · Steering)', hint: 'G R', run: () => onNavigate?.('review')},
      {id: 'nav-portfolio', group: 'Điều hướng', title: 'Toàn đội 5 kênh & Autopilot', hint: 'G P', run: () => onNavigate?.('portfolio')},
      {id: 'nav-radar', group: 'Điều hướng', title: 'Radar Key & Outlier Hôm Nay (0 USD)', hint: 'G K', run: () => onNavigate?.('radar')},
      {id: 'nav-pipeline', group: 'Điều hướng', title: 'Quy trình riêng, Scene DAG & Tự tối ưu', hint: 'G C', run: () => onNavigate?.('pipeline')},
      {id: 'nav-fleet', group: 'Điều hướng', title: 'Đội máy (Fleet), Sparklines & Gantt Đa PC', hint: 'G F', run: () => onNavigate?.('fleet')},
      {id: 'nav-analytics', group: 'Điều hướng', title: 'Phân tích YouTube & Growth Bandit', hint: 'G A', run: () => onNavigate?.('analytics')},
      {id: 'nav-overview', group: 'Điều hướng', title: 'Tổng quan kênh hiện tại', hint: 'G O', run: () => onNavigate?.('overview')},
      {id: 'nav-kanban', group: 'Điều hướng', title: 'Mở Xưởng sản xuất & Bảng Kanban', hint: 'Board', run: () => { location.href = '/#channels'; }},
    ];

    const channelItems = (getChannels() || []).map(c => ({
      id: 'ch-' + c.id,
      group: 'Chuyển kênh nhanh',
      title: c.title || c.id,
      hint: c.id,
      run: () => onSelectChannel?.(c.id),
    }));

    const actionItems = [
      {id: 'act-radar', group: 'Tác vụ nhanh', title: 'Quét Radar Key 5 kênh + Niche mới (0 USD)', hint: 'Radar', run: () => postAction('/api/radar/scan', {channel: 'all'}, d => `Đã quét xong Radar ngày ${d.day}`)},
      {id: 'act-cycle', group: 'Tác vụ nhanh', title: 'Chạy Chu kỳ Auto hôm nay (Semi-Auto 2 cổng)', hint: 'Auto', run: () => postAction('/api/autopilot/cycle', {}, d => `Xong Chu kỳ Auto (${d.channels_processed} kênh)`)},
      {id: 'act-roblox-ci', group: 'Tác vụ nhanh', title: 'Chạy Roblox Headless CI (CPU <1s)', hint: 'CI', run: async () => {
        const r = await (await fetch('/api/growth/roblox-ci')).json();
        showToast(r.passed ? `Roblox CI ĐẠT (${r.checked_lua} Lua + ${r.checked_json} JSON)` : `Roblox CI lỗi: ${(r.issues || [])[0] || ''}`, r.passed ? 'ok' : 'error');
      }},
      {id: 'act-drawer', group: 'Tác vụ nhanh', title: 'Bật / Tắt Ngăn kéo Agent Trace & Quick Steering', hint: 'Ctrl+J', run: () => onToggleDrawer?.()},
      {id: 'act-pair', group: 'Tác vụ nhanh', title: 'Chép liên kết ghép nối trình duyệt Tailscale', hint: 'Pair', run: async () => {
        try {
          const d = await (await fetch('/api/fleet/pairing-link')).json();
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(d.url);
          showToast('Đã chép link ghép nối Tailscale vào clipboard.', 'ok');
        } catch (err) { showToast(err.message, 'error'); }
      }},
    ];

    const allItems = [...navItems, ...channelItems, ...actionItems];
    const q = query.trim().toLowerCase();
    const filtered = q
      ? allItems.filter(it => (`${it.title} ${it.group} ${it.hint}`).toLowerCase().includes(q))
      : allItems;

    useEffect(() => {
      const dlg = dialogRef.current;
      if (!dlg) return;
      if (open && !dlg.open) {
        dlg.showModal();
        setTimeout(() => inputRef.current?.focus(), 10);
      } else if (!open && dlg.open) {
        dlg.close();
      }
    }, [open]);

    useEffect(() => {
      let gPressedAt = 0;
      const chordMap = {i: 'inbox', r: 'review', p: 'portfolio', k: 'radar', c: 'pipeline', f: 'fleet', a: 'analytics', o: 'overview'};
      const onKey = e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          setOpen(prev => !prev);
          setQuery('');
          setActiveIdx(0);
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
          e.preventDefault();
          onToggleDrawer?.();
          return;
        }
        if (open || isEditable(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === 'g') {
          gPressedAt = Date.now();
          return;
        }
        if (Date.now() - gPressedAt < 900 && chordMap[k]) {
          gPressedAt = 0;
          e.preventDefault();
          onNavigate?.(chordMap[k]);
        }
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener('keydown', onKey);
    }, [open]);

    const runItem = item => {
      setOpen(false);
      if (item?.run) item.run();
    };

    const onInputKeyDown = e => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx(i => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[activeIdx]) {
        e.preventDefault();
        runItem(filtered[activeIdx]);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    return html`
      <dialog ref=${dialogRef} id="abyss-cmd-palette" class="cmd-palette" onCancel=${() => setOpen(false)} onClick=${e => { if (e.target === dialogRef.current) setOpen(false); }}>
        <div class="cmd-box">
          <div class="cmd-input-row">
            <span class="cmd-k-badge">⌘/Ctrl+K</span>
            <input
              ref=${inputRef}
              type="search"
              value=${query}
              onInput=${e => { setQuery(e.target.value); setActiveIdx(0); }}
              onKeyDown=${onInputKeyDown}
              placeholder="Nhảy nhanh tới kênh, màn hình hoặc lệnh vận hành…"
              aria-label="Tìm lệnh nhanh"
            />
            <button type="button" class="cmd-close" onClick=${() => setOpen(false)}>Esc</button>
          </div>
          <div class="cmd-results" role="listbox">
            ${filtered.length === 0 ? html`<p class="empty" style="padding:14px">Không tìm thấy lệnh khớp "${query}".</p>` : filtered.map((it, idx) => html`
              <button
                key=${it.id}
                type="button"
                role="option"
                aria-selected=${idx === activeIdx}
                class=${'cmd-item' + (idx === activeIdx ? ' is-active' : '')}
                onMouseEnter=${() => setActiveIdx(idx)}
                onClick=${() => runItem(it)}
              >
                <span class="cmd-group">${it.group}</span>
                <span class="cmd-title">${it.title}</span>
                <kbd class="cmd-hint">${it.hint}</kbd>
              </button>
            `)}
          </div>
          <div class="cmd-footer">
            <span>Phím tắt: <kbd>G I</kbd> Hộp thư · <kbd>G R</kbd> Phòng duyệt · <kbd>G P</kbd> 5 kênh · <kbd>G K</kbd> Radar · <kbd>G F</kbd> Fleet · <kbd>Ctrl+J</kbd> Trace</span>
          </div>
        </div>
      </dialog>
    `;
  }

  render(html`<${PaletteApp} />`, host);

  // Inject quick trigger button into .app-actions header if present
  const actions = document.querySelector('.app-actions');
  if (actions && !document.getElementById('cmd-palette-trigger')) {
    const btn = document.createElement('button');
    btn.id = 'cmd-palette-trigger';
    btn.type = 'button';
    btn.className = 'cmd-trigger-btn';
    btn.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#command-k"></use></svg><span>Tìm nhanh…</span><kbd>Ctrl+K</kbd>';
    btn.onclick = () => openApi();
    actions.prepend(btn);
  }

  return {open: () => openApi()};
}
