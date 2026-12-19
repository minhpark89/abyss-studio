import fs from 'node:fs';
import path from 'node:path';
import {data} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';

const DEFAULT_MAX_ATTEMPTS = 3;

export function createChecklistStore({rootDir = path.join(data, 'checklists')} = {}) {
  function fileFor(channel, episode) {
    if (!/^[a-z0-9-]+$/.test(channel || '') || !/^[A-Z0-9_-]{2,32}$/.test(episode || '')) {
      throw Object.assign(new Error('Mã kênh hoặc mã tập không hợp lệ.'), {status: 400});
    }
    return path.join(rootDir, channel, `${episode}.json`);
  }

  function read(channel, episode) {
    const file = fileFor(channel, episode);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  function list(channel = null) {
    if (!fs.existsSync(rootDir)) return [];
    const channels = channel ? [channel] : fs.readdirSync(rootDir, {withFileTypes: true}).filter(d => d.isDirectory()).map(d => d.name);
    const out = [];
    for (const ch of channels) {
      const dir = path.join(rootDir, ch);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
        try {
          out.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
        } catch {}
      }
    }
    return out.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  function init({channel, episode, title, engine = 'doc-2d-3d', maxQaRetries = DEFAULT_MAX_ATTEMPTS, scenes = []}) {
    const file = fileFor(channel, episode);
    const now = new Date().toISOString();
    const isV2Canvas = engine === 'fieldnotes-25d-canvas' || engine === 'weather-25d-canvas' || engine === 'drama-25d-canvas';
    const isWeather25d = engine === 'weather-25d-canvas';
    const isDrama25d = engine === 'drama-25d-canvas';
    const items = [
      {id: 'brief_hook', stage: 'brief_hook', title: 'Chốt Brief, Hook 30s & Storyboard', kind: 'agent', depends_on: [], status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
    ];
    if (isV2Canvas) {
      items.push({
        id: 'packaging_gate0',
        stage: 'packaging_gate0',
        title: 'Gate 0 · Packaging Lab (5 Tiêu đề <=58ch + 3 Bìa Test & Compare + Script Retention QA)',
        kind: 'agent',
        depends_on: ['brief_hook'],
        status: 'failing',
        attempts: 0,
        max_attempts: maxQaRetries,
        evidence_sha256: null,
        last_error: null,
      });
    }
    items.push(
      {id: 'gate1_brief_approval', stage: 'gate1_brief_approval', title: 'Gate 1 · Chủ kênh duyệt Brief & Hook', kind: 'hitl_gate', gate_kind: 'brief_hook', depends_on: [isV2Canvas ? 'packaging_gate0' : 'brief_hook'], status: 'failing', attempts: 0, max_attempts: 1, approval_id: null, evidence_sha256: null, last_error: null},
      {id: 'script_and_vo', stage: isV2Canvas ? 'media_and_voice' : 'script_and_vo', title: 'Kịch bản hoàn chỉnh, VO & canh mốc từ', kind: 'agent', depends_on: ['gate1_brief_approval'], status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
    );
    if (isV2Canvas) {
      items.push({
        id: 'voice_v2_qa',
        stage: 'media_and_voice',
        title: 'Voice Cảm Xúc v2 & QA (voice_qa >= 85/100, LRA 4.5–6.5 LU, -14.0 LUFS, 0 digital-zero)',
        kind: 'qa_loop',
        depends_on: ['script_and_vo'],
        status: 'failing',
        attempts: 0,
        max_attempts: maxQaRetries,
        evidence_sha256: null,
        last_error: null,
      });
    }
    items.push(
      {id: 'assets_and_takes', stage: isV2Canvas ? 'media_and_voice' : 'assets_and_takes', title: isWeather25d ? 'Tư liệu Copyright Firewall (NOAA/NWS/NIST/USDA/USGS PD) & trần <=6 Muse takes' : (isDrama25d ? 'Tư liệu Copyright Firewall (Neo-Noir 2.5D/PD/CC BY) & trần <=6 Muse hero takes' : (isV2Canvas ? 'Tư liệu Copyright Firewall (PD/CC BY) & Depth-Anything-V2 cache' : 'Tư liệu, take Muse / asset 3D-2D & kiểm biên nhận')), kind: 'agent', depends_on: [isV2Canvas ? 'voice_v2_qa' : 'script_and_vo'], status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
    );
    const renderDeps = ['assets_and_takes'];
    for (const sc of scenes) {
      const scId = `scene_${String(sc.id || sc).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      items.push({
        id: scId,
        stage: 'scene_render',
        title: `Render cảnh ${sc.title || sc.id || sc}`,
        kind: 'agent',
        depends_on: ['assets_and_takes'],
        status: 'failing',
        attempts: 0,
        max_attempts: maxQaRetries,
        evidence_sha256: null,
        last_error: null,
      });
      renderDeps.push(scId);
    }
    items.push(
      {id: 'assemble_dag', stage: 'assemble_dag', title: 'Ghép timeline CAS Action-Cached DAG & xuất MP4', kind: 'agent', depends_on: renderDeps, status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
      {id: 'qa_funnel', stage: 'qa_funnel', title: 'Phễu QA 3 tầng cục bộ & tự sửa (tối đa 3 vòng)', kind: 'qa_loop', depends_on: ['assemble_dag'], status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
      {id: 'gate2_master_approval', stage: 'gate2_master_approval', title: 'Gate 2 · Chủ kênh duyệt Master cuối', kind: 'hitl_gate', gate_kind: 'master', depends_on: ['qa_funnel'], status: 'failing', attempts: 0, max_attempts: 1, approval_id: null, evidence_sha256: null, last_error: null},
      {id: 'posting_handoff', stage: 'posting_handoff', title: 'Đẩy gói đăng CAS SHA-256 & cập nhật checkpoint', kind: 'agent', depends_on: ['gate2_master_approval'], status: 'failing', attempts: 0, max_attempts: maxQaRetries, evidence_sha256: null, last_error: null},
    );

    const doc = {
      schema: 1,
      channel,
      episode,
      title: String(title || episode),
      engine,
      status: 'active',
      created_at: now,
      updated_at: now,
      items,
    };
    atomicWriteJSON(file, doc);
    return doc;
  }

  function nextReadyItem(doc) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const byId = new Map(doc.items.map(i => [i.id, i]));
    for (const item of doc.items) {
      if (item.status !== 'failing') continue;
      const depsOk = (item.depends_on || []).every(dep => byId.get(dep)?.status === 'passed');
      if (depsOk) return item;
    }
    return null;
  }

  function updateItem(channel, episode, itemId, patch) {
    const doc = read(channel, episode);
    if (!doc) throw Object.assign(new Error(`Chưa khởi tạo checklist cho ${channel}/${episode}.`), {status: 404});
    const item = doc.items.find(i => i.id === itemId);
    if (!item) throw Object.assign(new Error(`Không tìm thấy hạng mục ${itemId}.`), {status: 404});
    Object.assign(item, patch, {updated_at: new Date().toISOString()});
    doc.updated_at = new Date().toISOString();
    if (doc.items.every(i => i.status === 'passed')) doc.status = 'completed';
    else if (doc.items.some(i => i.status === 'escalated')) doc.status = 'escalated';
    else if (doc.items.some(i => i.status === 'waiting_hitl')) doc.status = 'waiting_hitl';
    else doc.status = 'active';
    atomicWriteJSON(fileFor(channel, episode), doc);
    return {doc, item};
  }

  function recordAttempt(channel, episode, itemId, {passed = false, evidenceSha256 = null, error = null, isInfraError = false} = {}) {
    const doc = read(channel, episode);
    if (!doc) throw Object.assign(new Error(`Chưa khởi tạo checklist cho ${channel}/${episode}.`), {status: 404});
    const item = doc.items.find(i => i.id === itemId);
    if (!item) throw Object.assign(new Error(`Không tìm thấy hạng mục ${itemId}.`), {status: 404});

    const attempts = (item.attempts || 0) + 1;
    let status;
    if (passed) {
      status = 'passed';
    } else if (isInfraError || attempts >= (item.max_attempts || DEFAULT_MAX_ATTEMPTS)) {
      status = 'escalated';
    } else {
      status = 'failing';
    }
    return updateItem(channel, episode, itemId, {
      attempts,
      status,
      evidence_sha256: evidenceSha256 || item.evidence_sha256,
      last_error: passed ? null : String(error || 'Check failed'),
    });
  }

  return {rootDir, fileFor, read, list, init, nextReadyItem, updateItem, recordAttempt};
}

export const checklistStore = createChecklistStore();
