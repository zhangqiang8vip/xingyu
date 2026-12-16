#!/usr/bin/env python3
"""
XINGYU Event-Driven Multi-Round Orchestrator with Anti-Loop Hard Guards (xingyu_orchestrator.py)

Runs a bounded multi-round War Room pipeline:
  impl/fix (@author) -> cross-model review (@reviewer) -> [fix loop if needed] -> optional merge & curator rollup

4 Hard Anti-Loop Circuit Breakers (never relies on LLM self-restraint):
  1. Max Rounds Guard (`max_rounds`, default 3): hard ceiling before escalating `[NEED_DECISION]` to human.
  2. Stagnation Guard: halts immediately if two consecutive rounds produce the same `diff_sha`
     or repeat the same failing test/error signature (`stagnation_limit`, default 2).
  3. Severity Lock (`round >= 2`): follow-up reviews are strictly locked to verifying prior P0/P1 blockers
     and forbidden from rejecting on new style/naming nitpicks.
  4. Total Duration Budget (`max_duration_sec`, default 600s): hard time circuit breaker.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_knowledge as xy_kb  # noqa: E402
import xingyu_merge_gate as xy_mg  # noqa: E402
import xingyu_relay as xy_relay  # noqa: E402


@dataclass
class GuardConfig:
    max_rounds: int = 3
    max_duration_sec: int = 600
    stagnation_limit: int = 2


@dataclass
class ChainState:
    chain_id: str
    room: str
    session: str
    author_agent: str
    reviewer_agent: str
    branch: str
    started_at: float
    round_num: int = 0
    last_diff_sha: str = ""
    same_diff_streak: int = 0
    last_error_sig: str = ""
    same_error_streak: int = 0
    prior_blockers: str = ""
    status: str = "RUNNING"  # RUNNING | APPROVED | ESCALATED | FAILED
    escalation_reason: str = ""
    history: list[dict[str, Any]] = field(default_factory=list)


def compute_diff_sha(repo_dir: Path, base_ref: str, branch: str) -> str:
    """Return stable SHA-256 of git diff between base_ref and branch for stagnation detection."""
    proc = subprocess.run(
        ["git", "diff", f"{base_ref}...{branch}"],
        cwd=str(repo_dir),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=15,
    )
    return hashlib.sha256((proc.stdout or "").encode("utf-8", "replace")).hexdigest()[:16]


def compute_error_signature(text: str) -> str:
    """Normalize an error/review failure tail into a compact fingerprint to detect repeating errors."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if not lines:
        return ""
    sample = "\n".join(lines[-8:]).lower()
    return hashlib.sha256(sample.encode("utf-8", "replace")).hexdigest()[:16]


def evaluate_loop_guards(
    state: ChainState,
    guards: GuardConfig,
    *,
    current_diff_sha: str,
    current_error_sig: str,
    now_ts: float,
) -> tuple[bool, str]:
    """
    Evaluate all 4 anti-loop guards after a rejected review or failed round.
    Returns (should_escalate, reason).
    """
    elapsed = now_ts - state.started_at
    if elapsed >= guards.max_duration_sec:
        return True, f"总耗时达到预算上限 ({int(elapsed)}s >= {guards.max_duration_sec}s)"

    if state.round_num >= guards.max_rounds:
        return True, f"已达到最大自动协商轮次上限 (round {state.round_num}/{guards.max_rounds})"

    if current_diff_sha and current_diff_sha == state.last_diff_sha:
        state.same_diff_streak += 1
    else:
        state.same_diff_streak = 0
    state.last_diff_sha = current_diff_sha

    if state.same_diff_streak >= max(1, guards.stagnation_limit - 1):
        return True, f"连续两轮代码 Diff 未发生实质变化 (diff_sha={current_diff_sha})，疑似原地打转"

    if current_error_sig and current_error_sig == state.last_error_sig:
        state.same_error_streak += 1
    else:
        state.same_error_streak = 0
    state.last_error_sig = current_error_sig

    if state.same_error_streak >= max(1, guards.stagnation_limit - 1):
        return True, f"相同测试/审查失败签名连续复现 (err_sig={current_error_sig})，需人工定位"

    return False, ""


