"""Cinematic Expressive Voice Mastering Engine (0 USD, FFmpeg + NumPy).
Eliminates robotic digital-zero silences and flat loudness by combining:
  - Per-beat emotion EQ, gain contrast (whisper <-> action), & optional formant-preserved rubberband shaping
  - Continuous -54 dBFS studio room-tone glue + natural soft breath cues + 12ms crossfades
  - Optional automatic sidechain ducking + vocal frequency-pocket EQ for background music
  - 2-pass linear EBU R128 loudnorm (-14 LUFS, -1.2 dBTP, preserving LRA 6-9 LU)."""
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


def synth_room_tone(length: int, sr: int = SR, level_db: float = -54.0, seed: int = 42) -> np.ndarray:
    """Warm brown-tinted studio air floor (-54 dBFS) so there is NEVER dead digital zero."""
    rng = np.random.default_rng(seed)
    white = rng.standard_normal(length).astype(np.float32)
    # 1-pole lowpass smooths harsh white hiss into warm mic-preamp studio air
    out = np.empty_like(white)
    alpha = 0.08
    acc = 0.0
    for i in range(length):
        acc = (1.0 - alpha) * acc + alpha * float(white[i])
        out[i] = acc
    rms = float(np.sqrt(np.mean(out * out)) + 1e-12)
    target_rms = 10.0 ** (level_db / 20.0)
    return (out * (target_rms / rms)).astype(np.float32)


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


