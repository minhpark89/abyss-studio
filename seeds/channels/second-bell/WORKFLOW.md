---
channel: second-bell
engine: drama-muse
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
Đọc `CHECKPOINT.md`, `RENDER.md` và `codex-video-factory/niches/karma-drama/niche.json`. Chốt nhịp lật, trục nhìn, hồ sơ nhân vật và bảng cảnh trước khi tạo take Muse ở Gate 1.

## Stage: scene_render
Chỉ gửi take Muse qua biên nhận nền có `Idempotency-Key` (reconcile trước khi thử lại nếu 502). Dựng timeline bằng HyperFrames / FFmpeg 24 fps, giữ đồng bộ thoại và phản ứng.

## Stage: qa_funnel
Chạy `drama_gate.py`, kiểm đồng bộ khẩu hình (SyncNet/VAD), kiểm ngôn ngữ en-US và `channel-checkpoint.py check second-bell`. Tối đa 3 vòng pickup tự động rồi báo Gate 2.
