#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import {
  WIREPROXY_BIN,
  VPN_DATA_DIR,
  DEFAULT_WG_CONF,
  DEFAULT_HTTP_PORT,
  DEFAULT_INFO_PORT,
  findWireGuardConf,
  isPortListening,
  httpGetJsonViaProxy,
  httpGetJsonDirect,
  evaluateMuseRegion,
  spawnWireproxy,
} from '../lib/muse-vpn.js';

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function cmdStatus() {
  const conf = findWireGuardConf();
  const up = await isPortListening(DEFAULT_HTTP_PORT);
  const result = {
    wireproxy_installed: fs.existsSync(WIREPROXY_BIN),
    wireproxy_bin: WIREPROXY_BIN,
    vpn_dir: VPN_DATA_DIR,
    expected_conf: DEFAULT_WG_CONF,
    detected_conf: conf,
    http_proxy: `http://127.0.0.1:${DEFAULT_HTTP_PORT}`,
    running: up,
  };
  if (up) {
    try {
      const [direct, vpn] = await Promise.all([
        httpGetJsonDirect().catch((e) => ({ error: e.message })),
        httpGetJsonViaProxy(DEFAULT_HTTP_PORT).catch((e) => ({ error: e.message })),
      ]);
      result.windows_direct_ip = direct;
      result.muse_vpn_exit_ip = vpn;
      result.muse_verdict = vpn && !vpn.error ? evaluateMuseRegion(vpn) : { allowed: false, reason: vpn?.error || 'Probe failed' };
    } catch (err) {
      result.probe_error = err.message;
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

async function cmdRun() {
  const conf = findWireGuardConf();
  if (!conf) {
    console.error(`[muse-vpn-bridge] Missing WireGuard .conf in ${VPN_DATA_DIR}`);
    console.error(`[muse-vpn-bridge] Drop your WireGuard .conf at: ${DEFAULT_WG_CONF}`);
    process.exit(1);
  }
  if (await isPortListening(DEFAULT_HTTP_PORT)) {
    console.log(`[muse-vpn-bridge] Already listening on http://127.0.0.1:${DEFAULT_HTTP_PORT}`);
    await cmdStatus();
    return;
  }

  console.log(`[muse-vpn-bridge] Starting userspace wireproxy from ${path.basename(conf)}...`);
  const { child, httpProxyUrl } = spawnWireproxy({ confPath: conf, inheritStdio: false });

  child.stdout?.on('data', (d) => process.stdout.write(`[wireproxy] ${d}`));
  child.stderr?.on('data', (d) => process.stderr.write(`[wireproxy] ${d}`));

  const shutdown = () => {
    try { child.kill(); } catch {}
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  for (let i = 0; i < 20; i += 1) {
    if (child.exitCode !== null) {
      console.error(`[muse-vpn-bridge] wireproxy exited prematurely with code ${child.exitCode}`);
      process.exit(1);
    }
    if (await isPortListening(DEFAULT_HTTP_PORT)) break;
    await sleep(300);
  }

  const [direct, vpn] = await Promise.all([
    httpGetJsonDirect().catch((e) => ({ error: e.message })),
    httpGetJsonViaProxy(DEFAULT_HTTP_PORT).catch((e) => ({ error: e.message })),
  ]);
  const verdict = vpn && !vpn.error ? evaluateMuseRegion(vpn) : { allowed: false, reason: vpn?.error || 'Tunnel unreachable' };
  console.log(JSON.stringify({
    status: verdict.allowed ? 'ready' : 'blocked_region',
    http_proxy: httpProxyUrl,
    info_url: `http://127.0.0.1:${DEFAULT_INFO_PORT}`,
    windows_direct: direct.query ? `${direct.query} (${direct.countryCode})` : direct,
    muse_vpn_exit: vpn.query ? `${vpn.query} (${vpn.countryCode} · ${vpn.city || ''} · ${vpn.isp || ''})` : vpn,
    verdict,
  }, null, 2));

  child.on('exit', (code) => {
    console.error(`[muse-vpn-bridge] wireproxy exited (${code})`);
    process.exit(code || 1);
  });
}

const args = process.argv.slice(2);
if (args.includes('--status')) {
  cmdStatus().catch((err) => { console.error(err.message); process.exit(1); });
} else {
  cmdRun().catch((err) => { console.error(err.message); process.exit(1); });
}
