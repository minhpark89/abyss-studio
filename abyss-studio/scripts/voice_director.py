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
    # 5 Deep-Sea Documentary Beat Profiles (Abyss Fieldnotes Wave 2)
    "whisper_intrigue": {
        "speed_mult": 0.90,
        "pitch_shift_st": -0.40,
        "gain_db": -4.8,
        "chatterbox": {"exaggeration": 0.66, "cfg_weight": 0.30},
        "qwen3_instruct": "Hushed, close-mic documentary intrigue, low breathy restraint opening a deep-sea mystery",
        "azure_style": "whispering",
        "vieneu_tag": "",
    },
    "forensic_clarity": {
        "speed_mult": 1.00,
        "pitch_shift_st": 0.0,
        "gain_db": 0.0,
        "chatterbox": {"exaggeration": 0.50, "cfg_weight": 0.45},
        "qwen3_instruct": "Crisp, measured forensic documentary narrator delivering coordinates, dates, and physical evidence",
        "azure_style": "narration-professional",
        "vieneu_tag": "",
    },
    "escalating_tension": {
        "speed_mult": 0.94,
        "pitch_shift_st": -0.25,
        "gain_db": -1.8,
        "chatterbox": {"exaggeration": 0.72, "cfg_weight": 0.34},
        "qwen3_instruct": "Tight, escalating investigative suspense, deliberate articulation following clues into the dark",
        "azure_style": "unfriendly",
        "vieneu_tag": "",
    },
    "shock_reveal": {
        "speed_mult": 0.96,
        "pitch_shift_st": 0.30,
        "gain_db": 2.4,
        "chatterbox": {"exaggeration": 0.80, "cfg_weight": 0.35},
        "qwen3_instruct": "Emphatic, controlled documentary reveal punching clearly after a dramatic pause",
        "azure_style": "excited",
        "vieneu_tag": "",
    },
    "scale_wonder": {
        "speed_mult": 0.93,
        "pitch_shift_st": 0.15,
        "gain_db": 0.8,
        "chatterbox": {"exaggeration": 0.64, "cfg_weight": 0.38},
        "qwen3_instruct": "Resonant, awe-filled scientific narrator contrasting vast ocean scale and evolutionary wonder",
        "azure_style": "hopeful",
        "vieneu_tag": "",
    },
    # 5 Weather Documentary Beat Profiles (Weather Casebook Wave 3)
    "calm_briefing": {
        "speed_mult": 0.99,
        "pitch_shift_st": 0.0,
        "gain_db": 0.0,
        "chatterbox": {"exaggeration": 0.48, "cfg_weight": 0.45},
        "qwen3_instruct": "Calm, authoritative meteorology documentary narrator delivering timestamps, radar readings, and factual weather setup",
        "azure_style": "narration-professional",
        "vieneu_tag": "",
    },
    "radar_urgency": {
        "speed_mult": 1.04,
        "pitch_shift_st": 0.20,
        "gain_db": 1.4,
        "chatterbox": {"exaggeration": 0.76, "cfg_weight": 0.36},
        "qwen3_instruct": "Crisp, urgent weather-bulletin momentum tracking escalating warnings, wind speeds, and narrowing escape windows",
        "azure_style": "excited",
        "vieneu_tag": "",
    },
    "tension_build": {
        "speed_mult": 0.94,
        "pitch_shift_st": -0.25,
        "gain_db": -1.8,
        "chatterbox": {"exaggeration": 0.72, "cfg_weight": 0.34},
        "qwen3_instruct": "Tight, foreboding documentary suspense as barometric pressure drops, skies darken, and a storm closes in",
        "azure_style": "unfriendly",
        "vieneu_tag": "",
    },
    "impact_reveal": {
        "speed_mult": 0.96,
        "pitch_shift_st": 0.30,
        "gain_db": 2.6,
        "chatterbox": {"exaggeration": 0.82, "cfg_weight": 0.34},
        "qwen3_instruct": "Emphatic, controlled high-impact documentary reveal landing structural collapse or extreme wind measurements after a pause",
        "azure_style": "excited",
        "vieneu_tag": "",
    },
    "survival_weight": {
        "speed_mult": 0.90,
        "pitch_shift_st": -0.35,
        "gain_db": -4.2,
        "chatterbox": {"exaggeration": 0.64, "cfg_weight": 0.30},
        "qwen3_instruct": "Hushed, grave close-mic human gravitas honoring survivors, narrow escapes, and aftermath weight",
        "azure_style": "whispering",
        "vieneu_tag": "",
    },
    # 5 Neo-Noir Action Thriller Beat Profiles (Drama & Action Lab Wave 4)
    "noir_whisper": {
        "speed_mult": 0.89,
        "pitch_shift_st": -0.45,
        "gain_db": -5.0,
        "chatterbox": {"exaggeration": 0.68, "cfg_weight": 0.28},
        "qwen3_instruct": "Hushed, close-mic neo-noir thriller whisper with controlled suspense in dark stealth moments",
        "azure_style": "whispering",
        "vieneu_tag": "",
    },
    "tactical_brief": {
        "speed_mult": 1.00,
        "pitch_shift_st": -0.10,
        "gain_db": 0.0,
        "chatterbox": {"exaggeration": 0.56, "cfg_weight": 0.42},
        "qwen3_instruct": "Sharp, incisive tactical thriller narrator laying out layouts, countdowns, and dossiers with precision",
        "azure_style": "narration-professional",
        "vieneu_tag": "",
    },
    "confrontation_grit": {
        "speed_mult": 1.03,
        "pitch_shift_st": -0.45,
        "gain_db": 2.8,
        "chatterbox": {"exaggeration": 0.88, "cfg_weight": 0.32},
        "qwen3_instruct": "Gritty, low-register confrontational thriller delivery with sharp consonants and cold menace",
        "azure_style": "angry",
        "vieneu_tag": "[hắng giọng]",
    },
    "adrenaline_burst": {
        "speed_mult": 1.08,
        "pitch_shift_st": 0.36,
        "gain_db": 3.0,
        "chatterbox": {"exaggeration": 0.86, "cfg_weight": 0.34},
        "qwen3_instruct": "High-stakes urgent action momentum, rapid clean attack during breaches, ambushes, and escapes",
        "azure_style": "excited",
        "vieneu_tag": "",
    },
    "twist_gravitas": {
        "speed_mult": 0.93,
        "pitch_shift_st": 0.15,
        "gain_db": -1.6,
        "chatterbox": {"exaggeration": 0.66, "cfg_weight": 0.36},
        "qwen3_instruct": "Resonant, heavy emotional thriller reveal landing betrayal, witness truth, and hard consequence",
        "azure_style": "hopeful",
        "vieneu_tag": "",
    },
}

