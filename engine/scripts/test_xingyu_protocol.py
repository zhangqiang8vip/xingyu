import io
import json
import unittest
from unittest.mock import patch

import xingyu_protocol as protocol
import xingyu_lease_guard as guard
import xingyu_relay as relay


class ProtocolTests(unittest.TestCase):
    def call(self, raw, mime="application/json"):
        stream = io.BytesIO(raw)
        stream.headers = {"Content-Type": mime}
        request = protocol.tool_request("room_read", {"room": "demo"})
        request["id"] = 17
        with patch("urllib.request.urlopen", return_value=stream) as send:
            result = protocol.call("http://localhost/mcp", "local", request, ua="test")
        self.assertEqual(json.loads(send.call_args.args[0].data), request)
        return result

    def test_structured_and_text_content(self):
        self.assertEqual(self.call(b'{"id":17,"result":{"structuredContent":{"ok":true},"content":[]}}'),
                         {"ok": True})
        self.assertEqual(self.call(b'{"id":17,"result":{"content":[{"type":"text","text":"[1,2]"}]}}'),
                         [1, 2])
        with self.assertRaisesRegex(protocol.ToolError, "Mismatched"):
            self.call(b'{"id":18,"result":{}}')

    def test_stream_skips_notifications_and_unrelated_messages(self):
        data = (b': heartbeat\r\n\r\ndata: {"method":"notifications/progress"}\n\n'
                b'data: {"id":2,"error":{}}\n\nevent: message\nid: 7\n'
                b'data: {"id":17,\ndata: "result":{"content":[{"type":"text","text":"42"}]}}\n\n')
        self.assertEqual(self.call(data, "text/event-stream; charset=utf-8"), 42)
        for decoder in (protocol.events, protocol._stdlib_events):
            self.assertEqual(list(decoder(io.BytesIO(data)))[-1][2], "7")

    def test_tool_failure_does_not_grant_lease(self):
        with self.assertRaisesRegex(protocol.ToolError, "denied"):
            self.call(b'{"id":17,"result":{"isError":true,"content":[{"type":"text","text":"denied"}]}}')
        with patch.object(protocol, "call", side_effect=protocol.ToolError("denied")):
            self.assertEqual(guard.acquire_lease("url", "pat", "room", "key", "cli", 10),
                             (False, "denied"))

        for result in ({}, {"leased": False}, {"leased": True}):
            with patch.object(protocol, "call", return_value=result):
                ok, _ = guard.acquire_lease("url", "pat", "room", "key", "cli", 10)
                self.assertEqual(ok, result.get("leased", False))

    def test_retry_preserves_request_and_avoids_duplicate_posts(self):
        with patch.object(protocol, "call", side_effect=TimeoutError()) as call:
            with self.assertRaises(TimeoutError):
                relay.mcp_call("url", "pat", "room_post", {"body": "hello"})
            call.assert_called_once()
        with patch.object(protocol, "call", side_effect=[TimeoutError(), {"ok": True}]) as call, \
                patch.object(relay.time, "sleep"):
            result = relay.mcp_call("url", "pat", "room_post", {"client_msg_id": "test"})
            self.assertTrue(result["ok"])
            self.assertEqual(call.call_args_list[0].args, call.call_args_list[1].args)

