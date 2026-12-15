"""Collect local NVIDIA GPU, disk, and Tailscale telemetry (pynvml with nvidia-smi fallback).
Supports both one-shot CLI mode and persistent --stdio NDJSON sidecar mode (keeps pynvml warm)."""
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

DRAIN_TEMP_C = float(os.environ.get("ABYSS_GPU_DRAIN_TEMP_C", "85"))


class WarmTelemetryCollector:
    def __init__(self, target: Path):
        self.target = target
        self.hostname = socket.gethostname()
        self._pynvml = None
        self._nvml_handle = None
        self._nvml_name = None
        self._nvml_failed = False
        self._ts_ip = ""
        self._ts_at = 0.0

    def _ensure_nvml(self):
        if self._nvml_handle is not None:
            return True
        if self._nvml_failed:
            return False
        try:
            import pynvml
            pynvml.nvmlInit()
            if pynvml.nvmlDeviceGetCount() == 0:
                pynvml.nvmlShutdown()
                self._nvml_failed = True
                return False
            handle = pynvml.nvmlDeviceGetHandleByIndex(0)
            name = pynvml.nvmlDeviceGetName(handle)
            if isinstance(name, bytes):
                name = name.decode("utf-8", errors="replace")
            self._pynvml = pynvml
            self._nvml_handle = handle
            self._nvml_name = name
            return True
        except Exception:
            self._nvml_failed = True
            return False

    def query_gpu(self):
        if self._ensure_nvml():
            try:
                p = self._pynvml
                h = self._nvml_handle
                temp = int(p.nvmlDeviceGetTemperature(h, p.NVML_TEMPERATURE_GPU))
                mem = p.nvmlDeviceGetMemoryInfo(h)
                util = p.nvmlDeviceGetUtilizationRates(h)
                used_mb = round(mem.used / (1024 * 1024))
                total_mb = round(mem.total / (1024 * 1024))
                return {
                    "source": "pynvml",
                    "index": 0,
                    "name": self._nvml_name,
                    "temp_c": temp,
                    "vram_used_mb": used_mb,
                    "vram_total_mb": total_mb,
                    "vram_free_mb": max(0, total_mb - used_mb),
                    "util_pct": int(util.gpu),
                    "auto_drain": temp >= DRAIN_TEMP_C,
                }
            except Exception:
                self.close()
                self._nvml_failed = True
        try:
            gpu = query_nvidia_smi()
            if gpu:
                return gpu
        except Exception:
            pass
        return {"source": "none", "available": False, "auto_drain": False}

    def query_tailscale_ip(self):
        now = time.monotonic()
        if now - self._ts_at < 60.0:
            return self._ts_ip
        self._ts_at = now
        self._ts_ip = query_tailscale_ip()
        return self._ts_ip

    def sample(self):
        return {
            "hostname": self.hostname,
            "tailscale_ip": self.query_tailscale_ip(),
            "disk_free_gb": query_disk_free_gb(self.target),
            "gpu": self.query_gpu(),
        }

    def close(self):
        if self._pynvml is not None:
            try:
                self._pynvml.nvmlShutdown()
            except Exception:
                pass
        self._pynvml = None
        self._nvml_handle = None


def query_nvidia_smi():
    res = subprocess.run(
        [
            "nvidia-smi",
            "--query-gpu=index,name,temperature.gpu,memory.used,memory.total,utilization.gpu",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=5,
    )
    if res.returncode != 0 or not res.stdout.strip():
        return None
    line = res.stdout.strip().splitlines()[0]
    parts = [p.strip() for p in line.split(",")]
    if len(parts) < 6:
        return None
    temp = int(float(parts[2]))
    used_mb = int(float(parts[3]))
    total_mb = int(float(parts[4]))
    util = int(float(parts[5]))
    return {
        "source": "nvidia-smi",
        "index": int(parts[0]),
        "name": parts[1],
        "temp_c": temp,
        "vram_used_mb": used_mb,
        "vram_total_mb": total_mb,
        "vram_free_mb": max(0, total_mb - used_mb),
        "util_pct": util,
        "auto_drain": temp >= DRAIN_TEMP_C,
    }


def query_tailscale_ip():
    try:
        res = subprocess.run(
            ["tailscale", "ip", "-4"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=3,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip().splitlines()[0].strip()
    except Exception:
        pass
    return ""


def query_disk_free_gb(target: Path):
    try:
        usage = shutil.disk_usage(str(target))
        return round(usage.free / (1024 ** 3), 2)
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stdio", action="store_true", help="Run as persistent NDJSON telemetry sidecar")
    args = parser.parse_args()

    code_root = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
    data_root = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else code_root
    target = data_root if data_root.exists() else code_root
    collector = WarmTelemetryCollector(target)
    try:
        if args.stdio:
            for raw_line in sys.stdin:
                line = raw_line.strip()
                if not line:
                    continue
                req_id = None
                try:
                    req = json.loads(line)
                    req_id = req.get("id")
                    if req.get("action") == "close":
                        sys.stdout.write(json.dumps({"id": req_id, "ok": True}) + "\n")
                        sys.stdout.flush()
                        break
                    out = collector.sample()
                    sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": out}, ensure_ascii=False) + "\n")
                except Exception as exc:
                    sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(exc)}) + "\n")
                sys.stdout.flush()
            return
        sys.stdout.write(json.dumps(collector.sample(), ensure_ascii=False) + "\n")
    finally:
        collector.close()


if __name__ == "__main__":
    main()
