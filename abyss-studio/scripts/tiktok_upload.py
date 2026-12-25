"""Official TikTok Content Posting API v2 Local Binary Uploader ($0 cloud storage).

SAFETY & PROTOCOL INVARIANTS:
- Supports `mode = "inbox_draft"` (default, `/v2/post/publish/inbox/video/init/`, scope `video.upload`)
  and `mode = "self_only"` (`/v2/post/publish/video/init/`, hard-locked `privacy_level = "SELF_ONLY"`).
- HARD-REJECTS any public/friends privacy level (`PUBLIC_TO_EVERYONE`, etc.).
- Queries `/v2/post/publish/creator_info/query/` preflight before initializing upload.
- Implements exact TikTok `FILE_UPLOAD` chunking rules:
  * `< 5 MB` -> single chunk (`chunk_size = file_size`, `total_chunk_count = 1`)
  * `>= 5 MB` -> `chunk_size` in `[5 MB, 64 MB]`, `total_chunk_count = file_size // chunk_size` (FLOOR!),
    with trailing bytes absorbed into the final chunk (`<= 128 MB`).
"""
import json
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import social_vault

TIKTOK_CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/"
TIKTOK_INBOX_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
TIKTOK_DIRECT_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/"
TIKTOK_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"

MIN_CHUNK_BYTES = 5 * 1000 * 1000       # 5 MB (TikTok uses decimal 5,000,000 B floor)
MAX_CHUNK_BYTES = 64 * 1000 * 1000      # 64 MB
MAX_FINAL_CHUNK_BYTES = 128 * 1000 * 1000  # 128 MB max final chunk with remainder
MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024 # 4 GB
DEFAULT_CHUNK_BYTES = 10 * 1000 * 1000  # 10 MB standard chunk


class TikTokUploadError(Exception):
    def __init__(self, message, *, status=400, code="tiktok_upload_error"):
        super().__init__(message)
        self.status = status
        self.code = code


def emit(event: dict):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def compute_tiktok_chunks(file_size: int, preferred_chunk_size: int = DEFAULT_CHUNK_BYTES) -> dict:
    """Compute exact TikTok FILE_UPLOAD chunk geometry using integer floor division."""
    size = int(file_size)
    if size <= 0:
        raise TikTokUploadError("Kích thước tệp video phải > 0 byte.", status=400, code="empty_video")
    if size > MAX_FILE_BYTES:
        raise TikTokUploadError("Tệp vượt quá giới hạn 4 GB của TikTok Content Posting API.", status=400, code="file_too_large")

    # Rule 1: Videos smaller than 5 MB MUST be sent in a single chunk with chunk_size == video_size.
    if size < MIN_CHUNK_BYTES:
        return {
            "video_size": size,
            "chunk_size": size,
            "total_chunk_count": 1,
            "ranges": [(0, size - 1)],
        }

    # Rule 2: Standard chunk size in [5 MB, 64 MB], total_chunk_count = floor(size / chunk_size).
    chunk_size = max(MIN_CHUNK_BYTES, min(MAX_CHUNK_BYTES, int(preferred_chunk_size)))
    if chunk_size > size:
        chunk_size = size
    total_chunk_count = size // chunk_size  # STRICT FLOOR (never ceil!)
    if total_chunk_count < 1:
        total_chunk_count = 1
        chunk_size = size

    # Build contiguous ranges; final chunk absorbs trailing bytes (guaranteed < 2*chunk_size <= 128 MB)
    ranges = []
    offset = 0
    for idx in range(total_chunk_count):
        is_last = idx == (total_chunk_count - 1)
        end = (size - 1) if is_last else (offset + chunk_size - 1)
        span = end - offset + 1
        if is_last and span > MAX_FINAL_CHUNK_BYTES:
            raise TikTokUploadError("Chunk cuối vượt quá giới hạn 128 MB của TikTok.", status=400, code="chunk_overflow")
        ranges.append((offset, end))
        offset = end + 1

    return {
        "video_size": size,
        "chunk_size": chunk_size,
        "total_chunk_count": total_chunk_count,
        "ranges": ranges,
    }


def validate_tiktok_mode_and_privacy(payload: dict) -> tuple[str, str]:
    mode = str(payload.get("mode") or "inbox_draft").strip().lower()
    if mode not in ("inbox_draft", "self_only"):
        raise TikTokUploadError(
            f"Chế độ TikTok không hợp lệ: {mode}. Chỉ hỗ trợ 'inbox_draft' (Hộp thư Nháp) hoặc 'self_only' (Riêng tư).",
            status=400,
            code="invalid_tiktok_mode",
        )
    req_privacy = str(payload.get("privacyLevel") or payload.get("privacy_level") or "").strip().upper()
    if req_privacy and req_privacy != "SELF_ONLY":
        raise TikTokUploadError(
            "Chính sách an toàn: TikTok Direct Post chỉ cho phép SELF_ONLY (Riêng tư), cấm tự đăng công khai.",
            status=403,
            code="tiktok_public_forbidden",
        )
    return mode, ("inbox_draft" if mode == "inbox_draft" else "SELF_ONLY")


