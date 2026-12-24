"""Bounded Stop verification gate for channel-scoped Codex CLI sessions."""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import audit_log, block, detect_channel, find_code_root, find_data_root, read_payload


MAX_STOP_BLOCKS = 3
MOJIBAKE_RE = re.compile(r"(?:Ã[\x80-\xbf]|á»|áº|Ä‘|Æ°|Æ¡|Â·|â€”|â€“|â€œ|â€|â€˜|â€™|\ufffd)")


def _verify_pip_and_plunk_shorts(data_root: Path) -> list[str]:
    """Verify posting UTF-8 integrity and recent Shorts delivery/QA/YPP backup consistency."""
    issues: list[str] = []
    posting_file = data_root / "production/visual-lab/posting/pip-and-plunk.json"
    if posting_file.is_file():
        text = posting_file.read_text(encoding="utf-8-sig", errors="replace")
        m = MOJIBAKE_RE.search(text)
        if m:
            snippet = text[max(0, m.start() - 10) : min(len(text), m.end() + 18)].replace("\n", " ")
            issues.append(f"posting/pip-and-plunk.json chứa mojibake ({snippet!r})")

    cp_file = data_root / "production/channels/pip-and-plunk/checkpoint.json"
    if not cp_file.is_file():
        return issues
    try:
        cp = json.loads(cp_file.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        return [f"checkpoint.json lỗi đọc: {exc}"]

    recent = (cp.get("shorts_review") or [])[-3:]
    for entry in recent:
        ep = str(entry.get("episode") or "")
        sha_want = str(entry.get("sha256") or "")
        vid_rel = str(entry.get("video") or "")
        man_rel = str(entry.get("manifest") or "")
        if not ep or not vid_rel:
            continue
        vid_path = (data_root / vid_rel).resolve()
        if not vid_path.is_file():
            continue  # Archived/retired older short
        ep_root = vid_path.parents[1] if vid_path.parent.name == "delivery" else None
        if ep_root is None:
            continue
        if man_rel:
            man_path = (data_root / man_rel).resolve()
            if not man_path.is_file():
                issues.append(f"{ep}: thiếu {man_rel}")
            else:
                man = json.loads(man_path.read_text(encoding="utf-8-sig"))
                if not man.get("source_project"):
                    issues.append(f"{ep}: manifest.json thiếu source_project (.blend YPP proof bị bỏ qua)")
        qa_master = ep_root / "qa/master.json"
        if qa_master.is_file() and sha_want:
            qm = json.loads(qa_master.read_text(encoding="utf-8-sig"))
            if qm.get("sha256") != sha_want:
                issues.append(f"{ep}: qa/master.json SHA lệch MP4 giao (dữ liệu QA cũ chưa đồng bộ)")
        backup_man = ep_root / "backup_projects/manifest.json"
        if backup_man.is_file() and sha_want:
            bm = json.loads(backup_man.read_text(encoding="utf-8-sig"))
            if bm.get("master_sha256") != sha_want:
                issues.append(f"{ep}: backup_projects (.blend/sources.zip) lệch SHA MP4 giao (vi phạm hồ sơ YPP)")
        elif not (ep_root / f"backup_projects/{ep}.blend").is_file():
            issues.append(f"{ep}: thiếu hồ sơ YPP backup_projects/{ep}.blend")
    return issues


def load_retry_count(state_file, session_key):
    try:
        doc = json.loads(state_file.read_text(encoding="utf-8"))
        return int(doc.get(session_key, 0))
    except Exception:
        return 0


def save_retry_count(state_file, session_key, count):
    try:
        state_file.parent.mkdir(parents=True, exist_ok=True)
        try:
            doc = json.loads(state_file.read_text(encoding="utf-8"))
        except Exception:
            doc = {}
        doc[session_key] = count
        # Keep file bounded to latest 100 sessions
        if len(doc) > 100:
            keys = list(doc.keys())[-100:]
            doc = {k: doc[k] for k in keys}
        state_file.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    except Exception:
        pass


def run_check(cmd, env):
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=25,
        env=env,
    )


