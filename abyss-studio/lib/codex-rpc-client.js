import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {codeRoot, dataRoot} from './config.js';

const INFRA_ERROR_RE = /\b(502|503|504|ECONNREFUSED|ETIMEDOUT|NVENC|CUDA|OAuth|invalid_grant|quota|out of memory|ENOSPC|thermal)\b/i;

export function classifyTurnError(message) {
  return INFRA_ERROR_RE.test(String(message || '')) ? 'infra' : 'agent';
}

export function createCodexRpcClient({
  codexBin = process.platform === 'win32' ? 'codex.cmd' : 'codex',
  cwd = codeRoot,
  channel = '',
  extraFlags = ['--disable', 'daemon_auto_start'],
  spawnImpl = spawn,
  onNotification = null,
  onApprovalRequest = null,
  timeoutMs = 180000,
} = {}) {
  let child = null;
  let nextId = 1;
  let initialized = false;
  let activeThreadId = null;
  let notificationHandler = onNotification;
  const pending = new Map();

  function start() {
    if (child) return;
    initialized = false;
    activeThreadId = null;
    const args = ['app-server', '--stdio', ...extraFlags];
    const env = {
      ...process.env,
      ABYSS_CODE_DIR: codeRoot,
      ABYSS_DATA_DIR: dataRoot,
      ...(channel ? {ABYSS_BACKGROUND_CHANNEL: channel} : {}),
    };
    child = spawnImpl(codexBin, args, {
      cwd,
      env,
      windowsHide: true,
      shell: process.platform === 'win32' && /\.cmd$/i.test(codexBin),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderrBuf = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => { stderrBuf = (stderrBuf + chunk).slice(-4096); });

    const rl = createInterface({input: child.stdout, crlfDelay: Infinity});
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      // Server -> client request (e.g. approval request)
      if (msg.id !== undefined && msg.method) {
        Promise.resolve(onApprovalRequest ? onApprovalRequest(msg) : {approved: false, reason: 'Default deny in headless mode'})
          .then(result => {
            child?.stdin?.write(JSON.stringify({jsonrpc: '2.0', id: msg.id, result}) + '\n');
          })
          .catch(err => {
            child?.stdin?.write(JSON.stringify({jsonrpc: '2.0', id: msg.id, error: {code: -32000, message: err.message}}) + '\n');
          });
        return;
      }

      // Response to our request
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(Object.assign(new Error(msg.error.message || 'JSON-RPC error'), {code: msg.error.code, data: msg.error.data}));
        else entry.resolve(msg.result);
        return;
      }

      // Notification (item/started, item/delta, item/completed, turn/completed)
      if (msg.method && notificationHandler) {
        try { notificationHandler(msg); } catch {}
      }
    });

    child.once('error', err => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(Object.assign(new Error('Codex app-server spawn error: ' + err.message), {isInfraError: true}));
      }
      pending.clear();
      initialized = false;
      activeThreadId = null;
    });

    child.once('close', code => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(Object.assign(new Error(`Codex app-server closed (${code}): ${stderrBuf.trim()}`), {isInfraError: true}));
      }
      pending.clear();
      child = null;
      initialized = false;
      activeThreadId = null;
    });
  }

  function request(method, params = {}, reqTimeout = timeoutMs) {
    start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error(`Codex RPC timeout on ${method}`), {isInfraError: true}));
      }, reqTimeout);
      timer.unref?.();
      pending.set(id, {resolve, reject, timer});
      child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    });
  }

  async function ensureThread({metadata = {}, forceNewThread = false} = {}) {
    if (!initialized) {
      await request('initialize', {
        clientInfo: {name: 'abyss-symphony-daemon', version: '2.1.0'},
        capabilities: {approvals: true},
      }, 15000);
      initialized = true;
    }
    if (!activeThreadId || forceNewThread) {
      const thread = await request('thread/start', {cwd, metadata}, 20000);
      activeThreadId = thread?.thread?.id || thread?.threadId || thread?.id;
    }
    return activeThreadId;
  }

  /* Warm turn: reuses persistent app-server + same thread_id across sequential turns
   * so Codex's internal prompt_cache_key (derived from thread_id) maximizes KV-cache hits! */
  async function runWarmTurn({prompt, metadata = {}, reasoningEffort = null, onTurnNotification = null}) {
    const prevHandler = notificationHandler;
    if (onTurnNotification) notificationHandler = onTurnNotification;
    try {
      const threadId = await ensureThread({metadata});
      const turnParams = {
        threadId,
        input: prompt,
        ...(reasoningEffort ? {effort: reasoningEffort} : {}),
      };
      const turn = await request('turn/start', turnParams, timeoutMs);
      return {threadId, turn, reused_thread: true};
    } finally {
      notificationHandler = prevHandler;
    }
  }

  async function runSingleTurn({prompt, metadata = {}}) {
    const threadId = await ensureThread({metadata, forceNewThread: true});
    const turn = await request('turn/start', {threadId, input: prompt}, timeoutMs);
    return {threadId, turn};
  }

  function isAlive() {
    return Boolean(child && child.exitCode === null && !child.killed);
  }

  function close() {
    if (!child) return;
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    child = null;
    initialized = false;
    activeThreadId = null;
  }

  return {
    start,
    request,
    ensureThread,
    runWarmTurn,
    runSingleTurn,
    isAlive,
    get threadId() { return activeThreadId; },
    close,
  };
}

