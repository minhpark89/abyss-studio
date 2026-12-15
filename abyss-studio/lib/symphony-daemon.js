import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, production} from './config.js';
import {loadChannelWorkflow, resolveStageReasoningTier} from './workflow-spec.js';
import {checklistStore} from './episode-checklist.js';
import {sessionTrees, EVENT_KINDS} from './session-tree.js';
import {createCodexRpcClient, createCodexThreadPool, classifyTurnError} from './codex-rpc-client.js';
import {telemetry} from './telemetry-tracer.js';

const execFileAsync = promisify(execFile);

export async function createWorktree({repoDir, name, baseRef = 'HEAD'}) {
  if (!/^[a-z0-9._-]+$/i.test(name || '')) throw Object.assign(new Error('Tên worktree không hợp lệ.'), {status: 400});
  const target = path.join(path.dirname(repoDir), '.abyss-worktrees', name);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  await execFileAsync('git', ['-C', repoDir, 'worktree', 'add', '--detach', target, baseRef], {windowsHide: true, timeout: 30000});
  return {worktreePath: target, repoDir, baseRef};
}

export async function removeWorktree({repoDir, worktreePath}) {
  await execFileAsync('git', ['-C', repoDir, 'worktree', 'remove', '--force', worktreePath], {windowsHide: true, timeout: 20000});
  return {removed: true, worktreePath};
}

function loadChannelMemoryDigest(channel, baseProduction = production) {
  try {
    const fp = path.join(baseProduction, 'channels', channel, 'MEMORY.md');
    if (!fs.existsSync(fp)) return '';
    return fs.readFileSync(fp, 'utf8').trim().slice(0, 3200);
  } catch {
    return '';
  }
}

/* PASTE Speculative Read-Only Prefetch (arXiv:2603.18897):
 * Gathers side-effect-free context (active checkpoint slice + radar proposal + checklist progress)
 * so Codex receives ready facts in the volatile tail without wasting turn-1 read calls. */
export function prefetchNextItemContext({channel, episode, checklist, baseProduction = production}) {
  const chDir = path.join(baseProduction, 'channels', channel);
  const lines = [];
  try {
    const cpPath = path.join(chDir, 'checkpoint.json');
    if (fs.existsSync(cpPath)) {
      const cp = JSON.parse(fs.readFileSync(cpPath, 'utf8').replace(/^\uFEFF/, ''));
      lines.push(`Checkpoint hiện hành: ${cp.episode} (${cp.status}) · Việc kế: ${cp.next || '—'}`);
    }
  } catch {}
  try {
    const propPath = path.join(chDir, 'proposals', `${episode}-radar-brief.json`);
    if (fs.existsSync(propPath)) {
      const prop = JSON.parse(fs.readFileSync(propPath, 'utf8'));
      lines.push(`Radar Proposal (${prop.opportunity_score}/100): Key="${prop.keyword}" · Hook: ${prop.hook_angle}`);
    }
  } catch {}
  if (checklist?.items?.length) {
    const passed = checklist.items.filter(i => i.status === 'passed').length;
    lines.push(`Checklist tiến độ: ${passed}/${checklist.items.length} hạng mục đã đạt.`);
  }
  return lines.join('\n');
}

/* KV-Cache optimized prompt layout:
 * [1. STATIC PREFIX: contract + WORKFLOW.md stage guide]
 * [2. EPISODE INVARIANT: channel/episode/title/engine + compact MEMORY.md]
 * [3. VOLATILE TAIL: item.id, attempt, prefetch digest, last_error, steering]
 * Keeping volatile fields strictly at the tail preserves prompt prefix caching across turns. */
export function buildFreshTurnPrompt({workflow, checklist, item, steering = [], memoryDigest = '', prefetchDigest = ''}) {
  const stageGuide = workflow.stages?.[item.stage] || workflow.stages?.general || '';
  const parts = [
    `[ABYSS SYMPHONY · CONTRACT]`,
    `Chỉ hoàn thành đúng 1 hạng mục nguyên tử được giao ở cuối prompt, kiểm chứng thực tế trên sản phẩm/mã thực và xuất bằng chứng SHA-256 trước khi kết thúc lượt.`,
    stageGuide ? `\n[WORKFLOW.md · ${workflow.channel} · ${item.stage}]\n${stageGuide}` : '',
    `\n[EPISODE CONTEXT]`,
    `Kênh: ${workflow.channel} · Tập: ${checklist.episode} (${checklist.title}) · Engine: ${workflow.engine}`,
    memoryDigest ? `\n[MEMORY.md]\n${memoryDigest}` : '',
    `\n[VOLATILE TURN TARGET]`,
    `Hạng mục nguyên tử duy nhất cho lượt này: ${item.id} — ${item.title} (lần thử ${item.attempts + 1}/${item.max_attempts})`,
    prefetchDigest ? `\n[Prefetch cục bộ (chỉ đọc)]\n${prefetchDigest}` : '',
    item.last_error ? `\n[Lỗi cần khắc phục từ lần thử trước]\n${item.last_error}` : '',
    steering.length ? `\n[Chỉ đạo bổ sung từ chủ kênh (Steering)]\n${steering.map(s => {
      const anchor = s.tc_in || s.anchor_xy ? ` [tc=${s.tc_in || ''}${s.tc_out ? '..' + s.tc_out : ''}${s.anchor_xy ? ' @' + JSON.stringify(s.anchor_xy) : ''}]` : '';
      return `- (${s.author})${anchor} ${s.message}`;
    }).join('\n')}` : '',
  ];
  return parts.filter(Boolean).join('\n');
}

