"""Shared utilities for native OpenAI Codex CLI lifecycle hooks in Abyss Studio."""
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path


def read_payload():
    try:
        raw = sys.stdin.read()
        if not raw or not raw.strip():
            return {}
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def find_code_root(cwd=None):
    explicit = os.environ.get("ABYSS_CODE_DIR")
    if explicit:
        candidate = Path(explicit).resolve()
        if (candidate / "scripts/channel-checkpoint.py").is_file():
            return candidate
    here = Path(__file__).resolve().parents[2]
    if (here / "scripts/channel-checkpoint.py").is_file():
        return here
    start = Path(cwd or os.getcwd()).resolve()
    for base in (start, *start.parents):
        direct = base / "abyss-studio"
        if (direct / "scripts/channel-checkpoint.py").is_file():
            return direct
        if (base / "scripts/channel-checkpoint.py").is_file():
            return base
    return here


def find_data_root(code_root):
    explicit = os.environ.get("ABYSS_DATA_DIR")
    return Path(explicit).resolve() if explicit else code_root


def detect_channel(payload, data_root):
    env_channel = (os.environ.get("ABYSS_BACKGROUND_CHANNEL") or "").strip()
    if env_channel:
        return env_channel
    cwd = payload.get("cwd") or os.getcwd()
    try:
        rel = Path(cwd).resolve().relative_to((data_root / "production/channels").resolve())
        if rel.parts:
            return rel.parts[0]
    except Exception:
        pass
    return None


def audit_log(data_root, event, outcome, detail):
    try:
        log_path = data_root / "data/codex-hooks-audit.jsonl"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        entry = {
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "event": event,
            "outcome": outcome,
            "channel": os.environ.get("ABYSS_BACKGROUND_CHANNEL") or None,
            "detail": detail,
        }
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass


def block(reason, event="PreToolUse", data_root=None):
    if data_root is not None:
        audit_log(data_root, event, "blocked", reason)
    sys.stdout.write(json.dumps({"decision": "block", "reason": reason}, ensure_ascii=False) + "\n")
    sys.stderr.write(f"[Abyss Hook Blocked · {event}] {reason}\n")
    sys.exit(2)


def add_context(message, event="PostToolUse", data_root=None):
    if data_root is not None:
        audit_log(data_root, event, "advisory", message)
    sys.stdout.write(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": event,
            "additionalContext": message,
        }
    }, ensure_ascii=False) + "\n")
    sys.exit(0)
