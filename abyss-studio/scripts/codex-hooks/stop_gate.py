"""Bounded Stop verification gate for channel-scoped Codex CLI sessions."""
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import audit_log, block, detect_channel, find_code_root, find_data_root, read_payload


MAX_STOP_BLOCKS = 3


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

    # Reset retry counter on clean pass
    if retries > 0:
        save_retry_count(state_file, session_key, 0)
    audit_log(data_root, "Stop", "passed", f"channel={channel}")
    sys.exit(0)


if __name__ == "__main__":
    main()
