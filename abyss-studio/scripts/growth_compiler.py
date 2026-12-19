"""Closed-Loop YouTube Growth Compiler: Composite Watch-Time/Retention Scoring, Thompson Sampling Packaging Bandits & GEPA Reflective Evolution Plans (0 USD)."""
import argparse
import json
import math
import os
import random
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT

DEFAULT_ARCHETYPES = (
    "engraving-question",
    "contrast-mystery",
    "number-proof",
    "split-before-after",
    "dramatic-reaction",
)

WEATHER_ARCHETYPES = (
    "storm-charcoal",
    "radar-aerial-split",
    "survival-blueprint",
    "contrast-mystery",
    "number-proof",
)

CHANNEL_ARCHETYPES = {
    "weather-casebook": WEATHER_ARCHETYPES,
}

PRIMARY_YT_BY_SLUG = {
    "abyss-fieldnotes": "UC0HHGW2X_MPmuB8CQ_HzV_Q",
    "weather-casebook": "UCrTkobPvAIWmyQMqqojUOnA",
}

SHORT_MAX_SECONDS = 65


def classify_is_short(video: dict) -> bool:
    """Classify a video as Short vs Long-form using duration_s <= 65, explicit flags, or #shorts cue."""
    if isinstance(video.get("is_short"), bool):
        return video["is_short"]
    dur = video.get("duration_s")
    if isinstance(dur, (int, float)) and dur > 0:
        return dur <= SHORT_MAX_SECONDS
    title = str(video.get("title") or "").lower()
    ep = str(video.get("episode") or "").lower()
    if "#shorts" in title or "#short" in title or "short" in ep:
        return True
    return False


def summarize_pool(pool_videos: list[dict]) -> dict:
    view_vals = [v["views"] for v in pool_videos if isinstance(v.get("views"), (int, float))]
    median_views = round(statistics.median(view_vals), 1) if view_vals else 0.0
    ranked = sorted(pool_videos, key=lambda v: v.get("views") or -1, reverse=True)
    outliers = [v for v in ranked if median_views > 0 and (v.get("views") or 0) >= median_views * 1.8][:5]
    laggards = [v for v in reversed(ranked) if median_views > 0 and (v.get("views") or 0) <= median_views * 0.6][:5]
    return {
        "count": len(pool_videos),
        "median_views": median_views,
        "outliers": outliers,
        "underperformers": laggards,
    }


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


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


def weighted_ctr(reach_by_day) -> tuple[int, float | None]:
    """Compute impression-weighted CTR (never unweighted average)."""
    total_impr = 0
    weighted_clicks = 0.0
    if isinstance(reach_by_day, dict):
        items = reach_by_day.values()
    elif isinstance(reach_by_day, list):
        items = reach_by_day
    else:
        return 0, None
    for row in items:
        if isinstance(row, (list, tuple)) and len(row) >= 2:
            impr, ctr = row[0], row[1]
        elif isinstance(row, dict):
            impr, ctr = row.get("impressions", 0), row.get("ctr", 0)
        else:
            continue
        if isinstance(impr, (int, float)) and isinstance(ctr, (int, float)) and impr > 0:
            total_impr += int(impr)
            weighted_clicks += impr * (ctr / 100.0 if ctr > 1.0 else ctr)
    if total_impr == 0:
        return 0, None
    return total_impr, round(weighted_clicks / total_impr, 4)


def composite_score(watch_time_share: float, retention_30s: float, avd_pct: float, qa_pass_rate: float = 1.0) -> float:
    """Anti-clickbait composite North-Star score: Watch-Time Share * 30s Retention * AVD% * QA."""
    w = max(0.0, min(1.0, float(watch_time_share)))
    r = max(0.0, min(1.0, float(retention_30s)))
    a = max(0.0, min(1.0, float(avd_pct)))
    q = max(0.0, min(1.0, float(qa_pass_rate)))
    return round(w * r * a * q, 5)


