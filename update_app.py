"""Update the installed Windows checkout when the local Abyss services are idle."""
import argparse
import contextlib
import msvcrt
import re
import socket
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = "https://github.com/minhpark89/abyss-studio.git"
PENDING = ROOT / "abyss-studio/data/pending-app-update"


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args], text=True, encoding="utf-8").strip()


def services_running():
    for port in (4320, 4321):
        with socket.socket() as probe:
            probe.settimeout(0.4)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return True
    return False


@contextlib.contextmanager
def update_lock():
    PENDING.parent.mkdir(parents=True, exist_ok=True)
    with (PENDING.parent / "app-update.lock").open("a+b") as stream:
        stream.seek(0)
        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)


def update(fetch, headless):
    if not fetch and not PENDING.exists():
        return
    with update_lock():
        if not fetch and not PENDING.exists():
            return
        if Path(git("rev-parse", "--show-toplevel")).resolve() != ROOT or git("branch", "--show-current") != "main":
            raise ValueError("Cần mở bản cài Git trên nhánh main của Abyss.")
        if git("remote", "get-url", "origin").lower().removesuffix(".git") != REPO.lower().removesuffix(".git"):
            raise ValueError("Địa chỉ origin khác repo phát hành Abyss.")
        if fetch:
            git("fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main")
            target = git("rev-parse", "refs/remotes/origin/main")
        else:
            target = PENDING.read_text().strip()
        if not re.fullmatch("[0-9a-f]{40}", target):
            raise ValueError("Mã phiên bản chờ cài không hợp lệ.")
        git("merge-base", "--is-ancestor", target, "refs/remotes/origin/main")
        git("merge-base", "--is-ancestor", "HEAD", target)
        if git("rev-parse", "HEAD") == target and not PENDING.exists():
            print("App đang ở bản mới nhất:", target[:12])
            return
        private = ("abyss-studio/data/", "abyss-studio/production/episodes/", "abyss-studio/production/channels/",
                   "abyss-studio/production/visual-lab/", "abyss-studio/production/state.json", "abyss-studio/production/journal.jsonl")
        changed = git("diff", "--no-renames", "--name-only", "-z", "HEAD", target).split("\0")
        if any(p.startswith(private) and p != "abyss-studio/production/channels/README.md" for p in changed):
            raise ValueError("Bản phát hành có thay đổi dữ liệu vận hành. Cần kiểm tra trước khi cài.")
        local_edits = git("diff", "--name-only", "-z", "HEAD").split("\0")
        if any(p and not p.startswith(("abyss-studio/production/", "codex-video-factory/production/")) for p in local_edits):
            raise ValueError("Có mã app đang sửa trên máy. Đối chiếu git status trước khi cập nhật.")
        tmp = PENDING.with_suffix(".tmp")
        tmp.write_text(target + "\n", encoding="ascii")
        tmp.replace(PENDING)
        if services_running():
            print("Đã tải bản", target[:12], "· Sau khi hoàn tất công việc, khởi động lại Windows và mở Abyss để áp dụng.")
            return
        # --no-overwrite-ignore also protects a local ignored file adopted by a new release.
        git("merge", "--ff-only", "--no-overwrite-ignore", target)
        command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "Setup.ps1")]
        subprocess.run(command + (["-Headless"] if headless else []), cwd=ROOT, check=True)
        PENDING.unlink()
        print("Đã cài Abyss", target[:12])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--on-start", action="store_true")
    parser.add_argument("--headless", action="store_true")
    args = parser.parse_args()
    try:
        update(not args.on_start, args.headless)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