def _api_post_json(url: str, access_token: str, body: dict, *, opener=urlopen, timeout: int = 30) -> dict:
    req = Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json; charset=UTF-8",
            "User-Agent": "AbyssStudio/1.6",
        },
    )
    try:
        with opener(req, timeout=timeout) as resp:
            raw = resp.read()
            parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except HTTPError as err:
        raw_err = ""
        try:
            raw_err = err.read().decode("utf-8", errors="replace")
            doc = json.loads(raw_err)
            err_obj = doc.get("error") or {}
            code = str(err_obj.get("code") or f"http_{err.code}")
            msg = str(err_obj.get("message") or raw_err[:160])
            if err.code == 429 or code == "rate_limit_exceeded":
                raise TikTokUploadError("TikTok báo giới hạn tốc độ / hạn mức trong ngày (rate_limit_exceeded). Thử lại sau hoặc chuyển AI Chrome Draft.", status=429, code="rate_limit_exceeded") from None
            raise TikTokUploadError(f"TikTok API HTTP {err.code} ({code}): {msg}", status=err.code if 400 <= err.code < 600 else 502, code=code) from None
        except TikTokUploadError:
            raise
        except Exception:
            pass
        raise TikTokUploadError(f"TikTok API lỗi HTTP {err.code}: {raw_err[:160]}", status=err.code if 400 <= err.code < 600 else 502, code="tiktok_http_error") from None
    except (URLError, TimeoutError) as exc:
        raise TikTokUploadError(f"Mất kết nối tới máy chủ TikTok: {exc}", status=502, code="tiktok_network_error") from None

    err_obj = parsed.get("error") or {}
    err_code = str(err_obj.get("code") or "ok")
    if err_code and err_code != "ok":
        raise TikTokUploadError(
            f"TikTok từ chối yêu cầu ({err_code}): {err_obj.get('message') or ''}",
            status=429 if err_code == "rate_limit_exceeded" else 400,
            code=err_code,
        )
    return parsed


def upload_chunks_to_tiktok(upload_url: str, video_path: Path, plan: dict, *, opener=urlopen) -> int:
    total = plan["video_size"]
    ranges = plan["ranges"]
    total_chunks = len(ranges)
    sent = 0
    with video_path.open("rb") as fh:
        for idx, (start, end) in enumerate(ranges):
            is_last = idx == (total_chunks - 1)
            fh.seek(start)
            chunk = fh.read(end - start + 1)
            req = Request(
                upload_url,
                data=chunk,
                method="PUT",
                headers={
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(chunk)),
                    "Content-Range": f"bytes {start}-{end}/{total}",
                    "User-Agent": "AbyssStudio/1.6",
                },
            )
            try:
                with opener(req, timeout=180) as resp:
                    status = int(resp.status)
                    expected = (200, 201) if is_last else (206, 200, 201)
                    if status not in expected:
                        raise TikTokUploadError(
                            f"TikTok trả về mã không mong đợi HTTP {status} ở chunk {idx + 1}/{total_chunks}.",
                            status=502,
                            code="unexpected_chunk_status",
                        )
            except HTTPError as err:
                if not is_last and err.code == 206:
                    pass
                else:
                    raise TikTokUploadError(
                        f"Tải chunk {idx + 1}/{total_chunks} lên TikTok thất bại (HTTP {err.code}).",
                        status=err.code if 400 <= err.code < 600 else 502,
                        code="chunk_upload_failed",
                    ) from None
            except (URLError, TimeoutError) as exc:
                raise TikTokUploadError(f"Đứt mạng khi tải chunk {idx + 1}/{total_chunks} lên TikTok: {exc}", status=502, code="chunk_network_error") from None

            sent = end + 1
            emit({
                "stage": "uploading",
                "sent": sent,
                "total": total,
                "pct": round(sent * 90.0 / total, 1),
                "chunk": idx + 1,
                "totalChunks": total_chunks,
            })
    return sent


