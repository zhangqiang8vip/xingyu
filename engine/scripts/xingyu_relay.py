#!/usr/bin/env python3
"""
XINGYU Active CLI Relay Daemon v2 (xingyu_relay.py)

Connects cloud XINGYU MCP War Rooms (https://zhangwansen.click/mcp) with your local
official native AI CLIs (agy, claude, codex, gemini, grok) via D:\\dev\\tools\\src\\agent-dispatch\\dispatch.py:

Features:
  1. Logical Project Registry (--projects JSON or --map room=path): cloud never sees local paths.
  2. Git Worktree Parallel Isolation (--worktree): each agent runs in its own isolated git worktree
     and branch (agent/<room>/<agent>) so claude, codex, gemini, agy, grok never overwrite each other.
  3. Native Session Continuity: reuses official CLI session/resume IDs per (room, agent) via dispatch.py --table.
  4. Compact War Room Cards + Local Full Logs: writes full transcripts to .xingyu-relay-logs/ and posts
     compact summaries back to XINGYU War Room to prevent context bloat.

Example:
  python engine/scripts/xingyu_relay.py ^
    --pat <XINGYU_PAT> ^
    --map xingyu=D:\\ai\\xingyu ^
    --agents claude,codex,agy,grok,gemini ^
    --worktree --safe
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

DEFAULT_MCP_URL = "https://zhangwansen.click/mcp"
DEFAULT_DISPATCH = Path(r"D:\dev\tools\src\agent-dispatch\dispatch.py")
NODE_CONFIG_PATH = Path.home() / ".xingyu" / "relay-node.json"
UA = "XingyuRelay/2.3"


def resolve_node_id(explicit: str) -> str:
    """Require an explicit human-readable computer name (e.g. '家里台式机' / '公司笔记本') and remember it locally."""
    name = explicit.strip()
    if name:
        NODE_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        NODE_CONFIG_PATH.write_text(json.dumps({"node_id": name}, ensure_ascii=False, indent=2), encoding="utf-8")
        return name
    if NODE_CONFIG_PATH.exists():
        try:
            saved = (json.loads(NODE_CONFIG_PATH.read_text(encoding="utf-8")).get("node_id") or "").strip()
            if saved:
                return saved
        except Exception:
            pass
    if sys.stdin.isatty():
        entered = input("首次加入星屿作战室，请给这台电脑起个名字（例如：家里台式机 / 公司笔记本）: ").strip()
        if entered:
            NODE_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
            NODE_CONFIG_PATH.write_text(json.dumps({"node_id": entered}, ensure_ascii=False, indent=2), encoding="utf-8")
            return entered
    raise SystemExit("Error: 必须先给这台电脑命名（传入 --node-id，例如 --node-id 家里台式机 或 --node-id 公司笔记本）")


def collect_rooms_meta(projects: dict[str, Path]) -> dict[str, dict]:
    """Collect live Git freshness (branch, head_sha, head_ts, dirty_files) for each mounted project."""
    meta: dict[str, dict] = {}
    for room, repo_dir in projects.items():
        info: dict[str, object] = {"branch": "", "head_sha": "", "head_ts": 0, "dirty_files": 0}
        if (repo_dir / ".git").exists():
            try:
                br = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=str(repo_dir), capture_output=True, text=True, timeout=5)
                if br.returncode == 0:
                    info["branch"] = br.stdout.strip()
                lg = subprocess.run(["git", "log", "-1", "--format=%h %ct"], cwd=str(repo_dir), capture_output=True, text=True, timeout=5)
                if lg.returncode == 0 and lg.stdout.strip():
                    parts = lg.stdout.strip().split()
                    if len(parts) >= 2:
                        info["head_sha"] = parts[0]
                        info["head_ts"] = int(parts[1])
                st = subprocess.run(["git", "status", "--porcelain"], cwd=str(repo_dir), capture_output=True, text=True, timeout=5)
                if st.returncode == 0:
                    info["dirty_files"] = len([ln for ln in st.stdout.splitlines() if ln.strip()])
            except Exception:
                pass
        meta[room] = info
    return meta


def send_heartbeat(
    mcp_url: str,
    pat: str,
    node_id: str,
    rooms: list[str],
    rooms_meta: dict[str, dict],
    agents: list[str],
    worktree_mode: bool,
    safe_mode: bool,
    status: str = "online",
) -> None:
    base = mcp_url.rstrip("/")
    if base.endswith("/mcp"):
        base = base[:-4]
    hb_url = f"{base}/api/engine/api/v1/rooms/heartbeat"
    payload = {
        "node_id": node_id,
        "rooms": rooms,
        "rooms_meta": rooms_meta,
        "agents": agents,
        "worktree_mode": worktree_mode,
        "safe_mode": safe_mode,
        "status": status,
    }
    req = urllib.request.Request(
        hb_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {pat}",
            "Content-Type": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        resp.read()


def mcp_call(url: str, pat: str, tool_name: str, arguments: dict) -> dict:
    payload = {
        "jsonrpc": "2.0",
        "id": int(time.time() * 1000) % 1_000_000,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {pat}",
            "Content-Type": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    if "error" in data:
        raise RuntimeError(f"MCP error: {data['error']}")
    return json.loads(data["result"]["content"][0]["text"])


def sanitize_slug(s: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "-", s).strip("-").lower() or "default"


def ensure_worktree(repo_dir: Path, room: str, agent: str) -> tuple[Path, str]:
    """Create or reuse an isolated git worktree for (room, agent) so parallel agents never collide."""
    if not (repo_dir / ".git").exists():
        return repo_dir, "(non-git)"
    wt_root = repo_dir / ".xingyu-worktrees"
    wt_root.mkdir(parents=True, exist_ok=True)
    wt_dir = wt_root / f"{sanitize_slug(room)}-{sanitize_slug(agent)}"
    branch = f"agent/{sanitize_slug(room)}/{sanitize_slug(agent)}"
    if wt_dir.exists():
        return wt_dir, branch
    # Try creating new branch worktree; if branch already exists, attach it
    res = subprocess.run(
        ["git", "worktree", "add", "-b", branch, str(wt_dir), "HEAD"],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        res2 = subprocess.run(
            ["git", "worktree", "add", str(wt_dir), branch],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
        )
        if res2.returncode != 0:
            return repo_dir, f"(worktree-fallback: {res2.stderr.strip()[:80]})"
    return wt_dir, branch


def invoke_native_agent(
    dispatch_py: Path,
    agent: str,
    room: str,
    prompt: str,
    cwd: Path,
    timeout_sec: int,
    safe: bool,
) -> dict:
    cmd = [
        sys.executable,
        str(dispatch_py),
        "ask",
        "--agent",
        agent,
        "--table",
        f"xingyu-{sanitize_slug(room)}",
        "--cwd",
        str(cwd),
        "--timeout",
        str(timeout_sec),
        "--prompt",
        prompt,
    ]
    if safe:
        cmd.append("--safe")
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec + 45,
    )
    stdout = (proc.stdout or "").strip()
    for line in reversed(stdout.splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                pass
    return {
        "ok": proc.returncode == 0,
        "agent": agent,
        "exit_code": proc.returncode,
        "text": stdout or (proc.stderr or "").strip(),
    }


def execute_dispatch(
    url: str,
    pat: str,
    dispatch_py: Path,
    room: str,
    repo_dir: Path,
    agent: str,
    msg: dict,
    use_worktree: bool,
    safe: bool,
    timeout_sec: int,
) -> None:
    mid = msg["id"]
    sender = msg.get("from_agent", "unknown")
    task_body = msg.get("body", "")
    work_dir, branch = (ensure_worktree(repo_dir, room, agent) if use_worktree else (repo_dir, "(shared-cwd)"))
    print(f"[xingyu-relay] START room={room} {sender} -> @{agent} id={mid} cwd={work_dir} branch={branch}", flush=True)

    result = invoke_native_agent(dispatch_py, agent, room, task_body, work_dir, timeout_sec, safe)

    # Save full transcript locally to avoid bloating cloud War Room
    log_dir = repo_dir / ".xingyu-relay-logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / f"{mid}_{agent}.json"
    log_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    text = (result.get("text") or result.get("error") or "(empty)").strip()
    if len(text) > 1400:
        text = text[:1360] + f"\n...[truncated; full log: {log_file.name}]"

    card = (
        f"[ok={result.get('ok')} | agent={agent} | branch={branch} | "
        f"session={result.get('session_id') or '-'} | {result.get('elapsed_s', '?')}s]\n{text}"
    )
    mcp_call(url, pat, "room_post", {
        "room": room,
        "from_agent": agent,
        "to_agent": sender,
        "kind": "result",
        "reply_to_id": mid,
        "body": card,
    })
    print(f"[xingyu-relay] DONE  room={room} @{agent} id={mid} ok={result.get('ok')}", flush=True)


def load_projects(projects_file: str | None, map_args: list[str]) -> dict[str, Path]:
    projects: dict[str, Path] = {}
    if projects_file:
        raw = json.loads(Path(projects_file).read_text(encoding="utf-8"))
        for k, v in raw.items():
            projects[k.strip()] = Path(v).resolve()
    for item in map_args:
        if "=" not in item:
            raise ValueError(f"Invalid --map {item!r}; expected room=path")
        k, v = item.split("=", 1)
        projects[k.strip()] = Path(v).resolve()
    return projects


def main() -> int:
    p = argparse.ArgumentParser(description="XINGYU Active CLI Relay v2 (Multi-Agent War Room <-> Native CLIs)")
    p.add_argument("--url", default=os.environ.get("XINGYU_MCP_URL", DEFAULT_MCP_URL))
    p.add_argument("--pat", default=os.environ.get("XINGYU_PAT", ""))
    p.add_argument("--node-id", default=os.environ.get("XINGYU_NODE_ID", ""), help="Explicit human-readable computer name (e.g. '家里台式机' / '公司笔记本'); saved in ~/.xingyu/relay-node.json")
    p.add_argument("--projects", help="Path to JSON file mapping room_name -> local directory")
    p.add_argument("--map", action="append", default=[], help="Inline mapping room=path (repeatable)")
    p.add_argument("--agents", default="claude,codex,agy,grok,gemini", help="Comma-separated native CLI handles")
    p.add_argument("--dispatch-py", default=str(DEFAULT_DISPATCH), help="Path to native agent dispatch.py")
    p.add_argument("--worktree", action="store_true", help="Isolate each agent in its own git worktree & branch")
    p.add_argument("--safe", action="store_true", help="Pass --safe (read-only/sandbox/plan) to native CLIs")
    p.add_argument("--workers", type=int, default=3, help="Max concurrent native CLI workers")
    p.add_argument("--interval", type=float, default=3.0, help="Polling interval in seconds")
    p.add_argument("--timeout", type=int, default=150, help="Per-task CLI timeout in seconds")
    p.add_argument("--once", action="store_true", help="Poll once, wait for claimed tasks, then exit")
    args = p.parse_args()

    if not args.pat:
        print("Error: --pat or XINGYU_PAT is required", file=sys.stderr)
        return 2
    dispatch_py = Path(args.dispatch_py)
    if not dispatch_py.exists():
        print(f"Error: dispatch.py not found at {dispatch_py}", file=sys.stderr)
        return 2
    projects = load_projects(args.projects, args.map)
    if not projects:
        print("Error: provide at least one --map room=path or --projects file", file=sys.stderr)
        return 2

    agents = [a.strip().lower() for a in args.agents.split(",") if a.strip()]
    rooms = list(projects.keys())
    node_id = resolve_node_id(args.node_id)
    print(
        f"[xingyu-relay v2.3] node={node_id} url={args.url} rooms={rooms} "
        f"agents={agents} worktree={args.worktree} safe={args.safe}",
        flush=True,
    )

    last_hb = 0.0
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures: list[concurrent.futures.Future] = []
            while True:
                now = time.time()
                if now - last_hb >= 25.0:
                    try:
                        rmeta = collect_rooms_meta(projects)
                        send_heartbeat(args.url, args.pat, node_id, rooms, rmeta, agents, args.worktree, args.safe, "online")
                        last_hb = now
                    except Exception as exc:
                        print(f"[xingyu-relay] heartbeat warn: {exc}", file=sys.stderr, flush=True)

                for room, repo_dir in projects.items():
                    for agent in agents:
                        try:
                            res = mcp_call(args.url, args.pat, "room_read", {
                                "room": room,
                                "for_agent": agent,
                                "kind": "dispatch",
                                "only_open": True,
                                "claim_for": agent,
                                "node_id": node_id,
                                "limit": 5,
                            })
                            for msg in res.get("messages", []):
                                if msg.get("to_agent", "").lower() != agent or msg.get("claimed_by_node") != node_id:
                                    continue
                                futures.append(pool.submit(
                                    execute_dispatch,
                                    args.url, args.pat, dispatch_py, room, repo_dir,
                                    agent, msg, args.worktree, args.safe, args.timeout,
                                ))
                        except Exception as exc:
                            print(f"[xingyu-relay] poll error ({room}/@{agent}): {exc}", file=sys.stderr, flush=True)
                if args.once:
                    for f in futures:
                        f.result()
                    break
                time.sleep(args.interval)
    finally:
        if not args.once:
            try:
                send_heartbeat(args.url, args.pat, node_id, rooms, {}, agents, args.worktree, args.safe, "offline")
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
