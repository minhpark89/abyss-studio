# Weather Casebook — Quy tắc kênh (`weather-casebook`)

Kênh tài liệu thảm họa & điều tra khí tượng thị trường **Mỹ (`en-US`, chuẩn 6-Act Weather Disaster `11–13 phút` [`~1,850–2,050 từ` @ `~162 WPM`] + 3 Companion Shorts `28–35s`)**.

## Khởi đầu phiên & Khóa Engine Chặng 2 (Bắt buộc)
- Đọc theo thứ tự: `MEMORY.md`, `WORKFLOW.md`, **`ENGINE_FORM.md`** và phần hiện hành của `checkpoint.json`; chỉ tra `CHECKPOINT.md` hoặc `RENDER.md` ở đúng phần tập đang xử lý.
- Mọi yêu cầu "Kênh mới" trong mạch Buffalo, "Buffalo 1977" hoặc `WCxxx` thuộc kênh này. Phiên có Chrome do chủ kênh gửi phải đối chiếu đúng `youtube_channel_id` (`UCrTkobPvAIWmyQMqqojUOnA`) trước khi thao tác Studio.
- **Chuẩn sản xuất 1 lệnh (`WC010+`):** Mọi tập dài mới và Companion Short dựng 100% qua **`engine-weather/run_episode.py`** (`engine: weather-25d-canvas`) từ 1 thư mục tập sạch (`episode.json` + `media/` nội bộ, mẫu chuẩn flagship: `engine-weather/examples/wc010-el-reno-12m/episode.json`).
- **Bảo toàn các tập cũ / đang chạy:** Không chỉnh sửa hay xóa `WC001–WC008` hay lô Muse đang chạy của `WC009` trừ khi chủ kênh chỉ định rõ. Mọi công cụ FFmpeg/FFprobe dùng bản đóng gói tại `abyss-studio/tools/ffmpeg-nvenc/`.

## 4 Cổng Cứng Không Được Bỏ Qua (`WC010+`)
1. **Gate 0 Packaging Lab (`engine-weather/packaging_lab.py` + `cover_lab.mjs` + `art_engraver.py`) — Chạy TRƯỚC mọi Voice/Render:**
   - **5 tiêu đề US** (`42–55` ký tự, ưu tiên `<= 52ch`, trần cứng `58ch`, front-load đơn vị Mỹ `MPH/miles/ft/°F`, `<= 1` trùng từ thực với bìa, điểm `>= 80` / mục tiêu `>= 95/100`).
   - **3 biến thể Bìa Test & Compare (`W1` `storm-charcoal` / `W2` `radar-aerial-split` / `W3` `survival-blueprint`):** **0 hộp khung chữ**, nhấn đỏ `#FF1A1A` / Đỏ Iowa `#E11E0B`, góc rộng đọc ngay quy mô ở `160×90` (`WCAG >= 7.0:1` chữ, `>= 4.5:1` chủ thể, pHash `>= 18/64`, HSV `<= 0.65`, đo bằng **Watch-Time Share**).
   - **Bộ Máy Kể Chuyện 6-Act `11–13 Phút` (`qa_retention_script`):** Mở `0:00–0:55` trực diện (`158–165 WPM` trong `0:00–0:30`, **ZERO cú tua ngược tại `0:28`!**): *"Picture this"* + *"Here's the rule"* + đập vỡ quy luật + Open Loop `< 0:25`; **3 Mid-Roll cliffhangers** (`~2:55`, `~5:45`, `~8:40`); **2–4 Interactive Pauses**; **cấm spoil cơ chế/nghịch lý trước `65%`**; **Act 5 đặc sản Sinh Tồn 3 Lựa Chọn**; kết **Full-Circle Callback + Hard Non-Outro Bridge** (nửa phải End-Screen `#04070B` sạch tại `x=960..1919`).
