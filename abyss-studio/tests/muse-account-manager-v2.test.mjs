import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {
  accountView,
  parseBulkAccountsInput,
  bulkImportMuseAccounts,
  bulkSetVideoRouting,
  autoPauseHighQuotaAccounts,
  bulkCheckMuseAccounts,
  bulkRefreshMuseQuotas,
} from '../lib/muse-accounts.js';

import {
  computeAccountKpis,
  filterAndSortAccounts,
  quotaTone,
  describeNetworkBadge,
  hasAvailableQuota,
  isRotatingAccount,
  isHighWeeklyAccount,
} from '../public/muse-accounts.js';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeAccount(i, overrides = {}) {
  const id = i.toString(16).padStart(12, '0');
  return {
    id,
    label: `Muse ${String(i).padStart(2, '0')}`,
    status: 'active',
    enabled: true,
    verified: true,
    video_paused: false,
    video_ready: true,
    session_live: true,
    session_state: 'active',
    essential_ok: true,
    checked_at: 1766400000,
    expires_at: null,
    cooldown_left: 0,
    video_24h_count: 2,
    quota: { found: true, weekly_used_pct: 25, extra_used_pct: 0, checked_at: 1766400100 },
    ...overrides,
  };
}

test('Muse Account Manager v2 UI helpers compute KPIs, tones, filtering, and lowest-quota sorting across 25+ accounts', () => {
  const accounts = [
    // 10 active rotating with varying weekly quota
    makeAccount(1, { label: 'Studio 01', quota: { weekly_used_pct: 92.5, extra_used_pct: 10 } }),
    makeAccount(2, { label: 'Studio 02', quota: { weekly_used_pct: 12.0, extra_used_pct: 0 } }),
    makeAccount(3, { label: 'Studio 03', quota: { weekly_used_pct: 48.3, extra_used_pct: 5 } }),
    makeAccount(4, { label: 'Studio 04', quota: { weekly_used_pct: 96.0, extra_used_pct: 22 } }),
    makeAccount(5, { label: 'Studio 05', quota: { weekly_used_pct: 0.0, extra_used_pct: 0 } }),
    makeAccount(6, { label: 'Studio 06', quota: { weekly_used_pct: 84.5, extra_used_pct: 0 } }),
    makeAccount(7, { label: 'Studio 07', quota: { weekly_used_pct: 100, extra_used_pct: 40 } }), // weekly full, extra still available
    makeAccount(8, { label: 'Studio 08', video_ready: false, quota: { weekly_used_pct: 100, extra_used_pct: 100 } }), // depleted
    makeAccount(9, { label: 'Studio 09', quota: null }), // active live, unread quota -> counts as available
    makeAccount(10, { label: 'Studio 10', quota: { weekly_used_pct: 55.0, extra_used_pct: 0 } }),
    // 8 paused backup accounts
    makeAccount(11, { label: 'Backup 01', video_paused: true, video_ready: false, quota: { weekly_used_pct: 5.0, extra_used_pct: 0 } }),
    makeAccount(12, { label: 'Backup 02', video_paused: true, video_ready: false, quota: { weekly_used_pct: 95.0, extra_used_pct: 0 } }), // paused >=90 should NOT count in highWeekly
    makeAccount(13, { label: 'Backup 03', video_paused: true, video_ready: false, quota: { weekly_used_pct: 100, extra_used_pct: null } }), // paused depleted
    makeAccount(14, { label: 'Backup 04', video_paused: true, video_ready: false, quota: { weekly_used_pct: 30.0, extra_used_pct: 0 } }),
    // 3 expired accounts (even with old cached low quota, must NOT count as available)
    makeAccount(15, { label: 'Expired 01', status: 'expired', session_state: 'expired', session_live: false, video_ready: false, quota: { weekly_used_pct: 10, extra_used_pct: 0 } }),
    makeAccount(16, { label: 'Expired 02', status: 'expired', session_state: 'expired', session_live: false, video_ready: false, video_paused: true, quota: null }),
    // 2 needs_check accounts
    makeAccount(17, { label: 'Check 01', status: 'needs_check', session_state: 'needs_check', session_live: false, video_ready: false, video_paused: true, quota: null }),
    makeAccount(18, { label: 'Check 02', status: 'needs_check', session_state: 'needs_check', session_live: false, video_ready: false, quota: { weekly_used_pct: 15, extra_used_pct: 0 } }),
  ];

  // Quota warning tones
  assert.equal(quotaTone(null), 'unknown');
  assert.equal(quotaTone(0), 'ok');
  assert.equal(quotaTone(79.9), 'ok');
  assert.equal(quotaTone(80), 'warn');
  assert.equal(quotaTone(94.9), 'warn');
  assert.equal(quotaTone(95), 'danger');
  assert.equal(quotaTone(100), 'danger');

  // KPI accuracy
  const kpi = computeAccountKpis(accounts, 90);
  assert.equal(kpi.total, 18);
  assert.equal(kpi.rotating, 9); // Studio 01-07, 09, 10 (Studio 08 video_ready=false)
  assert.equal(kpi.paused, 6); // Backup 01-04 + Expired 02 + Check 01
  assert.equal(kpi.expired, 2);
  assert.equal(kpi.needsCheck, 2);
  assert.equal(kpi.highWeekly, 4); // Studio 01 (92.5), Studio 04 (96), Studio 07 (100), Studio 08 (100); Backup 02 excluded because already paused
  // Available: Studio 01-07, 09, 10 (9) + Backup 01, 02, 04 (3) + Check 02 (1) = 13
  assert.equal(kpi.available, 13);
  assert.equal(hasAvailableQuota(accounts[14]), false, 'Expired account with low cached quota must not be available');
  assert.equal(isHighWeeklyAccount(accounts[11], 90), false, 'Already-paused account must not trigger highWeekly');
  assert.equal(isRotatingAccount(accounts[0]), true);

  // Default sort: lowest weekly_used_pct first, unknown (null) last
  const sortedAsc = filterAndSortAccounts(accounts, { status: 'all', sort: 'weekly_asc' });
  assert.equal(sortedAsc[0].label, 'Studio 05'); // 0%
  assert.equal(sortedAsc[1].label, 'Backup 01'); // 5%
  assert.equal(sortedAsc[2].label, 'Expired 01'); // 10%
  assert.equal(sortedAsc[3].label, 'Studio 02'); // 12%
  assert.equal(sortedAsc.at(-1).quota, null); // null quota sinks to bottom

  // Highest weekly sort
  const sortedDesc = filterAndSortAccounts(accounts, { status: 'rotating', sort: 'weekly_desc' });
  assert.equal(sortedDesc.length, 9);
  assert.equal(sortedDesc[0].label, 'Studio 07'); // 100%
  assert.equal(sortedDesc[1].label, 'Studio 04'); // 96%

  // Filters + search
  assert.equal(filterAndSortAccounts(accounts, { status: 'paused' }).length, 6);
  assert.equal(filterAndSortAccounts(accounts, { status: 'available' }).length, 13);
  assert.equal(filterAndSortAccounts(accounts, { status: 'expired' }).length, 2);
  assert.equal(filterAndSortAccounts(accounts, { query: 'backup 04' }).map(a => a.label).join(','), 'Backup 04');

  // Network badge descriptions
  const vpnBadge = describeNetworkBadge({ vpn: { active: true, country_code: 'JP', city: 'Tokyo', exit_ip: '212.102.51.114' } }, null);
  assert.equal(vpnBadge.mode, 'vpn');
  assert.equal(vpnBadge.tone, 'ok');
  assert.match(vpnBadge.shortLabel, /JP · Tokyo/);

  const proxyBadge = describeNetworkBadge(null, { configured: true, host: '1.2.3.4', port: 5803, masked: 'http://***@1.2.3.4:5803' });
  assert.equal(proxyBadge.mode, 'proxy');
  assert.match(proxyBadge.shortLabel, /1\.2\.3\.4:5803/);

  const directBadge = describeNetworkBadge({ vpn: null }, { configured: false, vpn_bridge: null });
  assert.equal(directBadge.mode, 'direct');
  assert.equal(directBadge.tone, 'warn');
});

