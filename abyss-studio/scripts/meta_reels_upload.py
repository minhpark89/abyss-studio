"""Official Meta Graph API Resumable Binary Uploader ($0 cloud storage via rupload.facebook.com).

SAFETY INVARIANTS:
- Facebook Page Reels (`/{page_id}/video_reels`): ONLY allows `videoState = "DRAFT"` (default) or
  `"SCHEDULED"` (strict UTC Unix timestamp 10 minutes .. 29 days ahead). HARD-REJECTS `"PUBLISHED"`.
- Instagram Reels (`/{ig_id}/media` + `upload_type=resumable`): Instagram Graph API has NO draft mode.
  HARD-REJECTS unless `confirmDirectPublish is True`.
- Streams MP4 binary directly from local disk to `rupload.facebook.com` ($0 S3/R2).
"""
import json
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import social_vault

ALLOWED_FB_VIDEO_STATES = ("DRAFT", "SCHEDULED")
MIN_SCHEDULE_LEAD_SEC = 10 * 60          # 10 minutes
MAX_SCHEDULE_LEAD_SEC = 29 * 86400       # 29 days
IG_MAX_FILE_BYTES = 300 * 1024 * 1024    # 300 MB hard limit
DEV_MODE_NOTE = (
    "Lưu ý Meta App: Nếu App đang ở Development Mode, bài chỉ hiển thị với Admin/Tester của App; "
    "cần App Review + Live Mode để phân phối công khai đầy đủ."
)


class MetaUploadError(Exception):
    def __init__(self, message, *, status=400, code="meta_upload_error"):
        super().__init__(message)
        self.status = status
        self.code = code


def emit(event: dict):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def validate_fb_video_state(raw_state, scheduled_publish_time=None, *, now_ts=None) -> tuple[str, int | None]:
    state = str(raw_state or "DRAFT").strip().upper()
    if state == "PUBLISHED":
        raise MetaUploadError(
            "Chính sách an toàn: Facebook Page Reels API chỉ cho phép DRAFT (Nháp) hoặc SCHEDULED (Hẹn lịch 10 phút–29 ngày), cấm PUBLISHED trực tiếp.",
            status=403,
            code="fb_published_forbidden",
        )
    if state not in ALLOWED_FB_VIDEO_STATES:
        raise MetaUploadError(
            f"Trạng thái Facebook Reels không hợp lệ: {state}. Chỉ hỗ trợ DRAFT hoặc SCHEDULED.",
            status=400,
            code="invalid_video_state",
        )
    if state == "SCHEDULED":
        if scheduled_publish_time is None or scheduled_publish_time == "":
            raise MetaUploadError(
                "Chế độ SCHEDULED bắt buộc truyền thời điểm scheduledPublishTime (Unix timestamp UTC).",
                status=400,
                code="missing_schedule_time",
            )
        try:
            sched_ts = int(scheduled_publish_time)
        except (ValueError, TypeError):
            raise MetaUploadError("scheduledPublishTime phải là số nguyên Unix timestamp (giây UTC).", status=400, code="invalid_schedule_time") from None
        now = int(time.time() if now_ts is None else now_ts)
        delta = sched_ts - now
        if delta < MIN_SCHEDULE_LEAD_SEC or delta > MAX_SCHEDULE_LEAD_SEC:
            raise MetaUploadError(
                "Thời gian hẹn lịch Facebook Reels phải nằm trong khoảng từ 10 phút đến 29 ngày tới (theo chuẩn Meta Graph API).",
                status=400,
                code="schedule_time_out_of_range",
            )
        return state, sched_ts
    return "DRAFT", None


def validate_ig_direct_guard(payload: dict):
    if payload.get("confirmDirectPublish") is not True:
        raise MetaUploadError(
            "Instagram Graph API KHÔNG hỗ trợ Bản nháp (gọi media_publish sẽ đăng công khai ngay lập tức). "
            "Bắt buộc xác nhận rõ confirmDirectPublish=true hoặc dùng Meta Business Suite (AI Chrome Draft).",
            status=403,
            code="ig_direct_publish_confirmation_required",
        )


