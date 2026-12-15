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
Đọc `CHECKPOINT.md` và `RENDER.md`. Lập danh sách màn mô phỏng vật lý thỏa mãn (4K60), nhịp tăng dần kịch tính và câu hỏi thị giác ngay 3 giây đầu trước Gate 1.

## Stage: scene_render
Dựng từng chương mô phỏng độc lập theo CAS Action Cache (chỉ render lại chương thay đổi), xuất H.264 60 fps ổn định PTS và âm thanh va chạm đồng bộ khung.

## Stage: qa_funnel
Kiểm khung hình đứng/đen, FPS 60 ổn định, âm lượng tổng và `channel-checkpoint.py check pip-and-plunk`. Tự sửa tối đa 3 vòng trước Gate 2.
