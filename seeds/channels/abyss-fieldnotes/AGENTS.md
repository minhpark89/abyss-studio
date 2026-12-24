# Abyss Fieldnotes — Quy tắc kênh (`abyss-fieldnotes`)

Kênh tài liệu điều tra khoa học biển sâu thị trường **Mỹ (`en-US`, chuẩn 6-Act ApexMorph `11–13 phút` [`~1,850–2,050 từ`] + 3 Companion Shorts `28–35s`)**.

## Khởi đầu phiên & Khóa Engine Chặng 2 (Bắt buộc)
- Đọc theo thứ tự: `MEMORY.md`, `WORKFLOW.md`, **`ENGINE_FORM.md`**, `growth-profile.json` và phần hiện hành của `checkpoint.json`. Không đọc lại toàn bộ lịch sử D001–D007 hay tệp handoff cũ trừ khi cần đối chiếu cụ thể.
- **Chuẩn sản xuất 1 lệnh (`S03E04+`):** Mọi tập dài và Companion Short dựng 100% qua **`engine-fieldnotes/run_episode.py`** từ 1 thư mục tập sạch (`episode.json` + `media/` nội bộ, mẫu chuẩn flagship: `engine-fieldnotes/examples/s03e04-apex-12m/episode.json`).
- **Cấm tuyệt đối:** viết tay 19 tệp rời mỗi tập, dựng 3D nhựa kiểu Three.js cũ, sao chép mã từ `S03E01..S03E03`, đạo văn kịch bản (bắt buộc `0` trùng 4-gram/5-gram), hay nhúng đường dẫn ngoài/chéo tập (`E:/DROPSHIP/...`, `../../D006/...`, `../../S03E*`, `SB01/...`). Mọi công cụ FFmpeg/FFprobe dùng bản đóng gói tại `abyss-studio/tools/ffmpeg-nvenc/`.

## 4 Cổng Cứng Không Được Bỏ Qua
1. **Gate 0 Packaging Lab (`engine-fieldnotes/packaging_lab.py` + `cover_lab.mjs` + `art_engraver.py`) — Chạy TRƯỚC mọi Voice/Render:**
   - **5 tiêu đề US** (`42–55` ký tự, trần cứng `58`, đơn vị Mỹ `ft/miles/lbs`, 0 trùng từ với bìa, điểm `>= 80` / mục tiêu flagship `>= 95/100`).
   - **Thương hiệu Bìa Flagship (`apexmorph-charcoal`):** Đơn sắc than chì/khắc cào + Đỏ máu (**`#000000` + `#FFFFFF` + `#FF1A1A`**, **0 hộp khung chữ**, mũi tên đỏ cong hữu cơ chỉ trúng manh mối) cho bộ 3 biến thể Test & Compare (`A1`/`A2`/`A3`, tùy chọn đối chứng **V2 Real ROV Split**, `1280×720`, pHash `>= 18/64`, HSV `<= 0.65`, WCAG chữ `>= 7.0:1`, chủ thể `>= 4.5:1` ở `160×90`, đo bằng **Watch-Time Share**). Hỗ trợ **Hybrid Cover Art** qua `artwork_path` hoặc `--art-v1`/`--art-v2`/`--art-v3`.
   - **Chuẩn Artwork Bìa Biển Sâu (`S03E06+`):** Tách biệt hoàn toàn phong cách giữa video và bìa — trong video dùng 2D Editorial + Tư liệu thật, còn **artwork nền bìa BẮT BUỘC là tranh khắc than chì/scratchboard biển sâu giàu không khí 3 lớp** (tiền cảnh vật chứng/sinh vật sắc nét + tàu ROV rọi đèn volumetric tạo tỷ lệ + hậu cảnh vực tối/tuyết biển/bóng rình rập, giữ vùng chữ tối thuần `#000000`); **CẤM** lấy nguyên khung vector 2D nét trơn dễ thương từ cảnh video dán lên nền đen phẳng làm bìa.
   - **Bộ Máy Kể Chuyện 6-Act `11–13 Phút` Chuẩn ApexMorph (`qa_retention_script`):** Giọng trò chuyện tự nhiên, dí dỏm, giàu ví von đời thường (cấm văn báo cáo khô khan). Mở `0:00–0:30` nhịp nhanh **`158–166 WPM`** (`meta.intro_fast_window_s = 30.0`): sự kiện thật và con số bất ngờ trong 4 giây đầu, nêu quy luật, chỉ ra ngoại lệ và mở câu hỏi trước `0:25`; nhịp leo thang `<= 45s`; **3 Mid-Roll cliffhangers** (`~2:50`, `~5:25`, `~9:05`); **3 Interactive Pauses**; **CẤM spoil thủ phạm trước `65%`**; **Act 5 đặc sản *"Could you meet one? 3 choices"*** sinh tồn ngôi thứ hai; kết **Full-Circle *"Remember the rule"*** callback + **Non-Outro Series Bridge** (nửa phải End-Screen `x=960..1919` sạch).
