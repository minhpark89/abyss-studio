---
channel: abyss-fieldnotes
engine: fieldnotes-25d-canvas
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
Đọc `MEMORY.md`, `AGENTS.md`, `ENGINE_FORM.md`, `growth-profile.json` và phần hiện hành của `checkpoint.json`. Chọn hồ sơ bí ẩn biển sâu Mỹ (`en-US`, **chuẩn 6-Act ApexMorph `11–13 phút` [`~1,850–2,050 từ` @ `~164 WPM`]** + 3 Companion Shorts `28–35s`, tham chiếu mẫu flagship `engine-fieldnotes/examples/s03e04-apex-12m/episode.json`) có nguồn tư liệu qua được Tường Lửa Bản Quyền Thương Mại. Soạn `episode.json` chuẩn `engine-fieldnotes/schemas/episode.schema.json` bằng giọng kể trò chuyện tự nhiên, giàu ví von đời thường (`0` đạo văn / `0` trùng 4-gram & 5-gram): đặt `meta.intro_fast_window_s = 30.0` cho nhịp hook `0:00–0:30` (`158–166 WPM`), mở *"Picture this"* + *"Here's the rule"* + đập vỡ quy luật trong `0:00–0:20`, open loop trước `0:25`, nhịp leo thang `<= 45s`, **3 nhịp Interactive Pause** (2 ROV scan + 1 lựa chọn sinh tồn Act 5), **3 Mid-Roll cliffhangers** (`~2:50`, `~5:25`, `~9:05`), **cấm spoil thủ phạm trước `65%`**, **Act 5 kịch bản sinh tồn *"Could you meet one? 3 choices"***, và kết bằng **Full-Circle *"Remember the rule"*** callback + **Non-Outro Series Bridge**.

## Stage: packaging_gate0
Chạy `engine-fieldnotes/packaging_lab.py`, `engine-fieldnotes/cover_lab.mjs` và `engine-fieldnotes/art_engraver.py` **TRƯỚC mọi bước dựng giọng hay render video**:
- Khóa đủ **5 tiêu đề US** (`42–55` ký tự, trần cứng `58`, ưu tiên đơn vị Mỹ, 0 trùng từ thực với bìa, điểm `>= 80/100` / mục tiêu flagship `>= 95/100`).
- Khóa **thương hiệu bìa flagship `apexmorph-charcoal`** (đơn sắc than chì/khắc cào + đỏ máu `#000000` + `#FFFFFF` + `#FF1A1A`, **0 hộp khung chữ**, mũi tên đỏ cong hữu cơ chỉ trúng manh mối) cho đủ **3 biến thể Test & Compare** (`A1`/`A2`/`A3`, hỗ trợ tùy chọn đối chứng **V2 Real ROV Split** để kiểm chứng ảnh thật vs khắc cào; `1280×720`, pHash Hamming `>= 18/64`, HSV corr `<= 0.65`, WCAG chữ `>= 7.0:1`, chủ thể `>= 4.5:1` tại `160×90`, chấm theo **Watch-Time Share**). Hỗ trợ **Hybrid Cover Art** qua `artwork_path` hoặc `--art-v1`/`--art-v2`/`--art-v3`.
- Đạt 100% `qa_retention_script()` và ghi `packaging-gate0.json` + bảng soi `160×90` trước khi chuyển Gate 1.

## Stage: media_and_voice
- **Tư liệu, Muse gốc & Tường Lửa Bản Quyền (`run_episode.py --stage muse` + `engine-fieldnotes/media_fetch.py`):** Kéo `3–5` cảnh `muse_takes` mới (`M1–M5`) qua `scripts/muse_take_client.py` (tự bỏ qua và fallback 2.5D nếu Muse offline). Chỉ tải nguồn thương mại hợp lệ (`NOAA/USGS/BOEM/NASA PD`, `PLOS ONE/Europe PMC CC BY` loại cứng `NC`/`ND`, `BHL PD`, `Wikimedia Allowlist`, `MUSE_ORIGINAL` với `commercial_allowed=True` + `muse_prompt` mới); từ chối cứng `MBARI`, `Schmidt Ocean` (`CC BY-NC-SA`), `FathomNet` (`CC BY-NC-ND`), clip doanh nghiệp chưa cấp phép (`Shell 2007`) và chặn tái chế B-roll / Muse clip liên tập qua `used-media-hashes.json`. Tạo `attribution.txt` và cache `Depth-Anything-V2-Small`.
- **Voice Cảm Xúc v2 & Nhịp Hook 0:00–0:30 (`engine-fieldnotes/voice_pipeline.py`):** Chạy `voice_director.py` (5 hồ sơ cảm xúc biển sâu + `intro_fast_window_s=30.0` nâng tốc độ mở đầu `1.04–1.08`, nghỉ `140–240ms` đạt `158–166 WPM`, rồi tự chuyển sang nhịp điều tra trầm `0.90–0.98` & lặng `400–650ms` sau `0:30`) → `voice_engine.py` (CUDA Kokoro + `phonetic_map.json` + `word_timestamps`) → `voice_master.py` (nền hydrophone SciPy `-48..-52 dBFS`, `0` digital-zero, `enable_synth_breath=False`, `-14.0 LUFS`, `TP <= -1.2 dBTP`) + 6 SFX SciPy khóa khung `0.00ms`. Bắt buộc đạt `scripts/voice_qa.py` **`>= 85/100`** (`LRA 4.5–6.5 LU`, `digital_zero_runs == 0`, `-14.0 LUFS`).

## Stage: scene_render
Dựng 100% qua `engine-fieldnotes/run_episode.py` (`render_canvas.mjs` dùng `@napi-rs/canvas` Direct RGBA-to-NVENC pipe, 0 JPEG trung gian, Scene-DAG chunk cache) — **loại bỏ hoàn toàn 3D nhựa Three.js cũ**. Áp dụng **Công thức Hybrid Ratio** (`~50%` 2D Forensic/Blueprint + `~25–30%` `video_plate` [NOAA PD ROV + `3–5` cảnh Muse gốc mới cân màu vực thẳm qua FFmpeg RGBA pipe, tự động fallback 2.5D nếu thiếu clip] + `~20–25%` PLOS/archival 2.5D depth-parallax). Khóa bảng màu tối forensic (`#02080E`/`#0B1E2A`/`#1C3D4E`/`#ECE5D1`/`#8CA4AC`/`#FF1A1A`/`#E50914`/`#F5B82E`), chuẩn full-bleed `x=-300..2220`, `y=1080..1300` (không hở đen đáy), chữ nhấn đồng bộ từng từ và vùng an toàn End-Screen bên phải (`x=960..1919`). Không dùng đường dẫn ngoài `E:/DROPSHIP` hay chéo tập; không để lọt chữ/phụ đề tiếng Việt.

## Stage: qa_funnel
Chạy `engine-fieldnotes/verify_master.py` (đủ 10 cổng: stream spec, `-14.0 LUFS` / `TP <= -1.2 dBTP`, `voice_qa.py >= 85`, cadence biến thiên thị giác `<= 5.0s`, 0 đường dẫn cứng ngoài/chéo tập, Copyright Firewall, contact sheets `encoded-frames.jpg` & `joins.jpg`, và kiểm phát thật Chromium qua `withChannelPage('abyss-fieldnotes', 'app', ...)` đạt `0` khung rớt) cùng `check-release-language.py` (100% `en-US`). Soi trực quan contact sheet + 3 bìa, chạy `channel-checkpoint.py save abyss-fieldnotes` rồi `check abyss-fieldnotes`. Tự sửa tối đa 3 vòng rồi mới báo Gate 2.
