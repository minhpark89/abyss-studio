---
channel: drama-action
engine: drama-25d-canvas
market: US
language: en-US
owner_node_default: pc-247-hub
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
Đọc `MEMORY.md`, `AGENTS.md`, `ENGINE_FORM.md`, `CHECKPOINT.md`, `RENDER.md` và báo cáo Daily Radar đối thủ ngách Drama & Action gần nhất. Chốt 6 trường kịch tính cốt lõi (`setting`, `inciting_clock`, `stakes`, `twist_axis`, `witness_payoff`, `cast`) và soạn `episode.json` chuẩn `engine-drama/schemas/episode.schema.json` (**6-Act High-Stakes Action Thriller `11–13 phút` [`~1,850–2,050 từ` @ `~162 WPM`]** + 3 Companion Shorts `28–35s`, tham chiếu mẫu flagship `engine-drama/examples/da01-zero-dark-pier-12m/episode.json`): đặt `meta.intro_fast_window_s = 30.0` cho nhịp mở trực diện `158–165 WPM` (**ZERO cú tua ngược tại `0:28`**), Open Loop `< 0:25`, **3 Mid-Roll cliffhangers** (`~2:55`, `~5:45`, `~8:40`), **2–4 Interactive Tactical Choice Pauses**, cấm spoil kẻ phản bội/cú lật chính trước `65%`, **Act 5 Ma Trận Sinh Tồn 3 Lựa Chọn**, và kết bằng **Full-Circle Callback + Hard Non-Outro Bridge**.

## Stage: packaging_gate0
Chạy `engine-drama/packaging_lab.py`, `engine-drama/cover_lab.mjs` và `engine-drama/art_engraver.py` **TRƯỚC mọi bước dựng giọng hay render video**:
- Khóa đủ **5 tiêu đề US** (`42–55` ký tự, ưu tiên `<= 52ch`, trần cứng `58ch`, front-load thực thể/đồng hồ hành động trong `35` ký tự đầu, `<= 1` từ thực trùng với chữ bìa ghép cặp, điểm `>= 80/100` / mục tiêu `>= 95/100`).
- Khóa đủ **3 biến thể Bìa Test & Compare** (`D1` `noir-crimson`, `D2` `cctv-split`, `D3` `tactical-blueprint` — **0 hộp khung chữ**, nhấn đỏ crimson `#FF1A1A` / hổ phách `#F59E0B`, đọc ngay ở `160×90`, `WCAG >= 7.0:1` chữ, `>= 4.5:1` chủ thể, `<= 4` cụm saliency, pHash Hamming `>= 18/64`, HSV corr `<= 0.65`, chấm theo **Watch-Time Share**).
- Đạt 100% `qa_retention_script()` và ghi `packaging-gate0.json` + bảng soi `160×90` trước khi trình Gate 1.

