"""Automated Anti-Monotone Voice QA Gate for Abyss Studio (0 USD, local librosa + FFmpeg ebur128).
Measures 5 real acoustic prosody metrics to block flat robotic narration before video assembly:
  1. F0 Pitch Variance (STSD in semitones, IQR octave-jump filtered)
  2. Speech Rate Variance (CV_rate across beats)
  3. Pause Diversity (std_ms) + Digital-Zero Run detector (-inf silence > 150ms)
  4. Loudness Range (EBU R128 LRA) + Beat-RMS Dynamic Spread (P90 - P10 dB)
  5. True Peak (dBTP clipping guard)."""
import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
FFMPEG = CODE_ROOT / "tools/ffmpeg-nvenc/ffmpeg.exe"


def resolve_ffmpeg() -> str:
    if FFMPEG.is_file():
        return str(FFMPEG)
    return shutil.which("ffmpeg") or ""


def load_mono_24k(media_path: Path) -> tuple[np.ndarray, int]:
    ff = resolve_ffmpeg()
    if media_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(media_path), "rb") as wf:
                if wf.getnchannels() == 1 and wf.getsampwidth() == 2:
                    sr = wf.getframerate()
                    arr = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
                    return arr, sr
        except Exception:
            pass
    if not ff:
        raise RuntimeError("Cần FFmpeg để giải mã tệp âm thanh.")
    with tempfile.TemporaryDirectory(prefix="abyss-vqa-") as tmp:
        wav_p = Path(tmp) / "mono.wav"
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(media_path), "-vn", "-ac", "1", "-ar", "24000", str(wav_p)],
            check=True, capture_output=True, timeout=45,
        )
        with wave.open(str(wav_p), "rb") as wf:
            arr = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
            return arr, 24000