test('lib/muse-accounts bulk import, auto-pause >=90%, bulk routing, bulk check, bulk quota, and CJK sanitization', async () => {
  // CJK sanitization in accountView
  const sanitized = accountView({
    id: '000000000001',
    label: 'Muse 01',
    status: 'active',
    enabled: true,
    ok: true,
    essential_ok: true,
    video_paused: false,
    video_cooldown_left: 120,
    video_24h_count: 4,
    quota: { found: true, weekly_used_pct: 42, extra_used_pct: 0, weekly_reset: '下周一', extra_left: '2B tokens left', checked_at: 1766400000 },
  });
  assert.equal(sanitized.quota.weekly_reset, null, 'CJK text must never pass through to #panel-backend');
  assert.equal(sanitized.quota.extra_left, '2B tokens left');
  assert.equal(sanitized.cooldown_left, 120);
  assert.equal(sanitized.video_24h_count, 4);

  // parseBulkAccountsInput: multi-line text + comments + invalid line
  const parsedLines = parseBulkAccountsInput([
    '# danh sách nhập thử',
    'Acc A | hatch_sess=sessA; hatch_vml=vmlA',
    'Acc B\thatch_sess=sessB; hatch_vml=vmlB; __Host-hatch_one_tap=otB',
    'Bad Acc | hatch_sess=onlySessNoVml',
  ].join('\n'));
  assert.equal(parsedLines.items.length, 2);
  assert.equal(parsedLines.invalid.length, 1);
  assert.equal(parsedLines.items[1].cookies['__Host-hatch_one_tap'], 'otB');

  // parseBulkAccountsInput: JSON array and rejecting single-account cookie array
  const parsedJson = parseBulkAccountsInput(JSON.stringify([
    { label: 'Json 01', cookies: { hatch_sess: 's1', hatch_vml: 'v1' }, cookies_exp: { hatch_vml: 1890000000 } },
  ]));
  assert.equal(parsedJson.items.length, 1);
  assert.equal(parsedJson.items[0].expires.hatch_vml, 1890000000);
  assert.throws(
    () => parseBulkAccountsInput(JSON.stringify([{ name: 'hatch_sess', value: 'x' }, { name: 'hatch_vml', value: 'y' }])),
    /1 tài khoản/
  );

  // Mock upstream store for bulk API operations
  const store = [
    { id: 'aaaaaaaaaaa1', label: 'Muse 01', status: 'active', enabled: true, ok: true, essential_ok: true, video_paused: false, quota: { found: true, weekly_used_pct: 94.0, extra_used_pct: 0, checked_at: 100 } },
    { id: 'aaaaaaaaaaa2', label: 'Muse 02', status: 'active', enabled: true, ok: true, essential_ok: true, video_paused: false, quota: { found: true, weekly_used_pct: 40.0, extra_used_pct: 0, checked_at: 100 } },
    { id: 'aaaaaaaaaaa3', label: 'Muse 03', status: 'active', enabled: true, ok: true, essential_ok: true, video_paused: true, quota: { found: true, weekly_used_pct: 98.0, extra_used_pct: 0, checked_at: 100 } },
    { id: 'aaaaaaaaaaa4', label: 'Muse 04', status: 'expired', enabled: true, ok: false, essential_ok: true, video_paused: true, quota: { found: true, weekly_used_pct: 10.0, extra_used_pct: 0, checked_at: 100 } },
  ];
  let nextId = 5;
  const mockApiJSON = async (route, opts = {}) => {
    if (route === '/admin/status') return { video_routing: true, accounts: store };
    if (route === '/admin/accounts' && (!opts.method || opts.method === 'GET')) return { accounts: store };
    if (route === '/admin/accounts' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      const id = `aaaaaaaaaaa${nextId++}`;
      const row = { id, label: body.label, status: 'needs_check', enabled: true, ok: null, essential_ok: true, video_paused: Boolean(body.video_paused), quota: null };
      store.push(row);
      return { added: [row] };
    }
    const routeMatch = route.match(/^\/admin\/accounts\/([a-f0-9]{12})\/video-routing$/);
    if (routeMatch) {
      const body = JSON.parse(opts.body);
      const row = store.find(a => a.id === routeMatch[1]);
      row.video_paused = Boolean(body.paused);
      return { ok: true, id: row.id, video_paused: row.video_paused };
    }
    const testMatch = route.match(/^\/admin\/accounts\/([a-f0-9]{12})\/test$/);
    if (testMatch) {
      const row = store.find(a => a.id === testMatch[1]);
      row.checked_at = 200;
      return { ok: row.status === 'active' };
    }
    const quotaMatch = route.match(/^\/admin\/accounts\/([a-f0-9]{12})\/quota$/);
    if (quotaMatch) {
      const row = store.find(a => a.id === quotaMatch[1]);
      row.quota = { found: true, weekly_used_pct: 33.5, extra_used_pct: 1.5, checked_at: 300 };
      return row.quota;
    }
    throw new Error('Unexpected mock route: ' + route);
  };

  // Auto-pause >= 90%: pauses ONLY Muse 01 (94%, not paused). Muse 02 is 40%, Muse 03 is already paused.
  const ap = await autoPauseHighQuotaAccounts({ threshold: 90 }, { apiJSON: mockApiJSON });
  assert.equal(ap.matched, 1);
  assert.deepEqual(ap.paused.map(x => x.label), ['Muse 01']);
  assert.equal(store[0].video_paused, true);
  assert.equal(store[1].video_paused, false);

  // Bulk routing: enable Muse 01 (live) & Muse 04 (expired -> skipped!) & missing id (failed!)
  const br = await bulkSetVideoRouting({ ids: ['aaaaaaaaaaa1', 'aaaaaaaaaaa4', 'ffffffffffff'], paused: false }, { apiJSON: mockApiJSON });
  assert.equal(br.updated.length, 1);
  assert.equal(br.updated[0].id, 'aaaaaaaaaaa1');
  assert.equal(br.skipped.length, 1);
  assert.equal(br.skipped[0].id, 'aaaaaaaaaaa4');
  assert.equal(br.failed.length, 1);

  // Bulk import: 1 duplicate (Muse 01), 1 new valid, 1 invalid
  const bi = await bulkImportMuseAccounts({
    raw: 'Muse 01 | hatch_sess=a; hatch_vml=b\nMuse 05 | hatch_sess=c; hatch_vml=d\nInvalid | missing=1',
  }, { apiJSON: mockApiJSON });
  assert.equal(bi.added.length, 1);
  assert.equal(bi.added[0].label, 'Muse 05');
  assert.equal(bi.added[0].video_paused, true);
  assert.equal(bi.skipped.length, 1);
  assert.equal(bi.errors.length, 1);

  // Bulk check & bulk quota
  const bc = await bulkCheckMuseAccounts({ ids: ['aaaaaaaaaaa1', 'aaaaaaaaaaa4'] }, { apiJSON: mockApiJSON });
  assert.equal(bc.total, 2);
  assert.equal(bc.active, 1);
  assert.equal(bc.expired, 1);

  const bq = await bulkRefreshMuseQuotas({ ids: ['aaaaaaaaaaa1', 'aaaaaaaaaaa2'] }, { apiJSON: mockApiJSON });
  assert.equal(bq.total, 2);
  assert.equal(bq.refreshed, 2);
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test('native-server exposes Muse Account Manager v2 static files, capability flags, and bulk route validation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyss-muse-v2-srv-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'production'), { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['native-server.js'], {
    cwd: studioRoot,
    env: { ...process.env, ABYSS_DATA_DIR: dir, NATIVE_STUDIO_PORT: String(port), ABYSS_DISABLE_AUTO_MUSE: '1' },
    windowsHide: true,
    stdio: 'ignore',
  });

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${base}/api/studio/muse/account-management`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated native-server should respond');

    const cap = await (await fetch(`${base}/api/studio/muse/account-management`)).json();
    assert.equal(cap.available, true);
    assert.equal(cap.version, 2);
    assert.equal(cap.bulk, true);

    // Static assets contain v2 markers and zero Chinese characters
    const js = await (await fetch(`${base}/muse-accounts.js`)).text();
    const css = await (await fetch(`${base}/muse.css`)).text();
    assert.match(js, /mountAccountManager/);
    assert.match(js, /accounts-auto-pause/);
    assert.match(css, /\.ma-kpi-bar/);
    assert.match(css, /\.ma-table/);
    assert.equal(/[\u3400-\u9fff]/u.test(js), false, 'muse-accounts.js must stay 100% Vietnamese/ASCII');

    // Gateway offline response still exposes proxy & vpn metadata cleanly
    const gw = await (await fetch(`${base}/api/studio/gateway`)).json();
    assert.equal(typeof gw.proxy, 'object');
    assert.equal(gw.proxy.configured, false);

    // CSRF guard rejects POST without X-Abyss-Client
    const noHdr = await fetch(`${base}/api/studio/muse/accounts-auto-pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threshold: 90 }),
    });
    assert.equal(noHdr.status, 403);

    // Validation errors return 400 cleanly
    const badThreshold = await fetch(`${base}/api/studio/muse/accounts-auto-pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Abyss-Client': '1' },
      body: JSON.stringify({ threshold: 250 }),
    });
    assert.equal(badThreshold.status, 400);

    const badRouting = await fetch(`${base}/api/studio/muse/accounts-bulk-routing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Abyss-Client': '1' },
      body: JSON.stringify({ ids: [], paused: true }),
    });
    assert.equal(badRouting.status, 400);

    const badImport = await fetch(`${base}/api/studio/muse/accounts-bulk-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Abyss-Client': '1' },
      body: JSON.stringify({ raw: '   ' }),
    });
    assert.equal(badImport.status, 400);
  } finally {
    proc.kill();
    await new Promise(r => setTimeout(r, 250));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
