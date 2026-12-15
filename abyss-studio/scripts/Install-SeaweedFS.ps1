<#
.SYNOPSIS
  Install or start native Windows SeaweedFS (weed.exe, Apache-2.0, 0 USD self-hosted CAS/S3)
  for Abyss Hub. Never downloads paid/cloud services.
#>
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AbyssStudio\SeaweedFS'),
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AbyssStudio\SeaweedFS\data'),
    [int]$FilerPort = 8888,
    [int]$S3Port = 8333,
    [switch]$Download,
    [switch]$Start
)
$ErrorActionPreference = 'Stop'
$weedExe = Join-Path $InstallDir 'weed.exe'
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

if ($Download -and -not (Test-Path -LiteralPath $weedExe)) {
    Write-Host 'Fetching latest official SeaweedFS Windows amd64 release metadata...'
    $release = Invoke-RestMethod 'https://api.github.com/repos/seaweedfs/seaweedfs/releases/latest' -Headers @{'User-Agent'='Abyss-Studio'}
    $asset = $release.assets | Where-Object { $_.name -eq 'windows_amd64.zip' } | Select-Object -First 1
    if (-not $asset) { throw 'Could not find windows_amd64.zip in latest SeaweedFS release.' }
    $zipPath = Join-Path $InstallDir 'windows_amd64.zip'
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipPath -UseBasicParsing
    Expand-Archive -Path $zipPath -DestinationPath $InstallDir -Force
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $weedExe)) { throw 'weed.exe not found after extracting archive.' }
    Write-Host "Installed SeaweedFS $($release.tag_name) -> $weedExe"
}

if (-not (Test-Path -LiteralPath $weedExe)) {
    Write-Host "weed.exe is not installed yet. Run with -Download to install SeaweedFS (Apache-2.0, 0 USD) into $InstallDir."
    Write-Host "Note: Abyss Studio CAS already works out-of-the-box on local NVMe without weed.exe."
    exit 0
}

if ($Start) {
    $args = @(
        'server',
        "-dir=$DataDir",
        '-ip=127.0.0.1',
        '-ip.bind=127.0.0.1',
        '-filer',
        "-filer.port=$FilerPort",
        '-s3',
        "-s3.port=$S3Port",
        '-volume.max=30'
    )
    $proc = Start-Process -FilePath $weedExe -ArgumentList $args -WindowStyle Hidden -PassThru
    Write-Host "SeaweedFS started (PID $($proc.Id)) | Filer: http://127.0.0.1:$FilerPort | S3: http://127.0.0.1:$S3Port"
    Write-Host "Set ABYSS_SEAWEEDFS_URL=http://127.0.0.1:$FilerPort to mirror Abyss CAS to SeaweedFS."
} else {
    Write-Host "SeaweedFS ready at $weedExe. Pass -Start to launch the local CAS/S3 server."
}
