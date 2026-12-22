# Drama & Action Lab (`drama-action`) · Quy chuẩn Dựng & Âm thanh (`drama-25d-canvas` v2.2 Illustrated 2.5D)

## 1. Hình ảnh Illustrated Neo-Noir 2.5D, GPU `Depth-Anything-V2-Small` & Direct RGBA-to-NVENC (`1080p24` / `4K24`)
- **Engine bắt buộc:** `engine-drama/run_episode.py` (`engine: drama-25d-canvas` v2.2.0) + `engine-drama/illustrate_beats.py`. Độ phân giải Long-Form `1920×1080` (hoặc `3840×2160`) @ `24 fps`; Companion Shorts `1080×1920` @ `24 fps`.
- **Tranh Minh Họa Khớp Beat + Muse I2V Khóa Phong Cách + Parallax 3 Lớp Thật + `word_triggers`:** Mọi nguồn `ILLUSTRATED_ORIGINAL` (`1280×720` Sin-City / Bedtime Stories ink chiaroscuro, zero text) tự động đi qua `media_fetch.py --depth auto` để sinh bản đồ độ sâu GPU thật bằng **`depth-anything/Depth-Anything-V2-Small-hf`** (`media/depth/*_depth.png`). Với tối đa `<= 6` cảnh hành động `muse_takes[]`, `run_stage_muse` tự truyền chính tranh minh họa gốc (`ref` / `fallback_asset_ref`) làm `reference_image` (Image-to-Video I2V) qua `scripts/muse_take_client.py` để giữ 100% nét mực Neo-Noir, còn `render_canvas.mjs` tự khớp thời lượng bằng slow-mo `setpts` mượt (`0` vết giật vòng lặp!). Khi dựng, `render_canvas.mjs` tách 3 mặt phẳng độ sâu (nền + trung cảnh + tiền cảnh) tạo parallax 3 lớp thật, đồng bộ với **`visual_params.word_triggers[]`** khóa theo mốc mili-giây của từng từ nói Kokoro (`punch_in`, `red_flash`, `callout_arrow`, `target_lock`, `reveal_verdict`, `string_snap`). Khi `meta.illustrated_strict: true`, Gate 8 ép cứng `illustrated_coverage_pct >= 85%` (mục tiêu `100%`).
- **Mã hóa GPU không trung gian:** Đẩy trực tiếp buffer RGBA từ worker `@napi-rs/canvas` vào `abyss-studio/tools/ffmpeg-nvenc/ffmpeg.exe` (`h264_nvenc -preset p5 -rc vbr -cq 19`, `yuv420p`, `+faststart`, `0` JPEG trung gian), chia cảnh theo **Scene-DAG chunk cache** (mỗi beat hash độc lập gồm cả mọi ref phụ để sửa lẻ không render lại toàn tập).
- **8 Nguyên thủy Illustrated 2.5D Neo-Noir (`engine-drama/lib/plates.mjs`):**
  1. `noir_panel_25d` — Tranh minh họa Sin-City chiaroscuro parallax 3 lớp `Depth-Anything-V2-Small` + mưa chéo + đèn pha quét + `word_triggers` zoom/flash/arrow.
  2. `tactical_blueprint` — Sơ đồ mặt bằng kiến trúc/bến cảng `#070B12` + vòng khóa phục kích đỏ + **cửa sổ minh họa 2.5D PiP (`inset_asset_ref` + `inset_caption`)** nối đường đứt đỏ trực tiếp tới vị trí nhân vật.
  3. `dossier_evidence_board` — Nền tranh chụp cận bàn chứng cứ Neo-Noir parallax 2.5D kết hợp thẻ Exhibit A/B/C + dây chỉ đỏ căng theo `word_triggers`.
  4. `cctv_bodycam_feed` — Tranh CCTV góc cao toàn khung nhuộm IR-cyan + quét scanline + khung khóa mục tiêu đỏ (`target_box`) giật khớp lời thoại (0 chữ `AI`).
  5. `split_confrontation` — Màn chia đôi đối đầu 2 chân dung minh họa (`left_asset_ref` vs `right_asset_ref`) hướng mắt vào nhau, nhuộm viền lam/đỏ sắc bén qua đường cắt đỏ.
  6. `countdown_breach_hud` — Bảng đếm ngược sinh tồn + Ma trận 3 lựa chọn (Act 5) nhúng trực tiếp tranh từng phương án (`options[].asset_ref`) + highlight lựa chọn sống sót theo `reveal_verdict`.
  7. `video_plate` — Tối đa **`<= 6` cảnh Hero Muse** (`muse_takes[]`, streaming FFmpeg RGBA). Tự động hạ cánh mượt về tranh 2.5D (`fallback_asset_ref` + `fallback_visual_type`) khi Muse offline hoặc chạm quota.
  8. `end_screen_bridge` — Poster tranh minh họa tập kế tiếp (`teaser_asset_ref`) ở nửa trái (`x=76..806`) + mũi tên đỏ bên dưới dòng phụ đề, **nửa phải (`x=960..1919`) thuần tối `#050608`** dành trọn cho thẻ End-Screen YouTube.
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
  - **Nhạc nền biến thiên 5 cảm xúc v2.4 (`synth_emotion_adaptive_score` + tùy chọn `--music-dir`):** Tự động chuyển đổi hòa âm, tiết tấu và cường độ theo đúng `beats[].emotion` (crossfade cosine `1,2s` đồng pha D-minor/Phrygian, DSP chia chunk 10s tiết kiệm 10× RAM): `noir_whisper` (`-27,4 dBFS` không trống), `tactical_brief` (`96 BPM` arpeggio điều tra), `confrontation_grit` (`72 BPM` Phrygian + double-heartbeat), `adrenaline_burst` (`128 BPM` sub-kick/taiko ở Act 3/5), `twist_gravitas` (piano/cello `Dm9→Bbmaj7→Gm9` sâu lắng sau cú cắt câm `420ms`). Sidechain ducking tự nén dưới giọng đọc.
  - **Chuẩn mật độ thị giác `DA02+` (`packaging_lab.py`):** Mục tiêu **`30–36` tranh `ILLUSTRATED_ORIGINAL` độc nhất** trên `75–85` beats (`7,5–9,5s/beat`, mỗi tranh lặp `<= 3×`) + `5` cảnh Muse I2V.
  - Chuẩn đầu ra bắt buộc qua `scripts/voice_qa.py`: **`expressiveness_score >= 85/100`**, **`LRA 4.5–6.5 LU`** (tối đa `7.5 LU` với proof ngắn), **`-14.0 ± 0.5 LUFS`**, **`TP <= -1.2 dBTP`**.

