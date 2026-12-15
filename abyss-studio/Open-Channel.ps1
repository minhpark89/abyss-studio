param(
    [Parameter(Mandatory, Position=0)]
    [ValidatePattern('^[a-z0-9-]+$')]
    [string]$Channel,
    [Parameter(Position=1)]
    [string]$Task = 'Đọc MEMORY.md, WORKFLOW.md và trạng thái hiện hành rồi tiếp tục việc kế tiếp trong phạm vi đã duyệt.'
)
$ErrorActionPreference = 'Stop'
if ($env:ABYSS_BACKGROUND_CHANNEL -and $env:ABYSS_BACKGROUND_CHANNEL -cne $Channel) { throw 'Open a separate terminal for this channel.' }
$dataRoot = if ($env:ABYSS_DATA_DIR) { [IO.Path]::GetFullPath($env:ABYSS_DATA_DIR) } else { $PSScriptRoot }
$channelDir = Join-Path $dataRoot "production/channels/$Channel"
$checkpoint = Get-Content -LiteralPath (Join-Path $channelDir 'checkpoint.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($checkpoint.slug -cne $Channel) { throw 'Sai mã kênh trong checkpoint.' }
$activeSlice = "Tập hiện hành: $($checkpoint.episode) — $($checkpoint.title) | Trạng thái: $($checkpoint.status) | Việc kế: $($checkpoint.next)"
$brief = "Phiên riêng cho $($checkpoint.name) ($Channel). $activeSlice. Codex đã tự nạp AGENTS.md gốc và AGENTS.md của kênh. Chỉ đọc MEMORY.md + WORKFLOW.md trước (tra CHECKPOINT.md/RENDER.md theo đúng mục khi cần, không đọc trọn lịch sử cũ). Dùng API cục bộ cho số liệu/Muse và withChannelPage ($Channel) cho QA web; giữ Chrome cá nhân cho chủ kênh. $Task"
$priorChannel = $env:ABYSS_BACKGROUND_CHANNEL
$priorCodeDir = $env:ABYSS_CODE_DIR
try {
    $env:ABYSS_BACKGROUND_CHANNEL = $Channel
    $env:ABYSS_CODE_DIR = $PSScriptRoot
    & codex.cmd --disable daemon_auto_start -C $channelDir $brief
    $result = $LASTEXITCODE
} finally {
    $env:ABYSS_BACKGROUND_CHANNEL = $priorChannel
    $env:ABYSS_CODE_DIR = $priorCodeDir
}
exit $result
