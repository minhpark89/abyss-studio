param(
    [switch]$Headless,
    [string]$DataDir,
    [ValidateSet('standalone','hub','worker','hybrid')][string]$Role,
    [string]$HubUrl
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
if ($HubUrl) { $env:ABYSS_HUB_URL = $HubUrl }
if ($Headless) {
    & $pythonExe -X utf8 (Join-Path $PSScriptRoot 'update_app.py') --on-start --headless
    if ($LASTEXITCODE -ne 0) { throw 'Update failed' }
}
if (-not (Test-Path -LiteralPath (Join-Path $dataRoot 'data/channel-board.json'))) {
    & (Join-Path $PSScriptRoot 'Setup.ps1') -Headless
}
if (($env:ABYSS_ROLE -in @('worker','hybrid')) -and $env:ABYSS_HUB_URL) {
    Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList 'scripts/fleet-worker.mjs' -WorkingDirectory $studio -WindowStyle Hidden
}
Push-Location $studio
try {
    if ($Headless) {
        Write-Host 'Abyss Studio: http://127.0.0.1:4320/fieldnotes'
        & node native-server.js
    } else {
        & (Join-Path $studio 'Open-Muse-API.ps1')
    }
} finally { Pop-Location }

