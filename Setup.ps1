param([switch]$BuildMuse, [switch]$Headless, [ValidatePattern('^[a-z0-9-]+$')][string]$Channel)
$ErrorActionPreference = 'Stop'
$studio = Join-Path $PSScriptRoot 'abyss-studio'
$runtime = Join-Path $studio 'data'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $runtime 'channel-board.json'))) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'seeds/channel-board.json') -Destination $runtime
}
$lockHash = (Get-FileHash (Join-Path $studio 'package-lock.json')).Hash
$lockStamp = Join-Path $studio 'node_modules/.abyss-lock'
Push-Location $studio
try {
    if (!(Test-Path $lockStamp) -or (Get-Content $lockStamp) -ne $lockHash -or !(Test-Path 'node_modules/proxy-chain/package.json')) {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
        Set-Content -LiteralPath $lockStamp -Value $lockHash -Encoding Ascii
    }
    if (!$Headless) {
        & node -e "require('electron')"
        if ($LASTEXITCODE -ne 0 -or !(Test-Path 'node_modules/electron/dist/electron.exe')) { throw 'Electron download failed' }
    }
} finally { Pop-Location }
$seedRoot = Join-Path $PSScriptRoot 'seeds/channels'
foreach ($seed in Get-ChildItem -Directory $seedRoot) {
    $folder = Join-Path $studio ('production/channels/' + $seed.Name)
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    foreach ($name in @('RENDER.md','checkpoint.json')) {
        $dest = Join-Path $folder $name
        if (!(Test-Path -LiteralPath $dest)) { [IO.File]::Copy((Join-Path $seed.FullName $name), $dest) }
    }
    if (!(Test-Path (Join-Path $folder 'CHECKPOINT.md'))) {
        & python -X utf8 (Join-Path $studio 'scripts/channel-checkpoint.py') save $seed.Name
        if ($LASTEXITCODE -ne 0) { throw "Could not initialize $($seed.Name)" }
    }
}
if ($Channel) {
    $cp = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $studio "production/channels/$Channel/checkpoint.json") | ConvertFrom-Json
    if ($cp.slug -cne $Channel) { throw 'Invalid channel' }
    $settings = Join-Path $runtime 'desktop-workspace.json'
    [IO.File]::WriteAllText($settings, (@{channel=$Channel} | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
if ($BuildMuse) {
    $out = Join-Path $studio 'research/muse-backends-2026-11-16/bin'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    Push-Location (Join-Path $PSScriptRoot 'gateway')
    try {
        & go build -trimpath -o (Join-Path $out 'muse2api-gateway-recovery.exe') './cmd/muse2api'
        if ($LASTEXITCODE -ne 0) { throw 'Go build failed' }
    } finally { Pop-Location }
}
Write-Host 'Abyss Studio is ready. Run .\Start.ps1 or .\Start.ps1 -Headless.'

