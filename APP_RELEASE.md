# Bàn giao ứng dụng Abyss Studio

Phiên bản **1.6.1** (hotfix ngày 25/12/2026, kế thừa trọn gói `1.6.0`): Bổ sung `Invoke-Native` an toàn PowerShell 5.1 trong `Upgrade-Node.ps1` để `git fetch`/`git pull`/`npm ci` ghi tiến trình ra `stderr` không bao giờ kích lỗi giả `NativeCommandError` trên Windows PowerShell 5.1.

Phiên bản **1.6.0** (phát hành ngày 25/12/2026) dùng repo `minhpark89/abyss-studio`, nhánh `main`, tag `v1.6.0`. Gồm: **Omni-Post Hub v1.6.0** (đăng 1 video ra đa nền tảng YouTube · Facebook Page · Facebook Cá nhân · TikTok · Instagram tùy chọn với thanh Platform Connect Dock + chấm đa nền tảng trên Lịch 7 ngày); **DPAPI Social Vault & Official API `$0`** (`social_vault.py`, `meta_reels_upload.py` FB `DRAFT`/`SCHEDULED` & IG khóa 2 bước, `tiktok_upload.py` API v2 `Inbox Draft`/`SELF_ONLY`, vá `308 Range` + backoff cho `youtube_draft_upload.py`); **4 Adapter AI Chrome Chỉ Nháp an toàn** (`headless: false`, chỉ Chrome riêng `draft_only`, cấm chạm `Profile 30/33`, tự dừng `AUTH_OR_CAPTCHA_STOP`); **Media Preflight + `cinema-band` 9:16 + auto `faststart`** (chỉ ghi `data/publish-cache/`, giữ nguyên ngôn ngữ audio); **Điều phối 2 PC Tailscale Fleet (`publish_destination` + CAS SHA-256)**; **Cải tổ toàn bộ bộ Logo & 64 biểu tượng vector** + **Giao diện Control Room 7+1 tối giản** + tự thay thế daemon cũ (`desktop/services.cjs`); và hook `check_longform_episode_diversity` cho `pip-and-plunk`. Nâng cấp trên mọi máy chỉ cần bấm đúp **`Update.cmd`** hoặc chạy `powershell -ExecutionPolicy Bypass -File .\Upgrade-Node.ps1`.

Phiên bản **1.5.5** (phát hành ngày 24/12/2026, kế thừa trọn gói `v1.5.1 → v1.5.4`) dùng repo `minhpark89/abyss-studio`, nhánh `main`, tag `v1.5.5`. Gồm: **Quy trình nâng cấp 1 chạm chuẩn (`Upgrade-Node.ps1` + `Update.cmd`)** không đụng Codex/Roblox/dữ liệu và tự tránh lỗi `EBUSY`/Admin/`GPUCache`; **Muse Account Manager v2** (bảng mật độ cao + thao tác hàng loạt); **Posting Shelf Auto-Sync + Hybrid Private-Draft API** (khóa cứng `private`); **vá đầy đủ Chrome & Proxy Hybrid Portable** (hiện đủ Chrome PC thật, giữ Chrome riêng trên ổ `E:`, `Open-Muse-API.ps1` tự giữ `hybrid`, cầu auth-proxy bền qua UAC `--do-not-de-elevate`, kiểm HTTPS chuẩn cho proxy HTTP thường không cần SOCKS5); và **Bộ cập nhật Zero-Kill** + hook kiểm toàn vẹn Shorts/YPP. Nâng cấp trên mọi máy chỉ cần bấm đúp **`Update.cmd`** hoặc chạy `powershell -ExecutionPolicy Bypass -File .\Upgrade-Node.ps1`.

Phiên bản 1.2.2 (phát hành ngày 15/12/2026, kế thừa 1.2.1) dùng repo `minhpark89/abyss-studio`, nhánh `main`, tag `v1.2.2`. Bổ sung Kênh #6 **Drama & Action Lab (`drama-action`)** trong `seeds/channels/` + Radar seeds, bảng cấu hình giọng cảm xúc riêng 6 kênh (`config/voice-presets.json`), bản vá giọng sạch (`voice_director.py` & `voice_master.py` tắt tiếng thở giả), và tự mở Firewall chỉ riêng Tailscale (`100.64.0.0/10`) cho cổng `4320` trong `Setup-PC247-Node.ps1` + `Connect-PC247-Fleet.ps1`. Mã commit đang cài xem bằng `git rev-parse --short HEAD` trong thư mục clone. Menu khay hệ thống hiển thị phiên bản desktop.

