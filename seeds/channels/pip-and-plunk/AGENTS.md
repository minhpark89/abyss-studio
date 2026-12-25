# Pip & Plunk — Quy tắc kênh (`pip-and-plunk`)

Loạt hoạt hình mô phỏng vật lý 2D/3D mã `PP` (phim dài 4K60) & `PPS` (Shorts dọc 60fps), thị trường **US (`en-US`)**.

## Khởi đầu phiên & Chọn Định dạng Linh hoạt (Bắt buộc)
- Đọc theo thứ tự: `MEMORY.md`, **`VIRAL_PLAYBOOK.md`**, **`CODEX_3D_PROMPT_KIT.md`**, `WORKFLOW.md`, **`ENGINE_FORM.md`** và phần hiện hành của `checkpoint.json`; chỉ tra `RENDER.md` khi cần đối chiếu lịch sử thiết kế cũ.
- **Phim dài mới (`PP21+` — Nguồn doanh thu RPM Mỹ chính · Tiến hóa Đa dạng Linh hoạt):**
  - Dựng 100% qua **`engine-long/build_episode.py`** theo quy trình 4 chặng khóa cổng (`sim` → `audio` khóa `locked_aac_packet_hash` → `proxy` 720p30 + 3 bìa `cover_studio.mjs` duyệt `review.html` → `master` 4K60 NVENC + `verify` + `package`), soạn `episode.json` (+ 0–5 `scenes/*.js` mới).
  - **Bắt buộc chọn & xoay vòng 6 định dạng kịch bản linh hoạt (`show_format` trong `VIRAL_PLAYBOOK.md`, cấm 2 tập dài liên tiếp trùng `show_format`):**
    1. `tournament-bracket` *(Giải vô địch 8–16 vũ khí loại trực tiếp `winner:<id>` + màn wildcard)*
    2. `gauntlet-evolution` *(Hành trình vượt ải biến dị đa thế giới: thoát vòng băng → đấu Boss vũ khí → tranh lãnh thổ → hầm nghịch lý)*
    3. `faction-war-league` *(Cúp 4 phe RED/CYAN/GOLD/VIOLET thi đấu hỗn hợp nhiều môn tính tổng điểm)*
    4. `paradox-experiment-lab` *(Thí nghiệm nghịch lý & quy mô cực đại `1 vs 1,500+` / `HOT/COLD/MAYBE/GLITCH`)*
    5. `audio-physics-odyssey` *(Giao hưởng vật lý đa nhạc cụ — mỗi chương đổi nhạc cụ, cơ chế & biome)*
    6. `custom-viral-lab` *(Ra mắt cơ chế vật lý hoàn toàn mới qua `scenes/*.js` — **bắt buộc tối thiểu 1/4 tập dài**)*
  - **Luật cứng Chống lặp & Hợp đồng Trial → Full (`engine-long/creative_guard.py` khóa cứng):**
    - Tuyệt đối **cấm** nhồi 3–5 màn liên tiếp cùng 1 họ primitive (như lỗi 5 màn `ring_escape_midi` ở `PP20 trial-v1`), cấm 2 màn liền kề trùng cả cơ chế lẫn `theme`.
    - Bản thử 2 phút (`act_role: "trial_act1"`): tối thiểu **≥ 2 cơ chế khác nhau** (bản dài ≥ 8:00: **≥ 3 cơ chế**, không cơ chế nào vượt 45%), tối thiểu **≥ 3 biome khác nhau** trong 8 biome (`midnight`, `plum`, `obsidian`, `crimson`, `emerald`, `arctic`, `solar`, `slate`), và **≥ 2 màu âm/nhạc cụ**.
    - **Cấm "chốt sổ sớm" trên bản thử 2 phút:** Trial 2 phút là **Hồi 1 mở màn**, không đặt tên chương `"Final/Finale"` và không tiêu hết con số hứa hẹn trên tiêu đề (VD tiêu đề `100 Rings` thì trial chỉ đi hết Hồi 1 rồi để mở cho bản dài 4K60 giữ nguyên toàn bộ màn đầu).
    - **Bìa 3 biến thể mượt không răng cưa:** Dùng `engine-long/cover_studio.mjs` xuất `thumbnail-{A,B,C}.jpg` + `160x90` (vệt đuôi vector mượt, cấm ghép 48 `world.beam()` rời rạc gây răng cưa, cấm chia đôi tương phản yếu kiểu `1 vs 6`).
    - Cấm tắt `creative_diversity` qua `qa_overrides` cho bất kỳ tập thực tế nào của kênh.
  - **Thời lượng & Giờ vàng Mỹ:** Bản hoàn chỉnh **`08:11 – 12:00` (`>= 480s`, `--strict-midroll`)** để mở 3–4 mốc mid-roll tự động; lịch đăng US **`04:00–05:00 VN`** (Thứ Ba / Thứ Tư / Thứ Sáu).