export function createSymphonyDaemon({
  checklists = checklistStore,
  trees = sessionTrees,
  fleetHub = null,
  tracer = telemetry,
  baseProduction = production,
  turnExecutor = null,
} = {}) {
  const threadPool = createCodexThreadPool();

  async function defaultTurnExecutor({channel, episode, item, cwd, workflow, prompt, onNotification}) {
    const tier = resolveStageReasoningTier(workflow, item);
    const result = await threadPool.runPooledTurn({
      channel,
      episode,
      cwd,
      extraFlags: workflow.codex_flags || ['--disable', 'daemon_auto_start'],
      prompt,
      reasoningEffort: tier.effort,
      onNotification,
    });
    return {passed: true, result, reasoning_tier: tier, evidenceSha256: result?.turn?.evidence_sha256 || null};
  }

  async function stepEpisode({channel, episode, branch = 'main', dryRun = false} = {}) {
    const workflow = loadChannelWorkflow(channel, baseProduction);
    const checklist = checklists.read(channel, episode);
    if (!checklist) {
      throw Object.assign(new Error(`Chưa có episode_checklist cho ${channel}/${episode}. Khởi tạo trước.`), {status: 404});
    }

    const item = checklists.nextReadyItem(checklist);
    if (!item) {
      return {status: checklist.status, channel, episode, item: null, checklist};
    }

    // Durable HITL gate pause (0 CPU while waiting for Control Room / Telegram owner approval)
    if (item.kind === 'hitl_gate') {
      const span = tracer.startSpan('symphony.hitl_gate', {attributes: {channel, episode, item_id: item.id, gate_kind: item.gate_kind}});
      let approvalId = item.approval_id;
      if (!approvalId && fleetHub) {
        const created = await fleetHub.createApproval({
          channel,
          episode,
          gate_kind: item.gate_kind,
          title: item.title,
          summary: `Symphony Daemon tạm dừng tại ${item.id} chờ chủ kênh duyệt.`,
          requested_by: `symphony:${channel}`,
        });
        approvalId = created.approval_id;
      }
      const {doc} = checklists.updateItem(channel, episode, item.id, {status: 'waiting_hitl', approval_id: approvalId || 'local-gate'});
      trees.append(channel, episode, {
        kind: EVENT_KINDS.GATE_PAUSED,
        branch,
        itemId: item.id,
        payload: {gate_kind: item.gate_kind, approval_id: approvalId},
      });
      span.end({status: 'ok', extra: {approval_id: approvalId || ''}});
      return {status: 'waiting_hitl', channel, episode, item_id: item.id, approval_id: approvalId, checklist: doc};
    }

    const steering = trees.drainSteering(channel, episode, branch);
    const memoryDigest = loadChannelMemoryDigest(channel, baseProduction);
    const prefetchDigest = prefetchNextItemContext({channel, episode, checklist, baseProduction});
    const reasoningTier = resolveStageReasoningTier(workflow, item);
    const prompt = buildFreshTurnPrompt({workflow, checklist, item, steering, memoryDigest, prefetchDigest});
    const span = tracer.startSpan('symphony.turn', {attributes: {channel, episode, item_id: item.id, attempt: item.attempts + 1, reasoning_tier: reasoningTier.tier}});

    const startEvent = trees.append(channel, episode, {
      kind: EVENT_KINDS.TURN_START,
      branch,
      itemId: item.id,
      payload: {attempt: item.attempts + 1, steering_count: steering.length, dry_run: dryRun},
    });

    if (dryRun) {
      span.end({status: 'ok', extra: {dry_run: true}});
      return {status: 'dry_run', channel, episode, item_id: item.id, prompt, steering, turn_uuid: startEvent.uuid};
    }

    const channelDir = path.join(baseProduction, 'channels', channel);
    const cwd = fs.existsSync(channelDir) ? channelDir : codeRoot;
    const executor = turnExecutor || defaultTurnExecutor;

    try {
      const outcome = await executor({
        channel,
        episode,
        item,
        cwd,
        workflow,
        prompt,
        onNotification: msg => {
          if (msg.method === 'item/completed') {
            trees.append(channel, episode, {kind: EVENT_KINDS.TOOL_CALL, branch, itemId: item.id, payload: msg.params || {}});
          }
        },
      });

      const passed = Boolean(outcome?.passed);
      const isInfra = Boolean(outcome?.isInfraError) || (!passed && classifyTurnError(outcome?.error) === 'infra');

      if (!passed) {
        trees.append(channel, episode, {
          kind: isInfra ? EVENT_KINDS.CONVERSATION_ERROR : EVENT_KINDS.AGENT_ERROR,
          branch,
          itemId: item.id,
          payload: {error: String(outcome?.error || 'Turn failed'), infra: isInfra},
        });
      } else {
        trees.append(channel, episode, {
          kind: EVENT_KINDS.TURN_COMPLETE,
          branch,
          itemId: item.id,
          payload: {evidence_sha256: outcome.evidenceSha256 || null},
        });
      }

      const {doc, item: updated} = checklists.recordAttempt(channel, episode, item.id, {
        passed,
        evidenceSha256: outcome?.evidenceSha256 || null,
        error: outcome?.error || null,
        isInfraError: isInfra,
      });

      if (updated.status === 'escalated' && fleetHub) {
        await fleetHub.createApproval({
          channel,
          episode,
          gate_kind: 'pickup',
          title: isInfra ? `Sự cố hạ tầng tại ${item.id}` : `Chạm trần ${updated.max_attempts} vòng tự sửa tại ${item.id}`,
          summary: updated.last_error || 'Cần chủ kênh xem xét.',
          requested_by: `symphony:${channel}`,
        }).catch(() => {});
      }

      span.end({status: passed ? 'ok' : 'error', error: passed ? null : updated.last_error, extra: {item_status: updated.status, infra: isInfra}});
      return {status: updated.status, channel, episode, item: updated, checklist: doc, error_kind: passed ? null : (isInfra ? 'ConversationErrorEvent' : 'AgentErrorEvent')};
    } catch (err) {
      const isInfra = Boolean(err.isInfraError) || classifyTurnError(err.message) === 'infra';
      trees.append(channel, episode, {
        kind: isInfra ? EVENT_KINDS.CONVERSATION_ERROR : EVENT_KINDS.AGENT_ERROR,
        branch,
        itemId: item.id,
        payload: {error: err.message, infra: isInfra},
      });
      const {doc, item: updated} = checklists.recordAttempt(channel, episode, item.id, {
        passed: false,
        error: err.message,
        isInfraError: isInfra,
      });
      span.end({status: 'error', error: err.message, extra: {infra: isInfra}});
      return {status: updated.status, channel, episode, item: updated, checklist: doc, error_kind: isInfra ? 'ConversationErrorEvent' : 'AgentErrorEvent'};
    }
  }

  function resolveGate({channel, episode, itemId, decision, decidedBy = 'owner', note = '', branch = 'main'}) {
    const doc = checklists.read(channel, episode);
    if (!doc) throw Object.assign(new Error('Không tìm thấy checklist.'), {status: 404});
    const gateItem = doc.items.find(i => i.id === itemId && i.kind === 'hitl_gate');
    if (!gateItem) throw Object.assign(new Error('Không tìm thấy cổng HITL tương ứng.'), {status: 404});

    trees.append(channel, episode, {
      kind: EVENT_KINDS.GATE_RESOLVED,
      branch,
      itemId,
      payload: {decision, decided_by: decidedBy, note},
    });

    if (decision === 'approved') {
      return checklists.updateItem(channel, episode, itemId, {status: 'passed', last_error: null});
    }
    // On revised/rejected: inject owner note into Steering queue and re-open upstream dependency for clean fix
    if (note) {
      trees.enqueueSteering(channel, episode, {message: `[${itemId} ${decision}] ${note}`, author: decidedBy, branch});
    }
    const upstreamId = gateItem.depends_on?.[0];
    if (upstreamId) {
      checklists.updateItem(channel, episode, upstreamId, {status: 'failing', attempts: 0, last_error: note || `Owner requested ${decision}`});
    }
    return checklists.updateItem(channel, episode, itemId, {status: 'failing', approval_id: null, last_error: note || decision});
  }

  return {stepEpisode, resolveGate, createWorktree, removeWorktree, threadPoolStats: () => threadPool.stats(), closePool: () => threadPool.closeAll()};
}
