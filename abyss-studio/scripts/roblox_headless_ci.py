"""Headless CPU Pre-Flight CI Validator for roblox_director (catches Lua/JSON/asset defects in <1s before touching Roblox Studio GPU)."""
import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DEFAULT_DIRECTOR = CODE_ROOT.parent / "roblox_director"

REQUIRED_LUA = (
    "setup_lighting.lua",
    "character_rig.lua",
    "director_timeline.lua",
    "capture_bridge.lua",
    "demo/scene.lua",
    "demo/client.lua",
    "demo/server.lua",
)
REQUIRED_JSON = (
    "demo/story.json",
    "demo/shot-table.json",
    "demo/camera-template.json",
    "demo/audio-settings.json",
)
REQUIRED_ASSETS = (
    "assets/voice/ref-24k.wav",
    "assets/voice/ref.txt",
)


def strip_lua_comments_and_strings(src: str) -> str:
    # Remove multi-line and single-line comments and quoted strings for reliable block balance check
    s = re.sub(r"--\[\[[\s\S]*?\]\]", " ", src)
    s = re.sub(r"--[^\n]*", " ", s)
    s = re.sub(r"\[\[[\s\S]*?\]\]", " ", s)
    s = re.sub(r'"(?:\\.|[^"\\])*"', '""', s)
    s = re.sub(r"'(?:\\.|[^'\\])*'", "''", s)
    return s


def check_lua_balance(path: Path) -> list[str]:
    issues = []
    raw = path.read_text(encoding="utf-8-sig", errors="replace")
    cleaned = strip_lua_comments_and_strings(raw)
    # Count Lua openers that pair with `end`: function, if..then, for..do, while..do, standalone do
    # Use token stream to avoid double-counting `for ... do` or `while ... do`
    tokens = re.findall(r"\b[A-Za-z_][A-Za-z0-9_]*\b", cleaned)
    depth = 0
    expect_do = False
    for tok in tokens:
        if tok in ("for", "while"):
            depth += 1
            expect_do = True
        elif tok == "do":
            if expect_do:
                expect_do = False
            else:
                depth += 1
        elif tok in ("function", "if"):
            depth += 1
            expect_do = False
        elif tok == "elseif":
            # elseif does NOT open a new end block
            pass
        elif tok == "end":
            depth -= 1
            expect_do = False
            if depth < 0:
                issues.append(f"{path.name}: unexpected 'end' token (negative block depth)")
                break
    if depth > 0:
        issues.append(f"{path.name}: unclosed Lua block(s) (remaining depth={depth})")
    if "loadstring(" in cleaned:
        issues.append(f"{path.name}: unsafe loadstring() call detected")
    return issues


def validate_director(director_root: Path) -> dict:
    root = director_root.resolve()
    if not root.is_dir():
        return {"passed": False, "director_root": str(root), "issues": [f"Directory not found: {root}"], "tools": {}}

    issues = []
    checked_lua = 0
    checked_json = 0

    for rel in REQUIRED_LUA:
        p = root / rel
        if not p.is_file():
            issues.append(f"Missing Lua module: {rel}")
            continue
        checked_lua += 1
        issues.extend(check_lua_balance(p))

    loaded = {}
    for rel in REQUIRED_JSON:
        p = root / rel
        if not p.is_file():
            issues.append(f"Missing JSON config: {rel}")
            continue
        try:
            loaded[rel] = json.loads(p.read_text(encoding="utf-8-sig"))
            checked_json += 1
        except Exception as exc:
            issues.append(f"Invalid JSON in {rel}: {exc}")

    for rel in REQUIRED_ASSETS:
        p = root / rel
        if not p.is_file() or p.stat().st_size == 0:
            issues.append(f"Missing or empty voice reference asset: {rel}")

    # Cross-check story vs shot-table / camera-template consistency when present
    story = loaded.get("demo/story.json")
    shots = loaded.get("demo/shot-table.json")
    if isinstance(story, dict) and isinstance(shots, (dict, list)):
        story_beats = story.get("beats") or story.get("segments") or story.get("lines") or []
        shot_rows = shots if isinstance(shots, list) else (shots.get("shots") or shots.get("scenes") or [])
        if story_beats and shot_rows and len(story_beats) != len(shot_rows):
            issues.append(f"Beat count mismatch: story.json ({len(story_beats)}) != shot-table.json ({len(shot_rows)})")

    tools = {
        "rojo": bool(shutil.which("rojo")),
        "lune": bool(shutil.which("lune")),
    }
    return {
        "passed": len(issues) == 0,
        "director_root": str(root),
        "checked_lua": checked_lua,
        "checked_json": checked_json,
        "tools": tools,
        "issues": issues,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dir", type=Path, default=DEFAULT_DIRECTOR)
    args = p.parse_args()
    report = validate_director(args.dir)
    sys.stdout.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    sys.exit(0 if report["passed"] else 2)


if __name__ == "__main__":
    main()
