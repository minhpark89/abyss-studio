# Trạm Số Bảy / Roblox — Quy tắc kênh (`robolox`)

Loạt phim 3D Roblox kể chuyện mã `RB` dựng bằng `roblox_director/`.

## Khởi đầu phiên & Phạm vi
- Đọc `MEMORY.md`, `WORKFLOW.md` và phần hiện hành của `checkpoint.json`; tra `RENDER.md` khi cần chi tiết ánh sáng, nhân vật hoặc capture 60fps.
- Khi sửa kịch bản Lua/JSON trong `roblox_director/`, luôn chạy kiểm nhanh không cần GPU: `python -X utf8 abyss-studio/scripts/roblox_headless_ci.py`.
- Lưu ý phân công đa PC: PC 24/7 (`ABYSS_ROLE=hybrid`) có thể đang tối ưu/render Roblox — kiểm tra chủ ghi kênh (`channel_owners`) trước khi ghi đè checkpoint hoặc tài sản tập.

## Kiểm chứng & Bàn giao
- Đóng gói bàn giao cục bộ / đẩy CAS qua `universal-handoff.py` thay vì chép ZIP thủ công.
- Trước khi dừng phiên: `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save robolox` và `check robolox`.