def build_review_prompt_with_severity_lock(
    *,
    branch: str,
    base_ref: str,
    round_num: int,
    test_result: dict[str, Any],
    diff_stat: str,
    diff_body: str,
    prior_blockers: str = "",
) -> str:
    """
    Build cross-model review prompt with Severity Lock:
      - Round 1: report only concrete P0/P1 blockers (bugs, race/security issues, failing tests).
      - Round 2+: STRICTLY verify whether prior P0/P1 blockers are resolved; forbidden from adding new nitpicks.
    """
    lock_clause = (
        f"SEVERITY LOCK (Round {round_num} Re-Review):\n"
        f"- You MUST ONLY verify whether the previous P0/P1 blockers below are fixed and tests pass.\n"
        f"- You are FORBIDDEN from rejecting on new style, naming, or non-blocking nitpicks.\n"
        f"- Previous blockers:\n{prior_blockers.strip()[:1200]}\n"
        if round_num >= 2 and prior_blockers.strip()
        else (
            "SEVERITY POLICY (Round 1):\n"
            "- Only reject for concrete P0/P1 blockers: broken builds/tests, data corruption, race/security bugs, or contract violations.\n"
            "- Do NOT reject for style preferences or minor refactors.\n"
        )
    )
    return (
        f"[XINGYU CROSS-MODEL CODE REVIEW — READ-ONLY | Round {round_num}]\n"
        f"Branch: {branch} (against {base_ref})\n"
        f"Test status: {json.dumps(test_result, ensure_ascii=False)}\n"
        f"Diff stat:\n{diff_stat or '(empty)'}\n\n"
        f"Diff:\n```diff\n{diff_body or '(no diff)'}\n```\n\n"
        f"{lock_clause}\n"
        f"Output format:\n"
        f"1. Line 1 MUST be `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.\n"
        f"2. If REQUEST_CHANGES, list <= 5 concrete P0/P1 blockers with file:line references."
    )


def build_fix_prompt(original_task: str, round_num: int, review_feedback: str, test_tail: str = "") -> str:
    extra_test = f"\n\n[Failing Test Output]\n{test_tail.strip()[-900:]}" if test_tail.strip() else ""
    return (
        f"[XINGYU AUTO-FIX — Round {round_num}]\n"
        f"Original task: {original_task.strip()}\n\n"
        f"[Reviewer P0/P1 Blockers to Fix]\n{review_feedback.strip()[:1500]}{extra_test}\n\n"
        f"Instructions:\n"
        f"- Fix ONLY the listed P0/P1 blockers and ensure tests pass.\n"
        f"- Commit your fix on the current worktree branch.\n"
        f"- If a blocker requires an ambiguous business decision, stop and output `[NEED_DECISION]`."
    )


