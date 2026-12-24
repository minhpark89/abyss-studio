param([switch]$Accounts)
$ErrorActionPreference='Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$rtBase = Join-Path $repoRoot 'runtime'
foreach ($sub in @('git\cmd','node','python')) {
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
$nodeEnv = Join-Path $PSScriptRoot 'data\node-env.ps1'
if (Test-Path -LiteralPath $nodeEnv) { . $nodeEnv }

$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
$pythonExe = if ($pythonCmd) { $pythonCmd.Source } else { 'python' }
$updater = Join-Path $repoRoot 'update_app.py'
if (Test-Path (Join-Path $PSScriptRoot 'data/pending-app-update')) {
    & $pythonExe -X utf8 $updater --on-start
    if ($LASTEXITCODE -ne 0) { throw 'Abyss update failed.' }
}
$electronPath=Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electronPath)) {
    $researchRoot=if ($env:VIRAL_RESEARCH_ROOT) {$env:VIRAL_RESEARCH_ROOT} else {'E:\DROPSHIP\SHARE LAPTOP\VIRAL RESEARCH'}
    $electronPath=Join-Path $researchRoot 'repo\node_modules\electron\dist\electron.exe'
}
if(-not (Test-Path -LiteralPath $electronPath)){throw 'Không tìm thấy bộ chạy Abyss Desktop.'}
# The visible window is requested by the owner. Services are started hidden by
# desktop/services.cjs; no URL or Chrome profile is launched by this entry point.
$entry=if ($Accounts) {'desktop\accounts.cjs'} else {'desktop\main.cjs'}
$launchArgs = @('"'+(Join-Path $PSScriptRoot $entry)+'"')
if (-not $Accounts) { $launchArgs += '--main-menu' }
Start-Process -FilePath $electronPath -ArgumentList $launchArgs -WorkingDirectory $PSScriptRoot
