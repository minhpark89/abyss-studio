import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {data} from './config.js';

const execFileAsync = promisify(execFile);
const DEFAULT_STALE_MINUTES = Math.max(2, Number(process.env.ABYSS_BROWSER_STALE_MINUTES || 15));
const DEFAULT_INTERVAL_MS = Math.max(60_000, Number(process.env.ABYSS_BROWSER_REAP_MS || 5 * 60 * 1000));
export const activeChannelProfiles = new Set();

function normalizeWinPath(p) {
  return String(p || '').replaceAll('/', '\\').replace(/^"+|"+$/g, '').trim().toLowerCase();
}

/**
 * Pure safety guard: returns true ONLY for Abyss-owned Playwright/Chromium processes
 * operating inside Abyss's isolated data/channel-browsers or data/muse-profile folders.
 * Explicitly NEVER matches personal Google Chrome (Google\Chrome\Application\chrome.exe).
 */
export function isAbyssOwnedBrowserProcess(proc, {dataDir = data} = {}) {
  if (!proc || typeof proc !== 'object') return false;
  const exe = normalizeWinPath(proc.executablePath || proc.exe || '');
  const cmd = normalizeWinPath(proc.commandLine || proc.cmd || '');
  if (!exe || !cmd) return false;

  // Hard exclusion: NEVER touch personal Google Chrome or Edge installations.
  if (exe.includes('\\google\\chrome\\') || exe.includes('\\microsoft\\edge\\')) return false;
  if (!exe.includes('ms-playwright') && !exe.includes('chromium')) return false;

  const base = normalizeWinPath(dataDir);
  if (!base) return false;
  const allowedRoots = [
    path.win32.join(base, 'channel-browsers').toLowerCase(),
    path.win32.join(base, 'muse-profile').toLowerCase(),
    path.win32.join(base, 'muse-daily-profile').toLowerCase(),
  ];
  return allowedRoots.some(root => cmd.includes(root));
}

export function extractProfileDir(commandLine) {
  const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/i.exec(String(commandLine || ''));
  return m ? (m[1] || m[2] || '') : '';
}

