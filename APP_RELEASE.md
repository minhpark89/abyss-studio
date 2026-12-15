# Bàn giao ứng dụng Abyss Studio

Phiên bản 1.2.1 (phát hành ngày 15/12/2026, kế thừa 1.2.0) dùng repo `minhpark89/abyss-studio`, nhánh `main`, tag `v1.2.1`. Bổ sung trình quản lý **Chrome & Proxy v2** 1 dòng/profile (dán thông minh HTTP/HTTPS/SOCKS5+auth, check proxy IP/Quốc gia/ISP/Ping ms 1 chạm & hàng loạt, cảnh báo trùng IP, nút Mở/Đóng + RAM trực tiếp cho Chrome riêng, tạo mới/gắn hồ sơ PC kèm Gmail, khóa 403 bảo vệ Chrome cá nhân, ủy quyền `Codex Studio · Chỉ nháp`), cùng bộ chống treo trình duyệt nền (**Abyss Browser Reaper**, tự đóng Muse sau 3 phút rảnh, và `Abyss Proxy` ngủ thích ứng). Mã commit đang cài xem bằng `git rev-parse --short HEAD` trong thư mục clone. Menu khay hệ thống hiển thị phiên bản desktop.

## Cài Windows và chọn kênh

Cài Git, Node.js 22.12 trở lên và Python 3.11 trở lên. Chạy trong PowerShell:

```powershell
git clone https://github.com/minhpark89/abyss-studio.git
cd abyss-studio
powershell -ExecutionPolicy Bypass -File .\Setup.ps1 -Channel robolox
powershell -ExecutionPolicy Bypass -File .\Start.ps1
```

Máy đã clone bản trước 1.1.0 dùng `git pull --ff-only origin main` một lần khi đã hoàn tất công việc và các dịch vụ đã dừng, rồi chạy Setup. Đổi `robolox` thành slug được giao cho từng máy. Bỏ tham số `-Channel` ở lần cài đầu để mở tổng quan. Thiết lập này chọn màn hình ban đầu. Một người có quyền sử dụng máy vẫn có thể chuyển kênh trong app.

Trên máy Roblox, chuyển riêng bộ Director, asset và ZIP duyệt qua ổ dùng chung, cài Roblox Studio và MCP theo hướng dẫn bộ dựng. Bắt đầu phiên Codex bằng `.\abyss-studio\Open-Channel.ps1 robolox`. Với ZIP duyệt RB012, chạy `python -X utf8 roblox_director/tools/handoff.py receive "D:/ban-giao/review.zip" abyss-studio` từ gốc clone. Lệnh kiểm nội dung và gắn phòng xem vào đúng checkpoint. Mỗi máy cấp quyền tài khoản của chính nó.

## Cập nhật sau mỗi lần phát hành

Bấm chuột phải biểu tượng Abyss trong khay hệ thống → **Cập nhật Abyss Studio**, hoặc bấm đúp `Update.cmd` trong thư mục clone. Trình cập nhật tải commit mới từ nhánh main. Khi dịch vụ còn chạy, nó lưu commit chờ cài. Sau khi các phiên hoàn tất, khởi động lại Windows rồi mở Abyss bằng Start.ps1 hoặc Open-Abyss.cmd. Lần mở này cài bản đã tải trước khi chạy app. Có thể dùng `git rev-parse --short HEAD` để đối chiếu với GitHub.

Nếu Git báo xung đột, giữ nguyên bản cục bộ, đối chiếu tệp có sửa rồi chạy lại cập nhật. Bộ cài chỉ khởi tạo hồ sơ kênh còn thiếu. Video, dữ liệu công việc, Chrome, Google và khóa truy cập thuộc máy vận hành. Để xem quyết định duyệt từ một PC khác, chuyển riêng gói duyệt và biên nhận của đúng kênh. Các máy dùng chung bản phát hành vẫn có tiến độ cục bộ riêng.

## Phát hành từ máy nguồn

Kiểm tra bản 1.1.0 trên Windows đã mở được năm hồ sơ kênh, nhận gói duyệt RB012 và đọc được MP4 từ phòng duyệt. Thử nâng cấp từ commit `7f49205` giữ nguyên nội dung checkpoint đã sửa và tệp dữ liệu riêng. Phép thử dùng các thư mục cài đặt độc lập trên PC nguồn.

Workspace sản xuất của máy nguồn là `E:\YOUTUBE`. Các phiên cùng sửa mã app tại `abyss-studio/`. Thư mục `abyss-studio-github/` trên máy nguồn là checkout đóng gói. Các PC nhận bản dùng một clone và chạy app tại đó.

Phiên phụ trách phát hành đối chiếu thay đổi trên đĩa với GitHub, đưa mã chạy và phụ thuộc cần thiết sang checkout, cập nhật version trong package, lockfile, desktop/release.json và sổ này. Chỉ đưa mẫu khởi tạo đã rút gọn vào `seeds/`. Kiểm diff và bí mật trước khi commit, chạy Verify.ps1 trên bản cài sạch, rồi đối chiếu commit nhánh và tag sau khi được chủ kênh giao phát hành. Ghi tiến độ từng tập vào hồ sơ riêng của kênh.
