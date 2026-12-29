#!/usr/bin/env python3
"""
XINGYU Real-Time CLI Stream Collector, Local Live Snapshot & Cloud Zero-DB Publisher (xingyu_stream.py)

Observe long-running CLI jobs from the terminal and relay.
  1. Normalize NDJSON, stream-json and SSE events into a common snapshot
     of the current phase, command, file, summary and output tail.
  2. Show progress locally and keep snapshots for xingyu watch.
  3. Publish throttled updates to the in-memory stream endpoint.
     Older servers can carry these updates in heartbeats without accepting tasks.
"""

from __future__ import annotations

import json
import xingyu_protocol as protocol
import os
import queue
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

LIVE_STREAMS_DIR = Path.home() / ".xingyu" / "live-streams"
UA = "XingyuStream/2.7"
_WSL_MNT_RE = re.compile(r"^/mnt/([a-zA-Z])/(.*)$")


def _normalize_fs_str(raw: str) -> str:
    s = (raw or "").strip().strip('"').strip("'")
    if not s:
        return ""
    m = _WSL_MNT_RE.match(s.replace("\\", "/"))
    if m:
        s = f"{m.group(1).upper()}:/{m.group(2)}"
    return s.replace("\\", "/").rstrip("/")


def relativize_work_path(
    raw_path: str,
    work_dir: Path | None = None,
    repo_root: Path | None = None,
) -> str:
    """Convert workspace paths to relative paths before sharing them."""
    norm = _normalize_fs_str(raw_path)
    if not norm:
        return ""
    low_norm = norm.lower()
    for base in (work_dir, repo_root):
        if base is None:
            continue
        base_str = _normalize_fs_str(str(base))
        if not base_str:
            continue
        low_base = base_str.lower()
        if low_norm == low_base:
            return "."
        if low_norm.startswith(low_base + "/"):
            return norm[len(base_str) + 1 :]
    if re.match(r"^[a-zA-Z]:/", norm) or norm.startswith("/"):
        parts = [p for p in norm.split("/") if p]
        if len(parts) >= 2:
            return f"{parts[-2]}/{parts[-1]}"
        return parts[-1] if parts else ""
    return norm


def sanitize_command_for_display(
    cmd_str: str,
    work_dir: Path | None = None,
    repo_root: Path | None = None,
    max_len: int = 110,
) -> str:
    """Normalize whitespace and redact native and mounted workspace paths."""
    text = re.sub(r"\s+", " ", (cmd_str or "").strip())
    if not text:
        return ""
    for base in (work_dir, repo_root):
        if base is None:
            continue
        win_slash = _normalize_fs_str(str(base))
        if not win_slash:
            continue
        win_back = win_slash.replace("/", "\\")
        candidates = [win_slash, win_back]
        if len(win_slash) >= 3 and win_slash[1:3] == ":/":
            drive = win_slash[0].lower()
            rest = win_slash[3:]
            candidates.append(f"/mnt/{drive}/{rest}")
        for cand in sorted(set(candidates), key=len, reverse=True):
            if cand:
                text = re.sub(re.escape(cand), ".", text, flags=re.IGNORECASE)
    if len(text) > max_len:
        return text[: max_len - 1] + "…"
    return text


def _one_line_thought(raw: str, max_len: int = 76) -> str:
    line = re.sub(r"\s+", " ", (raw or "").strip())
    line = re.sub(r"^[#>*\-\s`]+", "", line).strip()
    if not line:
        return "Analyzing"
    if len(line) > max_len:
        line = line[: max_len - 1] + "…"
    return f"💭 {line}"


