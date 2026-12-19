<#
.SYNOPSIS
  1-Click Laptop -> PC 24/7 (desktop-i7k27on / 100.65.133.58) Tailscale Fleet Connector.
.DESCRIPTION
  Verifies Tailscale LAN latency to PC 24/7, checks Abyss Hub port 4320 health,
  and optionally launches this Laptop as a Burst Worker joining PC 24/7's Lease Queue.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\Connect-PC247-Fleet.ps1
  powershell -ExecutionPolicy Bypass -File .\Connect-PC247-Fleet.ps1 -StartBurstWorker -Token "<fleet-token>"
#>
[CmdletBinding()]
param(
  [string]$Pc247Host = '100.65.133.58',
  [int]$Port = 4320,
  [string]$NodeId = 'laptop-burst',
  [string]$Token = $env:ABYSS_FLEET_TOKEN,
  [switch]$StartBurstWorker
)

$ErrorActionPreference = 'Stop'
$studioRoot = Split-Path -Parent $PSScriptRoot
$hubUrl = "http://${Pc247Host}:${Port}"

Write-Host "=== Ket noi Laptop -> PC 24/7 Fleet Hub ($hubUrl) ===" -ForegroundColor Cyan

# 1. Tailscale ping check
if (Get-Command tailscale -ErrorAction SilentlyContinue) {
  Write-Host "[1/3] Do do tre Tailscale toi $Pc247Host..." -ForegroundColor Cyan
  & tailscale ping -c 2 $Pc247Host
} else {
  Write-Host "[WARN] Khong tim thay lenh tailscale tren PATH." -ForegroundColor Yellow
}

# 2. Probe Abyss Hub HTTP runtime
Write-Host "`n[2/3] Kiem tra Abyss Studio Hub tai $hubUrl/api/studio/runtime ..." -ForegroundColor Cyan
try {
  $resp = Invoke-WebRequest -UseBasicParsing -Uri "$hubUrl/api/studio/runtime" -TimeoutSec 4
  Write-Host "[OK] PC 24/7 Hub da san sang (HTTP $($resp.StatusCode))!" -ForegroundColor Green
  Write-Host "     Mo trinh duyet Laptop toi: $hubUrl/control-room#fleet" -ForegroundColor Green
} catch {
  Write-Host "[CHUA MO CONG 4320] $($_.Exception.Message)" -ForegroundColor Yellow
  Write-Host "Tren PC 24/7 (desktop-i7k27on), hay chay:" -ForegroundColor Yellow
  Write-Host "  1) Start.ps1 -Role hybrid -HubUrl http://127.0.0.1:4320" -ForegroundColor Gray
  Write-Host '  2) (Neu bi Firewall chan, Run as Admin): netsh advfirewall firewall add rule name="Abyss Studio Tailscale Hub" dir=in action=allow protocol=TCP localport=4320 remoteip=100.64.0.0/10' -ForegroundColor Gray
  exit 1
}

# 3. Optional Burst Worker mode on Laptop
if ($StartBurstWorker) {
  $savedTokenFile = Join-Path $env:LOCALAPPDATA 'AbyssStudio\Fleet\pc247-hub-token.json'
  if (-not $Token -and (Test-Path -LiteralPath $savedTokenFile)) {
    $env:ABYSS_FLEET_TOKEN_FILE = $savedTokenFile
  } elseif ($Token) {
    $env:ABYSS_FLEET_TOKEN = $Token
  } else {
    Write-Host "[CAN TOKEN] Truyen -Token '<fleet-token>' (copy tu tab Doi may tren PC 24/7) de chay Laptop Burst Worker." -ForegroundColor Yellow
    exit 2
  }
  Write-Host "`n[3/3] Khoi chay Laptop Burst Worker ($NodeId -> $hubUrl)..." -ForegroundColor Cyan
  $env:ABYSS_ROLE = 'worker'
  $env:ABYSS_NODE_ID = $NodeId
  $env:ABYSS_HUB_URL = $hubUrl
  $env:ABYSS_CAPABILITIES = 'gpu:nvenc,roblox,codex,qa,radar,voice,review-media'
  $env:ABYSS_WORK_STEALING = '1'
  $env:ABYSS_AUTO_UPDATE = '0'
  & node.exe (Join-Path $studioRoot 'scripts\fleet-worker.mjs')
} else {
  Write-Host "`n[3/3] San sang! De bat Laptop lam Burst Worker phu render cung PC 24/7, chay them -StartBurstWorker -Token '<token>'." -ForegroundColor Green
}
