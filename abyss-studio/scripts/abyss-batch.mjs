/* Local Code-Mode Batch SDK for Codex CLI:
 * Collapses 5+ Control Room / Fleet / Radar / Daemon lookups into 1 compact JSON digest (<20 lines).
 * Usage: node abyss-studio/scripts/abyss-batch.mjs [--channel robolox] [--hub http://127.0.0.1:4320] */
const args = process.argv.slice(2);
const getArg = (flag, fallback = '') => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const hub = getArg('--hub', process.env.ABYSS_HUB_URL || 'http://127.0.0.1:4320').replace(/\/+$/, '');
const channel = getArg('--channel', process.env.ABYSS_BACKGROUND_CHANNEL || '');
const headers = process.env.ABYSS_FLEET_TOKEN ? {Authorization: 'Bearer ' + process.env.ABYSS_FLEET_TOKEN} : {};

async function fetchJSON(p) {
  try {
    const r = await fetch(hub + p, {headers, signal: AbortSignal.timeout(8000)});
    if (!r.ok) return {error: `HTTP ${r.status}`};
    return await r.json();
  } catch (err) {
    return {error: err.message};
  }
}

const [portfolio, fleet, daemon, radar] = await Promise.all([
  fetchJSON('/api/autopilot/portfolio'),
  fetchJSON('/api/fleet/overview'),
  fetchJSON('/api/daemon/overview'),
  fetchJSON('/api/radar/latest?channel=' + encodeURIComponent(channel || 'all')),
]);

const digest = {
  at: new Date().toISOString(),
  hub,
  nodes_online: (fleet.nodes || []).filter(n => n.online).map(n => ({
    id: n.node_id,
    role: n.role,
    gpu_temp_c: n.gpu?.temp_c ?? null,
    vram_free_mb: n.gpu?.vram_free_mb ?? null,
    disk_free_gb: n.disk_free_gb ?? null,
    drain: n.drain_requested,
  })),
  pending_approvals: (fleet.approvals || []).filter(a => a.status === 'pending').map(a => ({
    id: a.approval_id,
    ch: a.channel_slug,
    ep: a.episode,
    gate: a.gate_kind,
    title: a.title,
  })),
  channels: (portfolio.channels || [])
    .filter(c => !channel || c.slug === channel)
    .map(c => ({
      slug: c.slug,
      ep: c.episode,
      mode: c.mode,
      owner: c.owner_node,
      pending_opts: c.pending_optimizations,
      top_key: c.top_key ? `${c.top_key.keyword} (${c.top_key.score})` : null,
      priority: c.priority_action,
    })),
  daemon: {
    checklists: (daemon.checklists || []).length,
    cached_scenes: daemon.scene_dag?.cached_actions ?? 0,
    spans: daemon.telemetry?.total_spans ?? 0,
  },
  radar_day: radar.day || null,
};

process.stdout.write(JSON.stringify(digest, null, 2) + '\n');
