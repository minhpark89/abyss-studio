---
channel: weather-casebook
engine: weather-25d-canvas
market: US
language: en-US
owner_node_default: hub
max_concurrency: 1
gpu_class: nvidia-nvenc
max_qa_retries: 3
paid_vlm_enabled: false
approval_gates:
  - brief_hook
  - master
qa_tiers:
  - tier0_deterministic
  - tier1_local_cv
  - tier2_codex_repair
codex_flags:
  - --disable
  - daemon_auto_start
---

## Stage: brief_hook
Đọc `MEMORY.md`, `AGENTS.md`, `ENGINE_FORM.md`, `CHECKPOINT.md`, `RENDER.md` và báo cáo Daily Radar đối thủ gần nhất. Đối chiếu 100% mốc giờ, vận tốc gió, áp suất, thang EF/Cat và thương vong với dữ kiện gốc từ **NOAA / NWS / NSSL / NIST / USGS / USDA** trước khi chốt ý tưởng, đồng thời so góc khai thác 15 giây đầu và tiêu đề với video đối thủ (`peer` / `outlier`) đang tăng mạnh nhất trên Daily Radar để tạo nghịch lý khác biệt. Soạn `episode.json` chuẩn `engine-weather/schemas/episode.schema.json` (**6-Act `11–13 phút` [`~1,850–2,050 từ` @ `~162 WPM`]** + 3 Companion Shorts `28–35s`, tham chiếu mẫu flagship `engine-weather/examples/wc010-el-reno-12m/episode.json`): đặt `meta.intro_fast_window_s = 30.0` cho nhịp mở trực diện `158–165 WPM` (**ZERO cú tua ngược tại `0:28`**), *"Picture this"* + *"Here's the rule"* + đập vỡ quy luật + Open Loop `< 0:25`, **3 Mid-Roll cliffhangers** (`~2:55`, `~5:45`, `~8:40`), **2–4 Interactive Radar/Map/Survival Pauses**, cấm spoil cơ chế chính trước `65%`, **Act 5 Sinh tồn 3 lựa chọn**, và kết bằng **Full-Circle Callback + Hard Non-Outro Bridge**.

## Stage: packaging_gate0
Chạy `engine-weather/packaging_lab.py`, `engine-weather/cover_lab.mjs` và `engine-weather/art_engraver.py` **TRƯỚC mọi bước dựng giọng hay render video**:
- Khóa đủ **5 tiêu đề US** (`42–55` ký tự, ưu tiên `<= 52ch`, trần cứng `58ch`, front-load đơn vị Mỹ `MPH/miles/ft/°F`, `<= 1` từ thực trùng với chữ bìa ghép cặp, điểm `>= 80/100` / mục tiêu `>= 95/100`).
- Khóa đủ **3 biến thể Bìa Test & Compare** (`W1` `storm-charcoal`, `W2` `radar-aerial-split`, `W3` `survival-blueprint` — **0 hộp khung chữ**, nhấn đỏ `#FF1A1A` / `#E11E0B`, góc rộng đọc ngay quy mô ở `160×90`, `WCAG >= 7.0:1` chữ, `>= 4.5:1` chủ thể, pHash Hamming `>= 18/64`, HSV corr `<= 0.65`, chấm theo **Watch-Time Share**).
- Đạt 100% `qa_retention_script()` và ghi `packaging-gate0.json` + bảng soi `160×90` trước khi trình Gate 1.

## Stage: media_and_voice
- **Tư liệu NOAA/PD, Khóa Trần `<= 6` Muse & Tường Lửa Bản Quyền (`run_episode.py --stage muse` + `engine-weather/media_fetch.py`):** Kéo tối đa **`<= 6` cảnh `muse_takes` mới** (mục tiêu `<= 5`) qua `scripts/muse_take_client.py` (mỗi cảnh có `fallback_asset_ref` tự động chuyển 2.5D nếu Muse offline). Chỉ dùng nguồn thương mại hợp lệ (`NOAA/NWS/NHC/SPC/NSSL/NEXRAD/NASA/USGS/USDA/NIST/FEMA/LOC` US Public Domain, `Wikimedia Allowlist`, `PROCEDURAL`, `MUSE_ORIGINAL` với `commercial_allowed=True` + prompt mới); từ chối cứng **Reed Timmer, Pecos Hank, The Weather Channel, AccuWeather, Storyful/ViralHog, Getty/AP/Reuters** và mọi nguồn `NC`/`ND`/`Fair Use`; chặn tái chế liên tập qua `used-media-hashes.json`, xuất `attribution.txt` và cache `Depth-Anything-V2-Small`.
- **Voice Cảm Xúc v2 & Âm Thanh Khí Tượng (`engine-weather/voice_pipeline.py`):** Chạy 5 hồ sơ cảm xúc khí tượng (`calm_briefing`, `radar_urgency`, `tension_build`, `impact_reveal`, `survival_weight`) với `intro_fast_window_s = 30.0` (`158–165 WPM` 0–30s), CUDA Kokoro + `word_timestamps`, nền khí áp SciPy `-48..-52 dBFS`, `0` digital-zero, `enable_synth_breath=False`, 6 SFX khí tượng SciPy khóa khung `0.00ms`. Bắt buộc đạt `scripts/voice_qa.py` **`>= 85/100`** (`LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`).

## Stage: scene_render
Dựng 100% qua `engine-weather/run_episode.py` (`render_canvas.mjs` dùng `@napi-rs/canvas` Direct RGBA-to-NVENC pipe, 0 JPEG trung gian, Scene-DAG chunk cache) — **loại bỏ 3D nhựa cũ và khủng hoảng 47 cảnh Muse**. Áp dụng **Công thức Hybrid Ratio** (`~55%` 2.5D Doppler/Corridor/Blueprint + `~25%` tư liệu PD thật `NOAA/NEXRAD/USDA/USGS` + `<= 6` cảnh Muse sinh tồn có auto-fallback 2.5D). Khóa bảng màu Storm-Forensic (`#04070B`/`#13202B`/`#08131D`, thang NEXRAD `#00E676 -> #FFD600 -> #FF1744 -> #D500F9`, đồng `#EFB877`, ngà `#FFF6E7`, đỏ `#FF1A1A`/`#E11E0B`), chuẩn **full-bleed `x=-300..2220`, `y=1080..1300`**, nửa phải End-Screen thuần `#04070B` (`x=960..1919`). **Cấm tuyệt đối dòng `"AI RECONSTRUCTION"` trên hình** — chỉ dùng thẻ địa điểm `WEATHER CASEBOOK` đồng/ngà (`4–6s` hold), tránh vùng phụ đề `en-US` đáy khung hình.

## Stage: qa_funnel
Chạy `engine-weather/verify_master.py` (đủ 10 cổng: stream spec `1080p24`/`4K24`, `-14.0 LUFS` / `TP <= -1.2 dBTP`, `voice_qa.py >= 85`, cadence biến thiên `<= 5.0s`, 0 đường dẫn cứng ngoài/chéo tập, Weather Copyright Firewall & trần `<= 6` Muse, contact sheets `encoded-frames.jpg` & `joins.jpg`, nửa phải End-Screen sạch, và phát thật Chromium qua `withChannelPage('weather-casebook', 'app', ...)` đạt `0` khung rớt) cùng `check-release-language.py` (100% `en-US`, kiểm bật CC ở cỡ chữ lớn). Chạy `channel-checkpoint.py save weather-casebook` rồi `check weather-casebook`. Tối đa 3 vòng tự sửa trước khi chuyển Gate 2.
