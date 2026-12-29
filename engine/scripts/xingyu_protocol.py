"""Common MCP tool calls and SSE framing for the synchronous Relay and hooks."""
from __future__ import annotations

import json
import secrets
import urllib.request
from functools import lru_cache


@lru_cache(maxsize=1)
def _types():
    # Lazy loading keeps ordinary CLI startup and offline installs lightweight.
    try:
        from mcp import types
    except ImportError:
        return None
    return types


def events(lines):
    """Yield (event, data, id) from an iterable of HTTP response lines."""
    try:
        import httpx
        from httpx_sse import EventSource
    except ImportError:
        yield from _stdlib_events(lines)
        return

    class Stream(httpx.SyncByteStream):
        def __iter__(self):
            yield from lines

    response = httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=Stream())
    try:
        for item in EventSource(response).iter_sse():
            yield item.event, item.data, item.id
    finally:
        response.close()


def _stdlib_events(lines):
    name, data, event_id = "", [], ""
    for raw in lines:
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if not line:
            if data or name:
                yield name or "message", "\n".join(data), event_id
            name, data = "", []
            continue
        key, _, value = line.partition(":")
        value = value.removeprefix(" ")
        if key == "data":
            data.append(value)
        elif key == "event":
            name = value
        elif key == "id" and "\x00" not in value:
            event_id = value


def tool_request(name, arguments):
    params = {"name": name, "arguments": arguments}
    message = {"jsonrpc": "2.0", "id": secrets.randbits(48), "method": "tools/call", "params": params}
    sdk = _types()
    if sdk:
        sdk.CallToolRequest.model_validate({"params": params})
        return sdk.JSONRPCRequest.model_validate(message).model_dump(exclude_none=True)
    return message


class ToolError(RuntimeError):
    """A server or tool failure, distinct from a transport failure."""


def tool_result(message):
    if "error" in message:
        raise ToolError(f"MCP error: {message['error']}")
    result = message["result"]
    sdk = _types()
    if sdk:
        # Keep raw extension fields and explicit nulls in the application payload.
        sdk.CallToolResult.model_validate(result)
    text = next((block["text"] for block in result.get("content", [])
                 if isinstance(block.get("text"), str)), None)
    if result.get("isError"):
        raise ToolError(text or "MCP tool failed")
    if isinstance(result.get("structuredContent"), dict):
        return result["structuredContent"]
    return json.loads(text if text is not None else "{}")


def call(url, pat, request, *, ua, timeout=20, traceparent=None):
    headers = {"Authorization": f"Bearer {pat}", "User-Agent": ua,
               "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if traceparent:
        headers["traceparent"] = traceparent
    req = urllib.request.Request(url, data=json.dumps(request).encode(), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as response:
        mime = response.headers.get("Content-Type", "").partition(";")[0].strip().lower()
        if mime == "text/event-stream":
            for _, data, _ in events(response):
                if not data:
                    continue
                message = json.loads(data)
                if message.get("id") == request["id"] and "method" not in message:
                    return tool_result(message)
            raise ToolError("MCP stream closed without a matching response")
        message = json.load(response)
        if message.get("id") != request["id"]:
            raise ToolError("Mismatched MCP response id")
        return tool_result(message)

