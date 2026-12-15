"""Universal SHA-256 verified bundle handoff across ALL Abyss channels over Hub CAS API (replaces manual ZIP copying)."""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ALLOWED_EXTS = {
    ".mp4", ".png", ".jpg", ".jpeg", ".webp", ".srt", ".vtt", ".ass", ".lrc",
    ".txt", ".md", ".json", ".html", ".wav", ".flac",
}
CHANNEL_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
EPISODE_RE = re.compile(r"^[A-Z0-9_-]{2,32}$")
FASTCDC_THRESHOLD = int(os.environ.get("ABYSS_FASTCDC_THRESHOLD", str(512 * 1024)))

# Deterministic 256-entry Gear hash table for FastCDC content-defined chunking (0-dependency, Windows native)
_GEAR_TABLE = [
    int.from_bytes(hashlib.sha256(f"abyss-fastcdc-{i}".encode()).digest()[:8], "little")
    for i in range(256)
]


def fastcdc_split_bytes(data: bytes, min_size: int = 65536, avg_size: int = 262144, max_size: int = 1048576) -> list[tuple[int, int]]:
    """Return list of (start, end) byte offsets using Gear-hash FastCDC (content-defined boundaries)."""
    n = len(data)
    if n <= min_size:
        return [(0, n)] if n > 0 else []
    bits = max(12, avg_size.bit_length() - 1)
    mask_s = (1 << (bits + 1)) - 1
    mask_l = (1 << (bits - 1)) - 1
    mask64 = (1 << 64) - 1
    gear = _GEAR_TABLE
    mv = memoryview(data)
    spans = []
    pos = 0
    while pos < n:
        remaining = n - pos
        if remaining <= min_size:
            spans.append((pos, n))
            break
        limit = min(n, pos + max_size)
        normal = min(limit, pos + avg_size)
        i = pos + min_size
        fp = 0
        cut = limit
        while i < normal:
            fp = ((fp << 1) + gear[mv[i]]) & mask64
            if (fp & mask_s) == 0:
                cut = i + 1
                break
            i += 1
        if cut == limit:
            while i < limit:
                fp = ((fp << 1) + gear[mv[i]]) & mask64
                if (fp & mask_l) == 0:
                    cut = i + 1
                    break
                i += 1
        spans.append((pos, cut))
        pos = cut
    return spans


def chunk_file_fastcdc(path: Path, threshold: int = FASTCDC_THRESHOLD) -> tuple[str, int, list[dict] | None]:
    raw = path.read_bytes()
    total_sha = hashlib.sha256(raw).hexdigest()
    size = len(raw)
    if size < threshold:
        return total_sha, size, None
    spans = fastcdc_split_bytes(raw)
    if len(spans) <= 1:
        return total_sha, size, None
    chunks = []
    for start, end in spans:
        part = raw[start:end]
        chunks.append({"sha256": hashlib.sha256(part).hexdigest(), "bytes": end - start, "offset": start})
    return total_sha, size, chunks


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_rel(name: str) -> bool:
    p = PurePosixPath(name)
    return bool(
        re.fullmatch(r"[\w./ -]+", name)
        and p.parts
        and not p.is_absolute()
        and p.as_posix() == name
        and ".." not in p.parts
        and all(not Path(part).is_reserved() and not part.endswith((".", " ")) for part in p.parts)
    )


