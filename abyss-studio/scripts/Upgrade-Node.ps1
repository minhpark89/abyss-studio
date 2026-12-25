<#
.SYNOPSIS
  Quy trinh nang cap 1 lenh chuan cho Abyss Studio (Laptop + PC 24/7 Hybrid Portable + moi PC Fleet).
.DESCRIPTION
  Tu dong:
  1. Nap runtime portable (runtime\git\cmd, runtime\node, runtime\python, runtime\LocalAppData).
  2. KHONG BAO GIO dung toi Codex CLI, Roblox Studio, Blender, FFmpeg, Chrome ca nhan, hay du lieu production/.
  3. Tat dung PID dang giu cong :4320 va electron.exe cua rieng Abyss (bao ro neu bi vuong quyen Admin).
  4. Xoa co pending-app-update & GPUCache hong (chong man hinh den NVIDIA).
  5. Keo ma moi nhat tu GitHub (git pull --ff-only origin main).
  6. Chi chay npm ci khi package-lock.json doi hoac thieu proxy-chain / electron.exe (0 loi EBUSY).
  7. Bat lai Abyss (giu dung che do hybrid 0.0.0.0:4320 tren PC 24/7) va xac minh :4320 + Muse :18610 xanh.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\Upgrade-Node.ps1
  powershell -ExecutionPolicy Bypass -File .\Upgrade-Node.ps1 -CheckOnly
  powershell -ExecutionPolicy Bypass -File .\Upgrade-Node.ps1 -Headless
#>
[CmdletBinding()]
param(
  [switch]$CheckOnly,
  [switch]$Headless,
  [switch]$ForceNpm,
  [switch]$NoRestart
)

$ErrorActionPreference = 'Stop'

# 1. Xac dinh thu muc goc repo (.git) va abyss-studio
$scriptDir = $PSScriptRoot
if (Test-Path -LiteralPath (Join-Path $scriptDir 'abyss-studio\native-server.js')) {
  $repoRoot = $scriptDir
} elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $scriptDir) 'abyss-studio\native-server.js')) {
  $repoRoot = Split-Path -Parent $scriptDir
} elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent (Split-Path -Parent $scriptDir)) 'abyss-studio\native-server.js')) {
  $repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)
} else {
  throw "Khong tim thay thu muc goc Abyss Studio tu: $scriptDir"
}
$studio = Join-Path $repoRoot 'abyss-studio'

# 2. Nap runtime portable neu co (PC 24/7 Hybrid Portable)
foreach ($rtBase in @((Join-Path $repoRoot 'runtime'), (Join-Path (Split-Path -Parent $repoRoot) 'runtime'))) {
  foreach ($sub in @('git\cmd', 'node', 'python')) {
    $cand = Join-Path $rtBase $sub
    if ((Test-Path -LiteralPath $cand) -and ($env:PATH -notlike "*$cand*")) {
      $env:PATH = "$cand;$env:PATH"
    }
  }
  $portableLocal = Join-Path $rtBase 'LocalAppData'
  if (Test-Path -LiteralPath $portableLocal) {
    $env:LOCALAPPDATA = $portableLocal
    if (-not $env:ABYSS_ROLE) { $env:ABYSS_ROLE = 'hybrid' }
    if (-not $env:ABYSS_BIND_HOST) { $env:ABYSS_BIND_HOST = '0.0.0.0' }
  }
}
$nodeEnv = Join-Path $studio 'data\node-env.ps1'
if (Test-Path -LiteralPath $nodeEnv) { . $nodeEnv }