def load_bandits(data_root: Path) -> dict:
    path = data_root / "data/growth/bandit-posteriors.json"
    doc = read_json(path, {"schema": 1, "channels": {}})
    if not isinstance(doc.get("channels"), dict):
        doc["channels"] = {}
    return doc


def archetypes_for_channel(channel: str) -> tuple[str, ...]:
    return CHANNEL_ARCHETYPES.get(channel, DEFAULT_ARCHETYPES)


def ensure_channel_bandit(doc: dict, channel: str) -> dict:
    ch = doc["channels"].setdefault(channel, {})
    for arch in archetypes_for_channel(channel):
        ch.setdefault(arch, {"alpha": 1.0, "beta": 1.0, "trials": 0, "wins": 0, "avg_composite": 0.0, "clickbait_penalties": 0})
    return ch


def record_bandit_outcome(data_root: Path, payload: dict) -> dict:
    channel = str(payload.get("channel") or "").strip()
    archetype = str(payload.get("archetype") or "").strip()
    if not channel or not archetype:
        raise ValueError("channel and archetype are required")
    wt_share = float(payload.get("watch_time_share", 0.35))
    ret_30s = float(payload.get("retention_30s", 0.5))
    avd_pct = float(payload.get("avd_pct", 0.4))
    ctr = payload.get("ctr")
    qa_pass = float(payload.get("qa_pass_rate", 1.0))
    baseline = float(payload.get("baseline_composite", 0.08))

    score = composite_score(wt_share, ret_30s, avd_pct, qa_pass)
    # Clickbait guard: high CTR (>8%) with cratered 30s retention (<35%) is explicitly penalized!
    clickbait_trap = (isinstance(ctr, (int, float)) and ctr >= 0.08 and ret_30s < 0.35)
    won = (score >= baseline) and not clickbait_trap

    doc = load_bandits(data_root)
    arms = ensure_channel_bandit(doc, channel)
    arm = arms.setdefault(archetype, {"alpha": 1.0, "beta": 1.0, "trials": 0, "wins": 0, "avg_composite": 0.0, "clickbait_penalties": 0})
    arm["trials"] += 1
    if won:
        arm["alpha"] = round(arm["alpha"] + 1.0, 3)
        arm["wins"] += 1
    else:
        penalty = 2.0 if clickbait_trap else 1.0
        arm["beta"] = round(arm["beta"] + penalty, 3)
        if clickbait_trap:
            arm["clickbait_penalties"] += 1
    arm["avg_composite"] = round(((arm["avg_composite"] * (arm["trials"] - 1)) + score) / arm["trials"], 5)
    doc["updated_at"] = now_iso()
    atomic_write(data_root / "data/growth/bandit-posteriors.json", doc)

    return {
        "ok": True,
        "channel": channel,
        "archetype": archetype,
        "composite_score": score,
        "won": won,
        "clickbait_trap": clickbait_trap,
        "posterior": arm,
    }


def sample_bandit_recommendations(arms: dict, seed: int | None = None, channel: str = "") -> dict:
    rng = random.Random(seed)
    fallback_arm = archetypes_for_channel(channel)[0]
    ranked_mean = sorted(
        arms.items(),
        key=lambda kv: kv[1]["alpha"] / max(1e-6, kv[1]["alpha"] + kv[1]["beta"]),
        reverse=True,
    )
    sampled = sorted(
        ((name, rng.betavariate(max(0.1, a["alpha"]), max(0.1, a["beta"]))) for name, a in arms.items()),
        key=lambda kv: kv[1],
        reverse=True,
    )
    return {
        "exploit_best": ranked_mean[0][0] if ranked_mean else fallback_arm,
        "thompson_pick": sampled[0][0] if sampled else fallback_arm,
        "arms": {
            k: {
                **v,
                "expected_win_rate": round(v["alpha"] / max(1e-6, v["alpha"] + v["beta"]), 3),
            }
            for k, v in ranked_mean
        },
    }


