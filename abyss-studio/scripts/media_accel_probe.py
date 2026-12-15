"""Probe local Windows 0-USD GPU/Media/Token accelerator readiness (non-destructive)."""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
FFMPEG = CODE_ROOT / "tools/ffmpeg-nvenc/ffmpeg.exe"


def run_text(cmd, timeout=5):
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
        return res.returncode, res.stdout
    except Exception:
        return -1, ""


def has_py_module(name):
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def find_cli(name):
    hit = shutil.which(name)
    if hit:
        return hit
    local_app = os.environ.get("LOCALAPPDATA", "")
    if local_app:
        exe = f"{name}.exe" if os.name == "nt" else name
        link = Path(local_app) / "Microsoft" / "WinGet" / "Links" / exe
        if link.is_file():
            return str(link)
        pkg_root = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if pkg_root.is_dir():
            for match in pkg_root.glob(f"**/{exe}"):
                if match.is_file():
                    return str(match)
    return ""


def probe():
    ff_bin = str(FFMPEG) if FFMPEG.is_file() else (shutil.which("ffmpeg") or "")
    ff_filters = ""
    if ff_bin:
        _, ff_filters = run_text([ff_bin, "-hide_banner", "-filters"])

    _, smi_out = run_text(["nvidia-smi", "--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"])
    driver_ver = ""
    nvenc_sessions = 3
    if smi_out.strip():
        parts = [p.strip() for p in smi_out.strip().splitlines()[0].split(",")]
        if len(parts) >= 2:
            driver_ver = parts[1]
            try:
                if float(driver_ver.split(".")[0]) >= 551:
                    nvenc_sessions = 8
            except Exception:
                pass

    rtk_bin = find_cli("rtk")
    desync_bin = find_cli("desync")
    ts_bin = find_cli("tailscale")
    return {
        "ffmpeg_bin": ff_bin,
        "ffmpeg_filters": {
            "scale_cuda": "scale_cuda" in ff_filters,
            "overlay_cuda": "overlay_cuda" in ff_filters,
            "hwupload_cuda": "hwupload_cuda" in ff_filters,
            "libvmaf_cpu": "libvmaf" in ff_filters,
            "libvmaf_cuda": "libvmaf_cuda" in ff_filters,
        },
        "nvidia": {
            "driver_version": driver_ver or None,
            "max_nvenc_sessions": nvenc_sessions,
        },
        "cli_tools": {
            "rtk": bool(rtk_bin),
            "rtk_bin": rtk_bin or None,
            "desync": bool(desync_bin),
            "fastcdc_builtin": True,
            "tailscale": bool(ts_bin),
        },
        "python_accelerators": {
            "pynvml": has_py_module("pynvml"),
            "PyNvVideoCodec": has_py_module("PyNvVideoCodec"),
            "kokoro_onnx": has_py_module("kokoro_onnx"),
            "faster_whisper": has_py_module("faster_whisper"),
            "cv2": has_py_module("cv2"),
        },
    }


if __name__ == "__main__":
    sys.stdout.write(json.dumps(probe(), ensure_ascii=False, indent=2) + "\n")