def build_manifest(channel: str, episode: str, folder: Path, kind: str, node_id: str) -> tuple[dict, str]:
    if not CHANNEL_RE.fullmatch(channel):
        raise ValueError(f"Invalid channel slug: {channel}")
    if not EPISODE_RE.fullmatch(episode):
        raise ValueError(f"Invalid episode code: {episode}")
    if kind not in ("sample-review", "full-review", "posting-package"):
        raise ValueError(f"Invalid bundle kind: {kind}")
    base = folder.resolve()
    if not base.is_dir():
        raise ValueError(f"Bundle folder not found: {base}")

    files = []
    videos = []
    for p in sorted(base.rglob("*")):
        if not p.is_file():
            continue
        if p.name == "bundle-manifest.json":
            continue
        if p.suffix.lower() not in ALLOWED_EXTS:
            continue
        rel = p.relative_to(base).as_posix()
        if not safe_rel(rel):
            raise ValueError(f"Unsafe relative path in bundle: {rel}")
        digest, fsize, chunks = chunk_file_fastcdc(p)
        entry = {"path": rel, "bytes": fsize, "sha256": digest}
        if chunks:
            entry["chunks"] = [{"sha256": c["sha256"], "bytes": c["bytes"]} for c in chunks]
        files.append(entry)
        if p.suffix.lower() == ".mp4":
            videos.append(rel)

    if not files:
        raise ValueError("No eligible media/metadata files found in folder.")

    manifest = {
        "format": 2,
        "kind": kind,
        "channel": channel,
        "episode": episode,
        "node_id": node_id,
        "video": videos[0] if len(videos) == 1 else (videos[0] if videos else None),
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "files": files,
    }
    canonical = json.dumps(manifest, sort_keys=True, ensure_ascii=False).encode("utf-8")
    manifest_sha = hashlib.sha256(canonical).hexdigest()
    return manifest, manifest_sha


def verify_folder(folder: Path) -> dict:
    base = folder.resolve()
    mf_path = base / "bundle-manifest.json"
    if not mf_path.is_file():
        raise ValueError(f"Missing bundle-manifest.json in {base}")
    manifest = json.loads(mf_path.read_text(encoding="utf-8-sig"))
    if manifest.get("format") != 2 or not isinstance(manifest.get("files"), list):
        raise ValueError("Unsupported bundle manifest format.")
    for entry in manifest["files"]:
        rel = entry["path"]
        if not safe_rel(rel):
            raise ValueError(f"Unsafe path in manifest: {rel}")
        target = (base / rel).resolve()
        if not target.is_file() or base not in target.parents:
            raise ValueError(f"Missing file: {rel}")
        if target.stat().st_size != entry["bytes"]:
            raise ValueError(f"Size mismatch for {rel}")
        if sha256_file(target) != entry["sha256"]:
            raise ValueError(f"SHA-256 mismatch for {rel}")
    return {"ok": True, "channel": manifest["channel"], "episode": manifest["episode"], "files": len(manifest["files"])}


def http_request(url: str, method="GET", headers=None, data=None, timeout=60):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def query_missing_shas(hub_base: str, auth: dict, shas: list[str]) -> set[str]:
    unique = sorted(set(shas))
    if not unique:
        return set()
    status, body = http_request(
        f"{hub_base}/api/cas/has-batch",
        method="POST",
        headers={**auth, "Content-Type": "application/json"},
        data=json.dumps({"shas": unique}).encode("utf-8"),
        timeout=30,
    )
    if status == 200:
        doc = json.loads(body.decode("utf-8"))
        return set(doc.get("missing") or [])
    # Backwards-compatible fallback for older hubs without /api/cas/has-batch
    missing = set()
    for sha in unique:
        s, _ = http_request(f"{hub_base}/api/cas/{sha}", method="HEAD", headers=auth, timeout=15)
        if s != 200:
            missing.add(sha)
    return missing


