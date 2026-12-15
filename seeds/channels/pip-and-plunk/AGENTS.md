# Pip & Plunk — Quy tắc kênh (`pip-and-plunk`)

Loạt hoạt hình ngắn mã `PP` (bao gồm các tập dựng qua `codex-video-factory`).

## Khởi đầu phiên & Phạm vi
- Đọc `MEMORY.md`, `WORKFLOW.md` và phần hiện hành của `checkpoint.json`; tra `RENDER.md` khi cần thông số dựng.
- Nếu chạy lệnh dạng "Tạo tập mới cho niche …" hoặc "Chạy niche …", đọc `codex-video-factory/AGENTS.md`, `niches/<niche>/niche.json` và `codex-video-factory/REPO_REGISTRY.json`, ghi `execution_trace.json` trong repo đó rồi cập nhật checkpoint kênh sau khi kiểm bản xuất.

## Kiểm chứng & Bàn giao
- Kiểm trực tiếp khung hình MP4, âm lượng và gói đăng cục bộ trước khi bàn giao.
- Trước khi dừng phiên: `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save pip-and-plunk` và `check pip-and-plunk`.
