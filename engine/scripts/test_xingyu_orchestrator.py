#!/usr/bin/env python3
"""Unit tests for XINGYU Anti-Loop Multi-Round Orchestrator & SSE Relay Wake-up."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_merge_gate as xy_mg  # noqa: E402
import xingyu_orchestrator as xy_orch  # noqa: E402
import xingyu_relay as xy_relay  # noqa: E402
import xingyu_rewind as xy_rw  # noqa: E402
import xingyu_sessions as xy_sess  # noqa: E402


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
            self.assertIn("Maximum rounds reached", res["escalation_reason"])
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
            self.assertIn("No meaningful diff change", res["escalation_reason"])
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
            self.assertIn("Time budget exhausted", res["escalation_reason"])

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
                auto_merge=True, auto_curate=True, curator_agent="codex", node_id="work-pc",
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
                test_cmd="bun test", auto_merge=True, auto_curate=True, curator_agent="codex", node_id="work-pc",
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
        # Preserve hyphenated model identifiers.
        self.assertEqual(xy_relay.parse_model_and_effort("gemini-4-carbon-high"), ("gemini-4-carbon-high", ""))
        # A Vertex version suffix is not an effort flag.
        self.assertEqual(
            xy_relay.parse_model_and_effort("claude-sonnet-4-5@20250929"),
            ("claude-sonnet-4-5@20250929", ""),
        )
        # Explicit effort overrides model shorthand.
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
                "text": f"# Summary\n- {seat['sender']} proposes a linear monotonic stack",
                "elapsed_s": delays[seat["agent"]],
            }

        res = xy_orch.run_roundtable_discussion(
            url="http://x/mcp",
            pat="pat",
            room="cf-2291a",
            topic="Codeforces 2291A complexity proof",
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
        # Create records and publish all handoffs before any CLI finishes.
        first_cli_done_idx = next(i for i, ev in enumerate(timeline) if ev[0] == "cli_done")
        pre_events = [ev[0] for ev in timeline[:first_cli_done_idx]]
        self.assertEqual(pre_events, ["kb_ensure", "kickoff", "handoff", "handoff", "handoff"])

        # Publish the fastest response before slower agents finish.
        codex_post_idx = timeline.index(("result_post", "codex"))
        grok_done_idx = timeline.index(("cli_done", "grok"))
        agy_done_idx = timeline.index(("cli_done", "agy"))
        self.assertLess(codex_post_idx, grok_done_idx)
        self.assertLess(codex_post_idx, agy_done_idx)

        # Bind results to handoff IDs and model effort.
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
            self.assertIn("--disallowed-tools", grok_safe)
            self.assertEqual(grok_safe[grok_safe.index("--disallowed-tools") + 1], "use_tool,ask_user_question")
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

        ok_json = '{"status":"SUCCESS","response":"Done","denied_actions":[{"action":"mcp","display_name":"McpTool"}]}'
        self.assertEqual(xy_relay.extract_cli_json_error(ok_json), "")

        grok_cancel = '{"type":"result","subtype":"error_during_execution","is_error":true,"stop_reason":"cancelled"}'
        err_detail = xy_relay.extract_cli_json_error(grok_cancel)
        self.assertIn("error_during_execution", err_detail)
        self.assertIn("cancelled", err_detail)

        prompt = xy_orch.build_roundtable_prompt(
            room="cf-2291a",
            topic="test topic",
            round_label="Round 1",
            participant={"sender": "agy", "agent": "agy", "display_model": "gemini-pro-orchestrator@high"},
            roster_summary="@agy (gemini-pro-orchestrator@high)",
        )
        self.assertIn("Prioritize using available read-only tools, XINGYU MCP", prompt)
        self.assertIn("web search", prompt)
        self.assertIn("do NOT call `room_post`", prompt)
        self.assertIn("do NOT modify repository files", prompt)

        grok_prompt = xy_orch.build_roundtable_prompt(
            room="cf-2291a",
            topic="test topic",
            round_label="Round 1",
            participant={"sender": "grok", "agent": "grok", "display_model": "grok-4.7@high"},
            roster_summary="@grok (grok-4.7@high)",
        )
        self.assertIn("do NOT call MCP `use_tool`", grok_prompt)

    def test_claude_us_command_builder_zh_toggle_and_stdin(self) -> None:
        from unittest import mock

        with mock.patch.object(xy_relay, "resolve_agent_argv0", return_value=["node", "claude-us.js"]):
            # First turn: new session, English prompt and no translation flag.
            cmd1 = xy_relay.build_official_cli_cmd("claude-us", "Analyze architecture bottlenecks", None, "", 180, True)
            self.assertEqual(cmd1[:5], ["node", "claude-us.js", "--json", "--timeout", "180"])
            self.assertIn("-n", cmd1)
            self.assertNotIn("--zh", cmd1)
            self.assertEqual(cmd1[-1], "Analyze architecture bottlenecks")

            # Follow-up: reuse the session unless forking. Clamp timeout to 300 seconds.
            cmd2 = xy_relay.build_official_cli_cmd("claude-us", "Follow up on tail latency", "x99-demo-1", "", 480, True)
            self.assertNotIn("-n", cmd2)
            self.assertNotIn("--zh", cmd2)
            self.assertEqual(cmd2[cmd2.index("--timeout") + 1], "300")

            cmd_fork = xy_relay.build_official_cli_cmd(
                "claude-us", "New exploration branch", "x99-demo-1", "", 90, True, fork_session=True
            )
            self.assertIn("-n", cmd_fork)

            # Remove system and rewind context, even for a translation model.
            en_task_with_zh_brief = "[XINGYU HEADLESS]\n# Project Brief: demo\n\u4e2d\u6587\u5386\u53f2\u51b3\u7b56\n\n[TASK]\nDesign a lock-free ring buffer."
            cmd_en_task = xy_relay.build_official_cli_cmd("claude-us", en_task_with_zh_brief, None, "", 120, True)
            self.assertNotIn("--zh", cmd_en_task)
            self.assertEqual(cmd_en_task[-1], "Design a lock-free ring buffer.")

            roundtable_dirty = (
                "[XINGYU MULTI-AGENT ROUNDTABLE — READ-ONLY | Room: demo | Round 1]\n"
                "Your seat: @claude-us\n"
                "Panelists in this round: @claude-us, @codex\n\n"
                "[DISCUSSION TOPIC]\nWhy does CAS loop need backoff?\n\n"
                "[OUTPUT CONTRACT]\n1. Start with # Summary"
            )
            cmd_rt_clean = xy_relay.build_official_cli_cmd("claude-us", roundtable_dirty, None, "", 120, True)
            self.assertNotIn("--zh", cmd_rt_clean)
            self.assertEqual(cmd_rt_clean[-1], "Why does CAS loop need backoff?")

            rewind_dirty = "[CHECKPOINT REWIND CONTEXT]\nRewound to step 1\n\nWhy does CAS deadlock under load?"
            cmd_rw_clean = xy_relay.build_official_cli_cmd("claude-us", rewind_dirty, None, "", 120, True)
            self.assertNotIn("--zh", cmd_rw_clean)
            self.assertEqual(cmd_rw_clean[-1], "Why does CAS deadlock under load?")

            cmd_explicit_zh = xy_relay.build_official_cli_cmd("claude-us", "Analyze architecture bottlenecks", None, "zh", 120, True)
            self.assertNotIn("--zh", cmd_explicit_zh)

            # Long prompts must use stdin.
            long_prompt = "x" * (xy_relay.CODEX_STDIN_PROMPT_THRESHOLD + 20)
            self.assertTrue(xy_relay.uses_stdin_prompt("claude-us", long_prompt))
            cmd_long = xy_relay.build_official_cli_cmd("claude-us", long_prompt, "x99-demo-1", "", 180, True)
            self.assertNotIn(long_prompt, cmd_long)
            self.assertNotIn("--zh", cmd_long)

    def test_claude_us_roundtable_and_review_use_pure_human_prompts(self) -> None:
        raw_topic = "How should Saga and TCC be balanced in a high-concurrency refund flow?"
        rt_claude_us = xy_orch.build_roundtable_prompt(
            room="xingyu",
            topic=raw_topic,
            round_label="Round 1",
            participant={"sender": "claude-us", "agent": "claude-us", "display_model": "(default)"},
            roster_summary="@claude-us, @codex, @grok, @agy",
        )
        self.assertEqual(rt_claude_us, raw_topic)

        rt_claude_us_r2 = xy_orch.build_roundtable_prompt(
            room="xingyu",
            topic="Follow-up: should the idempotency key live in gateway or ledger?",
            round_label="Round 2",
            participant={"sender": "claude-us", "agent": "claude-us", "display_model": "(default)"},
            roster_summary="@claude-us, @codex",
            prior_context="Round 1 favored Saga with async compensation.",
        )
        self.assertNotIn("[", rt_claude_us_r2)
        self.assertIn("Round 1 favored Saga with async compensation.", rt_claude_us_r2)
        self.assertIn("Follow-up: should the idempotency key live in gateway or ledger?", rt_claude_us_r2)
        self.assertFalse(xy_relay.contains_chinese_text(rt_claude_us_r2))

        rt_codex = xy_orch.build_roundtable_prompt(
            room="xingyu",
            topic=raw_topic,
            round_label="Round 1",
            participant={"sender": "codex", "agent": "codex", "display_model": "gpt-6.3-astra@high"},
            roster_summary="@claude-us, @codex",
        )
        self.assertIn("[XINGYU MULTI-AGENT ROUNDTABLE", rt_codex)
        self.assertIn("[OUTPUT CONTRACT]", rt_codex)

        human_rev = xy_mg.build_human_code_review_prompt("main", "+ foo()")
        self.assertNotIn("[XINGYU", human_rev)
        self.assertNotIn("VERDICT:", human_rev)
        self.assertNotIn("please state clearly whether", human_rev.lower())
        self.assertTrue(human_rev.startswith("Review this git diff against main"))
        self.assertTrue(xy_mg.is_human_review_approved("No blocking issues found, looks good to merge."))
        self.assertFalse(xy_mg.is_human_review_approved("Found a data race, needs changes."))
        self.assertFalse(xy_mg.is_human_review_approved("\u5b58\u5728\u7ade\u6001\u95ee\u9898，\u9700\u8981\u4fee\u6539。"))

    def test_claude_us_json_reply_error_and_cross_reviewer_fallback(self) -> None:
        from unittest import mock

        ok_payload = json.dumps({"ok": True, "reply": "# Summary\nSolid approach", "elapsedMs": 820}, ensure_ascii=False)
        text, sid = xy_relay.parse_cli_json_output(ok_payload)
        self.assertEqual(text, "# Summary\nSolid approach")
        self.assertIsNone(sid)
        self.assertEqual(xy_relay.extract_cli_json_error(ok_payload), "")

        fail_payload = json.dumps({"ok": False, "error": "x99-auto-copy exited (1)"})
        self.assertEqual(xy_relay.extract_cli_json_error(fail_payload), "x99-auto-copy exited (1)")
        self.assertEqual(xy_relay.extract_cli_json_error('{"ok": false}'), "cli returned ok=false")

        # Exclude question-only agents from automatic code review.
        avail_with_x99 = ["agy", "claude-us", "codex", "grok"]
        with mock.patch.dict(os.environ, {"XINGYU_QA_ONLY_AGENTS": "claude,claude-us"}):
            self.assertEqual(xy_mg.pick_cross_reviewer("agent/r/s/codex", available_agents=avail_with_x99), ("agy", False))
            self.assertEqual(xy_mg.pick_cross_reviewer("agent/r/s/grok", available_agents=avail_with_x99), ("agy", False))
            self.assertEqual(
                xy_mg.pick_cross_reviewer("agent/r/s/codex", explicit_reviewer="claude-us", available_agents=avail_with_x99),
                ("claude-us", False),
            )
            self.assertEqual(xy_mg.pick_cross_reviewer("agent/r/s/codex", available_agents=["claude-us"]), ("claude-us", False))
            self.assertEqual(
                xy_mg.pick_cross_reviewer("agent/r/s/codex", available_agents=["agy", "claude", "claude-us", "codex"]),
                ("agy", False),
            )

        # Restore reviewer selection after lifting the restriction.
        with mock.patch.dict(os.environ, {"XINGYU_QA_ONLY_AGENTS": "none"}):
            self.assertEqual(
                xy_mg.pick_cross_reviewer("agent/r/s/codex", available_agents=["agy", "claude", "claude-us", "codex"]),
                ("claude", False),
            )

    def test_claude_us_single_window_anti_crosstalk_and_rewind_reset(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            reg_path = root / "relay-sessions.json"
            work_dir = root / "repo"
            work_dir.mkdir(parents=True)

            captured_cmds: list[list[str]] = []

            class FakeProc:
                def __init__(self, cmd: list[str]) -> None:
                    self.returncode = 0
                    captured_cmds.append(list(cmd))

                def communicate(self, input=None, timeout=None):  # noqa: A002
                    return json.dumps({"ok": True, "reply": "Received architecture conclusion"}), ""

            with (
                mock.patch.dict(os.environ, {"XINGYU_QA_ONLY_AGENTS": "claude,claude-us"}),
                mock.patch.object(xy_sess, "SESSIONS_PATH", reg_path),
                mock.patch.object(xy_relay, "resolve_agent_argv0", return_value=["node", "claude-us.js"]),
                mock.patch("xingyu_relay.xy_ctx.sync_project_brief", side_effect=AssertionError("claude-us must skip the project brief")) as mocked_brief,
                mock.patch("xingyu_relay.subprocess.Popen", side_effect=lambda cmd, **kw: FakeProc(cmd)),
            ):
                # Simulate a newer session taking over the shared bridge.
                xy_sess.save_session_entry("room-a:s1:claude-us", "x99-a-old", room="room-a", session_name="s1", agent="claude-us")
                data = json.loads(reg_path.read_text(encoding="utf-8"))
                data["room-a:s1:claude-us"]["updated_at"] = "2026-01-01T00:00:00Z"
                data["room-a:s1:claude-us"]["rewind_context_note"] = "\u524d\u9762\u521a\u521a\u56de\u9000\u8fc7\u68c0\u67e5\u70b9"
                reg_path.write_text(json.dumps(data), encoding="utf-8")
                xy_sess.save_session_entry("room-b:s1:claude-us", "x99-b-cur", room="room-b", session_name="s1", agent="claude-us")
                self.assertEqual(xy_sess.get_latest_agent_session_id("claude-us"), "x99-b-cur")

                # Returning to the original room requires a new session.
                res1 = xy_relay.invoke_native_agent(
                    "", "", "claude-us", "room-a", "s1", "", "First English question", work_dir, work_dir, 60, True, False
                )
                self.assertTrue(res1["ok"])
                self.assertEqual(mocked_brief.call_count, 0)
                self.assertIn("-n", captured_cmds[-1])
                self.assertEqual(captured_cmds[-1][-1], "First English question")
                sid_a_new = str(res1["session_id"])
                self.assertTrue(sid_a_new.startswith("x99-room-a-s1-"))
                self.assertEqual(xy_sess.get_latest_agent_session_id("claude-us"), sid_a_new)

                # Reuse it on the next turn.
                res2 = xy_relay.invoke_native_agent(
                    "", "", "claude-us", "room-a", "s1", "", "Second English question", work_dir, work_dir, 60, True, False
                )
                self.assertTrue(res2["ok"])
                self.assertNotIn("-n", captured_cmds[-1])
                self.assertEqual(captured_cmds[-1][-1], "Second English question")

                # Rewind resets active bridge state.
                with mock.patch.object(xy_rw, "_reset_claude_us_x99_if_active", return_value=True) as mocked_reset:
                    rw_res = xy_rw.rewind_local_cli_session(
                        room="room-a",
                        session_name="s1",
                        agent="claude-us",
                        native_session_id=sid_a_new,
                        checkpoint_summary="Revert to step 1",
                    )
                    mocked_reset.assert_called_once_with(sid_a_new)
                    self.assertTrue(rw_res["ok"])
                    self.assertTrue(rw_res["x99_reset"])
                    self.assertIsNone(xy_sess.get_saved_session("room-a:s1:claude-us"))

    def test_claude_qa_only_and_english_only_hard_guards(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            reg_path = root / "relay-sessions.json"
            work_dir = root / "repo"
            work_dir.mkdir(parents=True)
            captured_cmds: list[list[str]] = []

            class FakeProc:
                def __init__(self, cmd: list[str]) -> None:
                    self.returncode = 0
                    captured_cmds.append(list(cmd))

                def communicate(self, input=None, timeout=None):  # noqa: A002
                    return json.dumps({"result": "Pure English Q&A reply", "session_id": "cl-sid-1"}), ""

            # Roundtable prompts use an English summary heading.
            rt_claude = xy_orch.build_roundtable_prompt(
                room="xingyu",
                topic="Explain the trade-offs of optimistic locking vs pessimistic locking.",
                round_label="Round 1",
                participant={"sender": "claude", "agent": "claude", "display_model": "claude-opus-4-6@high"},
                roster_summary="@claude, @codex",
            )
            self.assertIn("# Summary", rt_claude)
            self.assertFalse(xy_relay.contains_chinese_text(rt_claude))

            with (
                mock.patch.dict(os.environ, {"XINGYU_QA_ONLY_AGENTS": "claude,claude-us"}),
                mock.patch.object(xy_sess, "SESSIONS_PATH", reg_path),
                mock.patch.object(xy_relay, "resolve_agent_argv0", side_effect=lambda a: ["node", f"{a}.js"]),
                mock.patch("xingyu_relay.xy_ctx.sync_project_brief", side_effect=AssertionError("english-only must skip the localized brief")),
                mock.patch("xingyu_relay.subprocess.Popen", side_effect=lambda cmd, **kw: FakeProc(cmd)) as mocked_popen,
            ):
                # Normalize the session title for an English-only channel.
                ok_qa = xy_relay.invoke_native_agent(
                    "", "", "claude", "xingyu", "s1", "claude-opus-4-6",
                    rt_claude, work_dir, work_dir, 60, True, False,
                    session_title="\u67b6\u6784\u8ba8\u8bba\u4e2d\u6587\u6807\u9898",
                )
                self.assertTrue(ok_qa["ok"])
                self.assertEqual(mocked_popen.call_count, 1)
                self.assertEqual(ok_qa["unified_title"], "xingyu-s1")
                self.assertIn("--name", captured_cmds[-1])
                name_val = captured_cmds[-1][captured_cmds[-1].index("--name") + 1]
                self.assertFalse(xy_relay.contains_chinese_text(name_val))

                ok_x99 = xy_relay.invoke_native_agent(
                    "", "", "claude-us", "xingyu", "s1", "",
                    "Compare ring buffer memory ordering options in English.", work_dir, work_dir, 60, True, False,
                )
                self.assertTrue(ok_x99["ok"])
                self.assertEqual(mocked_popen.call_count, 2)

                # Reject write tasks before spawning a restricted agent.
                mocked_popen.reset_mock()
                blk_claude_write = xy_relay.invoke_native_agent(
                    "", "", "claude", "xingyu", "s1", "",
                    "Refactor the HTTP router in Go.", work_dir, work_dir, 60, False, True,
                )
                self.assertFalse(blk_claude_write["ok"])
                self.assertTrue(blk_claude_write.get("blocked"))
                self.assertEqual(blk_claude_write.get("blocked_reason"), "qa_only_low_token")
                self.assertEqual(mocked_popen.call_count, 0)

                blk_x99_write = xy_relay.invoke_native_agent(
                    "", "", "claude-us", "xingyu", "s1", "",
                    "Write code to modify files.", work_dir, work_dir, 60, False, False,
                )
                self.assertFalse(blk_x99_write["ok"])
                self.assertEqual(blk_x99_write.get("blocked_reason"), "qa_only_low_token")
                self.assertEqual(mocked_popen.call_count, 0)

                # Reject non-English prompt data before launching the process.
                for bad_agent, bad_prompt in (
                    ("claude", "Review this diff:\n+ // \u4e2d\u6587\u6ce8\u91ca：\u4e0d\u80fd\u51fa\u73b0"),
                    ("claude-us", "Explain this error log: \u6570\u636e\u5e93\u8fde\u63a5\u8d85\u65f6"),
                ):
                    blk_zh = xy_relay.invoke_native_agent(
                        "", "", bad_agent, "xingyu", "s1", "",
                        bad_prompt, work_dir, work_dir, 60, True, False,
                    )
                    self.assertFalse(blk_zh["ok"])
                    self.assertTrue(blk_zh.get("blocked"))
                    self.assertEqual(blk_zh.get("blocked_reason"), "english_only_violation")
                    self.assertEqual(mocked_popen.call_count, 0)

            # Lifting the question-only policy must not disable language checks.
            with (
                mock.patch.dict(os.environ, {"XINGYU_QA_ONLY_AGENTS": "none"}),
                mock.patch.object(xy_sess, "SESSIONS_PATH", reg_path),
                mock.patch.object(xy_relay, "resolve_agent_argv0", side_effect=lambda a: ["node", f"{a}.js"]),
                mock.patch("xingyu_relay.xy_ctx.sync_project_brief", return_value=""),
                mock.patch("xingyu_relay.subprocess.Popen", side_effect=lambda cmd, **kw: FakeProc(cmd)) as mocked_popen,
            ):
                ok_en_write = xy_relay.invoke_native_agent(
                    "", "", "claude", "xingyu", "s2", "",
                    "Implement unit tests in pure English.", work_dir, work_dir, 60, False, False,
                )
                self.assertTrue(ok_en_write["ok"])
                self.assertEqual(mocked_popen.call_count, 1)

                blk_still_zh = xy_relay.invoke_native_agent(
                    "", "", "claude", "xingyu", "s2", "",
                    "Fix bug with \u4e2d\u6587\u65e5\u5fd7 output.", work_dir, work_dir, 60, False, False,
                )
                self.assertFalse(blk_still_zh["ok"])
                self.assertEqual(blk_still_zh.get("blocked_reason"), "english_only_violation")
                self.assertEqual(mocked_popen.call_count, 1)

            # Check the diff before invoking a reviewer.
            with (
                mock.patch.object(xy_mg, "_git", side_effect=[
                    mock.Mock(stdout=" main.go | 2 +-\n"),
                    mock.Mock(stdout="+ // \u4e2d\u6587\u6ce8\u91ca：\u68c0\u67e5\u7ade\u6001\n"),
                ]),
                mock.patch("xingyu_merge_gate.subprocess.run") as mocked_run,
            ):
                rev_res = xy_mg.run_cross_review(work_dir, "agent/r/s/codex", reviewer="claude")
                self.assertFalse(rev_res["approved"])
                self.assertTrue(rev_res.get("blocked"))
                self.assertEqual(rev_res.get("blocked_reason"), "english_only_violation")
                self.assertEqual(mocked_run.call_count, 0)


_COUNTER = 0


def time_seed() -> int:
    global _COUNTER
    _COUNTER += 1
    return _COUNTER


if __name__ == "__main__":
    unittest.main()
