"""Read, check or archive a single channel's local handoff. No rendering or network access."""
import argparse
import hashlib
import json
import math
import os
import re
import sys
import tempfile
from datetime import date
from pathlib import Path
from published_media import archived_files

STUDIO = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else Path(__file__).resolve().parents[1]
CHANNELS = STUDIO / "production/channels"

URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
MOJIBAKE_PATTERNS = (
    ("replacement_char", re.compile(r"\ufffd")),
    ("midword_question", re.compile(r"[A-Za-zÀ-ỹ]\?[A-Za-zÀ-ỹ]")),
    ("leading_question_word", re.compile(r"(?<![A-Za-z0-9/=&])\?[A-Za-zÀ-ỹ]{2,}")),
    ("double_question_word", re.compile(r"[A-Za-zÀ-ỹ]\?{2,}|\?{2,}[A-Za-zÀ-ỹ]")),
    ("consonant_stub_question", re.compile(r"(?<!\w)(?:[bcdfghjklmnpqrstvwxzđ]|ch|gh|kh|ng|nh|ph|qu|th|tr)\?(?=\s+[a-zà-ỹ])", re.IGNORECASE)),
    ("latin1_utf8_mojibake", re.compile(r"(?:Ã[\x80-\xbf]|á»|áº|Ä‘|Æ°|Æ¡|â€”|â€“|â€œ|â€|â€˜|â€™)")),
)


def find_mojibake_in_text(text: str) -> list[str]:
    """Detect corrupted '?' or UTF-8-as-ANSI mojibake inside Vietnamese/UTF-8 text while allowing valid URLs & questions."""
    if not text:
        return []
    cleaned = URL_RE.sub(" ", text)
    hits = []
    for kind, pat in MOJIBAKE_PATTERNS:
        m = pat.search(cleaned)
        if m:
            start = max(0, m.start() - 12)
            end = min(len(cleaned), m.end() + 12)
            snippet = cleaned[start:end].replace("\n", " ").strip()
            hits.append(f"{kind}:{snippet!r}")
    return hits


def validate_utf8_record(record: dict) -> list[str]:
    """Reject checkpoint JSON containing ANSI-corrupted '?' or UTF-8 mojibake in active fields before saving.
    Returns any non-fatal warnings for legacy archived episode link labels."""
    issues = []
    warnings = []
    current_ep = str(record.get("episode") or "")

    def walk(obj, path_str: str) -> None:
        if isinstance(obj, str):
            for hit in find_mojibake_in_text(obj):
                issues.append(f"{path_str} ({hit})")
        elif isinstance(obj, dict):
            for k, v in obj.items():
                if path_str == "links":
                    key_hits = find_mojibake_in_text(str(k))
                    if key_hits:
                        is_current = bool(current_ep and current_ep in str(k))
                        target = issues if is_current else warnings
                        for hit in key_hits:
                            target.append(f"links.{k!r} ({hit})")
                    walk(v, f"links.{k}")
                else:
                    for hit in find_mojibake_in_text(str(k)):
                        issues.append(f"{path_str}.<key> ({hit})")
                    walk(v, f"{path_str}.{k}" if path_str else str(k))
        elif isinstance(obj, list):
            for idx, item in enumerate(obj):
                walk(item, f"{path_str}[{idx}]")

    walk(record, "")
    if issues:
        sample = "; ".join(issues[:4])
        raise ValueError(
            f"Phát hiện lỗi mã hóa UTF-8 / mojibake ('?' hỏng dấu tiếng Việt) trong checkpoint.json — "
            f"từ chối lưu để tránh hỏng dữ liệu: {sample}"
        )
    return warnings


def refresh_channel_memory(channel_slug: str) -> dict | None:
    """Auto-consolidate MEMORY.md via autodream_memory.consolidate() on checkpoint save."""
    scripts_dir = str(Path(__file__).resolve().parent)
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import autodream_memory
    return autodream_memory.consolidate(STUDIO, channel_slug)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def channel_file(name):
    slug = "-".join(name.casefold().split())
    if re.fullmatch(r"[a-z0-9-]+", slug):
        direct = CHANNELS / slug / "checkpoint.json"
        if direct.is_file():
            return direct
    for path in sorted(CHANNELS.glob("*/checkpoint.json")):
        try:
            display_name = read_json(path)["name"]
        except (OSError, KeyError, ValueError):
            continue
        if display_name.casefold().split() == name.casefold().split():
            return path
    raise ValueError(f"Không tìm thấy kênh {name!r}. Chạy lệnh list để xem tên.")


