/* Singleton multiplexed SSE client (/api/events) + zero-flicker Idiomorph DOM helper.
 * Replaces 8 independent setInterval pollers with 1 shared EventSource per browser tab. */
let idiomorphPromise = null;
async function getIdiomorph() {
  if (!idiomorphPromise) {
    idiomorphPromise = import('/vendor/idiomorph.esm.js')
      .then(m => m?.Idiomorph || null)
      .catch(() => null);
  }
  return idiomorphPromise;
}

// Kick off preload immediately (local offline vendor, <1ms)
let cachedIdiomorph = null;
getIdiomorph().then(m => { cachedIdiomorph = m; });

const listeners = new Set();
let source = null;
let state = 'connecting';
let lastEventAt = 0;

function notifyState(nextState) {
  state = nextState;
  for (const sub of listeners) {
    if (sub.topics.has('*') || sub.topics.has('sse')) {
      try { sub.handler({type: 'sse.state', state, at: new Date().toISOString()}); } catch {}
    }
  }
}

function dispatch(type, rawData) {
  lastEventAt = Date.now();
  let data = {};
  try { data = rawData ? JSON.parse(rawData) : {}; } catch {}
  const prefix = String(type || '').split('.')[0];
  for (const sub of listeners) {
    if (sub.topics.has('*') || sub.topics.has(type) || sub.topics.has(prefix)) {
      try { sub.handler({type, data}); } catch {}
    }
  }
}

const KNOWN_EVENTS = [
  'connected',
  'fleet.heartbeat', 'fleet.changed', 'fleet.approval',
  'daemon.changed', 'daemon.step', 'daemon.steering',
  'growth.changed',
  'radar.changed', 'autopilot.changed', 'autopilot.cycle',
  'monitor.changed', 'channels.changed', 'muse.changed',
  'fieldnotes.changed', 'youtube.changed', 'runtime.changed',
];

function ensureSource() {
  if (source || typeof EventSource === 'undefined') return;
  try {
    source = new EventSource('/api/events');
    source.onopen = () => notifyState('online');
    source.onerror = () => notifyState('reconnecting');
    for (const ev of KNOWN_EVENTS) {
      source.addEventListener(ev, e => dispatch(ev, e.data));
    }
  } catch {
    notifyState('offline');
  }
}

export function onStudioEvent(topics, handler) {
  const list = Array.isArray(topics) ? topics : [topics];
  const sub = {topics: new Set(list.filter(Boolean)), handler};
  listeners.add(sub);
  ensureSource();
  return () => { listeners.delete(sub); };
}

export function getSseStatus() {
  return {state, lastEventAt, online: state === 'online'};
}

/* Zero-flicker innerHTML morphing via vendored Idiomorph.
 * Preserves focused <select>, <input>, <textarea>, and open <details> state. */
export function morphHTML(container, html) {
  if (!container) return;
  const active = document.activeElement;
  const activeInside = active && container.contains(active);
  if (cachedIdiomorph) {
    cachedIdiomorph.morph(container, html, {
      morphStyle: 'innerHTML',
      callbacks: {
        beforeNodeMorphed(oldNode, newNode) {
          // Never clobber an input/select/textarea the user is actively interacting with
          if (activeInside && oldNode === active && /^(INPUT|SELECT|TEXTAREA)$/.test(oldNode.tagName)) {
            return false;
          }
          // Preserve user-toggled <details open> state
          if (oldNode.tagName === 'DETAILS' && newNode.tagName === 'DETAILS') {
            if (oldNode.open) newNode.setAttribute('open', '');
          }
          return true;
        },
      },
    });
    return;
  }
  // Fallback before module finishes microtask load: avoid wiping if a form control inside has focus
  if (activeInside && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
  container.innerHTML = html;
}

/* In-place <select> option updater: never destroys dropdown focus when options are unchanged. */
export function morphOptions(selectEl, items, selectedValue) {
  if (!selectEl) return;
  const sig = items.map(it => `${it.value}\u0000${it.label}`).join('\u0001');
  if (selectEl.dataset.optionsSig !== sig) {
    selectEl.dataset.optionsSig = sig;
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const opt = document.createElement('option');
      opt.value = it.value;
      opt.textContent = it.label;
      frag.appendChild(opt);
    }
    selectEl.replaceChildren(frag);
  }
  if (selectedValue !== undefined && selectEl.value !== selectedValue) {
    selectEl.value = selectedValue;
  }
}