2. **Tường Lửa Bản Quyền Thương Mại & Khóa Trần `<= 6` Muse (`engine-weather/media_fetch.py` + `used-media-hashes.json`):**
   - **Không bịa số liệu thời tiết, tọa độ bão hay trích dẫn nhân chứng:** Mọi mốc giờ, tốc độ gió, áp suất và thương vong phải bám hồ sơ **NOAA / NWS / NHC / SPC / NSSL / NEXRAD / NASA / USGS / USDA / NIST / FEMA / LOC** (US Federal Public Domain), Wikimedia allowlist, `PROCEDURAL`, hoặc `MUSE_ORIGINAL` (**TRẦN CỨNG `<= 6` cảnh/tập**, mục tiêu `<= 5`, bắt buộc `commercial_allowed=True` + prompt mới + `fallback_asset_ref` tự chuyển về 2.5D khi Muse offline).
   - **HARD BLOCKLIST (CẤM TUYỆT ĐỐI):** **Reed Timmer**, **Pecos Hank**, **The Weather Channel**, **AccuWeather**, **Storyful / ViralHog / Live Storms Media**, **Getty / AP / Reuters / Alamy / Shutterstock**, mọi nguồn `CC BY-NC` / `CC BY-ND` / `Editorial Use Only` / `Fair Use`, và cấm tái chế media liên tập.
3. **Công Thức Hybrid 2.5D, Thẻ Địa Điểm `WEATHER CASEBOOK` & Ngôn Ngữ `en-US` 100%:**
   - **Tỷ lệ chuẩn:** `~55%` đồ họa khí tượng 2.5D/Blueprint (`doppler_radar_25d`, `storm_corridor_map`, `structural_cutaway`, `aerial_before_after`, `satellite_timelapse_25d`) + `~25%` tư liệu PD thật (`NOAA/NEXRAD/USDA/USGS`) + `<= 6` cảnh Muse sinh tồn (`~15–20%`), Direct RGBA-to-NVENC pipe, full-bleed `x=-300..2220`, 0% 3D nhựa, 0 đường dẫn ngoài.
   - **CẤM tuyệt đối dòng `"AI RECONSTRUCTION"` trên khung hình:** Dùng duy nhất thẻ địa điểm **`WEATHER CASEBOOK`** mắt bão + chữ đồng `#EFB877` + địa điểm/thời gian màu ngà `#FFF6E7` (`4–6s` hold); khai báo cảnh tái dựng chỉ ghi trong hồ sơ nguồn, mô tả tập và Studio. 100% giọng, chữ và phụ đề là **`en-US`**.
4. **Voice Cảm Xúc v2 & Âm Thanh Khí Tượng (`engine-weather/voice_pipeline.py` + `scripts/voice_qa.py`):**
   - 5 cảm xúc khí tượng (`calm_briefing`, `radar_urgency`, `tension_build`, `impact_reveal`, `survival_weight`), bắt buộc **`voice_qa >= 85/100`**, **`LRA 4.5–6.5 LU`**, **`-14.0 LUFS`**, **`TP <= -1.2 dBTP`**, `0` digital-zero (nền khí áp SciPy `-48..-52 dBFS`), `0` hơi thở giả, 6 SFX khí tượng SciPy khóa khung `0.00ms`.

## An toàn, Kiểm chứng & Kết phiên
- **Muse nền (`--stage muse`):** chỉ kéo tối đa `<= 6` cảnh/tập qua `scripts/muse_take_client.py`; gặp HTTP 502 phải đối chiếu biên nhận cũ trước khi gửi lại; nếu Muse offline hệ thống tự fallback mượt sang 2.5D qua `fallback_asset_ref`.
- **Trình duyệt & Bàn giao:** Mọi kiểm phát thực chỉ chạy qua `withChannelPage('weather-casebook', 'app', ...)` — cấm mở Chrome cá nhân hay chạm `Profile 33`. Chạy `engine-weather/verify_master.py` (10 cổng) và `scripts/check-release-language.py`, giao gói cục bộ cho chủ kênh tự đăng (không tự publish/upload).
- **Chốt checkpoint cuối phiên:**
  ```powershell
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py save weather-casebook
  python -X utf8 abyss-studio/scripts/channel-checkpoint.py check weather-casebook
  ```
