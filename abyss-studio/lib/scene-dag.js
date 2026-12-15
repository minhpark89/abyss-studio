import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {data} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {casStore} from './cas-store.js';

export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}';
}

export function computeSceneActionKey(scene, defaults = {}) {
  const inputs = [...(scene.inputs || [])]
    .map(item => ({path: String(item.path || ''), sha256: String(item.sha256 || '').toLowerCase()}))
    .sort((a, b) => a.path.localeCompare(b.path));
  const payload = {
    template: String(scene.template || ''),
    template_git_sha: String(scene.template_git_sha || defaults.template_git_sha || ''),
    renderer_ver: String(scene.renderer_ver || defaults.renderer_ver || '1'),
    fps: Number(scene.fps || defaults.fps || 24),
    resolution: String(scene.resolution || defaults.resolution || '1920x1080'),
    voice_sha256: String(scene.voice_sha256 || '').toLowerCase(),
    props: scene.props || {},
    inputs,
  };
  return createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

export function exportOTIO(dag, cacheEntries = new Map()) {
  const fps = Number(dag.fps || 24);
  const children = (dag.scenes || []).map(scene => {
    const entry = cacheEntries.get(scene.id);
    const durationFrames = Math.max(1, Math.round(Number(scene.duration_s || 1) * fps));
    return {
      OTIO_SCHEMA: 'Clip.1',
      name: String(scene.id),
      media_reference: {
        OTIO_SCHEMA: 'ExternalReference.1',
        target_url: entry?.output_sha256 ? `cas://${entry.output_sha256}` : (scene.output_file || ''),
        metadata: {
          action_key: entry?.action_key || null,
          cached: Boolean(entry?.hit),
          template: scene.template || null,
        },
      },
      source_range: {
        OTIO_SCHEMA: 'TimeRange.1',
        start_time: {OTIO_SCHEMA: 'RationalTime.1', value: 0, rate: fps},
        duration: {OTIO_SCHEMA: 'RationalTime.1', value: durationFrames, rate: fps},
      },
    };
  });
  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: `${dag.channel || 'abyss'}-${dag.episode || 'EP'}`,
    metadata: {
      channel: dag.channel || '',
      episode: dag.episode || '',
      fps,
      resolution: dag.resolution || '1920x1080',
    },
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      children: [{OTIO_SCHEMA: 'Track.1', name: 'V1', kind: 'Video', children}],
    },
  };
}

export function createSceneDagEngine({
  actionCacheDir = path.join(data, 'cas/action-cache'),
  cas = casStore,
} = {}) {
  function acFile(acKey) {
    if (!/^[a-f0-9]{64}$/.test(acKey || '')) throw Object.assign(new Error('Action key không hợp lệ.'), {status: 400});
    return path.join(actionCacheDir, acKey.slice(0, 2), `${acKey}.json`);
  }

  function readActionEntry(acKey) {
    const file = acFile(acKey);
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }

  function recordSceneOutput(acKey, {outputSha256, bytes = 0, durationS = 0, codec = 'h264', sceneId = ''}) {
    if (!/^[a-f0-9]{64}$/.test(outputSha256 || '')) {
      throw Object.assign(new Error('outputSha256 không hợp lệ.'), {status: 400});
    }
    const entry = {
      action_key: acKey,
      output_sha256: outputSha256,
      bytes: Number(bytes) || 0,
      duration_s: Number(durationS) || 0,
      codec: String(codec || 'h264'),
      scene_id: String(sceneId || ''),
      recorded_at: new Date().toISOString(),
    };
    atomicWriteJSON(acFile(acKey), entry);
    return entry;
  }

  async function plan(dag) {
    if (!dag || !Array.isArray(dag.scenes) || !dag.scenes.length) {
      throw Object.assign(new Error('Scene DAG phải có ít nhất 1 cảnh trong scenes[].'), {status: 400});
    }
    const defaults = {
      template_git_sha: dag.template_git_sha || '',
      renderer_ver: dag.renderer_ver || '1',
      fps: dag.fps || 24,
      resolution: dag.resolution || '1920x1080',
    };

    const scenes = [];
    const byScene = new Map();
    let hits = 0;
    let misses = 0;

    for (const scene of dag.scenes) {
      const actionKey = computeSceneActionKey(scene, defaults);
      const cached = readActionEntry(actionKey);
      let blobOk = false;
      if (cached?.output_sha256) {
        const probe = await cas.has(cached.output_sha256);
        blobOk = Boolean(probe.exists);
      }
      const hit = Boolean(cached && blobOk);
      if (hit) hits++;
      else misses++;
      const row = {
        id: scene.id,
        action_key: actionKey,
        status: hit ? 'reuse_cas' : 'render_required',
        hit,
        output_sha256: hit ? cached.output_sha256 : null,
        bytes: hit ? cached.bytes : 0,
        duration_s: Number(scene.duration_s || cached?.duration_s || 0),
      };
      scenes.push(row);
      byScene.set(scene.id, row);
    }

    const total = scenes.length;
    return {
      channel: dag.channel || '',
      episode: dag.episode || '',
      total_scenes: total,
      cache_hits: hits,
      cache_misses: misses,
      hit_rate_pct: Math.round((hits / total) * 1000) / 10,
      incremental_concat_ready: misses === 0,
      scenes,
      otio: exportOTIO(dag, byScene),
    };
  }

  function stats() {
    let entries = 0;
    if (fs.existsSync(actionCacheDir)) {
      for (const sub of fs.readdirSync(actionCacheDir, {withFileTypes: true})) {
        if (!sub.isDirectory()) continue;
        entries += fs.readdirSync(path.join(actionCacheDir, sub.name)).filter(f => f.endsWith('.json')).length;
      }
    }
    return {action_cache_dir: actionCacheDir, cached_actions: entries};
  }

  return {actionCacheDir, computeSceneActionKey, readActionEntry, recordSceneOutput, plan, stats};
}

export const sceneDagEngine = createSceneDagEngine();