def run_upload(payload: dict, *, opener=urlopen, token_fn=None, sleep_fn=time.sleep, max_poll_attempts: int = 20) -> dict:
    mode, visibility = validate_tiktok_mode_and_privacy(payload)
    video_path = Path(str(payload.get("videoPath") or ""))
    if not video_path.is_file():
        raise TikTokUploadError("Không tìm thấy tệp MP4 trên ổ đĩa.", status=404, code="video_not_found")
    file_size = video_path.stat().st_size
    preferred = int(payload.get("chunkSize") or DEFAULT_CHUNK_BYTES)
    plan = compute_tiktok_chunks(file_size, preferred)
    caption = str(payload.get("caption") or "").strip()[:2200]
    open_id = str(payload.get("openId") or payload.get("accountId") or "").strip()

    if payload.get("dryRun"):
        return {
            "ok": True,
            "dryRun": True,
            "platform": "tiktok",
            "mode": mode,
            "visibility": visibility,
            "openId": open_id or "dry-run-tiktok",
            "captionLength": len(caption),
            "chunkPlan": {
                "video_size": plan["video_size"],
                "chunk_size": plan["chunk_size"],
                "total_chunk_count": plan["total_chunk_count"],
                "range_count": len(plan["ranges"]),
                "final_chunk_bytes": plan["ranges"][-1][1] - plan["ranges"][-1][0] + 1,
            },
        }

    lookup = token_fn or social_vault.tiktok_token
    try:
        tok = lookup({"openId": open_id})
    except social_vault.VaultError as err:
        raise TikTokUploadError(str(err), status=err.status, code=err.code) from None

    access_token = tok["accessToken"]
    resolved_open_id = tok["openId"]

    # Step 1: Mandatory creator_info preflight
    emit({"stage": "preflight", "pct": 3, "platform": "tiktok", "openId": resolved_open_id})
    creator_res = _api_post_json(TIKTOK_CREATOR_INFO_URL, access_token, {}, opener=opener)
    creator_data = creator_res.get("data") or {}
    privacy_opts = creator_data.get("privacy_level_options") or []
    if mode == "self_only" and privacy_opts and "SELF_ONLY" not in privacy_opts:
        raise TikTokUploadError("Tài khoản TikTok này không trả về tùy chọn SELF_ONLY trong creator_info.", status=403, code="self_only_unavailable")

    # Step 2: Initialize upload session
    emit({"stage": "starting", "pct": 6, "platform": "tiktok", "mode": mode})
    source_info = {
        "source": "FILE_UPLOAD",
        "video_size": plan["video_size"],
        "chunk_size": plan["chunk_size"],
        "total_chunk_count": plan["total_chunk_count"],
    }
    if mode == "inbox_draft":
        init_res = _api_post_json(TIKTOK_INBOX_INIT_URL, access_token, {"source_info": source_info}, opener=opener)
    else:
        init_res = _api_post_json(
            TIKTOK_DIRECT_INIT_URL,
            access_token,
            {
                "post_info": {
                    "title": caption,
                    "privacy_level": "SELF_ONLY",  # HARD-LOCKED
                    "disable_comment": False,
                    "disable_duet": False,
                    "disable_stitch": False,
                },
                "source_info": source_info,
            },
            opener=opener,
        )

    init_data = init_res.get("data") or {}
    publish_id = str(init_data.get("publish_id") or "").strip()
    upload_url = str(init_data.get("upload_url") or "").strip()
    if not publish_id or not upload_url:
        raise TikTokUploadError("TikTok không trả về publish_id hoặc upload_url.", status=502, code="tiktok_init_failed")

    # Step 3: Upload sequential chunks
    upload_chunks_to_tiktok(upload_url, video_path, plan, opener=opener)

    # Step 4: Poll status
    final_status = "PROCESSING_UPLOAD"
    for attempt in range(max_poll_attempts):
        emit({"stage": "processing", "pct": min(98, 92 + attempt), "publishId": publish_id})
        st_res = _api_post_json(TIKTOK_STATUS_URL, access_token, {"publish_id": publish_id}, opener=opener)
        st_data = st_res.get("data") or {}
        final_status = str(st_data.get("status") or "").upper()
        if final_status in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE"):
            break
        if final_status == "FAILED":
            raise TikTokUploadError(
                f"TikTok xử lý video thất bại: {st_data.get('fail_reason') or 'unknown'}",
                status=502,
                code="tiktok_publish_failed",
            )
        sleep_fn(3.0)

    return {
        "ok": True,
        "platform": "tiktok",
        "mode": mode,
        "visibility": visibility,
        "openId": resolved_open_id,
        "publishId": publish_id,
        "tiktokStatus": final_status,
        "studioUrl": "https://www.tiktok.com/tiktokstudio/content",
        "externalUrl": "https://www.tiktok.com/tiktokstudio/content",
        "creatorUsername": str(creator_data.get("creator_username") or ""),
    }


if __name__ == "__main__":
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        result = run_upload(payload)
        emit(result)
    except TikTokUploadError as err:
        emit({"error": str(err), "status": err.status, "code": err.code})
        sys.exit(1)
    except Exception as exc:
        emit({"error": f"Lỗi tải TikTok API v2: {exc}", "status": 500, "code": "tiktok_internal_error"})
        sys.exit(1)
