param(
    [string]$Time = '07:30',
    [string]$TaskName = 'Abyss Studio Daily Autopilot',
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Removed scheduled task: $TaskName"
    exit 0
}

$studioDir = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $studioDir 'scripts\run-daily-autopilot.mjs'
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source

$action = New-ScheduledTaskAction -Execute $nodeExe -Argument "`"$runner`"" -WorkingDirectory $studioDir
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 20)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'Abyss Studio 0-USD Daily Key Radar, Growth Compiler, AutoDream MEMORY.md & Semi-Auto Gate-1 Proposal Cycle' -Force | Out-Null
Write-Output "Installed Windows Task Scheduler job '$TaskName' running daily at $Time ($nodeExe $runner)"