def run_bounded_pipeline(
    *,
    url: str,
    pat: str,
    room: str,
    repo_dir: Path,
    author_agent: str,
    task_body: str,
    session_name: str = "pipeline",
    base_ref: str = "main",
    reviewer_agent: str = "",
    author_model: str = "",
    test_cmd: str = "",
    guards: GuardConfig | None = None,
    auto_merge: bool = False,
    auto_curate: bool = False,
    curator_agent: str = "codex",
    node_id: str = "",
    timeout_sec: int = 180,
    # Injectable hooks for deterministic unit testing
    invoke_author_fn: Callable[..., dict[str, Any]] | None = None,
    review_fn: Callable[..., dict[str, Any]] | None = None,
    diff_sha_fn: Callable[[Path, str, str], str] = compute_diff_sha,
    merge_fn: Callable[..., dict[str, Any]] = xy_mg.squash_merge_branch,
    post_fn: Callable[[str, str, str, dict[str, Any]], dict[str, Any]] = xy_kb.mcp_call,
    now_fn: Callable[[], float] = time.time,
) -> dict[str, Any]:
    """
    Execute a bounded, anti-loop multi-round pipeline:
      Round 1..max_rounds: author implements/fixes -> cross-model review (+ optional tests)
      On APPROVE -> optional squash-merge + optional isolated curator dispatch
      On Guard Trip -> escalate `[NEED_DECISION]` card to War Room and halt cleanly
    """
    cfg_guards = guards or GuardConfig()
    chosen_reviewer, same_family = xy_mg.pick_cross_reviewer(
        f"agent/{room}/{session_name}/{author_agent}", reviewer_agent
    )
    work_dir, branch = xy_relay.ensure_worktree(repo_dir, room, session_name, author_agent)
    chain = ChainState(
        chain_id=f"chain-{uuid.uuid4().hex[:8]}",
        room=room,
        session=session_name,
        author_agent=author_agent,
        reviewer_agent=chosen_reviewer,
        branch=branch,
        started_at=now_fn(),
    )

    def _default_invoke(prompt: str) -> dict[str, Any]:
        return xy_relay.invoke_native_agent(
            url, pat, author_agent, room, session_name, author_model, prompt,
            work_dir, repo_dir, timeout_sec, safe=False, enforce_lease_hook=True,
        )

    def _default_review(round_num: int, prior_blockers: str) -> dict[str, Any]:
        # Run tests if provided + cross-model read-only diff review with Severity Lock
        diff_stat = xy_mg._git(repo_dir, "diff", "--stat", f"{base_ref}...{branch}").stdout.strip()
        diff_full = xy_mg._git(repo_dir, "diff", f"{base_ref}...{branch}").stdout
        test_res: dict[str, Any] = {"ran": False, "ok": True, "tail": ""}
        if test_cmd.strip():
            tp = subprocess.run(
                test_cmd, cwd=str(work_dir), shell=True, stdin=subprocess.DEVNULL,
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout_sec,
            )
            comb = ((tp.stdout or "") + "\n" + (tp.stderr or "")).strip()
            test_res = {"ran": True, "ok": tp.returncode == 0, "exit_code": tp.returncode, "tail": comb[-1200:]}
        rv_prompt = build_review_prompt_with_severity_lock(
            branch=branch, base_ref=base_ref, round_num=round_num,
            test_result=test_res, diff_stat=diff_stat, diff_body=diff_full[:12000],
            prior_blockers=prior_blockers,
        )
        cmd = xy_relay.build_official_cli_cmd(chosen_reviewer, rv_prompt, None, "", timeout_sec, safe=True, auto_approve=False)
        proc = subprocess.run(
            cmd, cwd=str(repo_dir), stdin=subprocess.DEVNULL,
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout_sec + 20,
        )
        rv_text, _ = xy_relay.parse_cli_json_output(proc.stdout or "")
        approved = "VERDICT: APPROVE" in rv_text.upper() and test_res["ok"]
        return {
            "approved": approved,
            "reviewer": chosen_reviewer,
            "same_family_fallback": same_family,
            "test_result": test_res,
            "review": rv_text.strip(),
        }

    author_runner = invoke_author_fn or (lambda prompt, round_num: _default_invoke(prompt))
    review_runner = review_fn or (lambda round_num, prior_blockers: _default_review(round_num, prior_blockers))

    next_prompt = task_body
    while True:
        chain.round_num += 1
        author_res = author_runner(next_prompt, chain.round_num)
        author_text = str(author_res.get("text") or author_res.get("error") or "")

        # Author itself requested human decision
        if "[NEED_DECISION]" in author_text:
            chain.status = "ESCALATED"
            chain.escalation_reason = "author requested [NEED_DECISION]"
            if url and pat:
                post_fn(url, pat, "room_post", {
                    "room": room,
                    "session": session_name,
                    "from_agent": author_agent,
                    "to_agent": "human",
                    "kind": "question",
                    "body": f"[{chain.chain_id} | round={chain.round_num}] {author_text[:1300]}",
                })
            break

        rev = review_runner(chain.round_num, chain.prior_blockers)
        test_res = rev.get("test_result") or {"ok": True, "tail": ""}
        approved = bool(rev.get("approved")) and bool(test_res.get("ok", True))
        diff_sha = diff_sha_fn(repo_dir, base_ref, branch)
        err_sig = "" if approved else compute_error_signature(
            (test_res.get("tail") or "") + "\n" + (rev.get("review") or "")
        )

        chain.history.append({
            "round": chain.round_num,
            "author_ok": bool(author_res.get("ok", True)),
            "approved": approved,
            "diff_sha": diff_sha,
            "error_sig": err_sig,
            "review_excerpt": str(rev.get("review") or "")[:300],
        })

        if approved:
            chain.status = "APPROVED"
            break

        should_escalate, reason = evaluate_loop_guards(
            chain, cfg_guards,
            current_diff_sha=diff_sha,
            current_error_sig=err_sig,
            now_ts=now_fn(),
        )
        if should_escalate:
            chain.status = "ESCALATED"
            chain.escalation_reason = reason
            if url and pat:
                post_fn(url, pat, "room_post", {
                    "room": room,
                    "session": session_name,
                    "from_agent": "orchestrator",
                    "to_agent": "human",
                    "kind": "question",
                    "body": (
                        f"[NEED_DECISION] 多轮调度触发防死循环熔断 ({chain.chain_id})\n"
                        f"原因：{reason}\n"
                        f"分支：`{branch}` | 作者：`@{author_agent}` | 评审：`@{chosen_reviewer}`\n"
                        f"最近评审意见：\n{str(rev.get('review') or '')[:800]}\n"
                        f"Options:\n1. 人工介入修改或直接合流\n2. 放宽要求并人工确认通过"
                    ),
                })
            break

        chain.prior_blockers = str(rev.get("review") or "")
        next_prompt = build_fix_prompt(task_body, chain.round_num + 1, chain.prior_blockers, str(test_res.get("tail") or ""))

    out: dict[str, Any] = {
        "ok": chain.status == "APPROVED",
        "chain_id": chain.chain_id,
        "status": chain.status,
        "rounds_executed": chain.round_num,
        "branch": branch,
        "author": author_agent,
        "reviewer": chosen_reviewer,
        "escalation_reason": chain.escalation_reason,
        "history": chain.history,
    }

    if chain.status == "APPROVED" and auto_merge:
        out["merge"] = merge_fn(repo_dir, branch, target=base_ref, commit_msg=f"feat(pipeline): {chain.chain_id} ({author_agent} reviewed by {chosen_reviewer})", prune=True)
        if out["merge"].get("ok") and auto_curate and url and pat:
            try:
                post_fn(url, pat, "room_post", {
                    "room": room,
                    "from_agent": "orchestrator",
                    "to_agent": curator_agent,
                    "kind": "dispatch",
                    "session": "curator",
                    "session_title": f"{room} 知识整理员",
                    "target_node": node_id,
                    "body": f"[Auto-Curate Triggered by {chain.chain_id}] Branch `{branch}` merged into `{base_ref}`. Please run `xingyu.py daily` and `xingyu.py weekly` for `{room}`.",
                })
                out["curator_dispatched"] = True
            except Exception as exc:
                out["curator_dispatch_error"] = str(exc)

    return out