def push_bundle(channel: str, episode: str, folder: Path, kind: str, hub: str, token: str, node_id: str, review_url: str = "") -> dict:
    hub_base = hub.rstrip("/")
    auth = {"Authorization": f"Bearer {token}"}
    manifest, manifest_sha = build_manifest(channel, episode, folder, kind, node_id)
    base = folder.resolve()

    # Build upload plan (FastCDC chunks for large files, whole blob for small files)
    all_shas = []
    for entry in manifest["files"]:
        if entry.get("chunks"):
            all_shas.extend(c["sha256"] for c in entry["chunks"])
        else:
            all_shas.append(entry["sha256"])

    missing_shas = query_missing_shas(hub_base, auth, all_shas)
    uploaded_shas = set()
    uploaded = 0
    deduped = 0
    uploaded_bytes = 0
    deduped_bytes = 0
    fastcdc_files = 0

    for entry in manifest["files"]:
        fp = base / entry["path"]
        chunks = entry.get("chunks")
        if chunks:
            fastcdc_files += 1
            raw = fp.read_bytes()
            offset = 0
            for c in chunks:
                c_sha = c["sha256"]
                c_len = int(c["bytes"])
                part = raw[offset:offset + c_len]
                offset += c_len
                if c_sha not in missing_shas or c_sha in uploaded_shas:
                    deduped += 1
                    deduped_bytes += c_len
                    continue
                put_status, put_body = http_request(
                    f"{hub_base}/api/cas/{c_sha}",
                    method="PUT",
                    headers={**auth, "Content-Type": "application/octet-stream"},
                    data=part,
                    timeout=120,
                )
                if put_status not in (200, 201):
                    raise RuntimeError(f"CAS chunk upload failed for {entry['path']} ({put_status}): {put_body.decode('utf-8', 'replace')}")
                uploaded_shas.add(c_sha)
                uploaded += 1
                uploaded_bytes += c_len
        else:
            sha = entry["sha256"]
            size = int(entry["bytes"])
            if sha not in missing_shas or sha in uploaded_shas:
                deduped += 1
                deduped_bytes += size
                continue
            blob = fp.read_bytes()
            put_status, put_body = http_request(
                f"{hub_base}/api/cas/{sha}",
                method="PUT",
                headers={**auth, "Content-Type": "application/octet-stream"},
                data=blob,
                timeout=120,
            )
            if put_status not in (200, 201):
                raise RuntimeError(f"CAS upload failed for {entry['path']} ({put_status}): {put_body.decode('utf-8', 'replace')}")
            uploaded_shas.add(sha)
            uploaded += 1
            uploaded_bytes += size

    total_bytes = uploaded_bytes + deduped_bytes
    saved_pct = round((deduped_bytes / total_bytes) * 100, 1) if total_bytes > 0 else 0.0

    reg_payload = json.dumps({
        "channel": channel,
        "episode": episode,
        "kind": kind,
        "node_id": node_id,
        "manifest_sha256": manifest_sha,
        "manifest": manifest,
        "review_url": review_url,
        "local_dir": str(base),
    }, ensure_ascii=False).encode("utf-8")
    reg_status, reg_body = http_request(
        f"{hub_base}/api/fleet/bundles",
        method="POST",
        headers={**auth, "Content-Type": "application/json"},
        data=reg_payload,
        timeout=30,
    )
    if reg_status not in (200, 201):
        raise RuntimeError(f"Bundle registration failed ({reg_status}): {reg_body.decode('utf-8', 'replace')}")
    reg = json.loads(reg_body.decode("utf-8"))
    return {
        "ok": True,
        "bundle_id": reg["bundle_id"],
        "manifest_sha256": manifest_sha,
        "uploaded": uploaded,
        "deduplicated": deduped,
        "uploaded_bytes": uploaded_bytes,
        "deduplicated_bytes": deduped_bytes,
        "bandwidth_saved_pct": saved_pct,
        "fastcdc_files": fastcdc_files,
        "total_files": len(manifest["files"]),
    }