def studio_path(value, folder, record, current_episode=False):
    relative = Path(value)
    if relative.is_absolute() or relative.drive or ".." in relative.parts:
        raise ValueError(f"Đường dẫn phải tính từ abyss-studio: {value}")
    path = (STUDIO / relative).resolve()
    if not path.is_relative_to(STUDIO):
        raise ValueError(f"Đường dẫn nằm ngoài abyss-studio: {value}")
    if path.is_relative_to(CHANNELS) and not path.is_relative_to(folder):
        raise ValueError(f"Tệp thuộc thư mục kênh khác: {value}")
    episodes = STUDIO / "production/episodes"
    if path.is_relative_to(episodes):
        parts = path.relative_to(episodes).parts
        series = parts and record["slug"] == "abyss-fieldnotes" and re.fullmatch(r"S\d{2}E\d{2}", parts[0])
        if not parts or not (series or re.fullmatch(re.escape(record["prefix"]) + r"[0-9]+", parts[0])):
            raise ValueError(f"Tập thuộc kênh khác: {value}")
    if current_episode and not path.is_relative_to(episodes / record["episode"]):
        raise ValueError(f"Bản dựng phải thuộc tập {record['episode']}: {value}")
    return path


def resources(folder, record):
    refs = {"Quy trình dựng của kênh": folder / "RENDER.md"}
    for label, value in record["links"].items():
        refs[label] = studio_path(value, folder, record)
    master = record.get("master")
    if master:
        label = {"full": "MP4 toàn tập", "opening": "MP4 mẫu mở đầu", "excerpt": "MP4 trích đoạn"}[master["kind"]]
        refs[label] = studio_path(master["file"], folder, record, True)
        if master.get("report"):
            refs["Biên bản kiểm bản xuất"] = studio_path(master["report"], folder, record, True)
    if record.get("upload_manifest"):
        refs["Danh sách và mã kiểm của gói đăng"] = studio_path(record["upload_manifest"], folder, record, True)
    return refs