def detect_file_ownership_overlaps(streams: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Static pre-flight collision check: ensure parallel streams do not claim overlapping file paths."""
    owner_map: dict[str, str] = {}
    overlaps: list[dict[str, Any]] = []
    for st in streams:
        sname = str(st.get("name") or st.get("session") or st.get("agent") or "stream")
        for f in st.get("files") or []:
            norm = str(f).strip().replace("\\", "/").lstrip("./").lower()
            if not norm:
                continue
            if norm in owner_map and owner_map[norm] != sname:
                overlaps.append({"file": norm, "streams": [owner_map[norm], sname]})
            else:
                owner_map[norm] = sname
    return overlaps


def run_parallel_workstreams(
    *,
    url: str,
    pat: str,
    room: str,
    repo_dir: Path,
    spec: dict[str, Any],
    base_ref: str = "main",
    test_cmd: str = "",
    auto_merge: bool = False,
    auto_curate: bool = False,
    curator_agent: str = "codex",
    node_id: str = "",
    default_models: dict[str, str] | None = None,
    timeout_sec: int = 240,
    # Injectable hooks for deterministic unit testing
    invoke_stream_fn: Callable[[dict[str, Any], Path, str], dict[str, Any]] | None = None,
    merge_fn: Callable[..., dict[str, Any]] = xy_mg.squash_merge_branch,
    post_fn: Callable[[str, str, str, dict[str, Any]], dict[str, Any]] = xy_kb.mcp_call,
    test_runner_fn: Callable[[str, Path], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Declarative multi-agent parallel orchestrator (`xingyu.py parallel`):
      1. Static pre-flight check rejects overlapping `files[]` ownership across streams.
      2. Posts shared `contract` as a War Room `decision` (if configured).
      3. Launches all streams concurrently in isolated git worktrees.
      4. Optionally squash-merges all succeeded branches into `base_ref`, runs unified `test_cmd`,
         and dispatches an isolated `session="curator"` rollup.
    """
    import concurrent.futures

    streams = spec.get("streams") or []
    if not isinstance(streams, list) or not streams:
        return {"ok": False, "error": "spec must contain a non-empty `streams` array"}

    overlaps = detect_file_ownership_overlaps(streams)
    if overlaps:
        return {
            "ok": False,
            "error": "overlapping file ownership detected across parallel streams; split files or run sequentially",
            "overlaps": overlaps,
        }

    run_id = f"par-{uuid.uuid4().hex[:8]}"
    contract = str(spec.get("contract") or "").strip()
    if contract and url and pat:
        try:
            post_fn(url, pat, "room_post", {
                "room": room,
                "from_agent": "orchestrator",
                "kind": "decision",
                "body": f"[Parallel Contract | {run_id}]\n{contract[:1400]}",
            })
        except Exception:
            pass

    models_map = default_models or {}

    def _run_one(st: dict[str, Any]) -> dict[str, Any]:
        agent = str(st.get("agent") or "").strip().lower()
        session = str(st.get("session") or st.get("name") or agent or "stream").strip()
        model = str(st.get("model") or models_map.get(agent) or "").strip()
        task = str(st.get("task") or "").strip()
        files = [str(f) for f in (st.get("files") or [])]
        work_dir, branch = xy_relay.ensure_worktree(repo_dir, room, session, agent)
        full_prompt = task
        if contract:
            full_prompt = f"[SHARED CONTRACT]\n{contract}\n\n[OWNED FILES: {', '.join(files) or '(specified in task)'}]\n\n[TASK]\n{task}"
        if invoke_stream_fn is not None:
            res = invoke_stream_fn({**st, "prompt": full_prompt, "agent": agent, "session": session, "model": model}, work_dir, branch)
        else:
            res = xy_relay.invoke_native_agent(
                url, pat, agent, room, session, model, full_prompt,
                work_dir, repo_dir, timeout_sec, safe=False, enforce_lease_hook=True,
            )
        return {
            "name": str(st.get("name") or session),
            "agent": agent,
            "session": session,
            "branch": branch,
            "ok": bool(res.get("ok")),
            "text": str(res.get("text") or res.get("error") or "")[:400],
        }

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(len(streams), 6))) as pool:
        futs = [pool.submit(_run_one, st) for st in streams]
        for f in futs:
            results.append(f.result())

    all_ok = all(r["ok"] for r in results)
    merges: list[dict[str, Any]] = []
    merge_ok = True
    if all_ok and auto_merge:
        for r in results:
            mr = merge_fn(
                repo_dir,
                r["branch"],
                target=base_ref,
                commit_msg=f"feat({r['name']}): parallel stream {run_id} (@{r['agent']})",
                prune=True,
            )
            merges.append({"stream": r["name"], "branch": r["branch"], **mr})
            if not mr.get("ok"):
                merge_ok = False
                break

    test_res: dict[str, Any] = {"ran": False, "ok": True, "tail": ""}
    if all_ok and merge_ok and test_cmd.strip():
        if test_runner_fn is not None:
            test_res = test_runner_fn(test_cmd, repo_dir)
        else:
            tp = subprocess.run(
                test_cmd, cwd=str(repo_dir), shell=True, stdin=subprocess.DEVNULL,
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout_sec,
            )
            comb = ((tp.stdout or "") + "\n" + (tp.stderr or "")).strip()
            test_res = {"ran": True, "ok": tp.returncode == 0, "exit_code": tp.returncode, "tail": comb[-1200:]}

    curator_dispatched = False
    if all_ok and merge_ok and test_res.get("ok", True) and auto_curate and url and pat:
        try:
            agents_str = ", ".join(r["agent"] for r in results)
            post_fn(url, pat, "room_post", {
                "room": room,
                "from_agent": "orchestrator",
                "to_agent": curator_agent,
                "kind": "dispatch",
                "session": "curator",
                "session_title": f"{room} 知识整理员",
                "target_node": node_id,
                "body": f"[Auto-Curate Triggered by {run_id}] Parallel streams ({agents_str}) merged & tested. Run `xingyu.py daily` and `xingyu.py weekly` for `{room}`.",
            })
            curator_dispatched = True
        except Exception:
            pass

    return {
        "ok": all_ok and merge_ok and bool(test_res.get("ok", True)),
        "run_id": run_id,
        "streams": results,
        "merges": merges,
        "test_result": test_res,
        "curator_dispatched": curator_dispatched,
    }