def collect_channel_videos(data_root: Path, channel: str) -> tuple[str | None, list[dict]]:
    cp = read_json(data_root / "production/channels" / channel / "checkpoint.json", {}) or {}
    links = read_json(data_root / "data/channel-links.json", {}) or {}
    yt_id = cp.get("youtube_channel_id") or links.get(channel) or PRIMARY_YT_BY_SLUG.get(channel)

    videos = []
    if yt_id:
        obs = read_json(data_root / "data/channel-observations" / f"{yt_id}.json", {}) or {}
        tracking = obs.get("tracking") or {}
        for v in obs.get("videos") or []:
            if v.get("status") != "public":
                continue
            vid = v.get("id")
            tr = tracking.get(vid, {})
            ms = tr.get("milestones") or {}
            # Preserve missed milestones strictly as None (never coerce missing to 0)
            v24 = ms.get("24", {}).get("views") if ms.get("24", {}).get("state") == "captured" else None
            v48 = ms.get("48", {}).get("views") if ms.get("48", {}).get("state") == "captured" else None
            v168 = ms.get("168", {}).get("views") if ms.get("168", {}).get("state") == "captured" else None
            dur_raw = v.get("duration_s")
            duration_s = round(float(dur_raw), 1) if isinstance(dur_raw, (int, float)) and dur_raw > 0 else None
            is_short_raw = v.get("is_short") if isinstance(v.get("is_short"), bool) else (duration_s <= SHORT_MAX_SECONDS if duration_s is not None else None)
            videos.append({
                "id": vid,
                "episode": tr.get("episode") or v.get("episode") or "",
                "title": v.get("title") or "",
                "views": v.get("views"),
                "published_at": v.get("publishedAt"),
                "duration_s": duration_s,
                "is_short": is_short_raw,
                "m24": v24,
                "m48": v48,
                "m168": v168,
            })

    # Enrich from history/storage-2026-12-12/lich-su.jsonl if available on workspace
    hist = CODE_ROOT.parent / "history/storage-2026-12-12/lich-su.jsonl"
    if yt_id and hist.is_file():
        by_id = {v["id"]: v for v in videos}
        for line in hist.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except Exception:
                continue
            if row.get("channelId") != yt_id or row.get("status") != "public":
                continue
            vid = row.get("videoId")
            impr, wctr = weighted_ctr(row.get("reachByDay"))
            hist_dur = row.get("publicSeconds") or row.get("localSeconds") or row.get("duration_s")
            hist_dur_val = round(float(hist_dur), 1) if isinstance(hist_dur, (int, float)) and hist_dur > 0 else None
            target = by_id.get(vid)
            if target is None:
                target = {
                    "id": vid,
                    "episode": row.get("episode") or "",
                    "title": row.get("title") or "",
                    "views": row.get("views"),
                    "published_at": row.get("publishedAt"),
                    "duration_s": hist_dur_val,
                    "is_short": (hist_dur_val <= SHORT_MAX_SECONDS) if hist_dur_val is not None else None,
                    "m24": None,
                    "m48": None,
                    "m168": None,
                }
                videos.append(target)
                by_id[vid] = target
            else:
                if target.get("duration_s") is None and hist_dur_val is not None:
                    target["duration_s"] = hist_dur_val
                if target.get("is_short") is None and target.get("duration_s") is not None:
                    target["is_short"] = target["duration_s"] <= SHORT_MAX_SECONDS
            target["impressions"] = impr
            target["weighted_ctr"] = wctr

    for v in videos:
        v["is_short"] = classify_is_short(v)
        v["pool"] = "shorts" if v["is_short"] else "long_form"

    return yt_id, videos


