"""Hybrid YouTube Private-Draft Uploader for Abyss Studio.

SAFETY INVARIANT:
- Every upload is HARD-LOCKED to `privacyStatus = "private"`.
- This script NEVER publishes public or unlisted videos and NEVER schedules live releases.
- Owner reviews the private draft in YouTube Studio (Test & Compare 3 covers, AI disclosure, mid-rolls) before publishing.
"""
import json
import mimetypes
import os
import random
import re
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import youtube_account

PRIVACY_STATUS = "private"  # HARD-LOCKED: never public/unlisted
UPLOAD_VIDEO_URL = "https://www.googleapis.com/upload/youtube/v3/videos"
UPLOAD_THUMB_URL = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set"
UPLOAD_CAPTION_URL = "https://www.googleapis.com/upload/youtube/v3/captions"
CHUNK_BYTES = 8 * 1024 * 1024  # 8 MB chunks (required multiple of 256 KB)
TRANSIENT_HTTP_CODES = {429, 500, 502, 503, 504}


def emit(event):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def normalize_tags(raw_tags):
    if isinstance(raw_tags, list):
        items = [str(x).strip() for x in raw_tags]
    elif isinstance(raw_tags, str):
        items = [x.strip() for x in re.split(r"[,;\n]+", raw_tags)]
    else:
        return []
    out = []
    total_len = 0
    for item in items:
        clean = item.lstrip("#").strip()
        if not clean or clean in out:
            continue
        if total_len + len(clean) + 2 > 480:
            break
        out.append(clean)
        total_len += len(clean) + 2
    return out


def build_video_metadata(payload):
    requested_privacy = str(payload.get("privacyStatus", PRIVACY_STATUS) or PRIVACY_STATUS).strip().lower()
    if requested_privacy != PRIVACY_STATUS:
        raise youtube_account.GoogleError(
            "An toàn xuất bản: API chỉ cho phép đẩy Nháp ở chế độ Riêng tư (private), cấm tự công khai."
        )
    title = str(payload.get("title") or "").strip()[:100]
    if not title:
        raise youtube_account.GoogleError("Thiếu tiêu đề video trước khi đẩy Nháp YouTube.")
    description = str(payload.get("description") or "").strip()[:5000]
    tags = normalize_tags(payload.get("tags"))
    category_id = str(payload.get("categoryId") or "24").strip()
    if not re.fullmatch(r"\d{1,3}", category_id):
        category_id = "24"
    language = str(payload.get("language") or "en").strip() or "en"

    snippet = {
        "title": title,
        "description": description,
        "categoryId": category_id,
        "defaultLanguage": language,
    }
    if tags:
        snippet["tags"] = tags

    return {
        "snippet": snippet,
        "status": {
            "privacyStatus": PRIVACY_STATUS,
            "selfDeclaredMadeForKids": False,
        },
    }


def _http_error_message(err, fallback):
    try:
        raw = err.read().decode("utf-8", errors="replace")
        info = json.loads(raw).get("error", {})
        reasons = info.get("errors") or []
        reason = reasons[0].get("reason", "") if reasons else info.get("status", "")
        msg = info.get("message") or ""
        if reason in ("insufficientPermissions", "forbidden", "youtubeSignupRequired"):
            return "Kênh chưa cấp quyền Đẩy Nháp (youtube.upload). Bấm “Cấp quyền Đẩy Nháp” trong Gói đăng rồi thử lại."
        if reason == "quotaExceeded":
            return "Hết hạn mức YouTube Data API trong ngày (quotaExceeded). Dùng nút Mở Studio / Đăng tay."
        if reason:
            return f"YouTube API {err.code} ({reason}): {msg[:140]}"
    except Exception:
        pass
    return f"{fallback} (HTTP {err.code})."


def init_resumable_upload(token, metadata, file_size):
    url = UPLOAD_VIDEO_URL + "?" + urlencode({"uploadType": "resumable", "part": "snippet,status"})
    body = json.dumps(metadata, ensure_ascii=False).encode("utf-8")
    req = Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Length": str(file_size),
            "X-Upload-Content-Type": "video/mp4",
            "User-Agent": "AbyssStudio/1.5",
        },
    )
    try:
        with urlopen(req, timeout=30) as resp:
            location = resp.headers.get("Location")
            if not location:
                raise youtube_account.GoogleError("YouTube không trả về địa chỉ phiên tải lên.")
            return location
    except HTTPError as err:
        raise youtube_account.GoogleError(_http_error_message(err, "Không khởi tạo được phiên tải Nháp YouTube")) from None
    except (URLError, TimeoutError):
        raise youtube_account.GoogleError("Không kết nối được máy chủ tải lên của YouTube.") from None


