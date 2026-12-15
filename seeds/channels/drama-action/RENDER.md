# Drama & Action Lab (`drama-action`) · Quy chuẩn Dựng & Âm thanh

## 1. Hình ảnh & Tiết tấu (1080p24 NVENC)
- Độ phân giải: `1920×1080`, `24 fps` (chuẩn điện ảnh), mã hóa `h264_nvenc` `p4` `cq 24` (đạt VMAF ≥ 96 trên `data/hardware-profile.json`).
- Nhịp dựng: Xung đột hình ảnh trong 10 giây đầu; đổi góc/bối cảnh ít nhất mỗi 30–45 giây; kiểm continuity bằng `drama-pipeline-lab/direct.py cuts`.
- Scene DAG: Chia tập thành 6–12 scene độc lập (`scene-01` .. `scene-NN`) có hash CAS để chỉ render lại đúng scene bị pin lỗi trên Frame.io.

## 2. Giọng đọc Cảm xúc & Phối khí (-14 LUFS)
- Kịch bản gắn thẻ cảm xúc `[whisper]`, `[tense]`, `[gruff_anger]`, `[urgent_action]`, `[warm_reveal]` + khoảng lặng ngữ nghĩa `[pause 480ms]`.
- Master qua `voice_master.py`: nền phòng `-54 dBFS` (0 khoảng lặng số tuyệt đối), EQ theo cảm xúc, sidechain ducking nhạc nền hành động, chuẩn `-14.0 LUFS` / `-1.2 dBTP`, giữ độ động `LRA >= 4.5 LU`.
- Kiểm tự động qua `voice_qa.py` trước khi ghép video (`expressiveness_score >= 82`).

## 3. Đóng gói Triệu View & Nhân bản Shorts
- Gate 1 chốt đồng thời: 1 Tiêu đề chính + 1 Tiêu đề đối chứng + 2 Bìa A/B (chữ ≤ 4 từ, tương phản mạnh, chủ thể rõ cảm xúc hành động).
- Sau khi duyệt Master (Gate 2), trích ngay 3 Shorts `9:16` (35–55 giây) bằng `scripts/content_multiplier.py` trỏ về tập dài.
