"""Local Windows DPAPI Social API Vault for Abyss Studio (Meta Graph API + TikTok API v2).

SECURITY INVARIANTS:
- All OAuth tokens, app secrets, and page tokens are encrypted at rest with Windows DPAPI
  (`win32crypt.CryptProtectData`, CRYPTPROTECT_UI_FORBIDDEN=1) under
  `%LOCALAPPDATA%\\AbyssStudio\\SocialVault\\` (or `ABYSS_SOCIAL_VAULT_DIR` for isolated tests).
- Never stores plaintext secrets in git, `production/`, or `data/`.
- `status` subcommand NEVER emits raw tokens or secrets.
- TikTok token refresh atomically persists BOTH rotated `access_token` and `refresh_token`.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

import win32crypt

DEFAULT_META_GRAPH_VERSION = "v21.0"
DEFAULT_TIKTOK_REDIRECT = "http://127.0.0.1:4320/api/publish/vault/tiktok-callback"
DEFAULT_TIKTOK_SCOPES = "user.info.basic,video.upload,video.publish"
TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
TIKTOK_USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/"
PKCE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"


class VaultError(Exception):
    def __init__(self, message, *, status=400, code="vault_error"):
        super().__init__(message)
        self.status = status
        self.code = code


def vault_root() -> Path:
    override = os.environ.get("ABYSS_SOCIAL_VAULT_DIR", "").strip()
    if override:
        return Path(override).resolve()
    base = os.environ.get("LOCALAPPDATA") or str(Path.home())
    return Path(base) / "AbyssStudio" / "SocialVault"


def atomic_write(path: Path, content: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as fh:
        tmp = Path(fh.name)
        fh.write(content)
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def dpapi_protect(raw: bytes, desc: str = "Abyss SocialVault") -> bytes:
    return win32crypt.CryptProtectData(raw, desc, None, None, None, 1)


def dpapi_unprotect(blob: bytes) -> bytes:
    return win32crypt.CryptUnprotectData(blob, None, None, None, 1)[1]


def store_secret_bin(rel_path: str, value: dict):
    raw = json.dumps(value, ensure_ascii=False).encode("utf-8")
    encrypted = dpapi_protect(raw)
    atomic_write(vault_root() / rel_path, encrypted)


def load_secret_bin(rel_path: str) -> dict:
    fp = vault_root() / rel_path
    if not fp.is_file():
        return {}
    try:
        plain = dpapi_unprotect(fp.read_bytes())
        doc = json.loads(plain.decode("utf-8"))
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


def protect_b64(value) -> str:
    raw = json.dumps(value, ensure_ascii=False).encode("utf-8")
    return base64.b64encode(dpapi_protect(raw)).decode("ascii")


def unprotect_b64(text: str):
    blob = base64.b64decode(str(text).encode("ascii"))
    return json.loads(dpapi_unprotect(blob).decode("utf-8"))


def iso_from_ts(ts) -> str | None:
    if ts is None:
        return None
    try:
        val = float(ts)
        if val <= 0:
            return None
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(val))
    except (ValueError, TypeError):
        return None


def safe_account_filename(account_id: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(account_id or "").strip())
    if not clean or clean in (".", ".."):
        raise VaultError("Mã tài khoản không hợp lệ.", status=400, code="invalid_account_id")
    return clean[:96]


def normalize_graph_version(raw: str | None) -> str:
    ver = str(raw or DEFAULT_META_GRAPH_VERSION).strip()
    if not re.fullmatch(r"v\d+\.\d+", ver):
        return DEFAULT_META_GRAPH_VERSION
    return ver


def http_json(url: str, *, method: str = "GET", headers: dict | None = None, form: dict | None = None, payload: dict | None = None, timeout: int = 25, opener=urlopen) -> dict:
    req_headers = {"User-Agent": "AbyssStudio/1.6"}
    if headers:
        req_headers.update(headers)
    body = None
    if form is not None:
        body = urlencode(form).encode("utf-8")
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
        if method == "GET":
            method = "POST"
    elif payload is not None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json; charset=UTF-8"
        if method == "GET":
            method = "POST"
    req = Request(url, data=body, headers=req_headers, method=method)
    try:
        with opener(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else {}
    except HTTPError as err:
        raw_err = ""
        try:
            raw_err = err.read().decode("utf-8", errors="replace")
            doc = json.loads(raw_err)
            meta_err = doc.get("error")
            if isinstance(meta_err, dict):
                msg = meta_err.get("message") or meta_err.get("code") or raw_err[:180]
                raise VaultError(f"API trả về HTTP {err.code}: {msg}", status=err.code if 400 <= err.code < 600 else 502, code=str(meta_err.get("code") or "api_error")) from None
            if isinstance(meta_err, str):
                desc = doc.get("error_description") or doc.get("message") or meta_err
                raise VaultError(f"API trả về HTTP {err.code} ({meta_err}): {desc}", status=err.code if 400 <= err.code < 600 else 502, code=meta_err) from None
        except VaultError:
            raise
        except Exception:
            pass
        raise VaultError(f"Lỗi kết nối API (HTTP {err.code}): {raw_err[:160]}", status=err.code if 400 <= err.code < 600 else 502, code="http_error") from None
    except (URLError, TimeoutError) as exc:
        raise VaultError(f"Không kết nối được máy chủ API: {exc}", status=502, code="network_error") from None


def _read_meta_pages_raw() -> dict:
    fp = vault_root() / "meta" / "pages.json"
    if not fp.is_file():
        return {"pages": [], "syncedAt": None, "graphVersion": DEFAULT_META_GRAPH_VERSION}
    try:
        doc = json.loads(fp.read_text("utf-8"))
        return doc if isinstance(doc, dict) else {"pages": [], "syncedAt": None, "graphVersion": DEFAULT_META_GRAPH_VERSION}
    except Exception:
        return {"pages": [], "syncedAt": None, "graphVersion": DEFAULT_META_GRAPH_VERSION}


def _public_meta_pages(raw_pages: list) -> tuple[list, list]:
    pages_pub = []
    ig_pub = []
    seen_ig = set()
    for p in raw_pages:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        ig = p.get("instagramBusiness") if isinstance(p.get("instagramBusiness"), dict) else None
        pages_pub.append({
            "id": str(p["id"]),
            "name": str(p.get("name") or p["id"]),
            "category": str(p.get("category") or ""),
            "hasPageToken": bool(p.get("credential")),
            "instagramBusiness": {"id": str(ig["id"]), "username": str(ig.get("username") or "")} if ig and ig.get("id") else None,
        })
        if ig and ig.get("id") and str(ig["id"]) not in seen_ig:
            seen_ig.add(str(ig["id"]))
            ig_pub.append({
                "id": str(ig["id"]),
                "username": str(ig.get("username") or ""),
                "pageId": str(p["id"]),
                "pageName": str(p.get("name") or p["id"]),
            })
    return pages_pub, ig_pub


def _list_tiktok_accounts_raw() -> list[dict]:
    acc_dir = vault_root() / "tiktok" / "accounts"
    if not acc_dir.is_dir():
        return []
    rows = []
    for fp in sorted(acc_dir.glob("*.json")):
        try:
            doc = json.loads(fp.read_text("utf-8"))
            if isinstance(doc, dict) and doc.get("openId"):
                rows.append((fp, doc))
        except Exception:
            continue
    return rows


def get_status() -> dict:
    meta_app = load_secret_bin("meta/app.bin")
    meta_user = load_secret_bin("meta/user.bin")
    meta_pages_doc = _read_meta_pages_raw()
    pages_pub, ig_pub = _public_meta_pages(meta_pages_doc.get("pages") or [])

    tt_app = load_secret_bin("tiktok/app.bin")
    now = time.time()
    tt_accounts = []
    for _fp, doc in _list_tiktok_accounts_raw():
        exp_ts = doc.get("expiresAtTs")
        ref_exp_ts = doc.get("refreshExpiresAtTs")
        scopes = doc.get("scopes") if isinstance(doc.get("scopes"), list) else []
        tt_accounts.append({
            "openId": str(doc["openId"]),
            "displayName": str(doc.get("displayName") or doc["openId"]),
            "username": str(doc.get("username") or ""),
            "avatarUrl": str(doc.get("avatarUrl") or ""),
            "scopes": scopes,
            "expiresAt": iso_from_ts(exp_ts),
            "refreshExpiresAt": iso_from_ts(ref_exp_ts),
            "expired": bool(ref_exp_ts and float(ref_exp_ts) <= now),
            "syncedAt": doc.get("syncedAt"),
        })

    return {
        "ok": True,
        "vaultDir": str(vault_root()),
        "meta": {
            "connected": bool(pages_pub or meta_user.get("userAccessToken")),
            "hasAppCredentials": bool(meta_app.get("appId") and meta_app.get("appSecret")),
            "graphVersion": normalize_graph_version(meta_pages_doc.get("graphVersion") or meta_app.get("graphVersion")),
            "userId": str(meta_user.get("userId") or ""),
            "userName": str(meta_user.get("userName") or ""),
            "tokenType": str(meta_user.get("tokenType") or ("short" if meta_user.get("userAccessToken") else "")),
            "expiresAt": iso_from_ts(meta_user.get("expiresAtTs")),
            "pages": pages_pub,
            "instagramAccounts": ig_pub,
            "syncedAt": meta_pages_doc.get("syncedAt"),
        },
        "tiktok": {
            "configured": bool(tt_app.get("clientKey") and tt_app.get("clientSecret")),
            "connected": bool(tt_accounts),
            "redirectUri": str(tt_app.get("redirectUri") or DEFAULT_TIKTOK_REDIRECT),
            "accounts": tt_accounts,
        },
    }


def meta_connect(payload: dict, *, opener=urlopen) -> dict:
    user_token = str(payload.get("userAccessToken") or "").strip()
    if not user_token:
        raise VaultError("Vui lòng dán User Access Token của tài khoản Facebook Via quản trị Meta App.", status=400, code="missing_user_token")

    app_id = str(payload.get("appId") or "").strip()
    app_secret = str(payload.get("appSecret") or "").strip()
    graph_version = normalize_graph_version(payload.get("graphVersion"))

    token_type = "short"
    expires_at_ts = None

    if app_id and app_secret:
        store_secret_bin("meta/app.bin", {
            "appId": app_id,
            "appSecret": app_secret,
            "graphVersion": graph_version,
            "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        })
        exchange_url = (
            f"https://graph.facebook.com/{graph_version}/oauth/access_token?"
            + urlencode({
                "grant_type": "fb_exchange_token",
                "client_id": app_id,
                "client_secret": app_secret,
                "fb_exchange_token": user_token,
            })
        )
        exchanged = http_json(exchange_url, opener=opener)
        if exchanged.get("access_token"):
            user_token = str(exchanged["access_token"]).strip()
            token_type = "long"
            expires_in = int(exchanged.get("expires_in") or (60 * 86400))
            expires_at_ts = int(time.time()) + expires_in
    elif app_id or app_secret:
        raise VaultError("Cần nhập đủ cả App ID và App Secret để đổi Long-Lived Token 60 ngày (hoặc để trống cả hai để dùng trực tiếp token đã dán).", status=400, code="partial_app_credentials")

    # Best-effort fetch user identity
    user_id = ""
    user_name = ""
    try:
        me = http_json(
            f"https://graph.facebook.com/{graph_version}/me?"
            + urlencode({"fields": "id,name", "access_token": user_token}),
            opener=opener,
        )
        user_id = str(me.get("id") or "")
        user_name = str(me.get("name") or "")
    except VaultError:
        pass

    # Fetch managed Facebook Pages + Page Access Tokens + linked Instagram Business Accounts
    next_url = (
        f"https://graph.facebook.com/{graph_version}/me/accounts?"
        + urlencode({
            "fields": "id,name,category,access_token,instagram_business_account{id,username}",
            "limit": 100,
            "access_token": user_token,
        })
    )
    fetched_pages = []
    seen_page_ids = set()
    page_guard = 0
    while next_url and page_guard < 10:
        page_guard += 1
        res = http_json(next_url, opener=opener)
        for row in (res.get("data") or []):
            if not isinstance(row, dict) or not row.get("id"):
                continue
            pid = str(row["id"]).strip()
            if pid in seen_page_ids:
                continue
            seen_page_ids.add(pid)
            page_token = str(row.get("access_token") or "").strip()
            if not page_token:
                continue
            ig_raw = row.get("instagram_business_account")
            ig_info = None
            if isinstance(ig_raw, dict) and ig_raw.get("id"):
                ig_info = {
                    "id": str(ig_raw["id"]).strip(),
                    "username": str(ig_raw.get("username") or "").strip(),
                }
            fetched_pages.append({
                "id": pid,
                "name": str(row.get("name") or pid).strip(),
                "category": str(row.get("category") or "").strip(),
                "instagramBusiness": ig_info,
                "credential": protect_b64({"access_token": page_token, "page_id": pid}),
                "syncedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            })
        next_url = (res.get("paging") or {}).get("next") or ""

    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    store_secret_bin("meta/user.bin", {
        "userAccessToken": user_token,
        "tokenType": token_type,
        "expiresAtTs": expires_at_ts,
        "userId": user_id,
        "userName": user_name,
        "graphVersion": graph_version,
        "syncedAt": now_iso,
    })

    pages_doc = {
        "schema": 1,
        "graphVersion": graph_version,
        "syncedAt": now_iso,
        "pages": fetched_pages,
    }
    atomic_write(vault_root() / "meta" / "pages.json", (json.dumps(pages_doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    pages_pub, ig_pub = _public_meta_pages(fetched_pages)
    return {
        "ok": True,
        "connected": True,
        "tokenType": token_type,
        "expiresAt": iso_from_ts(expires_at_ts),
        "userId": user_id,
        "userName": user_name,
        "pageCount": len(pages_pub),
        "pages": pages_pub,
        "instagramAccounts": ig_pub,
        "note": "" if pages_pub else "Đã lưu User Token nhưng /me/accounts chưa trả về Facebook Page nào (kiểm tra quyền pages_show_list / pages_manage_posts trên token).",
        "status": get_status(),
    }


def meta_token(payload: dict) -> dict:
    account_id = str(payload.get("accountId") or "").strip()
    platform = str(payload.get("platform") or "facebook_reels").strip().lower()
    doc = _read_meta_pages_raw()
    pages = doc.get("pages") or []
    if not pages:
        raise VaultError("Chưa có Facebook Page nào trong Social Vault. Hãy bấm “Kết nối API” để dán Meta User Token trước.", status=409, code="meta_not_connected")

    matched = None
    if account_id:
        for p in pages:
            if str(p.get("id")) == account_id:
                matched = p
                break
            ig = p.get("instagramBusiness") if isinstance(p.get("instagramBusiness"), dict) else None
            if ig and str(ig.get("id")) == account_id:
                matched = p
                break
    elif len(pages) == 1:
        matched = pages[0]

    if not matched:
        raise VaultError(f"Không tìm thấy Facebook Page / Instagram Business khớp mã '{account_id}' trong Social Vault.", status=404, code="meta_account_not_found")

    secret = unprotect_b64(matched["credential"])
    token = str(secret.get("access_token") or "").strip()
    if not token:
        raise VaultError("Page Access Token bị hỏng hoặc rỗng. Hãy kết nối lại Meta Token.", status=409, code="meta_token_empty")

    ig = matched.get("instagramBusiness") if isinstance(matched.get("instagramBusiness"), dict) else None
    ig_id = str(ig.get("id") or "") if ig else ""
    if platform == "instagram_reels" and not ig_id:
        raise VaultError(f"Facebook Page '{matched.get('name')}' chưa liên kết Instagram Business Account.", status=409, code="ig_not_linked")

    return {
        "ok": True,
        "pageId": str(matched["id"]),
        "pageName": str(matched.get("name") or matched["id"]),
        "instagramBusinessId": ig_id or None,
        "accessToken": token,
        "graphVersion": normalize_graph_version(doc.get("graphVersion")),
    }


def tiktok_config(payload: dict) -> dict:
    client_key = str(payload.get("clientKey") or "").strip()
    client_secret = str(payload.get("clientSecret") or "").strip()
    redirect_uri = str(payload.get("redirectUri") or DEFAULT_TIKTOK_REDIRECT).strip()
    if not client_key or not client_secret:
        raise VaultError("Vui lòng nhập đầy đủ TikTok Client Key và Client Secret.", status=400, code="missing_tiktok_credentials")
    if not re.match(r"^https?://", redirect_uri, re.IGNORECASE):
        raise VaultError("Redirect URI của TikTok phải bắt đầu bằng http:// hoặc https://.", status=400, code="invalid_redirect_uri")

    store_secret_bin("tiktok/app.bin", {
        "clientKey": client_key,
        "clientSecret": client_secret,
        "redirectUri": redirect_uri,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    })
    return {
        "ok": True,
        "configured": True,
        "redirectUri": redirect_uri,
        "status": get_status(),
    }


def generate_tiktok_pkce() -> tuple[str, str]:
    """Generate TikTok-compliant PKCE verifier + lowercase HEX SHA-256 code_challenge."""
    verifier = "".join(secrets.choice(PKCE_ALPHABET) for _ in range(64))
    challenge = hashlib.sha256(verifier.encode("utf-8")).hexdigest()
    return verifier, challenge


def tiktok_auth_url(payload: dict) -> dict:
    app = load_secret_bin("tiktok/app.bin")
    if not app.get("clientKey") or not app.get("clientSecret"):
        raise VaultError("Chưa lưu TikTok Client Key / Client Secret. Hãy lưu cấu hình TikTok trước.", status=409, code="tiktok_not_configured")

    redirect_uri = str(payload.get("redirectUri") or app.get("redirectUri") or DEFAULT_TIKTOK_REDIRECT).strip()
    scopes = str(payload.get("scopes") or DEFAULT_TIKTOK_SCOPES).strip() or DEFAULT_TIKTOK_SCOPES
    state = secrets.token_urlsafe(24)
    code_verifier, code_challenge = generate_tiktok_pkce()
    now = int(time.time())
    expires_at_ts = now + 900  # 15 minutes

    store_secret_bin("tiktok/pending_auth.bin", {
        "state": state,
        "codeVerifier": code_verifier,
        "redirectUri": redirect_uri,
        "scopes": scopes,
        "createdAtTs": now,
        "expiresAtTs": expires_at_ts,
    })

    params = {
        "client_key": app["clientKey"],
        "response_type": "code",
        "scope": scopes,
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    auth_url = TIKTOK_AUTH_URL + "?" + urlencode(params)
    return {
        "ok": True,
        "authUrl": auth_url,
        "state": state,
        "redirectUri": redirect_uri,
        "codeChallengeMethod": "S256",
        "expiresAt": iso_from_ts(expires_at_ts),
    }


def _save_tiktok_account(open_id: str, *, access_token: str, refresh_token: str, expires_at_ts: int, refresh_expires_at_ts: int, scopes: list[str], display_name: str = "", username: str = "", avatar_url: str = "") -> dict:
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    safe_name = safe_account_filename(open_id)
    fp = vault_root() / "tiktok" / "accounts" / f"{safe_name}.json"
    record = {
        "schema": 1,
        "openId": open_id,
        "displayName": display_name or username or open_id,
        "username": username or "",
        "avatarUrl": avatar_url or "",
        "scopes": scopes,
        "expiresAtTs": int(expires_at_ts),
        "refreshExpiresAtTs": int(refresh_expires_at_ts),
        "syncedAt": now_iso,
        "credential": protect_b64({
            "open_id": open_id,
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_at": int(expires_at_ts),
            "refresh_expires_at": int(refresh_expires_at_ts),
            "scopes": scopes,
        }),
    }
    atomic_write(fp, (json.dumps(record, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return {
        "openId": open_id,
        "displayName": record["displayName"],
        "username": record["username"],
        "avatarUrl": record["avatarUrl"],
        "scopes": scopes,
        "expiresAt": iso_from_ts(expires_at_ts),
        "refreshExpiresAt": iso_from_ts(refresh_expires_at_ts),
        "syncedAt": now_iso,
    }


def tiktok_complete(payload: dict, *, opener=urlopen) -> dict:
    app = load_secret_bin("tiktok/app.bin")
    if not app.get("clientKey") or not app.get("clientSecret"):
        raise VaultError("Chưa cấu hình TikTok Client Key / Client Secret.", status=409, code="tiktok_not_configured")

    pending = load_secret_bin("tiktok/pending_auth.bin")
    if not pending or not pending.get("codeVerifier"):
        raise VaultError("Chưa có phiên cấp quyền TikTok đang chờ. Hãy bấm “Chép link OAuth TikTok” trước.", status=409, code="no_pending_tiktok_auth")
    if int(pending.get("expiresAtTs") or 0) < int(time.time()):
        raise VaultError("Phiên cấp quyền TikTok đã hết hạn (>15 phút). Hãy tạo liên kết mới.", status=410, code="tiktok_auth_expired")

    raw_input = str(payload.get("callbackUrlOrCode") or "").strip()
    supplied_state = str(payload.get("state") or "").strip()
    if not raw_input:
        raise VaultError("Hãy dán liên kết trả về (hoặc mã code) sau khi xác nhận trên TikTok.", status=400, code="missing_callback")

    code = ""
    if "://" in raw_input or "code=" in raw_input or "error=" in raw_input:
        parsed = urlsplit(raw_input if "://" in raw_input else ("http://127.0.0.1/?" + raw_input.lstrip("?")))
        q = parse_qs(parsed.query)
        if q.get("error"):
            err_msg = (q.get("error_description") or q.get("error") or ["Từ chối cấp quyền"])[0]
            raise VaultError(f"TikTok từ chối cấp quyền: {err_msg}", status=400, code="tiktok_auth_denied")
        code = (q.get("code") or [""])[0].strip()
        url_state = (q.get("state") or [""])[0].strip()
        if url_state:
            supplied_state = url_state
    else:
        code = raw_input

    if not code:
        raise VaultError("Không tìm thấy mã code trong liên kết trả về của TikTok.", status=400, code="missing_auth_code")
    if supplied_state and supplied_state != pending.get("state"):
        raise VaultError("Mã state không khớp với phiên cấp quyền TikTok đang chờ.", status=409, code="state_mismatch")

    redirect_uri = str(payload.get("redirectUri") or pending.get("redirectUri") or app.get("redirectUri") or DEFAULT_TIKTOK_REDIRECT).strip()
    token_resp = http_json(
        TIKTOK_TOKEN_URL,
        method="POST",
        form={
            "client_key": app["clientKey"],
            "client_secret": app["clientSecret"],
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
            "code_verifier": pending["codeVerifier"],
        },
        opener=opener,
    )
    if token_resp.get("error"):
        raise VaultError(f"TikTok không cấp token: {token_resp.get('error_description') or token_resp.get('error')}", status=400, code=str(token_resp.get("error")))

    access_token = str(token_resp.get("access_token") or "").strip()
    refresh_token = str(token_resp.get("refresh_token") or "").strip()
    open_id = str(token_resp.get("open_id") or "").strip()
    if not access_token or not open_id:
        raise VaultError("Phản hồi TikTok thiếu access_token hoặc open_id.", status=502, code="invalid_token_response")

    now = int(time.time())
    expires_in = int(token_resp.get("expires_in") or 86400)
    refresh_expires_in = int(token_resp.get("refresh_expires_in") or (365 * 86400))
    raw_scope = str(token_resp.get("scope") or pending.get("scopes") or "")
    scopes = [s.strip() for s in re.split(r"[,\s]+", raw_scope) if s.strip()]

    display_name = ""
    username = ""
    avatar_url = ""
    try:
        uinfo = http_json(
            TIKTOK_USER_INFO_URL + "?" + urlencode({"fields": "open_id,display_name,avatar_url,username"}),
            headers={"Authorization": "Bearer " + access_token},
            opener=opener,
        )
        user_obj = (uinfo.get("data") or {}).get("user") or {}
        display_name = str(user_obj.get("display_name") or "").strip()
        username = str(user_obj.get("username") or "").strip()
        avatar_url = str(user_obj.get("avatar_url") or "").strip()
    except VaultError:
        pass

    account = _save_tiktok_account(
        open_id,
        access_token=access_token,
        refresh_token=refresh_token,
        expires_at_ts=now + expires_in,
        refresh_expires_at_ts=now + refresh_expires_in,
        scopes=scopes,
        display_name=display_name,
        username=username,
        avatar_url=avatar_url,
    )
    (vault_root() / "tiktok" / "pending_auth.bin").unlink(missing_ok=True)
    return {
        "ok": True,
        "account": account,
        "status": get_status(),
    }


def tiktok_token(payload: dict, *, opener=urlopen) -> dict:
    open_id = str(payload.get("openId") or "").strip()
    force_refresh = bool(payload.get("forceRefresh"))
    rows = _list_tiktok_accounts_raw()
    if not rows:
        raise VaultError("Chưa kết nối tài khoản TikTok nào trong Social Vault.", status=409, code="tiktok_not_connected")

    chosen = None
    if open_id:
        for fp, doc in rows:
            if str(doc.get("openId")) == open_id:
                chosen = (fp, doc)
                break
    elif len(rows) == 1:
        chosen = rows[0]

    if not chosen:
        raise VaultError(f"Không tìm thấy tài khoản TikTok '{open_id}' trong Social Vault.", status=404, code="tiktok_account_not_found")

    _fp, doc = chosen
    resolved_open_id = str(doc["openId"])
    cred = unprotect_b64(doc["credential"])
    access_token = str(cred.get("access_token") or "").strip()
    refresh_token = str(cred.get("refresh_token") or "").strip()
    expires_at_ts = int(cred.get("expires_at") or doc.get("expiresAtTs") or 0)
    refresh_expires_at_ts = int(cred.get("refresh_expires_at") or doc.get("refreshExpiresAtTs") or 0)
    scopes = cred.get("scopes") if isinstance(cred.get("scopes"), list) else (doc.get("scopes") or [])

    now = int(time.time())
    refreshed = False
    # Auto-refresh proactively if < 5 minutes left on 24h access_token (or forced)
    if force_refresh or not access_token or (expires_at_ts - now) < 300:
        app = load_secret_bin("tiktok/app.bin")
        if not app.get("clientKey") or not app.get("clientSecret"):
            raise VaultError("Thiếu TikTok Client Key/Secret để làm mới token.", status=409, code="tiktok_not_configured")
        if not refresh_token:
            raise VaultError("Thiếu refresh_token TikTok. Hãy kết nối lại tài khoản TikTok.", status=401, code="tiktok_reauth_required")
        resp = http_json(
            TIKTOK_TOKEN_URL,
            method="POST",
            form={
                "client_key": app["clientKey"],
                "client_secret": app["clientSecret"],
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
            },
            opener=opener,
        )
        if resp.get("error") or not resp.get("access_token"):
            raise VaultError(
                f"Không làm mới được TikTok token ({resp.get('error_description') or resp.get('error') or 'expired'}). Hãy kết nối lại TikTok.",
                status=401,
                code="tiktok_reauth_required",
            )
        access_token = str(resp["access_token"]).strip()
        # CRITICAL: Always persist rotated refresh_token atomically!
        new_refresh = str(resp.get("refresh_token") or "").strip() or refresh_token
        refresh_token = new_refresh
        expires_at_ts = now + int(resp.get("expires_in") or 86400)
        if resp.get("refresh_expires_in"):
            refresh_expires_at_ts = now + int(resp["refresh_expires_in"])
        if resp.get("scope"):
            scopes = [s.strip() for s in re.split(r"[,\s]+", str(resp["scope"])) if s.strip()]
        _save_tiktok_account(
            resolved_open_id,
            access_token=access_token,
            refresh_token=refresh_token,
            expires_at_ts=expires_at_ts,
            refresh_expires_at_ts=refresh_expires_at_ts,
            scopes=scopes,
            display_name=str(doc.get("displayName") or resolved_open_id),
            username=str(doc.get("username") or ""),
            avatar_url=str(doc.get("avatarUrl") or ""),
        )
        refreshed = True

    return {
        "ok": True,
        "openId": resolved_open_id,
        "accessToken": access_token,
        "expiresAt": iso_from_ts(expires_at_ts),
        "refreshExpiresAt": iso_from_ts(refresh_expires_at_ts),
        "refreshed": refreshed,
        "scopes": scopes,
    }


def disconnect(payload: dict) -> dict:
    provider = str(payload.get("provider") or "").strip().lower()
    account_id = str(payload.get("accountId") or "").strip()
    clear_config = bool(payload.get("clearConfig"))

    if provider in ("meta", "facebook", "instagram"):
        meta_dir = vault_root() / "meta"
        if account_id:
            doc = _read_meta_pages_raw()
            remaining = [
                p for p in (doc.get("pages") or [])
                if str(p.get("id")) != account_id
                and str((p.get("instagramBusiness") or {}).get("id") or "") != account_id
            ]
            doc["pages"] = remaining
            atomic_write(meta_dir / "pages.json", (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
        else:
            for name in ("user.bin", "pages.json"):
                (meta_dir / name).unlink(missing_ok=True)
            if clear_config:
                (meta_dir / "app.bin").unlink(missing_ok=True)
        return {"ok": True, "provider": "meta", "accountId": account_id or None, "status": get_status()}

    if provider == "tiktok":
        tt_dir = vault_root() / "tiktok"
        if account_id:
            safe_name = safe_account_filename(account_id)
            (tt_dir / "accounts" / f"{safe_name}.json").unlink(missing_ok=True)
        else:
            shutil.rmtree(tt_dir / "accounts", ignore_errors=True)
            (tt_dir / "pending_auth.bin").unlink(missing_ok=True)
            if clear_config:
                (tt_dir / "app.bin").unlink(missing_ok=True)
        return {"ok": True, "provider": "tiktok", "accountId": account_id or None, "status": get_status()}

    raise VaultError("Provider không hợp lệ (chọn 'meta' hoặc 'tiktok').", status=400, code="invalid_provider")


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Thiếu lệnh social_vault.py.", "code": "missing_command"}, ensure_ascii=False))
        sys.exit(1)
    cmd = sys.argv[1].strip().lower()
    raw = sys.stdin.read().strip()
    payload = json.loads(raw) if raw else {}
    if not isinstance(payload, dict):
        raise VaultError("Payload JSON phải là object.", status=400, code="invalid_payload")

    if cmd == "status":
        out = get_status()
    elif cmd == "meta-connect":
        out = meta_connect(payload)
    elif cmd == "meta-token":
        out = meta_token(payload)
    elif cmd == "tiktok-config":
        out = tiktok_config(payload)
    elif cmd == "tiktok-auth-url":
        out = tiktok_auth_url(payload)
    elif cmd == "tiktok-complete":
        out = tiktok_complete(payload)
    elif cmd == "tiktok-token":
        out = tiktok_token(payload)
    elif cmd == "disconnect":
        out = disconnect(payload)
    else:
        raise VaultError(f"Lệnh không hỗ trợ: {cmd}", status=400, code="unknown_command")

    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except VaultError as err:
        print(json.dumps({"error": str(err), "status": err.status, "code": err.code}, ensure_ascii=False))
        sys.exit(1)
    except Exception as exc:
        print(json.dumps({"error": f"Lỗi Social Vault: {exc}", "status": 500, "code": "vault_internal_error"}, ensure_ascii=False))
        sys.exit(1)