def process_beat_audio(ff: str, src_wav: Path, dst_wav: Path, beat: dict) -> None:
    emotion = beat.get("emotion", "calm")
    eq = EMOTION_EQ.get(emotion, EMOTION_EQ["calm"])
    gain_db = float(beat.get("gain_db", 0.0))
    pitch_st = float(beat.get("pitch_shift_st", 0.0))
    filters = [eq]
    if abs(pitch_st) >= 0.12:
        pitch_ratio = round(2.0 ** (pitch_st / 12.0), 4)
        filters.append(f"rubberband=pitch={pitch_ratio}:formant=preserved:pitchq=quality")
    if abs(gain_db) >= 0.05:
        filters.append(f"volume={gain_db:.2f}dB")
    chain = ",".join(filters)
    res = subprocess.run(
        [ff, "-hide_banner", "-v", "error", "-y", "-i", str(src_wav), "-af", chain, "-ar", str(SR), "-ac", "1", str(dst_wav)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    if res.returncode != 0:
        # Fallback without rubberband if a build lacks librubberband
        fallback = eq + (f",volume={gain_db:.2f}dB" if abs(gain_db) >= 0.05 else "")
        subprocess.run(
            [ff, "-hide_banner", "-v", "error", "-y", "-i", str(src_wav), "-af", fallback, "-ar", str(SR), "-ac", "1", str(dst_wav)],
            check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )


def format_srt_ts(sec: float) -> str:
    ms = max(0, int(round(sec * 1000)))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, rem = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{rem:03d}"


def two_pass_loudnorm(ff: str, in_wav: Path, out_wav: Path, target_i: float = -14.0, target_tp: float = -1.2, target_lra: float = 11.0) -> dict:
    # Gentle top-end peak taming ONLY (threshold -13dB, ratio 1.6) so whispers stay quiet and climaxes punch!
    pre_chain = f"acompressor=threshold=-13dB:ratio=1.6:attack=20:release=220,loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json"
    p1 = subprocess.run(
        [ff, "-hide_banner", "-y", "-i", str(in_wav), "-af", pre_chain, "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
    measured = json.loads(m.group(0)) if m else {}
    if measured.get("input_i") and measured.get("input_i") != "-inf":
        p2_chain = (
            "acompressor=threshold=-13dB:ratio=1.6:attack=20:release=220,"
            f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:"
            f"measured_I={measured['input_i']}:measured_LRA={measured['input_lra']}:"
            f"measured_TP={measured['input_tp']}:measured_thresh={measured['input_thresh']}:"
            f"offset={measured['target_offset']}:linear=true"
        )
    else:
        p2_chain = f"acompressor=threshold=-13dB:ratio=1.6:attack=20:release=220,loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}"
    subprocess.run(
        [ff, "-hide_banner", "-v", "error", "-y", "-i", str(in_wav), "-af", p2_chain, "-ar", str(SR), "-ac", "1", str(out_wav)],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    return measured


def mix_with_sidechain_bgm(ff: str, voice_wav: Path, music_path: Path, out_mix: Path) -> None:
    """Automatic sidechain ducking + 1.2-3.5kHz frequency pocket so narration stays crisp over dramatic BGM."""
    fc = (
        "[0:a]asplit=2[v_main][v_sc];"
        "[1:a]aloop=loop=-1:size=2e+09,atrim=0:3600,volume=-15dB,"
        "equalizer=f=2200:t=q:w=1.2:g=-2.8[bgm_eq];"
        "[bgm_eq][v_sc]sidechaincompress=threshold=0.03:ratio=5.5:attack=25:release=340:makeup=1[bgm_duck];"
        "[v_main][bgm_duck]amix=inputs=2:duration=first:dropout_transition=0.4:normalize=0,"
        "alimiter=limit=-1.2dB[out]"
    )
    subprocess.run(
        [ff, "-hide_banner", "-v", "error", "-y", "-i", str(voice_wav), "-i", str(music_path),
         "-filter_complex", fc, "-map", "[out]", "-ar", "48000", "-ac", "2", str(out_mix)],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90,
    )


def master_episode(blueprint_path: Path, beats_dir: Path, out_dir: Path, music_path: Path | None = None, enable_synth_breath: bool = False) -> dict:
    ff = resolve_ffmpeg()
    if not ff:
        raise RuntimeError("Không tìm thấy FFmpeg để master giọng đọc.")
    bp = json.loads(blueprint_path.read_text(encoding="utf-8-sig"))
    beats = bp.get("beats") or []
    if not beats:
        raise ValueError("voice_blueprint.json không có beat nào.")

    out_dir.mkdir(parents=True, exist_ok=True)
    fade_n = int(0.012 * SR)  # 12ms smooth anti-click crossfade

    with tempfile.TemporaryDirectory(prefix="abyss-vmaster-") as tmp:
        tmp_dir = Path(tmp)
        clips = []
        total_samples = int(0.25 * SR)  # natural 250ms studio lead-in
        for idx, b in enumerate(beats):
            raw_wav = beats_dir / f"{b['id']}.wav"
            if not raw_wav.is_file():
                raise FileNotFoundError(f"Thiếu beat WAV: {raw_wav}")
            proc_wav = tmp_dir / f"{b['id']}.proc.wav"
            process_beat_audio(ff, raw_wav, proc_wav, b)
            samples = read_wav_mono(proc_wav, SR)
            # Gentle 12ms edge fade prevents clicks without stripping breath tails
            if len(samples) > fade_n * 2:
                ramp = np.linspace(0.0, 1.0, fade_n, dtype=np.float32)
                samples[:fade_n] *= ramp
                samples[-fade_n:] *= ramp[::-1]
            pause_n = int((int(b.get("pause_after_ms", 320)) / 1000.0) * SR)
            clips.append((b, samples, pause_n))
            total_samples += len(samples) + pause_n
        total_samples += int(0.35 * SR)  # natural room-tone tail

        # Ultra-quiet -60 dBFS studio room-tone bed (ZERO digital silence, ZERO audible hiss)
        timeline = synth_room_tone(total_samples, SR, level_db=-60.0)
        cursor = int(0.25 * SR)
        timing_rows = []
        srt_lines = []

        for idx, (b, samples, pause_n) in enumerate(clips):
            # Disabled by default: filtered white-noise breath puffs sound artificial like mic-blowing.
            # Real breaths should come natively from neural TTS (Chatterbox/Qwen3/Dia) or real samples.
            if enable_synth_breath and b.get("breath_before"):
                br = synth_soft_breath(b["breath_before"], SR, seed=idx + 11)
                br_start = max(0, cursor - len(br) - int(0.03 * SR))
                br_end = min(total_samples, br_start + len(br))
                timeline[br_start:br_end] += br[:br_end - br_start]

            start_s = cursor / SR
            end_s = (cursor + len(samples)) / SR
            timeline[cursor:cursor + len(samples)] += samples
            rms_db = round(20.0 * math.log10(float(np.sqrt(np.mean(samples * samples)) + 1e-9)), 2)

            timing_rows.append({
                "id": b["id"],
                "speaker": b.get("speaker", "narrator"),
                "emotion": b.get("emotion", "calm"),
                "text": b["text"],
                "words": b.get("words", len(b["text"].split())),
                "start_s": round(start_s, 3),
                "end_s": round(end_s, 3),
                "duration_s": round(end_s - start_s, 3),
                "pause_after_ms": int(b.get("pause_after_ms", 320)),
                "pause_kind": b.get("pause_kind", "sentence_flow"),
                "rms_db": rms_db,
            })
            srt_lines.append(f"{idx + 1}\n{format_srt_ts(start_s)} --> {format_srt_ts(end_s)}\n{b['text']}\n")
            cursor += len(samples) + pause_n

        raw_concat = tmp_dir / "voice_pre_norm.wav"
        write_wav_mono(raw_concat, timeline, SR)

        voice_master = out_dir / "voice_master.wav"
        norm_stats = two_pass_loudnorm(ff, raw_concat, voice_master)

        mix_master = None
        if music_path and music_path.is_file():
            mix_master = out_dir / "mix_master.wav"
            mix_with_sidechain_bgm(ff, voice_master, music_path, mix_master)

        timing_doc = {
            "channel": bp.get("channel", ""),
            "episode": bp.get("episode", ""),
            "language": bp.get("language", ""),
            "duration_s": round(total_samples / SR, 3),
            "beat_count": len(timing_rows),
            "beats": timing_rows,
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
        }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--blueprint", type=Path, required=True)
    p.add_argument("--beats-dir", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    p.add_argument("--music", type=Path, default=None)
    args = p.parse_args()
    out = master_episode(args.blueprint, args.beats_dir, args.out_dir, args.music)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
