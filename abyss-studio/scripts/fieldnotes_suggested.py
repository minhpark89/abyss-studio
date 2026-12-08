"""Read comparable Suggested traffic totals and referring videos for recent Abyss releases."""
from datetime import datetime, timedelta
from youtube_account import DATA_URL, GoogleError, items
from youtube_reports import PACIFIC, query

def read_suggested(token, channel, feed, previous=None):
    today = datetime.now(PACIFIC).date()
    earliest = today - timedelta(days=14)
    reports = dict((previous or {}).get("videos", {}))
    requested = set()
    for vid, entry in feed.get("videos", {}).items():
        published = datetime.fromisoformat(entry["published"]).astimezone(PACIFIC).date()
        if published < earliest or published > today:
            continue
        common = dict(filters=f"video=={vid}")
        source_filter = f"video=={vid};insightTrafficSourceType==RELATED_VIDEO"
        try:
            totals = query(token, channel, published, today, "views,estimatedMinutesWatched",
                           dimensions="insightTrafficSourceType", **common)
            details = query(token, channel, published, today, "views,estimatedMinutesWatched",
                            dimensions="insightTrafficSourceDetail", filters=source_filter, sort="-views", maxResults=25)
        except GoogleError as exc:
            reports[vid] = {**reports.get(vid, {}), "refresh_error":str(exc)}
            continue
        record = next((r for r in totals if r["insightTrafficSourceType"]=="RELATED_VIDEO"), None)
        referrals = [{"id":r["insightTrafficSourceDetail"], "views":r["views"], "minutes":r["estimatedMinutesWatched"]}
                     for r in details]
        requested.update(r["id"] for r in referrals if len(r["id"])==11)
        reports[vid] = {"title":entry["title"], "start_pacific":str(published), "end_requested_pacific":str(today),
                        "availability":"available" if totals else "awaiting_processed_data",
                        "suggested":record, "referrers":referrals, "reported_detail_views":sum(r["views"] for r in referrals)}
    lookup=dict((previous or {}).get("source_videos", {}))
    missing=sorted(requested-set(lookup))
    for i in range(0,len(missing),50):
        videos=items(token, DATA_URL+"videos", {"part":"snippet","id":",".join(missing[i:i+50])})
        lookup.update({v["id"]:{"title":v["snippet"]["title"],"channel":v["snippet"]["channelTitle"]} for v in videos})
    return {"videos":reports, "source_videos":lookup, "queried_at":datetime.now(PACIFIC).isoformat(timespec="seconds")}

