"""Pluggable Multilingual Expressive Voice Engine for Abyss Studio (0 USD local-first + SHA-256 beat cache).
Supports beat-by-beat rendering with Emotion-Bank reference audio & style-vector blending:
  - Ready now on Laptop (0 USD): kokoro_blend (kokoro-82m/onnx), f5_tts_vi (CUDA venv .cache/rb-gpu)
  - Auto-activates when installed (Laptop 4GB / PC 24/7): chatterbox_turbo, qwen3_tts, vieneu_tts, dia_16b, azure_f0."""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import wave
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT
WORKSPACE_ROOT = CODE_ROOT.parent
KOKORO_DIR = CODE_ROOT / "tools/kokoro-82m"
RB_GPU_PY = WORKSPACE_ROOT / ".cache/rb-gpu/venv/Scripts/python.exe"
VOICE_VENV_PY = CODE_ROOT / "tools/voice-venv/Scripts/python.exe"
VOICE_VENV_SITE = CODE_ROOT / "tools/voice-venv/Lib/site-packages"

# Weighted Style-Vector blends for Kokoro-82M (supports am_michael/am_onyx/bm_george/af_heart with graceful fallback)
KOKORO_EMOTION_RECIPES = {
    "calm": {"am_michael": 1.0},
    "curious": {"am_michael": 0.84, "af_heart": 0.16},
    "tense": {"am_michael": 0.96, "af_heart": 0.04},
    "whisper": {"am_michael": 0.88, "af_heart": 0.12},
    "urgent_action": {"am_michael": 0.92, "af_heart": 0.08},
    "warm_reveal": {"am_michael": 0.78, "af_heart": 0.22},
    "gruff_anger": {"am_michael": 1.0},
    "comedic_dry": {"am_michael": 0.82, "af_heart": 0.18},
    # 5 Deep-Sea Documentary blends (automatically enrich when am_onyx.pt / bm_george.pt exist on disk)
    "whisper_intrigue": {"am_onyx": 0.55, "am_michael": 0.37, "af_heart": 0.08},
    "forensic_clarity": {"am_michael": 0.72, "bm_george": 0.28},
    "escalating_tension": {"am_onyx": 0.45, "am_michael": 0.50, "af_heart": 0.05},
    "shock_reveal": {"am_michael": 0.70, "bm_george": 0.18, "af_heart": 0.12},
    "scale_wonder": {"bm_george": 0.40, "am_michael": 0.44, "af_heart": 0.16},
    # 5 Weather Documentary blends (graceful fallback when optional am_onyx.pt / bm_george.pt are absent)
    "calm_briefing": {"am_michael": 0.76, "bm_george": 0.24},
    "radar_urgency": {"am_michael": 0.78, "bm_george": 0.12, "af_heart": 0.10},
    "tension_build": {"am_onyx": 0.42, "am_michael": 0.53, "af_heart": 0.05},
    "impact_reveal": {"am_michael": 0.72, "bm_george": 0.14, "af_heart": 0.14},
    "survival_weight": {"am_onyx": 0.48, "am_michael": 0.36, "af_heart": 0.16},
    # 5 Neo-Noir Action Thriller blends (Drama & Action Lab Wave 4)
    "noir_whisper": {"am_onyx": 0.56, "am_michael": 0.36, "af_heart": 0.08},
    "tactical_brief": {"am_michael": 0.74, "bm_george": 0.20, "af_heart": 0.06},
    "confrontation_grit": {"am_onyx": 0.52, "am_michael": 0.48},
    "adrenaline_burst": {"am_michael": 0.78, "bm_george": 0.10, "af_heart": 0.12},
    "twist_gravitas": {"am_onyx": 0.40, "am_michael": 0.42, "af_heart": 0.18},
}

DEFAULT_DEEP_SEA_PHONETICS = {
    "NOAA": "Noah",
    "NOAA's": "Noah's",
    "Osedax": "[Osedax](/Oˈsidæks/)",
    "Bathynomus": "[Bathynomus](/bæθɪˈnOməs/)",
    "Somniosus": "[Somniosus](/sɒmniˈOsəs/)",
    "Magnapinna": "[Magnapinna](/ˌmæɡnəˈpɪnə/)",
    "Hexanchus": "[Hexanchus](/hɛkˈsæŋkəs/)",
    "Pseudoliparis": "[Pseudoliparis](/ˌsuːdoʊlɪˈpærɪs/)",
    "Chrysomallon": "[Chrysomallon](/ˌkrɪsoʊˈmælən/)",
}