def parse_range_offset(range_header):
    """Parse Google Resumable Upload `Range: bytes=0-<last>` header into next byte offset (`last + 1`)."""
    if not range_header:
        return None
    match = re.search(r"bytes\s*=\s*(\d+)\s*-\s*(\d+)", str(range_header), re.IGNORECASE)
    if not match:
        return None
    end_byte = int(match.group(2))
    return end_byte + 1


def retry_delay_seconds(attempt, retry_after_header=None):
    """Compute exponential backoff with jitter, honoring Retry-After when supplied."""
    if retry_after_header:
        try:
            ra = float(str(retry_after_header).strip())
            if ra > 0:
                return min(60.0, ra)
        except ValueError:
            pass
    base = min(32.0, float(2 ** max(0, attempt)))
    return round(base * random.uniform(0.75, 1.25), 3)


def probe_upload_offset(upload_url, file_size, opener=urlopen):
    """Query Google Resumable session status via `Content-Range: bytes */<total>`."""
    req = Request(
        upload_url,
        data=b"",
        method="PUT",
        headers={
            "Content-Length": "0",
            "Content-Range": f"bytes */{file_size}",
            "User-Agent": "AbyssStudio/1.6",
        },
    )
    try:
        with opener(req, timeout=30) as resp:
            if resp.status in (200, 201):
                return {"done": True, "response": json.loads(resp.read().decode("utf-8"))}
            return {"done": False, "offset": parse_range_offset(resp.headers.get("Range")) or 0}
    except HTTPError as err:
        if err.code == 308:
            offset = parse_range_offset(err.headers.get("Range") if err.headers else None)
            return {"done": False, "offset": offset if offset is not None else 0}
        raise


def upload_video_chunks(
    upload_url,
    video_path,
    file_size,
    *,
    chunk_bytes=CHUNK_BYTES,
    max_retries=5,
    opener=urlopen,
    sleep_fn=time.sleep,
):
    sent = 0
    retries = 0
    with open(video_path, "rb") as fh:
        while sent < file_size:
            fh.seek(sent)
            chunk = fh.read(chunk_bytes)
            if not chunk:
                break
            end = sent + len(chunk) - 1
            req = Request(
                upload_url,
                data=chunk,
                method="PUT",
                headers={
                    "Content-Length": str(len(chunk)),
                    "Content-Type": "video/mp4",
                    "Content-Range": f"bytes {sent}-{end}/{file_size}",
                    "User-Agent": "AbyssStudio/1.6",
                },
            )
            try:
                with opener(req, timeout=180) as resp:
                    sent = end + 1
                    retries = 0
                    emit({"stage": "uploading", "sent": sent, "total": file_size, "pct": round(sent * 100 / file_size, 1)})
                    if resp.status in (200, 201):
                        return json.loads(resp.read().decode("utf-8"))
            except HTTPError as err:
                if err.code == 308:
                    # Strictly trust Google's confirmed Range offset (never blindly assume full chunk persisted)
                    confirmed = parse_range_offset(err.headers.get("Range") if err.headers else None)
                    if confirmed is not None:
                        if confirmed <= sent:
                            retries += 1
                            if retries > max_retries:
                                raise youtube_account.GoogleError("Phiên tải lên YouTube không tiến triển sau nhiều lần thử lại.") from None
                            sleep_fn(retry_delay_seconds(retries))
                        else:
                            retries = 0
                        sent = min(file_size, confirmed)
                    else:
                        # Missing Range header on 308 indicates 0 bytes committed on server
                        retries += 1
                        if retries > max_retries:
                            raise youtube_account.GoogleError("YouTube không xác nhận được byte đã nhận (308 thiếu Range).") from None
                        sent = 0
                        sleep_fn(retry_delay_seconds(retries))
                    emit({"stage": "uploading", "sent": sent, "total": file_size, "pct": round(sent * 100 / file_size, 1)})
                    continue
                if err.code in TRANSIENT_HTTP_CODES and retries < max_retries:
                    retries += 1
                    ra = err.headers.get("Retry-After") if err.headers else None
                    sleep_fn(retry_delay_seconds(retries, ra))
                    try:
                        probed = probe_upload_offset(upload_url, file_size, opener=opener)
                        if probed.get("done"):
                            return probed["response"]
                        sent = min(file_size, int(probed.get("offset", 0)))
                    except Exception:
                        pass
                    continue
                raise youtube_account.GoogleError(_http_error_message(err, "Tải MP4 lên YouTube bị gián đoạn")) from None
            except (URLError, TimeoutError):
                if retries < max_retries:
                    retries += 1
                    sleep_fn(retry_delay_seconds(retries))
                    try:
                        probed = probe_upload_offset(upload_url, file_size, opener=opener)
                        if probed.get("done"):
                            return probed["response"]
                        sent = min(file_size, int(probed.get("offset", 0)))
                    except Exception:
                        pass
                    continue
                raise youtube_account.GoogleError("Mất kết nối mạng trong lúc tải MP4 lên YouTube.") from None
    raise youtube_account.GoogleError("Không nhận được xác nhận hoàn tất từ YouTube sau khi tải tệp.")


