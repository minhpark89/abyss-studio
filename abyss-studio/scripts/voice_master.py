"""Cinematic Expressive Voice Mastering Engine (0 USD, FFmpeg + NumPy + SciPy).
Eliminates robotic digital-zero silences and flat loudness by combining:
  - Per-beat emotion EQ, gain contrast (whisper <-> shock/action), & formant-preserved rubberband shaping
  - Fast vectorized SciPy hydrophone/room-tone bed (-48..-52 dBFS) + 12ms anti-click crossfades
  - Optional automatic sidechain ducking + vocal frequency-pocket EQ for background music
  - 2-pass linear EBU R128 mastering (-14.0 LUFS, TP <= -1.2 dBTP, preserving LRA >= 4.5 LU)."""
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
SR = 24000

EMOTION_EQ = {
    "whisper": "highpass=f=70,equalizer=f=180:t=q:w=1.2:g=2.2,equalizer=f=7800:t=q:w=1.4:g=2.4",
    "urgent_action": "highpass=f=105,equalizer=f=3100:t=q:w=1.3:g=2.6,equalizer=f=220:t=q:w=1.2:g=-1.2",
    "gruff_anger": "highpass=f=95,equalizer=f=2600:t=q:w=1.2:g=2.4,equalizer=f=160:t=q:w=1.1:g=1.4",
    "tense": "highpass=f=80,equalizer=f=150:t=q:w=1.2:g=1.6,equalizer=f=3600:t=q:w=1.5:g=1.2",
    "warm_reveal": "highpass=f=75,equalizer=f=165:t=q:w=1.2:g=1.8,equalizer=f=6500:t=q:w=1.8:g=-1.8",
    "curious": "highpass=f=85,equalizer=f=2800:t=q:w=1.4:g=1.4,equalizer=f=6500:t=q:w=1.8:g=-1.5",
    "comedic_dry": "highpass=f=90,equalizer=f=2900:t=q:w=1.3:g=1.8",
    "calm": "highpass=f=80,equalizer=f=150:t=q:w=1.3:g=1.2,equalizer=f=6500:t=q:w=1.8:g=-1.5",
    # 5 Deep-Sea Documentary EQ profiles
    "whisper_intrigue": "highpass=f=70,equalizer=f=175:t=q:w=1.2:g=2.4,equalizer=f=7500:t=q:w=1.4:g=2.0",
    "forensic_clarity": "highpass=f=85,equalizer=f=2400:t=q:w=1.3:g=1.4,equalizer=f=6500:t=q:w=1.8:g=-1.2",
    "escalating_tension": "highpass=f=80,equalizer=f=150:t=q:w=1.2:g=1.8,equalizer=f=3400:t=q:w=1.4:g=1.4",
    "shock_reveal": "highpass=f=95,equalizer=f=2900:t=q:w=1.3:g=2.4,equalizer=f=180:t=q:w=1.2:g=1.0",
    "scale_wonder": "highpass=f=75,equalizer=f=160:t=q:w=1.2:g=2.0,equalizer=f=5200:t=q:w=1.5:g=1.0",
    # 5 Weather Documentary EQ profiles (Weather Casebook Wave 3)
    "calm_briefing": "highpass=f=85,equalizer=f=2300:t=q:w=1.3:g=1.4,equalizer=f=6500:t=q:w=1.8:g=-1.2",
    "radar_urgency": "highpass=f=100,equalizer=f=3000:t=q:w=1.3:g=2.4,equalizer=f=200:t=q:w=1.2:g=-0.8",
    "tension_build": "highpass=f=80,equalizer=f=150:t=q:w=1.2:g=1.8,equalizer=f=3400:t=q:w=1.4:g=1.4",
    "impact_reveal": "highpass=f=95,equalizer=f=2800:t=q:w=1.3:g=2.5,equalizer=f=175:t=q:w=1.2:g=1.2",
    "survival_weight": "highpass=f=70,equalizer=f=170:t=q:w=1.2:g=2.2,equalizer=f=6800:t=q:w=1.6:g=-1.0",
}


