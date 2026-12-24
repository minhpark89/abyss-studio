"""Zero-reboot Abyss Studio updater with graceful render/Codex drain, portable runtime support, healthcheck, and automatic rollback."""
import argparse
import contextlib
import json
import msvcrt
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parent
if DEFAULT_ROOT.name == "scripts":
    DEFAULT_ROOT = DEFAULT_ROOT.parents[1]
REPO = "https://github.com/minhpark89/abyss-studio.git"


def data_root_for(repo_root: Path) -> Path:
    explicit = os.environ.get("ABYSS_DATA_DIR")
    return Path(explicit).resolve() if explicit else (repo_root / "abyss-studio")


def resolve_portable_runtime_dirs(repo_root: Path) -> list[Path]:
    """Locate bundled portable node/python directories (e.g. E:\\ABYSS-STUDIO\\runtime\\{node,python})."""
    roots = [repo_root / "runtime", repo_root.parent / "runtime"]
    found: list[Path] = []
    for base in roots:
        for sub in ("node", "python", "git\\cmd"):
            cand = base / sub
            if cand.is_dir() and cand not in found:
                found.append(cand)
    return found


def resolve_node_exe(repo_root: Path) -> str:
    candidates = [
        os.environ.get("ABYSS_NODE"),
        str(repo_root / "runtime" / "node" / "node.exe"),
        str(repo_root.parent / "runtime" / "node" / "node.exe"),
        shutil.which("node"),
    ]
    for item in candidates:
        if item and Path(item).is_file():
            return str(Path(item))
    return "node"


def build_portable_env(repo_root: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ)
    rt_dirs = [str(d) for d in resolve_portable_runtime_dirs(repo_root)]
    if rt_dirs:
        cur_path = env.get("PATH", "")
        env["PATH"] = os.pathsep.join(rt_dirs + ([cur_path] if cur_path else []))
    if extra:
        env.update(extra)
    return env


def git(repo_root: Path, *args):
    return subprocess.check_output(["git", "-C", str(repo_root), *args], text=True, encoding="utf-8").strip()


def services_running(ports=(4320, 4321)):
    for port in ports:
        with socket.socket() as probe:
            probe.settimeout(0.4)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return True
    return False


def pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid < 1:
        return False
    if os.name == "nt":
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return code.value == STILL_ACTIVE
            return False
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def active_render_jobs(data_dir: Path) -> list[dict]:
    jobs_dir = data_dir / "active-render-jobs"
    if not jobs_dir.is_dir():
        return []
    live = []
    for item in jobs_dir.glob("*.json"):
        try:
            doc = json.loads(item.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        pid = doc.get("pid")
        if pid is not None and not pid_alive(pid):
            continue
        live.append(doc)
    return live


def active_interactive_sessions() -> list[dict]:
    """Detect live Codex CLI, Roblox Studio, Blender, or FFmpeg sessions so updates NEVER interrupt them."""
    mock = os.environ.get("ABYSS_TEST_ACTIVE_SESSIONS")
    if mock is not None:
        try:
            parsed = json.loads(mock)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []
    if os.name != "nt":
        return []
    ps = (
        "$out = @(); "
        "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { "
        "  $n = [string]$_.Name; $c = [string]$_.CommandLine; "
        "  if ($n -match '^(codex|RobloxStudioBeta|blender|ffmpeg)\\.exe$' -or ($n -ieq 'node.exe' -and $c -match '@openai[\\\\/]codex|codex\\.js')) { "
        "    $out += [PSCustomObject]@{ pid = [int]$_.ProcessId; name = $n } "
        "  } "
        "}; "
        "@($out) | ConvertTo-Json -Compress"
    )
    try:
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        )
        raw = (proc.stdout or "").strip()
        if not raw or raw == "null":
            return []
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else [parsed]
    except Exception:
        return []


