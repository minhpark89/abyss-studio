import fs from 'node:fs';
import path from 'node:path';
import {production} from './config.js';

const DEFAULT_SPEC = {
  engine: 'doc-2d-3d',
  market: 'US',
  language: 'en-US',
  owner_node_default: 'hub',
  max_concurrency: 1,
  gpu_class: 'nvidia-nvenc',
  max_qa_retries: 3,
  paid_vlm_enabled: false,
  approval_gates: ['brief_hook', 'master'],
  qa_tiers: ['tier0_deterministic', 'tier1_local_cv', 'tier2_codex_repair'],
  codex_flags: ['--disable', 'daemon_auto_start'],
};

function parseScalar(raw) {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map(part => parseScalar(part));
  }
  return s;
}

export function parseWorkflowMarkdown(text, fallbackSlug = '') {
  const content = String(text || '').replace(/^\uFEFF/, '');
  let frontmatter = {};
  let body = content;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (fmMatch) {
    body = fmMatch[2];
    let currentListKey = null;
    for (const rawLine of fmMatch[1].split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '');
      if (!line.trim()) continue;
      const listItem = /^\s*-\s+(.+)$/.exec(line);
      if (listItem && currentListKey) {
        if (!Array.isArray(frontmatter[currentListKey])) frontmatter[currentListKey] = [];
        frontmatter[currentListKey].push(parseScalar(listItem[1]));
        continue;
      }
      const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
      if (!kv) continue;
      const key = kv[1];
      const val = kv[2].trim();
      if (!val) {
        frontmatter[key] = [];
        currentListKey = key;
      } else {
        frontmatter[key] = parseScalar(val);
        currentListKey = null;
      }
    }
  }

  const stages = {};
  let currentStage = 'general';
  const stageLines = {general: []};
  for (const line of body.split(/\r?\n/)) {
    const heading = /^##\s+Stage:\s*([a-z0-9_-]+)\s*$/i.exec(line.trim());
    if (heading) {
      currentStage = heading[1].toLowerCase();
      stageLines[currentStage] = [];
      continue;
    }
    stageLines[currentStage].push(line);
  }
  for (const [k, lines] of Object.entries(stageLines)) {
    const joined = lines.join('\n').trim();
    if (joined) stages[k] = joined;
  }

  const merged = {
    ...DEFAULT_SPEC,
    ...frontmatter,
    channel: String(frontmatter.channel || fallbackSlug || '').trim(),
  };
  merged.max_qa_retries = Math.max(1, Math.min(5, Number(merged.max_qa_retries) || 3));
  merged.max_concurrency = Math.max(1, Math.min(4, Number(merged.max_concurrency) || 1));
  merged.paid_vlm_enabled = Boolean(merged.paid_vlm_enabled);
  merged.stages = stages;
  merged.body = body.trim();
  return merged;
}

export function loadChannelWorkflow(slug, baseProduction = production) {
  if (!/^[a-z0-9-]+$/.test(slug || '')) {
    throw Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400});
  }
  const wfPath = path.join(baseProduction, 'channels', slug, 'WORKFLOW.md');
  if (!fs.existsSync(wfPath)) {
    return {...DEFAULT_SPEC, channel: slug, stages: {}, body: '', source_file: null, exists: false};
  }
  const parsed = parseWorkflowMarkdown(fs.readFileSync(wfPath, 'utf8'), slug);
  return {...parsed, source_file: wfPath, exists: true};
}

export function resolveStageReasoningTier(workflow, item) {
  const stage = String(item?.stage || 'general').toLowerCase();
  const attempts = Number(item?.attempts || 0);
  const custom = workflow?.stage_profiles?.[stage];
  if (custom) {
    if (attempts >= 1 && custom === 'low') return {tier: 'codex_high', effort: 'high', reason: 'escalated_on_retry'};
    return {tier: custom === 'deterministic' ? 'tier0_deterministic' : `codex_${custom}`, effort: custom, reason: 'workflow_stage_profile'};
  }
  if (stage === 'qa_funnel' && attempts === 0) return {tier: 'tier0_deterministic', effort: 'low', reason: 'deterministic_first'};
  if (stage === 'scene_render' || attempts >= 1) return {tier: 'codex_high', effort: 'high', reason: attempts >= 1 ? 'retry_escalation' : '3d_scene_complexity'};
  return {tier: 'codex_low', effort: 'low', reason: 'routine_stage'};
}

export function listChannelWorkflows(baseProduction = production) {
  const channelsDir = path.join(baseProduction, 'channels');
  if (!fs.existsSync(channelsDir)) return [];
  return fs.readdirSync(channelsDir, {withFileTypes: true})
    .filter(e => e.isDirectory() && fs.existsSync(path.join(channelsDir, e.name, 'checkpoint.json')))
    .map(e => loadChannelWorkflow(e.name, baseProduction))
    .sort((a, b) => a.channel.localeCompare(b.channel));
}