async function queryWindowsProcesses() {
  if (process.platform !== 'win32') return [];
  const ps = String.raw`
$all = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
$alivePids = @{}
foreach ($p in $all) { $alivePids[[int]$p.ProcessId] = $true }
$now = Get-Date
$out = foreach ($p in $all) {
  if ($p.Name -notmatch '^(chrome|chromium|headless_shell)\.exe$') { continue }
  $exe = [string]$p.ExecutablePath
  $cmd = [string]$p.CommandLine
  if (-not $exe -or -not $cmd) { continue }
  if ($exe -match '(?i)\\Google\\Chrome\\|\\Microsoft\\Edge\\') { continue }
  if ($exe -notmatch '(?i)ms-playwright|chromium') { continue }
  $ageMin = if ($p.CreationDate) { [math]::Round(($now - $p.CreationDate).TotalMinutes, 1) } else { 0 }
  [PSCustomObject]@{
    pid = [int]$p.ProcessId
    parentPid = [int]$p.ParentProcessId
    parentAlive = [bool]$alivePids.ContainsKey([int]$p.ParentProcessId)
    name = $p.Name
    executablePath = $exe
    commandLine = $cmd
    ramMB = [math]::Round(([double]$p.WorkingSetSize) / 1MB, 1)
    ageMinutes = $ageMin
    isMain = ($cmd -notmatch '--type=')
  }
}
@($out) | ConvertTo-Json -Compress -Depth 3
`;
  try {
    const {stdout} = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      {windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024},
    );
    const trimmed = String(stdout || '').trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

export async function killProcessTree(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 4 || num === process.pid) return false;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill.exe', ['/PID', String(num), '/T', '/F'], {windowsHide: true, timeout: 6000});
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(num, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export async function inspectAbyssBrowsers({activeProfiles = new Set(), dataDir = data, staleMinutes = DEFAULT_STALE_MINUTES} = {}) {
  const normalizedActive = new Set([...activeProfiles].map(normalizeWinPath).filter(Boolean));
  const raw = await queryWindowsProcesses();
  const owned = raw
    .filter(proc => isAbyssOwnedBrowserProcess(proc, {dataDir}))
    .map(proc => {
      const profileDir = extractProfileDir(proc.commandLine);
      const normProfile = normalizeWinPath(profileDir);
      const active = normProfile ? normalizedActive.has(normProfile) : false;
      const orphan = !proc.parentAlive;
      const stale = !active && Number(proc.ageMinutes || 0) >= staleMinutes;
      return {
        pid: proc.pid,
        parentPid: proc.parentPid,
        parentAlive: proc.parentAlive,
        profileDir,
        profileName: profileDir ? path.basename(profileDir) : 'unknown',
        isMain: Boolean(proc.isMain),
        ramMB: Number(proc.ramMB || 0),
        ageMinutes: Number(proc.ageMinutes || 0),
        active,
        orphan,
        stale,
      };
    });

  const totalRamMB = Math.round(owned.reduce((s, p) => s + p.ramMB, 0) * 10) / 10;
  const orphanCount = owned.filter(p => p.orphan).length;
  const staleCount = owned.filter(p => p.stale && !p.orphan).length;
  return {
    checkedAt: new Date().toISOString(),
    count: owned.length,
    orphanCount,
    staleCount,
    totalRamMB,
    processes: owned,
  };
}

export async function reapAbyssBrowsers({
  forceAll = false,
  includeStale = true,
  staleMinutes = DEFAULT_STALE_MINUTES,
  activeProfiles = new Set(),
  dataDir = data,
  onBeforeReap = null,
} = {}) {
  if (forceAll && typeof onBeforeReap === 'function') {
    await Promise.resolve(onBeforeReap()).catch(() => {});
  }
  const snapshot = await inspectAbyssBrowsers({activeProfiles, dataDir, staleMinutes});
  const candidates = snapshot.processes.filter(proc => {
    if (proc.active && !forceAll) return false;
    if (forceAll) return true;
    return proc.orphan || (includeStale && proc.stale);
  });

  // Kill main processes first so child renderers exit cleanly, then sweep any remaining children.
  const ordered = [...candidates].sort((a, b) => Number(b.isMain) - Number(a.isMain));
  const killed = [];
  let freedRamMB = 0;
  for (const proc of ordered) {
    const ok = await killProcessTree(proc.pid);
    if (ok) {
      killed.push({pid: proc.pid, profileName: proc.profileName, ramMB: proc.ramMB, reason: proc.orphan ? 'orphan' : forceAll ? 'manual' : 'stale'});
      freedRamMB += proc.ramMB;
    }
  }
  return {
    checkedAt: new Date().toISOString(),
    scanned: snapshot.count,
    killedCount: killed.length,
    freedRamMB: Math.round(freedRamMB * 10) / 10,
    killed,
  };
}

export async function reapProfileProcesses(profileDir, {dataDir = data} = {}) {
  const target = normalizeWinPath(profileDir);
  if (!target) return {killedCount: 0, freedRamMB: 0};
  const snapshot = await inspectAbyssBrowsers({dataDir});
  const matching = snapshot.processes.filter(p => normalizeWinPath(p.profileDir) === target);
  const ordered = [...matching].sort((a, b) => Number(b.isMain) - Number(a.isMain));
  let killedCount = 0;
  let freedRamMB = 0;
  for (const proc of ordered) {
    if (await killProcessTree(proc.pid)) {
      killedCount++;
      freedRamMB += proc.ramMB;
    }
  }
  return {killedCount, freedRamMB: Math.round(freedRamMB * 10) / 10};
}

export function startBrowserReaper({intervalMs = DEFAULT_INTERVAL_MS, getActiveProfiles = () => new Set(), logger = null} = {}) {
  let stopped = false;
  let running = false;
  const sweep = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const res = await reapAbyssBrowsers({
        forceAll: false,
        includeStale: true,
        activeProfiles: getActiveProfiles(),
      });
      if (res.killedCount > 0 && typeof logger === 'function') {
        logger(`[browser-reaper] Reaped ${res.killedCount} orphan/stale Abyss Playwright proc(s), freed ${res.freedRamMB} MB RAM`);
      }
    } catch {
      // Non-fatal background sweep
    } finally {
      running = false;
    }
  };
  const initTimer = setTimeout(sweep, 5000);
  initTimer.unref?.();
  const loopTimer = setInterval(sweep, intervalMs);
  loopTimer.unref?.();
  return {
    sweepNow: sweep,
    stop() {
      stopped = true;
      clearTimeout(initTimer);
      clearInterval(loopTimer);
    },
  };
}
