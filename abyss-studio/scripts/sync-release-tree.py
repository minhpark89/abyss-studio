"""Check or synchronize core app files between live abyss-studio/ and abyss-studio-github/."""
import argparse
import hashlib
import shutil
import sys
from pathlib import Path

WORKSPACE = Path(__file__).resolve().parents[2]
LIVE_STUDIO = WORKSPACE / "abyss-studio"
GH_ROOT = WORKSPACE / "abyss-studio-github"
GH_STUDIO = GH_ROOT / "abyss-studio"

SYNC_ROOT_FILES = [
    "native-server.js",
    "abyss.cmd",
    "abyss.ps1",
    "Open-Channel.ps1",
    "Open-Muse-API.ps1",
]
SYNC_DIRS = [
    "config",
    "lib",
    "desktop",
    "public",
    "tests",
    "services/muse-backend",
    "scripts/codex-hooks",
    "tools/profile-proxy",
]
RELEASE_SCRIPTS = [
    "abyss-batch.mjs",
    "abyss-cli.mjs",
    "audit-english-asr.py",
    "autodream_memory.py",
    "autoresearch_loop.py",
    "channel-browser.mjs",
    "channel-checkpoint.py",
    "channel_observer.py",
    "check-release-language.py",
    "chrome-proxy-secret.py",
    "Connect-PC247-Fleet.ps1",
    "content_multiplier.py",
    "daily-status.py",
    "daily_niche_radar.py",
    "failure_scanner.py",
    "fieldnotes-daily.py",
    "fieldnotes-feed.py",
    "fieldnotes_short_analytics.py",
    "fieldnotes_suggested.py",
    "fleet-worker.mjs",
    "fleet_store.py",
    "gpu_telemetry.py",
    "growth_compiler.py",
    "hashline-edit.mjs",
    "install-daily-autopilot.ps1",
    "install-node-scheduler.ps1",
    "Install-SeaweedFS.ps1",
    "install-channel-observer.ps1",
    "install-fieldnotes-daily.ps1",
    "media_accel_probe.py",
    "meta_reels_upload.py",
    "muse-gateway.mjs",
    "muse-vpn-bridge.mjs",
    "nvenc_vmaf_tuner.py",
    "published_media.py",
    "qa_funnel.py",
    "radar_evidence.py",
    "repo_map.py",
    "roblox_headless_ci.py",
    "run-daily-autopilot.mjs",
    "scene_dag.py",
    "Setup-PC247-Node.ps1",
    "setup-muse-vpn.ps1",
    "social_vault.py",
    "sync-release-tree.py",
    "tiktok_upload.py",
    "universal-handoff.py",
    "update_app.py",
    "Upgrade-Node.ps1",
    "vidiq_mcp.py",
    "voice_director.py",
    "voice_engine.py",
    "voice_master.py",
    "voice_qa.py",
    "youtube_account.py",
    "youtube_draft_upload.py",
    "youtube_reports.py",
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_pairs():
    pairs = []
    for name in SYNC_ROOT_FILES:
        src = LIVE_STUDIO / name
        if src.is_file():
            pairs.append((src, GH_STUDIO / name, name))
    for rel_dir in SYNC_DIRS:
        base = LIVE_STUDIO / rel_dir
        if not base.is_dir():
            continue
        for src in sorted(base.rglob("*")):
            if src.is_file() and "__pycache__" not in src.parts:
                rel = src.relative_to(LIVE_STUDIO).as_posix()
                pairs.append((src, GH_STUDIO / rel, rel))
    for name in RELEASE_SCRIPTS:
        src = LIVE_STUDIO / "scripts" / name
        if src.is_file():
            pairs.append((src, GH_STUDIO / "scripts" / name, f"scripts/{name}"))
    # Also keep .codex/hooks.json and root update_app.py synced into the release repo root
    hooks_src = WORKSPACE / ".codex/hooks.json"
    if hooks_src.is_file():
        pairs.append((hooks_src, GH_ROOT / ".codex/hooks.json", "../.codex/hooks.json"))
    updater_src = LIVE_STUDIO / "scripts/update_app.py"
    if updater_src.is_file():
        pairs.append((updater_src, GH_ROOT / "update_app.py", "../update_app.py"))
    upgrade_ps_src = LIVE_STUDIO / "scripts/Upgrade-Node.ps1"
    if upgrade_ps_src.is_file():
        pairs.append((upgrade_ps_src, GH_ROOT / "Upgrade-Node.ps1", "../Upgrade-Node.ps1"))
    # Sync per-channel WORKFLOW.md and AGENTS.md templates ONLY into seeds/channels/<slug>/
    # (Never modify tracked abyss-studio/production/channels/ in release commits, so v1.1.0 Update.cmd passes its private-data guard.)
    for slug in ("abyss-fieldnotes", "weather-casebook", "pip-and-plunk", "robolox", "second-bell", "drama-action"):
        seed_dir = GH_ROOT / "seeds/channels" / slug
        seed_files = ("WORKFLOW.md", "AGENTS.md", "RENDER.md", "checkpoint.json") if slug == "drama-action" else ("WORKFLOW.md", "AGENTS.md")
        for fname in seed_files:
            src_f = LIVE_STUDIO / "production/channels" / slug / fname
            if src_f.is_file():
                pairs.append((src_f, seed_dir / fname, f"../seeds/channels/{slug}/{fname}"))
    return pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sync", action="store_true", help="Copy drifted files from live abyss-studio/ into abyss-studio-github/")
    args = parser.parse_args()

    if not GH_STUDIO.is_dir():
        raise SystemExit(f"Release checkout not found: {GH_STUDIO}")

    drifted = []
    for src, dst, label in collect_pairs():
        if not dst.is_file() or sha256(src) != sha256(dst):
            drifted.append((src, dst, label))
            if args.sync:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                print(f"SYNCED: {label}")
            else:
                state = "MISSING" if not dst.is_file() else "MODIFIED"
                print(f"DRIFT ({state}): {label}")

    if args.sync:
        print(f"Total synced: {len(drifted)} files.")
        return 0
    if drifted:
        print(f"Total drifted: {len(drifted)} files.")
        return 1
    print("OK: 0 drifted files between live abyss-studio/ and abyss-studio-github/.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
