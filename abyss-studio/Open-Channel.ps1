param(
    [Parameter(Mandatory, Position=0)]
    [ValidatePattern('^[a-z0-9-]+$')]
    [string]$Channel,
    [Parameter(Position=1)]
    [string]$Task = 'Đọc bàn giao và tiếp tục việc kế tiếp trong phạm vi đã duyệt.'
)
$ErrorActionPreference = 'Stop'
if ($env:ABYSS_BACKGROUND_CHANNEL -and $env:ABYSS_BACKGROUND_CHANNEL -cne $Channel) { throw 'Open a separate terminal for this channel.' }
$channelDir = Join-Path $PSScriptRoot "production/channels/$Channel"
$checkpoint = Get-Content -LiteralPath (Join-Path $channelDir 'checkpoint.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($checkpoint.slug -cne $Channel) { throw 'Sai mã kênh trong checkpoint.' }
$rules = Join-Path (Split-Path -Parent $PSScriptRoot) 'AGENTS.md'
$brief = "Phiên riêng cho $($checkpoint.name) ($Channel). Đọc $rules, CHECKPOINT.md và RENDER.md trong thư mục kênh. Chủ kênh đang dùng Chrome cá nhân. Dùng API cho số liệu và Muse. Khi cần thao tác web dùng withChannelPage ở abyss-studio/lib/channel-browser.js hoặc scripts/channel-browser.mjs với mã $Channel. Giữ chuột, bàn phím và các tab của chủ kênh cho chủ kênh sử dụng. $Task"
$priorChannel = $env:ABYSS_BACKGROUND_CHANNEL
try {
    $env:ABYSS_BACKGROUND_CHANNEL = $Channel
    & codex.cmd -C $channelDir $brief
    $result = $LASTEXITCODE
} finally {
    $env:ABYSS_BACKGROUND_CHANNEL = $priorChannel
}
exit $result