## Stage: media_and_voice
- **Tranh Minh Họa Khớp Beat (`engine-drama/illustrate_beats.py`) + Tường Lửa Bản Quyền Thương Mại & Khóa Trần `<= 6` Muse (`run_episode.py --stage muse` + `engine-drama/media_fetch.py`):** Xuất brief từng cảnh bằng `illustrate_beats.py --mode export-briefs`, sinh bộ tranh Neo-Noir `ILLUSTRATED_ORIGINAL` đồng nhất (`1280×720`, zero text, đúng nhân vật & hành động từng beat), hậu kỳ & kiểm chuẩn (`--mode postgrade` + `--mode validate`, phủ `>= 85%` / mục tiêu `100%` beats khi `meta.illustrated_strict: true`). Kéo tối đa **`<= 6` cảnh `muse_takes` mới** (mục tiêu `<= 5`) qua `scripts/muse_take_client.py` (gặp 502 phải đối chiếu biên nhận trước khi gửi lại; mỗi cảnh có `fallback_asset_ref` tự hạ cánh sang tranh 2.5D khi Muse offline). Chỉ dùng nguồn thương mại hợp lệ (`ILLUSTRATED_ORIGINAL`, `PROCEDURAL`, `MUSE_ORIGINAL` với `commercial_allowed=True` + prompt mới, `PEXELS_CC0`, `PIXABAY_CC0`, `US_FEDERAL_PD`, `WIKIMEDIA` `CC0`/`PD`/`CC-BY`); chặn cứng phim Hollywood/TV, Getty/AP/Reuters/stock bản quyền và mọi nguồn `NC`/`ND`/`Fair Use`; khóa SHA-256 chống tái chế trong `used-media-hashes.json`, xuất `attribution.txt` và sinh bản đồ độ sâu GPU `Depth-Anything-V2-Small` (`--depth auto`).
- **Voice Cảm Xúc v2 & Âm Thanh Thriller (`engine-drama/voice_pipeline.py`):** Chạy 5 hồ sơ cảm xúc thriller/action (`noir_whisper`, `tactical_brief`, `confrontation_grit`, `adrenaline_burst`, `twist_gravitas`) với `intro_fast_window_s = 30.0` (`158–165 WPM` 0–30s), CUDA Kokoro + `word_timestamps` (dẫn động `word_triggers` khóa mili-giây trên hình), nền cảng/phòng SciPy `-48..-52 dBFS`, `0` digital-zero, `enable_synth_breath=False`, 6 SFX hành động SciPy khóa khung `0.00ms` + nhạc nền D-minor thriller ducking `-19 LU`. Bắt buộc đạt `scripts/voice_qa.py` **`>= 85/100`** (`LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`).

## Stage: scene_render
Dựng 100% qua `engine-drama/run_episode.py` (`engine: drama-25d-canvas` v2.2.0, `render_canvas.mjs` dùng `@napi-rs/canvas` Direct RGBA-to-NVENC pipe `h264_nvenc`, `0` JPEG trung gian, Scene-DAG chunk cache) — ưu tiên chạy Long-Form trên **PC 24/7 (`pc-247-hub` · `100.65.133.58`)** song song `robolox` (Single-Writer từng kênh) và dùng Laptop cho Proof/QA. Áp dụng **Công thức Illustrated Neo-Noir 2.5D v2.2** (parallax 3 lớp thật từ bản đồ độ sâu `Depth-Anything-V2-Small` + `word_triggers` khớp lời thoại trên đủ 8 nguyên thủy `noir_panel_25d` / `tactical_blueprint` / `dossier_evidence_board` / `cctv_bodycam_feed` / `split_confrontation` / `countdown_breach_hud` / `video_plate` `<= 6` Hero Muse Takes có auto-fallback tranh 2.5D / `end_screen_bridge`). Khóa bảng màu Neo-Noir (`#050608`/`#11151C`/`#070B12`/`#FF1A1A`/`#F59E0B`/`#38BDF8`/`#F2F4F8`), chuẩn **full-bleed `x=-300..2220`, `y=1080..1300`**, nửa phải End-Screen thuần `#050608` (`x=960..1919`), `0%` 3D nhựa. **Cấm tuyệt đối dòng `"AI RECONSTRUCTION"` hay mã tập `DA01` trên hình** — chỉ dùng thẻ `DRAMA & ACTION LAB` góc trên trái (`4–6s` hold), tránh vùng phụ đề `en-US` đáy khung hình.

## Stage: qa_funnel
Chạy `engine-drama/verify_master.py` (đủ 10 cổng: stream spec `1080p24`/`4K24`, `-14.0 LUFS` / `TP <= -1.2 dBTP`, `voice_qa.py >= 85`, cadence biến thiên `<= 5.0s`, `0` đường dẫn ngoài/chéo tập, Drama Copyright Firewall & trần `<= 6` Muse, contact sheets `encoded-frames.jpg` & `joins.jpg`, nửa phải End-Screen `#050608` sạch + `illustrated_coverage_pct >= 85%` khi `illustrated_strict: true`, và phát thật Chromium qua `withChannelPage('drama-action', 'app', ...)` đạt `0` khung rớt) cùng `check-release-language.py` (100% `en-US`, 0 chữ Việt, 0 mã tập `DA01`/nhãn AI). Chạy `channel-checkpoint.py save drama-action` rồi `check drama-action`. Tối đa 3 vòng tự sửa trước khi trình Gate 2 cho chủ kênh duyệt.
