"""SQLite-WAL durable state store for Abyss OS Multi-PC Fleet (100% Windows native, 0 USD)."""
import argparse
import json
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT
DEFAULT_DB = DATA_ROOT / "data/fleet.sqlite3"
STALE_SECONDS = 45


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    init_schema(conn)
    return conn


def init_schema(conn: sqlite3.Connection):
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS nodes (
        node_id TEXT PRIMARY KEY,
        role TEXT NOT NULL DEFAULT 'worker',
        hostname TEXT NOT NULL DEFAULT '',
        tailscale_ip TEXT NOT NULL DEFAULT '',
        endpoint_url TEXT NOT NULL DEFAULT '',
        git_sha TEXT NOT NULL DEFAULT '',
        app_version TEXT NOT NULL DEFAULT '',
        gpu_json TEXT NOT NULL DEFAULT '{}',
        disk_free_gb REAL,
        active_jobs_json TEXT NOT NULL DEFAULT '[]',
        channels_json TEXT NOT NULL DEFAULT '[]',
        drain_requested INTEGER NOT NULL DEFAULT 0,
        drain_reason TEXT NOT NULL DEFAULT '',
        update_target TEXT NOT NULL DEFAULT '',
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channel_owners (
        channel_slug TEXT PRIMARY KEY,
        channel_name TEXT NOT NULL DEFAULT '',
        owner_node_id TEXT NOT NULL,
        episode TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        checkpoint_status TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS approvals (
        approval_id TEXT PRIMARY KEY,
        channel_slug TEXT NOT NULL,
        episode TEXT NOT NULL,
        gate_kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        preview_url TEXT NOT NULL DEFAULT '',
        bundle_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        requested_by TEXT NOT NULL DEFAULT '',
        decided_by TEXT NOT NULL DEFAULT '',
        decision_note TEXT NOT NULL DEFAULT '',
        telegram_message_id INTEGER,
        created_at TEXT NOT NULL,
        decided_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS bundles (
        bundle_id TEXT PRIMARY KEY,
        channel_slug TEXT NOT NULL,
        episode TEXT NOT NULL,
        kind TEXT NOT NULL,
        node_id TEXT NOT NULL,
        manifest_sha256 TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        review_url TEXT NOT NULL DEFAULT '',
        local_dir TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ready',
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS budgets (
        channel_slug TEXT PRIMARY KEY,
        monthly_limit_cents INTEGER NOT NULL DEFAULT 0,
        spent_cents INTEGER NOT NULL DEFAULT 0,
        muse_limit_jobs INTEGER NOT NULL DEFAULT 60,
        muse_used_jobs INTEGER NOT NULL DEFAULT 0,
        max_qa_retries INTEGER NOT NULL DEFAULT 3,
        paused INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fleet_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        kind TEXT NOT NULL,
        channel_slug TEXT NOT NULL DEFAULT '',
        node_id TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS jobs (
        job_id TEXT PRIMARY KEY,
        channel_slug TEXT NOT NULL,
        episode TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        priority INTEGER NOT NULL DEFAULT 50,
        status TEXT NOT NULL DEFAULT 'queued',
        worker_id TEXT NOT NULL DEFAULT '',
        lease_expires_at TEXT NOT NULL DEFAULT '',
        fencing_token INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        payload_json TEXT NOT NULL DEFAULT '{}',
        result_json TEXT NOT NULL DEFAULT '{}',
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_bundles_channel_ep ON bundles(channel_slug, episode, created_at);
    CREATE INDEX IF NOT EXISTS idx_events_at ON fleet_events(at);
    CREATE INDEX IF NOT EXISTS idx_jobs_status_prio ON jobs(status, priority DESC, created_at ASC);
    """)
    conn.commit()


def log_event(conn, actor, kind, channel_slug="", node_id="", payload=None):
    conn.execute(
        "INSERT INTO fleet_events(at, actor, kind, channel_slug, node_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)",
        (now_iso(), str(actor), str(kind), str(channel_slug or ""), str(node_id or ""), json.dumps(payload or {}, ensure_ascii=False)),
    )


_LAST_CP_SIG = {}


def _checkpoints_signature(data_root: Path):
    channels_dir = data_root / "production/channels"
    if not channels_dir.is_dir():
        return ()
    sig = []
    for cp_file in sorted(channels_dir.glob("*/checkpoint.json")):
        try:
            st = cp_file.stat()
            sig.append((cp_file.parent.name, st.st_mtime_ns, st.st_size))
        except OSError:
            continue
    return tuple(sig)


def sync_checkpoints(conn, data_root: Path, default_node_id: str, force: bool = False):
    key = (str(data_root), default_node_id)
    sig = _checkpoints_signature(data_root)
    if not force and _LAST_CP_SIG.get(key) == sig:
        return {"synced": len(sig), "cached": True}
    channels_dir = data_root / "production/channels"
    if not channels_dir.is_dir():
        _LAST_CP_SIG[key] = ()
        return {"synced": 0}
    count = 0
    ts = now_iso()
    for cp_file in sorted(channels_dir.glob("*/checkpoint.json")):
        try:
            cp = json.loads(cp_file.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        slug = cp.get("slug") or cp_file.parent.name
        name = cp.get("name") or slug
        episode = cp.get("episode") or ""
        title = cp.get("title") or ""
        status = cp.get("status") or ""
        row = conn.execute("SELECT owner_node_id, version FROM channel_owners WHERE channel_slug = ?", (slug,)).fetchone()
        if row is None:
            owner = cp.get("owner_node") or default_node_id
            conn.execute(
                "INSERT INTO channel_owners(channel_slug, channel_name, owner_node_id, episode, title, checkpoint_status, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
                (slug, name, owner, episode, title, status, ts),
            )
        else:
            conn.execute(
                "UPDATE channel_owners SET channel_name=?, episode=?, title=?, checkpoint_status=?, updated_at=? WHERE channel_slug=?",
                (name, episode, title, status, ts, slug),
            )
        conn.execute(
            "INSERT OR IGNORE INTO budgets(channel_slug, monthly_limit_cents, spent_cents, muse_limit_jobs, muse_used_jobs, max_qa_retries, paused, updated_at) VALUES (?, 0, 0, 60, 0, 3, 0, ?)",
            (slug, ts),
        )
        count += 1
    conn.commit()
    _LAST_CP_SIG[key] = sig
    return {"synced": count}


def record_heartbeat(conn, payload):
    node_id = str(payload.get("node_id") or "").strip().lower()
    if not node_id:
        raise ValueError("Missing node_id")
    ts = now_iso()
    role = str(payload.get("role") or "worker").strip().lower()
    hostname = str(payload.get("hostname") or node_id)
    tailscale_ip = str(payload.get("tailscale_ip") or "")
    endpoint_url = str(payload.get("endpoint_url") or "")
    git_sha = str(payload.get("git_sha") or "")
    app_version = str(payload.get("app_version") or "")
    gpu = payload.get("gpu") if isinstance(payload.get("gpu"), dict) else {}
    disk_free = payload.get("disk_free_gb")
    active_jobs = payload.get("active_jobs") if isinstance(payload.get("active_jobs"), list) else []
    channels = payload.get("channels") if isinstance(payload.get("channels"), list) else []

    # Thermal auto-drain guard (>85 C)
    auto_drain = bool(gpu.get("auto_drain")) or (isinstance(gpu.get("temp_c"), (int, float)) and gpu["temp_c"] >= 85)

    existing = conn.execute("SELECT drain_requested, drain_reason, update_target, created_at FROM nodes WHERE node_id = ?", (node_id,)).fetchone()
    if existing is None:
        conn.execute(
            """INSERT INTO nodes(node_id, role, hostname, tailscale_ip, endpoint_url, git_sha, app_version,
               gpu_json, disk_free_gb, active_jobs_json, channels_json, drain_requested, drain_reason, update_target, last_seen_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)""",
            (node_id, role, hostname, tailscale_ip, endpoint_url, git_sha, app_version,
             json.dumps(gpu, ensure_ascii=False), disk_free, json.dumps(active_jobs, ensure_ascii=False),
             json.dumps(channels, ensure_ascii=False), 1 if auto_drain else 0,
             "GPU >= 85C thermal auto-drain" if auto_drain else "", ts, ts),
        )
        log_event(conn, node_id, "node.registered", node_id=node_id, payload={"role": role, "tailscale_ip": tailscale_ip})
        drain_req = 1 if auto_drain else 0
        drain_reason = "GPU >= 85C thermal auto-drain" if auto_drain else ""
        update_target = ""
    else:
        drain_req = int(existing["drain_requested"])
        drain_reason = existing["drain_reason"]
        update_target = existing["update_target"]
        if auto_drain and not drain_req:
            drain_req = 1
            drain_reason = f"GPU {gpu.get('temp_c')}C thermal auto-drain"
            log_event(conn, node_id, "node.thermal_drain", node_id=node_id, payload=gpu)
        elif not auto_drain and drain_reason.endswith("thermal auto-drain"):
            drain_req = 0
            drain_reason = ""
        # Clear pending update_target once node reports matching sha/version (supports v1.5.2 <-> 1.5.2 & sha prefixes)
        norm_target = update_target.strip().lstrip("vV")
        norm_ver = str(app_version or "").strip().lstrip("vV")
        sha_match = bool(git_sha and update_target and (git_sha == update_target or git_sha.startswith(update_target) or update_target.startswith(git_sha)))
        ver_match = bool(norm_ver and norm_target and norm_ver == norm_target)
        if update_target and (sha_match or ver_match):
            log_event(conn, node_id, "node.updated", node_id=node_id, payload={"target": update_target, "git_sha": git_sha, "app_version": app_version})
            update_target = ""
            if drain_reason.startswith("Rolling update"):
                drain_req = 0
                drain_reason = ""
        conn.execute(
            """UPDATE nodes SET role=?, hostname=?, tailscale_ip=?, endpoint_url=?, git_sha=?, app_version=?,
               gpu_json=?, disk_free_gb=?, active_jobs_json=?, channels_json=?, drain_requested=?, drain_reason=?,
               update_target=?, last_seen_at=? WHERE node_id=?""",
            (role, hostname, tailscale_ip, endpoint_url, git_sha, app_version,
             json.dumps(gpu, ensure_ascii=False), disk_free, json.dumps(active_jobs, ensure_ascii=False),
             json.dumps(channels, ensure_ascii=False), drain_req, drain_reason, update_target, ts, node_id),
        )
    conn.commit()
    return {
        "ok": True,
        "node_id": node_id,
        "server_time": ts,
        "directives": {
            "drain": bool(drain_req),
            "drain_reason": drain_reason,
            "update_target": update_target,
        },
    }


def transfer_owner(conn, payload):
    slug = str(payload.get("channel") or "").strip()
    target_node = str(payload.get("owner_node_id") or "").strip().lower()
    expected_version = payload.get("expected_version")
    actor = str(payload.get("actor") or "owner")
    if not slug or not target_node:
        raise ValueError("channel and owner_node_id are required")
    row = conn.execute("SELECT owner_node_id, version FROM channel_owners WHERE channel_slug = ?", (slug,)).fetchone()
    if row is None:
        raise ValueError(f"Unknown channel: {slug}")
    if expected_version is not None and int(row["version"]) != int(expected_version):
        raise PermissionError("Channel ownership version conflict (409). Reload and retry.")
    old_owner = row["owner_node_id"]
    new_version = int(row["version"]) + 1
    ts = now_iso()
    conn.execute(
        "UPDATE channel_owners SET owner_node_id=?, updated_at=?, version=? WHERE channel_slug=?",
        (target_node, ts, new_version, slug),
    )
    log_event(conn, actor, "channel.transfer_owner", channel_slug=slug, node_id=target_node,
              payload={"from": old_owner, "to": target_node, "version": new_version})
    conn.commit()
    return {"ok": True, "channel": slug, "from": old_owner, "owner_node_id": target_node, "version": new_version}


def request_update(conn, payload):
    target = str(payload.get("target") or "").strip()
    node_id = str(payload.get("node_id") or "").strip().lower()
    actor = str(payload.get("actor") or "owner")
    if not target:
        raise ValueError("Missing update target (git sha or tag)")
    reason = f"Rolling update to {target}"
    if node_id:
        cur = conn.execute("UPDATE nodes SET update_target=?, drain_requested=1, drain_reason=? WHERE node_id=?", (target, reason, node_id))
        if cur.rowcount == 0:
            raise ValueError(f"Unknown node: {node_id}")
        affected = [node_id]
    else:
        rows = conn.execute("SELECT node_id FROM nodes").fetchall()
        conn.execute("UPDATE nodes SET update_target=?, drain_requested=1, drain_reason=?", (target, reason))
        affected = [r["node_id"] for r in rows]
    log_event(conn, actor, "fleet.request_update", node_id=node_id or "*", payload={"target": target, "nodes": affected})
    conn.commit()
    return {"ok": True, "target": target, "nodes": affected}


def set_drain(conn, payload):
    node_id = str(payload.get("node_id") or "").strip().lower()
    drain = 1 if payload.get("drain", True) else 0
    reason = str(payload.get("reason") or ("Manual drain" if drain else ""))
    actor = str(payload.get("actor") or "owner")
    keep_target = bool(payload.get("keep_update_target"))
    if drain == 0 and not keep_target:
        cur = conn.execute(
            "UPDATE nodes SET drain_requested=?, drain_reason=?, update_target='' WHERE node_id=?",
            (drain, reason, node_id),
        )
    else:
        cur = conn.execute(
            "UPDATE nodes SET drain_requested=?, drain_reason=? WHERE node_id=?",
            (drain, reason, node_id),
        )
    if cur.rowcount == 0:
        raise ValueError(f"Unknown node: {node_id}")
    log_event(conn, actor, "node.drain" if drain else "node.undrain", node_id=node_id,
              payload={"reason": reason, "cleared_update_target": (drain == 0 and not keep_target)})
    conn.commit()
    return {"ok": True, "node_id": node_id, "drain": bool(drain), "reason": reason, "cleared_update_target": (drain == 0 and not keep_target)}


def create_approval(conn, payload):
    approval_id = str(payload.get("approval_id") or uuid.uuid4())
    channel = str(payload.get("channel") or "").strip()
    episode = str(payload.get("episode") or "").strip()
    gate_kind = str(payload.get("gate_kind") or "master").strip()
    title = str(payload.get("title") or "").strip()
    if not channel or not episode or not title:
        raise ValueError("channel, episode, and title are required")
    if gate_kind not in ("brief_hook", "master", "pickup", "delete_mp4", "budget_unlock"):
        raise ValueError(f"Invalid gate_kind: {gate_kind}")
    ts = now_iso()
    conn.execute(
        """INSERT INTO approvals(approval_id, channel_slug, episode, gate_kind, title, summary, preview_url, bundle_id, status, requested_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)""",
        (approval_id, channel, episode, gate_kind, title, str(payload.get("summary") or ""),
         str(payload.get("preview_url") or ""), str(payload.get("bundle_id") or ""),
         str(payload.get("requested_by") or "system"), ts),
    )
    log_event(conn, payload.get("requested_by") or "system", "approval.created", channel_slug=channel,
              payload={"approval_id": approval_id, "episode": episode, "gate_kind": gate_kind})
    conn.commit()
    return {"ok": True, "approval_id": approval_id, "status": "pending", "created_at": ts}


def decide_approval(conn, payload):
    approval_id = str(payload.get("approval_id") or "").strip()
    decision = str(payload.get("decision") or "").strip()
    decided_by = str(payload.get("decided_by") or "owner")
    note = str(payload.get("note") or "")
    if decision not in ("approved", "rejected", "revised"):
        raise ValueError("decision must be approved, rejected, or revised")
    row = conn.execute("SELECT channel_slug, episode, gate_kind, status FROM approvals WHERE approval_id = ?", (approval_id,)).fetchone()
    if row is None:
        raise ValueError(f"Unknown approval_id: {approval_id}")
    if row["status"] != "pending":
        raise PermissionError(f"Approval already decided ({row['status']})")
    ts = now_iso()
    conn.execute(
        "UPDATE approvals SET status=?, decided_by=?, decision_note=?, decided_at=? WHERE approval_id=?",
        (decision, decided_by, note, ts, approval_id),
    )
    log_event(conn, decided_by, f"approval.{decision}", channel_slug=row["channel_slug"],
              payload={"approval_id": approval_id, "episode": row["episode"], "gate_kind": row["gate_kind"], "note": note})
    conn.commit()
    return {"ok": True, "approval_id": approval_id, "status": decision, "decided_at": ts}


def register_bundle(conn, payload):
    channel = str(payload.get("channel") or "").strip()
    episode = str(payload.get("episode") or "").strip()
    kind = str(payload.get("kind") or "full-review").strip()
    node_id = str(payload.get("node_id") or "").strip().lower()
    manifest_sha = str(payload.get("manifest_sha256") or "").strip()
    manifest = payload.get("manifest") or {}
    if not channel or not episode or not manifest_sha:
        raise ValueError("channel, episode, and manifest_sha256 are required")
    bundle_id = str(payload.get("bundle_id") or f"{channel}-{episode}-{manifest_sha[:12]}")
    ts = now_iso()
    conn.execute(
        """INSERT OR REPLACE INTO bundles(bundle_id, channel_slug, episode, kind, node_id, manifest_sha256, manifest_json, review_url, local_dir, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (bundle_id, channel, episode, kind, node_id, manifest_sha, json.dumps(manifest, ensure_ascii=False),
         str(payload.get("review_url") or ""), str(payload.get("local_dir") or ""), str(payload.get("status") or "ready"), ts),
    )
    log_event(conn, node_id or "hub", "bundle.registered", channel_slug=channel, node_id=node_id,
              payload={"bundle_id": bundle_id, "episode": episode, "kind": kind, "manifest_sha256": manifest_sha})
    conn.commit()
    return {"ok": True, "bundle_id": bundle_id, "manifest_sha256": manifest_sha}


def get_bundle(conn, payload):
    bundle_id = str(payload.get("bundle_id") or "").strip()
    row = conn.execute("SELECT * FROM bundles WHERE bundle_id = ?", (bundle_id,)).fetchone()
    if row is None:
        return None
    doc = dict(row)
    doc["manifest"] = json.loads(doc.pop("manifest_json"))
    return doc


def snapshot(conn, data_root: Path, default_node_id: str):
    sync_checkpoints(conn, data_root, default_node_id)
    now_ts = datetime.now(timezone.utc)
    nodes = []
    for r in conn.execute("SELECT * FROM nodes ORDER BY node_id").fetchall():
        d = dict(r)
        d["gpu"] = json.loads(d.pop("gpu_json") or "{}")
        d["active_jobs"] = json.loads(d.pop("active_jobs_json") or "[]")
        d["channels"] = json.loads(d.pop("channels_json") or "[]")
        d["drain_requested"] = bool(d["drain_requested"])
        try:
            age = (now_ts - datetime.fromisoformat(d["last_seen_at"])).total_seconds()
        except Exception:
            age = 999999
        d["age_seconds"] = round(age, 1)
        d["online"] = age <= STALE_SECONDS
        nodes.append(d)

    owners = [dict(r) for r in conn.execute("SELECT * FROM channel_owners ORDER BY channel_slug").fetchall()]
    approvals = [dict(r) for r in conn.execute("SELECT * FROM approvals ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 50").fetchall()]
    bundles = []
    for r in conn.execute("SELECT * FROM bundles ORDER BY created_at DESC LIMIT 50").fetchall():
        b = dict(r)
        b["manifest"] = json.loads(b.pop("manifest_json") or "{}")
        bundles.append(b)
    budgets = []
    for r in conn.execute("SELECT * FROM budgets ORDER BY channel_slug").fetchall():
        bg = dict(r)
        bg["paused"] = bool(bg["paused"])
        budgets.append(bg)
    events = []
    for r in conn.execute("SELECT * FROM fleet_events ORDER BY id DESC LIMIT 40").fetchall():
        e = dict(r)
        e["payload"] = json.loads(e.pop("payload_json") or "{}")
        events.append(e)
    return {
        "at": now_iso(),
        "nodes": nodes,
        "channel_owners": owners,
        "approvals": approvals,
        "bundles": bundles,
        "budgets": budgets,
        "events": events,
    }


def _parse_job_row(r):
    d = dict(r)
    d["capabilities"] = json.loads(d.pop("capabilities_json") or "[]")
    d["payload"] = json.loads(d.pop("payload_json") or "{}")
    d["result"] = json.loads(d.pop("result_json") or "{}")
    return d


def _reclaim_expired_leases(conn, now_str: str):
    expired = conn.execute(
        "SELECT job_id, channel_slug, worker_id, attempt, max_attempts FROM jobs WHERE status='leased' AND lease_expires_at != '' AND lease_expires_at < ?",
        (now_str,),
    ).fetchall()
    for row in expired:
        next_status = "failed" if int(row["attempt"]) >= int(row["max_attempts"]) else "queued"
        err_msg = "Lease expired (max attempts reached)" if next_status == "failed" else ""
        conn.execute(
            "UPDATE jobs SET status=?, worker_id='', lease_expires_at='', error=?, updated_at=? WHERE job_id=?",
            (next_status, err_msg, now_str, row["job_id"]),
        )
        log_event(conn, "hub", "job.lease_reclaimed", channel_slug=row["channel_slug"], node_id=row["worker_id"],
                  payload={"job_id": row["job_id"], "next_status": next_status})


def enqueue_job(conn, payload):
    channel = str(payload.get("channel") or "").strip()
    kind = str(payload.get("kind") or "").strip()
    if not channel or not kind:
        raise ValueError("channel and kind are required")
    job_id = str(payload.get("job_id") or f"job-{uuid.uuid4().hex[:12]}")
    episode = str(payload.get("episode") or "").strip()
    caps = payload.get("capabilities") if isinstance(payload.get("capabilities"), list) else []
    priority = max(1, min(100, int(payload.get("priority", 50))))
    max_attempts = max(1, min(5, int(payload.get("max_attempts", 3))))
    body = payload.get("payload") if isinstance(payload.get("payload"), dict) else {}
    ts = now_iso()
    conn.execute(
        """INSERT INTO jobs(job_id, channel_slug, episode, kind, capabilities_json, priority, status, max_attempts, payload_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)""",
        (job_id, channel, episode, kind, json.dumps(caps, ensure_ascii=False), priority, max_attempts,
         json.dumps(body, ensure_ascii=False), ts, ts),
    )
    log_event(conn, payload.get("actor") or "hub", "job.enqueued", channel_slug=channel,
              payload={"job_id": job_id, "episode": episode, "kind": kind, "priority": priority})
    conn.commit()
    return {"ok": True, "job": _parse_job_row(conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone())}


def claim_job(conn, payload):
    worker_id = str(payload.get("worker_id") or "").strip().lower()
    if not worker_id:
        raise ValueError("worker_id is required")
    worker_caps = {str(c).strip().lower() for c in (payload.get("capabilities") or []) if str(c).strip()}
    lease_sec = max(5, min(600, int(payload.get("lease_seconds", 45))))
    now_dt = datetime.now(timezone.utc)
    now_str = now_dt.isoformat(timespec="seconds")
    exp_str = (now_dt + timedelta(seconds=lease_sec)).isoformat(timespec="seconds")

    conn.execute("BEGIN IMMEDIATE")
    try:
        _reclaim_expired_leases(conn, now_str)
        rows = conn.execute(
            "SELECT * FROM jobs WHERE status='queued' ORDER BY priority DESC, created_at ASC LIMIT 40"
        ).fetchall()
        chosen = None
        for r in rows:
            req_caps = {str(c).strip().lower() for c in json.loads(r["capabilities_json"] or "[]")}
            if req_caps.issubset(worker_caps):
                chosen = r
                break
        if chosen is None:
            conn.commit()
            return {"ok": True, "claimed": False, "job": None}
        next_token = int(chosen["fencing_token"]) + 1
        next_attempt = int(chosen["attempt"]) + 1
        conn.execute(
            """UPDATE jobs SET status='leased', worker_id=?, lease_expires_at=?, fencing_token=?, attempt=?, updated_at=?
               WHERE job_id=? AND status='queued'""",
            (worker_id, exp_str, next_token, next_attempt, now_str, chosen["job_id"]),
        )
        log_event(conn, worker_id, "job.claimed", channel_slug=chosen["channel_slug"], node_id=worker_id,
                  payload={"job_id": chosen["job_id"], "fencing_token": next_token, "attempt": next_attempt})
        conn.commit()
        updated = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (chosen["job_id"],)).fetchone()
        return {"ok": True, "claimed": True, "job": _parse_job_row(updated)}
    except Exception:
        conn.rollback()
        raise


def renew_lease(conn, payload):
    job_id = str(payload.get("job_id") or "").strip()
    worker_id = str(payload.get("worker_id") or "").strip().lower()
    token = int(payload.get("fencing_token", -1))
    lease_sec = max(5, min(600, int(payload.get("lease_seconds", 45))))
    now_dt = datetime.now(timezone.utc)
    now_str = now_dt.isoformat(timespec="seconds")
    exp_str = (now_dt + timedelta(seconds=lease_sec)).isoformat(timespec="seconds")
    row = conn.execute("SELECT status, worker_id, fencing_token FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
    if row is None:
        raise ValueError(f"Unknown job_id: {job_id}")
    if row["status"] != "leased" or row["worker_id"] != worker_id or int(row["fencing_token"]) != token:
        raise PermissionError("Stale fencing_token or lease lost (409).")
    conn.execute("UPDATE jobs SET lease_expires_at=?, updated_at=? WHERE job_id=?", (exp_str, now_str, job_id))
    conn.commit()
    return {"ok": True, "job_id": job_id, "lease_expires_at": exp_str, "fencing_token": token}


def complete_job(conn, payload):
    job_id = str(payload.get("job_id") or "").strip()
    worker_id = str(payload.get("worker_id") or "").strip().lower()
    token = int(payload.get("fencing_token", -1))
    status = str(payload.get("status") or "completed").strip()
    if status not in ("completed", "failed"):
        raise ValueError("status must be completed or failed")
    row = conn.execute("SELECT channel_slug, status, worker_id, fencing_token FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
    if row is None:
        raise ValueError(f"Unknown job_id: {job_id}")
    if row["status"] != "leased" or row["worker_id"] != worker_id or int(row["fencing_token"]) != token:
        raise PermissionError("Stale fencing_token rejected (409): lease already reclaimed by another PC.")
    ts = now_iso()
    result = payload.get("result") if isinstance(payload.get("result"), dict) else {}
    error = str(payload.get("error") or "")
    conn.execute(
        "UPDATE jobs SET status=?, result_json=?, error=?, lease_expires_at='', updated_at=? WHERE job_id=?",
        (status, json.dumps(result, ensure_ascii=False), error, ts, job_id),
    )
    log_event(conn, worker_id, f"job.{status}", channel_slug=row["channel_slug"], node_id=worker_id,
              payload={"job_id": job_id, "fencing_token": token})
    conn.commit()
    return {"ok": True, "job_id": job_id, "status": status, "fencing_token": token}


def list_jobs(conn, payload=None):
    now_str = now_iso()
    _reclaim_expired_leases(conn, now_str)
    conn.commit()
    limit = max(1, min(100, int((payload or {}).get("limit", 40))))
    rows = conn.execute(
        "SELECT * FROM jobs ORDER BY CASE status WHEN 'leased' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, priority DESC, updated_at DESC LIMIT ?",
        (limit,),
    ).fetchall()
    return {"jobs": [_parse_job_row(r) for r in rows]}


def dispatch_action(conn, action: str, payload: dict, data_root: Path, default_node: str):
    if action == "snapshot":
        return snapshot(conn, data_root, default_node)
    if action == "heartbeat":
        return record_heartbeat(conn, payload)
    if action == "sync-checkpoints":
        return sync_checkpoints(conn, data_root, default_node, force=True)
    if action == "transfer-owner":
        return transfer_owner(conn, payload)
    if action == "request-update":
        return request_update(conn, payload)
    if action == "set-drain":
        return set_drain(conn, payload)
    if action == "create-approval":
        return create_approval(conn, payload)
    if action == "decide-approval":
        return decide_approval(conn, payload)
    if action == "register-bundle":
        return register_bundle(conn, payload)
    if action == "get-bundle":
        return get_bundle(conn, payload)
    if action == "enqueue-job":
        return enqueue_job(conn, payload)
    if action == "claim-job":
        return claim_job(conn, payload)
    if action == "renew-lease":
        return renew_lease(conn, payload)
    if action == "complete-job":
        return complete_job(conn, payload)
    if action == "list-jobs":
        return list_jobs(conn, payload)
    raise ValueError(f"Unknown action: {action}")


def run_stdio_server(conn, data_root: Path, default_node: str):
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            action = req.get("action")
            payload = req.get("payload") or {}
            if action == "ping":
                resp = {"id": req_id, "ok": True, "result": {"pong": True}}
            elif action == "close":
                sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": {"closed": True}}) + "\n")
                sys.stdout.flush()
                break
            else:
                result = dispatch_action(conn, action, payload, data_root, default_node)
                resp = {"id": req_id, "ok": True, "result": result}
        except PermissionError as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc), "status": 409}
        except ValueError as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc), "status": 400}
        except Exception as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc), "status": 500}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", choices=[
        "snapshot", "heartbeat", "sync-checkpoints", "transfer-owner",
        "request-update", "set-drain", "create-approval", "decide-approval",
        "register-bundle", "get-bundle", "enqueue-job", "claim-job",
        "renew-lease", "complete-job", "list-jobs", "stdio",
    ])
    parser.add_argument("--stdio", action="store_true", help="Run as persistent NDJSON stdio server")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--data-root", type=Path, default=DATA_ROOT)
    parser.add_argument("--default-node", default=os.environ.get("ABYSS_NODE_ID") or "hub")
    args = parser.parse_args()

    conn = connect(args.db)
    try:
        if args.stdio or args.action == "stdio":
            run_stdio_server(conn, args.data_root, args.default_node)
            return
        if not args.action:
            raise ValueError("Missing action")
        raw = sys.stdin.read().strip() if not sys.stdin.isatty() else ""
        payload = json.loads(raw) if raw else {}
        out = dispatch_action(conn, args.action, payload, args.data_root, args.default_node)
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    except PermissionError as exc:
        sys.stderr.write(json.dumps({"error": str(exc), "status": 409}, ensure_ascii=False) + "\n")
        sys.exit(2)
    except ValueError as exc:
        sys.stderr.write(json.dumps({"error": str(exc), "status": 400}, ensure_ascii=False) + "\n")
        sys.exit(1)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
