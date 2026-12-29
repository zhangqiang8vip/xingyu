#!/usr/bin/env python3
"""Unit tests for XINGYU Real-Time CLI Stream Collector & Cloud Zero-DB Publisher."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_relay as xr  # noqa: E402
import xingyu_stream as xs  # noqa: E402


class TestXingyuStream(unittest.TestCase):
    def test_path_and_command_sanitization(self) -> None:
        wd = Path(r"E:\ProjectMyNew\cf-2291a\.xingyu-worktrees\cf-2291a-v1-solver-codex")
        root = Path(r"E:\ProjectMyNew\cf-2291a")

        self.assertEqual(
            xs.relativize_work_path(
                r"E:\ProjectMyNew\cf-2291a\.xingyu-worktrees\cf-2291a-v1-solver-codex\src\sol.cpp", wd, root
            ),
            "src/sol.cpp",
        )
        self.assertEqual(
            xs.relativize_work_path("/mnt/e/ProjectMyNew/cf-2291a/tools/bench.py", wd, root),
            "tools/bench.py",
        )
        ext = xs.relativize_work_path(r"C:\Users\Administrator\.xingyu\secret\note.md", wd, root)
        self.assertEqual(ext, "secret/note.md")
        self.assertNotIn("C:", ext)

        sanitized_cmd = xs.sanitize_command_for_display(
            "g++ -O3 /mnt/e/ProjectMyNew/cf-2291a/src/sol.cpp -o build/sol", wd, root
        )
        self.assertEqual(sanitized_cmd, "g++ -O3 ./src/sol.cpp -o build/sol")

    def test_agy_codex_grok_stream_parsing_and_nested_result(self) -> None:
        wd = Path(r"E:\ProjectMyNew\cf-2291a")

        # 1. AGY stream-json
        st_agy = xs.LiveStreamState(room="cf-2291a", session="s1", agent="agy")
        agy_lines = [
            json.dumps({"event": "init", "conversation_id": "conv-123"}),
            json.dumps({
                "event": "step_update",
                "step_update": {
                    "step_type": "tool",
                    "state": "ACTIVE",
                    "tool_name": "run_command",
                    "tool_info": {"parameters": {"CommandLine": "uv run python tools/bench.py"}},
                },
            }),
            json.dumps({
                "event": "step_update",
                "step_update": {
                    "step_type": "tool",
                    "state": "ACTIVE",
                    "tool_name": "edit_file",
                    "tool_info": {"parameters": {"Path": r"E:\ProjectMyNew\cf-2291a\src\sol.cpp"}},
                },
            }),
            json.dumps({
                "event": "step_update",
                "step_update": {
                    "step_type": "agent_response",
                    "text_delta": "Improved neighborhood search。",
                },
            }),
            json.dumps({
                "event": "result",
                "result": {
                    "conversation_id": "conv-123",
                    "status": "SUCCESS",
                    "response": "Improved neighborhood search and score.",
                },
            }),
        ]
        for ln in agy_lines:
            xs.ingest_cli_stream_line("agy", ln, st_agy, wd, wd)
        snap_agy = st_agy.to_dict()
        self.assertEqual(st_agy.native_session_id, "conv-123")
        self.assertEqual(snap_agy["commands_run"], 1)
        self.assertEqual(snap_agy["files_touched"], ["src/sol.cpp"])
        self.assertIn("Improved neighborhood search", snap_agy["output_tail"])

        # Nested AGY result extraction & denied_actions error extraction
        raw_agy = "\n".join(agy_lines)
        txt, sid = xr.parse_cli_json_output(raw_agy)
        self.assertEqual(sid, "conv-123")
        self.assertEqual(txt, "Improved neighborhood search and score.")
        self.assertEqual(xr.extract_cli_json_error(raw_agy), "")

        denied_nested = json.dumps({
            "event": "result",
            "result": {
                "conversation_id": "c-err",
                "status": "SUCCESS",
                "response": "",
                "denied_actions": [{"action": "mcp", "display_name": "McpTool"}],
            },
        })
        self.assertIn("McpTool", xr.extract_cli_json_error(denied_nested))

        # 2. Codex exec --json
        st_cdx = xs.LiveStreamState(room="cf-2291a", session="s1", agent="codex")
        cdx_lines = [
            json.dumps({"type": "thread.started", "thread_id": "th-999"}),
            json.dumps({"type": "turn.started"}),
            json.dumps({"type": "item.completed", "item": {"type": "reasoning", "text": "Need to tighten DAG windows first"}}),
            json.dumps({"type": "item.started", "item": {"type": "command_execution", "command": "g++ -O3 src/sol.cpp -o build/sol"}}),
            json.dumps({"type": "item.completed", "item": {"type": "file_change", "changes": [{"path": r"E:\ProjectMyNew\cf-2291a\src\sol.cpp", "kind": "update"}]}}),
            json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "Compiled cleanly"}}),
        ]
        for ln in cdx_lines:
            xs.ingest_cli_stream_line("codex", ln, st_cdx, wd, wd)
        snap_cdx = st_cdx.to_dict()
        self.assertEqual(snap_cdx["commands_run"], 1)
        self.assertEqual(snap_cdx["files_touched"], ["src/sol.cpp"])
        self.assertIn("tighten DAG windows", snap_cdx["thought_tail"])
        self.assertEqual(snap_cdx["output_tail"], "Compiled cleanly")

        # 3. Grok / Claude stream-json + is_error
        st_grk = xs.LiveStreamState(room="cf-2291a", session="s1", agent="grok")
        grk_lines = [
            json.dumps({"type": "stream_event", "event": {"delta": {"type": "thinking_delta", "thinking": "Checking edge penalty"}}}),
            json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "write_file", "input": {"path": r"E:\ProjectMyNew\cf-2291a\tools\gen.py"}}]}}),
            json.dumps({"type": "stream_event", "event": {"delta": {"type": "text_delta", "text": "Done"}}}),
        ]
        for ln in grk_lines:
            xs.ingest_cli_stream_line("grok", ln, st_grk, wd, wd)
        self.assertEqual(st_grk.files_touched, ["tools/gen.py"])
        self.assertIn("Checking edge penalty", st_grk.thought_buf)
        self.assertEqual(xr.extract_cli_json_error('{"type":"result","is_error":true,"result":"rate limited"}'), "rate limited")

    def test_real_subprocess_streaming_and_cloud_404_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            snap_dir = Path(td) / "live"
            events: list[dict] = []

            script = (
                "import json, time, sys\n"
                "print(json.dumps({'event': 'init', 'conversation_id': 'c1'}), flush=True)\n"
                "time.sleep(0.18)\n"
                "print(json.dumps({'event': 'step_update', 'step_update': {'step_type': 'tool', 'state': 'ACTIVE', 'tool_name': 'run_command', 'tool_info': {'parameters': {'CommandLine': 'pytest -q'}}}}), flush=True)\n"
                "time.sleep(0.18)\n"
                "print(json.dumps({'event': 'result', 'result': {'conversation_id': 'c1', 'status': 'SUCCESS', 'response': 'ALL_OK'}}), flush=True)\n"
            )
            proc = subprocess.Popen(
                [sys.executable, "-c", script],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            out, err = xs.run_streaming_subprocess(
                proc,
                agent="agy",
                room="demo",
                session_name="s1",
                emit_terminal=False,
                snapshots_dir=snap_dir,
                on_progress=lambda s: events.append(s),
            )
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(err, "")
            self.assertGreaterEqual(len(events), 3)
            self.assertTrue(any(e["phase"] == "command" and "pytest -q" in e["current_action"] for e in events))
            self.assertEqual(events[-1]["phase"], "done")
            # Remove completed local snapshots.
            self.assertEqual(xs.load_active_local_snapshots("demo", base_dir=snap_dir), [])

            txt, sid = xr.parse_cli_json_output(out)
            self.assertEqual((txt, sid), ("ALL_OK", "c1"))

            # Check heartbeat fallback on 404 and offline status at exit.
            posted_calls: list[tuple[str, dict]] = []

            def fake_post(endpoint: str, pat: str, payload: dict) -> int:
                posted_calls.append((endpoint, payload))
                if endpoint.endswith("/war-room/stream"):
                    return 404
                return 200

            pub = xs.CloudStreamPublisher(
                "https://zhangwansen.click/mcp",
                "xy_pat_test",
                room="cf-2291a",
                node_id="work-pc",
                min_interval_sec=0.0,
                http_post_fn=fake_post,
            )
            pub.publish({
                "room": "cf-2291a",
                "session": "v1",
                "agent": "codex",
                "phase": "command",
                "current_action": "$ g++ -O3 src/sol.cpp",
                "elapsed_s": 2.0,
                "updated_at": "2026-12-18T00:00:00Z",
            })
            time.sleep(0.08)
            pub.close({
                "room": "cf-2291a",
                "session": "v1",
                "agent": "codex",
                "phase": "done",
                "current_action": "done",
                "elapsed_s": 5.0,
                "updated_at": "2026-12-18T00:00:03Z",
            })
            self.assertTrue(any(ep.endswith("/war-room/stream") for ep, _ in posted_calls))
            hb_calls = [(ep, pl) for ep, pl in posted_calls if ep.endswith("/rooms/heartbeat")]
            self.assertGreaterEqual(len(hb_calls), 2)
            self.assertEqual(hb_calls[0][1]["node_id"], "~stream:work-pc")
            self.assertEqual(hb_calls[0][1]["agents"], [])
            self.assertEqual(hb_calls[0][1]["status"], "online")
            self.assertEqual(hb_calls[-1][1]["status"], "offline")

    def test_event_driven_activity_extends_idle_and_post_result_early_return(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            snap_dir = Path(td) / "live"

            # Continuous output refreshes the idle deadline.
            active_script = (
                "import json, time\n"
                "for i in range(5):\n"
                "    print(json.dumps({'event':'step_update','step_update':{'step_type':'tool','state':'ACTIVE','tool_name':'run_command','tool_info':{'parameters':{'CommandLine':f'step-{i}'}}}}), flush=True)\n"
                "    time.sleep(0.18)\n"
                "print(json.dumps({'event':'result','result':{'status':'SUCCESS','response':'EXTENDED_OK'}}), flush=True)\n"
            )
            p1 = subprocess.Popen(
                [sys.executable, "-c", active_script],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            out1, _ = xs.run_streaming_subprocess(
                p1,
                agent="agy",
                room="demo",
                session_name="active",
                idle_timeout_sec=0.55,
                hard_timeout_sec=4.0,
                emit_terminal=False,
                snapshots_dir=snap_dir,
            )
            self.assertEqual(xr.parse_cli_json_output(out1)[0], "EXTENDED_OK")

            # A stalled task preserves its last snapshot.
            stuck_script = (
                "import json, time\n"
                "print(json.dumps({'event':'step_update','step_update':{'step_type':'tool','state':'ACTIVE','tool_name':'run_command','tool_info':{'parameters':{'CommandLine':'hang-cmd'}}}}), flush=True)\n"
                "time.sleep(10)\n"
            )
            p2 = subprocess.Popen(
                [sys.executable, "-c", stuck_script],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            try:
                with self.assertRaises(xs.StreamTimeoutError) as ctx:
                    xs.run_streaming_subprocess(
                        p2,
                        agent="agy",
                        room="demo",
                        session_name="stuck",
                        idle_timeout_sec=0.45,
                        hard_timeout_sec=4.0,
                        emit_terminal=False,
                        snapshots_dir=snap_dir,
                    )
                self.assertEqual(ctx.exception.reason, "idle_timeout")
                self.assertIn("hang-cmd", ctx.exception.partial_stdout)
                self.assertIn("hang-cmd", ctx.exception.snapshot.get("last_action", ""))
            finally:
                p2.kill()
                p2.wait(timeout=2)

            # A final result starts the exit grace period.
            lingering_script = (
                "import json, time\n"
                "print(json.dumps({'type':'result','is_error':False,'result':'EARLY_DONE_OK'}), flush=True)\n"
                "time.sleep(20)\n"
            )
            p3 = subprocess.Popen(
                [sys.executable, "-c", lingering_script],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            t0 = time.monotonic()
            out3, _ = xs.run_streaming_subprocess(
                p3,
                agent="grok",
                room="demo",
                session_name="early",
                idle_timeout_sec=5.0,
                hard_timeout_sec=10.0,
                post_result_grace_sec=0.30,
                emit_terminal=False,
                snapshots_dir=snap_dir,
            )
            elapsed = time.monotonic() - t0
            self.assertLess(elapsed, 3.0)
            self.assertTrue(xs.has_clean_terminal_result(out3))
            self.assertEqual(xr.parse_cli_json_output(out3)[0], "EARLY_DONE_OK")

    def test_zero_timeout_waits_for_completion_or_abort_event_only(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as td:
            snap_dir = Path(td) / "live"

            # With no timeout, wait for normal exit.
            silent_then_done = (
                "import json, time\n"
                "time.sleep(0.45)\n"
                "print(json.dumps({'type':'result','is_error':False,'result':'ZERO_TIMEOUT_DONE'}), flush=True)\n"
            )
            p1 = subprocess.Popen(
                [sys.executable, "-c", silent_then_done],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            out1, _ = xs.run_streaming_subprocess(
                p1,
                agent="grok",
                room="demo",
                session_name="no-timeout",
                timeout_sec=0,
                emit_terminal=False,
                snapshots_dir=snap_dir,
            )
            self.assertEqual(xr.parse_cli_json_output(out1)[0], "ZERO_TIMEOUT_DONE")

            # An abort signal interrupts the wait.
            aborted = threading.Event()
            threading.Timer(0.15, aborted.set).start()
            p2 = subprocess.Popen(
                [sys.executable, "-c", "import time; time.sleep(15)"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
            t0 = time.monotonic()
            xs.run_streaming_subprocess(
                p2,
                agent="grok",
                room="demo",
                session_name="abort-ev",
                timeout_sec=0,
                abort_check_fn=aborted.is_set,
                emit_terminal=False,
                snapshots_dir=snap_dir,
            )
            self.assertLess(time.monotonic() - t0, 3.5)

        # Grok partial output must not introduce a timeout.
        with mock.patch.object(xr, "resolve_agent_argv0", side_effect=lambda a: [a]):
            grok_cmd = xr.build_official_cli_cmd("grok", "solve", None, "grok-4.7@high", 0, True)
            self.assertIn("--output-format", grok_cmd)
            self.assertIn("streaming-messages-json", grok_cmd)
            self.assertIn("--include-partial-messages", grok_cmd)

            agy_cmd = xr.build_official_cli_cmd("agy", "solve", None, "gemini-pro-orchestrator@high", 0, True)
            self.assertNotIn("--print-timeout", agy_cmd)


if __name__ == "__main__":
    unittest.main()
