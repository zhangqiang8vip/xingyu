#!/usr/bin/env python3
"""
XINGYU Cross-Model Review & Worktree Merge Gate (xingyu_merge_gate.py)

Closes the last mile of parallel multi-agent development:
  1. `list`         : Inspect all active .xingyu-worktrees/ agent branches & diff stats.
  2. `cross-review` : Automatically pick a DIFFERENT model family (e.g. Claude reviews
                      Codex, Codex reviews Claude) to run a read-only diff audit +
                      optional test command, and post a `kind="review"` card to War Room.
  3. `merge`        : Safely squash-merge an approved agent branch into target (default
                      `main`) and optionally remove its worktree & branch.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import xingyu_relay as xr  # noqa: E402

CROSS_REVIEWER_MAP = {
    "claude": "codex",
    "claude-us": "codex",
    "codex": "claude",
    "agy": "codex",
    "gemini": "claude",
    "grok": "claude",
}


def _git(repo: Path, *args: str, timeout: int = 20) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(repo),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def list_worktrees(repo: Path, base_ref: str = "HEAD") -> list[dict]:
    wt_root = repo / ".xingyu-worktrees"
    if not wt_root.is_dir():
        return []
    out: list[dict] = []
    for child in sorted(wt_root.iterdir()):
        if not child.is_dir():
            continue
        br = _git(child, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        st = _git(child, "status", "--porcelain").stdout
        dirty = [ln.strip() for ln in st.splitlines() if ln.strip()]
        diff_stat = _git(child, "diff", "--stat", base_ref).stdout.strip()
        ahead = _git(repo, "rev-list", "--count", f"{base_ref}..{br}").stdout.strip() if br else "0"
        out.append({
            "worktree": str(child),
            "name": child.name,
            "branch": br,
            "ahead_commits": int(ahead) if ahead.isdigit() else 0,
            "dirty_files": len(dirty),
            "diff_stat": diff_stat,
        })
    return out


def build_human_code_review_prompt(base_ref: str, diff_body: str) -> str:
    """Ask claude-us for a natural code review without system framing or output constraints."""
    return (
        f"Review this git diff against {base_ref} for bugs, race conditions, "
        f"regressions, or missing edge cases:\n\n```diff\n{diff_body or '(no diff)'}\n```"
    )


def is_human_review_approved(review_text: str) -> bool:
    """Accept only explicit approval without outstanding blockers."""
    low = (review_text or "").lower()
    if any(neg in low for neg in ("needs changes", "request_changes", "\u9700\u8981\u4fee\u6539", "\u4e0d\u5efa\u8bae\u5408\u5e76", "\u6682\u4e0d\u5408\u5e76")):
        return False
    return any(pos in low for pos in ("looks good to merge", "good to merge", "ready to merge", "\u53ef\u4ee5\u5408\u5e76", "verdict: approve"))


def pick_cross_reviewer(branch: str, explicit_reviewer: str = "", available_agents: list[str] | None = None) -> tuple[str, bool]:
    """
    Pick a reviewer from the user's ACTUALLY available local CLIs:
      - Prefer a DIFFERENT model family than the author branch (true cross-model review).
      - Do not auto-draft human-only desktop adapters (such as `claude-us`) unless explicitly requested.
      - If the user only has 1 CLI installed/signed-in, gracefully fall back to a fresh
        read-only adversarial session of that same CLI (same_family_fallback=True).
    """
    if explicit_reviewer.strip():
        return explicit_reviewer.strip().lower(), False
    author_agent = branch.rstrip("/").split("/")[-1].lower() if "/" in branch else ""
    avail = available_agents if available_agents is not None else xr.probe_available_agents(None)[0]
    auto_avail = [
        a for a in avail
        if not xr.is_human_only_agent(a) and not xr.is_qa_only_agent(a)
    ] or avail
    preferred = CROSS_REVIEWER_MAP.get(author_agent, "claude")
    if preferred in auto_avail and preferred != author_agent:
        return preferred, False
    for alt in auto_avail:
        if alt != author_agent:
            return alt, False
    if auto_avail:
        return auto_avail[0], True
    return preferred, False


def run_cross_review(
    repo: Path,
    branch: str,
    *,
    base_ref: str = "main",
    reviewer: str = "",
    test_cmd: str = "",
    timeout: int = 120,
    max_diff_chars: int = 12000,
    url: str = "",
    pat: str = "",
    post_room: str = "",
) -> dict:
    chosen_reviewer, same_family_fallback = pick_cross_reviewer(branch, reviewer)
    diff_stat = _git(repo, "diff", "--stat", f"{base_ref}...{branch}").stdout.strip()
    diff_full = _git(repo, "diff", f"{base_ref}...{branch}").stdout
    if not diff_full.strip():
        # Fallback if changes are uncommitted in the worktree directory
        for wt in list_worktrees(repo, base_ref):
            if wt["branch"] == branch:
                wt_path = Path(wt["worktree"])
                diff_stat = _git(wt_path, "diff", "--stat").stdout.strip()
                diff_full = _git(wt_path, "diff").stdout
                break

    test_result = {"ran": False, "ok": True, "tail": ""}
    if test_cmd.strip():
        tp = subprocess.run(
            test_cmd,
            cwd=str(repo),
            shell=True,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        combined = ((tp.stdout or "") + "\n" + (tp.stderr or "")).strip()
        test_result = {"ran": True, "ok": tp.returncode == 0, "exit_code": tp.returncode, "tail": combined[-1200:]}

    truncated_diff = diff_full[:max_diff_chars]
    if len(diff_full) > max_diff_chars:
        truncated_diff += f"\n... [diff truncated at {max_diff_chars} chars of {len(diff_full)}]"

    if xr.is_human_only_agent(chosen_reviewer):
        prompt = build_human_code_review_prompt(base_ref, truncated_diff)
    else:
        prompt = (
            f"[XINGYU CROSS-MODEL CODE REVIEW — READ-ONLY]\n"
            f"Branch: {branch} (against {base_ref})\n"
            f"Test status: {json.dumps(test_result, ensure_ascii=False)}\n"
            f"Diff stat:\n{diff_stat or '(empty)'}\n\n"
            f"Diff:\n```diff\n{truncated_diff or '(no diff)'}\n```\n\n"
            f"Instructions:\n"
            f"1. Start line 1 with either `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.\n"
            f"2. List only concrete bugs, security/race risks, missing edge cases, or test gaps (<= 8 bullets).\n"
            f"3. Do NOT ask questions or suggest style nitpicks."
        )
    ok_en, en_err = xr.validate_english_only_outbound(chosen_reviewer, prompt)
    if not ok_en:
        return {
            "branch": branch,
            "base_ref": base_ref,
            "reviewer": chosen_reviewer,
            "same_family_fallback": same_family_fallback,
            "approved": False,
            "blocked": True,
            "blocked_reason": "english_only_violation",
            "test_result": test_result,
            "diff_stat": diff_stat,
            "review": "",
            "error": en_err,
        }
    cmd = xr.build_official_cli_cmd(chosen_reviewer, prompt, None, "", timeout, safe=True, auto_approve=False)
    env = os.environ.copy()
    env.pop("SSLKEYLOGFILE", None)
    use_stdin = xr.uses_stdin_prompt(chosen_reviewer, prompt)
    proc = subprocess.run(
        cmd,
        cwd=str(repo),
        env=env,
        input=prompt if use_stdin else None,
        stdin=None if use_stdin else subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=(timeout + 20 if int(timeout or 0) > 0 else None),
    )
    cli_err = xr.extract_cli_json_error(proc.stdout or "")
    if proc.returncode != 0 and not cli_err and (proc.stderr or "").strip():
        cli_err = xr.extract_cli_json_error(proc.stderr or "")
    review_text, _ = xr.parse_cli_json_output(proc.stdout or "")
    if cli_err:
        review_text = ""
    verdict_ok = (
        is_human_review_approved(review_text)
        if xr.is_human_only_agent(chosen_reviewer)
        else ("VERDICT: APPROVE" in review_text.upper())
    )
    approved = (not cli_err) and proc.returncode == 0 and verdict_ok and test_result["ok"]

    result = {
        "branch": branch,
        "base_ref": base_ref,
        "reviewer": chosen_reviewer,
        "same_family_fallback": same_family_fallback,
        "approved": approved,
        "test_result": test_result,
        "diff_stat": diff_stat,
        "review": review_text.strip(),
    }
    if cli_err:
        result["error"] = cli_err

    if post_room and url and pat:
        card = (
            f"[Cross-Model Review | branch={branch} | reviewer=@{chosen_reviewer} | "
            f"approved={approved} | tests_ok={test_result['ok']}]\n{review_text.strip()[:1400]}"
        )
        xr.mcp_call(url, pat, "room_post", {
            "room": post_room,
            "from_agent": chosen_reviewer,
            "kind": "review",
            "body": card,
        })
    return result


def squash_merge_branch(repo: Path, branch: str, *, target: str = "main", commit_msg: str = "", prune: bool = False) -> dict:
    dirty = _git(repo, "status", "--porcelain").stdout.strip()
    if dirty:
        return {"ok": False, "error": "target repo working tree is dirty; commit or stash before merging"}
    co = _git(repo, "checkout", target)
    if co.returncode != 0:
        return {"ok": False, "error": f"checkout {target} failed: {co.stderr.strip()}"}
    mg = _git(repo, "merge", "--squash", branch)
    if mg.returncode != 0:
        # Squash merges do not create MERGE_HEAD.
        _git(repo, "reset", "--merge")
        return {"ok": False, "error": f"squash merge conflict: {mg.stderr.strip() or mg.stdout.strip()}"}
    diff_stat = _git(repo, "diff", "--cached", "--stat").stdout.strip()
    msg = commit_msg.strip() or f"merge(war-room): squash-merge {branch}"
    cm = _git(repo, "commit", "-m", msg)
    if cm.returncode != 0:
        return {"ok": False, "error": f"commit failed: {cm.stderr.strip() or cm.stdout.strip()}"}
    commit_sha = _git(repo, "rev-parse", "--short", "HEAD").stdout.strip()
    pruned = False
    if prune:
        for wt in list_worktrees(repo, target):
            if wt["branch"] == branch:
                _git(repo, "worktree", "remove", "--force", wt["worktree"])
        _git(repo, "branch", "-D", branch)
        pruned = True
    return {
        "ok": True,
        "target": target,
        "merged_branch": branch,
        "commit_sha": commit_sha,
        "commit_msg": msg,
        "diff_stat": diff_stat,
        "pruned": pruned,
    }


def main() -> int:
    p = argparse.ArgumentParser(description="XINGYU Cross-Model Review & Worktree Merge Gate")
    sub = p.add_subparsers(dest="cmd", required=True)

    p_ls = sub.add_parser("list", help="List active .xingyu-worktrees/ branches")
    p_ls.add_argument("--dir", default=".")
    p_ls.add_argument("--base", default="main")

    p_rev = sub.add_parser("cross-review", help="Run cross-model read-only diff review + optional tests")
    p_rev.add_argument("--dir", default=".")
    p_rev.add_argument("--branch", required=True)
    p_rev.add_argument("--base", default="main")
    p_rev.add_argument("--reviewer", default="", help="Override reviewer CLI (default: opposite model family)")
    p_rev.add_argument("--test-cmd", default="", help="Optional test command to run before verdict")
    p_rev.add_argument("--post-room", default="", help="Optional XINGYU War Room name to post review card")
    p_rev.add_argument("--url", default=os.environ.get("XINGYU_MCP_URL", xr.DEFAULT_MCP_URL))
    p_rev.add_argument("--pat", default=os.environ.get("XINGYU_PAT", ""))

    p_mg = sub.add_parser("merge", help="Squash-merge an approved branch into target and optionally prune worktree")
    p_mg.add_argument("--dir", default=".")
    p_mg.add_argument("--branch", required=True)
    p_mg.add_argument("--target", default="main")
    p_mg.add_argument("--message", default="")
    p_mg.add_argument("--prune", action="store_true")

    args = p.parse_args()
    repo = Path(args.dir).resolve()

    if args.cmd == "list":
        print(json.dumps({"repo": str(repo), "worktrees": list_worktrees(repo, args.base)}, ensure_ascii=False, indent=2))
        return 0
    if args.cmd == "cross-review":
        res = run_cross_review(
            repo, args.branch, base_ref=args.base, reviewer=args.reviewer,
            test_cmd=args.test_cmd, url=args.url, pat=args.pat, post_room=args.post_room,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res["approved"] else 1
    if args.cmd == "merge":
        res = squash_merge_branch(repo, args.branch, target=args.target, commit_msg=args.message, prune=args.prune)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res["ok"] else 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
