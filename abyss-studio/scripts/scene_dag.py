"""Incremental CAS Action-Cached Scene DAG assembler (stream-copy concat via FFmpeg when scenes match)."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT


def canonical_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def action_key(scene: dict, defaults: dict) -> str:
    inputs = sorted(
        [{"path": str(i.get("path") or ""), "sha256": str(i.get("sha256") or "").lower()} for i in scene.get("inputs", [])],
        key=lambda x: x["path"],
    )
    payload = {
        "template": str(scene.get("template") or ""),
        "template_git_sha": str(scene.get("template_git_sha") or defaults.get("template_git_sha") or ""),
        "renderer_ver": str(scene.get("renderer_ver") or defaults.get("renderer_ver") or "1"),
        "fps": int(scene.get("fps") or defaults.get("fps") or 24),
        "resolution": str(scene.get("resolution") or defaults.get("resolution") or "1920x1080"),
        "voice_sha256": str(scene.get("voice_sha256") or "").lower(),
        "props": scene.get("props") or {},
        "inputs": inputs,
    }
    return hashlib.sha256(canonical_json(payload).encode("utf-8")).hexdigest()


def resolve_ffmpeg() -> str:
    explicit = os.environ.get("ABYSS_FFMPEG")
    if explicit and Path(explicit).is_file():
        return explicit
    local = CODE_ROOT / "tools/ffmpeg-nvenc/ffmpeg.exe"
    if local.is_file():
        return str(local)
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError("FFmpeg not found (set ABYSS_FFMPEG or install ffmpeg).")


def assemble(dag_path: Path, out_mp4: Path, cas_root: Path):
    dag = json.loads(dag_path.read_text(encoding="utf-8-sig"))
    blobs_dir = cas_root / "blobs"
    ac_dir = cas_root / "action-cache"
    defaults = {
        "template_git_sha": dag.get("template_git_sha") or "",
        "renderer_ver": dag.get("renderer_ver") or "1",
        "fps": dag.get("fps") or 24,
        "resolution": dag.get("resolution") or "1920x1080",
    }

    clip_paths = []
    hits = 0
    misses = 0

    for scene in dag.get("scenes", []):
        ac_key = action_key(scene, defaults)
        ac_file = ac_dir / ac_key[:2] / f"{ac_key}.json"
        cached_blob = None
        if ac_file.is_file():
            entry = json.loads(ac_file.read_text(encoding="utf-8"))
            sha = entry.get("output_sha256", "")
            cand = blobs_dir / sha[:2] / sha
            if len(sha) == 64 and cand.is_file():
                cached_blob = cand

        if cached_blob is not None:
            hits += 1
            clip_paths.append(cached_blob)
            continue

        misses += 1
        # Expect scene['source_file'] already rendered or render_cmd provided
        src = scene.get("source_file")
        if not src:
            raise ValueError(f"Cache miss for scene {scene.get('id')} and no source_file provided.")
        src_path = Path(src)
        if not src_path.is_absolute():
            src_path = (dag_path.parent / src_path).resolve()
        if not src_path.is_file():
            raise FileNotFoundError(f"Scene output missing: {src_path}")

        sha = sha256_file(src_path)
        blob_dest = blobs_dir / sha[:2] / sha
        blob_dest.parent.mkdir(parents=True, exist_ok=True)
        if not blob_dest.is_file():
            shutil.copy2(src_path, blob_dest)
        ac_file.parent.mkdir(parents=True, exist_ok=True)
        ac_file.write_text(json.dumps({
            "action_key": ac_key,
            "output_sha256": sha,
            "bytes": blob_dest.stat().st_size,
            "duration_s": float(scene.get("duration_s") or 0),
            "codec": "h264",
            "scene_id": str(scene.get("id") or ""),
            "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        clip_paths.append(blob_dest)

    ffmpeg = resolve_ffmpeg()
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        concat_list = Path(tmp) / "clips.ffconcat"
        lines = ["ffconcat version 1.0"]
        for cp in clip_paths:
            escaped = str(cp).replace("\\", "/").replace("'", "'\\''")
            lines.append(f"file '{escaped}'")
        concat_list.write_text("\n".join(lines) + "\n", encoding="utf-8")
        res = subprocess.run(
            [ffmpeg, "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(concat_list), "-c", "copy", "-movflags", "+faststart", str(out_mp4)],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg stream-copy concat failed: {res.stderr.strip()}")

    return {
        "ok": True,
        "output": str(out_mp4),
        "output_sha256": sha256_file(out_mp4),
        "bytes": out_mp4.stat().st_size,
        "total_scenes": len(clip_paths),
        "cache_hits": hits,
        "cache_misses": misses,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("dag", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--cas-root", type=Path, default=DATA_ROOT / "data/cas")
    args = p.parse_args()
    result = assemble(args.dag, args.out, args.cas_root)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
