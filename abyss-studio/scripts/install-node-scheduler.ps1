<#
.SYNOPSIS
  Installs Windows Task Scheduler automation for Abyss Studio Đợt 2 (2-Machine Profiles).
.DESCRIPTION
  - laptop-catchup  : Triggers automatically At Logon (+30s delay) AND daily backup at 08:15 VN,
                      with StartWhenAvailable so missed windows catch up automatically when the laptop wakes.
  - pc247-overnight : Triggers daily during the overnight golden window (default 01:00 VN) with
                      Single-GPU Queue serialization and 1-day-ahead preparation.
.EXAMPLE
  .\install-node-scheduler.ps1 -Profile laptop-catchup
  .\install-node-scheduler.ps1 -Profile pc247-overnight -Time 01:00
  .\install-node-scheduler.ps1 -Profile laptop-catchup -DryRun
  .\install-node-scheduler.ps1 -Profile pc247-overnight -Uninstall
#>
[CmdletBinding()]
param(
  [ValidateSet('laptop-catchup', 'pc247-overnight')]
  [string]$Profile = 'laptop-catchup',
  [string]$Time = '01:00',
  [string]$BackupTime = '08:15',
  [switch]$DryRun,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$studioDir = Split-Path -Parent $PSScriptRoot
$wrapperPs1 = Join-Path $studioDir 'abyss.ps1'
if (-not (Test-Path -LiteralPath $wrapperPs1)) {
  throw "Khong tim thay $wrapperPs1"
}

if ($Profile -eq 'laptop-catchup') {
  $taskName = 'Abyss Studio Laptop Catch-up'
  $cliArgs = 'run --all-due --profile laptop-catchup'
  $desc = 'Abyss Studio Dot 2 (Laptop At Logon + Catch-up): tu check goi Pip & Plunk / Abyss, tu bat wireproxy + Muse neu thieu va noi tiep checkpoint khong trung lap.'
  $timeLimitMin = 30
} else {
  $taskName = 'Abyss Studio PC247 Overnight'
  $cliArgs = 'run --all-due --profile pc247-overnight --execute'
  $desc = 'Abyss Studio Dot 2 (PC 24/7 Overnight Single-GPU Queue): doc YouTube OAuth, kiem Muse, khoa hang doi 1 GPU va chuan bi truoc 1 ngay cho reukechuyen/Weather/Drama.'
  $timeLimitMin = 90
}

if ($Uninstall) {
  if ($DryRun) {
    Write-Output "[DRY-RUN] Se go task Windows: $taskName"
    exit 0
  }
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Da go lich Windows Task Scheduler: $taskName"
  exit 0
}

$psExe = (Get-Command powershell.exe -ErrorAction Stop).Source
$actionArg = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$wrapperPs1`" $cliArgs"

if ($DryRun) {
  Write-Output "[DRY-RUN] Profile      : $Profile"
  Write-Output "[DRY-RUN] Task Name    : $taskName"
  Write-Output "[DRY-RUN] Working Dir  : $studioDir"
  Write-Output "[DRY-RUN] Execute      : $psExe $actionArg"
  if ($Profile -eq 'laptop-catchup') {
    Write-Output "[DRY-RUN] Triggers     : AtLogOn (delay 30s) + Daily $BackupTime (StartWhenAvailable)"
  } else {
    Write-Output "[DRY-RUN] Triggers     : Daily $Time VN (StartWhenAvailable, Single-GPU Queue)"
  }
  exit 0
}

$currentUser = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
$action = New-ScheduledTaskAction -Execute $psExe -Argument $actionArg -WorkingDirectory $studioDir
if ($Profile -eq 'laptop-catchup') {
  $logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
  $logonTrigger.Delay = 'PT30S'
  $dailyTrigger = New-ScheduledTaskTrigger -Daily -At $BackupTime
  $triggers = @($logonTrigger, $dailyTrigger)
} else {
  $triggers = @(New-ScheduledTaskTrigger -Daily -At $Time)
}

$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes $timeLimitMin)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $triggers `
  -Principal $principal `
  -Settings $settings `
  -Description $desc `
  -Force | Out-Null

if ($Profile -eq 'laptop-catchup') {
  Write-Output "Da cai lich '$taskName' (At Logon +30s & du phong hang ngay $BackupTime VN) -> $wrapperPs1 $cliArgs"
} else {
  Write-Output "Da cai lich '$taskName' (hang dem luc $Time VN · Single-GPU Queue) -> $wrapperPs1 $cliArgs"
}