def upload_thumbnail(token, video_id, cover_path):
    p = Path(cover_path)
    if not p.is_file() or p.stat().st_size > 2 * 1024 * 1024:
        return False, "Bìa không tồn tại hoặc vượt quá 2 MB."
    mime = mimetypes.guess_type(str(p))[0] or "image/jpeg"
    url = UPLOAD_THUMB_URL + "?" + urlencode({"videoId": video_id, "uploadType": "media"})
    req = Request(
        url,
        data=p.read_bytes(),
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": mime,
            "User-Agent": "AbyssStudio/1.5",
        },
    )
    try:
        with urlopen(req, timeout=45) as resp:
            return resp.status in (200, 201), ""
    except HTTPError as err:
        return False, _http_error_message(err, "Chưa gắn được bìa mặc định")
    except (URLError, TimeoutError):
        return False, "Mất kết nối khi gắn bìa mặc định."


def upload_caption(token, video_id, srt_path, language="en"):
    p = Path(srt_path)
    if not p.is_file() or p.stat().st_size > 5 * 1024 * 1024:
        return False, "Tệp phụ đề không hợp lệ."
    boundary = "abyss_caption_boundary_938472"
    snippet = json.dumps({
        "snippet": {
            "videoId": video_id,
            "language": language.split("-")[0] or "en",
            "name": p.stem,
            "isDraft": False,
        }
    }).encode("utf-8")
    srt_bytes = p.read_bytes()
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + snippet
        + f"\r\n--{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n".encode("utf-8")
        + srt_bytes
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    url = UPLOAD_CAPTION_URL + "?" + urlencode({"uploadType": "multipart", "part": "snippet"})
    req = Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": f"multipart/related; boundary={boundary}",
            "Content-Length": str(len(body)),
            "User-Agent": "AbyssStudio/1.5",
        },
    )
    try:
        with urlopen(req, timeout=45) as resp:
            return resp.status in (200, 201), ""
    except HTTPError as err:
        return False, _http_error_message(err, "Chưa tải được phụ đề")
    except (URLError, TimeoutError):
        return False, "Mất kết nối khi tải phụ đề."


def run_upload(payload):
    channel_id = str(payload.get("channelId") or "").strip()
    youtube_account.profile_path(channel_id)
    metadata = build_video_metadata(payload)
    video_path = Path(str(payload.get("videoPath") or ""))
    if not video_path.is_file():
        raise youtube_account.GoogleError("Không tìm thấy tệp MP4 trên ổ đĩa.")
    file_size = video_path.stat().st_size
    if file_size <= 0:
        raise youtube_account.GoogleError("Tệp MP4 rỗng, không thể tải lên.")

    if payload.get("dryRun"):
        return {
            "ok": True,
            "dryRun": True,
            "channelId": channel_id,
            "privacyStatus": PRIVACY_STATUS,
            "fileSize": file_size,
            "metadata": metadata,
        }

    token = youtube_account.access_token(channel_id)
    if not token:
        raise youtube_account.GoogleError("Kênh YouTube chưa kết nối OAuth trên máy này.")

    emit({"stage": "starting", "pct": 0, "total": file_size})
    upload_url = init_resumable_upload(token, metadata, file_size)
    created = upload_video_chunks(upload_url, video_path, file_size)
    video_id = created.get("id")
    if not video_id:
        raise youtube_account.GoogleError("YouTube không trả về mã video sau khi tải lên.")

    thumb_ok, thumb_note = False, ""
    cover_path = payload.get("coverPath")
    if cover_path:
        emit({"stage": "thumbnail", "pct": 95, "videoId": video_id})
        thumb_ok, thumb_note = upload_thumbnail(token, video_id, cover_path)

    cap_ok, cap_note = False, ""
    caption_path = payload.get("captionPath")
    if caption_path:
        emit({"stage": "captions", "pct": 98, "videoId": video_id})
        cap_ok, cap_note = upload_caption(token, video_id, caption_path, payload.get("language") or "en")

    return {
        "ok": True,
        "videoId": video_id,
        "privacyStatus": PRIVACY_STATUS,
        "studioUrl": f"https://studio.youtube.com/video/{video_id}/edit",
        "watchUrl": f"https://www.youtube.com/watch?v={video_id}",
        "thumbnailSet": thumb_ok,
        "thumbnailNote": thumb_note,
        "captionsUploaded": cap_ok,
        "captionsNote": cap_note,
    }


if __name__ == "__main__":
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        result = run_upload(payload)
        emit(result)
    except youtube_account.GoogleError as err:
        emit({"error": str(err)})
        sys.exit(1)
    except Exception as exc:
        emit({"error": f"Lỗi đẩy Nháp YouTube: {exc}"})
        sys.exit(1)
