"""Inspect-Scout / Docent style offline failure-taxonomy scanner for Abyss Studio logs & traces."""
import argparse
import json
import os
import sqlite3
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT


def iter_jsonl(path: Path):
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            yield json.loads(line)
        except Exception:
            continue


def classify_hook_detail(detail: str) -> str:
    low = detail.lower()
    if "bí mật" in low or "secret" in low:
        return "secret_access_block"
    if "push/publish" in low or "publish" in low:
        return "publish_block"
    if "chrome cá nhân" in low:
        return "personal_chrome_block"
    if "không được sửa tệp trong kênh" in low or "lưu checkpoint cho kênh" in low:
        return "cross_channel_violation"
    if "muse" in low:
        return "muse_ambiguous_receipt_block"
    if "ngôn ngữ en-us" in low:
        return "release_language_leak"
    if "checkpoint" in low:
        return "checkpoint_stop_failure"
    if "reached max" in low:
        return "stop_gate_escalation"
    return "other_hook_block"


def scan(data_root: Path) -> dict:
    clusters = Counter()
    samples = {}

    def record(bucket: str, sample: dict):
        clusters[bucket] += 1
        samples.setdefault(bucket, [])
        if len(samples[bucket]) < 5:
            samples[bucket].append(sample)

    # 1. Codex hooks audit log
    for row in iter_jsonl(data_root / "data/codex-hooks-audit.jsonl"):
        outcome = row.get("outcome")
        if outcome in ("blocked", "escalated"):
            bucket = classify_hook_detail(str(row.get("detail") or ""))
            record(bucket, {"source": "codex-hooks", "at": row.get("at"), "channel": row.get("channel"), "detail": row.get("detail")})

    # 2. Session trees (AgentErrorEvent vs ConversationErrorEvent)
    trees_dir = data_root / "data/session-trees"
    if trees_dir.is_dir():
        for tree_file in sorted(trees_dir.glob("*.jsonl")):
            for node in iter_jsonl(tree_file):
                kind = node.get("kind")
                if kind == "ConversationErrorEvent":
                    record("infra_conversation_error", {"source": tree_file.name, "at": node.get("at"), "item_id": node.get("item_id"), "error": node.get("payload", {}).get("error")})
                elif kind == "AgentErrorEvent":
                    record("agent_recoverable_error", {"source": tree_file.name, "at": node.get("at"), "item_id": node.get("item_id"), "error": node.get("payload", {}).get("error")})

    # 3. Telemetry spans
    error_spans = 0
    total_spans = 0
    for span in iter_jsonl(data_root / "data/telemetry/traces.jsonl"):
        total_spans += 1
        if span.get("status") == "error":
            error_spans += 1
            record(f"span_error:{span.get('name', 'unknown')}", {"source": "telemetry", "at": span.get("at"), "error": span.get("error")})

    # 4. Fleet SQLite events (thermal drains)
    fleet_db = data_root / "data/fleet.sqlite3"
    if fleet_db.is_file():
        try:
            conn = sqlite3.connect(str(fleet_db), timeout=3.0)
            for at, kind, node_id, payload in conn.execute(
                "SELECT at, kind, node_id, payload_json FROM fleet_events WHERE kind IN ('node.thermal_drain', 'approval.rejected') ORDER BY id DESC LIMIT 100"
            ):
                record(kind.replace(".", "_"), {"source": "fleet_db", "at": at, "node_id": node_id, "payload": payload})
            conn.close()
        except Exception:
            pass

    ranked = [
        {"category": cat, "count": count, "samples": samples.get(cat, [])}
        for cat, count in clusters.most_common()
    ]
    return {
        "scanned_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "total_spans": total_spans,
        "error_spans": error_spans,
        "total_incidents": sum(clusters.values()),
        "taxonomy": ranked,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data-root", type=Path, default=DATA_ROOT)
    args = p.parse_args()
    sys.stdout.write(json.dumps(scan(args.data_root), ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
