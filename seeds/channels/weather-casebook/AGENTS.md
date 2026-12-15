# Weather Casebook — Quy tắc kênh (`weather-casebook`)

Loạt phim tài liệu thời tiết Mỹ mã `WC` (`en-US`, chuẩn phim tài liệu lưu trữ + dữ liệu khí tượng).

## Khởi đầu phiên & Tệp trọng tâm
- Đọc `MEMORY.md`, `WORKFLOW.md` và phần hiện hành của `checkpoint.json` trước khi thao tác; chỉ tra `CHECKPOINT.md` hoặc `RENDER.md` ở đúng phần tập đang xử lý.
- Mọi yêu cầu "Kênh mới" trong mạch Buffalo, "Buffalo 1977" hoặc `WCxxx` thuộc kênh này.
- Phiên có Chrome do chủ kênh gửi phải đối chiếu đúng `youtube_channel_id` trước khi thiết lập YouTube.

## Kiểm chứng & Bàn giao
- Không bịa số liệu thời tiết, tọa độ bão hay trích dẫn nhân chứng; mọi con số hiển thị phải bám nguồn kiểm chứng.
- Kết thúc bằng gói cục bộ sẵn sàng cho chủ kênh tự đăng (không tự publish/upload).
- Trước khi dừng phiên: cập nhật `checkpoint.json` rồi chạy `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save weather-casebook` và `check weather-casebook`.