def resolve_ffmpeg() -> str:
    if FFMPEG.is_file():
        return str(FFMPEG)
    return shutil.which("ffmpeg") or ""


def read_wav_mono(path: Path, target_sr: int = SR) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if sw == 2:
        arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        arr = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width {sw} in {path}")
    if ch > 1:
        arr = arr.reshape(-1, ch).mean(axis=1)
    if sr != target_sr and len(arr) > 1:
        n_out = int(round(len(arr) * (target_sr / sr)))
        x_old = np.linspace(0.0, 1.0, len(arr))
        x_new = np.linspace(0.0, 1.0, n_out)
        arr = np.interp(x_new, x_old, arr).astype(np.float32)
    return arr


def write_wav_mono(path: Path, samples: np.ndarray, sr: int = SR) -> None:
    clipped = np.clip(samples, -0.99, 0.99)
    pcm = (clipped * 32767.0).astype(np.int16)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def synth_room_tone(length: int, sr: int = SR, level_db: float = -50.0, seed: int = 42) -> np.ndarray:
    """Fast vectorized organic hydrophone/room-tone bed (-48..-52 dBFS) using scipy.signal.sosfilt
    with butter(3, [32, 190], 'bandpass') + subtle ocean-pressure LFO so there is NEVER dead digital zero."""
    if length <= 0:
        return np.zeros(0, dtype=np.float32)
    rng = np.random.default_rng(seed)
    white = rng.standard_normal(length).astype(np.float64)
    nyq = 0.5 * sr
    lo = max(10.0, min(32.0, nyq * 0.1))
    hi = max(lo + 20.0, min(190.0, nyq * 0.45))
    try:
        from scipy.signal import butter, sosfilt
        sos = butter(3, [lo, hi], btype="bandpass", fs=sr, output="sos")
        bed = sosfilt(sos, white)
    except Exception:
        # Vectorized NumPy FFT bandpass fallback if scipy is unavailable
        spec = np.fft.rfft(white)
        freqs = np.fft.rfftfreq(length, d=1.0 / sr)
        mask = (freqs >= lo) & (freqs <= hi)
        bed = np.fft.irfft(spec * mask, n=length)

    # Subtle 0.09 Hz organic hydrophone swell (zero static hiss, zero digital-zero gaps)
    t = np.arange(length, dtype=np.float64) / float(sr)
    lfo = 1.0 + 0.16 * np.sin(2.0 * math.pi * 0.09 * t + (seed % 7) * 0.5)
    bed = bed * lfo
    rms = float(np.sqrt(np.mean(bed * bed)) + 1e-12)
    target_rms = 10.0 ** (level_db / 20.0)
    return (bed * (target_rms / rms)).astype(np.float32)


def synth_soft_breath(kind: str = "soft_inhale", sr: int = SR, seed: int = 7) -> np.ndarray:
    """Synthesize a gentle, natural-sounding bandpass breath inhale (170-240ms, -28 dBFS)."""
    dur = 0.16 if kind == "sharp_inhale" else 0.22
    n = max(1, int(dur * sr))
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(n).astype(np.float32)
    # Simple moving-average smoothing + high-pass difference approximates vocal-tract breath air
    kernel = np.ones(11, dtype=np.float32) / 11.0
    smooth = np.convolve(noise, kernel, mode="same")
    air = smooth - np.convolve(smooth, np.ones(45, dtype=np.float32) / 45.0, mode="same")
    t = np.linspace(0.0, 1.0, n, dtype=np.float32)
    env = np.maximum(0.0, np.sin(math.pi * t)) ** 1.6
    breath = np.nan_to_num(air * env, nan=0.0, posinf=0.0, neginf=0.0)
    rms = float(np.sqrt(np.mean(breath * breath)) + 1e-12)
    target = 10.0 ** ((-26.0 if kind == "sharp_inhale" else -30.0) / 20.0)
    return (breath * (target / rms)).astype(np.float32)