def pull_bundle(bundle_id: str, dest: Path, hub: str, token: str) -> dict:
    hub_base = hub.rstrip("/")
    auth = {"Authorization": f"Bearer {token}"}
    status, body = http_request(f"{hub_base}/api/fleet/bundles/{bundle_id}", method="GET", headers=auth, timeout=30)
    if status != 200:
        raise RuntimeError(f"Could not fetch bundle {bundle_id} ({status}): {body.decode('utf-8', 'replace')}")
    record = json.loads(body.decode("utf-8"))
    manifest = record["manifest"]
    dest_dir = dest.resolve()
    dest_dir.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=dest_dir.parent) as tmp:
        stage = Path(tmp) / "stage"
        stage.mkdir()
        for entry in manifest["files"]:
            rel = entry["path"]
            if not safe_rel(rel):
                raise ValueError(f"Unsafe path in remote manifest: {rel}")
            out_file = stage / rel
            out_file.parent.mkdir(parents=True, exist_ok=True)
            chunks = entry.get("chunks")
            if chunks:
                hasher = hashlib.sha256()
                written = 0
                with out_file.open("wb") as fh:
                    for c in chunks:
                        c_sha = c["sha256"]
                        c_len = int(c["bytes"])
                        b_status, blob = http_request(f"{hub_base}/api/cas/{c_sha}", method="GET", headers=auth, timeout=180)
                        if b_status != 200:
                            raise RuntimeError(f"Missing CAS chunk {c_sha} for {rel} ({b_status})")
                        if len(blob) != c_len or hashlib.sha256(blob).hexdigest() != c_sha:
                            raise ValueError(f"Downloaded CAS chunk failed SHA-256 verification: {rel}")
                        fh.write(blob)
                        hasher.update(blob)
                        written += len(blob)
                if written != entry["bytes"] or hasher.hexdigest() != entry["sha256"]:
                    raise ValueError(f"Reassembled FastCDC file failed whole-file SHA-256 verification: {rel}")
            else:
                sha = entry["sha256"]
                b_status, blob = http_request(f"{hub_base}/api/cas/{sha}", method="GET", headers=auth, timeout=180)
                if b_status != 200:
                    raise RuntimeError(f"Missing CAS blob {sha} for {rel} ({b_status})")
                if len(blob) != entry["bytes"] or hashlib.sha256(blob).hexdigest() != sha:
                    raise ValueError(f"Downloaded CAS blob failed SHA-256 verification: {rel}")
                out_file.write_bytes(blob)
        (stage / "bundle-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if dest_dir.exists():
            shutil.rmtree(dest_dir)
        shutil.move(str(stage), str(dest_dir))

    return {
        "ok": True,
        "bundle_id": bundle_id,
        "channel": manifest["channel"],
        "episode": manifest["episode"],
        "destination": str(dest_dir),
        "files": len(manifest["files"]),
    }


def resolve_token(explicit: str) -> str:
    if explicit:
        return explicit.strip()
    if os.environ.get("ABYSS_FLEET_TOKEN"):
        return os.environ["ABYSS_FLEET_TOKEN"].strip()
    token_file = Path(os.environ.get("ABYSS_FLEET_TOKEN_FILE") or (Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "AbyssStudio/Fleet/node-token.json"))
    if token_file.is_file():
        return json.loads(token_file.read_text(encoding="utf-8"))["token"]
    raise ValueError("Missing Fleet Bearer token (--token, ABYSS_FLEET_TOKEN, or node-token.json)")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    pk = sub.add_parser("pack")
    pk.add_argument("channel")
    pk.add_argument("episode")
    pk.add_argument("folder", type=Path)
    pk.add_argument("--kind", default="full-review", choices=("sample-review", "full-review", "posting-package"))
    pk.add_argument("--node-id", default=os.environ.get("ABYSS_NODE_ID") or "local")

    vf = sub.add_parser("verify")
    vf.add_argument("folder", type=Path)

    ps = sub.add_parser("push")
    ps.add_argument("channel")
    ps.add_argument("episode")
    ps.add_argument("folder", type=Path)
    ps.add_argument("--kind", default="full-review", choices=("sample-review", "full-review", "posting-package"))
    ps.add_argument("--hub", default=os.environ.get("ABYSS_HUB_URL") or "http://127.0.0.1:4320")
    ps.add_argument("--token", default="")
    ps.add_argument("--node-id", default=os.environ.get("ABYSS_NODE_ID") or "local")
    ps.add_argument("--review-url", default="")

    pl = sub.add_parser("pull")
    pl.add_argument("bundle_id")
    pl.add_argument("dest", type=Path)
    pl.add_argument("--hub", default=os.environ.get("ABYSS_HUB_URL") or "http://127.0.0.1:4320")
    pl.add_argument("--token", default="")

    args = p.parse_args()
    if args.cmd == "pack":
        manifest, digest = build_manifest(args.channel, args.episode, args.folder, args.kind, args.node_id)
        (args.folder.resolve() / "bundle-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({"ok": True, "manifest_sha256": digest, "files": len(manifest["files"])}, ensure_ascii=False))
    elif args.cmd == "verify":
        print(json.dumps(verify_folder(args.folder), ensure_ascii=False))
    elif args.cmd == "push":
        out = push_bundle(args.channel, args.episode, args.folder, args.kind, args.hub, resolve_token(args.token), args.node_id, args.review_url)
        print(json.dumps(out, ensure_ascii=False))
    elif args.cmd == "pull":
        out = pull_bundle(args.bundle_id, args.dest, args.hub, resolve_token(args.token))
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
