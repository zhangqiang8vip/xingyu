#!/usr/bin/env python3
"""Unit tests for real-time Agent runtime state collection and heartbeat propagation."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_relay as xr  # noqa: E402
import xingyu_rewind as xy_rewind  # noqa: E402


class _FakeProc:
    def __init__(self, rc: int | None) -> None:
        self._rc = rc

    def poll(self) -> int | None:
        return self._rc


class _FakeHTTPResponse:
    def __init__(self, body: bytes = b"{}") -> None:
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _FakeHTTPResponse:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        return None


class TestXingyuStatus(unittest.TestCase):
    def test_list_active_procs_filters_exited_processes(self) -> None:
        t_live = "task-live-001"
        t_done = "task-done-002"
        try:
            xy_rewind.register_active_proc(
                t_live,
                room="cf-2291a",
                session="s1",
                agent="Codex",
                proc=_FakeProc(None),  # type: ignore[arg-type]
            )
            xy_rewind.register_active_proc(
                t_done,
                room="cf-2291a",
                session="s2",
                agent="Grok",
                proc=_FakeProc(0),  # type: ignore[arg-type]
            )
            active = xy_rewind.list_active_procs()
            ids = {item["task_id"] for item in active}
            self.assertIn(t_live, ids)
            self.assertNotIn(t_done, ids)
            live_entry = next(item for item in active if item["task_id"] == t_live)
            self.assertEqual(live_entry["agent"], "codex")
            self.assertEqual(live_entry["room"], "cf-2291a")
        finally:
            xy_rewind.unregister_active_proc(t_live)
            xy_rewind.unregister_active_proc(t_done)

    def test_collect_agent_states_runtime_and_english_reasons(self) -> None:
        probe_cache = {
            "codex": (True, "ready"),
            "claude": (False, "installed but not signed in (~/.claude)"),
            "claude-us": (False, "installed but mirror-ui offline"),
        }
        active_items = [
            {"task_id": "t1", "room": "cf-2291a", "session": "main", "agent": "codex"},
            {"task_id": "t2", "room": "xingyu", "session": "s2", "agent": "codex"},
            # Even if probe was marked False before task started, a live proc keeps health ready
            {"task_id": "t3", "room": "cf-2291a", "session": "s3", "agent": "claude-us"},
        ]
        with mock.patch.object(xy_rewind, "list_active_procs", return_value=active_items), mock.patch.object(
            xr, "get_qa_only_agents", return_value={"claude", "claude-us"}
        ):
            states = xr.collect_agent_states(
                ["codex", "claude", "claude-us", "grok"],
                probe_cache,
                checked_at="2026-12-18T00:00:00Z",
            )

        self.assertEqual(states["codex"]["health"], "ready")
        self.assertTrue(states["codex"]["busy"])
        self.assertEqual(states["codex"]["active_tasks"], 2)
        self.assertEqual(states["codex"]["active_rooms"], ["cf-2291a", "xingyu"])
        self.assertEqual(states["codex"]["mode"], "full")

        self.assertEqual(states["claude"]["health"], "degraded")
        self.assertFalse(states["claude"]["busy"])
        self.assertEqual(states["claude"]["mode"], "qa_only")
        self.assertFalse(xr.contains_chinese_text(states["claude"]["reason"]))

        self.assertEqual(states["claude-us"]["health"], "ready")
        self.assertTrue(states["claude-us"]["busy"])
        self.assertEqual(states["claude-us"]["mode"], "qa_only")

        self.assertEqual(states["grok"]["health"], "ready")
        self.assertEqual(states["grok"]["active_tasks"], 0)
        self.assertEqual(states["grok"]["checked_at"], "2026-12-18T00:00:00Z")

    def test_refresh_probe_cache_skips_busy_and_recovers(self) -> None:
        probe_cache = {
            "codex": (True, "ready"),
            "grok": (False, "old error"),
        }
        probed_calls: list[str] = []

        def _fake_probe(agent: str) -> tuple[bool, str]:
            probed_calls.append(agent)
            return True, "ready (recovered)"

        active_items = [{"task_id": "t1", "room": "cf-2291a", "session": "main", "agent": "codex"}]
        with mock.patch.object(xy_rewind, "list_active_procs", return_value=active_items), mock.patch.object(
            xr, "probe_agent", side_effect=_fake_probe
        ):
            xr.refresh_probe_cache(["codex", "grok"], probe_cache, skip_probe=False)

        self.assertEqual(probed_calls, ["grok"])
        self.assertEqual(probe_cache["codex"], (True, "ready"))
        self.assertEqual(probe_cache["grok"], (True, "ready (recovered)"))

    def test_send_heartbeat_embeds_agent_states_without_mutating_rooms_meta(self) -> None:
        captured: dict[str, object] = {}

        def _fake_urlopen(req, timeout=10):
            captured["url"] = req.full_url
            captured["payload"] = json.loads(req.data.decode("utf-8"))
            return _FakeHTTPResponse()

        original_meta = {"cf-2291a": {"branch": "main"}}
        states = {
            "codex": {
                "health": "ready",
                "busy": False,
                "active_tasks": 0,
                "active_rooms": [],
                "mode": "full",
                "reason": "ready",
                "checked_at": "2026-12-18T00:00:00Z",
            }
        }
        with mock.patch.object(xr.urllib.request, "urlopen", side_effect=_fake_urlopen):
            xr.send_heartbeat(
                "https://zhangwansen.click/mcp",
                "pat-test",
                "work-pc",
                ["cf-2291a"],
                original_meta,
                ["codex"],
                True,
                False,
                "online",
                agent_states=states,
            )

        self.assertNotIn(xr.AGENT_STATES_META_KEY, original_meta)
        payload = captured["payload"]
        assert isinstance(payload, dict)
        self.assertEqual(payload["agent_states"], states)
        self.assertEqual(payload["rooms_meta"][xr.AGENT_STATES_META_KEY], states)
        self.assertEqual(payload["rooms_meta"]["cf-2291a"], {"branch": "main"})


if __name__ == "__main__":
    unittest.main()