def main():
    payload = read_payload()
    code_root = find_code_root(payload.get("cwd"))
    data_root = find_data_root(code_root)

    # Only enforce channel checkpoint gate when session is bound to a channel.
    channel = (os.environ.get("ABYSS_BACKGROUND_CHANNEL") or "").strip()
    if not channel:
        sys.exit(0)

    session_key = f"{payload.get('session_id') or 'local'}:{channel}"
    state_file = data_root / "data/codex-hook-stop-state.json"
    retries = load_retry_count(state_file, session_key)

    if retries >= MAX_STOP_BLOCKS:
        audit_log(
            data_root,
            "Stop",
            "escalated",
            f"Reached max {MAX_STOP_BLOCKS} stop-gate retries for channel {channel}; allowing stop for human review.",
        )
        sys.exit(0)

    env = dict(os.environ)
    env["ABYSS_DATA_DIR"] = str(data_root)
    checkpoint_script = code_root / "scripts/channel-checkpoint.py"
    if not checkpoint_script.is_file():
        sys.exit(0)

    res = run_check([sys.executable, "-X", "utf8", str(checkpoint_script), "check", channel], env)
    if res.returncode != 0:
        save_retry_count(state_file, session_key, retries + 1)
        detail = (res.stderr or res.stdout or "channel-checkpoint check failed").strip()
        block(
            f"Checkpoint kênh '{channel}' chưa đạt (lần {retries + 1}/{MAX_STOP_BLOCKS}): {detail[:800]}. "
            "Hãy sửa và chạy lại channel-checkpoint.py save/check trước khi kết thúc.",
            event="Stop",
            data_root=data_root,
        )

    # Language check for US-market channels when an upload manifest points to a local delivery folder.
    if channel in ("abyss-fieldnotes", "weather-casebook"):
        cp_file = data_root / "production/channels" / channel / "checkpoint.json"
        lang_script = code_root / "scripts/check-release-language.py"
        if cp_file.is_file() and lang_script.is_file():
            try:
                cp = json.loads(cp_file.read_text(encoding="utf-8-sig"))
                manifest_rel = cp.get("upload_manifest")
                if isinstance(manifest_rel, str) and manifest_rel:
                    delivery_dir = (data_root / manifest_rel).resolve().parent
                    if delivery_dir.is_dir():
                        lres = run_check(
                            [sys.executable, "-X", "utf8", str(lang_script), str(delivery_dir)],
                            env,
                        )
                        if lres.returncode != 0:
                            save_retry_count(state_file, session_key, retries + 1)
                            detail = (lres.stderr or lres.stdout or "language check failed").strip()
                            block(
                                f"Kiểm ngôn ngữ en-US cho kênh '{channel}' chưa đạt (lần {retries + 1}/{MAX_STOP_BLOCKS}): "
                                f"{detail[:800]}",
                                event="Stop",
                                data_root=data_root,
                            )
            except SystemExit:
                raise
            except Exception:
                pass

    # Pip & Plunk Shorts integrity gate (UTF-8 posting, QA sync, YPP .blend/ZIP match)
    if channel == "pip-and-plunk":
        short_issues = _verify_pip_and_plunk_shorts(data_root)
        if short_issues:
            save_retry_count(state_file, session_key, retries + 1)
            block(
                f"Kiểm toàn vẹn Shorts/YPP cho '{channel}' chưa đạt (lần {retries + 1}/{MAX_STOP_BLOCKS}): "
                + "; ".join(short_issues[:4]),
                event="Stop",
                data_root=data_root,
            )

    # Reset retry counter on clean pass
    if retries > 0:
        save_retry_count(state_file, session_key, 0)
    audit_log(data_root, "Stop", "passed", f"channel={channel}")
    sys.exit(0)


if __name__ == "__main__":
    main()
