---
channel: robolox
engine: roblox-3d
market: VN
language: vi-VN
owner_node_default: desktop-roblox
max_concurrency: 1
gpu_class: roblox-studio-gpu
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
Đọc `CHECKPOINT.md`, `RENDER.md` và kịch bản `demo/story.json`. Chốt 5 nhịp câu chuyện ngắn dọc 9:16 (60 fps), câu hỏi ngay 2 nhịp đầu và 5 góc máy trước Gate 1.

## Stage: scene_render
Thực thi trên PC nắm quyền chủ ghi Roblox (`desktop-roblox`). Giữ nguyên rig R6, ánh sáng Realistic, đồng bộ giọng F5 ViVoice + miệng mở/ngậm theo khung, xuất MP4 1080x1920 60fps.

## Stage: qa_funnel
Chạy `roblox_director/tools/verify_video.py` (PTS 60fps, cut-delta, phụ đề, âm thanh) và đẩy gói duyệt lên Hub CAS qua `universal-handoff.py push` (không cần chép ZIP tay). Tối đa 3 vòng tự sửa trước Gate 2.