def _graph_request(url: str, *, method: str = "POST", form: dict | None = None, headers: dict | None = None, data: bytes | None = None, timeout: int = 60, opener=urlopen) -> dict:
    req_headers = {"User-Agent": "AbyssStudio/1.6"}
    if headers:
        req_headers.update(headers)
    body = data
    if form is not None:
        body = urlencode(form).encode("utf-8")
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = Request(url, data=body, headers=req_headers, method=method)
    try:
        with opener(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else {}
    except HTTPError as err:
        raw_err = ""
        try:
            raw_err = err.read().decode("utf-8", errors="replace")
            info = json.loads(raw_err).get("error", {})
            if isinstance(info, dict):
                msg = info.get("message") or raw_err[:180]
                subcode = info.get("error_subcode")
                if "ProcessingFailedError" in raw_err or subcode == 2207001 or info.get("code") == 2207001:
                    raise MetaUploadError(
                        f"Meta rupload báo ProcessingFailedError ({msg[:140]}). Hãy chạy Chuẩn hóa Faststart (-movflags +faststart -use_editlist 0) rồi thử lại.",
                        status=502,
                        code="meta_processing_failed",
                    ) from None
                raise MetaUploadError(
                    f"Meta Graph API HTTP {err.code}: {msg[:180]}",
                    status=err.code if 400 <= err.code < 600 else 502,
                    code=str(info.get("code") or "meta_api_error"),
                ) from None
        except MetaUploadError:
            raise
        except Exception:
            pass
        raise MetaUploadError(f"Meta API lỗi HTTP {err.code}: {raw_err[:160]}", status=err.code if 400 <= err.code < 600 else 502, code="meta_http_error") from None
    except (URLError, TimeoutError) as exc:
        raise MetaUploadError(f"Mất kết nối tới máy chủ Meta: {exc}", status=502, code="meta_network_error") from None


def _rupload_binary(upload_url: str, video_path: Path, file_size: int, access_token: str, *, opener=urlopen) -> dict:
    binary = video_path.read_bytes()
    return _graph_request(
        upload_url,
        method="POST",
        data=binary,
        headers={
            "Authorization": f"OAuth {access_token}",
            "offset": "0",
            "file_size": str(file_size),
            "Content-Type": "application/octet-stream",
            "Content-Length": str(file_size),
        },
        timeout=300,
        opener=opener,
    )


def upload_facebook_reel(payload: dict, *, opener=urlopen, token_fn=None, now_ts=None) -> dict:
    video_state, sched_ts = validate_fb_video_state(
        payload.get("videoState"),
        payload.get("scheduledPublishTime"),
        now_ts=now_ts,
    )
    video_path = Path(str(payload.get("videoPath") or ""))
    if not video_path.is_file():
        raise MetaUploadError("Không tìm thấy tệp MP4 trên ổ đĩa.", status=404, code="video_not_found")
    file_size = video_path.stat().st_size
    if file_size <= 0:
        raise MetaUploadError("Tệp MP4 rỗng.", status=400, code="empty_video")

    caption = str(payload.get("caption") or "").strip()[:2200]
    account_id = str(payload.get("accountId") or payload.get("pageId") or "").strip()

    if payload.get("dryRun"):
        return {
            "ok": True,
            "dryRun": True,
            "platform": "facebook_reels",
            "pageId": account_id or "dry-run-page",
            "videoState": video_state,
            "scheduledPublishTime": sched_ts,
            "fileSize": file_size,
            "captionLength": len(caption),
            "devModeNote": DEV_MODE_NOTE,
        }

    lookup = token_fn or social_vault.meta_token
    try:
        tok = lookup({"accountId": account_id, "platform": "facebook_reels"})
    except social_vault.VaultError as err:
        raise MetaUploadError(str(err), status=err.status, code=err.code) from None

    page_id = tok["pageId"]
    access_token = tok["accessToken"]
    gv = tok["graphVersion"]

    emit({"stage": "starting", "pct": 5, "platform": "facebook_reels", "pageId": page_id})
    init_res = _graph_request(
        f"https://graph.facebook.com/{gv}/{page_id}/video_reels",
        method="POST",
        form={"upload_phase": "start", "access_token": access_token},
        opener=opener,
    )
    video_id = str(init_res.get("video_id") or "").strip()
    upload_url = str(init_res.get("upload_url") or "").strip()
    if not video_id or not upload_url:
        raise MetaUploadError("Meta không trả về video_id hoặc upload_url (rupload.facebook.com).", status=502, code="meta_init_failed")

    emit({"stage": "uploading", "pct": 35, "sent": 0, "total": file_size, "videoId": video_id})
    _rupload_binary(upload_url, video_path, file_size, access_token, opener=opener)
    emit({"stage": "finishing", "pct": 85, "sent": file_size, "total": file_size, "videoId": video_id})

    finish_form = {
        "upload_phase": "finish",
        "video_id": video_id,
        "video_state": video_state,
        "description": caption,
        "access_token": access_token,
    }
    if video_state == "SCHEDULED" and sched_ts is not None:
        finish_form["scheduled_publish_time"] = str(sched_ts)

    finish_res = _graph_request(
        f"https://graph.facebook.com/{gv}/{page_id}/video_reels",
        method="POST",
        form=finish_form,
        opener=opener,
    )

    studio_url = f"https://business.facebook.com/latest/content_calendar?asset_id={page_id}"
    return {
        "ok": True,
        "platform": "facebook_reels",
        "videoId": video_id,
        "pageId": page_id,
        "pageName": tok.get("pageName") or page_id,
        "videoState": video_state,
        "scheduledPublishTime": sched_ts,
        "visibility": "scheduled" if video_state == "SCHEDULED" else "draft",
        "studioUrl": studio_url,
        "externalUrl": studio_url,
        "devModeNote": DEV_MODE_NOTE,
        "metaResponse": finish_res,
    }


def upload_instagram_reel(payload: dict, *, opener=urlopen, token_fn=None, sleep_fn=time.sleep, max_poll_attempts: int = 24) -> dict:
    # HARD GUARD FIRST: Instagram Graph API has NO draft mode!
    validate_ig_direct_guard(payload)

    video_path = Path(str(payload.get("videoPath") or ""))
    if not video_path.is_file():
        raise MetaUploadError("Không tìm thấy tệp MP4 trên ổ đĩa.", status=404, code="video_not_found")
    file_size = video_path.stat().st_size
    if file_size <= 0:
        raise MetaUploadError("Tệp MP4 rỗng.", status=400, code="empty_video")
    if file_size > IG_MAX_FILE_BYTES:
        raise MetaUploadError("Tệp vượt quá trần cứng 300 MB của Instagram Reels API.", status=400, code="ig_file_too_large")

    caption = str(payload.get("caption") or "").strip()[:2200]
    account_id = str(payload.get("accountId") or payload.get("igUserId") or "").strip()

    if payload.get("dryRun"):
        return {
            "ok": True,
            "dryRun": True,
            "platform": "instagram_reels",
            "igUserId": account_id or "dry-run-ig",
            "confirmDirectPublish": True,
            "visibility": "public",
            "fileSize": file_size,
            "captionLength": len(caption),
        }

    lookup = token_fn or social_vault.meta_token
    try:
        tok = lookup({"accountId": account_id, "platform": "instagram_reels"})
    except social_vault.VaultError as err:
        raise MetaUploadError(str(err), status=err.status, code=err.code) from None

    ig_id = tok["instagramBusinessId"]
    access_token = tok["accessToken"]
    gv = tok["graphVersion"]

    emit({"stage": "starting", "pct": 5, "platform": "instagram_reels", "igUserId": ig_id})
    init_res = _graph_request(
        f"https://graph.facebook.com/{gv}/{ig_id}/media",
        method="POST",
        form={
            "upload_type": "resumable",
            "media_type": "REELS",
            "caption": caption,
            "share_to_feed": "true",
            "access_token": access_token,
        },
        opener=opener,
    )
    container_id = str(init_res.get("id") or "").strip()
    upload_uri = str(init_res.get("uri") or "").strip()
    if not container_id or not upload_uri:
        raise MetaUploadError("Meta không trả về container ID hoặc rupload URI cho Instagram Reels.", status=502, code="ig_init_failed")

    emit({"stage": "uploading", "pct": 35, "sent": 0, "total": file_size, "containerId": container_id})
    _rupload_binary(upload_uri, video_path, file_size, access_token, opener=opener)

    # Poll container status until FINISHED
    status_code = "IN_PROGRESS"
    for attempt in range(max_poll_attempts):
        emit({"stage": "processing", "pct": min(90, 55 + attempt * 2), "containerId": container_id})
        st_res = _graph_request(
            f"https://graph.facebook.com/{gv}/{container_id}?"
            + urlencode({"fields": "status_code,status", "access_token": access_token}),
            method="GET",
            opener=opener,
        )
        status_code = str(st_res.get("status_code") or "").upper()
        if status_code == "FINISHED":
            break
        if status_code in ("ERROR", "EXPIRED"):
            raise MetaUploadError(
                f"Instagram xử lý container thất bại ({status_code}: {st_res.get('status') or ''}).",
                status=502,
                code="ig_container_failed",
            )
        sleep_fn(4.0)

    if status_code != "FINISHED":
        raise MetaUploadError("Instagram xử lý video quá thời gian chờ (container chưa FINISHED).", status=504, code="ig_poll_timeout")

    emit({"stage": "publishing", "pct": 95, "containerId": container_id})
    pub_res = _graph_request(
        f"https://graph.facebook.com/{gv}/{ig_id}/media_publish",
        method="POST",
        form={"creation_id": container_id, "access_token": access_token},
        opener=opener,
    )
    media_id = str(pub_res.get("id") or "").strip()
    return {
        "ok": True,
        "platform": "instagram_reels",
        "mediaId": media_id,
        "containerId": container_id,
        "igUserId": ig_id,
        "visibility": "public",
        "externalUrl": "https://www.instagram.com/",
    }


def run_upload(payload: dict, **kwargs) -> dict:
    platform = str(payload.get("platform") or "facebook_reels").strip().lower()
    if platform == "facebook_reels":
        return upload_facebook_reel(payload, **kwargs)
    if platform == "instagram_reels":
        return upload_instagram_reel(payload, **kwargs)
    raise MetaUploadError(f"Nền tảng Meta không hỗ trợ: {platform}", status=400, code="invalid_platform")


if __name__ == "__main__":
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        result = run_upload(payload)
        emit(result)
    except MetaUploadError as err:
        emit({"error": str(err), "status": err.status, "code": err.code})
        sys.exit(1)
    except Exception as exc:
        emit({"error": f"Lỗi tải Meta Reels: {exc}", "status": 500, "code": "meta_internal_error"})
        sys.exit(1)
