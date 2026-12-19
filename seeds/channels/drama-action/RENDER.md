# Drama & Action Lab (`drama-action`) · Quy chuẩn Dựng & Âm thanh (`drama-25d-canvas`)

## 1. Hình ảnh Hybrid Neo-Noir 2.5D & Direct RGBA-to-NVENC (`1080p24` / `4K24`)
- **Engine bắt buộc:** `engine-drama/run_episode.py` (`engine: drama-25d-canvas`). Độ phân giải Long-Form `1920×1080` (hoặc `3840×2160`) @ `24 fps`; Companion Shorts `1080×1920` @ `24 fps`.
- **Mã hóa GPU không trung gian:** Đẩy trực tiếp buffer RGBA từ worker `@napi-rs/canvas` vào `abyss-studio/tools/ffmpeg-nvenc/ffmpeg.exe` (`h264_nvenc -preset p5 -rc vbr -cq 19`, `yuv420p`, `+faststart`, `0` JPEG trung gian), chia cảnh theo **Scene-DAG chunk cache** (mỗi beat hash độc lập để sửa lẻ không render lại toàn tập).
- **8 Nguyên thủy 2.5D Neo-Noir (`engine-drama/lib/plates.mjs`):**
  1. `noir_panel_25d` — Cảnh cảng/phố đêm Sin-City chiaroscuro + mưa chéo + đèn pha quét + nhân vật viền sáng trắng + điểm nhấn đỏ `#FF1A1A`.
  2. `tactical_blueprint` — Sơ đồ mặt bằng kiến trúc/bến cảng `#070B12` + vòng khóa phục kích đỏ + đường thoát lam/vàng.
  3. `dossier_evidence_board` — Bảng hồ sơ chứng cứ đỏ + ảnh nghi phạm + dây chỉ đỏ nối manh mối.
  4. `cctv_bodycam_feed` — Khung camera giám sát/bodycam lam lạnh + quét scanline + khung khóa mục tiêu đỏ (0 chữ `AI`).
  5. `split_confrontation` — Màn chia đôi đối đầu 2 nhân vật / 2 mốc giờ bằng đường cắt đỏ sắc.
  6. `countdown_breach_hud` — Bảng đếm ngược sinh tồn + Ma trận 3 lựa chọn (Act 5) có highlight lựa chọn sống sót.
  7. `video_plate` — Tối đa **`<= 6` cảnh Hero Muse** (`muse_takes[]`, streaming FFmpeg RGBA). Tự động hạ cánh mượt về 2.5D (`fallback_visual_type`) khi Muse offline hoặc chạm quota.
  8. `end_screen_bridge` — Nửa trái tóm móc câu sang tập kế tiếp, **nửa phải (`x=960..1919`) thuần tối `#050608`** dành trọn cho thẻ End-Screen YouTube.
- **Bảng màu & An toàn khung hình:**
  - Khóa Neo-Noir: `#050608` (Void) · `#11151C` (Slate) · `#070B12` (Blueprint) · `#FF1A1A` (Crimson) · `#F59E0B` (Sodium Amber) · `#38BDF8` (CCTV Cyan) · `#F2F4F8` (White) · `#EDE6D6` (Dossier Paper). **Cấm 100% màu 3D nhựa** và **cấm full-bleed lọt viền** (`x=-300..2220`, `y=1080..1300`).
  - **Cấm tuyệt đối chữ `"AI RECONSTRUCTION"`, `"AI"`, `"Muse"`, hay mã tập `DA01`** trên mọi khung hình. Chỉ dùng thẻ địa điểm/thời gian `DRAMA & ACTION LAB` (`4–6s` hold) góc trên trái.

## 2. Giọng đọc Cảm xúc v2 & 6 SFX Hành động SciPy (`-14.0 LUFS`)
- **5 Hồ sơ Cảm xúc Thriller (`scripts/voice_director.py` + `voice_engine.py`):**
  - `noir_whisper` (mở màn/cảnh ẩn nấp thì thầm căng thẳng)
  - `tactical_brief` (giải mã sơ đồ/manh mối/đồng hồ sắc gọn)
  - `confrontation_grit` (đối đầu gằn giọng/phản bội)
  - `adrenaline_burst` (rượt đuổi/đếm ngược sinh tồn tốc độ cao)
  - `twist_gravitas` (cú lật nhân chứng sâu trầm)
- **Kỷ luật tốc độ & Master (`engine-drama/voice_pipeline.py`):**
  - `meta.intro_fast_window_s = 30.0` (`158–165 WPM` trong 30 giây đầu, **ZERO cú tua ngược tại `0:28`**).
  - Nền không gian cảng/phòng SciPy `-48..-52 dBFS` (`0` khoảng lặng số tuyệt đối `digital_zero_runs == 0`), `enable_synth_breath=False` (`0` hơi thở giả).
  - **6 SFX Hành động SciPy khóa chính xác từng khung (`2000 samples/frame @ 48kHz / 24fps`):** `harbor_sub_drone`, `steel_bolt_snap`, `tactical_clock_tick`, `sub_impact_boom`, `pre_twist_silence_drop` (ngắt âm 420ms trước cú lật), `radio_static_burst`.
  - Nhạc nền D-minor thriller pulse sidechain ducking `-19 LU` dưới giọng đọc.
  - Chuẩn đầu ra bắt buộc qua `scripts/voice_qa.py`: **`expressiveness_score >= 85/100`**, **`LRA 4.5–6.5 LU`** (tối đa `7.5 LU` với proof ngắn), **`-14.0 ± 0.5 LUFS`**, **`TP <= -1.2 dBTP`**.

## 3. Đóng gói Gate 0 Test & Compare & 3 Companion Shorts
- **Gate 0 trước mọi Render (`packaging_lab.py` + `cover_lab.mjs`):** 5 tiêu đề US (`42–55` ký tự, trần `58`, điểm `>= 95/100`, `0` trùng từ thực với chữ bìa) + **3 bìa đối chứng `D1/D2/D3`** (`noir-crimson`, `cctv-split`, `tactical-blueprint`, 0 hộp chữ, `WCAG >= 7.0:1`, `hero_contrast_160x90 >= 4.5:1`, `pHash >= 18/64`, `HSV <= 0.65`, soi bảng `160×90`).
- **3 Companion Shorts (`--stage short --short-id short_1..short_3`):** `1080×1920` @ `24fps`, dài `28–35s`, đăng lệch ngày `0 / +2 / +4`, nối **Related Video** gốc YouTube Studio về tập dài.
- **Kiểm chứng bắt buộc:** `verify_master.py` đạt **10/10 cổng** (bao gồm phát thật Chromium `withChannelPage('drama-action', 'app', ...)` đạt `0` khung rớt) + `check-release-language.py` `100% en-US`.
