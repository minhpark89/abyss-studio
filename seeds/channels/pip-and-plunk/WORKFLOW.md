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
Đọc `AGENTS.md`, `VIRAL_PLAYBOOK.md`, `ENGINE_FORM.md`, `MEMORY.md` và phần hiện hành của `checkpoint.json`. Mở chuyển động ngay từ khung hình đầu (frame 1 / `<0.5s`) với **móc câu đặt cược / câu hỏi thị giác** (`viewer_hook`) và điều kiện thắng/khớp/vỡ rõ ràng trước Gate 1:
- **Phim dài (`PP21+` · `engine-long/`):**
  - Chọn **1 trong 6 `show_format` linh hoạt** (`tournament-bracket` · `gauntlet-evolution` · `faction-war-league` · `paradox-experiment-lab` · `audio-physics-odyssey` · `custom-viral-lab`), **không trùng `show_format` với tập liền trước**, và cứ 4 tập có ít nhất 1 tập `custom-viral-lab` ra mắt cơ chế mới (`scenes/*.js`).
  - Khai báo đầy đủ `show_format`, `act_role` (`trial_act1` cho bản thử 2 phút mở màn, `full_episode` cho tập 9–12 phút), `viewer_hook` và `episode_novelty` trong `episode.json`.
  - Tham chiếu nhanh mẫu sẵn: `engine-long/templates/viral-hybrid-gauntlet/` (Hành trình 4 thế giới kết hợp `ring_escape_midi` + `arena_duel` + `territory_war` + `paradox`) và `engine-long/templates/weapon-championship-bracket/` (Giải đấu nhánh 8 vũ khí).
  - Tập dài hoàn chỉnh đạt **`08:11–12:00` (`>= 480s`, `--strict-midroll`)**, lịch đăng US `04:00–05:00 VN`. Bản thử 2 phút (`trial_act1`) **tuyệt đối không kết thúc sớm lời hứa tiêu đề** hay đặt tên chương `"Final"`.
- **Shorts (`PPS28+` · `engine-shorts/`):** Soạn đúng 3–4 tệp (`short.json`, `state.js`, `scene.js`, tùy chọn `assert.py`), **xoay vòng 4 trụ cột** (`isometric-floor-seal` ↔ `isometric-rainbow-grid` ↔ `ceramic-morph-starter` ↔ `musical-marbles`), **70% dài `12–22s`** (2–3 hiệp/hồi tiến hóa, cấm nhân bản chỉ đổi màu theo luật YPP 2026), gắn `related_video_id` trỏ tập dài mới nhất và hẹn lịch US `03:00 / 06:00 / 09:00 VN`.

## Stage: scene_render
Chạy theo đúng CLI trong `ENGINE_FORM.md` (Zero-Hardcode trong engine, không đụng Chrome cá nhân, luôn dùng `withChannelPage('pip-and-plunk', 'app', ...)`):
- **Phim dài (4 chặng khóa cổng + Creative Guard + Cover Studio):**
  1. `build_episode.py --stage sim` (tự động kiểm `creative_guard.py` chống lặp cơ chế/biome/chốt sổ sớm; thêm `--strict-midroll` cho bản dài, `--allow-short-longform` cho bản thử `trial_act1`).
  2. `--stage audio` (khóa `locked_aac_packet_hash`).
  3. `--stage proxy --retries 3` (720p30 + QA 5 cổng) → chạy `node engine-long/cover_studio.mjs --spec <spec> --out <out>` xuất **3 bìa A/B/C mượt không răng cưa** → `--stage verify --verify-profile proxy` tái sinh `review/review.html` để chủ kênh duyệt trước khi chạy 4K.
  4. `--stage master --retries 3` (4K60 single-pass `h264_nvenc` sao nguyên luồng AAC đã khóa).
- **Shorts:** `build_short.py --spec <dir> --out <dir> --stage stills` (duyệt khung mốc) → `--stage all` (WebCodecs 1080×1920@60fps CFR + âm thanh ASMR tự tổng hợp `-15.5 LUFS` đồng bộ `0` mẫu + `.blend` proof `0.000mm` + `sources.zip`).