@dataclass
class LiveStreamState:
    """In-memory progress for one local task."""

    room: str
    session: str
    agent: str
    task_id: str = ""
    reply_to_id: str = ""
    model: str = ""
    effort: str = ""
    node_id: str = ""
    phase: str = "starting"
    current_action: str = "Starting CLI..."
    thought_buf: str = ""
    output_buf: str = ""
    recent_steps: list[str] = field(default_factory=list)
    files_touched: list[str] = field(default_factory=list)
    commands_run: int = 0
    native_session_id: str = ""
    started_at: float = field(default_factory=time.time)
    _last_step_sig: str = ""

    def set_action(self, phase: str, action: str, *, record_step: bool = True) -> bool:
        clean_action = (action or "").strip() or self.current_action
        changed = (phase != self.phase) or (clean_action != self.current_action)
        self.phase = phase
        self.current_action = clean_action
        if record_step and clean_action:
            sig = f"{phase}:{clean_action}"
            if sig != self._last_step_sig:
                self._last_step_sig = sig
                sec = int(max(0.0, time.time() - self.started_at))
                self.recent_steps.append(f"[{sec:02d}s] {clean_action}")
                if len(self.recent_steps) > 8:
                    self.recent_steps = self.recent_steps[-8:]
        return changed

    def touch_file(self, rel_path: str) -> None:
        clean = (rel_path or "").strip()
        if clean and clean != "." and clean not in self.files_touched:
            self.files_touched.append(clean)
            if len(self.files_touched) > 20:
                self.files_touched = self.files_touched[-20:]

    def append_thought(self, delta: str, *, replace: bool = False) -> None:
        if not delta:
            return
        self.thought_buf = delta[-900:] if replace else (self.thought_buf + delta)[-900:]

    def append_output(self, delta: str, *, replace: bool = False) -> None:
        if not delta:
            return
        self.output_buf = delta[-2400:] if replace else (self.output_buf + delta)[-2400:]

    def to_dict(self, *, done: bool = False, error: str = "") -> dict[str, Any]:
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        phase = self.phase
        action = self.current_action
        if error:
            phase = "error"
            action = f"Error: {error[:96]}"
        elif done and phase not in ("error", "aborted"):
            phase = "done"
        return {
            "task_id": self.task_id,
            "reply_to_id": self.reply_to_id,
            "room": self.room,
            "session": self.session,
            "agent": self.agent,
            "model": self.model,
            "effort": self.effort,
            "node_id": self.node_id,
            "phase": phase,
            "current_action": action,
            "thought_tail": self.thought_buf[-600:].strip(),
            "output_tail": self.output_buf[-1400:].strip(),
            "recent_steps": list(self.recent_steps),
            "files_touched": list(self.files_touched),
            "commands_run": self.commands_run,
            "elapsed_s": round(max(0.0, time.time() - self.started_at), 1),
            "updated_at": now_iso,
        }


_EDIT_TOOLS = frozenset({
    "write", "edit", "multiedit", "notebookedit",
    "write_file", "edit_file", "replace_file_content", "multi_replace_file_content",
    "create_file", "patch_file", "apply_patch",
})
_CMD_TOOLS = frozenset({
    "bash", "shell", "run_command", "run_terminal_command", "execute_command", "exec_command",
})


def _apply_tool_call(
    state: LiveStreamState,
    tool_name: str,
    params: dict[str, Any],
    work_dir: Path | None,
    repo_root: Path | None,
    *,
    count_cmd: bool = True,
) -> None:
    tlow = (tool_name or "tool").strip().lower()
    raw_path = str(
        params.get("file_path")
        or params.get("path")
        or params.get("Path")
        or params.get("TargetFile")
        or params.get("notebook_path")
        or ""
    ).strip()
    raw_cmd = str(
        params.get("command")
        or params.get("CommandLine")
        or params.get("cmd")
        or params.get("toolSummary")
        or ""
    ).strip()

    if tlow in _EDIT_TOOLS or ("edit" in tlow and raw_path) or ("write" in tlow and raw_path):
        rel = relativize_work_path(raw_path, work_dir, repo_root) or tool_name
        state.touch_file(rel)
        state.set_action("editing", f"✎ {rel}")
        return

    if tlow in _CMD_TOOLS or raw_cmd:
        if count_cmd:
            state.commands_run += 1
        disp = sanitize_command_for_display(raw_cmd or tool_name, work_dir, repo_root)
        state.set_action("command", f"$ {disp}")
        return

    target = ""
    if raw_path:
        target = relativize_work_path(raw_path, work_dir, repo_root)
    else:
        for k in ("query", "Query", "pattern", "Pattern", "url", "room", "tool"):
            v = params.get(k)
            if isinstance(v, str) and v.strip():
                target = v.strip()[:60]
                break
    label = f"🔍 {tool_name} {target}".strip()
    state.set_action("tool", label[:100])