DEEP_SEA_PROFILES = (
    "whisper_intrigue",
    "forensic_clarity",
    "escalating_tension",
    "shock_reveal",
    "scale_wonder",
)

WEATHER_PROFILES = (
    "calm_briefing",
    "radar_urgency",
    "tension_build",
    "impact_reveal",
    "survival_weight",
)

DRAMA_PROFILES = (
    "noir_whisper",
    "tactical_brief",
    "confrontation_grit",
    "adrenaline_burst",
    "twist_gravitas",
)

CHANNEL_PRESETS = {
    "abyss-fieldnotes": {
        "language": "en-US",
        "default_emotion": "forensic_clarity",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.4,
        "qa_min_lra": 4.5,
        "qa_min_rate_cv": 0.10,
        "pause_scale": 1.05,
        "use_deep_sea_profiles": True,
        "intro_fast_window_s": 30.0,
    },
    "weather-casebook": {
        "language": "en-US",
        "default_emotion": "calm_briefing",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "qa_min_stsd": 2.5,
        "qa_min_lra": 4.5,
        "qa_min_rate_cv": 0.11,
        "pause_scale": 1.08,
        "use_weather_profiles": True,
        "intro_fast_window_s": 30.0,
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
        "default_emotion": "tactical_brief",
        "voice_engine_laptop": "chatterbox_turbo",
        "voice_engine_pc247": "qwen3_tts_1.7b",
        "fallback_engine": "kokoro_blend",
        "dialogue_engine_pc247": "dia_16b",
        "qa_min_stsd": 2.6,
        "qa_min_lra": 4.5,
        "qa_min_rate_cv": 0.12,
        "pause_scale": 1.02,
        "use_drama_profiles": True,
        "intro_fast_window_s": 30.0,
    },
}