## Stage: qa_funnel
Chạy kiểm mượt 60fps, khung hình đứng/đen, khung chuyển cảnh toàn khung (0 dải đen / 0 chữ chồng), đồng bộ âm thanh va chạm, độ lớn LUFS/True-Peak, trình phát Chromium `0` khung rớt (`build_short.py --stage qa` hoặc `build_episode.py --stage verify --player-mode fast` + `--stage package` xuất đủ 4 tệp `en-US` + `manifest.json` kèm mốc `MM:SS` và 3–4 mốc mid-roll). Soi trực quan contact sheet + 3 ảnh bìa A/B/C ở `1920×1080` và `160×90` trước khi báo duyệt. Ghi `execution_trace.json` nếu dựng qua `codex-video-factory`, kiểm ngôn ngữ `en-US` và chạy `channel-checkpoint.py save pip-and-plunk` rồi `check pip-and-plunk`. Tự sửa tối đa 3 vòng trước Gate 2.

## Permanent Long-Form Viral & Diversity QA Policy

All Long-Form episodes (`>= 3` scenes) built by `engine-long/build_episode.py` must pass **`creative_guard.py`** (enforced automatically at Stage 1, pre-flight, and Codex `PostToolUse` hook) without hardcoding episode IDs:

- **Anti-Monotony & Multi-Mechanic Guard:** Max 2 consecutive scenes of the same primitive family (max 3 for `tournament-bracket` with unique weapon pairs & biomes); zero back-to-back identical `(module, variant, theme)`; `>= 2` distinct mechanics on trials (`<= 55%` dominance) and `>= 3` on full episodes (`<= 45%` dominance, or `>= 2` non-duel intermissions in full brackets).
- **8-Biome Visual & Multi-Timbre Audio Guard:** Episodes with `>= 3` WebGL3D scenes must use `>= 3` distinct visual biomes (`midnight`, `plum`, `obsidian`, `crimson`, `emerald`, `arctic`, `solar`, `slate`), and `>= 4`-scene episodes must vary audio instruments/profiles (`>= 2` distinct signatures).
- **Trial-to-Full Act-1 Continuity Guard:** Trial previews (`act_role: "trial_act1"` or `< 480s`) must keep the macro-arc OPEN — blocking premature `"Final/Finale"` chapter titles and blocking trials that already exhaust the title's promised ring/level count before minute 8.
- **Anti-Sawtooth 3-Variant Cover Policy:** Use `engine-long/cover_studio.mjs` for smooth vector-glow comet trails and 3 distinct A/B/C packaging archetypes (`tension_mystery`, `vs_showdown`/`territory_clash`, `extreme_split` with high scale contrast), avoiding discrete `world.beam()` sawtooth artifacts and weak `1 vs 6` splits.
- **Continuous Evolution & YPP Safety:** Declare `show_format`, `act_role`, `viewer_hook`, and `episode_novelty`; rotate `show_format` every episode; debut a custom `scenes/*.js` breakthrough mechanic at least 1 in every 4 long-form episodes; keep `.blend` + `-sources.zip` YPP proof.

## Permanent Shorts QA policy

All Shorts built by `engine-shorts/build_short.py` now pass five hard gates. The schema and engine enforce the values without hardcoding episode IDs inside `engine-shorts/`.

- Full-bleed Corner Guard checks four encoded 8x8 px corners and fails below luma 14 for floor-seal, rainbow-grid, territory-war, or any spec requiring full bleed.
- Zero-Intersection and Flush-Fit Guard requires substantive track-measured `geometry_checks` from `assert.py` (via `assert_dynamic_no_overlap` and `assert_tracked_flush_seal`, never hardcoded literal arrays), zero AABB overlap across animated frames, and final flush error at or below 0.002 scene units for floor-seal, rainbow-grid, territory-war, and ceramic-morph.
- Audio Density and Second-Half Escalation Guard requires 2.8 onsets per second for 12-24s Shorts, no event gap above 1.4s, and second-half density at least 1.20x first-half density.
- Loop Continuity & Hygiene Guard rejects UTF-8 BOM in spec files, rejects English singular/plural counter typos (`1 RINGS`), and blocks tail hard-snaps (`frame N-2 -> N-1` `tail_jump_mae`) used to mask broken loop seams.
- Spec, Twist & YPP Proof Guard requires `hooks.twist_s` at 45-65% of duration, a valid `related_video_id` pointing to the channel's latest long-form episode, and full delivery output under `production/episodes/<ID>/` including matching `.blend` and `-sources.zip` (never `--skip-blend --skip-archive` on delivery builds).

The niche evolution is locked as Audio-First Physics Melody, 0.000mm Anti-AI-Slop Precision, Micro-Stakes Hook 0.5s, and the 55% Mid-Short Rule-Flip Twist. Every Short uses the Shorts -> Long-Form funnel through Related Video to the latest long-form episode.
