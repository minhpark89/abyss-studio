# Abyss Studio

Ứng dụng Windows dùng chung cho nhiều kênh. Xem [cài đặt và cập nhật bản 1.1.0](APP_RELEASE.md) để chọn máy Roblox hoặc mở bảng tổng quan.

## Kết nối dịch vụ trên máy mới

- **Muse.** Cài Go 1.24 trở lên và chạy `.\Setup.ps1 -Headless -BuildMuse` để biên dịch backend kèm theo. Mở lại cửa sổ desktop, vào mục tài khoản và kết nối tài khoản được phép dùng trên PC này. Gateway tạo kho bí mật và khóa cục bộ khi khởi động. Tác vụ có biên nhận phải được đối chiếu với đúng backend đã nhận tác vụ. Xem [mã nguồn và giấy phép gateway](gateway/LICENSE).
- **Số liệu YouTube.** Chạy `python -m pip install requests pywin32 tzdata`. Chủ kênh nhập OAuth Desktop trong app và cấp quyền trên PC mới. Để cài tác vụ báo cáo lúc 08:00 theo giờ máy, chạy `abyss-studio\scripts\install-fieldnotes-daily.ps1`. Dữ liệu riêng thuộc thư mục `abyss-studio/data/` trên từng máy. Hoàn thành mỗi tập bằng cách kiểm MP4 và lưu checkpoint trong đúng kênh.
- **Render phim.** Máy sản xuất hiện dùng FFmpeg/NVENC, FFprobe, Electron/WebGL, giọng Kokoro và bộ căn từ WhisperX. Bản dựng D007 nằm ở [full-v1](abyss-studio/production/episodes/D007/full-v1). Các script của các tập cũ ghi lại đường dẫn máy sản xuất lúc render. Trên máy mới cần cài các công cụ, model và cập nhật những đường dẫn này trước khi render lại. `VIRAL_RESEARCH_ROOT`, `ABYSS_FFMPEG` và `FFPROBE_PATH` cấu hình các công cụ dùng chung trong phần Node.

## Tư liệu sản xuất từ bản bàn giao tháng 11

- **Abyss Fieldnotes · dựng lại D008.** Trên máy dựng, mở workspace `E:\YOUTUBE` và đọc checkpoint Abyss Fieldnotes. Dựng lại D008 từ đoạn mở và nhạc B đã duyệt, đối chiếu các cảnh cần Muse trong storyboard, kiểm bản mã hóa và lưu bản mới cạnh `full-v1`. [Checkpoint D008](abyss-studio/production/channels/abyss-fieldnotes/CHECKPOINT.md) · [Kết quả kiểm backend Muse](abyss-studio/production/episodes/D008/backend-retest/verification.json)
- **Abyss Fieldnotes.** Theo dõi mốc 24 giờ, 48 giờ và 7 ngày trong [bảng kênh](http://127.0.0.1:4320/fieldnotes). Dùng lịch nội dung, feedback và nguồn khoa học của tập trước để dựng tập tiếp theo. Kiểm bản mã hóa, phụ đề và âm lượng trước khi chủ kênh tự đăng.
- **Second Bell Pictures.** Mẫu hiện hành là SB09 *The Stolen Label*. Xem [hướng dựng còn mở](abyss-studio/production/episodes/SB09/PRODUCTION_HANDOFF.md), [shot và bản dựng](abyss-studio/production/episodes/SB09), [các bước kiểm khẩu hình](codex-video-factory/production/karma-drama/SB09) và [bộ điều phối](codex-video-factory/AGENTS.md). Các thành phần bên thứ ba được nhận diện theo URL, commit và đường dẫn trong [sổ repo](codex-video-factory/REPO_REGISTRY.json).
- **Khôi phục media.** Repo lưu kịch bản, bảng cảnh, hình tham chiếu, mã ghép, phụ đề, nguồn và kết quả QA. Master, take Muse, audio trung gian và trọng số model là tài sản cục bộ. Để phát hoặc dựng lại bản cũ, dùng `python restore-media.py E:\YOUTUBE` khi ổ sao lưu workspace gốc được gắn. Công cụ kiểm hash trước khi sao chép những media có trong danh mục. Có thể tiếp tục sửa code và phát triển tập mới ngay từ bản clone.