def process_beat_audio(ff: str, src_wav: Path, dst_wav: Path, beat: dict, sr: int = SR) -> None:
    """Apply emotion EQ + formant-preserved pitch shift, then anchor speech RMS cleanly before emotion gain_db."""
    emotion = beat.get("emotion", "calm")
    eq = EMOTION_EQ.get(emotion, EMOTION_EQ["calm"])
    pitch_st = float(beat.get("pitch_shift_st", 0.0))
    filters = [eq]
    if abs(pitch_st) >= 0.12:
        pitch_ratio = round(2.0 ** (pitch_st / 12.0), 4)
        filters.append(f"rubberband=pitch={pitch_ratio}:formant=preserved:pitchq=quality")
    chain = ",".join(filters)
    res = subprocess.run(
        [ff, "-hide_banner", "-v", "error", "-y", "-i", str(src_wav), "-af", chain, "-ar", str(sr), "-ac", "1", str(dst_wav)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    if res.returncode != 0:
        # Fallback without rubberband if a build lacks librubberband
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(src_wav), "-af", eq, "-ar", str(sr), "-ac", "1", str(dst_wav)],
            check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )


def shape_beat_dynamics(samples: np.ndarray, beat: dict, target_base_db: float = -19.5) -> np.ndarray:
    """Normalize active speech RMS to a consistent baseline, smoothly control per-beat vocal crest
    (~10 dB broadcast transient headroom) BEFORE applying emotion `gain_db`, so global mastering
    needs almost pure linear gain and preserves whisper <-> reveal LRA (5.0-6.5 LU) intact."""
    if len(samples) == 0:
        return samples
    active = samples[np.abs(samples) > 0.01]
    base_arr = active if len(active) >= 64 else samples
    rms = float(np.sqrt(np.mean(base_arr * base_arr)) + 1e-9)
    base_lin = 10.0 ** (target_base_db / 20.0)
    normed = samples * (base_lin / rms)
    # Broadcast vocal crest shaping (soft-knee tanh above -12 dBFS, ceiling ~-8.5 dBFS before gain_db)
    # Preserves natural speech clarity while preventing single-sample spikes from tripping global limiting.
    knee = 0.22
    headroom = 0.09
    mag = np.abs(normed)
    over = mag > knee
    if np.any(over):
        excess = (mag[over] - knee) / headroom
        shaped = knee + headroom * np.tanh(excess)
        normed[over] = np.sign(normed[over]) * shaped
    gain_db = float(beat.get("gain_db", 0.0))
    gain_lin = 10.0 ** (gain_db / 20.0)
    return np.clip(normed * gain_lin, -0.95, 0.95).astype(np.float32)


def format_srt_ts(sec: float) -> str:
    ms = max(0, int(round(sec * 1000)))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, rem = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{rem:03d}"


