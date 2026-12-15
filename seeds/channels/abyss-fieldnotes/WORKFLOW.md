---
channel: abyss-fieldnotes
engine: doc-2d-3d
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
Đọc `CHECKPOINT.md`, `RENDER.md` và `HUMAN_STORYTELLING.md`. Chốt tình huống biển sâu (US en-US, 8–10 phút), câu hỏi mở màn, 2 phương án bìa tranh khắc đen trắng/ngà nhấn hổ phách và storyboard đoạn mở trước khi chuyển sang Gate 1.

## Stage: scene_render
Dựng cảnh 3D bằng Three.js/WebGL tách module (`state.js`, `world.js`, `creatures.js`, `cameras.js`, `ui.js`, `main.js`) và cảnh 2D giải thích đúng chuẩn full-bleed `x=-300..2220`, đủ 3 lớp chiều sâu, 4 góc HUD cân bằng, tiêu đề `#F5B82E` opacity `1.0`. Không để lọt chữ/phụ đề tiếng Việt.

## Stage: qa_funnel
Chạy `check-release-language.py`, kiểm khung hình thực sau mã hóa tại các mốc chính, kiểm âm lượng và `channel-checkpoint.py check abyss-fieldnotes`. Tự sửa tối đa 3 vòng rồi mới báo Gate 2.
