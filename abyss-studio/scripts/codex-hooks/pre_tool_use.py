"""PreToolUse guardrail for Codex CLI sessions in Abyss Studio."""
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import block, find_code_root, find_data_root, read_payload


SECRET_PATTERNS = (
    re.compile(r"(?:^|[\\/\s'\"`])token\s+github\.txt(?:$|[\\/\s'\"`])", re.I),
    re.compile(r"(?:^|[\\/\s'\"`])gdrive-sa\.json(?:$|[\\/\s'\"`])", re.I),
    re.compile(r"client_secret[^\s'\"`]*\.json", re.I),
    re.compile(r"ChannelChrome[\\/](?:credentials|profile-credentials)", re.I),
    re.compile(r"AbyssStudio[\\/]YouTube[\\/].*token", re.I),
)

PUBLISH_PATTERNS = (
    re.compile(r"\bgit\b[^\n]*\bpush\b", re.I),
    re.compile(r"\bgh\s+release\s+(?:create|upload|edit|delete)\b", re.I),
    re.compile(r"\bnpm\s+publish\b", re.I),
)

PERSONAL_CHROME_PATTERNS = (
    re.compile(r"--profile-directory\s*=?\s*['\"]?Profile\s*(?:30|33)['\"]?", re.I),
    re.compile(r"User Data[\\/]Profile\s*(?:30|33)[\\/](?:Network[\\/])?(?:Cookies|Login Data)", re.I),
    re.compile(r"\b(?:Start-Process|&)\s+['\"]?[^'\"]*chrome\.exe['\"]?", re.I),
)

PILOT_RENDER_PATTERNS = (
    re.compile(r"\bnpm\s+run\s+pilot\b", re.I),
    re.compile(r"/api/render-all\b", re.I),
)

DESTRUCTIVE_MEDIA_PATTERN = re.compile(
    r"(?:Remove-Item|rm\s+-[a-z]*r|del\s+/[sqf])[^\n]*production[\\/](?:channels|episodes)",
    re.I,
)

MUSE_SUBMIT_PATTERN = re.compile(
    r"/api/studio/muse/submit\b|\bmuse_take\.py\b[^\n]*\bsubmit\b",
    re.I,
)

CHANNEL_PATH_PATTERN = re.compile(
    r"production[\\/]channels[\\/]([a-z0-9-]+)(?:[\\/]|$)",
    re.I,
)

CHECKPOINT_SAVE_PATTERN = re.compile(
    r"channel-checkpoint\.py[^\n]*\bsave\s+['\"]?([a-z0-9-]+)['\"]?",
    re.I,
)

PATCH_HEADER_PATTERN = re.compile(r"^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$", re.M)


def extract_inputs(tool_input):
    commands = []
    paths = []
    if isinstance(tool_input, str):
        return tool_input, ""
    if not isinstance(tool_input, dict):
        return "", ""
    for key in ("command", "cmd", "script"):
        val = tool_input.get(key)
        if isinstance(val, str) and val.strip():
            commands.append(val)
    for key in ("path", "file_path", "target", "file", "Path"):
        val = tool_input.get(key)
        if isinstance(val, str) and val.strip():
            paths.append(val.strip())
    for key in ("patch", "input"):
        val = tool_input.get(key)
        if isinstance(val, str) and val.strip():
            for match in PATCH_HEADER_PATTERN.finditer(val):
                paths.append(match.group(1).strip())
    return "\n".join(commands), "\n".join(paths)