def compile_channel(data_root: Path, channel: str, seed: int | None = None) -> dict:
    yt_id, videos = collect_channel_videos(data_root, channel)
    long_form_videos = [v for v in videos if not v.get("is_short")]
    shorts_videos = [v for v in videos if v.get("is_short")]

    lf_pool = summarize_pool(long_form_videos)
    sh_pool = summarize_pool(shorts_videos)

    # Top-level outliers, underperformers, median & GEPA rules come STRICTLY from long_form so Shorts NEVER pollute them!
    median_views = lf_pool["median_views"]
    outliers = lf_pool["outliers"]
    laggards = lf_pool["underperformers"]

    bandits = load_bandits(data_root)
    arms = ensure_channel_bandit(bandits, channel)
    bandit_rec = sample_bandit_recommendations(arms, seed=seed, channel=channel)

    # Build GEPA + TextGrad upstream prompt evolution directives strictly from long-form pool
    directives = []
    if outliers:
        top = outliers[0]
        directives.append({
            "target_stage": "brief_hook",
            "pool": "long_form",
            "signal": f"Outlier long-form '{top['title']}' đạt {top['views']} lượt xem (trung vị long-form: {median_views}).",
            "mutation": "Giữ cấu trúc câu hỏi mở màn + bằng chứng thị giác sớm của tập outlier long-form trong 30 giây đầu; tránh mở đề chậm.",
        })
    if laggards:
        low = laggards[0]
        directives.append({
            "target_stage": "thumbnail_and_hook",
            "pool": "long_form",
            "signal": f"Tập long-form '{low['title']}' chỉ đạt {low['views']} lượt xem (dưới 0.6x trung vị long-form).",
            "mutation": f"Thử nghiệm 3 biến thể Test & Compare dùng nhóm bao bì '{bandit_rec['thompson_pick']}', chấm theo Watch-Time Share × Retention 30s (cấm tối ưu CTR thuần).",
        })
    if not directives:
        directives.append({
            "target_stage": "brief_hook",
            "pool": "long_form",
            "signal": "Chưa đủ tập long-form công khai để tách outlier/laggard.",
            "mutation": f"Khởi đầu khám phá với nhóm bao bì '{bandit_rec['thompson_pick']}' và ghi đầy đủ mốc 24h/48h/168h.",
        })
    if sh_pool["count"] > 0:
        sh_top = sh_pool["outliers"][0] if sh_pool["outliers"] else sorted(shorts_videos, key=lambda v: v.get("views") or 0, reverse=True)[0]
        directives.append({
            "target_stage": "shorts_funnel",
            "pool": "shorts",
            "signal": f"Short '{sh_top['title']}' đạt {sh_top.get('views')} lượt xem (pool Shorts tách riêng: {sh_pool['count']} video, trung vị {sh_pool['median_views']}).",
            "mutation": "Gắn Related Video dẫn trực tiếp từ Companion Shorts sang tập long-form tương ứng; không trộn chỉ số Shorts vào quy tắc hook long-form.",
        })

    plan = {
        "compiled_at": now_iso(),
        "channel": channel,
        "youtube_channel_id": yt_id,
        "public_videos_analyzed": len(videos),
        "long_form_videos_analyzed": lf_pool["count"],
        "shorts_videos_analyzed": sh_pool["count"],
        "median_views": median_views,
        "outliers": outliers,
        "underperformers": laggards,
        "pools": {
            "long_form": lf_pool,
            "shorts": sh_pool,
        },
        "packaging_bandit": bandit_rec,
        "gepa_pareto_directives": directives,
        "north_star_formula": "watch_time_share * retention_30s * avd_pct * qa_pass_rate",
        "paid_api_spend_usd": 0.0,
    }
    atomic_write(data_root / "data/growth" / f"{channel}-evolution-plan.json", plan)
    return plan


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("compile")
    c.add_argument("channel")
    c.add_argument("--data-root", type=Path, default=DATA_ROOT)
    c.add_argument("--seed", type=int, default=None)

    b = sub.add_parser("record-bandit")
    b.add_argument("--data-root", type=Path, default=DATA_ROOT)

    args = p.parse_args()
    if args.cmd == "compile":
        out = compile_channel(args.data_root, args.channel, seed=args.seed)
    elif args.cmd == "record-bandit":
        payload = json.loads(sys.stdin.read() or "{}")
        out = record_bandit_outcome(args.data_root, payload)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
