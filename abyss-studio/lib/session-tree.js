/* Branching JSONL Session Tree with O(1) append tip-cache, Frame-Anchored Steering,
 * JetBrains M=6 Observation Masking (arXiv:2508.21433) and Disk-Reconciled Compaction. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {data} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';

export const EVENT_KINDS = Object.freeze({
  TURN_START: 'TurnStartEvent',
  TURN_COMPLETE: 'TurnCompleteEvent',
  TOOL_CALL: 'ToolCallEvent',
  AGENT_ERROR: 'AgentErrorEvent',               // Recoverable logic/QA error -> feed back to Codex
  CONVERSATION_ERROR: 'ConversationErrorEvent', // Fatal infra error (Muse 502 / NVENC / OAuth) -> halt & alert HITL
  STEERING_INJECTED: 'SteeringInjectedEvent',
  GATE_PAUSED: 'GatePausedEvent',
  GATE_RESOLVED: 'GateResolvedEvent',
  BRANCH_CREATED: 'BranchCreatedEvent',
});

export function createSessionTreeStore({rootDir = path.join(data, 'session-trees')} = {}) {
  // O(1) per-branch tip cache: key `${channel}:${episode}` -> Map<branch, lastUuid>
  const tipCache = new Map();

  function treeFile(channel, episode) {
    if (!/^[a-z0-9-]+$/.test(channel || '') || !/^[A-Z0-9_-]{2,32}$/.test(episode || '')) {
      throw Object.assign(new Error('Mã kênh hoặc mã tập không hợp lệ.'), {status: 400});
    }
    return path.join(rootDir, `${channel}-${episode}.jsonl`);
  }

  function steeringFile(channel, episode) {
    return path.join(rootDir, `${channel}-${episode}.steering.json`);
  }

  function readNodes(channel, episode) {
    const file = treeFile(channel, episode);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        try { return JSON.parse(line); } catch { return null; }
      })
      .filter(Boolean);
  }

  function getBranchTips(channel, episode) {
    const key = `${channel}:${episode}`;
    if (tipCache.has(key)) return tipCache.get(key);
    const tips = new Map();
    for (const n of readNodes(channel, episode)) {
      if (n.branch && n.uuid) tips.set(n.branch, n.uuid);
    }
    tipCache.set(key, tips);
    return tips;
  }

  function append(channel, episode, {kind, parentUuid = null, branch = 'main', itemId = null, payload = {}}) {
    const file = treeFile(channel, episode);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const tips = getBranchTips(channel, episode);
    const resolvedParent = parentUuid ?? (tips.get(branch) || null);
    const node = {
      uuid: randomUUID(),
      parent_uuid: resolvedParent,
      branch,
      item_id: itemId,
      kind,
      at: new Date().toISOString(),
      payload,
    };
    fs.appendFileSync(file, JSON.stringify(node) + '\n', 'utf8');
    tips.set(branch, node.uuid);
    return node;
  }

  function forkBranch(channel, episode, {fromUuid, newBranch, reason = ''}) {
    if (!/^[a-z0-9._-]+$/i.test(newBranch || '')) {
      throw Object.assign(new Error('Tên nhánh phiên không hợp lệ.'), {status: 400});
    }
    const existing = readNodes(channel, episode);
    const anchor = existing.find(n => n.uuid === fromUuid);
    if (!anchor) throw Object.assign(new Error('Không tìm thấy mốc phiên để rẽ nhánh.'), {status: 404});
    return append(channel, episode, {
      kind: EVENT_KINDS.BRANCH_CREATED,
      parentUuid: anchor.uuid,
      branch: newBranch,
      payload: {forked_from: anchor.uuid, source_branch: anchor.branch, reason},
    });
  }

  function getLineage(channel, episode, leafUuid) {
    const nodes = readNodes(channel, episode);
    const byId = new Map(nodes.map(n => [n.uuid, n]));
    const chain = [];
    let cursor = byId.get(leafUuid);
    while (cursor) {
      chain.push(cursor);
      cursor = cursor.parent_uuid ? byId.get(cursor.parent_uuid) : null;
    }
    return chain.reverse();
  }

  function enqueueSteering(channel, episode, {
    message,
    author = 'owner',
    branch = 'main',
    tc_in = null,
    tc_out = null,
    anchor_xy = null,
    frame_ref = null,
  }) {
    const text = String(message || '').trim();
    if (!text) throw Object.assign(new Error('Nội dung chỉ đạo không được trống.'), {status: 400});
    const file = steeringFile(channel, episode);
    let queue = [];
    try { queue = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const entry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      author,
      branch,
      message: text,
      ...(tc_in ? {tc_in: String(tc_in).slice(0, 32)} : {}),
      ...(tc_out ? {tc_out: String(tc_out).slice(0, 32)} : {}),
      ...(anchor_xy && typeof anchor_xy === 'object' ? {anchor_xy: {x: Number(anchor_xy.x), y: Number(anchor_xy.y)}} : {}),
      ...(frame_ref ? {frame_ref: String(frame_ref).slice(0, 260)} : {}),
    };
    queue.push(entry);
    atomicWriteJSON(file, queue);
    return entry;
  }

  function peekSteering(channel, episode) {
    const file = steeringFile(channel, episode);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  }

  function drainSteering(channel, episode, branch = 'main') {
    const file = steeringFile(channel, episode);
    const queue = peekSteering(channel, episode);
    if (!queue.length) return [];
    const taken = queue.filter(q => !q.branch || q.branch === branch);
    const remaining = queue.filter(q => q.branch && q.branch !== branch);
    atomicWriteJSON(file, remaining);
    for (const item of taken) {
      append(channel, episode, {
        kind: EVENT_KINDS.STEERING_INJECTED,
        branch,
        payload: {
          steering_id: item.id,
          author: item.author,
          message: item.message,
          ...(item.tc_in ? {tc_in: item.tc_in} : {}),
          ...(item.tc_out ? {tc_out: item.tc_out} : {}),
          ...(item.anchor_xy ? {anchor_xy: item.anchor_xy} : {}),
          ...(item.frame_ref ? {frame_ref: item.frame_ref} : {}),
        },
      });
    }
    return taken;
  }

  /* JetBrains NeurIPS 2025 Observation Masking (arXiv:2508.21433):
   * Keep the last M=6 ToolCallEvents verbatim; mask older tool outputs into 1-line placeholders. */
  function buildMaskedHistory(channel, episode, {branch = 'main', keepLast = 6} = {}) {
    const nodes = readNodes(channel, episode).filter(n => !branch || n.branch === branch);
    const toolIndices = [];
    nodes.forEach((n, idx) => {
      if (n.kind === EVENT_KINDS.TOOL_CALL) toolIndices.push(idx);
    });
    const keepSet = new Set(toolIndices.slice(-Math.max(1, keepLast)));
    let maskedCount = 0;
    const masked = nodes.map((n, idx) => {
      if (n.kind !== EVENT_KINDS.TOOL_CALL || keepSet.has(idx)) return n;
      maskedCount++;
      const toolName = n.payload?.tool || n.payload?.name || 'tool';
      return {
        ...n,
        payload: {masked: true, tool: toolName, note: `[omitted older tool output; uuid=${n.uuid}]`},
      };
    });
    return {total: nodes.length, masked_count: maskedCount, kept_tools: keepSet.size, events: masked};
  }

  /* Disk-Reconciled Compaction anchored on live checklist SHA-256 + recent steering/errors. */
  function buildDiskAnchoredSummary(channel, episode, {checklist = null, gitStatus = ''} = {}) {
    const nodes = readNodes(channel, episode);
    const passed = (checklist?.items || []).filter(i => i.status === 'passed').map(i => i.id);
    const pending = (checklist?.items || []).filter(i => i.status !== 'passed').map(i => `${i.id}(${i.status})`);
    const checklistSha = checklist
      ? createHash('sha256').update(JSON.stringify(checklist)).digest('hex').slice(0, 16)
      : null;
    const recentErrors = nodes
      .filter(n => n.kind === EVENT_KINDS.AGENT_ERROR || n.kind === EVENT_KINDS.CONVERSATION_ERROR)
      .slice(-3)
      .map(n => `${n.kind}[${n.item_id || '?'}]: ${String(n.payload?.error || '').slice(0, 160)}`);
    return {
      channel,
      episode,
      total_events: nodes.length,
      checklist_sha16: checklistSha,
      passed_items: passed,
      remaining_items: pending,
      recent_errors: recentErrors,
      git_status_digest: String(gitStatus || '').trim().slice(0, 400),
      compacted_at: new Date().toISOString(),
    };
  }

  return {
    treeFile,
    readNodes,
    append,
    forkBranch,
    getLineage,
    enqueueSteering,
    peekSteering,
    drainSteering,
    buildMaskedHistory,
    buildDiskAnchoredSummary,
  };
}

export const sessionTrees = createSessionTreeStore();
