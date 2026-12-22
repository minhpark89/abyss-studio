/* Multiplexed SSE delta bus (/api/events) with Last-Event-ID replay and Windows fs.watch triggers. */
import fs from 'node:fs';
import path from 'node:path';
import {data, production} from './config.js';

const MAX_BUFFER = 200;

export function createEventBus() {
  const clients = new Set();
  const buffer = [];
  const watchers = [];
  const timers = new Map();
  let seq = 0;
  let keepalive = null;

  function matches(clientTopics, type) {
    if (!clientTopics || clientTopics.size === 0) return true;
    if (clientTopics.has(type)) return true;
    const prefix = String(type || '').split('.')[0];
    return clientTopics.has(prefix);
  }

  function formatFrame(entry) {
    return `id: ${entry.id}\nevent: ${entry.type}\ndata: ${JSON.stringify(entry.payload)}\n\n`;
  }

  function emit(type, payload = {}) {
    const entry = {
      id: ++seq,
      type: String(type),
      at: new Date().toISOString(),
      payload: {...payload, at: payload?.at || new Date().toISOString()},
    };
    buffer.push(entry);
    if (buffer.length > MAX_BUFFER) buffer.shift();
    if (!clients.size) return entry;
    const frame = formatFrame(entry);
    for (const client of clients) {
      if (client.res.destroyed || client.res.writableEnded) {
        clients.delete(client);
        continue;
      }
      if (!matches(client.topics, entry.type)) continue;
      try {
        client.res.write(frame);
      } catch {
        clients.delete(client);
      }
    }
    return entry;
  }

  function handleSSE(req, res) {
    const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
    const rawTopics = url.searchParams.get('topics') || '';
    const topics = new Set(rawTopics.split(',').map(s => s.trim()).filter(Boolean));
    const lastIdRaw = req.headers['last-event-id'] || url.searchParams.get('lastEventId') || '';
    const lastId = /^\d+$/.test(String(lastIdRaw)) ? Number(lastIdRaw) : 0;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    const client = {res, topics};
    clients.add(client);
    req.once('close', () => clients.delete(client));
    res.once('error', () => clients.delete(client));

    // Replay missed events if client reconnected with Last-Event-ID
    if (lastId > 0) {
      for (const entry of buffer) {
        if (entry.id > lastId && matches(topics, entry.type)) {
          res.write(formatFrame(entry));
        }
      }
    }

    res.write(`id: ${seq}\nevent: connected\ndata: ${JSON.stringify({seq, at: new Date().toISOString(), clients: clients.size})}\n\n`);

    if (!keepalive) {
      keepalive = setInterval(() => {
        if (!clients.size) return;
        for (const c of clients) {
          if (c.res.destroyed || c.res.writableEnded) {
            clients.delete(c);
            continue;
          }
          try { c.res.write(': ping\n\n'); } catch { clients.delete(c); }
        }
      }, 25000);
      keepalive.unref();
    }
  }

  function debouncedEmit(key, type, payloadFactory, delayMs = 250) {
    if (timers.has(key)) clearTimeout(timers.get(key));
    const t = setTimeout(() => {
      timers.delete(key);
      emit(type, typeof payloadFactory === 'function' ? payloadFactory() : payloadFactory);
    }, delayMs);
    t.unref();
    timers.set(key, t);
  }

  function watchTarget(targetPath, {recursive = false, onChange} = {}) {
    if (!fs.existsSync(targetPath)) return;
    try {
      const w = fs.watch(targetPath, {recursive, persistent: false}, (eventType, filename) => {
        try { onChange(eventType, filename ? String(filename) : ''); } catch {}
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch {}
  }

  function startWatchers({channelsDir = path.join(production, 'channels'), dataDir = data} = {}) {
    if (watchers.length) return;
    watchTarget(channelsDir, {
      recursive: true,
      onChange: (_ev, filename) => {
        const clean = filename.replace(/\\/g, '/');
        if (!clean || /(?:checkpoint\.json|WORKFLOW\.md|MEMORY\.md|episode_checklist\.json)$/i.test(clean)) {
          const channel = clean.split('/')[0] || '';
          debouncedEmit('monitor:' + channel, 'monitor.changed', {channel, file: clean});
          debouncedEmit('fleet:cp', 'fleet.changed', {reason: 'checkpoint', channel});
        }
      },
    });
    watchTarget(dataDir, {
      recursive: false,
      onChange: (_ev, filename) => {
        const clean = filename.replace(/\\/g, '/');
        if (clean === 'channel-board.json') {
          debouncedEmit('channels', 'channels.changed', {file: clean});
        } else if (clean === 'channel-registry.json') {
          debouncedEmit('channels:reg', 'channels.changed', {file: clean});
          debouncedEmit('monitor:reg', 'monitor.changed', {file: clean});
          debouncedEmit('autopilot:reg', 'autopilot.changed', {file: clean});
        } else if (clean.startsWith('channel-observations') || clean === 'channel-links.json') {
          debouncedEmit('monitor:obs', 'monitor.changed', {file: clean});
        } else if (clean.startsWith('fieldnotes') || clean.startsWith('youtube')) {
          debouncedEmit('fieldnotes', 'fieldnotes.changed', {file: clean});
          debouncedEmit('youtube', 'youtube.changed', {file: clean});
        }
      },
    });
    const jobsDir = path.join(dataDir, 'studio-api-jobs');
    watchTarget(jobsDir, {
      recursive: false,
      onChange: (_ev, filename) => {
        if (filename && filename.endsWith('.json')) {
          debouncedEmit('muse', 'muse.changed', {file: filename});
        }
      },
    });
    const schedDir = path.join(dataDir, 'scheduler');
    watchTarget(schedDir, {
      recursive: false,
      onChange: (_ev, filename) => {
        if (filename && (filename.endsWith('.json') || filename.endsWith('.lock'))) {
          debouncedEmit('scheduler', 'scheduler.changed', {file: filename});
        }
      },
    });
  }

  function stats() {
    return {clients: clients.size, seq, buffered: buffer.length, watchers: watchers.length};
  }

  function close() {
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    for (const w of watchers) { try { w.close(); } catch {} }
    watchers.length = 0;
    for (const c of clients) { try { c.res.end(); } catch {} }
    clients.clear();
  }

  return {emit, handleSSE, startWatchers, stats, close};
}

export const studioBus = createEventBus();