def render(folder, record):
    if folder.name != record["slug"]:
        raise ValueError(f"Checkpoint của {record['slug']} đang nằm trong thư mục {folder.name}.")
    date.fromisoformat(record["date"])
    for episode in [record["episode"], *(item["episode"] for item in record["queue"])]:
        series_code = record["slug"] == "abyss-fieldnotes" and re.fullmatch(r"S\d{2}E\d{2}", episode)
        if not series_code and not re.fullmatch(re.escape(record["prefix"]) + r"[0-9]+", episode):
            raise ValueError(f"Mã tập không khớp kênh: {episode}")
    lines = [f"# {record['name']} · Checkpoint", "",
             f"Cập nhật ngày {record['date']}. Thị trường {record['market']}. Ngôn ngữ bản giao {record['language']}.", "",
             f"## {record['episode']} · {record['title']}", "", record["status"], "", record["publication"],
             "", "## Tiếp tục từ đây", "", record["next"], ""]
    jobs = record["jobs"]
    if jobs:
        lines.extend(["Các tác vụ cần đối chiếu theo biên nhận", ""])
        for job in jobs:
            lines.append(f"- {job['shot']} · {job['status']} · {job['receipt']}")
    else:
        lines.append("Khi bàn giao, sổ của kênh ghi 0 tác vụ đang chạy.")
    lines.extend(["", "## Các quyết định đã chốt", ""])
    lines.extend("- " + note for note in record["decisions"])
    if record["queue"]:
        lines.extend(["", "## Các tập tiếp theo", ""])
        lines.extend(f"- **{item['episode']} · {item['title']}.** {item['status']}" for item in record["queue"])
    lines.extend(["", "## Tệp để tiếp tục", ""])
    for label, path in resources(folder, record).items():
        relative = Path(os.path.relpath(path, folder)).as_posix()
        lines.append(f"- [{label}](<{relative}>)")
    lines.extend(["", "[Danh mục kênh và chuẩn gói YouTube](../README.md) · [Dữ liệu bàn giao](checkpoint.json) · [Lịch sử của kênh](history/)", ""])
    return "\n".join(lines)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_release(folder, record, archived):
    def file_identity(file):
        if not file.exists() and file.relative_to(STUDIO).as_posix() in archived:
            return archived[file.relative_to(STUDIO).as_posix()][:2]
        return file.stat().st_size, digest(file)
    master = record.get("master")
    media_hash = None
    messages = []
    if master and master.get("report"):
        file = studio_path(master["file"], folder, record, True)
        qa = read_json(studio_path(master["report"], folder, record, True))
        actual_size, media_hash = file_identity(file)
        if qa.get("episode", record["episode"]) != record["episode"]:
            raise ValueError(f"Biên bản QA thuộc tập khác: {master['report']}")
        size = qa.get("bytes", qa.get("file_bytes"))
        if qa.get("sha256") != media_hash or (size is not None and size != actual_size):
            raise ValueError(f"MP4 khác bản đã kiểm: {file.name}")
        duration = qa.get("duration_seconds", qa.get("duration_s"))
        if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
            raise ValueError(f"Biên bản QA thiếu thời lượng hợp lệ: {master['report']}")
        source = "MP4" if file.is_file() else "Biên nhận dọn MP4"
        messages.append(f"{source} khớp biên bản QA · {duration} giây")
    elif master:
        messages.append("Đã tìm thấy MP4. Checkpoint đang chờ biên bản QA.")
    if record.get("upload_manifest"):
        manifest = studio_path(record["upload_manifest"], folder, record, True)
        package = read_json(manifest)
        if any(package[key] != record[key] for key in ("episode", "language", "market")):
            raise ValueError(f"Sai tập, ngôn ngữ hoặc thị trường trong {manifest.name}")
        video_hashes = set()
        seen = set()
        for item in package["files"]:
            file = (manifest.parent / item["path"]).resolve()
            if not file.is_relative_to(manifest.parent) or file in seen:
                raise ValueError(f"Tệp gói đăng trùng hoặc ngoài thư mục: {item['path']}")
            seen.add(file)
            if file_identity(file) != (item["bytes"], item["sha256"]):
                raise ValueError(f"Tệp gói đăng đã đổi: {item['path']}")
            if file.suffix.casefold() == ".mp4":
                video_hashes.add(item["sha256"])
        if media_hash is None or media_hash not in video_hashes:
            raise ValueError("Gói đăng chưa khớp một MP4 đã được kiểm.")
        messages.append(f"Gói đăng khớp manifest · {len(seen)} tệp")
    return messages


