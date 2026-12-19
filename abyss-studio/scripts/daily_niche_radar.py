"""0-USD Daily Key & Outlier Radar Engine for Abyss Studio (all 5 channels + New Niche Discovery).

Collects live YouTube Search Suggest queries + public YouTube RSS feeds (competitors) +
local channel observations & Growth Compiler bandit winners, scores fresh untested keys
(0-100 Opportunity Score), and writes daily history to data/radar/daily/<YYYY-MM-DD>.json.
100% Windows native, zero paid API keys, graceful offline fallback.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
import re
import socket
import statistics
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT
VN_TZ = timezone(timedelta(hours=7))

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

DEFAULT_PROFILES = {
    "abyss-fieldnotes": {
        "engine": "fieldnotes-25d-canvas",
        "market": "US",
        "language": "en-US",
        "title_style": "forensic-documentary",
        "seeds": [
            "deep sea creature",
            "mariana trench discovery",
            "humboldt squid",
            "whale fall ecosystem",
            "hydrothermal vent",
            "bioluminescent deep sea fish",
            "barreleye fish",
        ],
        "modifiers": ["why does", "how does", "what happens", "scientists found"],
        "hook_template": "Open 0:00-0:05 at 158 WPM with real NOAA/PLOS proof on '{key}', open loop before 0:25 (no culprit spoiler before 65%), then 2.5D Forensic Canvas + Depth Parallax.",
        "thumbnail_template": "3-Variant Test & Compare (V1 Engraving / V2 Real ROV Proof / V3 Scale Anomaly) on '{key}': <=3 visual clusters, zero title-word duplication, WCAG >=7:1 at 160px.",
        # Verified live US deep-sea & science documentary competitor channels (RSS Atom verified)
        "rss_channels": [
            "UCUXZgSMTJmPNFHUvKJGMe-Q",  # ApexMorph
            "UCskKty8VpO8S7eLX0xU_u3A",  # Depth Theory
            "UCAx7yvxYSzklMFbzAeriHaQ",  # LetsGoSwimmin'
            "UCy6-V0dTuvNB_uFXpE5K5uQ",  # BeyondTheBlue
            "UC0ggS8bt4v7NiZpDfGqNpZQ",  # ExtinctZoo
            "UC176GAQozKKjhz62H8u9vQQ",  # Real Science
            "UCG5_BraUMNcluZPZ__oOeKg",  # Natural World Facts
        ],
    },
    "weather-casebook": {
        "engine": "weather-25d-canvas",
        "market": "US",
        "language": "en-US",
        "title_style": "historical-casebook",
        "seeds": [
            "worst hurricane in us history",
            "blizzard of 1977",
            "forgotten tornado outbreak",
            "superstorm documentary",
            "derecho storm",
            "deadliest flash flood us",
        ],
        "modifiers": ["how it happened", "documentary", "timeline", "trapped"],
        "hook_template": "Open 0:00-0:05 at 158-165 WPM with verifiable NOAA/NWS/NIST radar or timestamp proof on '{key}', open loop before 0:25 (no climax spoiler before 65%), then Hybrid 2.5D Weather Canvas (Doppler/USDA/NIST) + <=6 Muse takes.",
        "thumbnail_template": "3-Variant Test & Compare (V1 Storm Charcoal / V2 Radar-Aerial Split / V3 Survival Blueprint) on '{key}': <=3 visual clusters, zero title-word duplication, WCAG >=7:1 at 160px.",
        # Verified live US weather documentary peer channels (from weather-casebook/peer-watch.json)
        "rss_channels": [
            "UCI09lptkCs_cL4dUC5FUhqA",  # 321 MPH
            "UCCtYdNBm-8C_wZk0n6u8VnQ",  # weatherbox studios
            "UCuFxM1HTY6SONb_FICAl6gQ",  # Carly Anna WX
            "UCExoatT7XZAzUZvfPtnDgvQ",  # FAULT LINES
            "UC1m3X51t-Q6rFZ328SI1Q7g",  # Patrick History Remaker
            "UCXYGYWbG38bJmOQjLCgFPdQ",  # Queke
            "UC4KkrlwRm83xWvZXSQc4DCQ",  # Overcast
            "UC8tK1-8iqtdx77cIkeAWnUQ",  # Skyquake
        ],
    },
    "second-bell": {
        "engine": "muse-film",
        "market": "US",
        "language": "en-US",
        "title_style": "narrative-twist",
        "seeds": [
            "short thriller film twist",
            "one room mystery short film",
            "quiet suspense short story",
            "psychological short film ending",
            "cinematic ai short film drama",
        ],
        "modifiers": ["plot twist", "unexpected ending", "short film", "mystery"],
        "hook_template": "Establish visual tension & clear eye-line in 5 seconds around '{key}'; lock character sheet & 3-beat reveal before Muse takes.",
        "thumbnail_template": "Cinematic close-up expression + subtle object clue framing '{key}' with minimal 2-word tension cue.",
        "rss_channels": [],
    },
    "pip-and-plunk": {
        "engine": "2d-sim-factory",
        "market": "US",
        "language": "en-US",
        "title_style": "satisfying-sim",
        "seeds": [
            "satisfying physics simulation",
            "bouncing ball multiplies",
            "ball escaping circle simulation",
            "marble race physics",
            "oddly satisfying 2d animation",
        ],
        "modifiers": ["until it breaks", "every bounce", "speeds up", "1000 balls"],
        "hook_template": "Start mid-motion at frame 1 with escalating acoustic/visual rule for '{key}' and clear visual win/break condition.",
        "thumbnail_template": "Clean geometric split-before-after frame showing 1 ball vs chaotic climax of '{key}'.",
        "rss_channels": [],
    },
    "robolox": {
        "engine": "roblox-3d",
        "market": "VN/Global",
        "language": "vi-VN",
        "title_style": "roblox-cinematic",
        "seeds": [
            "roblox short film story",
            "roblox mystery animation",
            "phim ngan roblox cam dong",
            "roblox cinematic story",
            "truyen ngan roblox bi an",
        ],
        "modifiers": ["plot twist", "60fps", "tap moi", "bi an"],
        "hook_template": "Mở cảnh 3D Roblox 60fps bằng tình huống bất ngờ quanh '{key}' trong 6 giây đầu, chốt ánh sáng & kiểm roblox_headless_ci.py trước render.",
        "thumbnail_template": "Góc cận nhân vật 3D Roblox ánh sáng tương phản mạnh + câu hỏi ngắn gây tò mò về '{key}'.",
        "rss_channels": [],
    },
    "_new-niches": {
        "engine": "niche-discovery",
        "market": "US",
        "language": "en-US",
        "title_style": "cross-category-breakout",
        "seeds": [
            "aviation black box mystery",
            "engineering disaster explained",
            "microscopic world documentary",
            "shipwreck mystery deep ocean",
            "space anomaly documentary",
            "abandoned megastructure explained",
        ],
        "modifiers": ["why it failed", "what went wrong", "documentary", "explained"],
        "hook_template": "Potential new channel angle: test 1 high-retention 8-min pilot on '{key}' using existing Abyss 3D/2D + Muse stack.",
        "thumbnail_template": "High-contrast focal visual + crisp mechanism callout for '{key}'.",
        "rss_channels": [],
    },
}

CURIOSITY_TRIGGERS = (
    "why", "how", "what", "secret", "found", "impossible", "survive", "never",
    "deadliest", "worst", "forgotten", "mystery", "twist", "breaks", "escapes",
    "multiplies", "1000", "bi an", "cam dong", "trapped", "disappeared", "deepest",
    "explained", "disaster", "failed", "terrifying", "strange", "real", "hidden",
)

STOPWORDS = {
    "the", "and", "for", "that", "this", "with", "from", "into", "about", "your",
    "are", "was", "were", "have", "has", "had", "not", "but", "you", "can", "will",
    "how", "why", "what", "when", "where", "who", "video", "youtube", "shorts", "full",
}


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def today_vn():
    return datetime.now(VN_TZ).date().isoformat()


def read_json(path: Path, fallback=None):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return fallback


def atomic_write(path: Path, doc: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def tokenize(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9\u00c0-\u024f\u1e00-\u1eff]+", str(text or "").lower())
    return {w for w in words if len(w) >= 3 and w not in STOPWORDS}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if not inter:
        return 0.0
    return inter / max(1, len(a | b))


def fetch_text(url: str, timeout: float = 5.0) -> str | None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except Exception:
        return None


def fetch_youtube_suggest(query: str, hl: str = "en", gl: str = "US", timeout: float = 4.5) -> list[str]:
    """Query free public YouTube search autocomplete endpoint (0 USD, no key)."""
    params = urllib.parse.urlencode({"client": "firefox", "ds": "yt", "hl": hl, "gl": gl, "q": query})
    url = f"https://suggestqueries.google.com/complete/search?{params}"
    raw = fetch_text(url, timeout=timeout)
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list) and len(parsed) >= 2 and isinstance(parsed[1], list):
            return [str(item).strip() for item in parsed[1] if isinstance(item, str) and item.strip()]
    except Exception:
        pass
    return []


def fetch_youtube_rss(channel_id: str, timeout: float = 5.0) -> list[dict]:
    """Fetch latest 15 public uploads via free YouTube Atom RSS feed (0 USD)."""
    if not re.fullmatch(r"UC[\w-]{22}", str(channel_id or "")):
        return []
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
    raw = fetch_text(url, timeout=timeout)
    if not raw:
        return []
    out = []
    try:
        root = ET.fromstring(raw)
        ns = {
            "atom": "http://www.w3.org/2005/Atom",
            "yt": "http://www.youtube.com/xml/schemas/2015",
            "media": "http://search.yahoo.com/mrss/",
        }
        author = root.findtext("atom:title", default="", namespaces=ns)
        for entry in root.findall("atom:entry", ns)[:15]:
            vid = entry.findtext("yt:videoId", default="", namespaces=ns)
            title = entry.findtext("atom:title", default="", namespaces=ns)
            pub = entry.findtext("atom:published", default="", namespaces=ns)
            stats = entry.find(".//media:statistics", ns)
            views = int(stats.attrib["views"]) if stats is not None and stats.attrib.get("views", "").isdigit() else None
            if vid and title:
                out.append({
                    "id": vid,
                    "title": title.strip(),
                    "channel": author.strip() or channel_id,
                    "channel_id": channel_id,
                    "published": pub,
                    "views": views,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                })
    except Exception:
        return []
    return out


def load_profiles(data_root: Path) -> dict:
    custom_path = data_root / "data/radar/profiles.json"
    saved = read_json(custom_path, {}) or {}
    merged = {}
    for slug, default in DEFAULT_PROFILES.items():
        override = saved.get(slug) if isinstance(saved.get(slug), dict) else {}
        combined = {**default, **override}
        if not combined.get("rss_channels") and default.get("rss_channels"):
            combined["rss_channels"] = list(default["rss_channels"])
        merged[slug] = combined
    for slug, override in saved.items():
        if slug not in merged and isinstance(override, dict):
            merged[slug] = {**DEFAULT_PROFILES["abyss-fieldnotes"], **override}
    return merged


def collect_own_titles(data_root: Path, slug: str) -> list[str]:
    titles = []
    cp = read_json(data_root / "production/channels" / slug / "checkpoint.json", {}) or {}
    if cp.get("title"):
        titles.append(str(cp["title"]))
    for q in cp.get("queue") or []:
        if isinstance(q, dict) and q.get("title"):
            titles.append(str(q["title"]))
    links = read_json(data_root / "data/channel-links.json", {}) or {}
    yt_id = (
        cp.get("youtube_channel_id")
        or links.get(slug)
        or ("UC0HHGW2X_MPmuB8CQ_HzV_Q" if slug == "abyss-fieldnotes" else ("UCrTkobPvAIWmyQMqqojUOnA" if slug == "weather-casebook" else None))
    )
    if yt_id:
        obs = read_json(data_root / "data/channel-observations" / f"{yt_id}.json", {}) or {}
        for v in obs.get("videos") or []:
            if v.get("title"):
                titles.append(str(v["title"]))
    return titles


def collect_board_competitors(data_root: Path, slug: str) -> list[dict]:
    board = read_json(data_root / "data/channel-board.json", {}) or {}
    cp = read_json(data_root / "production/channels" / slug / "checkpoint.json", {}) or {}
    ch_name = (cp.get("name") or "").strip().lower()
    board_ch = next(
        (c for c in (board.get("channels") or []) if (c.get("name") or "").strip().lower() == ch_name or c.get("slug") == slug),
        None,
    )
    if not board_ch:
        return []
    rivals = [r for r in (board.get("competitors") or []) if r.get("channelId") == board_ch.get("id") and not r.get("archived")]
    return rivals


def load_growth_hint(data_root: Path, slug: str) -> dict:
    plan = read_json(data_root / "data/growth" / f"{slug}-evolution-plan.json", {}) or {}
    bandit = plan.get("packaging_bandit") or {}
    default_best = "storm-charcoal" if slug == "weather-casebook" else "engraving-question"
    default_explore = "radar-aerial-split" if slug == "weather-casebook" else "contrast-mystery"
    return {
        "best_archetype": bandit.get("exploit_best") or default_best,
        "explore_archetype": bandit.get("thompson_pick") or default_explore,
        "median_views": plan.get("median_views", 0),
        "top_directive": (plan.get("gepa_pareto_directives") or [{}])[0].get("mutation", ""),
    }


DOC_TITLE_ARCHETYPES = (
    # Curated viral US documentary archetypes (strictly <= 55 chars, zero robotic "Shouldn't Be Possible")
    ("experiment_outcome", "Scientists Filmed {entity} 6,500 Feet Down"),
    ("survival_threat", "Why You'd Never Want to Meet {entity}"),
    ("biology_rupture", "Nothing Survives Down Here. Except {entity}."),
    ("forensic_clue", "What Scientists Found Inside {entity}"),
    ("impossible_scale", "The Deep-Sea Physics Behind {entity}"),
    ("apex_reversal", "Inside {entity}: 2 Miles Below Sunlight"),
)

WEATHER_TITLE_ARCHETYPES = (
    # Curated viral US weather documentary archetypes (strictly <= 55 chars)
    ("storm_charcoal", "The Night {entity} Vanished Off Radar"),
    ("radar_aerial_split", "Inside {entity}: When the Warnings Failed"),
    ("survival_blueprint", "How Anyone Survived {entity}"),
    ("contrast_mystery", "Why {entity} Caught Everyone Off Guard"),
    ("number_proof", "The 15 Minutes That Changed {entity}"),
    ("micro_timeline", "What Happened When {entity} Hit Town"),
)

_TRAILING_STOPS = {"a", "an", "the", "of", "in", "on", "at", "to", "for", "with", "and", "or", "by", "from"}


def _fit_title_limit(text: str, max_len: int = 55) -> str:
    clean = re.sub(r"\s+", " ", str(text or "").strip())
    if len(clean) <= max_len:
        return clean
    end_punct = clean[-1] if clean[-1] in ("?", ".") else ""
    body = clean[:-1].rstrip() if end_punct else clean
    budget = max_len - len(end_punct)
    words = body.split(" ")
    kept = []
    for w in words:
        cand = (" ".join(kept + [w])).strip()
        if len(cand) <= budget:
            kept.append(w)
        else:
            break
    while len(kept) > 2 and kept[-1].lower().strip(",;:-—") in _TRAILING_STOPS:
        kept.pop()
    out = " ".join(kept).rstrip(",;:-— ")
    if not out:
        out = body[:budget].rstrip()
    return (out + end_punct)[:max_len]


def _format_entity(keyword: str, max_chars: int = 24) -> str:
    clean = re.sub(r"\s+", " ", str(keyword or "").strip())
    # Strip leading question/search filler so entity plugs cleanly into documentary templates
    clean = re.sub(r"^(?:why does|how does|what happens to|what is|scientists found|video of)\s+", "", clean, flags=re.I).strip(" ?!.")
    if not clean:
        clean = str(keyword or "").strip()
    words = [w.capitalize() if w.lower() not in ("of", "in", "the", "and", "on", "to") or i == 0 else w.lower() for i, w in enumerate(clean.split())]
    out = " ".join(words)
    if len(out) <= max_chars:
        return out
    return _fit_title_limit(out, max_chars)


def make_suggested_title(keyword: str, profile: dict, best_archetype: str) -> str:
    clean = re.sub(r"\s+", " ", str(keyword or "").strip())
    if not clean:
        return ""
    lang = profile.get("language", "en-US")
    style = profile.get("title_style", "forensic-documentary")
    if lang.startswith("vi"):
        return f"Bí ẩn phía sau {clean} (Và cú lật không ai ngờ)"
    titled = clean[0].upper() + clean[1:]
    if style == "historical-casebook":
        wx_clean = re.sub(r"^(?:how it happened|documentary|timeline|trapped)\s+", "", clean, flags=re.I)
        wx_clean = re.sub(r"\s+(?:documentary|timeline|how it happened|trapped)$", "", wx_clean, flags=re.I).strip() or clean
        if re.match(r"^(?:why|how|what)\s+(?:did|was|were|does|do|is|are|happened)\b", wx_clean, re.I) and len(wx_clean) <= 54:
            q = (wx_clean[0].upper() + wx_clean[1:]).rstrip("?.!") + "?"
            return _fit_title_limit(q, 55)
        entity = _format_entity(wx_clean, max_chars=24)
        entity = re.sub(r"\b(?:Us|Ef[0-5]|F[0-5]|Mph|Noaa|Nws)\b", lambda m: m.group(0).upper(), entity)
        wx_pref = {
            "storm-charcoal": 0,
            "radar-aerial-split": 1,
            "survival-blueprint": 2,
            "contrast-mystery": 3,
            "number-proof": 4,
        }
        base_idx = wx_pref.get(best_archetype, 0)
        h_idx = hashlib.sha256(clean.lower().encode("utf-8")).digest()[0]
        pick_idx = base_idx if (h_idx % 2 == 0) else (h_idx % len(WEATHER_TITLE_ARCHETYPES))
        _, tpl = WEATHER_TITLE_ARCHETYPES[pick_idx]
        candidate = tpl.format(entity=entity)
        if len(candidate) > 55:
            short_entity = _format_entity(wx_clean, max_chars=18)
            short_entity = re.sub(r"\b(?:Us|Ef[0-5]|F[0-5]|Mph|Noaa|Nws)\b", lambda m: m.group(0).upper(), short_entity)
            candidate = tpl.format(entity=short_entity)
        return _fit_title_limit(candidate, 55)
    if style == "narrative-twist":
        return _fit_title_limit(f"{titled.title()} — One Clue Changed Everything", 55)
    if style == "satisfying-sim":
        return _fit_title_limit(f"{titled.title()} Until The Physics Breaks", 55)

    # Viral US documentary archetypes (<= 55 chars, never robotic "Shouldn't Be Possible")
    if re.match(r"^(?:why|how|what)\b", clean, re.I) and len(clean) <= 54:
        q = titled.rstrip("?.!") + "?"
        return _fit_title_limit(q, 55)

    entity = _format_entity(clean, max_chars=24)
    arch_pref = {
        "engraving-question": 1,  # Why You'd Never Want to Meet {entity}
        "contrast-mystery": 2,    # Nothing Survives Down Here. Except {entity}.
        "number-proof": 0,        # Scientists Filmed {entity} 6,500 Feet Down
        "split-before-after": 3,  # What Scientists Found Inside {entity}
        "dramatic-reaction": 5,   # How {entity} Survives 2 Miles Underwater
    }
    base_idx = arch_pref.get(best_archetype, 0)
    h_idx = hashlib.sha256(clean.lower().encode("utf-8")).digest()[0]
    # Rotate deterministically across curated archetypes while biasing toward best_archetype
    pick_idx = base_idx if (h_idx % 2 == 0) else (h_idx % len(DOC_TITLE_ARCHETYPES))
    _, tpl = DOC_TITLE_ARCHETYPES[pick_idx]
    candidate = tpl.format(entity=entity)
    if len(candidate) > 55:
        short_entity = _format_entity(clean, max_chars=18)
        candidate = tpl.format(entity=short_entity)
    return _fit_title_limit(candidate, 55)


def score_candidate(
    key: str,
    *,
    suggest_ranks: list[int],
    rss_matches: list[dict],
    own_token_sets: list[set[str]],
    prev_keys: set[str],
    profile: dict,
    growth: dict,
) -> dict:
    tokens = tokenize(key)
    # 1. Demand score from YouTube Suggest ranks (0-40)
    if suggest_ranks:
        best_rank = min(suggest_ranks)
        rank_pts = max(14, 34 - best_rank * 2)
        freq_bonus = min(8, (len(suggest_ranks) - 1) * 4)
        demand_score = min(42, rank_pts + freq_bonus)
    else:
        demand_score = 18

    # 2. Outlier / competitor velocity signal (0-28)
    outlier_score = 0
    if rss_matches:
        max_ratio = max((m.get("outlier_ratio") or 1.0) for m in rss_matches)
        outlier_score = min(28, int(10 + min(max_ratio, 4.0) * 4.5))
    elif any(len(t) >= 5 for t in tokens):
        outlier_score = 10

    # 3. Curiosity / hook trigger fit (0-18)
    low = key.lower()
    trigger_hits = sum(1 for trig in CURIOSITY_TRIGGERS if trig in low)
    length_bonus = 6 if 3 <= len(key.split()) <= 8 else 2
    fit_score = min(18, trigger_hits * 5 + length_bonus)

    # 4. Novelty vs channel's own covered episodes (0-12 or penalty)
    max_sim = max((jaccard(tokens, own) for own in own_token_sets), default=0.0)
    covered_already = max_sim >= 0.62
    novelty_score = -22 if covered_already else (12 if max_sim < 0.25 else 6)

    total = max(5, min(99, int(round(demand_score + outlier_score + fit_score + novelty_score))))
    is_new_today = key.lower() not in prev_keys

    if total >= 74 or (rss_matches and any((m.get("outlier_ratio") or 0) >= 2.0 for m in rss_matches)):
        velocity_tag = "breakout"
    elif total >= 58:
        velocity_tag = "rising"
    else:
        velocity_tag = "evergreen"

    best_arch = growth.get("best_archetype") or "engraving-question"
    key_id = hashlib.sha256(f"{profile.get('engine')}:{key.lower()}".encode("utf-8")).hexdigest()[:12]
    return {
        "key_id": key_id,
        "keyword": key,
        "opportunity_score": total,
        "velocity_tag": velocity_tag,
        "is_new_today": is_new_today,
        "covered_already": covered_already,
        "suggested_title": make_suggested_title(key, profile, best_arch),
        "hook_angle": profile.get("hook_template", "").replace("{key}", key),
        "thumbnail_concept": profile.get("thumbnail_template", "").replace("{key}", key),
        "recommended_archetype": growth.get("explore_archetype") or best_arch,
        "signals": {
            "suggest_hits": len(suggest_ranks),
            "best_suggest_rank": min(suggest_ranks) if suggest_ranks else None,
            "competitor_matches": len(rss_matches),
            "max_outlier_ratio": round(max((m.get("outlier_ratio") or 0.0) for m in rss_matches), 2) if rss_matches else None,
            "top_competitor_video": rss_matches[0] if rss_matches else None,
        },
    }


def scan_channel(
    data_root: Path,
    slug: str,
    profile: dict,
    *,
    offline: bool = False,
    prev_keys: set[str] | None = None,
    max_seeds: int = 5,
    max_results: int = 12,
) -> dict:
    prev_keys = prev_keys or set()
    own_titles = collect_own_titles(data_root, slug)
    own_token_sets = [tokenize(t) for t in own_titles if t]
    growth = load_growth_hint(data_root, slug)
    rivals = collect_board_competitors(data_root, slug)

    hl = "vi" if str(profile.get("language", "")).startswith("vi") else "en"
    gl = "VN" if hl == "vi" else "US"

    # 1. Collect live YouTube Suggest queries (bounded fast fan-out)
    suggest_map: dict[str, list[int]] = {}
    network_live = False
    seeds = [str(s).strip() for s in (profile.get("seeds") or []) if str(s).strip()][:max_seeds]
    modifiers = [str(m).strip() for m in (profile.get("modifiers") or []) if str(m).strip()][:2]

    queries = []
    for seed in seeds:
        queries.append(seed)
    if seeds and modifiers:
        queries.append(f"{modifiers[0]} {seeds[0]}")
        if len(seeds) > 1 and len(modifiers) > 1:
            queries.append(f"{seeds[1]} {modifiers[1]}")

    if not offline:
        with ThreadPoolExecutor(max_workers=6) as pool:
            for suggestions in pool.map(lambda q: fetch_youtube_suggest(q, hl=hl, gl=gl, timeout=4.0), queries):
                if suggestions:
                    network_live = True
                for rank, text in enumerate(suggestions[:8]):
                    norm = re.sub(r"\s+", " ", text.strip())
                    if len(norm) < 6 or len(norm) > 95:
                        continue
                    suggest_map.setdefault(norm.lower(), []).append(rank)
    else:
        for idx, seed in enumerate(seeds):
            for m_i, mod in enumerate(modifiers):
                cand = f"{mod} {seed}" if m_i == 0 else f"{seed} {mod}"
                suggest_map.setdefault(cand.lower(), []).append(idx + m_i)

    # 2. Collect Competitor RSS videos (parallel fan-out, resilient fallback if any feed fails)
    rss_ids = list(dict.fromkeys(profile.get("rss_channels") or []))
    for r in rivals:
        m = re.search(r"/channel/(UC[\w-]{22})", str(r.get("url") or ""))
        if m and m.group(1) not in rss_ids:
            rss_ids.append(m.group(1))
    rss_videos = []
    if not offline and rss_ids:
        target_ids = rss_ids[:10]
        with ThreadPoolExecutor(max_workers=min(7, len(target_ids))) as pool:
            fetched_lists = list(pool.map(lambda cid: fetch_youtube_rss(cid, timeout=5.0), target_ids))
        for vids in fetched_lists:
            if vids:
                network_live = True
                counts = [v["views"] for v in vids if isinstance(v.get("views"), int) and v["views"] > 0]
                med = statistics.median(counts) if counts else None
                for v in vids:
                    ratio = round(v["views"] / med, 2) if (med and med > 0 and isinstance(v.get("views"), int)) else 1.0
                    v["channel_median"] = int(round(med)) if med else None
                    v["outlier_ratio"] = ratio
                rss_videos.extend(vids)

    # Also read local peer_watch snapshot if available (check visual-lab/peer-watch/{slug}.json FIRST)
    peer_pub = (
        read_json(data_root / "production/visual-lab/peer-watch" / f"{slug}.json", None)
        or read_json(data_root / "production/channels" / slug / "peer-watch/readings.json", {})
        or {}
    )
    peer_outliers = []
    seen_peer_vids: set[str] = set()
    if peer_pub.get("days"):
        latest_day = peer_pub["days"][0]
        for p in latest_day.get("peers") or []:
            med = p.get("median") or 0
            for slot in ("growing", "latest"):
                v = p.get(slot)
                if isinstance(v, dict) and v.get("title"):
                    vid_id = str(v.get("id") or "")
                    if vid_id and vid_id in seen_peer_vids:
                        continue
                    if vid_id:
                        seen_peer_vids.add(vid_id)
                    ratio = round(v["views"] / med, 2) if (med and v.get("views")) else 1.0
                    peer_outliers.append({
                        "id": vid_id,
                        "title": v["title"],
                        "channel": p.get("name", ""),
                        "views": v.get("views"),
                        "delta": v.get("delta"),
                        "outlier_ratio": ratio,
                        "url": f"https://www.youtube.com/watch?v={vid_id}" if vid_id else "",
                    })

    all_comp_videos = rss_videos + peer_outliers

    # If network was unreachable (offline machine), still synthesize clean evergreen candidates from seeds + competitors
    if not suggest_map:
        for idx, seed in enumerate(seeds):
            for m_i, mod in enumerate(modifiers):
                cand = f"{mod} {seed}" if m_i == 0 else f"{seed} {mod}"
                suggest_map.setdefault(cand.lower(), []).append(idx + m_i)
        for v in all_comp_videos[:6]:
            suggest_map.setdefault(v["title"].lower(), []).append(0)

    # Score every candidate key
    scored = []
    for low_key, ranks in suggest_map.items():
        k_toks = tokenize(low_key)
        matches = [
            v for v in all_comp_videos
            if jaccard(k_toks, tokenize(v.get("title", ""))) >= 0.25
        ]
        matches.sort(key=lambda v: (v.get("outlier_ratio") or 0, v.get("views") or 0), reverse=True)
        scored.append(score_candidate(
            low_key,
            suggest_ranks=ranks,
            rss_matches=matches,
            own_token_sets=own_token_sets,
            prev_keys=prev_keys,
            profile=profile,
            growth=growth,
        ))

    # Promote standout competitor outlier videos directly as inspiration keys if not already present
    seen_keys = {c["keyword"].lower() for c in scored}
    for v in sorted(all_comp_videos, key=lambda x: (x.get("outlier_ratio") or 0, x.get("delta") or 0), reverse=True)[:4]:
        title_clean = re.sub(r"\s+", " ", str(v.get("title") or "").strip())
        if not title_clean or title_clean.lower() in seen_keys:
            continue
        if (v.get("outlier_ratio") or 0) >= 1.5 or (v.get("delta") or 0) > 0:
            seen_keys.add(title_clean.lower())
            scored.append(score_candidate(
                title_clean,
                suggest_ranks=[],
                rss_matches=[v],
                own_token_sets=own_token_sets,
                prev_keys=prev_keys,
                profile=profile,
                growth=growth,
            ))

    scored.sort(key=lambda x: (not x["covered_already"], x["opportunity_score"], x["is_new_today"]), reverse=True)
    top_keys = scored[:max_results]
    breakout_count = sum(1 for k in top_keys if k["velocity_tag"] == "breakout" and not k["covered_already"])
    new_count = sum(1 for k in top_keys if k["is_new_today"] and not k["covered_already"])

    return {
        "channel": slug,
        "engine": profile.get("engine", "doc-2d-3d"),
        "market": profile.get("market", "US"),
        "language": profile.get("language", "en-US"),
        "scanned_at": now_iso(),
        "source": "youtube-suggest+rss" if network_live else "local-seeds+observations",
        "seeds_used": seeds,
        "competitors_tracked": len(rivals) + len(rss_ids),
        "competitor_videos_scanned": len(all_comp_videos),
        "breakout_count": breakout_count,
        "new_today_count": new_count,
        "growth_hint": growth,
        "keys": top_keys,
    }


def load_previous_keys(data_root: Path, today: str) -> dict[str, set[str]]:
    daily_dir = data_root / "data/radar/daily"
    if not daily_dir.is_dir():
        return {}
    prior_files = sorted(f for f in daily_dir.glob("????-??-??.json") if f.stem < today)
    if not prior_files:
        return {}
    prev = read_json(prior_files[-1], {}) or {}
    out = {}
    for slug, block in (prev.get("channels") or {}).items():
        out[slug] = {str(k.get("keyword", "")).lower() for k in (block.get("keys") or [])}
    return out


def run_radar(data_root: Path, channels: list[str] | None = None, offline: bool = False) -> dict:
    profiles = load_profiles(data_root)
    today = today_vn()
    prev_by_ch = load_previous_keys(data_root, today)
    existing_latest = read_json(data_root / "data/radar/latest.json", {}) or {}
    merged_channels = dict(existing_latest.get("channels") or {})

    targets = channels if channels else list(profiles.keys())
    valid_targets = [s for s in targets if s in profiles]
    with ThreadPoolExecutor(max_workers=min(6, max(1, len(valid_targets)))) as pool:
        futs = {
            slug: pool.submit(
                scan_channel,
                data_root,
                slug,
                profiles[slug],
                offline=offline,
                prev_keys=prev_by_ch.get(slug, set()),
            )
            for slug in valid_targets
        }
        for slug, fut in futs.items():
            merged_channels[slug] = fut.result()

    report = {
        "schema": 1,
        "day": today,
        "generated_at": now_iso(),
        "offline_mode": offline,
        "channels_scanned": targets,
        "channels": merged_channels,
    }
    atomic_write(data_root / "data/radar/daily" / f"{today}.json", report)
    atomic_write(data_root / "data/radar/latest.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--channel", action="append", help="Specific channel slug(s) to scan (omit for all 5 + _new-niches)")
    parser.add_argument("--offline", action="store_true", help="Skip live network calls and score from local seeds/observations")
    parser.add_argument("--data-root", type=Path, default=DATA_ROOT)
    args = parser.parse_args()

    socket.setdefaulttimeout(5.0)
    report = run_radar(args.data_root, channels=args.channel, offline=args.offline)
    summary = {
        "ok": True,
        "day": report["day"],
        "generated_at": report["generated_at"],
        "channels_scanned": report["channels_scanned"],
        "counts": {
            ch: {
                "keys": len(block.get("keys") or []),
                "breakouts": block.get("breakout_count", 0),
                "source": block.get("source"),
                "top_key": (block.get("keys") or [{}])[0].get("keyword", ""),
                "top_score": (block.get("keys") or [{}])[0].get("opportunity_score", 0),
            }
            for ch, block in report["channels"].items()
            if ch in report["channels_scanned"]
        },
    }
    sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
