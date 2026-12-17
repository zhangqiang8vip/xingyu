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
                    "text_delta": "已优化邻域搜索。",
                },
            }),
            json.dumps({
                "event": "result",
                "result": {
                    "conversation_id": "conv-123",
                    "status": "SUCCESS",
                    "response": "已优化邻域搜索，总分提升。",
                },
            }),
        ]
        for ln in agy_lines:
            xs.ingest_cli_stream_line("agy", ln, st_agy, wd, wd)
        snap_agy = st_agy.to_dict()
        self.assertEqual(st_agy.native_session_id, "conv-123")
        self.assertEqual(snap_agy["commands_run"], 1)
        self.assertEqual(snap_agy["files_touched"], ["src/sol.cpp"])
        self.assertIn("已优化邻域搜索", snap_agy["output_tail"])

        # Nested AGY result extraction & denied_actions error extraction
        raw_agy = "\n".join(agy_lines)
        txt, sid = xr.parse_cli_json_output(raw_agy)
        self.assertEqual(sid, "conv-123")
        self.assertEqual(txt, "已优化邻域搜索，总分提升。")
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
            # 任务完成后本地快照文件应被自动清除，不留垃圾
            self.assertEqual(xs.load_active_local_snapshots("demo", base_dir=snap_dir), [])

            txt, sid = xr.parse_cli_json_output(out)
            self.assertEqual((txt, sid), ("ALL_OK", "c1"))

            # 测试 CloudStreamPublisher 404 自动降级 ~stream: 心跳载体与退出 offline 清理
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
                node_id="公司电脑",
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
            self.assertEqual(hb_calls[0][1]["node_id"], "~stream:公司电脑")
            self.assertEqual(hb_calls[0][1]["agents"], [])
            self.assertEqual(hb_calls[0][1]["status"], "online")
            self.assertEqual(hb_calls[-1][1]["status"], "offline")


if __name__ == "__main__":
    unittest.main()
