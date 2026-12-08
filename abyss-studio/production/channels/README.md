# Chọn kênh sản xuất

Trên PC này, chọn **Weather Casebook** cho loạt thời tiết Mỹ và **Abyss Fieldnotes** cho kênh biển sâu. “Kênh mới” trong mạch công việc Buffalo hiện trỏ tới [checkpoint Weather Casebook](weather-casebook/CHECKPOINT.md). [Brief phát triển kênh](../channel-development/BRIEF.md) lưu quá trình nghiên cứu. Second Bell Pictures hiện được tối ưu trên PC khác.

Mỗi kênh có một thư mục riêng. Mở checkpoint để biết tập nào đang làm, xem bản dựng và đọc việc cần tiếp tục. Hướng dẫn dựng nằm cạnh checkpoint.

Trong app, mở bảng việc bằng `/?workspace=<slug>#channels` và tiến độ bằng `/control-room?channel=<slug>#pipeline`. Bảng việc lưu lịch sử hoàn thành. Màn tiến độ đọc tập hiện hành và hàng đợi từ checkpoint của kênh. Nếu kênh chưa có bảng, chọn **Tạo bảng kênh** trong không gian của kênh đó.

Mục **Chrome & proxy** tại `/control-room?channel=<slug>#chrome` quản lý hồ sơ chủ kênh dùng để kiểm tra thủ công. Chọn hồ sơ Chrome trên PC, dùng **Cài tiện ích cho hồ sơ** một lần trong đúng hồ sơ rồi bấm **Lưu proxy** để áp dụng địa chỉ và màu. Các kênh cùng dùng một hồ sơ sẽ thấy cùng proxy. **Lưu hồ sơ cho kênh** đổi liên kết giữa kênh và hồ sơ. Với Chrome riêng của kênh, mở lại cửa sổ sau khi đổi proxy. Các phiên Codex tiếp tục dùng trình duyệt nền theo hướng dẫn của workspace.

Mỗi kênh có mục **Phân tích YouTube** tại `/control-room?channel=<slug>#analytics`. Với kênh mới, dán địa chỉ Studio chứa `/channel/UC…` và cấp quyền Google trong đúng hồ sơ quản lý. Nếu mã kênh đã có trong checkpoint, dùng ngay **Chép liên kết Google**. Khi đã kết nối, nút **Đồng bộ số liệu** cập nhật danh mục video và yêu cầu báo cáo Analytics cho mã kênh đã chọn.

| Tên dùng với Codex | Checkpoint | Hướng dẫn dựng |
| --- | --- | --- |
| Weather Casebook · loạt `WC` | [Mở bàn giao](weather-casebook/CHECKPOINT.md) | [Dựng tài liệu thời tiết Mỹ](weather-casebook/RENDER.md) |
| Abyss Fieldnotes · loạt `D` | [Mở bàn giao](abyss-fieldnotes/CHECKPOINT.md) | [Dựng phim biển sâu](abyss-fieldnotes/RENDER.md) |
| Second Bell Pictures · hồ sơ cũ trên máy này | [Mở bàn giao đã lưu](second-bell/CHECKPOINT.md) | [Dựng phim truyện](second-bell/RENDER.md) |
| Pip & Plunk · loạt video dài hai viên bi `PP` | [Tiếp tục tập dài đầu tiên](pip-and-plunk/CHECKPOINT.md) | [Nguồn dựng và sáu Shorts mẫu](pip-and-plunk/RENDER.md) |
| Trạm Số Bảy · tên đề xuất cho Shorts Roblox Việt `RB` | [Bản RB004 theo mẫu Rô](robolox/CHECKPOINT.md) | [Nghiên cứu, kịch bản và nguồn 3D](robolox/RENDER.md) |