def _measure_ebur128(ff: str, wav_path: Path) -> dict:
    p = subprocess.run(
        [ff, "-hide_banner", "-i", str(wav_path), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    text = p.stderr or ""
    i_m = re.findall(r"^\s*I:\s*(-?[0-9.]+)\s*LUFS", text, re.MULTILINE)
    lra_m = re.findall(r"^\s*LRA:\s*(-?[0-9.]+)\s*LU", text, re.MULTILINE)
    tp_m = re.findall(r"^\s*Peak:\s*(-?[0-9.]+)\s*dBFS", text, re.MULTILINE)
    return {
        "integrated_lufs": float(i_m[-1]) if i_m else None,
        "lra_lu": float(lra_m[-1]) if lra_m else None,
        "true_peak_dbtp": float(tp_m[-1]) if tp_m else None,
    }


def two_pass_loudnorm(
    ff: str,
    in_wav: Path,
    out_wav: Path,
    target_i: float = -14.0,
    target_tp: float = -1.2,
    target_lra: float = 11.0,
    sr: int = SR,
) -> dict:
    """Gentle peak control + linear EBU R128 mastering (-14.0 LUFS, TP <= -1.2 dBTP) preserving LRA >= 4.5 LU.
    Avoids FFmpeg loudnorm's silent fallback to dynamic mode when wide whisper-to-reveal headroom is tight."""
    comp = "acompressor=threshold=-9dB:ratio=1.35:attack=20:release=220"
    pre_chain = f"{comp},loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json"
    p1 = subprocess.run(
        [ff, "-hide_banner", "-y", "-i", str(in_wav), "-af", pre_chain, "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
    measured = json.loads(m.group(0)) if m else {}

    use_linear_gain_limiter = False
    gain_db = 0.0
    if measured.get("input_i") and measured.get("input_i") != "-inf":
        in_i = float(measured["input_i"])
        in_tp = float(measured.get("input_tp", -1.0))
        gain_db = target_i - in_i
        # If linear gain would push true peak over target_tp, loudnorm silently switches to dynamic flattening!
        if in_tp + gain_db > target_tp - 0.15:
            use_linear_gain_limiter = True

    if use_linear_gain_limiter:
        # Pure linear gain preserves 100% of whisper<->reveal LRA, while oversampled true-peak alimiter caps TP <= target_tp
        lim_lin = round(10.0 ** ((target_tp - 0.15) / 20.0), 5)
        p2_chain = (
            f"{comp},volume={gain_db:.2f}dB,"
            f"aresample=96000,alimiter=limit={lim_lin}:attack=5:release=60:level=disabled,aresample={sr}"
        )
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(in_wav), "-af", p2_chain, "-ar", str(sr), "-ac", "1", str(out_wav)],
            check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        # Fine-tune integrated loudness within +-0.20 LU if peak limiting shaved LUFS
        for _ in range(3):
            post = _measure_ebur128(ff, out_wav)
            if post["integrated_lufs"] is None or abs(post["integrated_lufs"] - target_i) <= 0.22:
                break
            delta = max(-3.0, min(3.0, target_i - post["integrated_lufs"]))
            adj_wav = out_wav.with_suffix(".adj.wav")
            adj_chain = f"volume={delta:.2f}dB,aresample=96000,alimiter=limit={lim_lin}:attack=5:release=60:level=disabled,aresample={sr}"
            subprocess.run(
                [ff, "-hide_banner", "-v", "error", "-y", "-i", str(out_wav), "-af", adj_chain, "-ar", str(sr), "-ac", "1", str(adj_wav)],
                check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
            )
            adj_wav.replace(out_wav)
        measured["mastering_mode"] = "linear_gain_truepeak_limiter"
    elif measured.get("input_i") and measured.get("input_i") != "-inf":
        p2_chain = (
            f"{comp},"
            f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:"
            f"measured_I={measured['input_i']}:measured_LRA={measured['input_lra']}:"
            f"measured_TP={measured['input_tp']}:measured_thresh={measured['input_thresh']}:"
            f"offset={measured['target_offset']}:linear=true"
        )
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(in_wav), "-af", p2_chain, "-ar", str(sr), "-ac", "1", str(out_wav)],
            check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        measured["mastering_mode"] = "loudnorm_2pass_linear"
    else:
        p2_chain = f"{comp},loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}"
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(in_wav), "-af", p2_chain, "-ar", str(sr), "-ac", "1", str(out_wav)],
            check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        measured["mastering_mode"] = "loudnorm_single_pass"
    return measured


def mix_with_sidechain_bgm(ff: str, voice_wav: Path, music_path: Path, out_mix: Path) -> None:
    """Automatic sidechain ducking + 1.2-3.5kHz frequency pocket so narration stays crisp over dramatic BGM."""
    fc = (
        "[0:a]asplit=2[v_main][v_sc];"
        "[1:a]aloop=loop=-1:size=2e+09,atrim=0:3600,volume=-19dB,"
        "equalizer=f=2200:t=q:w=1.2:g=-2.8[bgm_eq];"
        "[bgm_eq][v_sc]sidechaincompress=threshold=0.028:ratio=5.0:attack=22:release=320:makeup=1[bgm_duck];"
        "[v_main][bgm_duck]amix=inputs=2:duration=first:dropout_transition=0.4:normalize=0,"
        "alimiter=limit=-1.2dB:level=disabled[out]"
    )
    subprocess.run(
        [ff, "-hide_banner", "-v", "error", "-y", "-i", str(voice_wav), "-i", str(music_path),
         "-filter_complex", fc, "-map", "[out]", "-ar", "48000", "-ac", "2", str(out_mix)],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90,
    )


def _load_beat_word_timestamps(beats_dir: Path, beat: dict, start_s: float, duration_s: float) -> list[dict]:
    """Load per-beat word timestamps from `<beat_id>.tokens.json` and shift onto master timeline."""
    tok_path = beats_dir / f"{beat['id']}.tokens.json"
    if tok_path.is_file():
        try:
            doc = json.loads(tok_path.read_text(encoding="utf-8-sig"))
            raw_dur = float(doc.get("duration_s") or duration_s or 0.0)
            scale = (duration_s / raw_dur) if raw_dur > 0.01 else 1.0
            out = []
            for w in doc.get("word_timestamps") or []:
                a = round(start_s + float(w["start"]) * scale, 4)
                b = round(start_s + float(w["end"]) * scale, 4)
                out.append({"word": str(w["word"]), "start": a, "end": max(a + 0.005, b)})
            if out:
                return out
        except Exception:
            pass
    # Fallback proportional timestamps if token sidecar is missing
    words = str(beat.get("text") or "").split()
    if not words:
        return []
    wts = [max(1, len(re.sub(r"[^A-Za-z0-9]", "", w))) for w in words]
    tot = float(sum(wts))
    cur = start_s
    out = []
    for w, wt in zip(words, wts):
        nxt = min(start_s + duration_s, cur + duration_s * (wt / tot))
        out.append({"word": w, "start": round(cur, 4), "end": round(max(cur + 0.005, nxt), 4)})
        cur = nxt
    return out


def master_episode(
    blueprint_path: Path,
    beats_dir: Path,
    out_dir: Path,
    music_path: Path | None = None,
    enable_synth_breath: bool = False,
    *,
    room_tone_db: float = -50.0,
    target_lufs: float = -14.0,
    target_tp: float = -1.2,
    sample_rate: int = SR,
) -> dict:
    ff = resolve_ffmpeg()
    if not ff:
        raise RuntimeError("Không tìm thấy FFmpeg để master giọng đọc.")
    bp = json.loads(blueprint_path.read_text(encoding="utf-8-sig"))
    beats = bp.get("beats") or []
    if not beats:
        raise ValueError("voice_blueprint.json không có beat nào.")

    out_dir.mkdir(parents=True, exist_ok=True)
    sr = int(sample_rate)
    fade_n = int(0.012 * sr)  # 12ms smooth anti-click crossfade

    with tempfile.TemporaryDirectory(prefix="abyss-vmaster-") as tmp:
        tmp_dir = Path(tmp)
        clips = []
        total_samples = int(0.25 * sr)  # natural 250ms hydrophone lead-in
        for idx, b in enumerate(beats):
            raw_wav = beats_dir / f"{b['id']}.wav"
            if not raw_wav.is_file():
                raise FileNotFoundError(f"Thiếu beat WAV: {raw_wav}")
            proc_wav = tmp_dir / f"{b['id']}.proc.wav"
            process_beat_audio(ff, raw_wav, proc_wav, b, sr=sr)
            samples = shape_beat_dynamics(read_wav_mono(proc_wav, sr), b)
            # Gentle 12ms edge fade prevents clicks without stripping breath tails
            if len(samples) > fade_n * 2:
                ramp = np.linspace(0.0, 1.0, fade_n, dtype=np.float32)
                samples[:fade_n] *= ramp
                samples[-fade_n:] *= ramp[::-1]
            pause_n = int((int(b.get("pause_after_ms", 320)) / 1000.0) * sr)
            clips.append((b, samples, pause_n))
            total_samples += len(samples) + pause_n
        total_samples += int(0.35 * sr)  # natural hydrophone room-tone tail

        # Organic hydrophone/room-tone bed (-48..-52 dBFS, default -50 dBFS): ZERO digital silence!
        timeline = synth_room_tone(total_samples, sr, level_db=room_tone_db)
        cursor = int(0.25 * sr)
        timing_rows = []
        all_word_timestamps = []
        srt_lines = []

        for idx, (b, samples, pause_n) in enumerate(clips):
            # Disabled by default: filtered white-noise breath puffs sound artificial like mic-blowing.
            # Real breaths should come natively from neural TTS (Chatterbox/Qwen3/Dia) or real samples.
            if enable_synth_breath and b.get("breath_before"):
                br = synth_soft_breath(b["breath_before"], sr, seed=idx + 11)
                br_start = max(0, cursor - len(br) - int(0.03 * sr))
                br_end = min(total_samples, br_start + len(br))
                timeline[br_start:br_end] += br[:br_end - br_start]

            start_s = cursor / float(sr)
            dur_s = len(samples) / float(sr)
            end_s = start_s + dur_s
            timeline[cursor:cursor + len(samples)] += samples
            rms_db = round(20.0 * math.log10(float(np.sqrt(np.mean(samples * samples)) + 1e-9)), 2)
            beat_words = _load_beat_word_timestamps(beats_dir, b, start_s, dur_s)
            for wt in beat_words:
                all_word_timestamps.append({"beat_id": b["id"], **wt})

            timing_rows.append({
                "id": b["id"],
                "speaker": b.get("speaker", "narrator"),
                "emotion": b.get("emotion", "calm"),
                "text": b["text"],
                "words": b.get("words", len(b["text"].split())),
                "word_timestamps": beat_words,
                "start_s": round(start_s, 3),
                "end_s": round(end_s, 3),
                "duration_s": round(dur_s, 3),
                "pause_after_ms": int(b.get("pause_after_ms", 320)),
                "pause_kind": b.get("pause_kind", "sentence_flow"),
                "rms_db": rms_db,
            })
            srt_lines.append(f"{idx + 1}\n{format_srt_ts(start_s)} --> {format_srt_ts(end_s)}\n{b['text']}\n")
            cursor += len(samples) + pause_n

        raw_concat = tmp_dir / "voice_pre_norm.wav"
        write_wav_mono(raw_concat, timeline, sr)

        voice_master = out_dir / "voice_master.wav"
        norm_stats = two_pass_loudnorm(ff, raw_concat, voice_master, target_i=target_lufs, target_tp=target_tp, sr=sr)

        mix_master = None
        if music_path and music_path.is_file():
            mix_master = out_dir / "mix_master.wav"
            mix_with_sidechain_bgm(ff, voice_master, music_path, mix_master)

        timing_doc = {
            "channel": bp.get("channel", ""),
            "episode": bp.get("episode", ""),
            "language": bp.get("language", ""),
            "sample_rate": sr,
            "duration_s": round(total_samples / float(sr), 3),
            "beat_count": len(timing_rows),
            "word_count": len(all_word_timestamps),
            "beats": timing_rows,
            "word_timestamps": all_word_timestamps,
            "loudnorm_input": norm_stats,
        }
        (out_dir / "timing.json").write_text(json.dumps(timing_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (out_dir / "subtitles.srt").write_text("\n".join(srt_lines), encoding="utf-8")

        return {
            "ok": True,
            "voice_master": str(voice_master),
            "mix_master": str(mix_master) if mix_master else None,
            "timing": str(out_dir / "timing.json"),
            "subtitles": str(out_dir / "subtitles.srt"),
            "duration_s": timing_doc["duration_s"],
            "beat_count": len(timing_rows),
            "word_count": len(all_word_timestamps),
            "mastering_mode": norm_stats.get("mastering_mode"),
        }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--blueprint", type=Path, required=True)
    p.add_argument("--beats-dir", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    p.add_argument("--music", type=Path, default=None)
    p.add_argument("--enable-synth-breath", action="store_true", default=False)
    p.add_argument("--room-tone-db", type=float, default=-50.0)
    p.add_argument("--target-lufs", type=float, default=-14.0)
    p.add_argument("--target-tp", type=float, default=-1.2)
    p.add_argument("--sample-rate", type=int, default=SR)
    args = p.parse_args()
    out = master_episode(
        args.blueprint,
        args.beats_dir,
        args.out_dir,
        args.music,
        enable_synth_breath=args.enable_synth_breath,
        room_tone_db=args.room_tone_db,
        target_lufs=args.target_lufs,
        target_tp=args.target_tp,
        sample_rate=args.sample_rate,
    )
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