def _pid_is_native_server(pid: int) -> bool:
    if os.name != "nt":
        return True
    try:
        proc = subprocess.run(
            [
                "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}' -ErrorAction SilentlyContinue).CommandLine",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        cmd = (proc.stdout or "").lower()
        return "native-server.js" in cmd
    except Exception:
        return False


def stop_native_server(data_dir: Path, wait_s=6.0) -> bool:
    """Stop ONLY the single native-server.js PID (NEVER /T tree-kill, so Muse/Codex/children are never killed)."""
    rt_file = data_dir / "native-app-runtime.json"
    if not rt_file.is_file():
        return False
    try:
        pid = int(json.loads(rt_file.read_text(encoding="utf-8")).get("pid", 0))
    except Exception:
        return False
    if not pid_alive(pid):
        return False
    if not _pid_is_native_server(pid):
        return False
    try:
        if os.name == "nt":
            # Single-PID stop ONLY (no /T tree kill!) so child services or external sessions are NEVER terminated.
            subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, timeout=5, check=False)
        else:
            os.kill(pid, signal.SIGTERM)
    except OSError:
        return False
    deadline = time.monotonic() + wait_s
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            return True
        time.sleep(0.2)
    return not pid_alive(pid)


def start_native_server(repo_root: Path, data_dir: Path, port: int):
    studio = repo_root / "abyss-studio"
    log_path = data_dir / "desktop-server.log"
    data_dir.mkdir(parents=True, exist_ok=True)
    node_exe = resolve_node_exe(repo_root)
    env = build_portable_env(
        repo_root,
        {
            "NATIVE_STUDIO_PORT": str(port),
            "ABYSS_DATA_DIR": str(data_dir.parent),
        },
    )
    with log_path.open("ab") as log:
        subprocess.Popen(
            [node_exe, "native-server.js"],
            cwd=str(studio),
            env=env,
            stdout=log,
            stderr=log,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0),
        )


def wait_health(url: str, timeout_s: float = 12.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.35)
    return False


