"""PostToolUse structural validator for JSON manifests and 3D render modules."""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import add_context, block, find_code_root, find_data_root, read_payload


REQUIRED_JSON_KEYS = {
    "checkpoint.json": ("slug", "name", "episode", "title", "status", "next"),
    "upload_manifest.json": ("episode", "files"),
    "hooks.json": ("hooks",),
}

PATCH_FILE_PATTERN = re.compile(r"^\*\*\* (?:Update|Add) File:\s*(.+)$", re.M)
MOJIBAKE_RE = re.compile(r"(?:Ã[\x80-\xbf]|á»|áº|Ä‘|Æ°|Æ¡|Â·|â€”|â€“|â€œ|â€|â€˜|â€™|\ufffd)")
SEAM_CHEAT_RE = re.compile(r"\b(?:frame|f)\s*===\s*frames\s*-\s*1\s*\?\s*0\b")
FAKE_FLUSH_RE = re.compile(r"assert_flush_seal\(\s*\[[^\]]+\]\s*\*")


def extract_modified_paths(payload):
    tool_input = payload.get("tool_input") or {}
    cwd = Path(payload.get("cwd") or ".").resolve()
    candidates = []
    if isinstance(tool_input, dict):
        for key in ("path", "file_path", "target", "file", "Path"):
            val = tool_input.get(key)
            if isinstance(val, str) and val.strip():
                candidates.append(val.strip())
        patch_text = tool_input.get("patch") or tool_input.get("input") or ""
        if isinstance(patch_text, str):
            for match in PATCH_FILE_PATTERN.finditer(patch_text):
                candidates.append(match.group(1).strip())
    resolved = []
    for raw in candidates:
        p = Path(raw)
        if not p.is_absolute():
            p = (cwd / p).resolve()
        if p.is_file():
            resolved.append(p)
    return list(dict.fromkeys(resolved))


def validate_json_file(path, data_root):
    name = path.name.lower()
    try:
        doc = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        block(
            f"Tệp JSON vừa sửa không hợp lệ ({path.name}): {exc}. Hãy sửa lại JSON hợp lệ ngay.",
            event="PostToolUse",
            data_root=data_root,
        )
    required = REQUIRED_JSON_KEYS.get(name)
    if required:
        if not isinstance(doc, dict):
            block(
                f"Tệp {path.name} phải là JSON object.",
                event="PostToolUse",
                data_root=data_root,
            )
        missing = [k for k in required if k not in doc]
        if missing:
            block(
                f"Tệp {path.name} thiếu trường bắt buộc: {', '.join(missing)}.",
                event="PostToolUse",
                data_root=data_root,
            )


def check_3d_modularity(path):
    try:
        text = path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return None
    lines = text.count("\n") + 1
    has_three = "THREE." in text or "three.module.js" in text or "three@" in text
    has_external_module = bool(re.search(r'<script[^>]+type=["\']module["\'][^>]+src=', text, re.I))
    if has_three and lines > 350 and not has_external_module:
        return (
            f"Cảnh báo quy tắc 3D: {path.name} dài {lines} dòng và đang gom mã Three.js vào 1 file HTML duy nhất. "
            "Hãy tách thành các module riêng (state.js, world.js, character.js/creatures.js, cameras.js, ui.js, main.js)."
        )
    return None


def check_bom_and_mojibake(path, data_root):
    raw = path.read_bytes()
    rel = path.as_posix().lower()
    if raw.startswith(b"\xef\xbb\xbf") and path.suffix.lower() in (".js", ".mjs", ".py", ".json"):
        if "pip-and-plunk/" in rel or "engine-shorts/" in rel or "engine-long/" in rel:
            block(
                f"Phát hiện UTF-8 BOM (EF BB BF) trong {path.name}. Hãy lưu lại bằng UTF-8 không BOM.",
                event="PostToolUse",
                data_root=data_root,
            )
    if path.suffix.lower() == ".json" and ("/posting/" in rel or path.name.lower() == "checkpoint.json"):
        text = raw.decode("utf-8-sig", errors="replace")
        m = MOJIBAKE_RE.search(text)
        if m:
            snippet = text[max(0, m.start() - 12) : min(len(text), m.end() + 18)].replace("\n", " ")
            block(
                f"Phát hiện lỗi mã hóa UTF-8 / mojibake trong {path.name} ({snippet!r}). "
                "Hãy ghi tệp bằng UTF-8 thuần (Python -X utf8 hoặc Node fs.writeFileSync utf8), không dùng PowerShell Set-Content mặc định.",
                event="PostToolUse",
                data_root=data_root,
            )


def check_shorts_antipatterns(path):
    rel = path.as_posix().lower()
    if "/specs/" not in rel:
        return None
    try:
        text = path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return None
    if path.name.lower() in ("scene.js", "state.js") and SEAM_CHEAT_RE.search(text):
        return (
            f"Cảnh báo chống gian lận vòng lặp trong {path.name}: phát hiện mẫu `frame === frames - 1 ? 0` "
            "nhằm che giấu lỗi loop_seam_mae. Hãy làm chuyển tiếp hội tụ mượt tự nhiên về khung 0."
        )
    if path.name.lower() == "assert.py" and FAKE_FLUSH_RE.search(text):
        return (
            f"Cảnh báo assert giả trong {path.name}: phát hiện mảng hằng trong assert_flush_seal([...]*N). "
            "Hãy dùng assert_tracked_flush_seal và assert_dynamic_no_overlap đo trực tiếp từ `tracks`."
        )
    return None


def main():
    payload = read_payload()
    code_root = find_code_root(payload.get("cwd"))
    data_root = find_data_root(code_root)
    tool_name = str(payload.get("tool_name") or "")
    if not re.search(r"patch|write|edit", tool_name, re.I):
        sys.exit(0)

    advisories = []
    for path in extract_modified_paths(payload):
        check_bom_and_mojibake(path, data_root)
        suffix = path.suffix.lower()
        if suffix == ".json":
            validate_json_file(path, data_root)
        elif suffix == ".html":
            note = check_3d_modularity(path)
            if note:
                advisories.append(note)
        elif suffix in (".js", ".py"):
            note = check_shorts_antipatterns(path)
            if note:
                advisories.append(note)

    if advisories:
        add_context(" ".join(advisories), event="PostToolUse", data_root=data_root)
    sys.exit(0)


if __name__ == "__main__":
    main()
