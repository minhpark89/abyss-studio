---
channel: pip-and-plunk
engine: physics-2d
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
Đọc `AGENTS.md`, `ENGINE_FORM.md`, `MEMORY.md` và phần hiện hành của `checkpoint.json`. Mở chuyển động ngay từ khung hình đầu (frame 1 / 0.5 giây đầu) với câu hỏi thị giác và điều kiện thắng/khớp/vỡ rõ ràng trước Gate 1:
- **Phim dài (`PP14+` · `engine-long/`):** Soạn `episode.json` (+ tối đa 0–5 `scenes/*.js` mới, ưu tiên họ **`primitives/paradox`** kiểu `paradox-showcase` kết hợp 7 họ `primitives/` có sẵn — tổng 8 họ / 27 kiểu mô phỏng), mặc định **24 màn × 20s + 23 × 0.5s = `491.5s` (`08:11.5`)** để mở mid-roll `>= 8:00`, bìa chia đôi `1 Ball vs 1,500+ Balls`, khung giờ đăng US `04:00–05:00 VN`. Cấm copy-paste 47–57 tệp từ tập cũ.
- **Shorts (`PPS28+` · `engine-shorts/`):** Soạn đúng 3–4 tệp (`short.json`, `state.js`, `scene.js`, tùy chọn `assert.py`), **xoay vòng 4 trụ cột** (`isometric-floor-seal` ↔ `isometric-rainbow-grid` ↔ `ceramic-morph-starter` ↔ `musical-marbles`), **70% dài `12–22s`** (2–3 hiệp/hồi tiến hóa, cấm nhân bản chỉ đổi màu theo luật YPP 2026), gắn `related_video_id` trỏ tập dài mới nhất và hẹn lịch US `03:00 / 06:00 / 09:00 VN`.

## Stage: scene_render
Chạy theo đúng CLI trong `ENGINE_FORM.md` (Zero-Hardcode trong engine, không đụng Chrome cá nhân, luôn dùng `withChannelPage('pip-and-plunk', 'app', ...)`):
- **Phim dài (4 chặng khóa cổng + CAS Action Cache):** `build_episode.py --stage sim --strict-midroll` → `--stage audio` (khóa `locked_aac_packet_hash`) → `--stage proxy` (720p30 trên 1 trang Chromium bền vững + auto-retry track lỗi + duyệt `review.html`) → `--stage master` (4K60 single-pass `h264_nvenc` sao nguyên luồng AAC đã khóa).
- **Shorts:** `build_short.py --spec <dir> --out <dir> --stage stills` (duyệt khung mốc) → `--stage all` (WebCodecs 1080×1920@60fps CFR + âm thanh ASMR tự tổng hợp `-15.5 LUFS` đồng bộ `0` mẫu + `.blend` proof `0.000mm` + `sources.zip`).

## Stage: qa_funnel
Chạy kiểm mượt 60fps, khung hình đứng/đen, đồng bộ âm thanh va chạm, độ lớn LUFS/True-Peak, trình phát Chromium `0` khung rớt (`build_short.py --stage qa` hoặc `build_episode.py --stage verify --player-mode fast` + `--stage package` xuất đủ 4 tệp `en-US` + `manifest.json` kèm mốc `MM:SS` và 3 mốc mid-roll). Soi trực quan contact sheet + ảnh bìa trước khi báo duyệt. Ghi `execution_trace.json` nếu dựng qua `codex-video-factory`, kiểm ngôn ngữ `en-US` và chạy `channel-checkpoint.py save pip-and-plunk` rồi `check pip-and-plunk`. Tự sửa tối đa 3 vòng trước Gate 2.

## Permanent Shorts QA policy

All Shorts built by `engine-shorts/build_short.py` now pass five hard gates. The schema and engine enforce the values without hardcoding episode IDs inside `engine-shorts/`.

- Full-bleed Corner Guard checks four encoded 8x8 px corners and fails below luma 14 for floor-seal, rainbow-grid, territory-war, or any spec requiring full bleed.
- Zero-Intersection and Flush-Fit Guard requires substantive track-measured `geometry_checks` from `assert.py` (via `assert_dynamic_no_overlap` and `assert_tracked_flush_seal`, never hardcoded literal arrays), zero AABB overlap across animated frames, and final flush error at or below 0.002 scene units for floor-seal, rainbow-grid, territory-war, and ceramic-morph.
- Audio Density and Second-Half Escalation Guard requires 2.8 onsets per second for 12-24s Shorts, no event gap above 1.4s, and second-half density at least 1.20x first-half density.
- Loop Continuity & Hygiene Guard rejects UTF-8 BOM in spec files, rejects English singular/plural counter typos (`1 RINGS`), and blocks tail hard-snaps (`frame N-2 -> N-1` `tail_jump_mae`) used to mask broken loop seams.
- Spec, Twist & YPP Proof Guard requires `hooks.twist_s` at 45-65% of duration, a valid `related_video_id` pointing to the channel's latest long-form episode (currently `PP19`), and full delivery output under `production/episodes/<ID>/` including matching `.blend` and `-sources.zip` (never `--skip-blend --skip-archive` on delivery builds).

The niche evolution is locked as Audio-First Physics Melody, 0.000mm Anti-AI-Slop Precision, Micro-Stakes Hook 0.5s, and the 55% Mid-Short Rule-Flip Twist. Every Short uses the Shorts -> Long-Form funnel through Related Video to the latest long-form episode.
