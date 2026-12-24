param(
    [switch]$BuildMuse,
    [switch]$Headless,
    [ValidatePattern('^[a-z0-9-]+$')][string]$Channel,
    [string]$DataDir,
    [ValidateSet('standalone','hub','worker','hybrid')][string]$Role
)
$ErrorActionPreference = 'Stop'
foreach ($rtBase in @((Join-Path $PSScriptRoot 'runtime'), (Join-Path (Split-Path $PSScriptRoot -Parent) 'runtime'))) {
    foreach ($sub in @('node','python')) {
        $cand = Join-Path $rtBase $sub
        if ((Test-Path -LiteralPath $cand) -and ($env:PATH -notlike "*$cand*")) {
            $env:PATH = "$cand;$env:PATH"
        }
    }
}
$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
$pythonExe = if ($pythonCmd) { $pythonCmd.Source } else { 'python' }
$studio = Join-Path $PSScriptRoot 'abyss-studio'
$dataRoot = if ($DataDir) { [IO.Path]::GetFullPath($DataDir) } elseif ($env:ABYSS_DATA_DIR) { [IO.Path]::GetFullPath($env:ABYSS_DATA_DIR) } else { $studio }
if ($DataDir) { $env:ABYSS_DATA_DIR = $dataRoot }
if ($Role) { $env:ABYSS_ROLE = $Role }
$runtime = Join-Path $dataRoot 'data'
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
    $folder = Join-Path $dataRoot ('production/channels/' + $seed.Name)
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    foreach ($name in @('RENDER.md','checkpoint.json','WORKFLOW.md','AGENTS.md')) {
        $src = Join-Path $seed.FullName $name
        $dest = Join-Path $folder $name
        if ((Test-Path -LiteralPath $src) -and !(Test-Path -LiteralPath $dest)) { [IO.File]::Copy($src, $dest) }
    }
    if (!(Test-Path (Join-Path $folder 'CHECKPOINT.md'))) {
        & $pythonExe -X utf8 (Join-Path $studio 'scripts/channel-checkpoint.py') save $seed.Name
        if ($LASTEXITCODE -ne 0) { throw "Could not initialize $($seed.Name)" }
    }
}
if ($Channel) {
    $cp = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $dataRoot "production/channels/$Channel/checkpoint.json") | ConvertFrom-Json
    if ($cp.slug -cne $Channel) { throw 'Invalid channel' }
    $settings = Join-Path $runtime 'desktop-workspace.json'
    [IO.File]::WriteAllText($settings, (@{channel=$Channel} | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
if ($DataDir -or $Role) {
    $nodeCfg = Join-Path $runtime 'node-role.json'
    $payload = @{role=if ($Role) { $Role } else { 'standalone' }; data_dir=$dataRoot}
    [IO.File]::WriteAllText($nodeCfg, ($payload | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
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

