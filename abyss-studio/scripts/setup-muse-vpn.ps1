[CmdletBinding()]
param(
  [string]$WireproxyVersion = 'v1.1.3',
  [switch]$SkipPlaywright
)

$ErrorActionPreference = 'Stop'
$StudioRoot = Split-Path -Parent $PSScriptRoot
$ToolsDir = Join-Path $StudioRoot 'tools\wireproxy'
$WireproxyExe = Join-Path $ToolsDir 'wireproxy.exe'
$VpnDir = Join-Path $StudioRoot 'data\muse-vpn'
$BackendDir = Join-Path $StudioRoot 'services\muse-backend'

New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null
New-Item -ItemType Directory -Force -Path $VpnDir | Out-Null

Write-Host '=== 1. Check / Install wireproxy (userspace WireGuard -> 127.0.0.1:18619) ==='
if (-not (Test-Path $WireproxyExe)) {
  $url = "https://github.com/windtf/wireproxy/releases/download/$WireproxyVersion/wireproxy_windows_amd64.tar.gz"
  $tgz = Join-Path $ToolsDir 'wireproxy_windows_amd64.tar.gz'
  Write-Host "Downloading $url ..."
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tgz -TimeoutSec 60
  tar -xzf $tgz -C $ToolsDir
  Remove-Item $tgz -Force -ErrorAction SilentlyContinue
}
if (-not (Test-Path $WireproxyExe)) {
  throw "Failed to install wireproxy.exe at $WireproxyExe"
}
& $WireproxyExe --version

Write-Host '=== 2. Check / Install Python runtime dependencies for services/muse-backend ==='
$reqFile = Join-Path $BackendDir 'requirements.txt'
if (Test-Path $reqFile) {
  python -X utf8 -m pip install --quiet --upgrade -r $reqFile
} else {
  python -X utf8 -m pip install --quiet fastapi uvicorn requests websocket-client pydantic python-multipart
}

Write-Host '=== 3. Check isolated Playwright Chromium (never touches personal Chrome) ==='
$pwRoot = Join-Path $env:LOCALAPPDATA 'ms-playwright'
$hasChromium = $false
if (Test-Path $pwRoot) {
  $found = Get-ChildItem $pwRoot -Directory -Filter 'chromium-*' -ErrorAction SilentlyContinue |
    ForEach-Object {
      $c1 = Join-Path $_.FullName 'chrome-win64\chrome.exe'
      $c2 = Join-Path $_.FullName 'chrome-win\chrome.exe'
      if (Test-Path $c1) { $c1 } elseif (Test-Path $c2) { $c2 }
    }
  if ($found) {
    $hasChromium = $true
    Write-Host ("Isolated Playwright Chromium ready: " + ($found | Select-Object -First 1))
  }
}
if (-not $hasChromium -and -not $SkipPlaywright) {
  Write-Host 'Installing isolated Playwright Chromium...'
  python -X utf8 -m pip install --quiet playwright
  python -X utf8 -m playwright install chromium
}

Write-Host '=== 4. Check WireGuard .conf status ==='
$confs = Get-ChildItem $VpnDir -Filter '*.conf' -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -notin @('muse.clean.conf','wireproxy.conf') }
if ($confs) {
  Write-Host ("Detected WireGuard config: " + ($confs | Select-Object -First 1 -ExpandProperty Name))
} else {
  Write-Host ("Waiting for WireGuard .conf in: " + $VpnDir)
  Write-Host 'Drop a Proton VPN Free (US-FREE / JP-FREE) or Mullvad/VPS WireGuard .conf file into that folder.'
}
Write-Host '=== SETUP COMPLETE (Zero changes to Windows network, Codex, Tailscale, or personal Chrome) ==='
