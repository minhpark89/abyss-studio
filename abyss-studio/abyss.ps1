<#
.SYNOPSIS
  Unified Abyss Studio CLI wrapper (loads data\node-env.ps1 automatically if present).
.EXAMPLE
  .\abyss.ps1 status
  .\abyss.ps1 run --all-due --profile laptop-catchup --dry-run
#>
$ErrorActionPreference = 'Stop'
$studioDir = $PSScriptRoot
$nodeEnv = Join-Path $studioDir 'data\node-env.ps1'
if (Test-Path -LiteralPath $nodeEnv) {
  . $nodeEnv
}
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
& $nodeExe (Join-Path $studioDir 'scripts\abyss-cli.mjs') @args
exit $LASTEXITCODE