def ingest_cli_stream_line(
    agent: str,
    line: str,
    state: LiveStreamState,
    work_dir: Path | None = None,
    repo_root: Path | None = None,
) -> bool:
    """
    Apply one NDJSON or stream-json event.
    Return whether the state changed enough to publish an update.
    """
    stripped = (line or "").strip()
    if not stripped or not (stripped.startswith("{") and stripped.endswith("}")):
        return False
    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        return False
    if not isinstance(obj, dict):
        return False

    sid = (
        obj.get("conversation_id")
        or obj.get("session_id")
        or obj.get("sessionId")
        or obj.get("thread_id")
        or (obj.get("result") if isinstance(obj.get("result"), dict) else {}).get("conversation_id")
    )
    if isinstance(sid, str) and sid.strip():
        state.native_session_id = sid.strip()

    ev_name = str(obj.get("event") or "").strip()
    # 1. Antigravity (`agy --output-format stream-json`)
    if ev_name in ("init", "step_update", "result"):
        if ev_name == "init":
            return state.set_action("starting", "Initializing workspace and tools", record_step=False)
        if ev_name == "step_update" and isinstance(obj.get("step_update"), dict):
            su = obj["step_update"]
            st_type = str(su.get("step_type") or "")
            su_state = str(su.get("state") or "")
            if st_type == "tool":
                tinfo = su.get("tool_info") if isinstance(su.get("tool_info"), dict) else {}
                tname = str(su.get("tool_name") or tinfo.get("name") or "tool")
                params = tinfo.get("parameters") if isinstance(tinfo.get("parameters"), dict) else {}
                _apply_tool_call(
                    state, tname, params, work_dir, repo_root, count_cmd=(su_state != "DONE")
                )
                return True
            if st_type == "agent_response":
                delta = su.get("text_delta")
                if isinstance(delta, str) and delta:
                    state.append_output(delta)
                    state.set_action("responding", "Writing response", record_step=(state.phase != "responding"))
                    return True
                usage = su.get("usage") if isinstance(su.get("usage"), dict) else {}
                if int(usage.get("thinking_tokens") or 0) > 0 and state.phase != "responding":
                    return state.set_action("thinking", "Planning", record_step=(state.phase != "thinking"))
            return False
        if ev_name == "result" and isinstance(obj.get("result"), dict):
            res_obj = obj["result"]
            resp = res_obj.get("response")
            if isinstance(resp, str) and resp.strip() and not state.output_buf:
                state.append_output(resp, replace=True)
            if str(res_obj.get("status") or "").upper() == "ERROR":
                state.set_action("error", str(res_obj.get("error") or "CLI returned an error"))
            return True

    otype = str(obj.get("type") or "").strip()

    # 2. Codex (`codex exec --json`)
    if otype in ("thread.started", "turn.started", "item.started", "item.updated", "item.completed"):
        if otype == "thread.started":
            return state.set_action("starting", "Execution thread ready", record_step=False)
        if otype == "turn.started":
            return state.set_action("thinking", "Analyzing context", record_step=(state.phase != "thinking"))
        item = obj.get("item") if isinstance(obj.get("item"), dict) else {}
        itype = str(item.get("type") or "")
        is_start = otype == "item.started"
        if itype == "reasoning":
            txt = str(item.get("text") or "")
            if not txt and isinstance(item.get("summary"), list):
                txt = " ".join(
                    str(x.get("text") if isinstance(x, dict) else x) for x in item["summary"] if x
                )
            if txt.strip():
                state.append_thought(txt, replace=True)
                state.set_action("thinking", _one_line_thought(txt), record_step=is_start)
            else:
                state.set_action("thinking", "Thinking", record_step=(state.phase != "thinking"))
            return True
        if itype == "command_execution":
            raw_cmd = str(item.get("command") or "")
            if is_start:
                state.commands_run += 1
            agg = item.get("aggregated_output")
            if isinstance(agg, str) and agg.strip():
                state.append_output(agg, replace=True)
            disp = sanitize_command_for_display(raw_cmd or "shell", work_dir, repo_root)
            state.set_action("command", f"$ {disp}", record_step=is_start or state.phase != "command")
            return True
        if itype == "file_change":
            changes = item.get("changes") if isinstance(item.get("changes"), list) else []
            rels: list[str] = []
            for ch in changes:
                if isinstance(ch, dict) and ch.get("path"):
                    rel = relativize_work_path(str(ch["path"]), work_dir, repo_root)
                    if rel:
                        state.touch_file(rel)
                        rels.append(rel)
            if rels:
                state.set_action("editing", f"✎ {', '.join(rels[:3])}")
                return True
            return False
        if itype == "mcp_tool_call":
            srv = str(item.get("server") or "mcp")
            tl = str(item.get("tool") or "tool")
            state.set_action("tool", f"🔌 {srv}.{tl}")
            return True
        if itype == "agent_message":
            txt = str(item.get("text") or item.get("content") or "")
            if txt.strip():
                state.append_output(txt, replace=True)
                state.set_action("responding", "Writing response", record_step=(state.phase != "responding"))
                return True
        return False

    # 3. Grok (`streaming-messages-json`) & Claude Code (`stream-json`)
    if otype == "system" and obj.get("subtype") == "init":
        return state.set_action("starting", "Session context and tools loaded", record_step=False)

    if otype == "stream_event" and isinstance(obj.get("event"), dict):
        inner = obj["event"]
        cb = inner.get("content_block") if isinstance(inner.get("content_block"), dict) else {}
        if cb.get("type") == "tool_use" and cb.get("name"):
            inp = cb.get("input") if isinstance(cb.get("input"), dict) else {}
            _apply_tool_call(state, str(cb["name"]), inp, work_dir, repo_root, count_cmd=True)
            return True
        delta = inner.get("delta") if isinstance(inner.get("delta"), dict) else {}
        dtype = str(delta.get("type") or "")
        if dtype == "thinking_delta" and isinstance(delta.get("thinking"), str):
            state.append_thought(delta["thinking"])
            state.set_action("thinking", _one_line_thought(state.thought_buf[-120:]), record_step=(state.phase != "thinking"))
            return True
        if dtype == "text_delta" and isinstance(delta.get("text"), str):
            state.append_output(delta["text"])
            state.set_action("responding", "Generating response", record_step=(state.phase != "responding"))
            return True
        return False

    if otype == "assistant" and isinstance(obj.get("message"), dict):
        content = obj["message"].get("content")
        changed = False
        if isinstance(content, list):
            for blk in content:
                if not isinstance(blk, dict):
                    continue
                btype = str(blk.get("type") or "")
                if btype == "thinking" and isinstance(blk.get("thinking"), str) and blk["thinking"].strip():
                    state.append_thought(blk["thinking"], replace=True)
                    state.set_action("thinking", _one_line_thought(blk["thinking"]))
                    changed = True
                elif btype == "tool_use":
                    inp = blk.get("input") if isinstance(blk.get("input"), dict) else {}
                    _apply_tool_call(state, str(blk.get("name") or "tool"), inp, work_dir, repo_root, count_cmd=True)
                    changed = True
                elif btype == "text" and isinstance(blk.get("text"), str) and blk["text"].strip():
                    state.append_output(blk["text"], replace=True)
                    state.set_action("responding", "Writing response", record_step=(state.phase != "responding"))
                    changed = True
        return changed

    if otype == "result":
        res_txt = obj.get("result")
        if isinstance(res_txt, str) and res_txt.strip() and not state.output_buf:
            state.append_output(res_txt, replace=True)
        if obj.get("is_error") is True:
            state.set_action("error", str(res_txt or "CLI execution failed")[:96])
        return True

    # Gemini and generic stream-json fallback.
    if otype in ("tool_call", "tool_use", "function_call"):
        tname = str(obj.get("tool_name") or obj.get("name") or "tool")
        params = obj.get("parameters") or obj.get("args") or obj.get("input") or {}
        if not isinstance(params, dict):
            params = {}
        _apply_tool_call(state, tname, params, work_dir, repo_root, count_cmd=True)
        return True

    for tkey in ("delta", "text", "response", "reply", "content"):
        val = obj.get(tkey)
        if isinstance(val, str) and val.strip():
            state.append_output(val, replace=(tkey in ("response", "reply")))
            state.set_action("responding", "Writing response", record_step=(state.phase != "responding"))
            return True

    return False