KOKORO_RESPELLINGS = {"Mah-rah": "[Mara](/mˈɑɹɑ/)", "Ee-lie": "[Eli](/ˈilˌI/)"}


def load_phonetic_map(channel: str = "abyss-fieldnotes") -> dict[str, str]:
    """Load channel phonetic_map.json merged with built-in deep-sea scientific defaults."""
    merged = dict(DEFAULT_DEEP_SEA_PHONETICS)
    candidates = [
        DATA_ROOT / "production/channels" / channel / "phonetic_map.json",
        CODE_ROOT / "production/channels" / channel / "phonetic_map.json",
    ]
    if channel != "abyss-fieldnotes":
        candidates.append(CODE_ROOT / "production/channels/abyss-fieldnotes/phonetic_map.json")
    for p in candidates:
        if p.is_file():
            try:
                raw = json.loads(p.read_text(encoding="utf-8-sig"))
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        if isinstance(k, str) and isinstance(v, str):
                            merged[k] = KOKORO_RESPELLINGS.get(v, v)
                break
            except Exception:
                continue
    return merged


def prepare_speech_groups(text: str, channel: str = "abyss-fieldnotes", language: str = "en-US") -> list[tuple[str, str]]:
    """Return [(display_word, spoken_surface), ...] applying phonetic_map.json & fieldnotes_editorial.speech_groups()."""
    words = text.split()
    if not words:
        return []
    if not str(language or "en").lower().startswith("en"):
        return [(w, w) for w in words]

    # Apply channel phonetic_map.json (supporting both multi-word terms like "El Reno" and single-word entries)
    phon_map = load_phonetic_map(channel)
    spoken_by_key = {k.casefold(): v for k, v in phon_map.items()}
    multi_keys = [k for k in phon_map if " " in k]
    single_keys = [k for k in phon_map if " " not in k]
    names_re = re.compile(
        r"(?<!\w)(?:" + "|".join(re.escape(k) for k in sorted(single_keys or phon_map, key=len, reverse=True)) + r")(?!\w)",
        re.IGNORECASE,
    )
    multi_re = (
        re.compile(
            r"(?<!\w)(?:" + "|".join(re.escape(k) for k in sorted(multi_keys, key=len, reverse=True)) + r")(?!\w)",
            re.IGNORECASE,
        )
        if multi_keys
        else None
    )

    try:
        scripts_dir = str(CODE_ROOT / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import fieldnotes_editorial as _fe  # type: ignore

        if channel == "abyss-fieldnotes":
            base_groups = _fe.speech_groups(text)
            out = []
            for orig, alias in base_groups:
                # Apply extra deep-sea scientific phonetics (Bathynomus, Somniosus, Magnapinna, etc.) if not already IPA-tagged
                if "](/" not in alias:
                    alias = names_re.sub(lambda m: spoken_by_key[m.group(0).casefold()], alias)
                out.append((orig, alias))
            return out

        # Non-fieldnotes English channels (e.g. weather-casebook): use channel's own phonetic_map + year_words
        clean_text = text.replace("’", "'")
        if multi_re is not None:
            def _sub_multi(m):
                rep = spoken_by_key[m.group(0).casefold()]
                return rep if len(rep.split()) == len(m.group(0).split()) else m.group(0)
            pre_named = multi_re.sub(_sub_multi, clean_text).split()
            pairs = list(zip(words, pre_named)) if len(pre_named) == len(words) else [(w, w.replace("’", "'")) for w in words]
        else:
            pairs = [(w, w.replace("’", "'")) for w in words]
        out = []
        for orig, alias in pairs:
            if "](/" not in alias:
                alias = names_re.sub(lambda m: spoken_by_key[m.group(0).casefold()], alias)
            if "](/" not in alias:
                alias = re.sub(r"(?<![\w.,])(?:19|20)\d\d(?!\w|\.\d)", lambda m: _fe.year_words(int(m.group(0))), alias)
            out.append((orig, alias))
        return out
    except Exception:
        pass

    # Standalone fallback when fieldnotes_editorial cannot be imported
    clean_text = text.replace("’", "'")
    if multi_re is not None:
        def _sub_multi_fb(m):
            rep = spoken_by_key[m.group(0).casefold()]
            return rep if len(rep.split()) == len(m.group(0).split()) else m.group(0)
        pre_named = multi_re.sub(_sub_multi_fb, clean_text).split()
        pairs = list(zip(words, pre_named)) if len(pre_named) == len(words) else [(w, w.replace("’", "'")) for w in words]
    else:
        pairs = [(w, w.replace("’", "'")) for w in words]
    out = []
    for orig, alias in pairs:
        if "](/" not in alias:
            alias = names_re.sub(lambda m: spoken_by_key[m.group(0).casefold()], alias)
        out.append((orig, alias))
    return out


def fallback_word_timestamps(words: list[str], duration_s: float, active_start: float = 0.0, active_end: float | None = None) -> list[dict]:
    """Deterministic character-weighted fallback alignment when token timestamps are absent."""
    if not words:
        return []
    end_t = max(active_start + 0.05, duration_s if active_end is None else min(duration_s, active_end))
    span = max(0.05, end_t - active_start)
    weights = [max(1, len(re.sub(r"[^A-Za-z0-9]", "", w))) for w in words]
    total_w = float(sum(weights))
    cursor = active_start
    result = []
    for w, wt in zip(words, weights):
        dur = span * (wt / total_w)
        nxt = min(end_t, cursor + dur)
        result.append({"word": w, "start": round(cursor, 4), "end": round(nxt, 4)})
        cursor = nxt
    return result


def select_kokoro_python() -> tuple[str, str | None, bool]:
    """Pick CUDA-enabled Python + voice-venv site-packages when available, else graceful CPU fallback."""
    force_cpu = os.environ.get("ABYSS_VOICE_DEVICE", "").strip().lower() == "cpu"
    override = os.environ.get("ABYSS_VOICE_GPU_PYTHON")
    if override and not force_cpu:
        if not Path(override).is_file():
            raise FileNotFoundError(override)
        return override, str(VOICE_VENV_SITE), True
    if not force_cpu and RB_GPU_PY.is_file() and VOICE_VENV_SITE.is_dir():
        return str(RB_GPU_PY), str(VOICE_VENV_SITE), True
    if VOICE_VENV_PY.is_file():
        return str(VOICE_VENV_PY), None, (not force_cpu)
    return sys.executable, None, (not force_cpu)


def has_py(mod: str) -> bool:
    try:
        return importlib.util.find_spec(mod) is not None
    except Exception:
        return False


def probe_adapters() -> dict:
    kokoro_model = (KOKORO_DIR / "kokoro-v1_0.pth").is_file() or (KOKORO_DIR / "kokoro-int8.onnx").is_file()
    cuda_venv = RB_GPU_PY.is_file()
    voices = sorted(p.stem for p in (KOKORO_DIR / "voices").glob("*.pt")) if (KOKORO_DIR / "voices").is_dir() else []
    return {
        "kokoro_blend": {
            "ready": bool(kokoro_model and (has_py("kokoro_onnx") or VOICE_VENV_PY.is_file())),
            "license": "Apache-2.0",
            "languages": ["en-US", "en-GB", "es", "ja", "fr", "it", "pt"],
            "voices_on_disk": voices,
            "cuda_bridge_ready": bool(cuda_venv and VOICE_VENV_SITE.is_dir()),
            "word_timestamps": True,
        },
        "f5_tts_vi": {
            "ready": bool(cuda_venv and (WORKSPACE_ROOT / ".cache/rb-gpu/hf/rb004-6000h").exists()),
            "license": "MIT",
            "languages": ["vi-VN", "en-US"],
            "cuda_venv": str(RB_GPU_PY) if cuda_venv else None,
        },
        "chatterbox_turbo": {
            "ready": has_py("chatterbox"),
            "license": "MIT",
            "vram_gb": 2.5,
            "languages": ["en-US"],
            "install_hint": "pip install chatterbox-tts (trong venv torch+cu128)",
        },
        "vieneu_tts": {
            "ready": has_py("vieneu") or has_py("vieneu_tts"),
            "license": "Apache-2.0 (v2/v3)",
            "vram_gb": 0,
            "languages": ["vi-VN"],
            "install_hint": "pip install vieneu-tts (CPU ONNX/GGUF 48kHz)",
        },
        "qwen3_tts": {
            "ready": has_py("qwen_tts"),
            "license": "Apache-2.0",
            "vram_gb": 8,
            "languages": ["en-US", "es", "ja", "ko", "zh", "de", "fr", "vi-VN (fine-tune)"],
            "install_hint": "Khuyên cài trên PC 24/7 (>=12GB VRAM) cho đa ngôn ngữ + Drama/Action",
        },
        "dia_16b": {
            "ready": has_py("dia"),
            "license": "Apache-2.0",
            "vram_gb": 8,
            "languages": ["en-US"],
            "install_hint": "Chuyên cảnh đối thoại 2 nhân vật [S1][S2] cho kênh Drama & Action trên PC 24/7",
        },
        "azure_f0": {
            "ready": bool(os.environ.get("AZURE_SPEECH_KEY") and os.environ.get("AZURE_SPEECH_REGION")),
            "license": "Commercial Free Tier F0 (500k chars/month = 0 USD)",
            "languages": ["en-US", "vi-VN", "es", "ja", "ko", "140+"],
        },
    }


def beat_cache_key(adapter: str, beat: dict, spoken_text: str | None = None, voices_sig: str = "") -> str:
    payload = json.dumps({
        "schema": "v2.1",
        "adapter": adapter,
        "text": beat["text"],
        "spoken_text": spoken_text if spoken_text is not None else beat["text"],
        "speaker": beat.get("speaker"),
        "emotion": beat.get("emotion"),
        "speed_mult": beat.get("speed_mult"),
        "ref_audio_hint": beat.get("ref_audio_hint"),
        "voices_sig": voices_sig,
    }, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def write_wav_mono(path: Path, samples, sr: int = 24000) -> None:
    import numpy as np
    pcm = (np.clip(samples, -0.99, 0.99) * 32767.0).astype(np.int16)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def render_with_kokoro_blend(
    beats: list[dict],
    out_dir: Path,
    cache_dir: Path,
    *,
    channel: str = "abyss-fieldnotes",
    language: str = "en-US",
) -> tuple[list[dict], str]:
    """Render English/multilingual beats using Kokoro-82M (CUDA if available, graceful CPU fallback),
    applying phonetic_map.json and extracting per-word timestamps from part.tokens."""
    py, extra_site, prefer_cuda = select_kokoro_python()
    voices_on_disk = sorted(p.stem for p in (KOKORO_DIR / "voices").glob("*.pt")) if (KOKORO_DIR / "voices").is_dir() else []
    voices_sig = ",".join(voices_on_disk)
    job_file = out_dir / "_kokoro_batch.json"
    meta_out_file = out_dir / "_kokoro_meta.json"
    pending = []
    receipts_by_id: dict[str, dict] = {}
    device_used = "cache"

    for b in beats:
        groups = prepare_speech_groups(b["text"], channel=channel, language=language)
        spoken = " ".join(alias for _, alias in groups) if groups else b["text"]
        key = beat_cache_key("kokoro_blend", b, spoken_text=spoken, voices_sig=voices_sig)
        dst = out_dir / f"{b['id']}.wav"
        dst_tok = out_dir / f"{b['id']}.tokens.json"
        cached = cache_dir / f"{key}.wav"
        cached_tok = cache_dir / f"{key}.tokens.json"
        if cached.is_file() and cached_tok.is_file():
            shutil.copy2(cached, dst)
            shutil.copy2(cached_tok, dst_tok)
            tok_doc = json.loads(cached_tok.read_text(encoding="utf-8"))
            receipts_by_id[b["id"]] = {
                "id": b["id"],
                "cache_hit": True,
                "sha_key": key,
                "wav": str(dst),
                "tokens_file": str(dst_tok),
                "duration_s": tok_doc.get("duration_s"),
                "word_timestamps": tok_doc.get("word_timestamps") or [],
            }
        else:
            pending.append({
                "beat": b,
                "groups": [[orig, alias] for orig, alias in groups],
                "spoken_text": spoken,
                "key": key,
                "dst": str(dst),
                "dst_tok": str(dst_tok),
                "cached": str(cached),
                "cached_tok": str(cached_tok),
            })

    if pending:
        job_file.write_text(json.dumps({
            "kokoro_dir": str(KOKORO_DIR),
            "recipes": KOKORO_EMOTION_RECIPES,
            "extra_site": extra_site,
            "prefer_cuda": prefer_cuda,
            "meta_out": str(meta_out_file),
            "items": pending,
        }, ensure_ascii=False), encoding="utf-8")
        helper = r"""
import json, os, re, sys, wave
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")
cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
if cfg.get("extra_site") and cfg["extra_site"] not in sys.path:
    sys.path.append(cfg["extra_site"])

import numpy as np
import torch
from kokoro import KPipeline
from kokoro.model import KModel

kdir = Path(cfg["kokoro_dir"])
voices_dir = kdir / "voices"
loaded = {p.stem: torch.load(p, map_location="cpu", weights_only=True) for p in voices_dir.glob("*.pt")}
if not loaded:
    raise RuntimeError(f"No .pt voice files found in {voices_dir}")

device = "cuda" if (cfg.get("prefer_cuda") and torch.cuda.is_available()) else "cpu"
try:
    model = KModel(repo_id="hexgrad/Kokoro-82M", config=str(kdir / "config.json"), model=str(kdir / "kokoro-v1_0.pth")).to(device).eval()
    pipe = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", model=model, device=device)
except Exception:
    device = "cpu"
    model = KModel(repo_id="hexgrad/Kokoro-82M", config=str(kdir / "config.json"), model=str(kdir / "kokoro-v1_0.pth")).to("cpu").eval()
    pipe = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", model=model, device="cpu")

def lexical(s):
    return "".join(c for c in str(s).casefold() if c.isalnum())

def active_bounds(wav, sr=24000):
    if len(wav) < 120:
        return 0.0, len(wav) / float(sr)
    blk = max(1, int(sr * 0.01))
    pad = (-len(wav)) % blk
    arr = np.pad(wav, (0, pad)) if pad else wav
    rms = np.sqrt(np.mean(arr.reshape(-1, blk) ** 2, axis=1))
    idx = np.flatnonzero(rms > 0.004)
    if len(idx) == 0:
        return 0.0, len(wav) / float(sr)
    return float(idx[0] * blk) / sr, min(len(wav) / float(sr), float((idx[-1] + 1) * blk) / sr)

def fallback_align(words, dur_s, wav):
    if not words:
        return []
    a0, a1 = active_bounds(wav)
    span = max(0.05, a1 - a0)
    wts = [max(1, len(re.sub(r"[^A-Za-z0-9]", "", w))) for w in words]
    tot = float(sum(wts))
    cur = a0
    out = []
    for w, wt in zip(words, wts):
        nxt = min(a1, cur + span * (wt / tot))
        out.append({"word": w, "start": round(cur, 4), "end": round(nxt, 4)})
        cur = nxt
    return out

def align_tokens(groups, raw_tokens, dur_s, wav):
    display_words = [g[0] for g in groups]
    if not display_words:
        return []
    valid = [(t, float(a), float(b)) for t, a, b in raw_tokens if a is not None and b is not None and float(b) >= float(a)]
    if not valid:
        return fallback_align(display_words, dur_s, wav)

    # Strategy 1: exact lexical alignment (preserves IPA & multi-word years)
    try:
        marked = []
        spoken = ""
        for txt, a, b in valid:
            lx = lexical(txt)
            if lx:
                s0 = len(spoken)
                spoken += lx
                marked.append((s0, len(spoken), a, b))
        cur = 0
        out = []
        for orig, alias in groups:
            plain = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", alias)
            lx = lexical(plain)
            if not lx:
                if out:
                    out[-1]["word"] += " " + orig
                continue
            end = cur + len(lx)
            if spoken[cur:end] != lx:
                raise ValueError("mismatch")
            hits = [(a, b) for l, r, a, b in marked if l < end and r > cur]
            if not hits:
                raise ValueError("no hits")
            out.append({"word": orig, "start": round(hits[0][0], 4), "end": round(hits[-1][1], 4)})
            cur = end
        if cur == len(spoken) and out:
            return out
    except Exception:
        pass

    # Strategy 2: merge lexical token spans and map monotonically onto display words
    lex_spans = [(t, a, b) for t, a, b in valid if lexical(t)]
    if not lex_spans:
        return fallback_align(display_words, dur_s, wav)
    if len(lex_spans) == len(display_words):
        return [
            {"word": w, "start": round(a, 4), "end": round(b, 4)}
            for w, (_, a, b) in zip(display_words, lex_spans)
        ]
    # Proportional mapping over actual token time envelope [first_start, last_end]
    t0 = lex_spans[0][1]
    t1 = max(t0 + 0.05, lex_spans[-1][2])
    n_tok = len(lex_spans)
    n_w = len(display_words)
    out = []
    for i, w in enumerate(display_words):
        j0 = min(n_tok - 1, int(i * n_tok / n_w))
        j1 = min(n_tok - 1, max(j0, int(((i + 1) * n_tok) / n_w) - 1))
        a = lex_spans[j0][1]
        b = lex_spans[j1][2]
        if out and a < out[-1]["end"]:
            a = out[-1]["end"]
        b = max(a + 0.01, min(t1, b))
        out.append({"word": w, "start": round(a, 4), "end": round(b, 4)})
    return out

def synth_item(pipe_obj, text, blend, speed):
    chunks = []
    raw_tokens = []
    offset = 0.0
    for part in pipe_obj(text, voice=blend, speed=speed, split_pattern=None):
        audio = part.audio
        if hasattr(audio, "detach"):
            arr = audio.detach().cpu().numpy().astype(np.float32)
        else:
            arr = np.asarray(audio, dtype=np.float32)
        toks = getattr(part, "tokens", None) or []
        for w in toks:
            st = getattr(w, "start_ts", None)
            en = getattr(w, "end_ts", None)
            if st is not None and en is not None:
                raw_tokens.append((getattr(w, "text", ""), offset + float(st), offset + float(en)))
        chunks.append(arr)
        offset += len(arr) / 24000.0
    return chunks, raw_tokens

for item in cfg["items"]:
    b = item["beat"]
    recipe = cfg["recipes"].get(b.get("emotion", "calm"), {"am_michael": 1.0})
    blend = None
    total_w = 0.0
    for vname, w in recipe.items():
        if vname in loaded:
            blend = loaded[vname] * w if blend is None else blend + loaded[vname] * w
            total_w += w
    if blend is None:
        blend = loaded["am_michael"] if "am_michael" in loaded else next(iter(loaded.values()))
    elif total_w > 0:
        blend = blend / total_w

    spoken_text = item.get("spoken_text") or b["text"]
    speed = float(b.get("speed_mult", 1.0))
    try:
        chunks, raw_tokens = synth_item(pipe, spoken_text, blend, speed)
    except Exception:
        if device != "cpu":
            device = "cpu"
            model = model.to("cpu").eval()
            pipe = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", model=model, device="cpu")
            chunks, raw_tokens = synth_item(pipe, spoken_text, blend, speed)
        else:
            raise

    wav = np.concatenate(chunks) if chunks else np.zeros(2400, dtype=np.float32)
    # Trim Kokoro's excessive leading (~0.4s) & trailing (~0.3s) dead padding while keeping 18ms breath guard
    a0, a1 = active_bounds(wav, 24000)
    trim_start_s = max(0.0, a0 - 0.018)
    trim_end_s = min(len(wav) / 24000.0, a1 + 0.025)
    s0 = int(round(trim_start_s * 24000))
    s1 = max(s0 + 240, int(round(trim_end_s * 24000)))
    if s1 <= len(wav) and (s1 - s0) >= 240:
        wav = wav[s0:s1]
        shifted_tokens = [
            (t, max(0.0, a - trim_start_s), max(0.0, b - trim_start_s))
            for t, a, b in raw_tokens
        ]
    else:
        trim_start_s = 0.0
        shifted_tokens = raw_tokens

    dur_s = round(len(wav) / 24000.0, 4)
    groups = item.get("groups") or [[w, w] for w in b["text"].split()]
    word_ts = align_tokens(groups, shifted_tokens, dur_s, wav)
    for wt in word_ts:
        wt["start"] = round(max(0.0, min(dur_s, wt["start"])), 4)
        wt["end"] = round(max(wt["start"] + 0.005, min(dur_s, wt["end"])), 4)
    tok_payload = json.dumps({
        "id": b["id"],
        "device": device,
        "duration_s": dur_s,
        "spoken_text": spoken_text,
        "token_source": "kokoro_tokens" if raw_tokens else "fallback_proportional",
        "word_timestamps": word_ts,
    }, ensure_ascii=False, indent=2) + "\n"

    pcm = (np.clip(wav, -0.99, 0.99) * 32767.0).astype(np.int16)
    for target in (Path(item["cached"]), Path(item["dst"])):
        target.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(target), "wb") as wf:
            wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(24000); wf.writeframes(pcm.tobytes())
    for t_target in (Path(item["cached_tok"]), Path(item["dst_tok"])):
        t_target.parent.mkdir(parents=True, exist_ok=True)
        t_target.write_text(tok_payload, encoding="utf-8")

Path(cfg["meta_out"]).write_text(json.dumps({"device": device, "voices_loaded": sorted(loaded.keys())}), encoding="utf-8")
"""
        subprocess.run([py, "-X", "utf8", "-c", helper, str(job_file)], check=True, timeout=300)
        if meta_out_file.is_file():
            try:
                device_used = json.loads(meta_out_file.read_text(encoding="utf-8")).get("device", "unknown")
            except Exception:
                device_used = "unknown"
            meta_out_file.unlink(missing_ok=True)
        job_file.unlink(missing_ok=True)
        for item in pending:
            tok_doc = json.loads(Path(item["dst_tok"]).read_text(encoding="utf-8"))
            receipts_by_id[item["beat"]["id"]] = {
                "id": item["beat"]["id"],
                "cache_hit": False,
                "sha_key": item["key"],
                "wav": item["dst"],
                "tokens_file": item["dst_tok"],
                "duration_s": tok_doc.get("duration_s"),
                "word_timestamps": tok_doc.get("word_timestamps") or [],
            }

    receipts = [receipts_by_id[b["id"]] for b in beats if b["id"] in receipts_by_id]
    (out_dir / "word_timestamps.json").write_text(
        json.dumps(
            {
                "channel": channel,
                "language": language,
                "device": device_used,
                "beats": [
                    {
                        "id": r["id"],
                        "duration_s": r.get("duration_s"),
                        "word_timestamps": r.get("word_timestamps") or [],
                    }
                    for r in receipts
                ],
            },
            ensure_ascii=False,
            indent=2,
        ) + "\n",
        encoding="utf-8",
    )
    return receipts, device_used


def render_blueprint(blueprint_path: Path, out_dir: Path, adapter: str = "auto") -> dict:
    bp = json.loads(blueprint_path.read_text(encoding="utf-8-sig"))
    beats = bp.get("beats") or []
    channel = str(bp.get("channel") or "abyss-fieldnotes")
    language = str(bp.get("language") or "en-US")
    chosen = adapter
    if chosen == "auto":
        avail = probe_adapters()
        lang = language.lower()
        if lang.startswith("vi"):
            chosen = "vieneu_tts" if avail["vieneu_tts"]["ready"] else ("f5_tts_vi" if avail["f5_tts_vi"]["ready"] else "kokoro_blend")
        else:
            chosen = "chatterbox_turbo" if avail["chatterbox_turbo"]["ready"] else "kokoro_blend"

    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = DATA_ROOT / "data/voice-cache" / chosen
    cache_dir.mkdir(parents=True, exist_ok=True)

    device_used = "cpu"
    if chosen == "kokoro_blend":
        receipts, device_used = render_with_kokoro_blend(beats, out_dir, cache_dir, channel=channel, language=language)
    else:
        raise RuntimeError(
            f"Adapter '{chosen}' chưa sẵn sàng cho chế độ render trực tiếp trên máy này. "
            f"Chạy `--probe-adapters` để xem hướng dẫn cài đặt hoặc dùng `--adapter kokoro_blend`."
        )

    hits = sum(1 for r in receipts if r["cache_hit"])
    total_words = sum(len(r.get("word_timestamps") or []) for r in receipts)
    return {
        "ok": True,
        "adapter": chosen,
        "device": device_used,
        "beats_rendered": len(receipts),
        "cache_hits": hits,
        "word_timestamps_count": total_words,
        "word_timestamps_file": str(out_dir / "word_timestamps.json"),
        "out_dir": str(out_dir),
        "receipts": receipts,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--probe-adapters", action="store_true", help="Show installed/available expressive TTS adapters")
    p.add_argument("--blueprint", type=Path, default=None)
    p.add_argument("--out-dir", type=Path, default=None)
    p.add_argument("--adapter", default="auto")
    args = p.parse_args()
    if args.probe_adapters:
        sys.stdout.write(json.dumps(probe_adapters(), ensure_ascii=False, indent=2) + "\n")
        return
    if not args.blueprint or not args.out_dir:
        raise SystemExit("Cần truyền --blueprint và --out-dir (hoặc --probe-adapters).")
    out = render_blueprint(args.blueprint, args.out_dir, adapter=args.adapter)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