def write_result(data_dir: Path, payload: dict):
    data_dir.mkdir(parents=True, exist_ok=True)
    result_file = data_dir / "last-update-result.json"
    tmp = result_file.with_suffix(".tmp")
    tmp.write_text(json.dumps({**payload, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(result_file)


@contextlib.contextmanager
def update_lock(data_dir: Path):
    data_dir.mkdir(parents=True, exist_ok=True)
    with (data_dir / "app-update.lock").open("a+b") as stream:
        stream.seek(0)
        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)


def resolve_target(repo_root: Path, fetch: bool, explicit_target: str, pending_file: Path, allow_custom_origin: bool) -> str:
    if not allow_custom_origin:
        if Path(git(repo_root, "rev-parse", "--show-toplevel")).resolve() != repo_root.resolve() or git(repo_root, "branch", "--show-current") != "main":
            raise ValueError("Cần mở bản cài Git trên nhánh main của Abyss.")
        if git(repo_root, "remote", "get-url", "origin").lower().removesuffix(".git") != REPO.lower().removesuffix(".git"):
            raise ValueError("Địa chỉ origin khác repo phát hành Abyss.")
    if explicit_target:
        if fetch:
            git(repo_root, "fetch", "--tags", "origin")
        return git(repo_root, "rev-parse", explicit_target + "^{commit}")
    if fetch:
        git(repo_root, "fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main")
        return git(repo_root, "rev-parse", "refs/remotes/origin/main")
    return pending_file.read_text(encoding="ascii").strip()


def update(
    repo_root: Path = DEFAULT_ROOT,
    fetch: bool = True,
    headless: bool = False,
    graceful: bool = False,
    explicit_target: str = "",
    health_url: str = "",
    health_timeout: float = 12.0,
    skip_setup: bool = False,
    allow_custom_origin: bool = False,
    allow_active_sessions: bool = False,
):
    data_dir = data_root_for(repo_root) / "data"
    pending_file = data_dir / "pending-app-update"
    if not fetch and not explicit_target and not pending_file.exists():
        return {"status": "noop"}

    with update_lock(data_dir):
        if not fetch and not explicit_target and not pending_file.exists():
            return {"status": "noop"}

        target = resolve_target(repo_root, fetch, explicit_target, pending_file, allow_custom_origin)
        if not re.fullmatch("[0-9a-f]{40}", target):
            raise ValueError("Mã phiên bản chờ cài không hợp lệ.")
        current_head = git(repo_root, "rev-parse", "HEAD")
        if not allow_custom_origin:
            git(repo_root, "merge-base", "--is-ancestor", target, "refs/remotes/origin/main")
            git(repo_root, "merge-base", "--is-ancestor", current_head, target)

        if current_head == target and not pending_file.exists():
            print("App đang ở bản mới nhất:", target[:12])
            return {"status": "up_to_date", "head": current_head}

        private = (
            "abyss-studio/data/", "abyss-studio/production/episodes/", "abyss-studio/production/channels/",
            "abyss-studio/production/visual-lab/", "abyss-studio/production/state.json", "abyss-studio/production/journal.jsonl",
        )
        changed = git(repo_root, "diff", "--no-renames", "--name-only", "-z", current_head, target).split("\0")
        if any(p.startswith(private) and p != "abyss-studio/production/channels/README.md" for p in changed):
            raise ValueError("Bản phát hành có thay đổi dữ liệu vận hành. Cần kiểm tra trước khi cài.")
        local_edits = git(repo_root, "diff", "--name-only", "-z", current_head).split("\0")
        if any(p and not p.startswith(("abyss-studio/production/", "codex-video-factory/production/")) for p in local_edits):
            raise ValueError("Có mã app đang sửa trên máy. Đối chiếu git status trước khi cập nhật.")

        tmp = pending_file.with_suffix(".tmp")
        tmp.write_text(target + "\n", encoding="ascii")
        tmp.replace(pending_file)

        # Never interrupt an active render job (Roblox / 2D / FFmpeg)
        renders = active_render_jobs(data_dir)
        if renders:
            msg = f"Đang có {len(renders)} job render chạy. Đã giữ bản {target[:12]} ở hàng chờ graceful drain."
            print(msg)
            write_result(data_dir, {"status": "deferred_active_render", "target": target, "active_renders": len(renders)})
            return {"status": "deferred_active_render", "target": target}

        # Never interrupt active interactive Codex CLI / Roblox Studio / Blender / FFmpeg sessions during automatic graceful updates
        if graceful and not allow_active_sessions:
            sessions = active_interactive_sessions()
            if sessions:
                names = sorted({str(s.get("name") or "session") for s in sessions})
                msg = f"Đang có phiên chạy dở ({', '.join(names)}). Tạm hoãn cập nhật tự động bản {target[:12]} để bảo vệ tiến độ."
                print(msg)
                write_result(data_dir, {"status": "deferred_active_session", "target": target, "active_sessions": names})
                return {"status": "deferred_active_session", "target": target, "active_sessions": names}

        was_running = services_running()
        if was_running and not graceful:
            print("Đã tải bản", target[:12], "· Dùng --graceful để cập nhật không cần reboot, hoặc khởi động lại Abyss.")
            return {"status": "deferred_busy", "target": target}

        # Zero-reboot graceful path: record rollback anchor, stop ONLY native-server PID, fast-forward, setup, restart & verify
        (data_dir / "last-good-commit").write_text(current_head + "\n", encoding="ascii")
        port = int(os.environ.get("NATIVE_STUDIO_PORT", "4320"))
        setup_headless = headless or bool(resolve_portable_runtime_dirs(repo_root)) or os.environ.get("ABYSS_ROLE") in ("hub", "worker", "hybrid")
        setup_env = build_portable_env(repo_root)
        if was_running and graceful:
            stop_native_server(data_dir)

        try:
            git(repo_root, "merge", "--ff-only", "--no-overwrite-ignore", target)
            if not skip_setup:
                command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(repo_root / "Setup.ps1")]
                subprocess.run(command + (["-Headless"] if setup_headless else []), cwd=repo_root, env=setup_env, check=True)
            check_url = health_url or (f"http://127.0.0.1:{port}/api/studio/runtime" if (was_running and graceful) else "")
            if was_running and graceful and not health_url:
                start_native_server(repo_root, data_dir, port)
            if check_url and not wait_health(check_url, timeout_s=health_timeout):
                raise RuntimeError(f"Healthcheck failed after update: {check_url}")
            if pending_file.exists():
                pending_file.unlink()
            print("Đã cài Abyss (zero-reboot):", target[:12])
            write_result(data_dir, {"status": "updated", "from": current_head, "to": target})
            return {"status": "updated", "from": current_head, "to": target}
        except Exception as err:
            # Automatic rollback to last known good commit
            try:
                stop_native_server(data_dir)
                git(repo_root, "reset", "--hard", current_head)
                if not skip_setup:
                    command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(repo_root / "Setup.ps1")]
                    subprocess.run(command + (["-Headless"] if setup_headless else []), cwd=repo_root, env=setup_env, check=False)
                if was_running and graceful and not health_url:
                    start_native_server(repo_root, data_dir, port)
            except Exception:
                pass
            write_result(data_dir, {"status": "rolled_back", "from": current_head, "failed_target": target, "error": str(err)})
            raise RuntimeError(f"Cập nhật lỗi ({err}); đã tự rollback về {current_head[:12]}.") from None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--on-start", action="store_true")
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--graceful", action="store_true", help="Zero-reboot drain, restart, healthcheck & auto-rollback")
    parser.add_argument("--target", default="", help="Explicit git commit/tag target")
    parser.add_argument("--repo-root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--health-url", default="")
    parser.add_argument("--health-timeout", type=float, default=12.0)
    parser.add_argument("--skip-setup", action="store_true")
    parser.add_argument("--allow-custom-origin", action="store_true")
    parser.add_argument("--allow-active-sessions", action="store_true", help="Allow restart even if Codex/Roblox is running")
    args = parser.parse_args()
    try:
        update(
            repo_root=args.repo_root,
            fetch=not args.on_start,
            headless=args.headless,
            graceful=args.graceful,
            explicit_target=args.target,
            health_url=args.health_url,
            health_timeout=args.health_timeout,
            skip_setup=args.skip_setup,
            allow_custom_origin=args.allow_custom_origin,
            allow_active_sessions=args.allow_active_sessions,
        )
    except (ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