# ---------------------------------------------------------------------------
# Local snapshots for xingyu watch.
# ---------------------------------------------------------------------------

def _safe_file_token(s: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_.-]+", "_", (s or "default").strip())[:48] or "default"


def local_snapshot_path(room: str, session: str, agent: str, base_dir: Path | None = None) -> Path:
    root = base_dir or LIVE_STREAMS_DIR
    root.mkdir(parents=True, exist_ok=True)
    fname = f"{_safe_file_token(room)}__{_safe_file_token(session)}__{_safe_file_token(agent)}.json"
    return root / fname


def write_local_snapshot(snapshot: dict[str, Any], base_dir: Path | None = None) -> Path:
    fpath = local_snapshot_path(
        str(snapshot.get("room") or ""),
        str(snapshot.get("session") or ""),
        str(snapshot.get("agent") or ""),
        base_dir=base_dir,
    )
    tmp = fpath.with_suffix(f".tmp.{os.getpid()}.{threading.get_ident()}")
    payload = json.dumps(snapshot, ensure_ascii=False, indent=2)
    try:
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, fpath)
    except Exception:
        try:
            fpath.write_text(payload, encoding="utf-8")
        except Exception:
            pass
        try:
            if tmp.exists():
                tmp.unlink()
        except Exception:
            pass
    return fpath


def remove_local_snapshot(room: str, session: str, agent: str, base_dir: Path | None = None) -> None:
    root = base_dir or LIVE_STREAMS_DIR
    fname = f"{_safe_file_token(room)}__{_safe_file_token(session)}__{_safe_file_token(agent)}.json"
    fpath = root / fname
    try:
        if fpath.exists():
            fpath.unlink()
    except Exception:
        pass


