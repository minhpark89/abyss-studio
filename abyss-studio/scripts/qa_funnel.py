"""3-Tier Local Multimodal QA Funnel for Abyss Studio (0 USD external APIs; paid VLM adapters OFF by default)."""
import argparse
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

import cv2
import numpy as np

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT


def run_cmd(cmd, env, timeout=30):
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, env=env)
    return res.returncode, (res.stdout or "").strip(), (res.stderr or "").strip()


def probe_local_ollama_vlm():
    url = os.environ.get("ABYSS_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/") + "/api/tags"
    try:
        with urllib.request.urlopen(url, timeout=1.2) as resp:
            if resp.status != 200:
                return {"available": False, "model": None}
            models = json.loads(resp.read().decode("utf-8")).get("models", [])
            for m in models:
                name = str(m.get("name") or "")
                if "vl" in name.lower() or "vision" in name.lower():
                    return {"available": True, "model": name}
            return {"available": False, "model": None}
    except Exception:
        return {"available": False, "model": None}


def analyze_video_frames(video_path: Path, timestamps: list[float], check_full_bleed: bool):
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return {"ok": False, "error": f"Cannot open video: {video_path}"}, [
            {"tier": "tier0_deterministic", "code": "video_unreadable", "timestamp_s": 0.0, "message": "Không mở được tệp MP4 bằng OpenCV."}
        ]
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        duration_s = (frame_count / fps) if fps > 0 else 0.0

        defects = []
        if fps <= 0 or frame_count <= 0 or width <= 0 or height <= 0:
            defects.append({
                "tier": "tier0_deterministic",
                "code": "invalid_stream_metadata",
                "timestamp_s": 0.0,
                "message": f"Thông số video không hợp lệ (fps={fps}, frames={frame_count}, {width}x{height}).",
            })
            return {"ok": False, "fps": fps, "frames": frame_count, "width": width, "height": height, "duration_s": duration_s}, defects

        # Build sample timestamps: explicit + up to 8 evenly spaced interior timestamps
        sample_ts = sorted(set(
            [t for t in timestamps if 0.0 <= t < duration_s]
            + [round(duration_s * frac, 2) for frac in (0.1, 0.25, 0.4, 0.55, 0.7, 0.85) if duration_s > 0.5]
        ))
        if not sample_ts:
            sample_ts = [0.0]

        prev_gray = None
        frozen_pairs = 0
        sampled = []

        for ts in sample_ts:
            frame_idx = min(frame_count - 1, max(0, int(round(ts * fps))))
            cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
            ok, frame = cap.read()
            if not ok or frame is None:
                defects.append({
                    "tier": "tier1_local_cv",
                    "code": "frame_decode_error",
                    "timestamp_s": ts,
                    "message": f"Không giải mã được khung hình tại {ts}s (frame {frame_idx}).",
                })
                continue

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            mean_luma = float(np.mean(gray))
            sampled.append({"t": ts, "frame": frame_idx, "mean_luma": round(mean_luma, 2)})

            if ts >= 0.5 and mean_luma < 4.0:
                defects.append({
                    "tier": "tier1_local_cv",
                    "code": "black_frame",
                    "timestamp_s": ts,
                    "message": f"Khung hình đen hoàn toàn (mean_luma={mean_luma:.2f}) tại {ts}s.",
                })

            if check_full_bleed and height >= 40:
                bottom_strip = gray[int(height * 0.96):, :]
                bottom_mean = float(np.mean(bottom_strip))
                if mean_luma > 15.0 and bottom_mean < 2.0:
                    defects.append({
                        "tier": "tier1_local_cv",
                        "code": "full_bleed_bottom_gap",
                        "timestamp_s": ts,
                        "message": f"Nghi hở viền đen sát đáy (full-bleed violation, bottom_luma={bottom_mean:.2f}) tại {ts}s.",
                    })

            if prev_gray is not None and prev_gray.shape == gray.shape:
                diff = float(np.mean(cv2.absdiff(prev_gray, gray)))
                if diff < 0.05:
                    frozen_pairs += 1
            prev_gray = gray

        if len(sample_ts) >= 4 and frozen_pairs >= len(sample_ts) - 1:
            defects.append({
                "tier": "tier1_local_cv",
                "code": "frozen_video_stream",
                "timestamp_s": sample_ts[0],
                "message": "Video có dấu hiệu đứng hình hoàn toàn giữa các mốc mẫu.",
            })

        metrics = {
            "ok": True,
            "fps": round(fps, 3),
            "frames": frame_count,
            "width": width,
            "height": height,
            "duration_s": round(duration_s, 3),
            "sampled_frames": len(sampled),
            "samples": sampled,
        }
        return metrics, defects
    finally:
        cap.release()


