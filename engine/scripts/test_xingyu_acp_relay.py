import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import xingyu_acp as acp
import xingyu_relay as relay


FAKE_ACP_SERVER = r"""
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    mid = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "acp-new-1"}})
    elif method == "session/load":
        send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": msg["params"]["sessionId"]}})
    elif method == "session/prompt":
        sid = msg["params"]["sessionId"]
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Hello "}}}})
        send({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "session/request_permission",
            "params": {
                "sessionId": sid,
                "toolCall": {"title": "Edit app.ts"},
                "options": [
                    {"optionId": "allow_once", "name": "\u5141\u8bb8\u4e00\u6b21", "kind": "allow_once"},
                    {"optionId": "reject_once", "name": "\u62d2\u7edd", "kind": "reject_once"},
                ],
            },
        })
        reply = json.loads(sys.stdin.readline())
        choice = ((reply.get("result") or {}).get("outcome") or {}).get("optionId", "none")
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"from {sid} ({choice})"}}}})
        send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
"""


class TestACPRelayIntegration(unittest.TestCase):
    def test_extract_acp_text_prefers_updates_and_falls_back_to_result(self):
        updates = [
            {"update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "ignored"}}},
            {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "part1-"}}},
            {"update": {"sessionUpdate": "agent_message_chunk", "content": [{"type": "text", "text": "part2"}]}},
        ]
        self.assertEqual(acp.extract_acp_text(updates, {"text": "fallback"}), "part1-part2")
        self.assertEqual(acp.extract_acp_text([], {"text": "fallback"}), "fallback")

    def test_probe_and_invoke_acp_agent_end_to_end(self):
        self._exercise("stdlib")

    def test_sdk_uses_same_gate_and_resume_contract(self):
        if acp.client_class() is acp.ACPClient:
            self.skipTest("install xingyu-cli[acp] for SDK integration")
        self._exercise("sdk")

    def test_protocol_and_native_commands(self):
        self.assertEqual(relay.agent_protocol({"transport": "ACP"}), "acp")
        self.assertEqual(relay.agent_protocol({}), "cli")
        with mock.patch.object(relay.shutil, "which", return_value="cli"):
            for name in relay.OFFICIAL_AGENTS:
                with self.subTest(agent=name):
                    self.assertTrue(relay.build_official_cli_cmd(name, "hello", None, "", 60, True))
        spec = dict(cmd=["demo", "{prompt}"], resume_args=["{session_id}"],
                    model_args=["{model}"], effort_args=["{effort}"], safe_args=["safe"], auto_args=["auto"])
        values = dict(prompt="hello world", session_id="sid", model="m", effort="high")
        self.assertEqual(relay.adapter_command(spec, values, safe=True, auto=True, resume=True),
                         ["demo", "hello world", "m", "high", "sid", "safe"])

    def test_isolate_sessions_and_filter_stream(self):
        handler = mock.Mock()
        client = acp.ACPClient(["demo"], permission_handler=handler)
        client._prompt_session = "active"
        self.assertEqual(client._permission({"sessionId": "other"})["outcome"]["outcome"], "cancelled")
        handler.assert_not_called()
        for sid, kind in [("other", "agent_message_chunk"), ("active", "agent_thought_chunk"),
                          ("active", "agent_message_chunk")]:
            client._update({"sessionId": sid, "update": {"sessionUpdate": kind, "text": " word "}})
        self.assertEqual(acp.extract_acp_text(client.updates, strip=False), " word ")
        opts = [{"optionId": "a", "kind": "allow_once"}]
        for answer in ("\u4e0d\u5141\u8bb8", "\u4e0d\u540c\u610f", "do not allow", "disapprove"):
            self.assertIsNone(acp._match_permission_option(opts, answer))

    def _exercise(self, backend):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            srv_py = root / "fake_acp.py"
            srv_py.write_text(FAKE_ACP_SERVER, encoding="utf-8")
            agents_cfg = {
                "demo-acp": {
                    "protocol": "acp",
                    "acp_backend": backend,
                    "cmd": [sys.executable, str(srv_py)],
                    "probe_bin": sys.executable,
                }
            }
            gate_calls = []

            def fake_gate(url, pat, conv_id, task_id, question, options=None, timeout_sec=300, poll_interval=2.0):
                gate_calls.append((conv_id, task_id, question))
                return {"ok": True, "gate_id": "g-1", "status": "resolved", "resolution": "\u5141\u8bb8\u4e00\u6b21"}

            with mock.patch.object(relay, "load_custom_agents", return_value=agents_cfg), \
                 mock.patch.object(relay.xy_sess, "save_session_entry"):
                self.assertTrue(relay.is_acp_agent("demo-acp"))
                ok, reason = relay.probe_agent("demo-acp")
                self.assertTrue(ok)
                self.assertEqual(reason, "ready (acp adapter)")

                res = relay.invoke_acp_agent(
                    url="https://mcp.zhangwansen.click/mcp",
                    pat="test-pat",
                    agent="demo-acp",
                    custom_spec=agents_cfg["demo-acp"],
                    room="xingyu",
                    session_name="s1",
                    display_model="(default)",
                    clean_model="",
                    clean_effort="",
                    prompt="say hi",
                    cwd=root,
                    repo_root=root,
                    prev_sid="acp-prev-9",
                    unified_title="test",
                    session_resolution="registry",
                    task_id="task-7",
                    conversation_id="conv-9",
                    timeout_sec=30,
                    approval_fn=fake_gate,
                )

            self.assertTrue(res["ok"], res)
            self.assertEqual(res["protocol"], "acp")
            self.assertEqual(res["session_id"], "acp-prev-9")
            self.assertEqual(res["text"], "Hello from acp-prev-9 (allow_once)")
            self.assertEqual(len(gate_calls), 1)
            self.assertEqual(gate_calls[0][0], "conv-9")
            self.assertEqual(gate_calls[0][1], "task-7")


if __name__ == "__main__":
    unittest.main()