def load_active_local_snapshots(
    room: str = "",
    *,
    max_age_sec: float = 120.0,
    base_dir: Path | None = None,
) -> list[dict[str, Any]]:
    """Read active local stream snapshots and expire stale entries."""
    root = base_dir or LIVE_STREAMS_DIR
    if not root.is_dir():
        return []
    now = time.time()
    room_filter = (room or "").strip().lower()
    active: list[dict[str, Any]] = []
    for fpath in sorted(root.glob("*.json")):
        try:
            age = now - fpath.stat().st_mtime
            if age > max_age_sec:
                fpath.unlink(missing_ok=True)
                continue
            data = json.loads(fpath.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            if room_filter and str(data.get("room") or "").strip().lower() != room_filter:
                continue
            if str(data.get("phase") or "") == "done" and age > 8.0:
                fpath.unlink(missing_ok=True)
                continue
            active.append(data)
        except Exception:
            continue
    return active


def watch_local_streams(
    room: str = "",
    *,
    interval: float = 0.6,
    once: bool = False,
    base_dir: Path | None = None,
) -> int:
    """Display progress and recent output for all active agents."""
    last_rendered = ""
    try:
        while True:
            items = load_active_local_snapshots(room, base_dir=base_dir)
            if once:
                print(json.dumps({"room": room or "(all)", "active_count": len(items), "streams": items}, ensure_ascii=False, indent=2))
                return 0
            lines: list[str] = []
            if not items:
                lines.append(f"[xingyu-watch] No local tasks running (room={room or 'all'}, Ctrl+C to exit)")
            else:
                for it in items:
                    ag = it.get("agent") or "?"
                    rm = it.get("room") or "?"
                    ss = it.get("session") or "default"
                    el = it.get("elapsed_s") or 0
                    act = it.get("current_action") or it.get("phase") or "running"
                    ft = it.get("files_touched") or []
                    ft_note = f" | files={','.join(ft[-3:])}" if ft else ""
                    lines.append(f"[{el:5.1f}s] #{rm}/{ss} @{ag} | {act}{ft_note}")
                    out_tail = str(it.get("output_tail") or "").strip()
                    if out_tail:
                        last_ln = out_tail.splitlines()[-1].strip()[:110]
                        if last_ln:
                            lines.append(f"         ↳ {last_ln}")
            block = "\n".join(lines)
            if block != last_rendered:
                last_rendered = block
                print(block, flush=True)
            time.sleep(max(0.2, interval))
    except KeyboardInterrupt:
        return 0


# ---------------------------------------------------------------------------
# Throttled publishing with a heartbeat fallback on 404.
# ---------------------------------------------------------------------------

def derive_engine_api_base(mcp_url: str) -> str:
    parsed = urlsplit((mcp_url or "").strip())
    path = parsed.path.rstrip("/").removesuffix("/mcp")
    base = parsed._replace(path=path, query="", fragment="").geturl()
    host = (parsed.hostname or "").lower()
    if host.startswith("mcp.") or host in ("127.0.0.1", "localhost", "::1"):
        return f"{base}/api/v1"
    return f"{base}/api/engine/api/v1"


class CloudStreamPublisher:
    """
    Asynchronous throttled publisher.
      Use /api/v1/war-room/stream for in-memory SSE broadcasts.
      On 404, fall back to /api/v1/rooms/heartbeat with an empty agent list.
        Mark the synthetic node offline on exit.
    """

    def __init__(
        self,
        mcp_url: str,
        pat: str,
        *,
        room: str,
        node_id: str = "",
        min_interval_sec: float = 0.7,
        http_post_fn: Callable[[str, str, dict[str, Any]], int] | None = None,
    ) -> None:
        self.enabled = bool((mcp_url or "").strip() and (pat or "").strip() and (room or "").strip())
        self.api_base = derive_engine_api_base(mcp_url) if self.enabled else ""
        self.pat = (pat or "").strip()
        self.room = (room or "").strip()
        self.carrier_node_id = f"~stream:{(node_id or 'local').strip() or 'local'}"
        self.min_interval_sec = min_interval_sec
        self._post_fn = http_post_fn or self._default_http_post
        self._fallback_heartbeat = False
        self._used_heartbeat = False
        self._queue: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self._thread: threading.Thread | None = None
        if self.enabled:
            self._thread = threading.Thread(target=self._worker, name="xingyu-stream-pub", daemon=True)
            self._thread.start()

    @staticmethod
    def _default_http_post(endpoint: str, pat: str, payload: dict[str, Any]) -> int:
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {pat}",
                "Content-Type": "application/json",
                "User-Agent": UA,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=4.5) as resp:
                resp.read()
                return int(resp.status or 200)
        except urllib.error.HTTPError as exc:
            return int(exc.code or 500)
        except Exception:
            return 0

    def publish(self, snapshot: dict[str, Any]) -> None:
        if not self.enabled:
            return
        self._queue.put(dict(snapshot))

    def close(self, final_snapshot: dict[str, Any] | None = None) -> None:
        if not self.enabled:
            return
        if final_snapshot is not None:
            self._queue.put(dict(final_snapshot))
        self._queue.put(None)
        if self._thread is not None:
            self._thread.join(timeout=2.5)

    def _send_one(self, snap: dict[str, Any]) -> None:
        if not self._fallback_heartbeat:
            code = self._post_fn(f"{self.api_base}/war-room/stream", self.pat, snap)
            if code == 404:
                self._fallback_heartbeat = True
            else:
                return

        is_done = str(snap.get("phase") or "") in ("done", "aborted")
        if is_done and not self._used_heartbeat:
            return
        hb_payload: dict[str, Any] = {
            "node_id": self.carrier_node_id,
            "rooms": [self.room],
            "rooms_meta": {} if is_done else {self.room: {"live_streams": [snap]}},
            "agents": [],
            "worktree_mode": True,
            "safe_mode": True,
            "status": "offline" if is_done else "online",
        }
        self._used_heartbeat = True
        self._post_fn(f"{self.api_base}/rooms/heartbeat", self.pat, hb_payload)

    def _worker(self) -> None:
        last_sent = 0.0
        pending: dict[str, Any] | None = None
        while True:
            try:
                wait_t = 0.15 if pending is not None else 5.0
                item = self._queue.get(timeout=wait_t)
                if item is None:
                    if pending is not None:
                        self._send_one(pending)
                    break
                pending = item
                while True:
                    try:
                        nxt = self._queue.get_nowait()
                        if nxt is None:
                            self._send_one(pending)
                            return
                        pending = nxt
                    except queue.Empty:
                        break
            except queue.Empty:
                pass

            if pending is not None:
                eff_interval = max(1.4, self.min_interval_sec) if self._fallback_heartbeat else self.min_interval_sec
                is_terminal = str(pending.get("phase") or "") in ("done", "error", "aborted")
                now = time.time()
                if is_terminal or (now - last_sent >= eff_interval):
                    self._send_one(pending)
                    last_sent = time.time()
                    pending = None


