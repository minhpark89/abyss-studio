"""Read Analytics for documented public Short/long pairs during their launch fortnight."""
from datetime import datetime, timedelta, timezone

from youtube_account import GoogleError
from youtube_reports import PACIFIC, query


def episode_shorts(episodes):
    for episode in episodes:
        primary = episode.get("short_review")
        if primary:
            yield episode, primary
        for companion in episode.get("companion_shorts", []):
            yield episode, companion


def read_pairs(token, channel, episodes, previous=None, *, now=None):
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(PACIFIC).date()
    at = now.isoformat(timespec="seconds")
    records = dict(previous or {})
    notes = []
    queried = set()
    for episode, short_info in episode_shorts(episodes):
        long = episode.get("publication") or {}
        short = short_info.get("publication") or {}
        long_id, short_id = long.get("video_id"), short.get("video_id")
        if (long.get("status") != "published" or short.get("status") != "published"
                or not short_id or not long_id or short_id == long_id or short_id in queried
                or short_info.get("related_video_id") != long_id):
            continue
        try:
            long_day = datetime.fromisoformat(long["published_at"]).astimezone(PACIFIC).date()
            short_day = datetime.fromisoformat(short["published_at"]).astimezone(PACIFIC).date()
        except (KeyError, TypeError, ValueError):
            continue
        if not today - timedelta(days=14) <= short_day <= today or long_day > today:
            continue
        queried.add(short_id)
        overlap = max(short_day, long_day)
        short_filter = f"video=={short_id}"
        long_filter = f"video=={long_id}"
        minutes = "views,estimatedMinutesWatched"
        daily = minutes + ",averageViewDuration,averageViewPercentage"
        queries = [
            ("short_daily", short_day, daily + ",engagedViews", "day", short_filter),
            ("long_daily", long_day, daily, "day", long_filter),
            ("short_retention", short_day, "audienceWatchRatio", "elapsedVideoTimeRatio", short_filter),
            ("long_retention", long_day, "audienceWatchRatio", "elapsedVideoTimeRatio", long_filter),
            ("long_sources", overlap, minutes, "insightTrafficSourceType", long_filter),
            ("long_referrers", overlap, minutes, "insightTrafficSourceDetail",
             long_filter + ";insightTrafficSourceType==RELATED_VIDEO"),
        ]
        prior = records.get(short_id) or {}
        earlier = prior.get("reports", {}) if prior.get("long") == long_id else {}
        reports = {}
        for name, start, metrics, dimension, filters in queries:
            params = {"dimensions": dimension, "filters": filters}
            if name == "long_referrers":
                params.update(sort="-views", maxResults=200)
            result = {"start_pacific": str(start), "end_requested_pacific": str(today)}
            try:
                rows = query(token, channel, start, today, metrics, **params)
                result.update(rows=rows, status="available" if rows else "awaiting_data")
            except GoogleError as exc:
                result.update(status="error", message=str(exc))
            if result["status"] != "available":
                old = earlier.get(name, {})
                if old.get("status") == "available":
                    result["last_available"] = {"queried_at": prior["queried_at"],
                                                "end_requested_pacific": old["end_requested_pacific"],
                                                "start_pacific": old["start_pacific"], "rows": old["rows"]}
                elif old.get("last_available"):
                    result["last_available"] = old["last_available"]
            reports[name] = result
        title = short.get("title") or short_info.get("title") or short_id
        records[short_id] = {"episode": episode["id"], "short": short_id, "title": title, "long": long_id,
                             "queried_at": at, "reports": reports}
        available = sum(report["status"] == "available" for report in reports.values())
        errors = sum(report["status"] == "error" for report in reports.values())
        text = f'{episode["id"]} · {title} · {available}/{len(queries)} báo cáo có dữ liệu.'
        if errors:
            text += f" Có {errors} truy vấn gặp lỗi."
        short_days = reports["short_daily"].get("rows")
        if short_days:
            engaged = sum(row["engagedViews"] for row in short_days)
            text += f" Short có {engaged} lượt xem có tương tác trong các ngày đã trả."
        # A named referring video is reported traffic, not telemetry from the Related video button.
        named = next((row for row in reports["long_referrers"].get("rows", [])
                      if row["insightTrafficSourceDetail"] == short_id), None)
        if named is not None:
            text += (f' YouTube liệt kê Short này trong nguồn giới thiệu của tập dài với '
                     f'{named["views"]} lượt xem và {named["estimatedMinutesWatched"]} phút.')
        notes.append(text)
    return records, notes
