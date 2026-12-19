# Drama & Action Lab — Quy tắc kênh (`drama-action`)

Kênh phim ngắn & kịch tính hành động **Neo-Noir 2.5D thị trường Mỹ (`en-US`, chuẩn 6-Act High-Stakes Action Thriller `11–13 phút` [`~1,850–2,050 từ` @ `~162 WPM`] + 3 Companion Shorts `28–35s`)**.

## Khởi đầu phiên & Khóa Engine Chặng 4 (Bắt buộc)
- Đọc theo thứ tự: `MEMORY.md`, `WORKFLOW.md`, **`ENGINE_FORM.md`** và phần hiện hành của `checkpoint.json`; chỉ tra `CHECKPOINT.md` hoặc `RENDER.md` ở đúng phần tập đang xử lý.
- **Phân bổ Đội Máy 2 PC (Tailscale Fleet):**
  - **Laptop (`laptop-burst` · RTX 3050 Ti 4GB):** Thiết kế kịch bản, Gate 0 Packaging Lab, kiểm chuẩn Proof 45s & QA duyệt Frame.io.
  - **PC 24/7 (`pc-247-hub` · `100.65.133.58` · RTX 3060 12GB):** Chạy song song kênh `robolox` theo cơ chế khóa Single-Writer từng kênh — phụ trách kéo `<= 6` hero Muse takes, render Long-Form 12 phút & 3 Companion Shorts 24/7.
- **Chuẩn sản xuất 1 lệnh (`DA01+`):** Mọi tập dài mới và Companion Short dựng 100% qua **`engine-drama/run_episode.py`** (`engine: drama-25d-canvas`) từ **1 thư mục dữ liệu tập sạch** (`episode.json` + `media/` nội bộ, mẫu chuẩn flagship: `engine-drama/examples/da01-zero-dark-pier-12m/episode.json`). Không sửa mã trong `engine-drama/` để nhúng cứng mã tập (**Zero-Hardcode Rule**).
- **Bảo toàn các kênh đang chạy:** Tuyệt đối không can thiệp `production/episodes/S03E04/anchor-v1/`, `PP14`, `robolox`, hay `second-bell`. Mọi công cụ FFmpeg/FFprobe dùng bản đóng gói tại `abyss-studio/tools/ffmpeg-nvenc/`.

## 4 Cổng Cứng Không Được Bỏ Qua (`DA01+`)
1. **Gate 0 Packaging Lab (`engine-drama/packaging_lab.py` + `cover_lab.mjs` + `art_engraver.py`) — Chạy TRƯỚC mọi Voice/Render:**
   - **5 tiêu đề US** (`42–55` ký tự, ưu tiên `<= 52ch`, trần cứng `58ch`, front-load thực thể/đồng hồ hành động trong `35` ký tự đầu, `<= 1` trùng từ thực với bìa, điểm `>= 80` / mục tiêu `>= 95/100`).
   - **3 biến thể Bìa Test & Compare (`D1` `noir-crimson` / `D2` `cctv-split` / `D3` `tactical-blueprint`):** **0 hộp khung chữ**, nhấn đỏ crimson `#FF1A1A` / hổ phách `#F59E0B` / lam CCTV `#38BDF8`, đọc ngay ở `160×90` (`WCAG >= 7.0:1` chữ, `>= 4.5:1` chủ thể, `<= 4` cụm saliency, pHash `>= 18/64`, HSV `<= 0.65`, chấm bằng **Watch-Time Share**).
   - **Bộ Máy Kể Chuyện 6-Act Thriller `11–13 Phút` (`qa_retention_script`):** Mở `0:00–0:55` trực diện (`158–165 WPM` trong `0:00–0:30`, **ZERO cú tua ngược tại `0:28`!**) + Open Loop `< 0:25`; **3 Mid-Roll cliffhangers** (`~2:55`, `~5:45`, `~8:40`); **2–4 Interactive Tactical Choice Pauses**; **cấm spoil kẻ phản bội/cú lật chính trước `65%`**; **Act 5 Ma Trận Sinh Tồn 3 Lựa Chọn**; kết **Full-Circle Witness Callback + Hard Non-Outro Bridge** (nửa phải End-Screen `#050608` sạch tại `x=960..1919`).
