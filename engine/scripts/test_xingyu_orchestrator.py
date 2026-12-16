#!/usr/bin/env python3
"""Unit tests for XINGYU Anti-Loop Multi-Round Orchestrator & SSE Relay Wake-up."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_orchestrator as xy_orch  # noqa: E402
import xingyu_relay as xy_relay  # noqa: E402


def _init_temp_repo(td: str) -> Path:
    repo = Path(td)
    subprocess.run(["git", "init", "-b", "main"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "test"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@local"], cwd=str(repo), check=True, capture_output=True)
    (repo / "README.md").write_text("# demo\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=str(repo), check=True, capture_output=True)
    return repo


class TestAntiLoopOrchestrator(unittest.TestCase):
    def test_sse_url_derivation(self) -> None:
        self.assertEqual(
            xy_relay.derive_sse_stream_url("https://zhangwansen.click/mcp"),
            "https://zhangwansen.click/api/engine/api/v1/events/stream",
        )
        self.assertEqual(
            xy_relay.derive_sse_stream_url("https://zhangwansen.click/mcp/"),
            "https://zhangwansen.click/api/engine/api/v1/events/stream",
        )

    def test_severity_lock_in_round2_prompt(self) -> None:
        p1 = xy_orch.build_review_prompt_with_severity_lock(
            branch="b", base_ref="main", round_num=1,
            test_result={"ok": True}, diff_stat="a.ts", diff_body="+x",
        )
        self.assertIn("SEVERITY POLICY (Round 1)", p1)

        p2 = xy_orch.build_review_prompt_with_severity_lock(
            branch="b", base_ref="main", round_num=2,
            test_result={"ok": True}, diff_stat="a.ts", diff_body="+y",
            prior_blockers="P0: race condition in debit()",
        )
        self.assertIn("SEVERITY LOCK (Round 2 Re-Review)", p2)
        self.assertIn("FORBIDDEN from rejecting on new style", p2)
        self.assertIn("race condition in debit()", p2)

    def test_guard1_max_rounds_escalates_need_decision(self) -> None:
        posted: list[dict] = []
        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            res = xy_orch.run_bounded_pipeline(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo,
                author_agent="codex", reviewer_agent="grok", task_body="implement x",
                guards=xy_orch.GuardConfig(max_rounds=2, max_duration_sec=600, stagnation_limit=3),
                invoke_author_fn=lambda prompt, r: {"ok": True, "text": f"round {r} done"},
                review_fn=lambda r, blockers: {"approved": False, "test_result": {"ok": True, "tail": ""}, "review": f"VERDICT: REQUEST_CHANGES\nP0 issue #{r}"},
                diff_sha_fn=lambda repo_dir, base, br: f"sha-{len(posted)}-{time_seed()}",
                post_fn=lambda u, p, t, args: posted.append(args) or {"ok": True},
            )
            self.assertFalse(res["ok"])
            self.assertEqual(res["status"], "ESCALATED")
            self.assertEqual(res["rounds_executed"], 2)
            self.assertIn("最大自动协商轮次上限", res["escalation_reason"])
            self.assertEqual(len(posted), 1)
            self.assertIn("[NEED_DECISION]", posted[0]["body"])

    def test_guard2_stagnation_same_diff_halts_early(self) -> None:
        posted: list[dict] = []
        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            res = xy_orch.run_bounded_pipeline(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo,
                author_agent="codex", reviewer_agent="grok", task_body="implement x",
                guards=xy_orch.GuardConfig(max_rounds=5, max_duration_sec=600, stagnation_limit=2),
                invoke_author_fn=lambda prompt, r: {"ok": True, "text": "no real change"},
                review_fn=lambda r, blockers: {"approved": False, "test_result": {"ok": True, "tail": ""}, "review": f"VERDICT: REQUEST_CHANGES\nbug {r}"},
                diff_sha_fn=lambda repo_dir, base, br: "identical-diff-sha",
                post_fn=lambda u, p, t, args: posted.append(args) or {"ok": True},
            )
            self.assertEqual(res["status"], "ESCALATED")
            self.assertEqual(res["rounds_executed"], 2)
            self.assertIn("Diff 未发生实质变化", res["escalation_reason"])
            self.assertEqual(len(posted), 1)

    def test_guard4_duration_budget_halts(self) -> None:
        clock = [1000.0]

        def fake_now() -> float:
            val = clock[0]
            clock[0] += 700.0
            return val

        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            res = xy_orch.run_bounded_pipeline(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo,
                author_agent="codex", reviewer_agent="grok", task_body="implement x",
                guards=xy_orch.GuardConfig(max_rounds=5, max_duration_sec=600),
                invoke_author_fn=lambda prompt, r: {"ok": True, "text": "slow"},
                review_fn=lambda r, blockers: {"approved": False, "test_result": {"ok": True, "tail": ""}, "review": "VERDICT: REQUEST_CHANGES\nstill broken"},
                diff_sha_fn=lambda repo_dir, base, br: "sha-1",
                post_fn=lambda u, p, t, args: {"ok": True},
                now_fn=fake_now,
            )
            self.assertEqual(res["status"], "ESCALATED")
            self.assertEqual(res["rounds_executed"], 1)
            self.assertIn("总耗时达到预算上限", res["escalation_reason"])

    def test_happy_path_round2_approve_merge_and_auto_curate(self) -> None:
        posted: list[dict] = []
        merged: list[str] = []

        def fake_review(r: int, blockers: str) -> dict:
            if r == 1:
                return {"approved": False, "test_result": {"ok": False, "tail": "AssertionError: line 12"}, "review": "VERDICT: REQUEST_CHANGES\nP0: fix line 12"}
            self.assertIn("P0: fix line 12", blockers)
            return {"approved": True, "test_result": {"ok": True, "tail": "all passed"}, "review": "VERDICT: APPROVE"}

        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            res = xy_orch.run_bounded_pipeline(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo,
                author_agent="codex", reviewer_agent="grok", task_body="implement feature",
                auto_merge=True, auto_curate=True, curator_agent="codex", node_id="公司电脑",
                invoke_author_fn=lambda prompt, r: {"ok": True, "text": f"round {r} ok"},
                review_fn=fake_review,
                diff_sha_fn=lambda repo_dir, base, br: f"sha-round-{len(merged)}-{time_seed()}",
                merge_fn=lambda repo_dir, br, **kw: merged.append(br) or {"ok": True, "commit_sha": "abc1234"},
                post_fn=lambda u, p, t, args: posted.append(args) or {"ok": True},
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["status"], "APPROVED")
            self.assertEqual(res["rounds_executed"], 2)
            self.assertEqual(len(merged), 1)
            self.assertTrue(res.get("curator_dispatched"))
            self.assertEqual(posted[0]["session"], "curator")

    def test_parallel_rejects_overlapping_file_ownership(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            spec = {
                "contract": "shared types",
                "streams": [
                    {"name": "engine", "agent": "codex", "files": ["src/core.ts"], "task": "write core"},
                    {"name": "web", "agent": "grok", "files": ["src/core.ts", "src/web.ts"], "task": "write web"},
                ],
            }
            res = xy_orch.run_parallel_workstreams(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo, spec=spec
            )
            self.assertFalse(res["ok"])
            self.assertIn("overlapping file ownership", res["error"])
            self.assertEqual(res["overlaps"][0]["file"], "src/core.ts")

    def test_parallel_runs_streams_merges_tests_and_curates(self) -> None:
        posted: list[dict] = []
        merged: list[str] = []
        with tempfile.TemporaryDirectory() as td:
            repo = _init_temp_repo(td)
            spec = {
                "contract": "types.ts is frozen",
                "streams": [
                    {"name": "engine", "agent": "codex", "files": ["src/engine.ts"], "task": "build engine"},
                    {"name": "web", "agent": "grok", "files": ["src/web.ts"], "task": "build web"},
                    {"name": "qa", "agent": "agy", "files": ["test/all.test.ts"], "task": "build qa"},
                ],
            }
            res = xy_orch.run_parallel_workstreams(
                url="http://x/mcp", pat="pat", room="demo", repo_dir=repo, spec=spec,
                test_cmd="bun test", auto_merge=True, auto_curate=True, curator_agent="codex", node_id="公司电脑",
                invoke_stream_fn=lambda st, wd, br: {"ok": True, "text": f"{st['name']} committed"},
                merge_fn=lambda repo_dir, br, **kw: merged.append(br) or {"ok": True, "commit_sha": "abc"},
                post_fn=lambda u, p, t, args: posted.append(args) or {"ok": True},
                test_runner_fn=lambda cmd, rd: {"ran": True, "ok": True, "tail": "all 6 pass"},
            )
            self.assertTrue(res["ok"])
            self.assertEqual(len(res["streams"]), 3)
            self.assertEqual(len(merged), 3)
            self.assertTrue(res["curator_dispatched"])
            # posted[0] is contract decision, posted[1] is curator dispatch
            self.assertEqual(posted[0]["kind"], "decision")
            self.assertEqual(posted[1]["session"], "curator")


_COUNTER = 0


def time_seed() -> int:
    global _COUNTER
    _COUNTER += 1
    return _COUNTER


if __name__ == "__main__":
    unittest.main()