Mở **Trung tâm theo dõi → Kế hoạch hằng ngày**, chọn kênh rồi chọn tập. Mỗi không gian lưu định hướng niche, việc theo ngày Việt Nam, ghi chú và sáu bước của từng video dài. Có thể thêm video dự kiến khi kênh chưa kết nối YouTube. Đọc quyết định gần nhất trước khi chốt brief, rồi ghi bài học sau các mốc 24 giờ, 48 giờ và 7 ngày. Số giờ và lượt Shorts đủ điều kiện kiếm tiền lấy từ mục Kiếm tiền của chính kênh. [Mở kế hoạch trong Studio cục bộ](http://127.0.0.1:4320/control-room#plan)

## Gọi từ PowerShell

Trong Trung tâm theo dõi, mục **Hồ sơ Chrome** liệt kê hồ sơ của các kênh trên PC. Chủ kênh chọn hồ sơ đang dùng để mở Studio thủ công, hoặc lưu một hồ sơ riêng của kênh kèm proxy. **Chép liên kết Google** lấy lại liên kết của lượt đang chờ. Hoàn tất trước giờ hết hạn app hiển thị. Nếu Chrome dừng ở địa chỉ 127.0.0.1 sau khi cho phép, dán toàn bộ địa chỉ vào **Liên kết Google trả về** trong app rồi bấm **Hoàn tất kết nối**. Sau khi xác nhận đúng kênh, app cập nhật Kho video và số liệu YouTube. [Quản lý Chrome theo kênh](http://127.0.0.1:4320/control-room#chrome)

Chrome trên màn hình dành cho chủ kênh. Có thể mở [Trung tâm theo dõi](http://127.0.0.1:4320/control-room) hoặc YouTube Studio trong Chrome trong khi Codex chạy lệnh và các tác vụ Chromium ẩn. Từ gốc workspace, `node abyss-studio/scripts/channel-browser.mjs weather-casebook app` đọc bảng kênh bằng hồ sơ vận hành riêng. Dùng `studio` để kiểm truy cập Studio khi đã gắn mã kênh. Đối với thao tác riêng tư cần đăng nhập, chính chủ kênh chạy `node abyss-studio/scripts/channel-browser.mjs weather-casebook login` ở terminal thường, đăng nhập và đóng cửa sổ riêng đó. Đổi `weather-casebook` theo kênh. Số liệu Analytics trong app dùng quyền Google API riêng. Khi cảnh báo hết hạn hiện trên tổng quan, chủ kênh bấm **Kết nối lại Google**, kiểm tên và mã kênh rồi xác nhận. Mục **Hướng dẫn đồng bộ** có lối đến cài đặt và có thể đóng lại.

Để chạy hai phiên Codex trên hai kênh, mở hai terminal tại `E:\YOUTUBE` và chạy một dòng ở mỗi terminal. Mỗi lệnh đặt thư mục làm việc vào hồ sơ của kênh đã chọn.

```powershell
.\abyss-studio\Open-Channel.ps1 abyss-fieldnotes "Tiếp tục đề xuất tập 3 của mùa sinh tồn."
.\abyss-studio\Open-Channel.ps1 pip-and-plunk "Tiếp tục đề cương PP07."
```

Trong Trung tâm theo dõi, chọn kênh rồi bấm **Mở kênh trong cửa sổ riêng**. URL giữ mã kênh khi tải lại. Trong **Kho video**, mở YouTube Studio từ dòng của từng video. **Xem dung lượng MP4** liệt kê tệp giao, các bản liên kết và ước tính dung lượng thật. Bấm xóa để ghi biên nhận, sau đó dọn đúng các MP4 đã liệt kê. Lệnh tương đương từ gốc workspace là `python -X utf8 abyss-studio/scripts/published_media.py <kênh> <tập> <video-ID>`. Sau khi xem trước có thể thêm `--confirm <token>` để thực hiện. Biên nhận lưu ID, URL Studio, thời điểm, đường dẫn và SHA-256. Khi cần bản nguồn cho lần dựng khác, giữ master đó tại máy.

Mở một phiên mới từ bất kỳ thư mục nào. Đặt tên kênh ngay đầu câu. Nếu muốn một mẫu, ghi thời lượng. Nếu muốn dựng hết phim, ghi “toàn tập”. Trên máy này dùng `codex.cmd` để gọi đúng chương trình. Tham số `-C` mở workspace có hướng dẫn và hồ sơ của xưởng. [Tài liệu lệnh Codex CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

Dùng câu sau khi chỉ muốn đọc bàn giao để chuyển phiên.

```powershell
codex.cmd -C "E:\YOUTUBE" "Weather Casebook. Đọc checkpoint WC001 và hồ sơ ra mắt Buffalo 1977."
```

Dùng câu sau để kiểm gói đăng của một tập đã dựng.

```powershell
codex.cmd -C "E:\YOUTUBE" "Kênh Abyss Fieldnotes. Đọc checkpoint, kiểm D012 và các Short rồi chọn việc tối ưu tiếp theo."
```

Khi đã chốt ngách, dùng lệnh sau để nối sang xây dựng kênh.

```powershell
codex.cmd -C "E:\YOUTUBE" "Tiếp tục Weather Casebook WC001. Dùng mẫu V4 và đề cương đã lưu để dựng toàn tập Buffalo 1977."
```

## Lưu cho phiên sau

- Codex đọc `CHECKPOINT.md` và `RENDER.md` của kênh được gọi, sau đó mở kịch bản, bản dựng và hồ sơ duyệt được liên kết. Nếu người dùng chỉ ghi mã tập, chọn kênh theo tiền tố trong bảng.
- Khi có kết quả mới hoặc cần chuyển phiên, cập nhật `checkpoint.json` trong đúng thư mục kênh. Ghi ngày theo giờ địa phương, tập, quyết định của chủ kênh, phạm vi mẫu/toàn tập, trạng thái duyệt và đăng, việc tiếp theo, tệp bằng chứng và biên nhận còn mở. Đường dẫn trong JSON tính từ `abyss-studio`. Chỉ lưu mã biên nhận, trạng thái và vị trí hồ sơ cục bộ.
- Dùng `save` cho kênh vừa cập nhật. Lệnh tạo trang `CHECKPOINT.md` và giữ từng phiên bản nội dung trong `history/`, kể cả khi đang dở hoặc đang chờ Muse. Dùng `check` để đối chiếu bản bàn giao, tệp thực, SHA-256 của master có biên bản và các tệp trong manifest đã khai báo. Ghi kết quả còn thiếu vào checkpoint để người sau biết cần kiểm tiếp.
- Các script cũ của từng tập vẫn có thể cập nhật sổ kỹ thuật chung. Sau khi dùng chúng, ghi kết quả vào checkpoint của kênh đang làm. Khi mở thêm kênh, tạo thư mục cùng cấu trúc, chọn tiền tố tập riêng và thêm một hàng vào bảng trên.

Các lệnh sau đọc hoặc lưu checkpoint từ workspace.

```powershell
Set-Location 'E:\YOUTUBE'
python -X utf8 abyss-studio/scripts/channel-checkpoint.py list
python -X utf8 abyss-studio/scripts/channel-checkpoint.py show "Second Bell Pictures"
python -X utf8 abyss-studio/scripts/channel-checkpoint.py save second-bell
python -X utf8 abyss-studio/scripts/channel-checkpoint.py check second-bell
```

## Gói bàn giao để chủ kênh tự đăng YouTube

1. Giao bản MP4 cuối với hình và tiếng đã kiểm. Hai kênh dùng khung ngang. Giữ tốc độ khung hình theo nguồn và timeline đã duyệt. Với MP4 H.264, xuất progressive, âm thanh AAC-LC 48 kHz và đặt thông tin phát ở đầu file để phát qua mạng. [Thiết lập mã hóa YouTube khuyến nghị](https://support.google.com/youtube/answer/1722171?hl=en)
2. Giao tựa và mô tả tiếng Anh Mỹ có thể sao chép, thumbnail đúng nội dung và dễ đọc ở kích thước điện thoại, phụ đề tiếng Anh khớp lời nói. Thêm chương khi có ích cho tập. Liệt kê nguồn, quyền sử dụng và chọn khai báo phù hợp trong YouTube Studio với cảnh tổng hợp chân thực. [Hướng dẫn khai báo của YouTube](https://support.google.com/youtube/answer/14328491?hl=en)
3. Trên chính MP4 cuối, kiểm phát từ đầu đến cuối, khung mở/kết, điểm nối, thoại hoặc lời kể, độ lớn âm thanh, chữ và thời điểm phụ đề xuất hiện. Chạy `python -X utf8 abyss-studio/scripts/check-release-language.py "<đường dẫn thư mục delivery>"` từ workspace. Ghi kết quả, SHA-256 của master, danh sách file giao và phần chờ người duyệt.
4. Đặt link tới thư mục hoặc trang bàn giao trong checkpoint. Ghi riêng tình trạng kiểm kỹ thuật, chủ kênh duyệt và thực tế đã đăng. Khi chủ kênh xác nhận đăng, ghi URL và thời điểm. Lệnh “chuẩn bị gói để tôi tự đăng” kết thúc ở bản giao cục bộ.

Với seri SxxExx của Abyss, đặt các JPG dùng để đăng trong `delivery` của bản hiện hành. Khai báo tên tệp theo thứ tự A, B trong `abyss-fieldnotes/series-releases.json`. Khi có tiêu đề B, lưu vào `title-B-en.txt` cùng thư mục. Chạy `node abyss-studio/scripts/index-fieldnotes-series.mjs` từ workspace rồi kiểm ảnh, tên tệp và đường dẫn trên `/fieldnotes?episode=<mã tập>`. Trang **Lấy tệp đăng** dùng cùng thư mục cho MP4, bìa và phụ đề của tập.