2. **Tường Lửa Bản Quyền Thương Mại & Khóa Trần `<= 6` Muse (`engine-drama/media_fetch.py` + `used-media-hashes.json`):**
   - **Chỉ dùng nguồn Tier-1 thương mại hợp lệ:** `PROCEDURAL`, `MUSE_ORIGINAL` (**TRẦN CỨNG `<= 6` cảnh/tập**, mục tiêu `<= 5`, bắt buộc `commercial_allowed=True` + prompt mới + `fallback_asset_ref` tự hạ cánh về 2.5D khi Muse offline), `PEXELS_CC0`, `PIXABAY_CC0`, `US_FEDERAL_PD` (`LOC`, `NARA`, `USGS`, `NOAA`, `NASA`), `WIKIMEDIA` (`CC0`/`PD`/`CC-BY`).
   - **HARD BLOCKLIST (CẤM TUYỆT ĐỐI):** Mọi cảnh phim Hollywood/TV/Netflix/HBO/Disney/Sony/Warner/Universal/Paramount/Lionsgate/A24, **Getty / AP / Reuters / Alamy / Shutterstock / Pond5 / Storyblocks / Artgrid**, mọi nguồn `CC BY-NC` / `CC BY-ND` / `Editorial Use Only` / `Fair Use`, và cấm tái chế media liên tập qua SHA-256.
3. **Công Thức Hybrid Neo-Noir 2.5D, Thẻ `DRAMA & ACTION LAB` & Ngôn Ngữ `en-US` 100%:**
   - **Tỷ lệ chuẩn:** `~65%` đồ họa Neo-Noir 2.5D (`noir_panel_25d`, `tactical_blueprint`, `dossier_evidence_board`, `cctv_bodycam_feed`, `split_confrontation`, `countdown_breach_hud`) + `~15%` tư liệu nền sạch có độ sâu 2.5D + `<= 6` cảnh Muse hành động gốc (`~15–20%`, auto-fallback 2.5D), Direct RGBA-to-NVENC pipe (`0` JPEG trung gian), full-bleed `x=-300..2220`, `0%` 3D nhựa, `0` đường dẫn ngoài.
   - **CẤM tuyệt đối dòng `"AI RECONSTRUCTION"`, `"AI"`, `"Muse"`, hay mã tập `DA01` trên khung hình:** Dùng duy nhất thẻ địa điểm/thời gian **`DRAMA & ACTION LAB`** màu đỏ `#FF1A1A` / hổ phách `#F59E0B` (`4–6s` hold); khai báo cảnh tái dựng chỉ ghi trong `attribution.txt`, mô tả video và YouTube Studio. 100% VO, chữ nhấn và phụ đề là **`en-US`**.
4. **Voice Cảm Xúc v2 & Âm Thanh Thriller (`engine-drama/voice_pipeline.py` + `scripts/voice_qa.py`):**
   - 5 hồ sơ cảm xúc thriller/action (`noir_whisper`, `tactical_brief`, `confrontation_grit`, `adrenaline_burst`, `twist_gravitas`), bắt buộc **`voice_qa >= 85/100`**, **`LRA 4.5–6.5 LU`**, **`-14.0 LUFS`**, **`TP <= -1.2 dBTP`**, `0` digital-zero (nền cảng/phòng SciPy `-48..-52 dBFS`), `0` hơi thở giả, 6 SFX hành động SciPy khóa khung `0.00ms` (gồm `pre_twist_silence_drop` trước cú lật).

## An toàn, Kiểm chứng & Kết phiên
- **Muse nền (`--stage muse`):** chỉ kéo tối đa `<= 6` cảnh/tập qua `scripts/muse_take_client.py`; gặp HTTP 502 phải đối chiếu biên nhận cũ trước khi gửi lại; nếu Muse offline hệ thống tự hạ cánh mượt về 2.5D qua `fallback_asset_ref`.
- **Trình duyệt, Dọn MP4 & Bàn giao:** Mọi kiểm phát thực chỉ chạy qua `withChannelPage('drama-action', 'app', ...)` — cấm tự mở Chrome cá nhân hay chạm `Profile 30/33/35`. Cấm xóa trực tiếp `production/`; chỉ dọn MP4 đã đăng qua `scripts/published_media.py` sau khi chủ kênh xác nhận. Chạy `engine-drama/verify_master.py` (10 cổng) và `scripts/check-release-language.py`, giao gói cục bộ cho chủ kênh tự đăng (không tự `git push` / không tự publish).
- **Chốt checkpoint cuối phiên:**
  ```powershell
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py save drama-action
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py check drama-action
  ```
