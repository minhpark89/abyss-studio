"""0-USD Live Visual Evidence Dossier for Abyss Daily Key Radar.
Fetches real public YouTube search results (thumbnails, titles, views, channel names,
published age, duration) without API keys or touching personal Chrome, then synthesizes
actionable Vietnamese recommendations: whether to make 1 video for an existing channel
or spin up a new series/channel."""
import argparse
import hashlib
import json
import os
import re
import statistics
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT

YT_DATA_RE = re.compile(r"var ytInitialData\s*=\s*(\{.*?\});</script>", re.DOTALL)


def parse_views(text: str) -> int:
    s = str(text or "").strip().lower().replace(",", "").replace(".", "")
    if not s:
        return 0
    m = re.search(r"(\d+(?:\.\d+)?)\s*([kmb])?", str(text or "").strip().lower().replace(",", ""))
    if not m:
        digits = re.sub(r"\D", "", s)
        return int(digits) if digits else 0
    val = float(m.group(1))
    mult = {"k": 1_000, "m": 1_000_000, "b": 1_000_000_000}.get(m.group(2) or "", 1)
    return int(round(val * mult))


def is_recent_under_6m(published_text: str) -> bool:
    s = str(published_text or "").lower()
    if any(u in s for u in ("hour", "day", "week", "giờ", "ngày", "tuần", "h ago", "d ago", "w ago")):
        return True
    m = re.search(r"(\d+)\s*(?:month|mo|tháng)", s)
    if m and int(m.group(1)) <= 6:
        return True
    return False


def parse_duration_sec(length_text: str) -> int:
    parts = [int(p) for p in re.findall(r"\d+", str(length_text or ""))]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    return parts[0] if parts else 0


def fetch_youtube_search(keyword: str, limit: int = 8) -> list[dict]:
    q = urllib.parse.quote_plus(keyword.strip())
    url = f"https://www.youtube.com/results?search_query={q}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        html = resp.read().decode("utf-8", "replace")
    m = YT_DATA_RE.search(html)
    if not m:
        return []
    data = json.loads(m.group(1))
    sections = (
        data.get("contents", {})
        .get("twoColumnSearchResultsRenderer", {})
        .get("primaryContents", {})
        .get("sectionListRenderer", {})
        .get("contents", [])
    )
    videos = []
    seen = set()
    for sec in sections:
        for item in sec.get("itemSectionRenderer", {}).get("contents", []):
            vr = item.get("videoRenderer")
            if not vr:
                continue
            vid = vr.get("videoId")
            if not vid or vid in seen:
                continue
            seen.add(vid)
            title = "".join(r.get("text", "") for r in vr.get("title", {}).get("runs", [])).strip()
            channel = "".join(r.get("text", "") for r in vr.get("ownerText", {}).get("runs", [])).strip()
            views_text = vr.get("viewCountText", {}).get("simpleText") or "".join(
                r.get("text", "") for r in vr.get("viewCountText", {}).get("runs", [])
            )
            published = vr.get("publishedTimeText", {}).get("simpleText") or ""
            length = vr.get("lengthText", {}).get("simpleText") or ""
            views_num = parse_views(views_text)
            dur_s = parse_duration_sec(length)
            videos.append({
                "id": vid,
                "title": title,
                "channel": channel,
                "views": views_num,
                "views_text": views_text or "—",
                "published": published or "—",
                "is_recent": is_recent_under_6m(published),
                "length": length or "—",
                "duration_s": dur_s,
                "is_short": 0 < dur_s <= 65,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            })
            if len(videos) >= limit:
                return videos
    return videos


