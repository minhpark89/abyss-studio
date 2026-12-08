$ErrorActionPreference = 'Stop'
$name = 'Abyss Channel Monitor'
$script = (Resolve-Path (Join-Path $PSScriptRoot 'channel_observer.py')).Path
$python = (& python -c 'import sys;print(sys.executable)').Trim()
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
if (!(Test-Path -LiteralPath $pythonw)) { throw 'Missing pythonw.exe' }
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing -and $existing.Actions.Arguments -notlike "*$script*") { throw 'Task name already in use.' }
$action = New-ScheduledTaskAction -Execute $pythonw -Argument ('-X utf8 "' + $script + '"') -WorkingDirectory (Split-Path $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 14)
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $name
Get-ScheduledTaskInfo -TaskName $name | Select-Object TaskName,LastRunTime,NextRunTime
