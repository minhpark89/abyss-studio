# Abyss Fieldnotes — Quy tắc kênh (`abyss-fieldnotes`)

Kênh tài liệu khoa học biển sâu thị trường Mỹ (`en-US`, 8–10 phút, chuẩn D001). Khởi đầu phiên bằng `MEMORY.md`, `WORKFLOW.md` và cửa sổ hiện hành của `checkpoint.json`; chỉ đọc `CHECKPOINT.md` / `RENDER.md` theo từng mục cần dùng (không đọc lại toàn bộ hồ sơ lịch sử D001–D007 hay 720 KB `START_HERE.md`/`SESSION_HANDOFF.md`/`state.json` trừ khi đối chiếu lịch sử cụ thể).

## Ngôn ngữ & Chữ cho khán giả (bắt buộc từ D008+)
- Toàn bộ giọng đọc, chữ trên hình và phụ đề phải là **tiếng Anh Mỹ (`en-US`)**. Không đóng, nhúng hoặc kèm phụ đề tiếng Việt trong gói video.
- Mã tập, mã ca lặn và tên công cụ dựng chỉ dùng trong hồ sơ sản xuất, không lộ trên khung hình khán giả (xem [RENDER.md](RENDER.md#chữ-trong-bản-dành-cho-khán-giả)). Kiểm hai góc trên của MP4 và chạy `python abyss-studio/scripts/check-release-language.py <thư mục delivery>` trước bàn giao.
- Dựng tiêu đề và thẻ giải thích di chuyển vào theo lời đọc rồi giữ yên; kiểm trực tiếp trên bản đã mã hóa. Áp dụng `abyss-studio/production/MEDIA_QA_ADDENDUM_20261117.md` (kiểm mốc từ/cue, khung hình sau mã hóa, điểm chuyển cảnh, loudness; không tự cắt mọi khoảng nghỉ hay áp LUT/fps cố định).

## Quy trình sản xuất & Muse chạy nền
- User ủy quyền quản lý sản xuất cục bộ với account Muse daily (`abyss-studio/data/muse-daily-profile`, `muse-daily-01`). Không chạy `pilot`/`render-all` cũ; không submit lại job có biên nhận mơ hồ (`sending`/`unknown`).
- **Cấm dùng Muse biến ảnh minh họa 2D thành video để tính là cảnh hybrid.** 2D giải thích phải dựng bằng mã/module; Muse chỉ tạo cảnh chân thực có chuyển động chủ thể và môi trường bám lời kể.
- Trước khi kết thúc mốc lớn: cập nhật `checkpoint.json` + `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save abyss-fieldnotes` rồi `check abyss-fieldnotes`; chạy `python abyss-studio/scripts/daily-status.py --validate` khi cập nhật sổ `state.json`/`journal.jsonl`.

## Chuẩn hình 2D bắt buộc (từ 17/11/2026)
1. **MANDATORY FULL-BLEED GEOMETRY:** Mọi đáy biển, bề mặt xương, trầm tích, mặt nước và tầng địa chất phải tràn cả hai mép sau phép biến đổi camera: tối thiểu `x=-300..2220`, kéo xuống `y=1080..1300` trên khung `1920x1080`. Không vẽ địa hình thành khối cắt lơ lửng hay hở đen đáy.
2. **3-PLANE DEPTH ARCHITECTURE:**
   - `BackgroundPlane`: gradient chiều sâu (`#0B3B54` → `#020D16`), 6–8 luồng sáng khuếch tán chéo opacity `0.07–0.12` (không gán là ánh mặt trời biển sâu), bóng bối cảnh xa opacity `0.12–0.18` blur `2px`.
   - `MidgroundSubject`: chủ thể chiếm tối thiểu `45–60%` khung, cutaway/X-ray mở mượt bằng mask hữu cơ viền sáng `#5BC0BE`.
   - `ForegroundHUDPlane`: đúng 35 hạt bụi/sáng phân bố toàn `1920x1080`, thước mảnh dọc opacity `0.25`. Không bịa số đo; ghi tỷ lệ minh họa khi phóng đại.
3. **BALANCED HUD & CALLOUT CARDS:** Nhãn giải thích nằm trong `GlassHUDCard` (`rgba(8,20,32,0.78)`, viền `1px solid rgba(255,255,255,0.18)`) kèm thông số có nguồn; cân bằng 4 góc phần tư, đầu leader bám đúng hình học sau camera.
4. **HIGH-CONTRAST TITLE RULE:** Sub-title `#FFFFFF` opacity `0.90`, weight `600`, letter-spacing `0.2em`; Main title `#F5B82E` opacity luôn `1.0`, weight `800`, shadow `0 4px 20px rgba(0,0,0,0.6)` (không fade mờ đầu cảnh). Badge `ENLARGED BIOLOGICAL ILLUSTRATION` bo góc ở trên phải/gắn thước, không đặt sát vùng phụ đề.
5. **Kiểm chứng mẫu ngắn:** Xem still tại các mốc đại diện và điểm nối Muse/2D trước render; sau render phải kiểm frame trực tiếp từ MP4 thực, âm lượng và phát thử. Chỉ xuất mẫu ngắn khi chủ kênh yêu cầu xem trước; giữ bản cũ để đối chiếu.
