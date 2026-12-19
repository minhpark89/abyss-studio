"""Preview or retire the local delivery MP4 of one published video."""
import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def stamp():
    return datetime.now(timezone.utc).isoformat()


def write(path, doc):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf8", delete=False) as stream:
        temp = Path(stream.name)
        json.dump(doc, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def checked(root, path):
    path = Path(path)
    if not path.is_absolute():
        path = root / path
    if path != path.resolve() or not path.is_relative_to(root):
        raise ValueError("Đường dẫn ra ngoài hồ sơ hoặc đi qua liên kết.")
    return path


@contextmanager
def guard(path):
    # The OS releases this lock if the command is interrupted.
    import sqlite3
    db = sqlite3.connect(path, timeout=1)
    try:
        db.execute("BEGIN IMMEDIATE")
        yield
    finally:
        db.close()


def online(video, channel, duration):
    import requests
    response = requests.get("https://www.youtube.com/watch", params={"v": video}, timeout=15)
    response.raise_for_status()
    match = re.search(r"ytInitialPlayerResponse\s*=\s*", response.text)
    if not match:
        raise ValueError("Chưa đối chiếu được trang video YouTube.")
    player, _ = json.JSONDecoder().raw_decode(response.text[match.end():])
    v = player["videoDetails"]
    meta = player["microformat"]["playerMicroformatRenderer"]
    if (v["videoId"] != video or v["channelId"] != channel or v["isPrivate"]
            or meta["isUnlisted"] or not meta.get("publishDate")
            or abs(int(v["lengthSeconds"]) - duration) > 2):
        raise ValueError("Bản công khai chưa khớp kênh, video và thời lượng.")
    return {"channelId": channel, "videoId": video, "title": v["title"],
            "published": meta["publishDate"], "seconds": int(v["lengthSeconds"]), "checked": stamp()}


def catalog(root, slug, episode, video):
    folder = checked(root, f"production/channels/{slug}")
    cp = read(folder / "checkpoint.json")
    channel = cp.get("youtube_channel_id")
    if not channel:
        links = root / "data/channel-links.json"
        channel = read(links).get(slug) if links.exists() else None
    if not channel:
        raise ValueError("Kênh cần liên kết đúng mã YouTube.")
    series = folder / "series-releases.json"
    release = next((r for r in read(series) if r["id"] == episode), None) if series.exists() else None
    expected = None
    legacy_duration = None
    episode_dir = checked(root, f"production/episodes/{episode}")
    if release:
        expected = release["publication"].get("video_id")
        delivery = checked(folder, release["delivery"])
        name = release["movie"]
        if Path(name).name != name or Path(release["room"]).name != release["room"]:
            raise ValueError("Tên bản giao không hợp lệ.")
        files = [delivery / name, episode_dir / "delivery" / name,
                 root / "production/visual-lab" / release["room"] / name]
        qa = delivery.parent / "qa/master.json"
    else:
        if not re.fullmatch(re.escape(cp["prefix"]) + r"\d+", episode):
            raise ValueError("Tập này thuộc kênh khác.")
        if slug == "abyss-fieldnotes":
            item = next(e for e in read(root / "production/state.json")["episodes"] if e["id"] == episode)
            expected = item["publication"].get("video_id") or (item["publication"].get("url") or "").split("v=")[-1]
            build = item.get("active_build", {})
            movie = build.get("review_file") or build.get("preview_file")
            report = build.get("technical_qc")
            qa = report.get("path") if isinstance(report, dict) else None
            if not qa:
                review = item.get("review_edit", {})
                movie = movie or review.get("file")
                qa = (build.get("delivery_manifest") or {}).get("path") or review.get("manifest")
                legacy_duration = build.get("duration_s") or review.get("duration_s")
        elif cp["episode"] == episode and (cp.get("master") or {}).get("kind") == "full":
            movie, qa = cp["master"]["file"], cp["master"].get("report")
        else:
            raise ValueError("Chưa có hồ sơ master toàn tập cho video này.")
        if not movie:
            raise ValueError("Thiếu đường dẫn master.")
        master = checked(root, movie)
        if not master.is_relative_to(episode_dir) or (master.parent.name != "delivery" and not legacy_duration):
            raise ValueError("Master nằm ngoài gói giao của tập.")
        files = [master]
        qa = checked(root, qa) if qa else master.parent.parent / "qa/master.json"
        if not qa.is_relative_to(episode_dir):
            raise ValueError("Biên bản QA thuộc tập khác.")
    qa = checked(root, qa)
    report = read(qa)
    digest = report.get("sha256", "")
    if legacy_duration:
        entries = report.get("files", []) or report.get("outputs", {}).values()
        digest = next((f["sha256"] for f in entries if f.get("path") == movie), "")
    duration = report.get("duration_s") or report.get("duration_seconds") or legacy_duration
    if not re.fullmatch(r"[0-9a-f]{64}", digest) or not duration or report.get("episode", episode) != episode:
        raise ValueError("Thiếu mã kiểm và thời lượng master trong biên bản QA.")
    if expected and expected != video:
        raise ValueError("Video ID khác hồ sơ đăng của tập.")
    files = [checked(root, f) for f in files]
    if any(f.suffix.lower() != ".mp4" for f in files):
        raise ValueError("Chỉ hỗ trợ master MP4.")
    return folder, channel, expected, files, qa, digest, duration


def archived_files(folder):
    result = {}
    for p in (folder / "archive").glob("*.json"):
        receipt = read(p)
        if (receipt["channel"] == folder.name and receipt["status"] == "archived"
                and receipt.get("publicVideo", {}).get("videoId") == receipt["videoId"]
                and re.fullmatch(r"[0-9a-f]{64}", receipt["sha256"])):
            for f in receipt["files"]:
                if Path(f["path"]).suffix.lower() == ".mp4":
                    result[f["path"]] = (f["bytes"], receipt["sha256"], p)
    return result


def manage(root, slug, episode, video, confirm=None, verify=online):
    if not (re.fullmatch(r"[a-z0-9-]+", slug) and re.fullmatch(r"[A-Z0-9]+", episode)
            and re.fullmatch(r"[\w-]{11}", video, re.ASCII)):
        raise ValueError("Chọn đúng kênh, tập và video ID.")
    folder, channel, expected, paths, qa, digest, duration = catalog(root, slug, episode, video)
    directory = checked(root, folder / "archive")
    receipt = checked(root, directory / (episode + "-" + video + ".json"))
    old = read(receipt) if receipt.is_file() else None
    if old and (old["sha256"] != digest or old["channel"] != slug or old["videoId"] != video):
        raise ValueError("Biên nhận trước thuộc bản giao khác.")
    if old and old["status"] == "archived" and not any(p.exists() for p in paths):
        return old
    proof = verify(video, channel, duration)
    if not expected:
        title_candidates = [paths[0].parent / n for n in ("title-en.txt", "title.en-US.txt", "title.txt")]
        title = next((c for c in title_candidates if c.is_file()), None)
        if not title or title.read_text(encoding="utf-8-sig").strip() != proof["title"]:
            raise ValueError("Chưa gắn ID và tựa công khai khác tựa gói giao.")
    files, stats = [], {}
    previous = {f["path"]: f for f in old["files"]} if old and old["status"] == "pending" else {}
    for p in paths:
        key = p.relative_to(root).as_posix()
        if not p.exists():
            if key in previous:
                files.append(previous[key])
            elif p == paths[0]:
                raise ValueError("Thiếu master và biên nhận dọn tương ứng.")
            continue
        st = p.stat()
        if not p.is_file():
            raise ValueError("Master không phải tệp thường.")
        with p.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError("MP4 khác bản QA. Giữ tệp tại chỗ.")
        files.append({"path": key, "bytes": st.st_size})
        stats[p] = st
    identity = [slug, episode, video, digest, files]
    token = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    groups = {}
    for st in stats.values():
        groups.setdefault((st.st_dev, st.st_ino), []).append(st)
    size = sum(g[0].st_size for g in groups.values() if len(g) == g[0].st_nlink)
    doc = dict(channel=slug, episode=episode, videoId=video, publicVideo=proof, sha256=digest,
               qa=qa.relative_to(root).as_posix(), files=files, estimatedBytes=size, token=token,
               studio=f"https://studio.youtube.com/video/{video}/analytics/tab-overview/period-default",
               status="preview")
    if confirm is None:
        return doc
    if confirm != token:
        raise ValueError("Danh sách bản giao đã đổi. Xem trước lại.")
    directory.mkdir(exist_ok=True)
    with guard(directory / (episode + ".lock.sqlite")):
        for p, st in stats.items():
            current = checked(root, p).stat()
            if (st.st_ino, st.st_mtime_ns, st.st_size) != (current.st_ino, current.st_mtime_ns, current.st_size):
                raise ValueError("Tệp vừa được sửa bởi phiên khác.")
        doc["status"] = "pending"
        write(receipt, doc)
        for p, st in stats.items():
            current = checked(root, p).stat()
            if not os.path.samestat(st, current) or current.st_mtime_ns != st.st_mtime_ns:
                raise ValueError("Bản trên đĩa vừa thay đổi. Đã giữ biên nhận để đối chiếu.")
            p.unlink()
        doc.update(status="archived", archivedAt=stamp())
        write(receipt, doc)
    return doc


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("channel", "episode", "video"):
        parser.add_argument(field)
    parser.add_argument("--confirm", help="Mã xác nhận từ lần xem trước")
    args = parser.parse_args()
    try:
        print(json.dumps(manage(ROOT, args.channel, args.episode, args.video, args.confirm), ensure_ascii=False))
    except Exception as error:
        sys.exit(str(error) or "Chưa có hồ sơ tập.")