def detect_visual_patterns(videos: list[dict]) -> list[str]:
    titles = [v["title"].lower() for v in videos]
    patterns = []
    if any(re.search(r"\b(layer|level|every|all|top \d+|\d+ )\b", t) for t in titles):
        patterns.append("Cấu trúc leo thang / phân tầng (mỗi tầng sâu hơn hoặc kịch tính hơn) đang kéo lượt xem cao.")
    if any(re.search(r"\b(why|how|what|secret|mystery|disturbing|strangest|scariest|terrifying)\b|\?", t) for t in titles):
        patterns.append("Tiêu đề khơi tò mò / nghịch lý sinh tồn + bìa tương phản mạnh sáng-tối dễ kéo CTR.")
    long_vids = [v for v in videos if v["duration_s"] >= 480]
    if len(long_vids) >= max(2, len(videos) // 2):
        patterns.append("Khán giả chuộng phim dài 8–20 phút (watch-time sâu) hơn clip quá ngắn.")
    short_vids = [v for v in videos if v["is_short"]]
    if len(short_vids) >= 2:
        patterns.append("Có thể cắt 1 Short 30–45s dẫn thẳng sang phim dài qua Related Video.")
    if not patterns:
        patterns.append("Nên dùng bìa 1 chủ thể trung tâm rõ nét + 3–4 chữ lớn tạo câu hỏi mở ngay giây đầu.")
    return patterns


def build_verdict(keyword: str, channel: str, videos: list[dict]) -> dict:
    if not videos:
        return {
            "code": "narrow_angle",
            "badge": "Chưa đủ bằng chứng live",
            "action_label": "Kiểm lại từ khóa hoặc thử biến thể hẹp hơn",
            "reason": "Không tải được danh sách video tham khảo cho từ khóa này (kiểm tra mạng hoặc đổi từ khóa rõ nghĩa hơn).",
        }

    views = [v["views"] for v in videos if v["views"] > 0]
    median_v = int(statistics.median(views)) if views else 0
    max_v = max(views) if views else 0
    recent_hot = [v for v in videos if v["is_recent"] and v["views"] >= 50_000]
    distinct_ch = len({v["channel"] for v in videos if v["channel"]})
    big_media = sum(1 for v in videos if any(b in v["channel"].lower() for b in ("bbc", "national geographic", "nat geo", "cnn", "discovery")))

    if (channel == "_new-niches" or distinct_ch >= 5) and median_v >= 250_000 and len(recent_hot) >= 2:
        return {
            "code": "new_channel_or_series",
            "badge": "Đủ lực mở Series / Kênh mới",
            "action_label": "Mở Series nhiều tập hoặc tách Kênh mới độc lập",
            "reason": (
                f"Có {distinct_ch} kênh khác nhau cùng ăn view (trung vị {median_v:,} lượt, cao nhất {max_v:,}) "
                f"và {len(recent_hot)} video mới đăng dưới 6 tháng vẫn bùng nổ — nhu cầu thị trường đủ rộng cho cả một series hoặc kênh riêng."
            ),
        }
    if median_v >= 50_000 or len(recent_hot) >= 1:
        extra = f" Lưu ý có {big_media} ông lớn báo chí/TV — nên đánh góc kể chuyện cơ chế/bí ẩn cận cảnh thay vì phim tài liệu tổng quát." if big_media >= 2 else ""
        target_label = "kênh hiện có" if channel == "_new-niches" else f"kênh {channel}"
        return {
            "code": "make_episode",
            "badge": "Nên làm 1 tập test",
            "action_label": f"Chốt làm 1 tập trên {target_label} (Gate 1)",
            "reason": (
                f"Trung vị {median_v:,} lượt xem trên {len(videos)} video dẫn đầu ({distinct_ch} kênh khác nhau), "
                f"{len(recent_hot)} video bứt phá trong 6 tháng gần đây.{extra}"
            ),
        }
    return {
        "code": "narrow_angle",
        "badge": "Cần thu hẹp góc khai thác",
        "action_label": "Đổi sang câu hỏi / sự kiện cụ thể hơn trước khi lập Gate 1",
        "reason": f"Các video hiện tại có trung vị lượt xem thấp ({median_v:,}) hoặc ít tín hiệu mới trong 6 tháng qua.",
    }


def collect_evidence(keyword: str, channel: str = "abyss-fieldnotes", refresh: bool = False, offline: bool = False) -> dict:
    clean_kw = keyword.strip()
    cache_dir = DATA_ROOT / "data/radar-evidence"
    cache_dir.mkdir(parents=True, exist_ok=True)
    key_hash = hashlib.sha256(f"{channel}:{clean_kw.lower()}".encode("utf-8")).hexdigest()[:16]
    cache_file = cache_dir / f"{key_hash}.json"

    if not refresh and not offline and cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8-sig"))
            if cached.get("videos"):
                cached["cached"] = True
                return cached
        except Exception:
            pass

    videos = []
    source = "offline"
    if not offline:
        try:
            videos = fetch_youtube_search(clean_kw, limit=8)
            source = "youtube-live-search"
        except Exception as exc:
            source = f"offline-fallback ({exc})"

    views = [v["views"] for v in videos if v["views"] > 0]
    median_v = int(statistics.median(views)) if views else 0
    max_v = max(views) if views else 0
    recent_hot = sum(1 for v in videos if v["is_recent"] and v["views"] >= 50_000)
    distinct_ch = len({v["channel"] for v in videos if v["channel"]})
    avg_dur_s = int(statistics.mean([v["duration_s"] for v in videos if v["duration_s"] > 0])) if any(v["duration_s"] > 0 for v in videos) else 0
    avg_dur_label = f"{avg_dur_s // 60}:{avg_dur_s % 60:02d}" if avg_dur_s > 0 else "—"

    verdict = build_verdict(clean_kw, channel, videos)
    patterns = detect_visual_patterns(videos)
    doc = {
        "ok": True,
        "cached": False,
        "keyword": clean_kw,
        "channel": channel,
        "source": source,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "stats": {
            "videos_found": len(videos),
            "median_views": median_v,
            "max_views": max_v,
            "recent_hot_6m": recent_hot,
            "distinct_channels": distinct_ch,
            "avg_duration": avg_dur_label,
        },
        "verdict": verdict,
        "visual_patterns": patterns,
        "top_thumbnail": videos[0]["thumbnail"] if videos else "",
        "videos": videos,
    }
    if not offline and videos:
        tmp = cache_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(cache_file)
    return doc


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("keyword", help="Keyword to gather visual YouTube evidence for")
    p.add_argument("--channel", default="abyss-fieldnotes")
    p.add_argument("--refresh", action="store_true")
    p.add_argument("--offline", action="store_true")
    args = p.parse_args()
    out = collect_evidence(args.keyword, channel=args.channel, refresh=args.refresh, offline=args.offline)
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
