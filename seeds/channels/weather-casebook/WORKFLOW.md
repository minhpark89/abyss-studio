---
channel: weather-casebook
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
Đọc `CHECKPOINT.md`, `RENDER.md` và báo cáo Radar đối thủ gần nhất. Chốt sự kiện thời tiết Mỹ có nguồn xác thực, hook 30 giây đầu và bộ 2 bìa thử nghiệm trước Gate 1.

## Stage: scene_render
Dựng bản đồ/hiện tượng 3D WebGL hoặc đồ họa dữ liệu thời tiết full-bleed tách module, ghép tư liệu nguồn có credit rõ ràng, giữ giọng và phụ đề tiếng Anh Mỹ.

## Stage: qa_funnel
Chạy kiểm ngôn ngữ en-US, kiểm chuyển cảnh, độ lớn âm thanh và `channel-checkpoint.py check weather-casebook`. Tối đa 3 vòng tự sửa trước khi chuyển Gate 2.
