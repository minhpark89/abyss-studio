"""4-Phase AutoDream Memory Consolidation (Orient -> Gather -> Consolidate -> Prune), Forensic Recall & Read-Only Repo GC Scanner."""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def read_json(path: Path, fallback=None):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return fallback


def consolidate(data_root: Path, channel: str) -> dict:
    if not re.fullmatch(r"[a-z0-9-]+", channel):
        raise ValueError(f"Invalid channel slug: {channel}")
    ch_dir = data_root / "production/channels" / channel
    cp_path = ch_dir / "checkpoint.json"
    if not cp_path.is_file():
        raise FileNotFoundError(f"Missing checkpoint.json for {channel}")

    # Phase 1: Orient
    cp = read_json(cp_path, {})
    growth = read_json(data_root / "data/growth" / f"{channel}-evolution-plan.json", {}) or {}

    # Phase 2: Gather (recent immutable history, session trees, hook blocks)
    hist_dir = ch_dir / "history"
    hist_files = sorted(hist_dir.glob("*.json"))[-8:] if hist_dir.is_dir() else []
    recent_episodes = []
    for hf in hist_files:
        doc = read_json(hf, {})
        ep = doc.get("episode")
        if ep and ep not in recent_episodes:
            recent_episodes.append(ep)

    decisions_raw = list(cp.get("decisions") or [])
    # Phase 3: Consolidate & Deduplicate (keep latest unique canonical rules)
    seen = set()
    clean_decisions = []
    for item in reversed(decisions_raw):
        text = " ".join(str(item).split()).strip()
        key = text.casefold()
        if text and key not in seen:
            seen.add(key)
            clean_decisions.append(text)
    clean_decisions.reverse()

    # Gather recent error lessons from session trees for this channel
    lessons = []
    trees_dir = data_root / "data/session-trees"
    if trees_dir.is_dir():
        for tf in sorted(trees_dir.glob(f"{channel}-*.jsonl"))[-5:]:
            for line in tf.read_text(encoding="utf-8", errors="ignore").splitlines():
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                if ev.get("kind") in ("AgentErrorEvent", "ConversationErrorEvent"):
                    err = str(ev.get("payload", {}).get("error") or "").strip()
                    if err:
                        lessons.append(f"[{ev.get('kind')}] {ev.get('item_id') or 'turn'}: {err[:140]}")
    lessons = list(dict.fromkeys(lessons))[-6:]

    # Phase 4: Prune to <= 95 lines (compact institutional memory)
    kept_decisions = clean_decisions[-12:]
    pruned_count = max(0, len(clean_decisions) - len(kept_decisions))
    gepa_dirs = growth.get("gepa_pareto_directives") or []
    bandit = growth.get("packaging_bandit") or {}

    provenance_input = json.dumps({
        "episode": cp.get("episode"),
        "date": cp.get("date"),
        "decisions_count": len(clean_decisions),
        "history_files": [f.name for f in hist_files],
        "growth_at": growth.get("compiled_at"),
    }, sort_keys=True).encode("utf-8")
    source_sha = hashlib.sha256(provenance_input).hexdigest()[:16]

    lines = [
        f"# {cp.get('name', channel)} · MEMORY (AutoDream)",
        "",
        f"> Hợp nhất tự động lúc `{now_iso()}` · nguồn SHA `{source_sha}` · bản lịch sử đầy đủ giữ bất biến tại `history/`.",
        "",
        "## Trạng thái & Định hướng Hiện hành",
        f"- **Tập hiện hành**: `{cp.get('episode', '—')}` · {cp.get('title', '')}",
        f"- **Thị trường / Ngôn ngữ**: `{cp.get('market', '—')}` / `{cp.get('language', '—')}`",
        f"- **Bước kế tiếp**: {cp.get('next', '—')}",
        f"- **Các tập gần đây trong lịch sử**: {', '.join(recent_episodes[-6:]) or '—'}",
        "",
        "## Quyết định Cốt lõi (Đã lọc trùng & rút gọn)",
    ]
    for d in kept_decisions:
        lines.append(f"- {d[:220]}")
    if not kept_decisions:
        lines.append("- Chưa có quyết định lưu trong checkpoint.")

    if gepa_dirs or bandit:
        lines.extend(["", "## Tín hiệu Tăng trưởng (Growth Compiler · 0 USD)"])
        if bandit.get("exploit_best"):
            lines.append(f"- **Nhóm bao bì ưu tiên**: exploit `{bandit.get('exploit_best')}` · explore `{bandit.get('thompson_pick')}`")
        for g in gepa_dirs[:3]:
            lines.append(f"- **{g.get('target_stage')}**: {g.get('mutation')}")

    if lessons:
        lines.extend(["", "## Bài học Lỗi Gần đây (Session Trees)"])
        for l in lessons:
            lines.append(f"- {l}")

    body = "\n".join(lines) + "\n"
    mem_path = ch_dir / "MEMORY.md"
    tmp = mem_path.with_suffix(".md.tmp")
    tmp.write_text(body, encoding="utf-8")
    tmp.replace(mem_path)

    return {
        "ok": True,
        "channel": channel,
        "memory_file": str(mem_path),
        "lines": len(lines),
        "decisions_kept": len(kept_decisions),
        "decisions_pruned": pruned_count,
        "lessons_captured": len(lessons),
        "source_sha16": source_sha,
    }


