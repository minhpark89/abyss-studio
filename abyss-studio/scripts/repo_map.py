"""Merkle-cached lightweight Repo Map generator (<=1.5k tokens, 0 external deps).
Extracts top-level JS/MJS exports and Python functions/classes for Codex static prompt prefixes."""
import argparse
import ast
import hashlib
import json
import os
import re
import sys
from pathlib import Path

CODE_ROOT = Path(os.environ["ABYSS_CODE_DIR"]).resolve() if os.environ.get("ABYSS_CODE_DIR") else Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ["ABYSS_DATA_DIR"]).resolve() if os.environ.get("ABYSS_DATA_DIR") else CODE_ROOT

JS_EXPORT_RE = re.compile(r"^\s*export\s+(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z0-9_$]+)", re.M)


def extract_py_symbols(text: str) -> list[str]:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    syms = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if not node.name.startswith("_"):
                syms.append(node.name)
    return syms[:12]


def extract_js_symbols(text: str) -> list[str]:
    return list(dict.fromkeys(JS_EXPORT_RE.findall(text)))[:12]


def build_repo_map(code_root: Path, cache_file: Path, max_chars: int = 5600) -> dict:
    scan_dirs = [code_root / "lib", code_root / "scripts"]
    files = []
    for d in scan_dirs:
        if not d.is_dir():
            continue
        for f in sorted(d.iterdir()):
            if f.is_file() and f.suffix in (".js", ".mjs", ".py"):
                st = f.stat()
                files.append((f, st.st_mtime_ns, st.st_size))

    merkle_src = "|".join(f"{f.relative_to(code_root).as_posix()}:{m}:{s}" for f, m, s in files)
    merkle = hashlib.sha256(merkle_src.encode("utf-8")).hexdigest()[:16]

    if cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if cached.get("merkle") == merkle:
                return {**cached, "cache_hit": True}
        except Exception:
            pass

    lines = [f"# Abyss Studio Repo Map (merkle={merkle})"]
    for f, _, _ in files:
        rel = f.relative_to(code_root).as_posix()
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        syms = extract_py_symbols(text) if f.suffix == ".py" else extract_js_symbols(text)
        if syms:
            lines.append(f"- {rel}: {', '.join(syms)}")
        else:
            lines.append(f"- {rel}")

    rendered = "\n".join(lines)
    if len(rendered) > max_chars:
        rendered = rendered[:max_chars].rsplit("\n", 1)[0] + "\n... (truncated to 1.5k token budget)"

    doc = {
        "merkle": merkle,
        "files_indexed": len(files),
        "chars": len(rendered),
        "approx_tokens": round(len(rendered) / 4),
        "map": rendered,
        "cache_hit": False,
    }
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache_file.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(cache_file)
    return doc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--code-root", type=Path, default=CODE_ROOT)
    parser.add_argument("--cache", type=Path, default=DATA_ROOT / "data/cache/repo-map.json")
    parser.add_argument("--raw", action="store_true", help="Print only the markdown map text")
    args = parser.parse_args()
    doc = build_repo_map(args.code_root, args.cache)
    if args.raw:
        sys.stdout.write(doc["map"] + "\n")
    else:
        sys.stdout.write(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