def write_atomic(path, content):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(content)
        temp.replace(path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def snapshot_path(folder, record, content):
    version = hashlib.sha256(content).hexdigest()[:16]
    return folder / "history" / f"{record['date']}-{record['episode']}-{version}.json"


def update_posting_shelf(folder, record):
    """Keep the local app's upload shelf per channel, replacing only the current episode."""
    shelf = STUDIO / "production/visual-lab/posting" / (record["slug"] + ".json")
    master = record.get("master") or {}
    has_delivery = master.get("kind") == "full" and record.get("upload_manifest")
    if not has_delivery and not shelf.exists():
        return
    items = read_json(shelf)["episodes"] if shelf.exists() else {}
    episode = record["episode"]
    items.pop(episode, None)
    if has_delivery:
        try:
            verify_release(folder, record, archived_files(folder))
            manifest = studio_path(record["upload_manifest"], folder, record, True)
            video = studio_path(master["file"], folder, record, True)
            package = read_json(manifest)
            files = [(manifest.parent / row["path"]).resolve() for row in package["files"]]
            files = [f for f in files if f.is_file()]
            def metadata_files(field):
                return [f for f in files if re.fullmatch(field + r"(?:[-.]en(?:-US)?)?\.txt", f.name, re.I)]
            titles, descriptions = metadata_files("title"), metadata_files("description")
            artwork = [f for f in files if f.suffix.lower() in (".jpg", ".jpeg", ".png")]
            declared = [(manifest.parent / name).resolve() for name in
                        (package.get("thumbnail"), package.get("alternate_thumbnail")) if isinstance(name, str)]
            covers = [f for f in declared if f in artwork]
            covers.extend(f for f in artwork if "thumb" in f.relative_to(manifest.parent).as_posix().lower())
            covers = list(dict.fromkeys(covers))
            if video in files and len(titles) == len(descriptions) == 1 and covers:
                title, description = (f.read_text(encoding="utf-8-sig").strip() for f in (titles[0], descriptions[0]))
                if title and description:
                    items[episode] = dict(title=title, description=description, video=video.relative_to(STUDIO).as_posix(),
                                          covers=[f.relative_to(STUDIO).as_posix() for f in covers],
                                          captions=[f.relative_to(STUDIO).as_posix() for f in files if f.suffix.lower() == ".srt"])
                    tags = metadata_files("tags")
                    if len(tags) == 1:
                        items[episode]["tags"] = tags[0].read_text(encoding="utf-8-sig").strip()
        except (OSError, ValueError, KeyError) as error:
            print(f"Gói đăng tay {episode} đang thiếu hoặc đã đổi: {error}", file=sys.stderr)
    shelf.parent.mkdir(parents=True, exist_ok=True)
    content = (json.dumps({"channel": record["slug"], "episodes": items}, indent=2, ensure_ascii=False) + "\n").encode()
    if not shelf.exists() or shelf.read_bytes() != content:
        write_atomic(shelf, content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["list", "show", "save", "check"])
    parser.add_argument("channel", nargs="?", help="Tên kênh hoặc tên thư mục của kênh.")
    args = parser.parse_args()
    if args.command == "list":
        if args.channel:
            parser.error("Dùng list để xem tất cả các kênh.")
        for path in sorted(CHANNELS.glob("*/checkpoint.json")):
            record = read_json(path)
            print(f"{path.parent.name}  |  {record['name']}  |  {record['episode']} · {record['title']}")
        return
    if not args.channel:
        parser.error("Cần tên của một kênh.")
    source = channel_file(args.channel)
    folder = source.parent
    assigned = os.environ.get("ABYSS_BACKGROUND_CHANNEL")
    if assigned and assigned != folder.name:
        raise ValueError(f"Phiên này thuộc kênh {assigned}. Mở terminal riêng cho {folder.name}.")
    content = source.read_bytes()
    record = json.loads(content.decode("utf-8-sig"))
    utf8_warnings = validate_utf8_record(record)
    for w in utf8_warnings[:3]:
        print(f"[utf8-guard] Cảnh báo link lịch sử cũ có ký tự hỏng: {w}", file=sys.stderr)
    page = render(folder, record).encode("utf-8")
    document = folder / "CHECKPOINT.md"
    snapshot = snapshot_path(folder, record, content)
    if args.command == "show":
        print(page.decode("utf-8"), end="")
        return
    if args.command == "save":
        snapshot.parent.mkdir(exist_ok=True)
        if not snapshot.exists():
            write_atomic(snapshot, content)
        if snapshot.read_bytes() != content:
            raise ValueError(f"Ảnh chụp đã có nội dung khác: {snapshot.name}")
        if source.read_bytes() != content:
            raise ValueError("Checkpoint vừa thay đổi. Chạy save lại trên phiên bản mới.")
        if not document.exists() or document.read_bytes() != page:
            write_atomic(document, page)
        update_posting_shelf(folder, record)
        mem = refresh_channel_memory(folder.name)
        mem_note = f" · MEMORY.md ({mem['lines']} dòng)" if mem else ""
        print(f"{record['name']} · {document.relative_to(STUDIO)} · history/{snapshot.name}{mem_note}")
        return
    if not document.is_file() or document.read_bytes() != page or not snapshot.is_file() or snapshot.read_bytes() != content:
        raise ValueError(f"Bản đọc hoặc lịch sử chưa khớp dữ liệu hiện hành. Chạy save cho {folder.name}.")
    mem_path = folder / "MEMORY.md"
    if mem_path.is_file():
        mem_hits = find_mojibake_in_text(mem_path.read_text(encoding="utf-8-sig"))
        if mem_hits:
            raise ValueError(f"MEMORY.md chứa lỗi mã hóa UTF-8 / mojibake ({mem_hits[0]}). Chạy save cho {folder.name} để tạo lại.")
    archived = archived_files(folder)
    for label, path in resources(folder, record).items():
        if not path.is_file() and path.relative_to(STUDIO).as_posix() not in archived:
            raise ValueError(f"Thiếu {label}: {path}")
    for result in verify_release(folder, record, archived):
        print(result)
    print(f"{record['name']} · {record['episode']} · checkpoint hợp lệ")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(str(exc)) from None
