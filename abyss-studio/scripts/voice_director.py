"""Universal Expressive Voice Director for Abyss Studio (Multilingual, 0 USD).
Compiles raw or emotion-tagged narration scripts into beat-level `voice_blueprint.json`
with semantic pauses (80-950ms), emotional arc prosody, breath cues, and per-engine hints
for all 5 active channels + Channel #6 (Drama & Action)."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

EMOTION_PROFILES = {
    "calm": {
        "speed_mult": 0.99,
        "pitch_shift_st": 0.0,
        "gain_db": 0.0,
        "chatterbox": {"exaggeration": 0.48, "cfg_weight": 0.45},
        "qwen3_instruct": "Calm, clear documentary narrator, warm baritone, measured natural pacing",
        "azure_style": "narration-professional",
        "vieneu_tag": "",
    },
    "curious": {
        "speed_mult": 1.02,
        "pitch_shift_st": 0.28,
        "gain_db": 0.4,
        "chatterbox": {"exaggeration": 0.62, "cfg_weight": 0.40},
        "qwen3_instruct": "Intrigued and inquisitive storyteller, subtle upward inflection on key questions",
        "azure_style": "friendly",
        "vieneu_tag": "",
    },
    "tense": {
        "speed_mult": 0.93,
        "pitch_shift_st": -0.35,
        "gain_db": -2.2,
        "chatterbox": {"exaggeration": 0.72, "cfg_weight": 0.32},
        "qwen3_instruct": "Low tense suspenseful voice, tight articulation, deliberate dramatic weight",
        "azure_style": "unfriendly",
        "vieneu_tag": "[thở dài]",
    },
    "whisper": {
        "speed_mult": 0.89,
        "pitch_shift_st": -0.45,
        "gain_db": -5.5,
        "chatterbox": {"exaggeration": 0.68, "cfg_weight": 0.28},
        "qwen3_instruct": "Hushed, intimate close-mic whisper with audible breath and quiet urgency",
        "azure_style": "whispering",
        "vieneu_tag": "",
    },
    "urgent_action": {
        "speed_mult": 1.10,
        "pitch_shift_st": 0.42,
        "gain_db": 3.4,
        "chatterbox": {"exaggeration": 0.86, "cfg_weight": 0.35},
        "qwen3_instruct": "High-stakes urgent action delivery, crisp attack, accelerating breathless momentum",
        "azure_style": "excited",
        "vieneu_tag": "",
    },
    "warm_reveal": {
        "speed_mult": 0.95,
        "pitch_shift_st": 0.15,
        "gain_db": -1.4,
        "chatterbox": {"exaggeration": 0.65, "cfg_weight": 0.36},
        "qwen3_instruct": "Warm, empathetic emotional reveal, gentle resonance and unhurried phrasing",
        "azure_style": "hopeful",
        "vieneu_tag": "",
    },
    "gruff_anger": {
        "speed_mult": 1.05,
        "pitch_shift_st": -0.50,
        "gain_db": 3.6,
        "chatterbox": {"exaggeration": 0.92, "cfg_weight": 0.30},
        "qwen3_instruct": "Gritty, intense confrontational drama voice, sharp consonants and controlled anger",
        "azure_style": "angry",
        "vieneu_tag": "[hắng giọng]",
    },
    "comedic_dry": {
        "speed_mult": 1.04,
        "pitch_shift_st": 0.35,
        "gain_db": 0.8,
        "chatterbox": {"exaggeration": 0.74, "cfg_weight": 0.42},
        "qwen3_instruct": "Playful, dry comedic timing with crisp punchline lifts and lively rhythm",
        "azure_style": "cheerful",
        "vieneu_tag": "[cười]",
    },
}

CHANNEL_PRESETS = {
    "abyss-fieldnotes": {
        "language": "en-US",
        "default_emotion": "curious",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.4,
        "qa_min_lra": 5.0,
        "qa_min_rate_cv": 0.10,
        "pause_scale": 1.05,
    },
    "weather-casebook": {
        "language": "en-US",
        "default_emotion": "tense",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.5,
        "qa_min_lra": 5.5,
        "qa_min_rate_cv": 0.11,
        "pause_scale": 1.08,
    },
    "second-bell": {
        "language": "en-US",
        "default_emotion": "warm_reveal",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.6,
        "qa_min_lra": 5.5,
        "qa_min_rate_cv": 0.12,
        "pause_scale": 1.15,
    },
    "robolox": {
        "language": "vi-VN",
        "default_emotion": "comedic_dry",
        "voice_engine_laptop": "vieneu_tts",
        "voice_engine_pc247": "f5_tts_vi",
        "fallback_engine": "f5_tts_vi",
        "qa_min_stsd": 3.2,
        "qa_min_lra": 5.5,
        "qa_min_rate_cv": 0.12,
        "pause_scale": 0.92,
    },
    "pip-and-plunk": {
        "language": "en-US",
        "default_emotion": "curious",
        "voice_engine_laptop": "kokoro_blend",
        "voice_engine_pc247": "kokoro_blend",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.2,
        "qa_min_lra": 4.5,
        "qa_min_rate_cv": 0.10,
        "pause_scale": 0.95,
    },
    "drama-action": {
        "language": "en-US",
        "default_emotion": "tense",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "dia_16b",
        "qa_min_stsd": 3.4,
        "qa_min_lra": 6.5,
        "qa_min_rate_cv": 0.15,
        "pause_scale": 1.0,
    },
}

PAUSE_MS = {
    "action_snap": 130,
    "comma_breath": 210,
    "sentence_flow": 340,
    "pivot_tension": 560,
    "dramatic_reveal": 820,
}

TAG_RE = re.compile(r"\[(?P<tag>calm|curious|tense|whisper|urgent_action|warm_reveal|gruff_anger|comedic_dry)\]", re.IGNORECASE)
SPEAKER_RE = re.compile(r"^\[(?P<spk>[A-Za-z0-9_-]{1,24})\]\s*")
PAUSE_TAG_RE = re.compile(r"\[pause\s+(\d{2,4})\s*ms\]", re.IGNORECASE)
PIVOT_WORDS_RE = re.compile(
    r"^(?:but|except|then|suddenly|yet|however|until|instead|still|nhưng|thế nhưng|đột nhiên|bất ngờ|cho đến khi|chỉ có điều)\b",
    re.IGNORECASE,
)
URGENT_RE = re.compile(
    r"\b(?:run|now|fast|explode|crash|alarm|shatter|sprint|impact|dead|vanished|chạy|ngay lập tức|nổ|sập|báo động|biến mất|khẩn cấp|chết)\b",
    re.IGNORECASE,
)
WHISPER_RE = re.compile(
    r"\b(?:whisper|silent|silence|quiet|secret|nobody|shadow|darkness|thì thầm|im lặng|bí mật|bóng tối|không ai|lặng thinh)\b",
    re.IGNORECASE,
)
WARM_RE = re.compile(
    r"\b(?:remember|home|heart|mother|father|finally|promise|smile|nhớ|gia đình|trái tim|cuối cùng|lời hứa|mỉm cười|ấm áp)\b",
    re.IGNORECASE,
)


def split_semantic_beats(text: str, max_words: int = 18) -> list[str]:
    """Break paragraphs into natural 6-18 word storytelling beats instead of flat walls of text."""
    clean = re.sub(r"\r\n?", "\n", text).strip()
    raw_lines = [ln.strip() for ln in re.split(r"\n+", clean) if ln.strip()]
    beats = []
    for line in raw_lines:
        # Preserve explicit speaker prefix across line
        spk_m = SPEAKER_RE.match(line)
        spk_prefix = spk_m.group(0) if spk_m else ""
        body = line[len(spk_prefix):].strip() if spk_prefix else line
        # Sentence split keeping punctuation
        sentences = [s.strip() for s in re.split(r"(?<=[.!?…])\s+", body) if s.strip()]
        for sent in sentences:
            words = sent.split()
            if len(words) <= max_words:
                beats.append((spk_prefix + sent).strip())
                continue
            # Split long sentences cleanly at clause boundaries (, ; — :)
            clauses = [c.strip() for c in re.split(r"(?<=[,;—–:])\s+", sent) if c.strip()]
            buf = ""
            for cl in clauses:
                candidate = (buf + " " + cl).strip() if buf else cl
                if len(candidate.split()) > max_words and buf:
                    beats.append((spk_prefix + buf).strip())
                    buf = cl
                else:
                    buf = candidate
            if buf:
                beats.append((spk_prefix + buf).strip())
    return beats


def infer_emotion(text: str, idx: int, total: int, default_emotion: str) -> str:
    if WHISPER_RE.search(text):
        return "whisper"
    if "!" in text or URGENT_RE.search(text):
        return "urgent_action"
    if text.endswith("?"):
        return "curious"
    if PIVOT_WORDS_RE.search(text) or "..." in text or "…" in text:
        return "tense"
    if WARM_RE.search(text) or idx == total - 1:
        return "warm_reveal"
    if idx == 0:
        return "curious" if default_emotion == "calm" else default_emotion
    # Alternate subtly so adjacent beats never lock into identical prosody
    cycle = [default_emotion, "calm", "curious", "tense"]
    return cycle[idx % len(cycle)]


def infer_pause(text: str, emotion: str, next_text: str, pause_scale: float) -> tuple[str, int]:
    if emotion == "urgent_action" and len(text.split()) <= 10:
        kind = "action_snap"
    elif text.endswith("?") or text.endswith("...") or text.endswith("…"):
        kind = "dramatic_reveal"
    elif next_text and PIVOT_WORDS_RE.search(next_text):
        kind = "pivot_tension"
    elif text.endswith((",", ";", ":", "—", "–")):
        kind = "comma_breath"
    elif emotion == "whisper":
        kind = "dramatic_reveal"
    else:
        kind = "sentence_flow"
    ms = int(round(PAUSE_MS[kind] * pause_scale))
    return kind, max(80, min(1100, ms))


def compile_blueprint(
    text: str,
    *,
    channel: str = "abyss-fieldnotes",
    episode: str = "EP01",
    language: str | None = None,
    speaker: str = "narrator",
) -> dict:
    preset = CHANNEL_PRESETS.get(channel, CHANNEL_PRESETS["abyss-fieldnotes"])
    lang = language or preset["language"]
    pause_scale = float(preset.get("pause_scale", 1.0))
    raw_beats = split_semantic_beats(text)
    total = max(1, len(raw_beats))

    beats = []
    for i, raw in enumerate(raw_beats):
        cur_speaker = speaker
        line = raw
        spk_m = SPEAKER_RE.match(line)
        if spk_m and spk_m.group("spk").lower() not in EMOTION_PROFILES:
            cur_speaker = spk_m.group("spk")
            line = line[spk_m.end():].strip()

        explicit_emotion = None
        tag_m = TAG_RE.search(line)
        if tag_m:
            explicit_emotion = tag_m.group("tag").lower()
            line = TAG_RE.sub("", line).strip()

        explicit_pause = None
        p_m = PAUSE_TAG_RE.search(line)
        if p_m:
            explicit_pause = int(p_m.group(1))
            line = PAUSE_TAG_RE.sub("", line).strip()

        if not line:
            continue

        next_raw = raw_beats[i + 1] if i + 1 < len(raw_beats) else ""
        next_clean = TAG_RE.sub("", SPEAKER_RE.sub("", next_raw)).strip()
        emotion = explicit_emotion or infer_emotion(line, i, total, preset["default_emotion"])
        prof = EMOTION_PROFILES[emotion]

        pause_kind, pause_ms = infer_pause(line, emotion, next_clean, pause_scale)
        if explicit_pause is not None:
            pause_ms = explicit_pause
            pause_kind = "explicit"

        # Deterministic micro-variation (+-2.5% speed) so consecutive beats feel human
        h_byte = hashlib.sha256(f"{episode}:{i}:{line}".encode("utf-8")).digest()[0]
        micro_speed = ((h_byte % 5) - 2) * 0.012
        speed_mult = round(max(0.84, min(1.16, prof["speed_mult"] + micro_speed)), 3)

        breath_before = None
        if i > 0 and (emotion in ("whisper", "tense", "warm_reveal") or len(line.split()) >= 12):
            breath_before = "sharp_inhale" if emotion == "urgent_action" else "soft_inhale"

        beat_id = f"b{i + 1:03d}"
        beats.append({
            "id": beat_id,
            "speaker": cur_speaker,
            "text": line,
            "words": len(line.split()),
            "emotion": emotion,
            "intensity": round(0.85 if emotion in ("urgent_action", "gruff_anger", "whisper") else 0.65, 2),
            "speed_mult": speed_mult,
            "pitch_shift_st": prof["pitch_shift_st"],
            "gain_db": prof["gain_db"],
            "pause_after_ms": pause_ms,
            "pause_kind": pause_kind,
            "breath_before": breath_before,
            "ref_audio_hint": f"assets/voice-banks/{channel}/{cur_speaker}/{emotion}.wav",
            "engine_hints": {
                "chatterbox": prof["chatterbox"],
                "qwen3_instruct": prof["qwen3_instruct"],
                "azure_style": prof["azure_style"],
                "vieneu_tag": prof["vieneu_tag"],
            },
        })

    return {
        "schema_version": "1.0",
        "channel": channel,
        "episode": episode,
        "language": lang,
        "preset": preset,
        "beat_count": len(beats),
        "distinct_emotions": sorted({b["emotion"] for b in beats}),
        "distinct_pause_kinds": sorted({b["pause_kind"] for b in beats}),
        "beats": beats,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--channel", default="abyss-fieldnotes")
    p.add_argument("--episode", default="EP01")
    p.add_argument("--language", default=None)
    p.add_argument("--speaker", default="narrator")
    p.add_argument("--input", type=Path, default=None, help="Input text/markdown script file")
    p.add_argument("--text", default="", help="Inline script text")
    p.add_argument("--output", type=Path, default=None, help="Write voice_blueprint.json")
    args = p.parse_args()

    src_text = args.input.read_text(encoding="utf-8-sig") if args.input else args.text
    if not src_text.strip():
        raise SystemExit("Cần truyền --input <file> hoặc --text <nội dung>.")
    bp = compile_blueprint(src_text, channel=args.channel, episode=args.episode, language=args.language, speaker=args.speaker)
    out_json = json.dumps(bp, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(out_json, encoding="utf-8")
    sys.stdout.write(out_json)


if __name__ == "__main__":
    main()
