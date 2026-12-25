"""Zero-Re-Render CAS Multi-Language Localization Planner & 9:16 Shorts Repurposing Extractor (0 USD local default)."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT

SUPPORTED_MARKETS = {
    "es-ES": {"name": "Spanish (ES/LATAM)", "local_tts": "kokoro-82m/cosyvoice"},
    "pt-BR": {"name": "Portuguese (BR)", "local_tts": "kokoro-82m/cosyvoice"},
    "de-DE": {"name": "German", "local_tts": "kokoro-82m/piper"},
    "fr-FR": {"name": "French", "local_tts": "kokoro-82m/piper"},
    "ja-JP": {"name": "Japanese", "local_tts": "kokoro-82m/cosyvoice"},
    "ko-KR": {"name": "Korean", "local_tts": "cosyvoice/f5"},
    "vi-VN": {"name": "Vietnamese", "local_tts": "f5-vivoice"},
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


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
    raise FileNotFoundError("FFmpeg not found.")


def localize_plan(channel: str, episode: str, master_mp4: Path, markets: list[str], data_root: Path, paid_dubbing_enabled: bool = False) -> dict:
    master = master_mp4.resolve()
    if not master.is_file():
        raise FileNotFoundError(f"Master MP4 not found: {master}")
    master_sha = sha256_file(master)
    captions = [p.name for p in sorted(master.parent.glob("*")) if p.suffix.lower() in (".srt", ".vtt", ".lrc", ".ass")]

    targets = []
    for code in markets:
        info = SUPPORTED_MARKETS.get(code)
        if not info:
            raise ValueError(f"Unsupported locale: {code}")
        targets.append({
            "locale": code,
            "name": info["name"],
            "reuse_video_cas_sha256": master_sha,
            "re_render_footage": False,
            "steps": [
                "demucs_stem_split_preserve_sfx_bgm",
                "whisperx_word_align_source",
                "codex_glossary_translate_adapt",
                f"tts_synthesize ({'elevenlabs_v2' if paid_dubbing_enabled else info['local_tts']})",
                "hyperframes_localized_hud_overlay_only",
                "qa_funnel_verify",
            ],
            "paid_dubbing_adapter": "enabled" if paid_dubbing_enabled else "disabled_by_0usd_policy",
        })

    plan = {
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "channel": channel,
        "episode": episode,
        "master_mp4": str(master),
        "master_sha256": master_sha,
        "master_bytes": master.stat().st_size,
        "source_captions": captions,
        "paid_dubbing_enabled": bool(paid_dubbing_enabled),
        "targets": targets,
    }
    out_path = data_root / "data/multiplier" / f"{channel}-{episode}-localization.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return plan


def resolve_ffprobe() -> str | None:
    explicit = os.environ.get("FFPROBE_PATH")
    if explicit and Path(explicit).is_file():
        return explicit
    local = CODE_ROOT / "tools/ffmpeg-nvenc/ffprobe.exe"
    if local.is_file():
        return str(local)
    return shutil.which("ffprobe")


def probe_audio_language(master: Path) -> str | None:
    ffprobe = resolve_ffprobe()
    if not ffprobe:
        return None
    try:
        res = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream_tags=language", "-of", "default=noprint_wrappers=1:nokey=1", str(master)],
            capture_output=True, text=True, timeout=10,
        )
        lang = (res.stdout or "").strip().lower()
        if lang and lang != "und" and len(lang) <= 8:
            return lang
    except Exception:
        pass
    return None


def extract_short(
    master_mp4: Path,
    start_s: float,
    duration_s: float,
    out_mp4: Path,
    mode: str = "center-crop",
    width: int = 1080,
    height: int = 1920,
    audio_lang: str | None = None,
) -> dict:
    master = master_mp4.resolve()
    if not master.is_file():
        raise FileNotFoundError(f"Master MP4 not found: {master}")
    if duration_s <= 0 or duration_s > 180:
        raise ValueError("Shorts/Reels duration must be > 0 and <= 180 seconds.")
    ffmpeg = resolve_ffmpeg()
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    effective_lang = (audio_lang or "").strip().lower() or probe_audio_language(master) or "eng"

    common_out_flags = [
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
        "-g", "60", "-sc_threshold", "0",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
        "-map_metadata", "-1",
        "-metadata:s:a:0", f"language={effective_lang}",
        "-movflags", "+faststart+write_colr", "-use_editlist", "0",
        str(out_mp4),
    ]

    rec709_tail = "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"

    if mode == "cinema-band":
        # Preserves full 16:9 maps/HUDs inside the safe window y:280..940 on a #060A10 dark cinema backdrop.
        band_top = round(height * 280 / 1920)
        band_h = round(height * 660 / 1920)
        vf = (
            f"scale={width}:{band_h}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:{band_top}+({band_h}-ih)/2:color=#060A10,"
            f"{rec709_tail}"
        )
        cmd = [
            ffmpeg, "-y", "-v", "error", "-ss", str(start_s), "-t", str(duration_s), "-i", str(master),
            "-vf", vf, *common_out_flags,
        ]
    elif mode == "blur-bg":
        vf = (
            f"split[bg][fg];"
            f"[bg]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},boxblur=20:10[bgb];"
            f"[fg]scale={width}:-2:force_original_aspect_ratio=decrease[fgs];"
            f"[bgb][fgs]overlay=(W-w)/2:(H-h)/2,{rec709_tail}"
        )
        cmd = [
            ffmpeg, "-y", "-v", "error", "-ss", str(start_s), "-t", str(duration_s), "-i", str(master),
            "-filter_complex", vf, *common_out_flags,
        ]
    else:
        vf = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},{rec709_tail}"
        cmd = [
            ffmpeg, "-y", "-v", "error", "-ss", str(start_s), "-t", str(duration_s), "-i", str(master),
            "-vf", vf, *common_out_flags,
        ]

    res = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg Short extraction failed: {res.stderr.strip()}")
    return {
        "ok": True,
        "output": str(out_mp4),
        "sha256": sha256_file(out_mp4),
        "bytes": out_mp4.stat().st_size,
        "start_s": start_s,
        "duration_s": duration_s,
        "resolution": f"{width}x{height}",
        "mode": mode,
        "audio_lang": effective_lang,
        "fb_reels_over_88s": bool(duration_s > 88),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    lp = sub.add_parser("localize-plan")
    lp.add_argument("channel")
    lp.add_argument("episode")
    lp.add_argument("master", type=Path)
    lp.add_argument("--markets", default="es-ES,pt-BR,de-DE,ja-JP")
    lp.add_argument("--data-root", type=Path, default=DATA_ROOT)
    lp.add_argument("--paid-dubbing-enabled", action="store_true")

    es = sub.add_parser("extract-short")
    es.add_argument("master", type=Path)
    es.add_argument("--start", type=float, default=0.0)
    es.add_argument("--duration", type=float, required=True)
    es.add_argument("--out", type=Path, required=True)
    es.add_argument("--mode", default="center-crop", choices=("center-crop", "blur-bg", "cinema-band"))
    es.add_argument("--width", type=int, default=1080)
    es.add_argument("--height", type=int, default=1920)
    es.add_argument("--audio-lang", default=None)

    args = p.parse_args()
    if args.cmd == "localize-plan":
        markets = [m.strip() for m in args.markets.split(",") if m.strip()]
        out = localize_plan(args.channel, args.episode, args.master, markets, args.data_root, args.paid_dubbing_enabled)
    elif args.cmd == "extract-short":
        out = extract_short(args.master, args.start, args.duration, args.out, args.mode, args.width, args.height, args.audio_lang)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