function Read-ReleaseVersion([string]$studioDir) {
  $relFile = Join-Path $studioDir 'desktop\release.json'
  if (Test-Path -LiteralPath $relFile) {
    try { return (Get-Content -LiteralPath $relFile -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
  }
  return 'unknown'
}

# PowerShell 5.1-safe native runner: keeps $ErrorActionPreference='Continue' while running
# git/npm/node/powershell so harmless stderr progress/warnings never throw NativeCommandError,
# while still failing strictly on non-zero exit codes.
function Invoke-Native {
  param(
    [Parameter(Mandatory)][string]$Exe,
    [string[]]$Arguments = @(),
    [switch]$Capture,
    [switch]$StdoutOnly,
    [switch]$Quiet,
    [string]$FailMessage = ''
  )
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $global:LASTEXITCODE = 0
    if ($Capture) {
      $lines = if ($StdoutOnly) {
        @(& $Exe @Arguments 2>$null | ForEach-Object { "$_" })
      } else {
        @(& $Exe @Arguments 2>&1 | ForEach-Object { "$_" })
      }
      $code = $LASTEXITCODE
      if ($code -ne 0 -and $FailMessage) { throw "$FailMessage (exit $code)" }
      return [PSCustomObject]@{ ExitCode = $code; Lines = $lines; Text = ($lines -join "`n").Trim() }
    } elseif ($Quiet) {
      & $Exe @Arguments 2>&1 | Out-Null
      $code = $LASTEXITCODE
      if ($code -ne 0 -and $FailMessage) { throw "$FailMessage (exit $code)" }
      return $code
    } else {
      & $Exe @Arguments 2>&1 | ForEach-Object { Write-Host "$_" }
      $code = $LASTEXITCODE
      if ($code -ne 0 -and $FailMessage) { throw "$FailMessage (exit $code)" }
      return $code
    }
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

Write-Host "=== Abyss Studio · Upgrade-Node (1-Command Standard Sync) ===" -ForegroundColor Cyan
Write-Host "Repo   : $repoRoot"
Write-Host "Mode   : $(if ($env:ABYSS_ROLE) { $env:ABYSS_ROLE } else { 'standalone' }) | LOCALAPPDATA=$env:LOCALAPPDATA"

# 3. Kiem tra phien Codex / Roblox / Blender dang chay (CHI CANH BAO, TUYET DOI KHONG TAT)
$activeCreative = @(
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -match '^(codex|RobloxStudioBeta|blender|ffmpeg)\.exe$') -or
    ($_.Name -ieq 'node.exe' -and $_.CommandLine -match '@openai[\\/]codex|codex\.js')
  } | Select-Object -ExpandProperty Name -Unique
)
if ($activeCreative.Count -gt 0) {
  Write-Host "[AN TOAN] Phat hien phien dang chay: $($activeCreative -join ', ') -> Giu nguyen 100%, chi nang cap rieng Abyss App (:4320)." -ForegroundColor Yellow
}

# 4. Kiem tra Git
if (-not (Test-Path -LiteralPath (Join-Path $repoRoot '.git'))) {
  Write-Host "[LUU Y] Thu muc $repoRoot khong phai git clone (vd: thu muc nguon Laptop)." -ForegroundColor Yellow
  Write-Host "        Tren Laptop nguon, dong bo bang: python -X utf8 abyss-studio\scripts\sync-release-tree.py --sync" -ForegroundColor Gray
  exit 0
}

Push-Location $repoRoot
try {
  $beforeSha = (Invoke-Native -Exe 'git' -Arguments @('rev-parse', '--short', 'HEAD') -Capture -StdoutOnly -FailMessage 'Khong doc duoc git HEAD').Text
  $beforeVer = Read-ReleaseVersion $studio
  [void](Invoke-Native -Exe 'git' -Arguments @('fetch', '--tags', '--quiet', 'origin') -Quiet -FailMessage 'git fetch origin that bai')
  $remoteSha = (Invoke-Native -Exe 'git' -Arguments @('rev-parse', '--short', 'origin/main') -Capture -StdoutOnly -FailMessage 'Khong doc duoc origin/main').Text
  Write-Host "Hien tai: v$beforeVer ($beforeSha) -> GitHub origin/main: $remoteSha" -ForegroundColor Cyan

  $statusRes = Invoke-Native -Exe 'git' -Arguments @('status', '--porcelain') -Capture -StdoutOnly -FailMessage 'git status that bai'
  $dirtyApp = @(
    $statusRes.Lines | Where-Object {
      $_.Length -ge 4 -and ($p = $_.Substring(3).Trim()) -and
      ($p -notlike 'abyss-studio/production/*') -and ($p -notlike 'abyss-studio/data/*') -and ($p -notlike 'codex-video-factory/production/*')
    }
  )
  if ($dirtyApp.Count -gt 0) {
    Write-Host "[CANH BAO] Co tep ma app dang sua cuc bo:" -ForegroundColor Red
    $dirtyApp | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    if (-not $CheckOnly) { throw 'Dung nang cap de bao ve sua doi cuc bo. Hay kiem tra git status truoc.' }
  }

  $lockPath = Join-Path $studio 'package-lock.json'
  $lockStamp = Join-Path $studio 'node_modules\.abyss-lock'
  $proxyChainPkg = Join-Path $studio 'node_modules\proxy-chain\package.json'
  $electronExe = Join-Path $studio 'node_modules\electron\dist\electron.exe'

  if ($CheckOnly) {
    $port4320 = @(Get-NetTCPConnection -LocalPort 4320 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    Write-Host "[CHECK-ONLY] :4320 PIDs = $($port4320 -join ', ') | proxy-chain=$(Test-Path $proxyChainPkg) | electron=$(Test-Path $electronExe)" -ForegroundColor Green
    exit 0
  }

  # 5. Tat SACH rieng tiến trình Abyss (:4320 + electron.exe trong node_modules\electron) TRUOC khi pull/npm
  $toStop = New-Object 'System.Collections.Generic.HashSet[int]'
  $portPids = @(Get-NetTCPConnection -LocalPort 4320 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($pidItem in $portPids) {
    $pr = Get-CimInstance Win32_Process -Filter "ProcessId=$pidItem" -ErrorAction SilentlyContinue
    if ($pr -and ($pr.Name -in @('node.exe', 'electron.exe'))) { [void]$toStop.Add([int]$pidItem) }
  }
  Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -like "$studio\node_modules\electron*" } |
    ForEach-Object { [void]$toStop.Add([int]$_.ProcessId) }

  foreach ($pidItem in $toStop) {
    try {
      Stop-Process -Id $pidItem -Force -ErrorAction Stop
      Write-Host "  Da dung Abyss PID $pidItem" -ForegroundColor DarkGray
    } catch {
      throw "Khong the tat Abyss PID $pidItem (nhieu kha nang dang chay quyen Administrator). Hay chay Upgrade-Node.ps1 bang PowerShell (Run as Administrator) 1 lan roi dong cua so Admin di."
    }
  }
  if ($toStop.Count -gt 0) { Start-Sleep -Seconds 2 }

  $still4320 = @(Get-NetTCPConnection -LocalPort 4320 -State Listen -ErrorAction SilentlyContinue)
  if ($still4320.Count -gt 0) {
    $ownerPid = $still4320[0].OwningProcess
    throw "Cong :4320 van bi giu boi PID $ownerPid. Chay PowerShell (Run as Administrator) 1 lan de giai phong."
  }

  # 6. Don co update ket & GPUCache hong cua Electron (KHONG dung du lieu kenh/Chrome/Muse)
  Remove-Item (Join-Path $studio 'data\pending-app-update') -Force -ErrorAction SilentlyContinue
  $cacheRoot = Join-Path $studio 'data\abyss-desktop'
  foreach ($c in @('GPUCache', 'GrShaderCache', 'GraphiteDawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache')) {
    Remove-Item (Join-Path $cacheRoot $c) -Recurse -Force -ErrorAction SilentlyContinue
  }

  # 7. Keo ma moi tu GitHub
  if ($beforeSha -ne $remoteSha) {
    [void](Invoke-Native -Exe 'git' -Arguments @('pull', '--ff-only', 'origin', 'main') -FailMessage 'git pull --ff-only that bai.')
  } else {
    Write-Host "Ma nguon da o ban moi nhat ($beforeSha)." -ForegroundColor Green
  }
  $afterSha = (Invoke-Native -Exe 'git' -Arguments @('rev-parse', '--short', 'HEAD') -Capture -StdoutOnly -FailMessage 'Khong doc duoc git HEAD sau pull').Text
  $afterVer = Read-ReleaseVersion $studio

  # 8. Chi cai lai node_modules khi lock doi hoac thieu goi cot loi (0 loi EBUSY vi electron da tat)
  $lockHash = (Get-FileHash -LiteralPath $lockPath).Hash
  $needNpm = $ForceNpm -or !(Test-Path -LiteralPath $lockStamp) -or ((Get-Content -LiteralPath $lockStamp -Raw).Trim() -ne $lockHash) -or !(Test-Path -LiteralPath $proxyChainPkg) -or !(Test-Path -LiteralPath $electronExe)
  if ($needNpm) {
    Write-Host "Dang dong bo thu vien Node (npm ci)..." -ForegroundColor Cyan
    Push-Location $studio
    try {
      [void](Invoke-Native -Exe 'npm.cmd' -Arguments @('ci', '--no-audit', '--no-fund') -FailMessage 'npm ci that bai.')
      if (-not (Test-Path -LiteralPath $electronExe)) {
        [void](Invoke-Native -Exe 'node' -Arguments @('.\node_modules\electron\install.js') -FailMessage 'Khong tai duoc electron.exe.')
      }
      Set-Content -LiteralPath $lockStamp -Value $lockHash -Encoding Ascii
    } finally { Pop-Location }
  } else {
    Write-Host "Thu vien Node da dong bo (proxy-chain + electron OK), bo qua npm ci." -ForegroundColor Green
  }
} finally { Pop-Location }

# 9. Khoi dong lai Abyss sach se & kiem chung suc khoe thuc te
if (-not $NoRestart) {
  if ($Headless) {
    Write-Host "Dang bat Abyss nen (Headless)..." -ForegroundColor Cyan
    $nodeExe = (Get-Command node.exe).Source
    Start-Process -FilePath $nodeExe -ArgumentList 'native-server.js' -WorkingDirectory $studio -WindowStyle Hidden
    Start-Process -FilePath $nodeExe -ArgumentList 'scripts\muse-gateway.mjs' -WorkingDirectory $studio -WindowStyle Hidden
  } else {
    Write-Host "Dang mo lai Abyss Desktop (Open-Muse-API.ps1)..." -ForegroundColor Cyan
    [void](Invoke-Native -Exe 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $studio 'Open-Muse-API.ps1')) -FailMessage 'Khong khoi dong lai duoc Open-Muse-API.ps1.')
  }

  $ok = $false
  $rt = $null
  for ($i = 0; $i -lt 36; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $rt = Invoke-RestMethod -Uri 'http://127.0.0.1:4320/api/studio/runtime' -TimeoutSec 2
      $ok = $true
      break
    } catch {}
  }
  if (-not $ok) {
    throw "Abyss chua phan hoi http://127.0.0.1:4320/api/studio/runtime sau 18 giay. Xem log tai: $studio\data\desktop-server.log"
  }
  $museOk = [bool]$rt.api.online
  Write-Host ""
  Write-Host "=== NANG CAP HOAN TAT 100% ===" -ForegroundColor Green
  Write-Host "Phien ban : v$afterVer ($beforeSha -> $afterSha)" -ForegroundColor Green
  Write-Host "Node/Role : $($rt.node.id) ($($rt.node.role)) | :4320 OK | Muse :18610=$museOk | 0 du lieu production/ bi cham" -ForegroundColor Green
}
