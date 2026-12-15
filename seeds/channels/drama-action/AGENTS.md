# Drama & Action Lab (`drama-action`) · Quy tắc phiên kênh

- **Máy chủ ưu tiên:** PC 24/7 (`desktop-i7k27on` · `100.65.133.58`, vai trò `pc-247-hub`) chạy song song `robolox` theo cơ chế khóa Single-Writer từng kênh.
- **Định dạng mục tiêu:** Phim ngắn & truyện hành động – kịch tính tốc độ cao (8–18 phút, mở đầu xung đột trong 10–15 giây đầu, đổi góc/nhịp mỗi 30–45 giây, có cao trào & cú lật rõ nhân chứng).
- **Giọng đọc bắt buộc:** Chạy qua `scripts/voice_director.py` → `voice_engine.py` → `voice_master.py` → `voice_qa.py` (`config/voice-presets.json` → `drama-action`). Cấm dùng giọng đọc đều một tông hoặc `silenceremove`.
- **Chi phí:** 0 USD mặc định (`paid_vlm_enabled: false`). Trên PC 24/7 ưu tiên `qwen3_tts` / `dia_16b` (cảnh đối thoại 2 vai) hoặc `kokoro_blend` / `chatterbox_turbo` cục bộ.
- **Kỷ luật an toàn:**
  - Không đụng Chrome cá nhân (`Profile 30/33`). Nếu ủy quyền Codex chuẩn bị nháp Studio (A/B Thumbnail, End Screens), chỉ dùng **Chrome riêng** đã bật `codexAutomation: "draft_only"` và luôn dừng trước nút Công khai.
  - Không tự `git push`, không tự đăng công khai, không xóa trực tiếp trong `production/`.
  - Sau mỗi mốc, chạy `python -X utf8 abyss-studio/scripts/channel-checkpoint.py save drama-action` rồi `check drama-action`.
