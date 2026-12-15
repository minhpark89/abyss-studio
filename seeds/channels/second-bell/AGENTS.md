# Second Bell Pictures — Quy tắc kênh (`second-bell`)

Loạt phim ngắn kể chuyện kịch tính bằng Muse mã `SB`.

## Khởi đầu phiên & Quy trình 4 bước Muse
- Đọc `MEMORY.md`, `WORKFLOW.md` và phần hiện hành của `checkpoint.json`. Theo đúng 4 bước trong [RENDER.md](RENDER.md#dựng-từ-shot-list-đến-bản-duyệt):
  1. Từ kịch bản, chốt nhịp lật, trục nhìn (axis / eye-line) và hồ sơ nhân vật trước khi tạo take.
  2. Lập bảng cảnh và gửi take qua trình gửi Muse nền (giữ biên nhận idempotent; khi có 502 đối chiếu biên nhận cũ trước khi thử lại).
  3. Dựng timeline HyperFrames và kiểm nhịp cắt/đồng bộ âm thanh.
  4. Kiểm trực tiếp khung hình và âm lượng trên MP4 đã mã hóa trong thư mục tập.

## Kiểm chứng & Bàn giao
- Giữ checkpoint độc lập với các kênh khác; không tự mở Chrome hay đăng video.
- Trước khi kết thúc phiên: `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save second-bell` và `check second-bell`.
