param([switch]$Accounts)
$ErrorActionPreference='Stop'
$updater = Join-Path (Split-Path -Parent $PSScriptRoot) 'update_app.py'
if (Test-Path (Join-Path $PSScriptRoot 'data/pending-app-update')) {
    & python -X utf8 $updater --on-start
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
