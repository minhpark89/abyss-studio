"""Local 0-USD NVENC + CPU libvmaf Auto-Tuner for Abyss Studio.
Benchmarks h264_nvenc presets on a short synthetic or sampled clip in a temp directory
(never modifies episode files) and writes the optimal GPU profile to data/hardware-profile.json."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT
FFMPEG = CODE_ROOT / "tools/ffmpeg-nvenc/ffmpeg.exe"
VMAF_RE = re.compile(r"VMAF score:\s*([0-9]+(?:\.[0-9]+)?)", re.IGNORECASE)

PROFILES_FULL = [
    {"id": "nvenc-p4-cq24-fast", "preset": "p4", "cq": 24, "lookahead": 16, "multipass": "qres"},
    {"id": "nvenc-p5-cq22-balanced", "preset": "p5", "cq": 22, "lookahead": 24, "multipass": "fullres"},
    {"id": "nvenc-p6-cq20-cinema", "preset": "p6", "cq": 20, "lookahead": 32, "multipass": "fullres"},
]
PROFILES_QUICK = [
    {"id": "nvenc-p4-cq24-fast", "preset": "p4", "cq": 24, "lookahead": 16, "multipass": "qres"},
    {"id": "nvenc-p6-cq20-cinema", "preset": "p6", "cq": 20, "lookahead": 32, "multipass": "fullres"},
]


def resolve_ffmpeg() -> str:
    if FFMPEG.is_file():
        return str(FFMPEG)
    return shutil.which("ffmpeg") or ""


def query_gpu_name() -> str:
    try:
        import pynvml
        pynvml.nvmlInit()
        h = pynvml.nvmlDeviceGetHandleByIndex(0)
        name = pynvml.nvmlDeviceGetName(h)
        pynvml.nvmlShutdown()
        return name.decode("utf-8", "replace") if isinstance(name, bytes) else str(name)
    except Exception:
        return "Local GPU"


def run_ffmpeg(ff: str, args: list[str], timeout: int = 90) -> tuple[int, str, float]:
    t0 = time.perf_counter()
    res = subprocess.run(
        [ff, "-hide_banner", "-y", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    dt = max(0.001, time.perf_counter() - t0)
    return res.returncode, (res.stderr or "") + "\n" + (res.stdout or ""), dt


def benchmark(sample: Path | None = None, duration_s: float = 3.0, quick: bool = False, save: bool = True) -> dict:
    ff = resolve_ffmpeg()
    if not ff:
        return {"ok": False, "error": "Không tìm thấy ffmpeg-nvenc."}
    gpu_name = query_gpu_name()
    candidates = PROFILES_QUICK if quick else PROFILES_FULL

    with tempfile.TemporaryDirectory(prefix="abyss-vmaf-") as tmp:
        tmp_dir = Path(tmp)
        ref_mp4 = tmp_dir / "reference.mp4"
        if sample and sample.is_file():
            rc, out, _ = run_ffmpeg(ff, [
                "-ss", "1", "-t", str(duration_s), "-i", str(sample),
                "-an", "-vf", "scale=1280:720:flags=bicubic,fps=30",
                "-c:v", "libx264", "-crf", "12", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                str(ref_mp4),
            ])
        else:
            rc, out, _ = run_ffmpeg(ff, [
                "-f", "lavfi", "-i", f"testsrc2=size=1280x720:rate=30:duration={duration_s}",
                "-c:v", "libx264", "-crf", "12", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                str(ref_mp4),
            ])
        if rc != 0 or not ref_mp4.is_file():
            return {"ok": False, "error": f"Không tạo được clip tham chiếu VMAF: {out[-300:]}"}

        results = []
        for cand in candidates:
            enc_mp4 = tmp_dir / f"{cand['id']}.mp4"
            enc_args = [
                "-i", str(ref_mp4),
                "-an",
                "-c:v", "h264_nvenc",
                "-preset", cand["preset"],
                "-rc", "vbr",
                "-cq", str(cand["cq"]),
                "-multipass", cand["multipass"],
                "-rc-lookahead", str(cand["lookahead"]),
                "-spatial-aq", "1",
                "-temporal-aq", "1",
                "-pix_fmt", "yuv420p",
                str(enc_mp4),
            ]
            enc_rc, enc_out, enc_dt = run_ffmpeg(ff, enc_args)
            if enc_rc != 0 or not enc_mp4.is_file():
                results.append({"id": cand["id"], "ok": False, "error": enc_out[-240:]})
                continue

            vmaf_rc, vmaf_out, vmaf_dt = run_ffmpeg(ff, [
                "-i", str(enc_mp4),
                "-i", str(ref_mp4),
                "-lavfi", "libvmaf=n_subsample=3",
                "-f", "null", "-",
            ])
            m = VMAF_RE.search(vmaf_out)
            vmaf = round(float(m.group(1)), 2) if m else None
            size_bytes = enc_mp4.stat().st_size
            mbps = round((size_bytes * 8) / (duration_s * 1_000_000), 2)
            speed_x = round(duration_s / enc_dt, 2)
            results.append({
                "id": cand["id"],
                "ok": vmaf_rc == 0 and vmaf is not None,
                "preset": cand["preset"],
                "cq": cand["cq"],
                "lookahead": cand["lookahead"],
                "multipass": cand["multipass"],
                "vmaf": vmaf,
                "bitrate_mbps": mbps,
                "encode_s": round(enc_dt, 2),
                "speed_x": speed_x,
                "vmaf_eval_s": round(vmaf_dt, 2),
                "bytes": size_bytes,
            })

        ok_rows = [r for r in results if r.get("ok") and r.get("vmaf") is not None]
        # Pick highest efficiency meeting VMAF >= 93 (or highest VMAF overall)
        qualified = [r for r in ok_rows if r["vmaf"] >= 93.0]
        if qualified:
            best = max(qualified, key=lambda r: (r["vmaf"] / max(0.5, r["bitrate_mbps"])) + r["speed_x"] * 0.4)
        elif ok_rows:
            best = max(ok_rows, key=lambda r: r["vmaf"])
        else:
            best = None

        report = {
            "ok": best is not None,
            "gpu_name": gpu_name,
            "measured_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "duration_s": duration_s,
            "recommended": best,
            "candidates": results,
        }
        if save and best is not None:
            out_path = DATA_ROOT / "data" / "hardware-profile.json"
            out_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_json = out_path.with_suffix(".json.tmp")
            tmp_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            tmp_json.replace(out_path)
            report["saved_to"] = str(out_path)
        return report


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--sample", type=Path, default=None, help="Optional sample MP4 (read-only)")
    p.add_argument("--duration", type=float, default=3.0, help="Benchmark clip length in seconds")
    p.add_argument("--quick", action="store_true", help="Test 2 anchor presets for fast calibration")
    p.add_argument("--no-save", action="store_true", help="Do not write data/hardware-profile.json")
    args = p.parse_args()
    out = benchmark(sample=args.sample, duration_s=args.duration, quick=args.quick, save=not args.no_save)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")
    sys.exit(0 if out.get("ok") else 1)


if __name__ == "__main__":
    main()