def has_ambiguous_muse_receipt(data_root):
    jobs_dir = data_root / "data/studio-api-jobs"
    if not jobs_dir.is_dir():
        return None
    index_file = jobs_dir / "index.json"
    if index_file.is_file():
        try:
            idx = json.loads(index_file.read_text(encoding="utf-8-sig"))
            amb = idx.get("ambiguous")
            if isinstance(amb, list):
                if not amb:
                    return None
                first = amb[0]
                return f"{first.get('id')} (episode={first.get('episode')}, status={first.get('status')})"
        except Exception:
            pass
    for f in jobs_dir.glob("*.json"):
        if f.name == "index.json":
            continue
        try:
            doc = json.loads(f.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        if doc.get("status") in ("unknown", "sending"):
            return f"{doc.get('id', f.stem)} (episode={doc.get('episode')}, status={doc.get('status')})"
    return None


def main():
    payload = read_payload()
    code_root = find_code_root(payload.get("cwd"))
    data_root = find_data_root(code_root)
    tool_name = str(payload.get("tool_name") or "")
    tool_input = payload.get("tool_input") or {}
    cmd_text, path_text = extract_inputs(tool_input)

    if not cmd_text and not path_text:
        sys.exit(0)

    # 1. Secret files protection (applies to shell commands and explicit file targets)
    if os.environ.get("ABYSS_ALLOW_SECRET_OPS") != "1":
        check_blob = cmd_text + "\n" + path_text
        for pat in SECRET_PATTERNS:
            if pat.search(check_blob):
                block(
                    "Chặn truy cập tệp bí mật (token/service-account/credentials). "
                    "Không đọc, in hoặc commit tệp khóa trong phiên agent.",
                    event="PreToolUse",
                    data_root=data_root,
                )

    # 2. Shell-only safety guardrails
    if cmd_text:
        if os.environ.get("ABYSS_ALLOW_PUBLISH") != "1":
            for pat in PUBLISH_PATTERNS:
                if pat.search(cmd_text):
                    block(
                        "Chặn tự động push/publish/release. Chỉ chạy sau khi chủ kênh yêu cầu rõ "
                        "(đặt ABYSS_ALLOW_PUBLISH=1 khi được ủy quyền).",
                        event="PreToolUse",
                        data_root=data_root,
                    )

        for pat in PERSONAL_CHROME_PATTERNS:
            if pat.search(cmd_text):
                block(
                    "Chặn mở hoặc đọc hồ sơ Chrome cá nhân của chủ kênh. "
                    "Dùng withChannelPage trong abyss-studio/lib/channel-browser.js hoặc scripts/channel-browser.mjs.",
                    event="PreToolUse",
                    data_root=data_root,
                )

        for pat in PILOT_RENDER_PATTERNS:
            if pat.search(cmd_text):
                block(
                    "Chặn chạy pilot/render-all cũ. Dùng quy trình từng kênh và biên nhận Muse nền.",
                    event="PreToolUse",
                    data_root=data_root,
                )

        if DESTRUCTIVE_MEDIA_PATTERN.search(cmd_text) and "published_media.py" not in cmd_text:
            block(
                "Chặn xóa trực tiếp thư mục production/channels hoặc production/episodes. "
                "Dùng abyss-studio/scripts/published_media.py (xem trước + --confirm SHA) để có biên nhận.",
                event="PreToolUse",
                data_root=data_root,
            )

        if MUSE_SUBMIT_PATTERN.search(cmd_text):
            ambiguous = has_ambiguous_muse_receipt(data_root)
            if ambiguous:
                block(
                    f"Đang có biên nhận Muse chưa rõ trạng thái: {ambiguous}. "
                    "Phải chạy reconcile đối chiếu biên nhận cũ trước khi gửi job mới.",
                    event="PreToolUse",
                    data_root=data_root,
                )

    # 3. Channel confinement when ABYSS_BACKGROUND_CHANNEL is active
    active_channel = (os.environ.get("ABYSS_BACKGROUND_CHANNEL") or "").strip()
    if active_channel:
        is_write_tool = bool(re.search(r"patch|write|edit", tool_name, re.I))
        if is_write_tool and path_text:
            for match in CHANNEL_PATH_PATTERN.finditer(path_text):
                other = match.group(1).lower()
                if other != active_channel.lower():
                    block(
                        f"Phiên kênh '{active_channel}' không được sửa tệp trong kênh '{other}'. "
                        "Mở terminal riêng bằng Open-Channel.ps1 cho kênh kia.",
                        event="PreToolUse",
                        data_root=data_root,
                    )
        if cmd_text:
            for match in CHECKPOINT_SAVE_PATTERN.finditer(cmd_text):
                other = match.group(1).lower()
                if other != active_channel.lower():
                    block(
                        f"Phiên kênh '{active_channel}' không được lưu checkpoint cho kênh '{other}'.",
                        event="PreToolUse",
                        data_root=data_root,
                    )

    sys.exit(0)


if __name__ == "__main__":
    main()