## Cài Windows và chọn kênh

Cài Git, Node.js 22.12 trở lên và Python 3.11 trở lên. Chạy trong PowerShell:

```powershell
git clone https://github.com/minhpark89/abyss-studio.git
cd abyss-studio
powershell -ExecutionPolicy Bypass -File .\Setup.ps1 -Channel robolox
powershell -ExecutionPolicy Bypass -File .\Start.ps1
```

Máy đã clone bản trước 1.1.0 dùng `git pull --ff-only origin main` một lần khi đã hoàn tất công việc và các dịch vụ đã dừng, rồi chạy Setup. Đổi `robolox` thành slug được giao cho từng máy. Bỏ tham số `-Channel` ở lần cài đầu để mở tổng quan. Thiết lập này chọn màn hình ban đầu. Một người có quyền sử dụng máy vẫn có thể chuyển kênh trong app.

Trên máy Roblox, chuyển riêng bộ Director, asset và ZIP duyệt qua ổ dùng chung, cài Roblox Studio và MCP theo hướng dẫn bộ dựng. Bắt đầu phiên Codex bằng `.\abyss-studio\Open-Channel.ps1 robolox`. Với ZIP duyệt RB012, chạy `python -X utf8 roblox_director/tools/handoff.py receive "D:/ban-giao/review.zip" abyss-studio` từ gốc clone. Lệnh kiểm nội dung và gắn phòng xem vào đúng checkpoint. Mỗi máy cấp quyền tài khoản của chính nó.

## Cập nhật sau mỗi lần phát hành

Bấm chuột phải biểu tượng Abyss trong khay hệ thống → **Cập nhật Abyss Studio**, hoặc bấm đúp `Update.cmd` trong thư mục clone. Trình cập nhật tải commit mới từ nhánh main. Khi dịch vụ còn chạy, nó lưu commit chờ cài. Sau khi các phiên hoàn tất, khởi động lại Windows rồi mở Abyss bằng Start.ps1 hoặc Open-Abyss.cmd. Lần mở này cài bản đã tải trước khi chạy app. Có thể dùng `git rev-parse --short HEAD` để đối chiếu với GitHub.

Nếu Git báo xung đột, giữ nguyên bản cục bộ, đối chiếu tệp có sửa rồi chạy lại cập nhật. Bộ cài chỉ khởi tạo hồ sơ kênh còn thiếu. Video, dữ liệu công việc, Chrome, Google và khóa truy cập thuộc máy vận hành. Để xem quyết định duyệt từ một PC khác, chuyển riêng gói duyệt và biên nhận của đúng kênh. Các máy dùng chung bản phát hành vẫn có tiến độ cục bộ riêng.

## Phát hành từ máy nguồn

Kiểm tra bản 1.1.0 trên Windows đã mở được năm hồ sơ kênh, nhận gói duyệt RB012 và đọc được MP4 từ phòng duyệt. Thử nâng cấp từ commit `7f49205` giữ nguyên nội dung checkpoint đã sửa và tệp dữ liệu riêng. Phép thử dùng các thư mục cài đặt độc lập trên PC nguồn.

Workspace sản xuất của máy nguồn là `E:\YOUTUBE`. Các phiên cùng sửa mã app tại `abyss-studio/`. Thư mục `abyss-studio-github/` trên máy nguồn là checkout đóng gói. Các PC nhận bản dùng một clone và chạy app tại đó.

Phiên phụ trách phát hành đối chiếu thay đổi trên đĩa với GitHub, đưa mã chạy và phụ thuộc cần thiết sang checkout, cập nhật version trong package, lockfile, desktop/release.json và sổ này. Chỉ đưa mẫu khởi tạo đã rút gọn vào `seeds/`. Kiểm diff và bí mật trước khi commit, chạy Verify.ps1 trên bản cài sạch, rồi đối chiếu commit nhánh và tag sau khi được chủ kênh giao phát hành. Ghi tiến độ từng tập vào hồ sơ riêng của kênh.
