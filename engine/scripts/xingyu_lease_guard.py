#!/usr/bin/env python3
"""
XINGYU Hard PreToolUse Lease Guard (xingyu_lease_guard.py)

Eliminates LLM "lease amnesia" in long contexts by hard-blocking file-mutating tool calls
(Write / Edit / MultiEdit / NotebookEdit) when another agent holds an active XINGYU War Room
lease on the target file.

Protocol (Claude Code / MCP Client PreToolUse Hook):
  - Reads JSON from stdin: {"tool_name": "Edit", "tool_input": {"file_path": "..."}}
  - Exit 0: ALLOW (read-only tool, or lease acquired/renewed for XINGYU_AGENT)
  - Exit 2: HARD BLOCK (another agent holds an unexpired lease; stderr message is fed back to the LLM)

Required environment variables:
  XINGYU_PAT        Personal Access Token
  XINGYU_ROOM       Logical War Room / project name (e.g. "xingyu")
  XINGYU_AGENT      Current agent handle (e.g. "claude", "codex", "cursor")
Optional:
  XINGYU_MCP_URL    Default: https://zhangwansen.click/mcp
  XINGYU_REPO_ROOT  Repo root for normalizing relative resource_key (default: cwd)
  XINGYU_LEASE_TTL  Lease TTL in minutes (default: 10)
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

MUTATING_TOOLS = {"write", "edit", "multiedit", "notebookedit", "write_file", "edit_file", "replace_file_content"}
DEFAULT_MCP_URL = "https://zhangwansen.click/mcp"


def extract_file_path(tool_input: dict) -> str:
    for k in ("file_path", "path", "target_file", "TargetFile", "Path", "notebook_path"):
        v = tool_input.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return ""


def normalize_resource_key(file_path: str, repo_root: str) -> str:
    p = Path(file_path)
    try:
        rel = p.resolve().relative_to(Path(repo_root).resolve())
        norm = rel.as_posix()
    except Exception:
        norm = file_path.replace("\\", "/")
    return f"file:{norm}"


def acquire_lease(url: str, pat: str, room: str, resource_key: str, agent: str, ttl_minutes: int) -> tuple[bool, str]:
    payload = {
        "jsonrpc": "2.0",
        "id": int(time.time() * 1000) % 1_000_000,
        "method": "tools/call",
        "params": {
            "name": "room_lease",
            "arguments": {
                "room": room,
                "resource_key": resource_key,
                "agent_name": agent,
                "action": "acquire",
                "ttl_minutes": ttl_minutes,
                "note": "auto-acquired by PreToolUse hard lease guard",
            },
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {pat}",
            "Content-Type": "application/json",
            "User-Agent": "XingyuLeaseGuard/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=6) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    if "error" in data:
        return False, str(data["error"].get("message") or data["error"])
    return True, "leased"


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        return 0
    try:
        event = json.loads(raw)
    except json.JSONDecodeError:
        return 0

    tool_name = str(event.get("tool_name") or event.get("tool") or "").strip().lower()
    if tool_name not in MUTATING_TOOLS:
        return 0

    tool_input = event.get("tool_input") or event.get("input") or {}
    if not isinstance(tool_input, dict):
        return 0
    file_path = extract_file_path(tool_input)
    if not file_path:
        return 0

    pat = os.environ.get("XINGYU_PAT", "").strip()
    room = os.environ.get("XINGYU_ROOM", "").strip()
    agent = os.environ.get("XINGYU_AGENT", "").strip()
    if not pat or not room or not agent:
        return 0  # Guard not configured in this shell

    url = os.environ.get("XINGYU_MCP_URL", DEFAULT_MCP_URL).strip()
    repo_root = os.environ.get("XINGYU_REPO_ROOT", os.getcwd()).strip()
    ttl = int(os.environ.get("XINGYU_LEASE_TTL", "10") or "10")
    rkey = normalize_resource_key(file_path, repo_root)

    try:
        ok, msg = acquire_lease(url, pat, room, rkey, agent, ttl)
    except Exception as exc:
        # Network blip: fail-closed unless XINGYU_LEASE_FAIL_OPEN=1
        if os.environ.get("XINGYU_LEASE_FAIL_OPEN") == "1":
            return 0
        sys.stderr.write(f"[XINGYU Lease Guard] BLOCKED ({rkey}): unable to verify lease ({exc})\n")
        return 2

    if not ok:
        sys.stderr.write(
            f"[XINGYU Lease Guard] HARD BLOCKED edit to {rkey}: {msg}. "
            f"Coordinate via room_read/room_post or wait until the lease expires/releases.\n"
        )
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