PAUSE_MS = {
    "action_snap": 130,
    "comma_breath": 210,
    "sentence_flow": 340,
    "pivot_tension": 560,
    "dramatic_reveal": 820,
}

# 0:00-0:30 retention hook pacing lift (targets 158-165 WPM while preserving emotion nuance)
INTRO_HOOK_SPEED_BASE = {
    "whisper_intrigue": 1.045,
    "scale_wonder": 1.050,
    "escalating_tension": 1.058,
    "forensic_clarity": 1.068,
    "shock_reveal": 1.078,
    "survival_weight": 1.048,
    "tension_build": 1.056,
    "calm_briefing": 1.064,
    "impact_reveal": 1.072,
    "radar_urgency": 1.078,
    "noir_whisper": 1.045,
    "twist_gravitas": 1.052,
    "tactical_brief": 1.065,
    "confrontation_grit": 1.072,
    "adrenaline_burst": 1.082,
}

DEEP_SEA_POST_INTRO_SPEED_BASE = {
    "whisper_intrigue": 0.90,
    "scale_wonder": 0.925,
    "escalating_tension": 0.94,
    "shock_reveal": 0.955,
    "forensic_clarity": 0.97,
}

WEATHER_POST_INTRO_SPEED_BASE = {
    "survival_weight": 0.90,
    "tension_build": 0.935,
    "impact_reveal": 0.955,
    "calm_briefing": 0.985,
    "radar_urgency": 1.025,
}

DRAMA_POST_INTRO_SPEED_BASE = {
    "noir_whisper": 0.895,
    "twist_gravitas": 0.93,
    "tactical_brief": 0.985,
    "confrontation_grit": 1.02,
    "adrenaline_burst": 1.065,
}

INTRO_HOOK_PAUSE_MS = {
    "action_snap": 140,
    "comma_breath": 160,
    "sentence_flow": 185,
    "pivot_tension": 215,
    "dramatic_reveal": 240,
}