- **Shorts mới (`PPS28+` — Phễu kéo Sub & `Related Video`):**
  - Dựng 100% qua **`engine-shorts/build_short.py`** với thư mục spec tối giản 3–4 tệp (`short.json`, `state.js`, `scene.js`, tùy chọn `assert.py`).
  - **Xoay vòng 4 trụ cột (cấm đăng 2 tập cùng họ liên tiếp):**
    1. `isometric-floor-seal` *(mẫu `15.0s` 2 hiệp Vuông → Chữ thập lấp kín 100% đồng phẳng `0.000mm`, 4 kiểu sàn)*
    2. `isometric-rainbow-grid` *(mẫu `15.0s` 3 hồi Sóng chéo → Sóng tỏa tâm nút kẹo + 2 nhân vật mắt thò đội vương miện, 4 bảng màu)*
    3. `ceramic-morph-starter` *(gốm vỡ/nở hoa biểu tượng)*
    4. `musical-marbles` *(bi cầu vồng chơi nhạc có chữ đếm `1..N MARBLES`)*
  - **Độ dài chuẩn YPP & Sub:** **70% ở mức `12–22s`** (2–3 nhịp tiến hóa có cao trào rõ), tối đa **30%** vòng lặp tinh gọn `6.5–9s`. Luôn gắn `related_video_id` trỏ tập dài mới nhất, hẹn lịch US **`03:00 / 06:00 / 09:00 VN`**.
- **Luật cứng An toàn Bật Kiếm Tiền (YPP · Anti-Inauthentic 2026):**
  - **Cấm đẻ hàng loạt kiểu chỉ đổi màu (No Color-Swap Reskins):** mỗi Short mới đổi ít nhất **2/3 yếu tố** (hình học + chuyển động + twist); mỗi tập dài mới phải khai báo `episode_novelty` và xoay `show_format` + biome + cơ chế.
  - Dùng **100% âm thanh tự tổng hợp** (`sound.py` / `engine-long/audio.py`); luôn lưu giữ `backup_projects/{id}.blend` (`0.000mm`) + `{id}-sources.zip` làm hồ sơ chứng minh sáng tạo gốc YPP.
- **Cấm nhân bản nguồn cũ & Zero-Hardcode:** Tuyệt đối **không** copy-paste 47–57 tệp từ `PP12-flat-v8/`, `PP13-flat-v1/`, `shorts-dec16/` hay import từ `physics-shorts/`. Cấm nhúng cứng mã tập/màn vào `engine-shorts/` hoặc `engine-long/`; không sửa các thư mục tập lịch sử.
- Nếu chạy lệnh dạng "Tạo tập mới cho niche …" hoặc "Chạy niche …", đọc `codex-video-factory/AGENTS.md`, `niches/<niche>/niche.json` và `codex-video-factory/REPO_REGISTRY.json`, ghi `execution_trace.json` trong repo đó rồi cập nhật checkpoint kênh sau khi kiểm bản xuất.

## Kiểm chứng, An toàn & Bàn giao
- Mọi capture và kiểm phát chỉ dùng `withChannelPage('pip-and-plunk', 'app', ...)` — cấm mở Chrome cá nhân hay chạm `Profile 30/33/35`.
- **Dựng thẳng vào đích & cấm bỏ qua hồ sơ YPP:** Mọi bản Short bàn giao phải chạy `build_short.py --out production/episodes/<ID> --stage all` (tuyệt đối **không** dùng `--skip-blend --skip-archive` cho bản giao, không build ở thư mục phụ rồi chỉ copy lẻ `delivery/` khiến `qa/` và `backup_projects/` lệch SHA).
- **Cấm lách cổng QA & lỗi hệ tọa độ:**
  - Mọi tệp spec (`episode.json`, `short.json`, `state.js`, `scene.js`, `assert.py`) phải là **UTF-8 không BOM**; bộ đếm tiếng Anh phải đúng số ít/số nhiều (`1 RING`, cấm `1 RINGS`).
  - Trong `engine-shorts/web/world.js` (hệ **Z-up**), `torus()` mặc định nằm **ngang trong mặt phẳng XY** — không xoay `rotation.x`/`rotation.y = Math.PI/2` trừ khi chủ đích dựng vòng đứng.
  - Cấm ép `frame === frames - 1 ? 0 : frame` để gian lận `loop_seam_mae` (`delivery.py` chặn bước nhảy đuôi `tail_jump_mae`), cấm dùng mảng hằng trong `assert_flush_seal([...]*N)` hay hardcode `geometry_checks` (bắt buộc đo từ `tracks` bằng `assert_dynamic_no_overlap` và `assert_tracked_flush_seal`).
  - Cấm hardcode mã tập cụ thể bên trong mã lõi `engine-shorts/` hoặc `engine-long/`.
- Kiểm trực tiếp khung hình MP4 (bìa, khung cao điểm twist, khung chuyển cảnh, khung chuyển động giao nhau, khung khép vòng), nghe thử âm thanh, độ lớn (LUFS/True-Peak), đồng bộ va chạm, phát thử Chromium `0` khung rớt và đủ gói đăng `en-US` cục bộ trước khi bàn giao.
- Trước khi dừng phiên: `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save pip-and-plunk` và `python -X utf8 abyss-studio/scripts/channel-checkpoint.py check pip-and-plunk`.