def run_qa_funnel(video: Path | None, channel: str = "", delivery_dir: Path | None = None, timestamps=None, check_full_bleed=False, paid_vlm_enabled=False):
    env = dict(os.environ)
    env["ABYSS_DATA_DIR"] = str(DATA_ROOT)
    env["ABYSS_CODE_DIR"] = str(CODE_ROOT)

    defects = []
    tier0 = {"checkpoint": None, "language": None}
    tier1 = {"video_metrics": None, "local_vlm": probe_local_ollama_vlm()}

    # Tier 0: Channel checkpoint deterministic check
    if channel:
        cp_script = CODE_ROOT / "scripts/channel-checkpoint.py"
        if cp_script.is_file():
            rc, out, err = run_cmd([sys.executable, "-X", "utf8", str(cp_script), "check", channel], env)
            tier0["checkpoint"] = {"passed": rc == 0, "output": out or err}
            if rc != 0:
                defects.append({
                    "tier": "tier0_deterministic",
                    "code": "checkpoint_invalid",
                    "timestamp_s": None,
                    "message": (err or out or "channel-checkpoint check failed")[:500],
                })

    # Tier 0: US English language release gate
    if delivery_dir and delivery_dir.is_dir():
        lang_script = CODE_ROOT / "scripts/check-release-language.py"
        if lang_script.is_file():
            rc, out, err = run_cmd([sys.executable, "-X", "utf8", str(lang_script), str(delivery_dir)], env)
            tier0["language"] = {"passed": rc == 0, "output": out or err}
            if rc != 0:
                defects.append({
                    "tier": "tier0_deterministic",
                    "code": "release_language_violation",
                    "timestamp_s": None,
                    "message": (err or out or "en-US language gate failed")[:500],
                })

    # Tier 1: Local OpenCV frame analysis
    if video is not None:
        metrics, frame_defects = analyze_video_frames(video, timestamps or [], check_full_bleed)
        tier1["video_metrics"] = metrics
        defects.extend(frame_defects)

    # Tier 2: Paid VLM adapter stays OFF unless explicitly opted in
    tier2 = {
        "paid_vlm_enabled": bool(paid_vlm_enabled),
        "paid_vlm_status": "disabled_by_0usd_policy" if not paid_vlm_enabled else "configured_ready",
        "repair_plan": [
            {
                **d,
                "suggested_owner": "codex-3d-2d" if d["code"] in ("black_frame", "full_bleed_bottom_gap", "frozen_video_stream") else "codex-pipeline",
            }
            for d in defects
        ],
    }

    passed = len(defects) == 0
    return {
        "passed": passed,
        "defect_count": len(defects),
        "tier0": tier0,
        "tier1": tier1,
        "tier2": tier2,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--video", type=Path, default=None)
    p.add_argument("--channel", default="")
    p.add_argument("--delivery-dir", type=Path, default=None)
    p.add_argument("--timestamps", default="")
    p.add_argument("--check-full-bleed", action="store_true")
    p.add_argument("--paid-vlm-enabled", action="store_true")
    args = p.parse_args()

    ts_list = [float(x) for x in args.timestamps.split(",") if x.strip()] if args.timestamps else []
    report = run_qa_funnel(
        video=args.video,
        channel=args.channel,
        delivery_dir=args.delivery_dir,
        timestamps=ts_list,
        check_full_bleed=args.check_full_bleed,
        paid_vlm_enabled=args.paid_vlm_enabled,
    )
    sys.stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
    sys.exit(0 if report["passed"] else 2)


if __name__ == "__main__":
    main()
