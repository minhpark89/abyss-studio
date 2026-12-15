"""Karpathy-style autoresearch Git-Ratchet Harness with SHA-256 locked immutable evaluator (manual/bounded, 0 USD)."""
import argparse
import hashlib
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def git(repo: Path, *args) -> str:
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True, encoding="utf-8").strip()


def run_evaluator(repo: Path, eval_cmd: str) -> dict:
    res = subprocess.run(eval_cmd, shell=True, cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    if res.returncode != 0:
        raise RuntimeError(f"Evaluator failed ({res.returncode}): {(res.stderr or res.stdout).strip()[:400]}")
    lines = [ln.strip() for ln in res.stdout.splitlines() if ln.strip()]
    doc = json.loads(lines[-1])
    if "score" not in doc or not isinstance(doc["score"], (int, float)):
        raise ValueError("Evaluator stdout JSON must contain numeric 'score'.")
    return doc


def append_tsv(tsv_path: Path, row: list):
    tsv_path.parent.mkdir(parents=True, exist_ok=True)
    if not tsv_path.is_file():
        tsv_path.write_text("at\tcommit\tscore\tbaseline\tstatus\thypothesis\n", encoding="utf-8")
    clean = [str(x).replace("\t", " ").replace("\n", " ") for x in row]
    with tsv_path.open("a", encoding="utf-8") as fh:
        fh.write("\t".join(clean) + "\n")


def assert_evaluator_unmodified(evaluator_path: Path, expected_sha: str):
    actual = sha256_file(evaluator_path)
    if actual != expected_sha:
        sys.stderr.write(
            f"[autoresearch SECURITY ABORT] Immutable evaluator tampered! expected={expected_sha}, actual={actual}\n"
        )
        sys.exit(2)


def run_ratchet(
    repo: Path,
    evaluator_path: Path,
    expected_sha: str,
    target_rel: str,
    eval_cmd: str,
    mutate_cmd: str,
    results_tsv: Path,
    tag: str,
    max_iterations: int,
    minimize: bool,
):
    repo = repo.resolve()
    evaluator_path = evaluator_path.resolve()
    assert_evaluator_unmodified(evaluator_path, expected_sha)

    target_norm = Path(target_rel).as_posix()
    baseline_doc = run_evaluator(repo, eval_cmd)
    best_score = float(baseline_doc["score"])
    head = git(repo, "rev-parse", "--short=12", "HEAD")
    append_tsv(results_tsv, [datetime.now(timezone.utc).isoformat(timespec="seconds"), head, best_score, best_score, "baseline", "initial"])

    kept = 0
    discarded = 0

    for step in range(1, max_iterations + 1):
        assert_evaluator_unmodified(evaluator_path, expected_sha)
        mut = subprocess.run(
            mutate_cmd.replace("{step}", str(step)).replace("{best_score}", str(best_score)),
            shell=True,
            cwd=str(repo),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
        # Re-verify evaluator SHA immediately after mutation (reward-hacking barrier)
        if sha256_file(evaluator_path) != expected_sha:
            git(repo, "checkout", "--", ".")
            assert_evaluator_unmodified(evaluator_path, expected_sha)

        # Enforce strictly bounded mutable surface: ONLY target_norm may be modified
        changed = [p for p in git(repo, "diff", "--name-only").splitlines() if p.strip()]
        illegal = [p for p in changed if Path(p).as_posix() != target_norm]
        if illegal:
            git(repo, "checkout", "--", ".")
            sys.stderr.write(f"[autoresearch SECURITY ABORT] Mutation touched forbidden files: {illegal}\n")
            sys.exit(2)

        hypothesis = (mut.stdout.strip().splitlines()[-1] if mut.stdout.strip() else f"step-{step}")[:160]
        if mut.returncode != 0 or not changed:
            git(repo, "checkout", "--", target_norm)
            discarded += 1
            append_tsv(results_tsv, [datetime.now(timezone.utc).isoformat(timespec="seconds"), head, best_score, best_score, "discard_noop", hypothesis])
            continue

        cand_doc = run_evaluator(repo, eval_cmd)
        cand_score = float(cand_doc["score"])
        improved = (cand_score < best_score) if minimize else (cand_score > best_score)

        if improved:
            git(repo, "add", "--", target_norm)
            git(repo, "commit", "-m", f"autoresearch({tag}): {cand_score:.4f} ({hypothesis[:60]})")
            head = git(repo, "rev-parse", "--short=12", "HEAD")
            prev = best_score
            best_score = cand_score
            kept += 1
            append_tsv(results_tsv, [datetime.now(timezone.utc).isoformat(timespec="seconds"), head, cand_score, prev, "keep", hypothesis])
        else:
            git(repo, "checkout", "--", target_norm)
            discarded += 1
            append_tsv(results_tsv, [datetime.now(timezone.utc).isoformat(timespec="seconds"), head, cand_score, best_score, "discard", hypothesis])

    return {
        "ok": True,
        "tag": tag,
        "iterations": max_iterations,
        "kept": kept,
        "discarded": discarded,
        "best_score": best_score,
        "head": head,
        "results_tsv": str(results_tsv),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--repo", type=Path, required=True)
    p.add_argument("--evaluator", type=Path, required=True)
    p.add_argument("--evaluator-sha256", required=True)
    p.add_argument("--target", required=True, help="Relative path inside repo of the single mutable file")
    p.add_argument("--eval-cmd", required=True)
    p.add_argument("--mutate-cmd", required=True)
    p.add_argument("--results-tsv", type=Path, required=True)
    p.add_argument("--tag", default="exp")
    p.add_argument("--max-iterations", type=int, default=3)
    p.add_argument("--minimize", action="store_true")
    args = p.parse_args()

    out = run_ratchet(
        repo=args.repo,
        evaluator_path=args.evaluator,
        expected_sha=args.evaluator_sha256.strip().lower(),
        target_rel=args.target,
        eval_cmd=args.eval_cmd,
        mutate_cmd=args.mutate_cmd,
        results_tsv=args.results_tsv,
        tag=args.tag,
        max_iterations=max(1, min(20, args.max_iterations)),
        minimize=args.minimize,
    )
    sys.stdout.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