def measure_ebur128(media_path: Path) -> dict:
    ff = resolve_ffmpeg()
    if not ff:
        return {"integrated_lufs": None, "lra_lu": None, "true_peak_dbtp": None}
    res = subprocess.run(
        [ff, "-hide_banner", "-i", str(media_path), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    text = res.stderr or ""
    i_m = re.findall(r"^\s*I:\s*(-?[0-9.]+)\s*LUFS", text, re.MULTILINE)
    lra_m = re.findall(r"^\s*LRA:\s*(-?[0-9.]+)\s*LU", text, re.MULTILINE)
    tp_m = re.findall(r"^\s*Peak:\s*(-?[0-9.]+)\s*dBFS", text, re.MULTILINE)
    return {
        "integrated_lufs": float(i_m[-1]) if i_m else None,
        "lra_lu": float(lra_m[-1]) if lra_m else None,
        "true_peak_dbtp": float(tp_m[-1]) if tp_m else None,
    }


def measure_f0_stsd(samples: np.ndarray, sr: int) -> tuple[float, float]:
    """Compute semitone standard deviation (STSD) on voiced speech frames (IQR octave-filtered)."""
    # Cap analysis to first 120s for speed (<1.5s) while remaining representative
    clip = samples[: min(len(samples), sr * 120)]
    if len(clip) < sr // 4:
        return 0.0, 0.0
    try:
        import librosa
        f0 = librosa.yin(clip, fmin=70.0, fmax=420.0, sr=sr, frame_length=1024, hop_length=256)
        rms = librosa.feature.rms(y=clip, frame_length=1024, hop_length=256)[0]
        n = min(len(f0), len(rms))
        f0 = f0[:n]
        rms = rms[:n]
        # Keep only energetic voiced frames
        voiced_mask = (rms > max(0.01, float(np.percentile(rms, 35)))) & (f0 > 75.0) & (f0 < 395.0)
        voiced = f0[voiced_mask]
        if len(voiced) < 10:
            return 0.0, 0.0
        st = 12.0 * np.log2(voiced / 100.0)
        q1, q3 = np.percentile(st, [20, 80])
        iqr = max(1.0, q3 - q1)
        clean = st[(st >= q1 - 1.5 * iqr) & (st <= q3 + 1.5 * iqr)]
        if len(clean) < 8:
            clean = st
        return round(float(np.std(clean)), 2), round(float(np.median(voiced)), 1)
    except Exception:
        return 0.0, 0.0


def detect_digital_zero_runs(samples: np.ndarray, sr: int, min_ms: int = 150) -> int:
    """Count dead-silence digital-zero gaps longer than min_ms (robotic cut-and-paste artifact)."""
    min_samples = int((min_ms / 1000.0) * sr)
    zero_mask = np.abs(samples) < 1e-6
    if not np.any(zero_mask):
        return 0
    # Run-length encoding via diff
    padded = np.concatenate(([False], zero_mask, [False]))
    starts = np.flatnonzero(~padded[:-1] & padded[1:])
    ends = np.flatnonzero(padded[:-1] & ~padded[1:])
    runs = ends - starts
    return int(np.sum(runs >= min_samples))


def analyze_voice(
    media_path: Path,
    timing_path: Path | None = None,
    *,
    min_stsd: float = 2.0,
    min_lra: float = 4.2,
    min_rate_cv: float = 0.09,
    min_pause_std_ms: float = 55.0,
    max_true_peak: float = -1.0,
    target_lufs: float | None = None,
    lufs_tolerance: float = 0.8,
) -> dict:
    samples, sr = load_mono_24k(media_path)
    duration_s = round(len(samples) / sr, 2)
    ebur = measure_ebur128(media_path)
    stsd, f0_med = measure_f0_stsd(samples, sr)
    zero_runs = detect_digital_zero_runs(samples, sr, min_ms=150)

    # Beat-level timing metrics (rate variance, pause diversity, RMS spread)
    rate_cv = None
    pause_std_ms = None
    rms_spread_db = None
    word_timestamps_count = None
    flat_beats = []

    if timing_path and timing_path.is_file():
        tdoc = json.loads(timing_path.read_text(encoding="utf-8-sig"))
        beats = tdoc.get("beats") or []
        if isinstance(tdoc.get("word_timestamps"), list):
            word_timestamps_count = len(tdoc["word_timestamps"])
        wps = []
        pauses = []
        rms_vals = []
        prev_em = None
        same_run = 0
        for b in beats:
            dur = float(b.get("duration_s") or 0)
            w_val = b.get("words")
            words = len(w_val) if isinstance(w_val, list) else int(w_val or len(str(b.get("text") or "").split()))
            if dur > 0.3 and words >= 2:
                wps.append(words / dur)
            if "pause_after_ms" in b:
                pauses.append(float(b["pause_after_ms"]))
            if "rms_db" in b:
                rms_vals.append(float(b["rms_db"]))
            em = b.get("emotion")
            if em and em == prev_em:
                same_run += 1
                if same_run >= 3:
                    flat_beats.append({"id": b.get("id"), "emotion": em, "start_s": b.get("start_s", 0.0)})
            else:
                same_run = 1
                prev_em = em
        if word_timestamps_count is None:
            wt_sum = sum(len(b.get("word_timestamps") or []) for b in beats if isinstance(b.get("word_timestamps"), list))
            if wt_sum > 0:
                word_timestamps_count = wt_sum
        if len(wps) >= 3 and np.mean(wps) > 0:
            rate_cv = round(float(np.std(wps) / np.mean(wps)), 3)
        if len(pauses) >= 3:
            pause_std_ms = round(float(np.std(pauses)), 1)
        if len(rms_vals) >= 3:
            p90, p10 = np.percentile(rms_vals, [90, 10])
            rms_spread_db = round(float(p90 - p10), 2)
    else:
        # Estimate dynamic spread directly on 1-second active windows
        win = sr
        win_rms = []
        for i in range(0, len(samples) - win, win):
            seg = samples[i:i + win]
            r = float(np.sqrt(np.mean(seg * seg)))
            if r > 0.008:
                win_rms.append(20.0 * math.log10(r + 1e-9))
        if len(win_rms) >= 4:
            p90, p10 = np.percentile(win_rms, [90, 10])
            rms_spread_db = round(float(p90 - p10), 2)

    defects = []
    if stsd < min_stsd:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "monotone_pitch_f0",
            "timestamp_s": 0.0,
            "message": f"Độ biến thiên cao độ giọng quá phẳng (STSD={stsd} semitone < {min_stsd}).",
        })
    if ebur["lra_lu"] is not None and ebur["lra_lu"] < min_lra:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "compressed_flat_lra",
            "timestamp_s": 0.0,
            "message": f"Dải động giọng bị nén bẹt (LRA={ebur['lra_lu']} LU < {min_lra} LU), thiếu tương phản thì thầm ↔ nhấn mạnh.",
        })
    if rate_cv is not None and rate_cv < min_rate_cv:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "robotic_uniform_rate",
            "timestamp_s": 0.0,
            "message": f"Tốc độ đọc đều như máy đếm nhịp (CV_rate={rate_cv} < {min_rate_cv}).",
        })
    if pause_std_ms is not None and pause_std_ms < min_pause_std_ms:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "uniform_pause_cadence",
            "timestamp_s": 0.0,
            "message": f"Khoảng ngắt nhịp giữa các câu quá đồng đều (pause_std={pause_std_ms}ms < {min_pause_std_ms}ms).",
        })
    if zero_runs > 0:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "digital_zero_silence",
            "timestamp_s": 0.0,
            "message": f"Phát hiện {zero_runs} khoảng im lặng số chết tuyệt đối (>150ms), cần thay bằng room-tone + breath.",
        })
    if ebur["true_peak_dbtp"] is not None and ebur["true_peak_dbtp"] > max_true_peak:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "true_peak_clipping",
            "timestamp_s": 0.0,
            "message": f"Âm lượng chạm đỉnh gây méo (True Peak={ebur['true_peak_dbtp']} dBTP > {max_true_peak}).",
        })
    if target_lufs is not None and ebur["integrated_lufs"] is not None and abs(ebur["integrated_lufs"] - target_lufs) > lufs_tolerance:
        defects.append({
            "tier": "tier1_local_audio",
            "code": "integrated_lufs_out_of_range",
            "timestamp_s": 0.0,
            "message": f"Độ lớn tổng thể lệch chuẩn ({ebur['integrated_lufs']} LUFS vs mục tiêu {target_lufs} ± {lufs_tolerance} LUFS).",
        })

    # Composite Expressiveness Score (0-100)
    s_pitch = min(30.0, (stsd / 3.5) * 30.0)
    s_lra = min(25.0, ((ebur["lra_lu"] or 0.0) / 7.0) * 25.0)
    s_rate = min(20.0, (((rate_cv if rate_cv is not None else 0.12) / 0.16) * 20.0))
    s_pause = min(15.0, (((pause_std_ms if pause_std_ms is not None else 120.0) / 180.0) * 15.0))
    s_glue = 10.0 if zero_runs == 0 else max(0.0, 10.0 - zero_runs * 3.0)
    score = int(round(s_pitch + s_lra + s_rate + s_pause + s_glue))

    return {
        "ok": True,
        "passed": len(defects) == 0,
        "expressiveness_score": score,
        "media": str(media_path),
        "duration_s": duration_s,
        "metrics": {
            "f0_stsd_semitones": stsd,
            "f0_median_hz": f0_med,
            "lra_lu": ebur["lra_lu"],
            "integrated_lufs": ebur["integrated_lufs"],
            "true_peak_dbtp": ebur["true_peak_dbtp"],
            "speech_rate_cv": rate_cv,
            "pause_std_ms": pause_std_ms,
            "rms_spread_db": rms_spread_db,
            "digital_zero_runs": zero_runs,
            "word_timestamps_count": word_timestamps_count,
        },
        "thresholds": {
            "min_stsd": min_stsd,
            "min_lra": min_lra,
            "min_rate_cv": min_rate_cv,
            "min_pause_std_ms": min_pause_std_ms,
            "max_true_peak": max_true_peak,
            "target_lufs": target_lufs,
        },
        "defects": defects,
        "flat_beats": flat_beats,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("media", type=Path, help="WAV or MP4 file to audit")
    p.add_argument("--timing", type=Path, default=None, help="Optional timing.json from voice_master.py")
    p.add_argument("--min-stsd", type=float, default=2.0)
    p.add_argument("--min-lra", type=float, default=4.2)
    p.add_argument("--min-rate-cv", type=float, default=0.09)
    p.add_argument("--max-true-peak", type=float, default=-1.0)
    p.add_argument("--target-lufs", type=float, default=None)
    p.add_argument("--lufs-tolerance", type=float, default=0.8)
    args = p.parse_args()
    out = analyze_voice(
        args.media,
        args.timing,
        min_stsd=args.min_stsd,
        min_lra=args.min_lra,
        min_rate_cv=args.min_rate_cv,
        max_true_peak=args.max_true_peak,
        target_lufs=args.target_lufs,
        lufs_tolerance=args.lufs_tolerance,
    )
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
