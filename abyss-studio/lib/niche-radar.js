/* Daily Key & Outlier Radar Node bridge + 1-click "Launch Episode from Key" orchestration. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot, dataRoot, data, production} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {loadChannelWorkflow} from './workflow-spec.js';
import {checklistStore} from './episode-checklist.js';
import {channelBoard} from './channel-board.js';
import {studioBus} from './event-bus.js';

const execFileAsync = promisify(execFile);
const radarScript = path.join(codeRoot, 'scripts/daily_niche_radar.py');
const evidenceScript = path.join(codeRoot, 'scripts/radar_evidence.py');

function readJSON(fp, fallback = null) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}

const DEFAULT_SEEDS = {
  'abyss-fieldnotes': ['deep sea creature', 'mariana trench discovery', 'humboldt squid', 'whale fall ecosystem', 'hydrothermal vent', 'bioluminescent deep sea fish'],
  'weather-casebook': ['worst hurricane in us history', 'blizzard of 1977', 'forgotten tornado outbreak', 'superstorm documentary', 'derecho storm'],
  'second-bell': ['short thriller film twist', 'one room mystery short film', 'quiet suspense short story', 'psychological short film ending'],
  'pip-and-plunk': ['satisfying physics simulation', 'bouncing ball multiplies', 'ball escaping circle simulation', 'marble race physics'],
  'robolox': ['roblox short film story', 'roblox mystery animation', 'phim ngan roblox cam dong', 'roblox cinematic story', 'truyen ngan roblox bi an'],
  'drama-action': ['action short film twist ending', 'intense thriller short film 10 minutes', 'undercover betrayal short film', 'heist escape short movie', 'revenge action mini drama'],
  '_new-niches': ['aviation black box mystery', 'engineering disaster explained', 'microscopic world documentary', 'shipwreck mystery deep ocean', 'space anomaly documentary'],
};

export function createNicheRadar({
  baseDataRoot = dataRoot,
  baseData = data,
  baseProduction = production,
  checklists = checklistStore,
  board = channelBoard,
  fleetHub = null,
} = {}) {
  const radarDir = path.join(baseData, 'radar');
  const latestFile = path.join(radarDir, 'latest.json');
  const profilesFile = path.join(radarDir, 'profiles.json');
  const launchedFile = path.join(radarDir, 'launched-keys.json');

  function getProfiles() {
    const saved = readJSON(profilesFile, {}) || {};
    const out = {};
    for (const [slug, seeds] of Object.entries(DEFAULT_SEEDS)) {
      out[slug] = {seeds, ...(saved[slug] || {})};
    }
    for (const [slug, cfg] of Object.entries(saved)) {
      if (!out[slug]) out[slug] = cfg;
    }
    return out;
  }

  function saveChannelSeeds(channel, seeds, rssChannels = null) {
    if (!/^[_a-z0-9-]+$/.test(channel || '')) {
      throw Object.assign(new Error('Mã kênh radar không hợp lệ.'), {status: 400});
    }
    const cleanSeeds = (Array.isArray(seeds) ? seeds : String(seeds || '').split(/[,\n]+/))
      .map(s => String(s || '').trim())
      .filter(Boolean)
      .slice(0, 20);
    if (!cleanSeeds.length) throw Object.assign(new Error('Cần ít nhất 1 từ khóa hạt giống.'), {status: 400});
    const saved = readJSON(profilesFile, {}) || {};
    const prev = saved[channel] || {};
    const next = {...prev, seeds: cleanSeeds, updated_at: new Date().toISOString()};
    if (Array.isArray(rssChannels)) {
      next.rss_channels = rssChannels.map(s => String(s || '').trim()).filter(s => /^UC[\w-]{22}$/.test(s)).slice(0, 12);
    }
    saved[channel] = next;
    atomicWriteJSON(profilesFile, saved);
    try { studioBus.emit('radar.changed', {channel, reason: 'seeds_updated'}); } catch {}
    return {ok: true, channel, profile: next};
  }

  function getLatest(channel = null) {
    const doc = readJSON(latestFile, null);
    const profiles = getProfiles();
    const launched = readJSON(launchedFile, {items: []}) || {items: []};
    const launchedMap = new Map();
    for (const x of (launched.items || [])) {
      const k = `${x.channel}:${x.key_id}`;
      if (!launchedMap.has(k)) launchedMap.set(k, x);
    }
    if (!doc) {
      return {
        has_data: false,
        day: null,
        generated_at: null,
        channels: {},
        profiles,
        launched: launched.items || [],
      };
    }
    const annotate = (slug, block) => ({
      ...block,
      keys: (block.keys || []).map(k => {
        const hit = launchedMap.get(`${slug}:${k.key_id}`);
        return {
          ...k,
          launched: Boolean(hit),
          launched_episode: hit?.episode || null,
          approval_id: hit?.approval_id || null,
        };
      }),
    });
    if (channel && channel !== 'all') {
      const block = doc.channels?.[channel];
      return {
        has_data: Boolean(block),
        day: doc.day,
        generated_at: doc.generated_at,
        channel,
        data: block ? annotate(channel, block) : null,
        profile: profiles[channel] || {seeds: []},
        launched: (launched.items || []).filter(x => x.channel === channel),
      };
    }
    const channels = {};
    for (const [slug, block] of Object.entries(doc.channels || {})) {
      channels[slug] = annotate(slug, block);
    }
    return {
      has_data: true,
      day: doc.day,
      generated_at: doc.generated_at,
      channels,
      profiles,
      launched: launched.items || [],
    };
  }

  async function scan({channel = null, offline = false} = {}) {
    const args = ['-X', 'utf8', radarScript, '--data-root', baseDataRoot];
    if (channel && channel !== 'all') {
      if (!/^[_a-z0-9-]+$/.test(channel)) throw Object.assign(new Error('Mã kênh radar không hợp lệ.'), {status: 400});
      args.push('--channel', channel);
    }
    if (offline) args.push('--offline');
    const {stdout} = await execFileAsync('python', args, {
      windowsHide: true,
      timeout: 60000,
      env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: baseDataRoot},
    });
    const summary = JSON.parse(stdout.trim());
    try { studioBus.emit('radar.changed', {channel: channel || 'all', day: summary.day}); } catch {}
    return {...summary, latest: getLatest(channel)};
  }

  function nextEpisodeCode(channel) {
    const cp = readJSON(path.join(baseProduction, 'channels', channel, 'checkpoint.json'), {}) || {};
    const existing = [cp.episode, ...(cp.queue || []).map(q => q?.episode)].filter(Boolean).map(String);
    const proposalsDir = path.join(baseProduction, 'channels', channel, 'proposals');
    if (fs.existsSync(proposalsDir)) {
      for (const f of fs.readdirSync(proposalsDir)) {
        const m = /^([A-Z]+\d+(?:E\d+)?)-/.exec(f);
        if (m) existing.push(m[1]);
      }
    }
    // Match S03E02 style
    const seasonMatches = existing.map(e => /^S(\d{2})E(\d{2})$/.exec(e)).filter(Boolean);
    if (seasonMatches.length) {
      seasonMatches.sort((a, b) => Number(b[1]) - Number(a[1]) || Number(b[2]) - Number(a[2]));
      const s = seasonMatches[0][1];
      const nextE = String(Number(seasonMatches[0][2]) + 1).padStart(2, '0');
      return `S${s}E${nextE}`;
    }
    // Match WC007 / RB012 / PP12 / SB09 style
    const prefixMatches = existing.map(e => /^([A-Z]{1,3})(\d+)$/.exec(e)).filter(Boolean);
    if (prefixMatches.length) {
      const prefix = prefixMatches[0][1];
      const pad = prefixMatches[0][2].length;
      const maxNum = Math.max(...prefixMatches.map(m => Number(m[2])));
      return `${prefix}${String(maxNum + 1).padStart(pad, '0')}`;
    }
    const fallbackPrefix = channel.slice(0, 2).toUpperCase();
    return `${fallbackPrefix}001`;
  }

  async function getEvidence({keyword, channel = 'abyss-fieldnotes', refresh = false, offline = false} = {}) {
    const clean = String(keyword || '').trim();
    if (!clean) throw Object.assign(new Error('Thiếu từ khóa cần soi bằng chứng.'), {status: 400});
    const args = ['-X', 'utf8', evidenceScript, clean, '--channel', String(channel || 'abyss-fieldnotes')];
    if (refresh) args.push('--refresh');
    if (offline) args.push('--offline');
    const {stdout} = await execFileAsync('python', args, {
      windowsHide: true,
      timeout: 25000,
      env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: baseDataRoot},
    });
    return JSON.parse(stdout.trim());
  }

  function getProposal({channel, episode} = {}) {
    if (!/^[a-z0-9-]+$/.test(channel || '') || !/^[A-Z0-9_-]{2,32}$/i.test(episode || '')) {
      return null;
    }
    const fp = path.join(baseProduction, 'channels', channel, 'proposals', `${episode}-radar-brief.json`);
    return readJSON(fp, null);
  }

  async function launchEpisodeFromKey({
    channel,
    keyword,
    suggested_title,
    hook_angle = '',
    thumbnail_concept = '',
    recommended_archetype = '',
    opportunity_score = 0,
    key_id = '',
    decision_scope = 'single_episode',
    evidence = null,
    createGate1Approval = true,
    requestedBy = 'radar-ui',
  } = {}) {
    if (!/^[a-z0-9-]+$/.test(channel || '')) {
      throw Object.assign(new Error('Chỉ có thể lập tập cho kênh sản xuất cụ thể.'), {status: 400});
    }
    const key = String(keyword || '').trim();
    if (!key) throw Object.assign(new Error('Thiếu từ khóa (keyword) để lập tập.'), {status: 400});

    const wf = loadChannelWorkflow(channel, baseProduction);
    const episode = nextEpisodeCode(channel);
    const title = String(suggested_title || key).trim().slice(0, 140);
    const now = new Date().toISOString();

    // 1. Write structured Radar Episode Proposal JSON (with visual evidence attached if available)
    const proposalsDir = path.join(baseProduction, 'channels', channel, 'proposals');
    fs.mkdirSync(proposalsDir, {recursive: true});
    const proposalPath = path.join(proposalsDir, `${episode}-radar-brief.json`);
    const proposal = {
      schema: 2,
      channel,
      episode,
      title,
      keyword: key,
      key_id: key_id || randomUUID().slice(0, 12),
      opportunity_score,
      decision_scope,
      engine: wf.engine,
      market: wf.market,
      language: wf.language,
      hook_angle,
      thumbnail_concept,
      recommended_archetype,
      evidence: evidence || null,
      created_at: now,
      created_by: requestedBy,
      status: 'gate1_pending',
    };
    atomicWriteJSON(proposalPath, proposal);

    // 2. Initialize Ralph episode_checklist for Symphony Daemon
    const checklist = checklists.init({
      channel,
      episode,
      title,
      engine: wf.engine,
      scenes: ['s01_hook', 's02_core', 's03_climax'],
    });

    // 3. Create Kanban task on channelBoard if channel exists on board
    let boardTaskId = null;
    try {
      const cp = readJSON(path.join(baseProduction, 'channels', channel, 'checkpoint.json'), {}) || {};
      const boardDoc = board.read();
      const chName = (cp.name || '').trim().toLowerCase();
      const matched = (boardDoc.channels || []).find(c => (c.name || '').trim().toLowerCase() === chName);
      if (matched) {
        const taskId = randomUUID();
        board.mutate('task.create', {
          id: taskId,
          channelId: matched.id,
          title: `${episode} · ${title}`,
          stage: 'review',
          priority: opportunity_score >= 75 ? 'high' : 'normal',
          owner: 'Chủ kênh',
          note: `Radar Key (${opportunity_score}/100): "${key}". Hướng: ${decision_scope}. Hook: ${hook_angle}`,
        });
        boardTaskId = taskId;
      }
    } catch {}

    // 4. Create Gate 1 (brief_hook) HITL approval with visual thumbnail preview
    let approval = null;
    if (createGate1Approval && fleetHub) {
      try {
        const scopeLabel = decision_scope === 'new_channel_seed'
          ? 'Hướng: Thử mở Kênh mới / Nhánh mới'
          : decision_scope === 'new_series'
            ? 'Hướng: Mở Series nhiều tập'
            : 'Hướng: Làm 1 tập trên kênh hiện tại';
        const evLine = evidence?.stats?.median_views
          ? ` · Bằng chứng: trung vị ${new Intl.NumberFormat('vi-VN').format(evidence.stats.median_views)} lượt (${evidence.stats.videos_found} video, ${evidence.stats.recent_hot_6m} video hot <6 tháng)`
          : '';
        approval = await fleetHub.createApproval({
          channel,
          episode,
          gate_kind: 'brief_hook',
          title: `[Radar ${opportunity_score}/100] ${title}`,
          summary: `Key: "${key}" · ${scopeLabel}${evLine} · Hook: ${hook_angle.slice(0, 220)} · Bìa: ${recommended_archetype || 'mặc định'}`,
          preview_url: evidence?.top_thumbnail || '',
          requested_by: requestedBy,
        });
      } catch {}
    }

    // 5. Record launched key so UI marks it cleanly
    const launched = readJSON(launchedFile, {items: []}) || {items: []};
    launched.items = [
      {
        channel,
        episode,
        key_id: proposal.key_id,
        keyword: key,
        title,
        opportunity_score,
        decision_scope,
        approval_id: approval?.approval_id || null,
        board_task_id: boardTaskId,
        proposal_path: path.relative(baseDataRoot, proposalPath).replace(/\\/g, '/'),
        launched_at: now,
      },
      ...(launched.items || []).slice(0, 99),
    ];
    atomicWriteJSON(launchedFile, launched);

    try {
      studioBus.emit('radar.changed', {channel, reason: 'episode_launched', episode});
      studioBus.emit('channels.changed', {channel, episode});
      studioBus.emit('daemon.changed', {channel, episode, kind: 'radar_proposal'});
    } catch {}

    return {
      ok: true,
      channel,
      episode,
      title,
      decision_scope,
      proposal_path: path.relative(baseDataRoot, proposalPath).replace(/\\/g, '/'),
      checklist_items: checklist.items.length,
      board_task_id: boardTaskId,
      approval_id: approval?.approval_id || null,
    };
  }

  return {getProfiles, saveChannelSeeds, getLatest, scan, getEvidence, getProposal, launchEpisodeFromKey, nextEpisodeCode};
}