## 3. Đóng gói Gate 0 Test & Compare & 3 Companion Shorts
- **Gate 0 trước mọi Render (`packaging_lab.py` + `cover_lab.mjs`):** 5 tiêu đề US (`42–55` ký tự, trần `58`, điểm `>= 95/100`, `0` trùng từ thực với chữ bìa) + **3 bìa đối chứng `D1/D2/D3`** (`noir-crimson`, `cctv-split`, `tactical-blueprint`, 0 hộp chữ, `WCAG >= 7.0:1`, `hero_contrast_160x90 >= 4.5:1`, `pHash >= 18/64`, `HSV <= 0.65`, soi bảng `160×90`).
- **3 Companion Shorts (`--stage short --short-id short_1..short_3`):** `1080×1920` @ `24fps`, dài `28–35s`, đăng lệch ngày `0 / +2 / +4`, nối **Related Video** gốc YouTube Studio về tập dài. Trích `delivery/cover-frame.jpg` (`1080×1920` tại `0.5s`) cho từng Short.
- **Bắt buộc đưa MỌI bản render lên App Abyss Studio (`http://127.0.0.1:4320/control-room?channel=drama-action`):** Ngay sau khi render xong bất kỳ bản Proof, bản dài Long-form, hay 3 Companion Shorts nào, **PHẢI** đăng ký đầy đủ vào:
  1. `abyss-studio/production/visual-lab/posting/drama-action.json` (dùng mã khớp regex `^[A-Z]+\d+$`: bản dài `DA02`, 3 Shorts `DAS0201` / `DAS0202` / `DAS0203` có `"format": "short"`, `"label"`, `"related_episode"`, `"release_day_offset": 0/2/4`, `"video"`, `"covers"`, `"captions"`, `"title"`, `"description"`, `"tags"`) để hiện ngay ở mục **Gói đăng tay (`#posting`)** và **Kho video (`#library`)**;
  2. `checkpoint.json` (`links`) chứa trực tiếp đường dẫn `.mp4` và `review.html` của bản dài + 3 Shorts để hiện ngay đầu danh sách **Phòng duyệt Frame.io (`#review`)** và **Tổng quan (`#overview`)**.
- **Kiểm chứng bắt buộc:** `verify_master.py` đạt **10/10 cổng** (bao gồm phát thật Chromium `withChannelPage('drama-action', 'app', ...)` đạt `0` khung rớt) + `check-release-language.py` `100% en-US`.