# ---------------------------------------------------------------------------
# Claude ZH SSE monitoring and generic subprocess streaming.
# ---------------------------------------------------------------------------

def _watch_claude_us_sse(
    base_url: str,
    stop_evt: threading.Event,
    on_status: Callable[[str, str], None],
) -> threading.Thread:
    target = f"{base_url.rstrip('/')}/api/events"

    def _run() -> None:
        try:
            req = urllib.request.Request(
                target,
                headers={"Accept": "text/event-stream", "Cache-Control": "no-cache", "User-Agent": UA},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                for cur_event, data, _ in protocol.events(resp):
                    if stop_evt.is_set():
                        break
                    try:
                        payload = json.loads(data)
                    except ValueError:
                        continue
                    st_obj = payload.get("status") if cur_event == "init" and isinstance(payload, dict) else payload
                    if isinstance(st_obj, dict):
                        s_code = str(st_obj.get("state") or "")
                        s_det = str(st_obj.get("detail") or "")
                        if s_code in ("translating", "typing", "generating", "error"):
                            on_status(s_code, s_det)
        except Exception:
            pass

    t = threading.Thread(target=_run, name="xingyu-x99-sse", daemon=True)
    t.start()
    return t


class StreamTimeoutError(subprocess.TimeoutExpired):
    """Preserve timeout type, partial output and the last progress snapshot."""

    def __init__(
        self,
        cmd: Any,
        timeout: float,
        *,
        reason: str = "idle_timeout",
        partial_stdout: str = "",
        partial_stderr: str = "",
        snapshot: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(cmd, timeout, output=partial_stdout, stderr=partial_stderr)
        self.reason = reason
        self.partial_stdout = partial_stdout
        self.partial_stderr = partial_stderr
        self.snapshot = snapshot or {}


def _is_terminal_cli_event(raw_line: str) -> tuple[bool, bool]:
    """
    Detect terminal events in CLI output.
    Return terminal and success flags to start a short exit grace period.
    """
    line = (raw_line or "").strip()
    if not (line.startswith("{") and line.endswith("}")):
        return False, False
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        return False, False
    if not isinstance(obj, dict):
        return False, False
    ev = str(obj.get("event") or "").strip().lower()
    tp = str(obj.get("type") or "").strip().lower()
    if ev == "result":
        res = obj.get("result")
        st = str((res.get("status") if isinstance(res, dict) else None) or obj.get("status") or "").strip().upper()
        ok = (st in ("", "SUCCESS")) and (obj.get("is_error") is not True)
        return True, ok
    if tp == "result":
        ok = (obj.get("is_error") is not True) and (str(obj.get("subtype") or "").strip().lower() != "error")
        return True, ok
    if tp == "turn.completed":
        return True, True
    if tp == "turn.failed":
        return True, False
    return False, False


def has_clean_terminal_result(stdout: str) -> bool:
    """Check accumulated output for a successful terminal event."""
    for raw_line in (stdout or "").splitlines():
        is_term, is_clean = _is_terminal_cli_event(raw_line)
        if is_term and is_clean:
            return True
    return False


def run_streaming_subprocess(
    proc: Any,
    *,
    agent: str,
    room: str,
    session_name: str,
    display_sender: str = "",
    model: str = "",
    effort: str = "",
    node_id: str = "",
    task_id: str = "",
    reply_to_id: str = "",
    work_dir: Path | None = None,
    repo_root: Path | None = None,
    stdin_text: str | None = None,
    timeout_sec: float | None = 0.0,
    idle_timeout_sec: float | None = None,
    hard_timeout_sec: float | None = None,
    post_result_grace_sec: float = 15.0,
    abort_check_fn: Callable[[], bool] | None = None,
    mcp_url: str = "",
    pat: str = "",
    claude_us_url: str = "http://127.0.0.1:18765",
    emit_terminal: bool = True,
    snapshots_dir: Path | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[str, str]:
    """
    Read stdout and stderr without blocking.
      Use communicate() when a test double has no stdout pipe.
      By default, wait for exit, an explicit cancellation, or a short grace period
        after a result or turn.completed event.
      Enable idle and hard deadlines only when explicitly requested.
    """
    if getattr(proc, "stdout", None) is None:
        sync_timeout = float(timeout_sec) if (timeout_sec is not None and float(timeout_sec) > 0) else None
        if stdin_text is not None:
            return proc.communicate(input=stdin_text, timeout=sync_timeout)
        return proc.communicate(timeout=sync_timeout)

    has_positive_base = timeout_sec is not None and float(timeout_sec) > 0
    base_timeout = float(timeout_sec) if has_positive_base else 0.0
    if idle_timeout_sec is not None and float(idle_timeout_sec) > 0:
        idle_budget: float | None = max(0.05, float(idle_timeout_sec))
    elif has_positive_base:
        idle_budget = base_timeout if base_timeout < 60.0 else max(240.0, base_timeout)
    else:
        idle_budget = None

    if hard_timeout_sec is not None and float(hard_timeout_sec) > 0:
        hard_budget: float | None = (
            max(idle_budget, float(hard_timeout_sec)) if idle_budget is not None else float(hard_timeout_sec)
        )
    else:
        hard_budget = None

    actor = (display_sender or agent or "agent").strip()
    state = LiveStreamState(
        room=room,
        session=session_name,
        agent=actor,
        task_id=task_id,
        reply_to_id=reply_to_id,
        model=model,
        effort=effort,
        node_id=node_id,
    )
    pub = CloudStreamPublisher(mcp_url, pat, room=room, node_id=node_id)
    state_lock = threading.Lock()
    io_lock = threading.Lock()
    wake_event = threading.Event()
    proc_exited = threading.Event()
    activity: dict[str, Any] = {"last_ts": time.monotonic(), "result_ts": None}
    last_print_ts = 0.0
    last_printed_action = ""

    def _emit_snapshot(*, done: bool = False, error: str = "", force_print: bool = False) -> dict[str, Any]:
        nonlocal last_print_ts, last_printed_action
        with state_lock:
            snap = state.to_dict(done=done, error=error)
        if done:
            remove_local_snapshot(room, session_name, actor, base_dir=snapshots_dir)
        else:
            write_local_snapshot(snap, base_dir=snapshots_dir)
        pub.publish(snap)
        if on_progress is not None:
            try:
                on_progress(snap)
            except Exception:
                pass
        if emit_terminal and not done:
            now = time.time()
            act = str(snap.get("current_action") or "")
            if act and (force_print or (act != last_printed_action and now - last_print_ts >= 0.35)):
                last_printed_action = act
                last_print_ts = now
                el = snap.get("elapsed_s") or 0.0
                print(f"[xingyu-live {el:5.1f}s] [{room}/{session_name}] @{actor} | {act}", flush=True)
        return snap

    _emit_snapshot(force_print=True)

    if stdin_text is not None and getattr(proc, "stdin", None) is not None:
        def _feed_stdin() -> None:
            try:
                proc.stdin.write(stdin_text)
                proc.stdin.flush()
            except Exception:
                pass
            finally:
                try:
                    proc.stdin.close()
                except Exception:
                    pass

        threading.Thread(target=_feed_stdin, name="xingyu-stdin-writer", daemon=True).start()

    x99_stop = threading.Event()
    if (agent or "").strip().lower() == "claude-us":
        def _on_x99(s_code: str, s_detail: str) -> None:
            activity["last_ts"] = time.monotonic()
            wake_event.set()
            phase_map = {
                "translating": "thinking",
                "typing": "tool",
                "generating": "responding",
                "error": "error",
            }
            clean_det = re.sub(r"^🤖\s*", "", (s_detail or "").strip()) or s_code
            with state_lock:
                changed = state.set_action(phase_map.get(s_code, "thinking"), clean_det[:100])
            if changed:
                _emit_snapshot()

        _watch_claude_us_sse(claude_us_url, x99_stop, _on_x99)

    stdout_lines: list[str] = []
    stderr_chunks: list[str] = []

    def _read_stdout() -> None:
        try:
            for raw_line in iter(proc.stdout.readline, ""):
                with io_lock:
                    stdout_lines.append(raw_line)
                activity["last_ts"] = time.monotonic()
                if activity["result_ts"] is None:
                    is_term, _ = _is_terminal_cli_event(raw_line)
                    if is_term:
                        activity["result_ts"] = time.monotonic()
                wake_event.set()
                with state_lock:
                    changed = ingest_cli_stream_line(agent, raw_line, state, work_dir, repo_root)
                if changed:
                    _emit_snapshot()
        except Exception:
            pass
        finally:
            try:
                proc.stdout.close()
            except Exception:
                pass

    def _read_stderr() -> None:
        try:
            if getattr(proc, "stderr", None) is not None:
                for raw_line in iter(proc.stderr.readline, ""):
                    with io_lock:
                        stderr_chunks.append(raw_line)
                    activity["last_ts"] = time.monotonic()
                    wake_event.set()
        except Exception:
            pass
        finally:
            try:
                if getattr(proc, "stderr", None) is not None:
                    proc.stderr.close()
            except Exception:
                pass

    def _wait_proc() -> None:
        try:
            proc.wait()
        except Exception:
            pass
        finally:
            proc_exited.set()
            wake_event.set()

    t_out = threading.Thread(target=_read_stdout, name="xingyu-stdout-stream", daemon=True)
    t_err = threading.Thread(target=_read_stderr, name="xingyu-stderr-stream", daemon=True)
    t_wait = threading.Thread(target=_wait_proc, name="xingyu-proc-wait", daemon=True)
    t_out.start()
    t_err.start()
    t_wait.start()

    start_mono = time.monotonic()
    hard_deadline = (start_mono + hard_budget) if hard_budget is not None else None
    grace_sec = max(0.05, float(post_result_grace_sec))
    timed_out_reason = ""
    timed_out_sec = float(idle_budget or hard_budget or 0.0)

    while not proc_exited.is_set():
        wake_event.clear()
        if proc_exited.is_set():
            break

        if abort_check_fn is not None:
            try:
                if abort_check_fn():
                    try:
                        proc.terminate()
                        proc.wait(timeout=1.5)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                    break
            except Exception:
                pass

        now = time.monotonic()
        res_ts = activity["result_ts"]
        if res_ts is not None and now - res_ts >= grace_sec:
            # Release lingering handles after receiving a complete result.
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            break

        if hard_deadline is not None and now >= hard_deadline:
            timed_out_reason = "hard_timeout"
            timed_out_sec = float(hard_budget or 0.0)
            break

        idle_deadline = (activity["last_ts"] + idle_budget) if idle_budget is not None else None
        if idle_deadline is not None and now >= idle_deadline:
            timed_out_reason = "idle_timeout"
            timed_out_sec = float(idle_budget or 0.0)
            break

        deadlines: list[float] = []
        if idle_deadline is not None:
            deadlines.append(idle_deadline)
        if hard_deadline is not None:
            deadlines.append(hard_deadline)
        if res_ts is not None:
            deadlines.append(res_ts + grace_sec)
        if abort_check_fn is not None:
            deadlines.append(now + 2.0)

        if deadlines:
            wait_for = max(0.01, min(deadlines) - now)
            wake_event.wait(timeout=wait_for)
        else:
            wake_event.wait()

    if timed_out_reason:
        x99_stop.set()
        with state_lock:
            pre_err_action = state.current_action
        with io_lock:
            p_out = "".join(stdout_lines)
            p_err = "".join(stderr_chunks)
        label = "hard timeout" if timed_out_reason == "hard_timeout" else "idle timeout (no stream output)"
        dur_label = f"{timed_out_sec:.1f}s" if timed_out_sec < 10 else f"{int(round(timed_out_sec))}s"
        err_msg = f"{label} after {dur_label}"
        err_snap = _emit_snapshot(done=True, error=err_msg)
        if pre_err_action:
            err_snap["last_action"] = pre_err_action
        pub.close(err_snap)
        raise StreamTimeoutError(
            getattr(proc, "args", agent),
            timed_out_sec,
            reason=timed_out_reason,
            partial_stdout=p_out,
            partial_stderr=p_err,
            snapshot=err_snap,
        )

    x99_stop.set()
    t_out.join(timeout=2.0)
    t_err.join(timeout=2.0)
    t_wait.join(timeout=1.0)
    final_snap = _emit_snapshot(done=True)
    pub.close(final_snap)
    with io_lock:
        return "".join(stdout_lines), "".join(stderr_chunks)