/* Warm Channel/Episode Thread Pool: keeps codex app-server warm across sequential stage turns
 * with bounded idle TTL and automatic teardown on exit. */
export function createCodexThreadPool({
  idleTtlMs = 5 * 60 * 1000,
  maxPoolSize = 4,
  clientFactory = createCodexRpcClient,
} = {}) {
  const pool = new Map(); // key `${channel}:${episode}` -> {client, lastUsedAt, turns, timer}

  function evict(key) {
    const entry = pool.get(key);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    try { entry.client.close(); } catch {}
    pool.delete(key);
  }

  function touch(key, entry) {
    entry.lastUsedAt = Date.now();
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => evict(key), idleTtlMs);
    entry.timer.unref?.();
  }

  function acquire(key, options = {}) {
    const existing = pool.get(key);
    if (existing && existing.client.isAlive()) {
      touch(key, existing);
      return existing;
    }
    if (existing) evict(key);
    if (pool.size >= maxPoolSize) {
      let oldestKey = null, oldestAt = Infinity;
      for (const [k, v] of pool.entries()) {
        if (v.lastUsedAt < oldestAt) { oldestAt = v.lastUsedAt; oldestKey = k; }
      }
      if (oldestKey) evict(oldestKey);
    }
    const client = clientFactory(options);
    const entry = {client, lastUsedAt: Date.now(), turns: 0, timer: null};
    pool.set(key, entry);
    touch(key, entry);
    return entry;
  }

  async function runPooledTurn({channel, episode, cwd, extraFlags, prompt, reasoningEffort = null, onNotification = null}) {
    const key = `${channel || 'studio'}:${episode || 'default'}`;
    const entry = acquire(key, {channel, cwd, extraFlags});
    const res = await entry.client.runWarmTurn({
      prompt,
      metadata: {channel, episode},
      reasoningEffort,
      onTurnNotification: onNotification,
    });
    entry.turns++;
    touch(key, entry);
    return {...res, pool_key: key, pool_turns: entry.turns};
  }

  function stats() {
    return {
      active_threads: pool.size,
      entries: [...pool.entries()].map(([key, v]) => ({
        key,
        thread_id: v.client.threadId,
        turns: v.turns,
        alive: v.client.isAlive(),
      })),
    };
  }

  function closeAll() {
    for (const key of [...pool.keys()]) evict(key);
  }

  process.once('exit', closeAll);
  return {acquire, runPooledTurn, evict, stats, closeAll};
}
