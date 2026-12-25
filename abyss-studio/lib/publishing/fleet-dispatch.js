/* 2-PC Tailscale Fleet Publish Dispatch for Abyss Omni-Post Hub (v1.6.x).
 * Allows Laptop Hub to dispatch publishing tasks to PC 24/7 Hybrid (or any online Fleet node)
 * using existing SQLite-WAL leases + SHA-256 CAS deduplicated binary transfer over Tailscale. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {nodeId, role} from '../config.js';
import {casStore} from '../cas-store.js';
import {fleetHub} from '../fleet-hub.js';
import {getOrCreateFleetToken} from '../fleet-auth.js';

function fail(message, status = 400, code = undefined) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

export function isRemoteTargetNode(assignedNode, localNodeId = nodeId) {
  const target = String(assignedNode || '').trim().toLowerCase();
  if (!target || target === 'local' || target === 'any' || target === 'hybrid') return false;
  return target !== String(localNodeId || '').trim().toLowerCase();
}

export async function listFleetPublishNodes({hub = fleetHub, localNodeId = nodeId, localRole = role} = {}) {
  const nodes = [
    {
      id: 'local',
      label: `Máy hiện tại (${localNodeId})`,
      online: true,
      isLocal: true,
      role: localRole,
      endpointUrl: '',
    },
  ];
  try {
    const ov = await hub.overview({refreshSelf: false});
    for (const n of ov.nodes || []) {
      const nid = String(n.node_id || '').trim().toLowerCase();
      if (!nid) continue;
      const isLocal = nid === String(localNodeId || '').trim().toLowerCase();
      if (isLocal) continue;
      nodes.push({
        id: nid,
        label: nid === 'pc-247-hub'
          ? `PC 24/7 (${n.hostname || nid})`
          : `${n.hostname || nid} (${n.role || 'worker'})`,
        online: Boolean(n.online),
        isLocal: false,
        role: n.role || 'worker',
        endpointUrl: n.endpoint_url || '',
        tailscaleIp: n.tailscale_ip || '',
      });
    }
  } catch {}
  return nodes;
}

export async function sha256FileStream(filePath) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => h.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(h.digest('hex')));
  });
}

export async function ingestFileIntoLocalCas(absPath, {store = casStore} = {}) {
  if (!absPath || !fs.existsSync(absPath)) {
    throw fail('Không tìm thấy tệp media cục bộ để nạp CAS.', 404, 'media_not_found');
  }
  const sha256 = await sha256FileStream(absPath);
  const existing = await store.has(sha256);
  if (!existing.exists) {
    await store.putStream(sha256, fs.createReadStream(absPath));
  }
  const blobPath = store.blobPath(sha256);
  const stat = fs.statSync(blobPath);
  return {
    sha256,
    bytes: stat.size,
    blobPath,
    fileName: path.basename(absPath),
    deduplicated: Boolean(existing.exists),
  };
}

export async function pushCasBlobToRemoteNode(endpointUrl, sha256, localBlobPath, {
  token = getOrCreateFleetToken(),
  fetchFn = fetch,
} = {}) {
  const base = String(endpointUrl || '').replace(/\/+$/, '');
  if (!base) throw fail('Node đích chưa báo địa chỉ Tailscale endpoint.', 502, 'remote_endpoint_missing');

  const authHeader = {Authorization: `Bearer ${token}`};
  const checkRes = await fetchFn(`${base}/api/cas/has-batch`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...authHeader},
    body: JSON.stringify({shas: [sha256]}),
    signal: AbortSignal.timeout(10000),
  });
  if (!checkRes.ok) {
    throw fail(`Node đích từ chối kiểm tra CAS (HTTP ${checkRes.status}).`, 502, 'remote_cas_check_failed');
  }
  const checkDoc = await checkRes.json();
  const missing = Array.isArray(checkDoc.missing) ? checkDoc.missing : [sha256];
  if (!missing.includes(sha256)) {
    return {synced: true, deduplicated: true, sha256, endpointUrl: base};
  }

  const stat = fs.statSync(localBlobPath);
  const putRes = await fetchFn(`${base}/api/cas/${sha256}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stat.size),
      ...authHeader,
    },
    body: fs.createReadStream(localBlobPath),
    duplex: 'half',
    signal: AbortSignal.timeout(300000),
  });
  if (!putRes.ok) {
    throw fail(`Đẩy media CAS sang node đích thất bại (HTTP ${putRes.status}).`, 502, 'remote_cas_put_failed');
  }
  return {synced: true, deduplicated: false, sha256, bytes: stat.size, endpointUrl: base};
}

export function buildRemotePublishJobSpec({
  targetNodeId,
  channel,
  episodeKey,
  destination,
  item,
  master,
  casSha256 = '',
  mediaFileName = '',
  idempotencyKey = '',
} = {}) {
  const cleanTarget = String(targetNodeId || '').trim().toLowerCase();
  if (!cleanTarget || !/^[a-z0-9-]+$/.test(cleanTarget)) {
    throw fail('Mã node Fleet đích không hợp lệ.', 400, 'invalid_target_node');
  }
  const capabilities = ['publish', `node:${cleanTarget}`];
  if (item?.mode === 'chrome_ai' && destination?.chromeProfileId) {
    const normalizedProfile = String(destination.chromeProfileId).trim().toLowerCase();
    if (normalizedProfile) capabilities.push(`chrome-profile:${normalizedProfile}`);
  }
  return {
    channel,
    episode: episodeKey,
    kind: 'publish_destination',
    capabilities,
    priority: 75,
    max_attempts: 2,
    payload: {
      channel,
      episode: episodeKey,
      targetNodeId: cleanTarget,
      idempotencyKey,
      cas_sha256: casSha256,
      media_file_name: mediaFileName || 'video.mp4',
      master,
      destination,
      item: {
        destinationId: destination.id,
        mode: item.mode,
        captionOverride: item.captionOverride || '',
        titleOverride: item.titleOverride || '',
        tagsOverride: item.tagsOverride || '',
        videoState: item.videoState || 'DRAFT',
        scheduledTimeVn: item.scheduledTimeVn || '',
        tiktokMode: item.tiktokMode || 'inbox_draft',
        confirmDirectPublish: item.confirmDirectPublish === true,
      },
    },
  };
}

export async function dispatchRemotePublishJob({
  targetNodeId,
  channel,
  episodeKey,
  destination,
  item,
  master,
  mediaAbsPath = '',
  idempotencyKey = '',
  dryRun = false,
} = {}, deps = {}) {
  const hub = deps.fleetHub || fleetHub;
  const store = deps.casStore || casStore;
  const cleanTarget = String(targetNodeId || '').trim().toLowerCase();

  let targetNode = null;
  const ov = await hub.overview({refreshSelf: false});
  targetNode = (ov.nodes || []).find(n => String(n.node_id || '').trim().toLowerCase() === cleanTarget) || null;

  if (!targetNode && !dryRun) {
    throw fail(`Không tìm thấy node Fleet "${cleanTarget}". Hãy kiểm tra kết nối Tailscale trong mục Đội máy.`, 503, 'remote_node_not_found');
  }
  if (targetNode && !targetNode.online && !dryRun) {
    throw fail(`Node "${cleanTarget}" hiện đang ngoại tuyến. Hãy bật PC 24/7 hoặc đổi đích sang Máy hiện tại.`, 503, 'remote_node_offline');
  }

  let casSha256 = '';
  let mediaFileName = '';
  let casDeduplicated = false;
  if (mediaAbsPath && fs.existsSync(mediaAbsPath)) {
    const ingested = await ingestFileIntoLocalCas(mediaAbsPath, {store});
    casSha256 = ingested.sha256;
    mediaFileName = ingested.fileName;
    if (!dryRun && targetNode?.endpoint_url) {
      const pushed = await pushCasBlobToRemoteNode(targetNode.endpoint_url, casSha256, ingested.blobPath, {
        token: deps.token || getOrCreateFleetToken(),
        fetchFn: deps.fetchFn || fetch,
      });
      casDeduplicated = Boolean(pushed.deduplicated);
    }
  }

  const jobSpec = buildRemotePublishJobSpec({
    targetNodeId: cleanTarget,
    channel,
    episodeKey,
    destination,
    item,
    master,
    casSha256,
    mediaFileName,
    idempotencyKey,
  });

  const enqueued = await hub.enqueueJob(jobSpec);
  const jobId = enqueued?.job?.job_id || '';

  return {
    ok: true,
    remote: true,
    status: 'queued',
    targetNodeId: cleanTarget,
    jobId,
    casSha256,
    casDeduplicated,
    capabilities: jobSpec.capabilities,
    message: `Đã gửi lệnh sang ${cleanTarget} (Job ${jobId}${casSha256 ? (casDeduplicated ? ' · CAS đã có sẵn 0 MB' : ' · đã đồng bộ MP4 qua CAS Tailscale') : ''}).`,
  };
}
