---
channel: drama-action
engine: drama-muse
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
Đọc `CHECKPOINT.md`, `RENDER.md` và `drama-pipeline-lab/README.md`. Chốt công thức **Packaging First** (Title + 2 Bìa A/B tương phản cao + Móc câu hành động 15 giây đầu + 6 trường đạo diễn xung đột/bằng chứng/cái giá/hệ quả) trước khi render take ở Gate 1.

## Stage: voice_synthesis
Dùng bộ **Giọng đọc Cảm xúc đa ngôn ngữ** (`scripts/voice_director.py` → `voice_engine.py` → `voice_master.py` → `voice_qa.py`) theo cấu hình `config/voice-presets.json` (`drama-action`). Bắt buộc đạt `expressiveness_score >= 82`, `LRA >= 4.5 LU`, `0` khoảng lặng số tuyệt đối (`digital_zero_runs == 0`), và có chuyển nhịp rõ giữa `[whisper]` / `[tense]` / `[gruff_anger]` / `[urgent_action]` / `[warm_reveal]`.

## Stage: scene_render
Ưu tiên chạy trên **PC 24/7 (`pc-247-hub` · `100.65.133.58`)** song song kênh `robolox`. Khóa nhân vật, đạo cụ và trục nhìn qua `drama-pipeline-lab/pipeline.py`, gửi take Muse qua biên nhận nền có `Idempotency-Key` (đối chiếu biên nhận trước khi gửi lại nếu 502), xuất 1080p24 NVENC CQ24 (VMAF ≥ 96) và quản lý từng cảnh qua **Scene DAG** để sửa lẻ không render lại toàn tập.

## Stage: qa_funnel
Chạy `qa_funnel.py` (3 tầng 0 USD) + `drama-pipeline-lab/direct.py cuts` kiểm đứt mạch hành động, đồng bộ khẩu hình/thoại, âm lượng `-14 LUFS`, ngôn ngữ và `channel-checkpoint.py check drama-action`. Tối đa 3 vòng sửa tự động rồi trình chủ kênh duyệt Gate 2 trong Phòng duyệt Frame.io.