def recall_history(data_root: Path, channel: str, query: str, limit: int = 10) -> dict:
    if not re.fullmatch(r"[a-z0-9-]+", channel):
        raise ValueError(f"Invalid channel slug: {channel}")
    needle = query.strip().casefold()
    if not needle:
        raise ValueError("Query must not be empty.")
    hits = []
    hist_dir = data_root / "production/channels" / channel / "history"
    if hist_dir.is_dir():
        for f in sorted(hist_dir.glob("*.json"), reverse=True):
            text = f.read_text(encoding="utf-8", errors="ignore")
            if needle in text.casefold():
                doc = read_json(f, {})
                hits.append({
                    "source": f"history/{f.name}",
                    "episode": doc.get("episode"),
                    "date": doc.get("date"),
                    "title": doc.get("title"),
                })
                if len(hits) >= limit:
                    break
    trees_dir = data_root / "data/session-trees"
    if len(hits) < limit and trees_dir.is_dir():
        for tf in sorted(trees_dir.glob(f"{channel}-*.jsonl"), reverse=True):
            for line in tf.read_text(encoding="utf-8", errors="ignore").splitlines():
                if needle in line.casefold():
                    try:
                        ev = json.loads(line)
                        hits.append({"source": f"session-trees/{tf.name}", "uuid": ev.get("uuid"), "kind": ev.get("kind"), "at": ev.get("at"), "item_id": ev.get("item_id")})
                    except Exception:
                        pass
                    if len(hits) >= limit:
                        break
    return {"channel": channel, "query": query, "matches": hits}


def gc_scan(data_root: Path, code_root: Path) -> dict:
    findings = []
    # 1. Orphan .tmp files under data/
    data_dir = data_root / "data"
    tmp_files = [str(p.relative_to(data_root)) for p in data_dir.rglob("*.tmp")] if data_dir.is_dir() else []
    if tmp_files:
        findings.append({"category": "orphan_tmp_files", "severity": "low", "count": len(tmp_files), "samples": tmp_files[:10]})

    # 2. Channels missing WORKFLOW.md or MEMORY.md
    ch_root = data_root / "production/channels"
    missing_wf = []
    missing_mem = []
    if ch_root.is_dir():
        for d in sorted(ch_root.iterdir()):
            if not d.is_dir() or not (d / "checkpoint.json").is_file():
                continue
            if not (d / "WORKFLOW.md").is_file():
                missing_wf.append(d.name)
            if not (d / "MEMORY.md").is_file():
                missing_mem.append(d.name)
    if missing_wf:
        findings.append({"category": "missing_workflow_md", "severity": "medium", "count": len(missing_wf), "channels": missing_wf})
    if missing_mem:
        findings.append({"category": "missing_memory_md", "severity": "info", "count": len(missing_mem), "channels": missing_mem})

    # 3. Remaining unreferenced one-off scripts in scripts/
    scripts_dir = code_root / "scripts"
    ep_re = re.compile(r"(^|[-_])(d00[1-9]|d01[0-2]|preview-v\d+)([-_.]|$)", re.I)
    leftover_ep_scripts = [p.name for p in scripts_dir.iterdir() if p.is_file() and ep_re.search(p.name)] if scripts_dir.is_dir() else []
    if leftover_ep_scripts:
        findings.append({"category": "remaining_episode_scripts", "severity": "info", "count": len(leftover_ep_scripts), "samples": leftover_ep_scripts[:10]})

    return {
        "scanned_at": now_iso(),
        "read_only": True,
        "findings_count": len(findings),
        "findings": findings,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("consolidate")
    c.add_argument("channel")
    c.add_argument("--data-root", type=Path, default=DATA_ROOT)

    r = sub.add_parser("recall")
    r.add_argument("channel")
    r.add_argument("query")
    r.add_argument("--data-root", type=Path, default=DATA_ROOT)

    g = sub.add_parser("gc-scan")
    g.add_argument("--data-root", type=Path, default=DATA_ROOT)
    g.add_argument("--code-root", type=Path, default=CODE_ROOT)

    args = p.parse_args()
    if args.cmd == "consolidate":
        out = consolidate(args.data_root, args.channel)
    elif args.cmd == "recall":
        out = recall_history(args.data_root, args.channel, args.query)
    elif args.cmd == "gc-scan":
        out = gc_scan(args.data_root, args.code_root)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
