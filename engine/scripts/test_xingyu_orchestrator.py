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

    def test_parse_model_and_effort_and_counterexamples(self) -> None:
        self.assertEqual(xy_relay.parse_model_and_effort("gpt-6.3-astra@high"), ("gpt-6.3-astra", "high"))
        self.assertEqual(xy_relay.parse_model_and_effort("grok-4.7@xhigh"), ("grok-4.7", "xhigh"))
        self.assertEqual(xy_relay.parse_model_and_effort("gemini-pro-orchestrator@max"), ("gemini-pro-orchestrator", "max"))
        # 反例 1：带连字符的内置强度模型名，不得误拆出 --effort
        self.assertEqual(xy_relay.parse_model_and_effort("gemini-4-carbon-high"), ("gemini-4-carbon-high", ""))
        # 反例 2：Vertex AI @YYYYMMDD 版本号模型 ID，不得把日期后缀误判为 effort
        self.assertEqual(
            xy_relay.parse_model_and_effort("claude-sonnet-4-5@20250929"),
            ("claude-sonnet-4-5@20250929", ""),
        )
        # 冲突优先级：显式 effort 覆盖 @ 简写后缀
        self.assertEqual(xy_relay.parse_model_and_effort("gpt-6.3-astra@low", "high"), ("gpt-6.3-astra", "high"))

    def test_build_official_cli_cmd_effort_flags(self) -> None:
        from unittest import mock

        with mock.patch.object(xy_relay, "resolve_agent_argv0", side_effect=lambda a: [a]):
            agy_pro = xy_relay.build_official_cli_cmd("agy", "solve", None, "gemini-pro-orchestrator@high", 120, True)
            self.assertIn("--model", agy_pro)
            self.assertEqual(agy_pro[agy_pro.index("--model") + 1], "gemini-pro-orchestrator")
            self.assertIn("--effort", agy_pro)
            self.assertEqual(agy_pro[agy_pro.index("--effort") + 1], "high")

            agy_baked = xy_relay.build_official_cli_cmd("agy", "solve", None, "gemini-4-carbon-high", 120, True)
            self.assertEqual(agy_baked[agy_baked.index("--model") + 1], "gemini-4-carbon-high")
            self.assertNotIn("--effort", agy_baked)

            codex_cmd = xy_relay.build_official_cli_cmd("codex", "solve", None, "gpt-6.3-astra@high", 120, True)
            self.assertEqual(codex_cmd[codex_cmd.index("--model") + 1], "gpt-6.3-astra")
            self.assertIn("-c", codex_cmd)
            self.assertEqual(codex_cmd[codex_cmd.index("-c") + 1], "model_reasoning_effort=high")

            grok_cmd = xy_relay.build_official_cli_cmd("grok", "solve", None, "grok-4.7@high", 120, True)
            self.assertEqual(grok_cmd[grok_cmd.index("--model") + 1], "grok-4.7")
            self.assertIn("--reasoning-effort", grok_cmd)
            self.assertEqual(grok_cmd[grok_cmd.index("--reasoning-effort") + 1], "high")

            claude_cmd = xy_relay.build_official_cli_cmd("claude", "solve", None, "claude-opus-4-6@max", 120, True)
            self.assertEqual(claude_cmd[claude_cmd.index("--model") + 1], "claude-opus-4-6")
            self.assertIn("--effort", claude_cmd)
            self.assertEqual(claude_cmd[claude_cmd.index("--effort") + 1], "max")

    def test_roundtable_same_cli_multi_model_disambiguation(self) -> None:
        roster = xy_orch.normalize_roundtable_participants(
            [
                "agy:gemini-pro-orchestrator@high",
                "agy:gemini-4-carbon-high",
                "codex:gpt-6.3-astra@high",
                "grok:grok-4.7@high",
            ],
            session_name="discuss",
        )
        senders = [r["sender"] for r in roster]
        cli_sessions = [r["cli_session"] for r in roster]
        self.assertEqual(len(set(senders)), 4)
        self.assertNotEqual(cli_sessions[0], cli_sessions[1])
        self.assertEqual(roster[2]["sender"], "codex")
        self.assertEqual(roster[2]["cli_session"], "discuss")
        self.assertEqual(roster[3]["sender"], "grok")

    def test_roundtable_kickoff_first_and_streaming_without_git_repo(self) -> None:
        import threading
        import time

        lock = threading.Lock()
        timeline: list[tuple[str, str]] = []
        posted: list[dict] = []
        raw_notes: list[dict] = []
        msg_seq = [0]

        def fake_post(url: str, pat: str, tool: str, args: dict) -> dict:
            with lock:
                msg_seq[0] += 1
                mid = f"00000000-0000-0000-0000-{msg_seq[0]:012d}"
                posted.append({**args, "_mid": mid})
                if args["kind"] == "status":
                    timeline.append(("kickoff", args["room"]))
                elif args["kind"] == "handoff":
                    timeline.append(("handoff", args["to_agent"]))
                elif args["kind"] == "result":
                    timeline.append(("result_post", args["from_agent"]))
                return {"message_id": mid}

        def fake_kb_ensure(url: str, pat: str, room: str, **kw) -> dict:
            with lock:
                timeline.append(("kb_ensure", room))
            return {
                "ok": True,
                "project_space_id": "sp-tier1-cf",
                "log_space_id": "sp-tier2-cf-log",
            }

        def fake_kb_raw(url: str, pat: str, **kw) -> dict:
            with lock:
                raw_notes.append(kw)
                timeline.append(("raw_note", kw["agent"]))
            return {"ok": True, "slug": f"raw-2026-12-17-{kw['agent']}"}

        delays = {
            "agy": 0.22,    # slowest
            "codex": 0.01,  # fastest -> must post BEFORE grok and agy finish!
            "grok": 0.09,   # middle
        }

        def fake_invoke(seat: dict, prompt: str, work_dir: Path) -> dict:
            self.assertTrue(work_dir.is_dir())
            self.assertFalse((work_dir / ".git").exists())
            time.sleep(delays[seat["agent"]])
            with lock:
                timeline.append(("cli_done", seat["sender"]))
            return {
                "ok": True,
                "session_id": f"sid-{seat['sender']}",
                "text": f"# 结论摘要\n- {seat['sender']} 给出 O(n) 严格单调栈解法",
                "elapsed_s": delays[seat["agent"]],
            }

        res = xy_orch.run_roundtable_discussion(
            url="http://x/mcp",
            pat="pat",
            room="cf-2291a",
            topic="Codeforces 2291A 最优复杂度证明",
            participants=[
                "agy:gemini-pro-orchestrator@high",
                "codex:gpt-6.3-astra@high",
                "grok:grok-4.7@high",
            ],
            work_dir=None,
            invoke_fn=fake_invoke,
            post_fn=fake_post,
            kb_ensure_fn=fake_kb_ensure,
            kb_raw_fn=fake_kb_raw,
        )

        self.assertTrue(res["ok"])
        self.assertEqual(res["completion_order"], ["codex", "grok", "agy"])
        # 1. 开局建档 + 开题 status + 3 条席位 handoff 必须在任何 CLI 结束前全部发出
        first_cli_done_idx = next(i for i, ev in enumerate(timeline) if ev[0] == "cli_done")
        pre_events = [ev[0] for ev in timeline[:first_cli_done_idx]]
        self.assertEqual(pre_events, ["kb_ensure", "kickoff", "handoff", "handoff", "handoff"])

        # 2. 最快的 codex 必须在 grok 和 agy 完成前就已经通过 room_post 流式上报
        codex_post_idx = timeline.index(("result_post", "codex"))
        grok_done_idx = timeline.index(("cli_done", "grok"))
        agy_done_idx = timeline.index(("cli_done", "agy"))
        self.assertLess(codex_post_idx, grok_done_idx)
        self.assertLess(codex_post_idx, agy_done_idx)

        # 3. 每条 result 消息精确关联各自席位的 handoff_message_id 与 model@effort，且二级空间写入隔离
        handoffs_by_agent = {m["to_agent"]: m["_mid"] for m in posted if m["kind"] == "handoff"}
        results_by_agent = {m["from_agent"]: m for m in posted if m["kind"] == "result"}
        self.assertEqual(results_by_agent["codex"]["reply_to_id"], handoffs_by_agent["codex"])
        self.assertEqual(results_by_agent["codex"]["model"], "gpt-6.3-astra@high")
        self.assertEqual(results_by_agent["codex"]["effort"], "high")
        handoff_msgs = {m["to_agent"]: m for m in posted if m["kind"] == "handoff"}
        self.assertEqual(handoff_msgs["codex"]["effort"], "high")
        self.assertEqual(len(raw_notes), 3)
        for rn in raw_notes:
            self.assertEqual(rn["log_space_id"], "sp-tier2-cf-log")
            self.assertNotEqual(rn["log_space_id"], rn["project_space_id"])

    def test_safe_mode_enables_tools_and_codex_uses_stdin_for_long_prompts(self) -> None:
        from unittest import mock

        with mock.patch.object(xy_relay, "resolve_agent_argv0", side_effect=lambda a: [a]):
            agy_safe = xy_relay.build_official_cli_cmd("agy", "hello", None, "gemini-pro-orchestrator@high", 60, True)
            self.assertIn("--sandbox", agy_safe)
            self.assertIn("--mode", agy_safe)
            self.assertEqual(agy_safe[agy_safe.index("--mode") + 1], "auto")
            self.assertIn("--dangerously-skip-permissions", agy_safe)

            claude_safe = xy_relay.build_official_cli_cmd("claude", "hello", None, "claude-opus-4-6@high", 60, True)
            self.assertIn("--permission-mode", claude_safe)
            self.assertEqual(claude_safe[claude_safe.index("--permission-mode") + 1], "plan")
            self.assertNotIn("--tools", claude_safe)

            grok_safe = xy_relay.build_official_cli_cmd("grok", "hello", None, "grok-4.7@high", 60, True)
            self.assertIn("--permission-mode", grok_safe)
            self.assertEqual(grok_safe[grok_safe.index("--permission-mode") + 1], "plan")
            self.assertIn("--always-approve", grok_safe)
            self.assertNotIn("--tools", grok_safe)
            self.assertNotIn("--disable-web-search", grok_safe)

            short_codex = xy_relay.build_official_cli_cmd("codex", "short prompt", None, "gpt-6.3-astra@high", 60, True)
            self.assertEqual(short_codex[-1], "short prompt")

            long_prompt = "x" * (xy_relay.CODEX_STDIN_PROMPT_THRESHOLD + 50)
            long_codex = xy_relay.build_official_cli_cmd("codex", long_prompt, None, "gpt-6.3-astra@high", 60, True)
            self.assertEqual(long_codex[-1], "-")
            long_resume = xy_relay.build_official_cli_cmd("codex", long_prompt, "sid-123", "gpt-6.3-astra@high", 60, True)
            self.assertEqual(long_resume[-3:], ["resume", "sid-123", "-"])

    def test_extract_cli_json_error_and_roundtable_tool_encouragement(self) -> None:
        denied_json = '{"conversation_id":"abc","status":"SUCCESS","response":"","denied_actions":[{"action":"mcp","display_name":"McpTool"}]}'
        self.assertIn("McpTool", xy_relay.extract_cli_json_error(denied_json))

        timeout_json = '{"status":"ERROR","response":"","error":"print timeout after 3m0s"}'
        self.assertIn("print timeout", xy_relay.extract_cli_json_error(timeout_json))

        ok_json = '{"status":"SUCCESS","response":"结论完成","denied_actions":[{"action":"mcp","display_name":"McpTool"}]}'
        self.assertEqual(xy_relay.extract_cli_json_error(ok_json), "")

        prompt = xy_orch.build_roundtable_prompt(
            room="cf-2291a",
            topic="test topic",
            round_label="Round 1",
            participant={"sender": "agy", "agent": "agy", "display_model": "gemini-pro-orchestrator@high"},
            roster_summary="@agy (gemini-pro-orchestrator@high)",
        )
        self.assertIn("Prioritize using available read-only tools, XINGYU MCP", prompt)
        self.assertIn("web search", prompt)
        self.assertIn("do NOT modify repository files", prompt)


_COUNTER = 0


def time_seed() -> int:
    global _COUNTER
    _COUNTER += 1
    return _COUNTER


if __name__ == "__main__":
    unittest.main()
