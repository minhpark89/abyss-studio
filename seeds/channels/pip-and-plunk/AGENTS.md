# Pip & Plunk — Quy tắc kênh (`pip-and-plunk`)

Loạt hoạt hình mô phỏng vật lý 2D/3D mã `PP` (phim dài 4K60) & `PPS` (Shorts dọc 60fps), thị trường **US (`en-US`)**.

## Khởi đầu phiên & Chọn Engine (Bắt buộc)
- Đọc theo thứ tự: `MEMORY.md`, `WORKFLOW.md`, **`ENGINE_FORM.md`** và phần hiện hành của `checkpoint.json`; chỉ tra `RENDER.md` khi cần đối chiếu lịch sử thiết kế cũ.
- **Phim dài mới (`PP14+` — Nguồn doanh thu RPM Mỹ chính):**
  - Dựng 100% qua **`engine-long/build_episode.py`** theo quy trình 4 chặng khóa cổng (`sim` → `audio` khóa `locked_aac_packet_hash` → `proxy` 720p30 duyệt `review.html` → `master` 4K60 NVENC + `verify` + `package`), chỉ soạn `episode.json` (+ 0–5 `scenes/*.js` mới).
  - **Nội dung chủ lực đã chốt:** Họ **`Paradox Chambers`** (`engine-long/primitives/paradox.js`: `y_chamber_overflow`, `tri_clock_wheel`, `tri_balance_dial`, tham chiếu mẫu `engine-long/templates/paradox-showcase/`) — biến cặp đối cực thành phương án thứ 3/4 siêu thực (`HOT/COLD/MAYBE/GLITCH`, `DAY/NIGHT/TWILIGHT`, `NEGATIVE/PARADOX/POSITIVE`), bảng tỷ số phe trực tiếp + cao trào tràn **1,200–1,500+ bi** như pháo hoa + bìa chia đôi **`1 Ball vs 1,500+ Balls`** — xen kẽ 7 họ vật lý sẵn có (tổng **8 họ / 27 kiểu mô phỏng**).
  - **Thời lượng & Giờ vàng Mỹ:** Mặc định **24 màn = `08:11.5` (`491.5s >= 480s`)** để mở mid-roll (`--strict-midroll`, tự xuất 3 mốc chèn quảng cáo); lịch đăng US **`04:00–05:00 VN`** (Thứ Ba / Thứ Tư / Thứ Sáu).
- **Shorts mới (`PPS28+` — Phễu kéo Sub & `Related Video`):**
  - Dựng 100% qua **`engine-shorts/build_short.py`** với thư mục spec tối giản 3–4 tệp (`short.json`, `state.js`, `scene.js`, tùy chọn `assert.py`).
  - **Xoay vòng 4 trụ cột (cấm đăng 2 tập cùng họ liên tiếp):**
    1. `isometric-floor-seal` *(mẫu `15.0s` 2 hiệp Vuông → Chữ thập lấp kín 100% đồng phẳng `0.000mm`, 4 kiểu sàn)*
    2. `isometric-rainbow-grid` *(mẫu `15.0s` 3 hồi Sóng chéo → Sóng tỏa tâm nút kẹo + 2 nhân vật mắt thò đội vương miện, 4 bảng màu)*
    3. `ceramic-morph-starter` *(gốm vỡ/nở hoa biểu tượng)*
    4. `musical-marbles` *(bi cầu vồng chơi nhạc có chữ đếm `1..N MARBLES`)*
  - **Độ dài chuẩn YPP & Sub:** **70% ở mức `12–22s`** (2–3 nhịp tiến hóa có cao trào rõ), tối đa **30%** vòng lặp tinh gọn `6.5–9s`. Luôn gắn `related_video_id` trỏ tập dài mới nhất, hẹn lịch US **`03:00 / 06:00 / 09:00 VN`**.
- **Luật cứng An toàn Bật Kiếm Tiền (YPP · Anti-Inauthentic 2026):**
  - **Cấm đẻ hàng loạt kiểu chỉ đổi màu (No Color-Swap Reskins):** mỗi Short mới bắt buộc đổi ít nhất **2/3 yếu tố** (hình học/biên dạng lỗ + cơ chế chuyển động vật lý + diễn biến/twist).
  - Dùng **100% âm thanh tự tổng hợp (`sound.py`)**; luôn lưu giữ `backup_projects/{id}.blend` (`0.000mm`) + `{id}-sources.zip` làm hồ sơ chứng minh sáng tạo gốc YPP.
- **Cấm nhân bản nguồn cũ & Zero-Hardcode:** Tuyệt đối **không** copy-paste 47–57 tệp từ `PP12-flat-v8/`, `PP13-flat-v1/`, `shorts-dec16/` hay import từ `physics-shorts/`. Cấm nhúng cứng mã tập/màn vào `engine-shorts/` hoặc `engine-long/`; không sửa các thư mục tập lịch sử.
- Nếu chạy lệnh dạng "Tạo tập mới cho niche …" hoặc "Chạy niche …", đọc `codex-video-factory/AGENTS.md`, `niches/<niche>/niche.json` và `codex-video-factory/REPO_REGISTRY.json`, ghi `execution_trace.json` trong repo đó rồi cập nhật checkpoint kênh sau khi kiểm bản xuất.

## Kiểm chứng, An toàn & Bàn giao
- Mọi capture và kiểm phát chỉ dùng `withChannelPage('pip-and-plunk', 'app', ...)` — cấm mở Chrome cá nhân hay chạm `Profile 30/33/35`.
- **Dựng thẳng vào đích & cấm bỏ qua hồ sơ YPP:** Mọi bản Short bàn giao phải chạy `build_short.py --out production/episodes/<ID> --stage all` (tuyệt đối **không** dùng `--skip-blend --skip-archive` cho bản giao, không build ở thư mục phụ rồi chỉ copy lẻ `delivery/` khiến `qa/` và `backup_projects/` lệch SHA).
- **Cấm lách cổng QA & lỗi hệ tọa độ:**
  - Mọi tệp spec (`short.json`, `state.js`, `scene.js`, `assert.py`) phải là **UTF-8 không BOM**; bộ đếm tiếng Anh phải đúng số ít/số nhiều (`1 RING`, cấm `1 RINGS`).
  - Trong `engine-shorts/web/world.js` (hệ **Z-up**), `torus()` mặc định nằm **ngang trong mặt phẳng XY** — không xoay `rotation.x`/`rotation.y = Math.PI/2` trừ khi chủ đích dựng vòng đứng.
  - Cấm ép `frame === frames - 1 ? 0 : frame` để gian lận `loop_seam_mae` (`delivery.py` chặn bước nhảy đuôi `tail_jump_mae`), cấm dùng mảng hằng trong `assert_flush_seal([...]*N)` hay hardcode `geometry_checks` (bắt buộc đo từ `tracks` bằng `assert_dynamic_no_overlap` và `assert_tracked_flush_seal`).
  - Cấm hardcode mã tập dài cụ thể (như `PP19`) bên trong mã lõi `engine-shorts/`.
- Kiểm trực tiếp khung hình MP4 (bìa, khung cao điểm twist, khung chuyển động giao nhau, khung khép vòng), nghe thử `foley.wav`, độ lớn âm lượng (LUFS/True-Peak), đồng bộ va chạm, phát thử Chromium `0` khung rớt và đủ gói đăng `en-US` cục bộ trước khi bàn giao.
- Trước khi dừng phiên: `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save pip-and-plunk` và `python -X utf8 abyss-studio/scripts/channel-checkpoint.py check pip-and-plunk`.