TAG_RE = re.compile(
    r"\[(?P<tag>" + "|".join(sorted(EMOTION_PROFILES.keys(), key=len, reverse=True)) + r")\]",
    re.IGNORECASE,
)
SPEAKER_RE = re.compile(r"^\[(?P<spk>[A-Za-z0-9_-]{1,24})\]\s*")
PAUSE_TAG_RE = re.compile(r"\[pause\s+(\d{2,4})\s*ms\]", re.IGNORECASE)
PIVOT_WORDS_RE = re.compile(
    r"^(?:but|except|then|suddenly|yet|however|until|instead|still|nhưng|thế nhưng|đột nhiên|bất ngờ|cho đến khi|chỉ có điều)\b",
    re.IGNORECASE,
)
# Guard against false-triggering on neutral descriptive "dead" (e.g. "a dead alligator", "dead zone", "dead weight")
NEUTRAL_DEAD_RE = re.compile(
    r"\bdead\s+(?:alligator|whale|carcass|animal|body|fish|squid|shark|zone|calm|weight|silence|center|end|sea|coral|kelp)\b",
    re.IGNORECASE,
)
URGENT_RE = re.compile(
    r"\b(?:run|now|fast|explode|crash|alarm|shatter|sprint|impact|vanished|chạy|ngay lập tức|nổ|sập|báo động|biến mất|khẩn cấp|chết)\b",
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

# Deep-sea documentary cues for `channel="abyss-fieldnotes"`
DOC_WHISPER_RE = re.compile(
    r"\b(?:pitch[- ]black|into the dark|darkness|shadow|shadows|whisper|silent|silence|quiet|secret|nobody|empty|lurking|unseen|invisible|not eaten|follow it|here's the trap|trap)\b",
    re.IGNORECASE,
)
DOC_SHOCK_RE = re.compile(
    r"\b(?:gone|vanished|snapped|stole|impossible|missing|ripped|torn|severed|shattered|there it is|nobody expected|except|twist)\b",
    re.IGNORECASE,
)
DOC_SCALE_RE = re.compile(
    r"\b(?:feet|foot|miles?|meters?|pounds?|lbs?|tons?|garage|seafloor|deepest|trench|millions?|ancient|evolution|pressure|giant|massive|vast|ecosystem|carbon)\b",
    re.IGNORECASE,
)
DOC_TENSION_RE = re.compile(
    r"\b(?:scan|follow|trail|dragged|look again|wait|suspect|clue|shackle|floodlights?|bottom edge|stopped|kept going|what could|where did|how far|marker rope)\b",
    re.IGNORECASE,
)
DOC_FORENSIC_RE = re.compile(
    r"\b(?:in \d{4}|scientists?|researchers?|expedition|coordinates?|meters?|measured|sample|site|marker float|alligator number|camera|data|recorded|documented)\b",
    re.IGNORECASE,
)

# Weather documentary cues for `channel="weather-casebook"`
WX_BRIEFING_RE = re.compile(
    r"\b(?:in \d{4}|on (?:january|february|march|april|may|june|july|august|september|october|november|december)|"
    r"national weather service|nws|nhc|spc|nssl|noaa|nist|ncstar|fema|usda|usgs|goes|nexrad|"
    r"barometer|millibars?|hpa|forecast|outlook|survey|coordinates?|satellite|archive|documented|recorded|"
    r"at \d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?|cdt|edt|cst|est|utc)?)\b",
    re.IGNORECASE,
)
WX_RADAR_RE = re.compile(
    r"\b(?:tornado warning|emergency|siren|sirens|doppler|hook echo|debris ball|mesocyclone|velocity|"
    r"supercell|warning issued|minutes? left|seconds? left|take cover|evacuate|heading straight|closing in|"
    r"accelerating|mph|miles per hour|gusts?|wind speed|category [345]|ef[- ]?[345]|f[345]|derecho|flash flood warning)\b",
    re.IGNORECASE,
)
WX_TENSION_RE = re.compile(
    r"\b(?:pressure dropped|sky turned|black sky|green sky|roar|freight train|wall cloud|funnel|unseen|"
    r"rain[- ]wrapped|darkness|trapped|nowhere to go|blocked|cut off|rising water|surge|snowdrift|whiteout|"
    r"power went out|lights? flickered|rattle|shaking|closing fast|wait|look closer|didn't know|no warning)\b",
    re.IGNORECASE,
)
WX_IMPACT_RE = re.compile(
    r"\b(?:tore off|ripped off|collapsed|shattered|flattened|erased|leveled|swept away|slammed|struck|"
    r"caved in|snapped|destroyed|obliterated|buried|drowned|direct hit|zeroed out|peak winds?|roof gave way|"
    r"walls? fell|blown out|surge hit|impact)\b",
    re.IGNORECASE,
)
WX_SURVIVAL_RE = re.compile(
    r"\b(?:survivor|survivors|survived|crawled|under the table|basement|shelter|bathroom|closet|bathtub|"
    r"held on|pulled out|rescued|escaped|escape|family|children|mother|father|neighbors?|hospital|patients?|"
    r"aftermath|silence|quiet|rubble|wreckage|memorial|lives? lost|fatalities|died|killed|never forgot|"
    r"changed building codes|lesson|rebuilt)\b",
    re.IGNORECASE,
)

# Neo-Noir Action Thriller cues for `channel="drama-action"`
DA_WHISPER_RE = re.compile(
    r"\b(?:pitch[- ]black|lights?\s+cut\s+out|blackout|shadow|shadows|whisper|silent|silence|quiet|footsteps?|"
    r"counting|nobody\s+noticed|blind\s+spot|unseen|hidden|breathing|darkness|im\s+lặng|bóng\s+tối|thì\s+thầm)\b",
    re.IGNORECASE,
)
DA_ADRENALINE_RE = re.compile(
    r"\b(?:snaps?|headlights?|run|sprint|breach|seconds?\s+left|countdown|alarm|siren|lockdown|vault\s+locks?|"
    r"cut\s+the\s+line|ambush|gunfire|brake|crash|shatter|escape|now|chạy|báo\s+động|sập\s+xuống)\b",
    re.IGNORECASE,
)
DA_CONFRONT_RE = re.compile(
    r"\b(?:one\s+job|lied|betrayed|betrayal|traitor|mole|override|forged|erased|threat|warning|ledger|off\s+the\s+dock|"
    r"dirty|corrupt|framed|never\s+meant|you\s+knew|walked\s+away)\b",
    re.IGNORECASE,
)
DA_BRIEF_RE = re.compile(
    r"\b(?:pier\s+\w+|container|manifest|cctv|camera|substation|breaker|blueprint|sector\s+\d+|vault|freight|"
    r"audit|customs|dockyard|gantry|corridor|badge|keycard|logbook|timestamp|at\s+\d{1,2}:\d{2})\b",
    re.IGNORECASE,
)
DA_GRAVITAS_RE = re.compile(
    r"\b(?:witness|envelope|name\s+written|still\s+alive|truth|consequence|price|cost|promise|kept\s+the\s+tape|"
    r"never\s+looked\s+back|last\s+chance|remember|cuối\s+cùng|lời\s+hứa)\b",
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


def infer_emotion(
    text: str,
    idx: int,
    total: int,
    default_emotion: str,
    *,
    channel: str = "",
    prev_emotion: str | None = None,
    prev2_emotion: str | None = None,
) -> str:
    if channel == "abyss-fieldnotes" or default_emotion in DEEP_SEA_PROFILES:
        words = text.split()
        pick: str
        # Opening factual setup should deliver crisp forensic clarity (never sluggish/shouting on "dead")
        if idx == 0 and DOC_FORENSIC_RE.search(text) and not text.endswith("?"):
            pick = "forensic_clarity"
        elif "!" in text or DOC_SHOCK_RE.search(text):
            if len(words) <= 5 and DOC_WHISPER_RE.search(text) and prev_emotion == "shock_reveal":
                pick = "whisper_intrigue"
            else:
                pick = "shock_reveal"
        elif DOC_WHISPER_RE.search(text) and not text.endswith("?"):
            pick = "whisper_intrigue"
        elif text.endswith("?"):
            pick = "whisper_intrigue" if (prev_emotion == "escalating_tension" and len(words) <= 5) else "escalating_tension"
        elif PIVOT_WORDS_RE.search(text) or "..." in text or "…" in text or DOC_TENSION_RE.search(text):
            pick = "escalating_tension"
        elif DOC_SCALE_RE.search(text) or idx == total - 1:
            pick = "scale_wonder"
        elif DOC_FORENSIC_RE.search(text):
            pick = "forensic_clarity"
        else:
            doc_cycle = ["forensic_clarity", "escalating_tension", "whisper_intrigue", "scale_wonder"]
            pick = doc_cycle[idx % len(doc_cycle)]
            if pick == prev_emotion:
                pick = doc_cycle[(idx + 1) % len(doc_cycle)]
        # Never lock 3 consecutive beats into the exact same emotion
        if pick == prev_emotion and pick == prev2_emotion:
            alt = {
                "escalating_tension": "whisper_intrigue",
                "forensic_clarity": "scale_wonder",
                "whisper_intrigue": "escalating_tension",
                "scale_wonder": "forensic_clarity",
                "shock_reveal": "whisper_intrigue",
            }
            pick = alt.get(pick, "forensic_clarity")
        return pick

    if channel == "weather-casebook" or default_emotion in WEATHER_PROFILES:
        words = text.split()
        pick: str
        if idx == 0 and WX_BRIEFING_RE.search(text) and not text.endswith("?") and not WX_IMPACT_RE.search(text):
            pick = "calm_briefing"
        elif "!" in text or WX_IMPACT_RE.search(text):
            if len(words) <= 6 and WX_SURVIVAL_RE.search(text) and prev_emotion == "impact_reveal":
                pick = "survival_weight"
            else:
                pick = "impact_reveal"
        elif WX_SURVIVAL_RE.search(text) and not text.endswith("?"):
            pick = "survival_weight"
        elif WX_RADAR_RE.search(text):
            pick = "radar_urgency"
        elif text.endswith("?"):
            pick = "survival_weight" if (prev_emotion == "tension_build" and len(words) <= 5) else "tension_build"
        elif PIVOT_WORDS_RE.search(text) or "..." in text or "…" in text or WX_TENSION_RE.search(text):
            pick = "tension_build"
        elif idx == total - 1:
            pick = "survival_weight"
        elif WX_BRIEFING_RE.search(text):
            pick = "calm_briefing"
        else:
            wx_cycle = ["calm_briefing", "tension_build", "radar_urgency", "survival_weight"]
            pick = wx_cycle[idx % len(wx_cycle)]
            if pick == prev_emotion:
                pick = wx_cycle[(idx + 1) % len(wx_cycle)]
        # Never lock 3 consecutive beats into the exact same emotion
        if pick == prev_emotion and pick == prev2_emotion:
            alt = {
                "calm_briefing": "tension_build",
                "radar_urgency": "tension_build",
                "tension_build": "survival_weight",
                "impact_reveal": "survival_weight",
                "survival_weight": "calm_briefing",
            }
            pick = alt.get(pick, "calm_briefing")
        return pick

    if channel == "drama-action" or default_emotion in DRAMA_PROFILES:
        words = text.split()
        pick: str
        if "!" in text or DA_ADRENALINE_RE.search(text):
            if DA_CONFRONT_RE.search(text) and prev_emotion == "adrenaline_burst":
                pick = "confrontation_grit"
            else:
                pick = "adrenaline_burst"
        elif DA_CONFRONT_RE.search(text):
            pick = "confrontation_grit"
        elif DA_WHISPER_RE.search(text) and not text.endswith("?"):
            pick = "noir_whisper"
        elif DA_GRAVITAS_RE.search(text) or idx == total - 1:
            pick = "twist_gravitas"
        elif text.endswith("?"):
            pick = "noir_whisper" if (prev_emotion == "tactical_brief" and len(words) <= 6) else "confrontation_grit"
        elif DA_BRIEF_RE.search(text):
            pick = "tactical_brief"
        else:
            da_cycle = ["tactical_brief", "noir_whisper", "confrontation_grit", "twist_gravitas"]
            pick = da_cycle[idx % len(da_cycle)]
            if pick == prev_emotion:
                pick = da_cycle[(idx + 1) % len(da_cycle)]
        if pick == prev_emotion and pick == prev2_emotion:
            alt = {
                "tactical_brief": "noir_whisper",
                "noir_whisper": "confrontation_grit",
                "confrontation_grit": "twist_gravitas",
                "adrenaline_burst": "noir_whisper",
                "twist_gravitas": "tactical_brief",
            }
            pick = alt.get(pick, "tactical_brief")
        return pick

    if WHISPER_RE.search(text):
        return "whisper"
    cleaned_urgent = NEUTRAL_DEAD_RE.sub("", text)
    if "!" in text or URGENT_RE.search(cleaned_urgent):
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
    word_count = len(text.split())
    if emotion in ("urgent_action", "adrenaline_burst") and word_count <= 10:
        kind = "action_snap"
    elif emotion == "radar_urgency" and word_count <= 10 and not text.endswith("?"):
        kind = "action_snap"
    elif emotion in ("escalating_tension", "tension_build", "confrontation_grit") and word_count <= 6 and not text.endswith("?"):
        kind = "action_snap"
    elif text.endswith("?") or text.endswith("...") or text.endswith("…"):
        kind = "dramatic_reveal"
    elif emotion in ("shock_reveal", "impact_reveal", "twist_gravitas") and word_count <= 5:
        kind = "dramatic_reveal"
    elif next_text and PIVOT_WORDS_RE.search(next_text):
        kind = "pivot_tension"
    elif emotion in ("whisper_intrigue", "survival_weight", "noir_whisper"):
        kind = "pivot_tension" if word_count > 6 else "dramatic_reveal"
    elif emotion in ("shock_reveal", "impact_reveal", "twist_gravitas"):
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
    intro_fast_window_s: float | None = None,
) -> dict:
    preset = CHANNEL_PRESETS.get(channel, CHANNEL_PRESETS["abyss-fieldnotes"])
    lang = language or preset["language"]
    pause_scale = float(preset.get("pause_scale", 1.0))
    eff_intro_window = (
        max(0.0, float(intro_fast_window_s))
        if intro_fast_window_s is not None
        else float(preset.get("intro_fast_window_s", 0.0))
    )
    use_deep_sea = bool(preset.get("use_deep_sea_profiles"))
    use_weather = bool(preset.get("use_weather_profiles"))
    use_drama = bool(preset.get("use_drama_profiles"))
    raw_beats = split_semantic_beats(text)
    total = max(1, len(raw_beats))

    beats = []
    est_cursor_s = 0.0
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
        prev_emotion = beats[-1]["emotion"] if beats else None
        prev2_emotion = beats[-2]["emotion"] if len(beats) >= 2 else None
        emotion = explicit_emotion or infer_emotion(
            line,
            i,
            total,
            preset["default_emotion"],
            channel=channel,
            prev_emotion=prev_emotion,
            prev2_emotion=prev2_emotion,
        )
        prof = EMOTION_PROFILES[emotion]

        pause_kind, pause_ms = infer_pause(line, emotion, next_clean, pause_scale)
        if explicit_pause is not None:
            pause_ms = explicit_pause
            pause_kind = "explicit"

        # Deterministic micro-variation so consecutive beats feel human
        h_byte = hashlib.sha256(f"{episode}:{i}:{line}".encode("utf-8")).digest()[0]
        micro_speed = ((h_byte % 5) - 2) * 0.012
        in_intro_window = eff_intro_window > 0.0 and est_cursor_s < eff_intro_window

        if in_intro_window:
            pacing_zone = "intro_fast_hook"
            intro_base = INTRO_HOOK_SPEED_BASE.get(emotion, max(1.045, min(1.075, prof["speed_mult"] + 0.06)))
            intro_micro = ((h_byte % 5) - 2) * 0.006
            if use_weather:
                speed_mult = round(max(1.045, min(1.08, intro_base + intro_micro)), 3)
            else:
                speed_mult = round(max(1.04, min(1.085, intro_base + intro_micro)), 3)
            if explicit_pause is None:
                pause_ms = INTRO_HOOK_PAUSE_MS.get(pause_kind, max(140, min(240, int(round(pause_ms * 0.45)))))
        elif use_deep_sea and eff_intro_window > 0.0:
            pacing_zone = "deep_sea_narrative"
            post_base = DEEP_SEA_POST_INTRO_SPEED_BASE.get(emotion, min(0.98, prof["speed_mult"]))
            post_micro = ((h_byte % 5) - 2) * 0.008
            speed_mult = round(max(0.88, min(0.98, post_base + post_micro)), 3)
        elif use_weather and eff_intro_window > 0.0:
            pacing_zone = "weather_casebook_narrative"
            post_base = WEATHER_POST_INTRO_SPEED_BASE.get(emotion, prof["speed_mult"])
            post_micro = ((h_byte % 5) - 2) * 0.008
            speed_mult = round(max(0.88, min(1.05, post_base + post_micro)), 3)
        elif use_drama and eff_intro_window > 0.0:
            pacing_zone = "drama_action_narrative"
            post_base = DRAMA_POST_INTRO_SPEED_BASE.get(emotion, prof["speed_mult"])
            post_micro = ((h_byte % 5) - 2) * 0.008
            speed_mult = round(max(0.87, min(1.09, post_base + post_micro)), 3)
        else:
            pacing_zone = "standard"
            speed_mult = round(max(0.84, min(1.16, prof["speed_mult"] + micro_speed)), 3)

        breath_before = None
        if i > 0 and (emotion in ("whisper", "whisper_intrigue", "noir_whisper", "tense", "escalating_tension", "warm_reveal", "twist_gravitas", "scale_wonder", "tension_build", "survival_weight") or len(line.split()) >= 12):
            breath_before = "sharp_inhale" if emotion in ("urgent_action", "adrenaline_burst", "shock_reveal", "radar_urgency", "impact_reveal", "confrontation_grit") else "soft_inhale"

        word_count = len(line.split())
        est_speech_s = max(0.45, (word_count / (152.0 * speed_mult)) * 60.0)
        beat_id = f"b{i + 1:03d}"
        beats.append({
            "id": beat_id,
            "speaker": cur_speaker,
            "text": line,
            "words": word_count,
            "emotion": emotion,
            "pacing_zone": pacing_zone,
            "est_start_s": round(est_cursor_s, 2),
            "intensity": round(0.85 if emotion in ("urgent_action", "adrenaline_burst", "gruff_anger", "confrontation_grit", "whisper", "whisper_intrigue", "noir_whisper", "shock_reveal", "radar_urgency", "impact_reveal", "survival_weight", "twist_gravitas") else 0.65, 2),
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
        est_cursor_s += est_speech_s + (pause_ms / 1000.0)

    return {
        "schema_version": "1.0",
        "channel": channel,
        "episode": episode,
        "language": lang,
        "intro_fast_window_s": eff_intro_window,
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
    p.add_argument("--intro-fast-window", type=float, default=None, help="Opening retention fast-pacing window in seconds (defaults to channel preset, 30.0s for abyss-fieldnotes & weather-casebook)")
    p.add_argument("--input", type=Path, default=None, help="Input text/markdown script file")
    p.add_argument("--text", default="", help="Inline script text")
    p.add_argument("--output", type=Path, default=None, help="Write voice_blueprint.json")
    args = p.parse_args()

    src_text = args.input.read_text(encoding="utf-8-sig") if args.input else args.text
    if not src_text.strip():
        raise SystemExit("Cần truyền --input <file> hoặc --text <nội dung>.")
    bp = compile_blueprint(
        src_text,
        channel=args.channel,
        episode=args.episode,
        language=args.language,
        speaker=args.speaker,
        intro_fast_window_s=args.intro_fast_window,
    )
    out_json = json.dumps(bp, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(out_json, encoding="utf-8")
    sys.stdout.write(out_json)


if __name__ == "__main__":
    main()