2. **Tường Lửa Bản Quyền Thương Mại (`engine-fieldnotes/media_fetch.py` + `used-media-hashes.json`):**
   - **CHỈ dùng nguồn thương mại hợp lệ:** `NOAA / USGS / BOEM / NASA` (US Public Domain), `PLOS ONE` & `Europe PMC` (`CC BY` — loại cứng mọi `NC`/`ND`), `BHL` (PD/CC0), `Wikimedia Allowlist`, `PROCEDURAL`, và `MUSE_ORIGINAL` (chỉ khi `commercial_allowed=True` + `muse_prompt` mới + khóa SHA-256 chống tái chế).
   - **HARD BLOCKLIST (CẤM):** `MBARI`, `Schmidt Ocean` (`CC BY-NC-SA`), `FathomNet` (`CC BY-NC-ND`), clip doanh nghiệp chưa cấp phép (`Shell 2007`), và **cấm tái chế B-roll / Muse clip giữa các tập** (`used-media-hashes.json`).
3. **Công Thức Hybrid Motion + Forensic 2.5D & Ngôn ngữ `en-US` 100%:**
   - **Hybrid 2D Editorial 50–60% (mở đầu 30–35s 2D) + Archival Reality Cut.** Dùng 5–6 góc hoạt họa liên tiếp, đổi góc hoặc hành động mỗi 4–6 giây, rồi cắt sang bằng chứng thật.
   - Tính theo số khung bản xuất. Hoạt họa riêng của tập đi từ `art/` qua `media/*.mp4` vào `video_plate`. Ảnh nghiên cứu 20–25% (tối đa 10–12 giây liên tục mỗi ảnh), video tư liệu và clip chuyển động 10–15% (ghi rõ địa điểm khi đối chiếu), `blueprint_scale` và `bathymetry_map` 8–10%. Giữ Zero-Hardcode trong `engine-fieldnotes`, đưa nội dung từng tập vào manifest và tài sản cục bộ.
   - Bảng màu tối đồng nhất (`#02080E`, `#0B1E2A`, `#1C3D4E`, `#ECE5D1`, `#8CA4AC`, `#FF1A1A`/`#E50914`, `#F5B82E`), full-bleed `x=-300..2220`, `y=1080..1300`, Direct RGBA-to-NVENC pipe (0% 3D nhựa, `0` JPEG trung gian).
   - 100% giọng đọc, chữ trên hình và phụ đề là **`en-US`**; không lộ tiếng Việt, mã tập (`S03E04`, `D012`) hay tên công cụ trên khung hình.
4. **Voice Cảm Xúc v2 & Âm thanh Tài liệu (`engine-fieldnotes/voice_pipeline.py` + `scripts/voice_qa.py`):**
   - Bắt buộc `voice_qa.py >= 85/100`, `LRA 4.5–6.5 LU`, `-14.0 LUFS`, `TP <= -1.2 dBTP`, `0` digital-zero (nền hydrophone SciPy `-48..-52 dBFS`), `0` hơi thở giả, 6 SFX thủ tục SciPy khóa khung `0.00ms`.

## An toàn, Kiểm chứng & Kết phiên
- **Muse nền (`--stage muse` cho `video_plate`):** chỉ gọi qua `abyss-studio/scripts/muse_take_client.py` cho `3–5` cảnh gốc mới mỗi tập (`MUSE_ORIGINAL`, đăng ký SHA-256 chống tái chế trong `used-media-hashes.json`); gặp HTTP 502 phải đối chiếu biên nhận cũ trước khi gửi lại; nếu Muse offline hệ thống tự bỏ qua có cảnh báo và fallback mượt sang 2.5D mà không làm nghẽn dây chuyền.
- **Trình duyệt & QA:** mọi kiểm phát thực chỉ chạy qua `withChannelPage('abyss-fieldnotes', 'app', ...)` — cấm mở Chrome cá nhân hay chạm `Profile 30/33/35`. Chạy `engine-fieldnotes/verify_master.py` (10 cổng) và `scripts/check-release-language.py` trước khi báo Gate 2.
- **Chốt checkpoint cuối phiên:**
  ```powershell
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py save abyss-fieldnotes
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py check abyss-fieldnotes
  ```
