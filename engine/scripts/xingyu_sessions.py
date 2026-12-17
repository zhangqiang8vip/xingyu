#!/usr/bin/env python3
"""
XINGYU Unified Session Discovery, Attach & Title Normalizer (xingyu_sessions.py)

Solves two pain points of multi-agent CLI collaboration:
  1. Avoids spawning a brand-new CLI session window every time — discovers existing
     local CLI sessions (claude, codex, agy) for a project directory, supports
     explicit `native_session_id` attach OR automatic topic/tag matching.
  2. Standardizes chaotic AI-generated session titles into one unified format:
        [XY:<room>/<session>] <concise-topic>
     written BOTH to ~/.xingyu/relay-sessions.json AND back to each CLI's native
     session title store (Claude custom-title JSONL, Codex session_index.jsonl,
     Antigravity ConversationService/UpdateConversation).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SESSIONS_PATH = Path.home() / ".xingyu" / "relay-sessions.json"
_REGISTRY_LOCK = threading.Lock()
XY_TITLE_RE = re.compile(r"^\[XY:([^/\]]+)/([^\]]+)\]\s*(.*)$")


def format_unified_title(room: str, session_name: str, topic: str = "", fallback_body: str = "") -> str:
    """Format a standardized War Room session title: [XY:<room>/<session>] <topic>."""
    r = (room or "default").strip()
    s = (session_name or "default").strip()
    raw = (topic or "").strip()
    if raw:
        m = XY_TITLE_RE.match(raw)
        if m:
            raw = m.group(3).strip()
    if not raw and fallback_body:
        first_line = next((ln.strip() for ln in fallback_body.splitlines() if ln.strip()), "")
        first_line = re.sub(r"^[#*\-\s>`]+", "", first_line).strip()
        raw = first_line[:42]
    if not raw:
        raw = s
    raw = re.sub(r"\s+", " ", raw).strip()[:60]
    return f"[XY:{r}/{s}] {raw}"


def parse_xy_title(title: str) -> tuple[str, str, str] | None:
    m = XY_TITLE_RE.match((title or "").strip())
    if not m:
        return None
    return m.group(1).strip(), m.group(2).strip(), m.group(3).strip()


def _norm_path(p: str | Path) -> str:
    if not p:
        return ""
    try:
        return os.path.normcase(os.path.normpath(os.path.abspath(str(p)))).rstrip("\\/")
    except Exception:
        return str(p).lower().rstrip("\\/")


def _cwd_matches_repo(cwd: str, repo_dir: Path) -> bool:
    if not cwd:
        return False
    nc = _norm_path(cwd)
    nr = _norm_path(repo_dir)
    if nc == nr:
        return True
    # Also match git worktrees created under <repo_dir>/.xingyu-worktrees/...
    wt_prefix = nr + os.sep + ".xingyu-worktrees"
    if nc.startswith(wt_prefix + os.sep) or nc == wt_prefix:
        return True
    return False


# ---------------------------------------------------------------------------
# Unified local registry (~/.xingyu/relay-sessions.json)
# Backward-compatible with legacy {key: "sid"} string values.
# ---------------------------------------------------------------------------

def _load_registry_unlocked() -> dict[str, dict]:
    if not SESSIONS_PATH.exists():
        return {}
    try:
        raw = json.loads(SESSIONS_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    out: dict[str, dict] = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(v, str) and v.strip():
                out[k] = {"native_session_id": v.strip()}
            elif isinstance(v, dict) and v.get("native_session_id"):
                out[k] = v
    return out


def _save_registry_unlocked(data: dict[str, dict]) -> None:
    SESSIONS_PATH.parent.mkdir(parents=True, exist_ok=True)
    SESSIONS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def get_session_entry(session_key: str) -> dict | None:
    with _REGISTRY_LOCK:
        return _load_registry_unlocked().get(session_key)


def get_saved_session(session_key: str) -> str | None:
    entry = get_session_entry(session_key)
    return (entry or {}).get("native_session_id") or None


def get_latest_agent_session_id(agent: str) -> str | None:
    """返回指定 CLI 最近一次写入注册表的 native_session_id，用于判断单窗口外部桥接（如 claude-us）是否仍处于同一会话上下文。"""
    target = (agent or "").strip().lower()
    if not target:
        return None
    with _REGISTRY_LOCK:
        data = _load_registry_unlocked()
    latest_ts = ""
    latest_sid: str | None = None
    for entry in data.values():
        if not isinstance(entry, dict):
            continue
        if str(entry.get("agent") or "").strip().lower() != target:
            continue
        sid = str(entry.get("native_session_id") or "").strip()
        if not sid:
            continue
        ts = str(entry.get("updated_at") or entry.get("attached_at") or "")
        if latest_sid is None or ts >= latest_ts:
            latest_ts = ts
            latest_sid = sid
    return latest_sid


def save_session_entry(
    session_key: str,
    native_session_id: str | None,
    *,
    room: str = "",
    session_name: str = "",
    agent: str = "",
    unified_title: str = "",
    original_title: str = "",
    cwd: str = "",
) -> dict | None:
    if not native_session_id:
        return None
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    with _REGISTRY_LOCK:
        data = _load_registry_unlocked()
        prev = data.get(session_key, {})
        entry = {
            "native_session_id": native_session_id,
            "room": room or prev.get("room", ""),
            "session": session_name or prev.get("session", ""),
            "agent": agent or prev.get("agent", ""),
            "unified_title": unified_title or prev.get("unified_title", ""),
            "original_title": original_title or prev.get("original_title", ""),
            "cwd": cwd or prev.get("cwd", ""),
            "attached_at": prev.get("attached_at") or now_iso,
            "updated_at": now_iso,
        }
        data[session_key] = entry
        _save_registry_unlocked(data)
        return entry


# ---------------------------------------------------------------------------
# Local CLI Session Scanners (Claude Code, Codex, Antigravity)
# ---------------------------------------------------------------------------

def _scan_claude_sessions(repo_dir: Path, limit: int = 20) -> list[dict]:
    root = Path.home() / ".claude" / "projects"
    if not root.is_dir():
        return []
    results: list[dict] = []
    files = sorted(
        (Path(p) for p in glob.glob(str(root / "*" / "*.jsonl"))),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for fpath in files:
        if len(results) >= limit:
            break
        sid = fpath.stem
        cwd = ""
        custom_title = ""
        ai_title = ""
        first_prompt = ""
        try:
            with fpath.open("r", encoding="utf-8", errors="ignore") as fp:
                for idx, line in enumerate(fp):
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not cwd and isinstance(obj.get("cwd"), str):
                        cwd = obj["cwd"]
                    if not sid and isinstance(obj.get("sessionId"), str):
                        sid = obj["sessionId"]
                    t = obj.get("type")
                    if t == "custom-title" and isinstance(obj.get("customTitle"), str):
                        custom_title = obj["customTitle"].strip()
                    elif t == "ai-title" and isinstance(obj.get("aiTitle"), str):
                        ai_title = obj["aiTitle"].strip()
                    elif not first_prompt and t == "user":
                        msg = obj.get("message")
                        if isinstance(msg, dict):
                            content = msg.get("content")
                            if isinstance(content, str):
                                first_prompt = content.strip()[:120]
                            elif isinstance(content, list):
                                for part in content:
                                    if isinstance(part, dict) and part.get("type") == "text":
                                        first_prompt = str(part.get("text", "")).strip()[:120]
                                        break
                    # Stop scanning huge transcripts once we have cwd & first prompt,
                    # unless we still want trailing custom-title (checked from tail below).
                    if idx > 80 and cwd and first_prompt:
                        break
            # Check tail of file for the latest custom-title / ai-title record
            size = fpath.stat().st_size
            if size > 0:
                with fpath.open("rb") as bfp:
                    bfp.seek(max(0, size - 16384))
                    tail = bfp.read().decode("utf-8", errors="ignore")
                for line in tail.splitlines():
                    if '"custom-title"' in line or '"ai-title"' in line:
                        try:
                            obj = json.loads(line)
                            if obj.get("type") == "custom-title" and obj.get("customTitle"):
                                custom_title = str(obj["customTitle"]).strip()
                            elif obj.get("type") == "ai-title" and obj.get("aiTitle"):
                                ai_title = str(obj["aiTitle"]).strip()
                        except Exception:
                            pass
        except Exception:
            continue
        if not _cwd_matches_repo(cwd, repo_dir):
            continue
        title = custom_title or ai_title or first_prompt or "(untitled)"
        mtime = datetime.fromtimestamp(fpath.stat().st_mtime, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        results.append({
            "agent": "claude",
            "id": sid,
            "title": title,
            "xy_tagged": bool(parse_xy_title(title)),
            "cwd": cwd,
            "updated_at": mtime,
            "snippet": first_prompt[:120],
        })
    return results


def _load_codex_index() -> dict[str, dict]:
    idx_path = Path.home() / ".codex" / "session_index.jsonl"
    out: dict[str, dict] = {}
    if not idx_path.is_file():
        return out
    try:
        with idx_path.open("r", encoding="utf-8", errors="ignore") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    sid = str(obj.get("id") or "").strip()
                    if sid:
                        out[sid] = {
                            "thread_name": str(obj.get("thread_name") or "").strip(),
                            "updated_at": str(obj.get("updated_at") or "").strip(),
                        }
                except json.JSONDecodeError:
                    continue
    except Exception:
        pass
    return out


def _scan_codex_sessions(repo_dir: Path, limit: int = 20) -> list[dict]:
    sdir = Path.home() / ".codex" / "sessions"
    if not sdir.is_dir():
        return []
    index = _load_codex_index()
    files = sorted(
        (Path(p) for p in glob.glob(str(sdir / "**" / "*.jsonl"), recursive=True)),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    results: list[dict] = []
    seen_ids: set[str] = set()
    for fpath in files:
        if len(results) >= limit:
            break
        sid = ""
        cwd = ""
        snippet = ""
        try:
            with fpath.open("r", encoding="utf-8", errors="ignore") as fp:
                for idx in range(40):
                    line = fp.readline()
                    if not line:
                        break
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    t = obj.get("type")
                    payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}
                    if t == "session_meta":
                        sid = str(payload.get("id") or payload.get("session_id") or sid).strip()
                        cwd = str(payload.get("cwd") or cwd).strip()
                    elif not snippet and t == "event_msg" and payload.get("type") == "user_message":
                        snippet = str(payload.get("message") or "").strip()[:120]
                    if sid and cwd and snippet:
                        break
        except Exception:
            continue
        if not sid or sid in seen_ids or not _cwd_matches_repo(cwd, repo_dir):
            continue
        seen_ids.add(sid)
        idx_entry = index.get(sid, {})
        title = idx_entry.get("thread_name") or snippet or "(untitled)"
        updated = idx_entry.get("updated_at") or datetime.fromtimestamp(
            fpath.stat().st_mtime, tz=timezone.utc
        ).isoformat().replace("+00:00", "Z")
        results.append({
            "agent": "codex",
            "id": sid,
            "title": title,
            "xy_tagged": bool(parse_xy_title(title)),
            "cwd": cwd,
            "updated_at": updated,
            "snippet": snippet,
        })
    return results


def _agy_api_call(method: str, body: dict) -> dict | None:
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    if not addr or not csrf:
        return None
    url = f"http://{addr}/product.v1.ConversationService/{method}"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrf,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8", "replace"))
    except Exception:
        return None


def _scan_agy_sessions(limit: int = 15) -> list[dict]:
    req_body: dict = {"pageSize": limit, "includeArchived": False}
    proj_id = os.environ.get("ANTIGRAVITY_PROJECT_ID", "").strip()
    if proj_id:
        req_body["projectId"] = proj_id
    data = _agy_api_call("ListConversations", req_body)
    if not data or not isinstance(data.get("conversations"), list):
        return []
    out: list[dict] = []
    for c in data["conversations"]:
        cid = str(c.get("id") or "").strip()
        if not cid:
            continue
        ann = c.get("annotations") or {}
        st = c.get("state") or {}
        title = str(ann.get("title") or st.get("summary") or "(untitled)").strip()
        out.append({
            "agent": "agy",
            "id": cid,
            "title": title,
            "xy_tagged": bool(parse_xy_title(title)),
            "cwd": "",
            "updated_at": str(st.get("updateTime") or ""),
            "snippet": str(st.get("summary") or "")[:120],
        })
    return out


def discover_sessions(repo_dir: Path, agents: list[str] | None = None, limit: int = 15) -> list[dict]:
    """Discover existing local CLI sessions associated with repo_dir."""
    wanted = {a.strip().lower() for a in (agents or ["claude", "codex", "agy"]) if a.strip()}
    found: list[dict] = []
    if "claude" in wanted:
        found.extend(_scan_claude_sessions(repo_dir, limit=limit))
    if "codex" in wanted:
        found.extend(_scan_codex_sessions(repo_dir, limit=limit))
    if "agy" in wanted:
        found.extend(_scan_agy_sessions(limit=min(limit, 10)))

    # Overlay any unified titles from ~/.xingyu/relay-sessions.json
    with _REGISTRY_LOCK:
        reg = _load_registry_unlocked()
    by_sid = {
        (v.get("agent", ""), v.get("native_session_id", "")): v
        for v in reg.values()
        if isinstance(v, dict)
    }
    for item in found:
        meta = by_sid.get((item["agent"], item["id"]))
        if meta and meta.get("unified_title") and not item["xy_tagged"]:
            item["title"] = meta["unified_title"]
            item["xy_tagged"] = True
            item["room"] = meta.get("room", "")
            item["session"] = meta.get("session", "")

    found.sort(key=lambda x: x.get("updated_at") or "", reverse=True)
    return found[:limit]


# ---------------------------------------------------------------------------
# Native Title Renaming (Safe, Append-Only / Official API)
# ---------------------------------------------------------------------------

def rename_native_session(agent: str, native_session_id: str, unified_title: str, room: str = "") -> tuple[bool, str]:
    """Rename a session in the native CLI's own store so the user sees the unified title everywhere."""
    a = agent.strip().lower()
    sid = (native_session_id or "").strip()
    if not sid or not unified_title.strip():
        return False, "missing session_id or title"

    if a == "claude":
        if re.search(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff01-\uff5e]", unified_title):
            return False, "skipped Chinese custom-title for claude (english-only policy)"
        root = Path.home() / ".claude" / "projects"
        matches = glob.glob(str(root / "*" / f"{sid}.jsonl")) if root.is_dir() else []
        if not matches:
            return False, "claude jsonl not found yet (will apply via --name on next run)"
        record = json.dumps(
            {"type": "custom-title", "customTitle": unified_title, "sessionId": sid},
            ensure_ascii=False,
        )
        try:
            with open(matches[0], "a", encoding="utf-8") as fp:
                fp.write("\n" + record + "\n")
            return True, f"claude custom-title appended to {Path(matches[0]).name}"
        except Exception as exc:
            return False, f"claude rename error: {exc}"

    if a == "codex":
        idx_path = Path.home() / ".codex" / "session_index.jsonl"
        idx_path.parent.mkdir(parents=True, exist_ok=True)
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        record = json.dumps(
            {"id": sid, "thread_name": unified_title, "updated_at": now_iso},
            ensure_ascii=False,
        )
        try:
            with idx_path.open("a", encoding="utf-8") as fp:
                fp.write(record + "\n")
            return True, "codex session_index.jsonl updated"
        except Exception as exc:
            return False, f"codex rename error: {exc}"

    if a == "agy":
        tags = ["xingyu"] + ([room] if room else [])
        res = _agy_api_call(
            "UpdateConversation",
            {"conversationId": sid, "annotations": {"title": unified_title, "tags": tags}},
        )
        if res is not None:
            return True, "agy ConversationService/UpdateConversation updated"
        return False, "agy ConversationService env not present (title stored in XINGYU registry)"

    return False, f"{a} has no local title store (title stored in XINGYU registry)"


# ---------------------------------------------------------------------------
# Auto-Matching & Attachment Workflow
# ---------------------------------------------------------------------------

def _tokenize(text: str) -> set[str]:
    low = (text or "").lower()
    tokens: set[str] = set(re.findall(r"[a-z0-9_]{2,}", low))
    # Chinese character bigrams + single Hanzi for CJK topic matching
    cjk_runs = re.findall(r"[\u4e00-\u9fff]+", low)
    for run in cjk_runs:
        if len(run) == 1:
            tokens.add(run)
        else:
            for i in range(len(run) - 1):
                tokens.add(run[i : i + 2])
    return tokens


def match_existing_session(
    repo_dir: Path,
    agent: str,
    room: str,
    session_name: str,
    query_text: str = "",
) -> tuple[dict | None, str]:
    """
    Find an existing local CLI session to attach to (room, session_name, agent):
      1. Exact [XY:<room>/<session>] tag match (highest confidence, automatic).
      2. Keyword/topic overlap match against existing session titles & snippets.
    """
    candidates = discover_sessions(repo_dir, agents=[agent], limit=30)
    if not candidates:
        return None, "no_local_sessions"

    # Priority 1: Exact [XY:<room>/<session>] unified tag match
    for c in candidates:
        parsed = parse_xy_title(c.get("title", ""))
        if parsed and parsed[0].lower() == room.lower() and parsed[1].lower() == session_name.lower():
            return c, "exact_xy_tag"

    # Priority 2: Topic/keyword overlap on untagged sessions
    q_tokens = _tokenize(f"{session_name} {query_text}")
    if not q_tokens:
        return None, "empty_query"

    scored: list[tuple[float, dict]] = []
    for c in candidates:
        # Don't steal a session already tagged for a DIFFERENT (room/session)
        parsed = parse_xy_title(c.get("title", ""))
        if parsed and (parsed[0].lower() != room.lower() or parsed[1].lower() != session_name.lower()):
            continue
        c_tokens = _tokenize(f"{c.get('title', '')} {c.get('snippet', '')}")
        if not c_tokens:
            continue
        overlap = len(q_tokens & c_tokens)
        if overlap == 0:
            continue
        score = overlap / max(1, min(len(q_tokens), len(c_tokens)))
        scored.append((score, c))

    if not scored:
        return None, "no_topic_match"

    scored.sort(key=lambda x: x[0], reverse=True)
    best_score, best = scored[0]
    second_score = scored[1][0] if len(scored) > 1 else 0.0
    if best_score >= 0.30 and (best_score >= second_score + 0.10 or best_score >= 0.60):
        return best, f"topic_match(score={best_score:.2f})"
    return None, f"ambiguous_or_low_score(best={best_score:.2f})"


def resolve_session_for_dispatch(
    *,
    room: str,
    session_name: str,
    agent: str,
    repo_dir: Path,
    explicit_native_id: str = "",
    session_title: str = "",
    auto_attach: bool = False,
    task_body: str = "",
) -> dict:
    """
    Resolve which native CLI session_id to use for a War Room dispatch,
    and normalize its title into [XY:<room>/<session>] <topic>.
    """
    skey = f"{room}:{session_name}:{agent}"
    unified_title = format_unified_title(room, session_name, session_title, task_body)

    # 1. Explicit native_session_id attach
    if explicit_native_id.strip():
        sid = explicit_native_id.strip()
        renamed, rename_note = rename_native_session(agent, sid, unified_title, room=room)
        save_session_entry(
            skey,
            sid,
            room=room,
            session_name=session_name,
            agent=agent,
            unified_title=unified_title,
            cwd=str(repo_dir),
        )
        return {
            "native_session_id": sid,
            "unified_title": unified_title,
            "resolution": "explicit_attach",
            "renamed": renamed,
            "rename_note": rename_note,
        }

    # 2. Existing binding in ~/.xingyu/relay-sessions.json
    existing = get_session_entry(skey)
    if existing and existing.get("native_session_id"):
        sid = existing["native_session_id"]
        final_title = unified_title if session_title.strip() else (existing.get("unified_title") or unified_title)
        renamed, rename_note = (False, "kept_existing_title")
        if session_title.strip() and final_title != existing.get("unified_title"):
            renamed, rename_note = rename_native_session(agent, sid, final_title, room=room)
            save_session_entry(skey, sid, room=room, session_name=session_name, agent=agent, unified_title=final_title, cwd=str(repo_dir))
        return {
            "native_session_id": sid,
            "unified_title": final_title,
            "resolution": "registry_reuse",
            "renamed": renamed,
            "rename_note": rename_note,
        }

    # 3. Auto-discover by exact [XY:<room>/<session>] tag (always) or topic match (when auto_attach=True)
    matched, reason = match_existing_session(
        repo_dir,
        agent,
        room,
        session_name,
        query_text=f"{session_title} {task_body[:200]}" if auto_attach else "",
    )
    if matched and (reason == "exact_xy_tag" or auto_attach):
        sid = matched["id"]
        orig_title = matched.get("title", "")
        renamed, rename_note = rename_native_session(agent, sid, unified_title, room=room)
        save_session_entry(
            skey,
            sid,
            room=room,
            session_name=session_name,
            agent=agent,
            unified_title=unified_title,
            original_title=orig_title,
            cwd=str(repo_dir),
        )
        return {
            "native_session_id": sid,
            "unified_title": unified_title,
            "original_title": orig_title,
            "resolution": f"auto_attach:{reason}",
            "renamed": renamed,
            "rename_note": rename_note,
        }

    # 4. Brand-new session (relay will capture the returned session_id and rename it immediately after turn 1)
    return {
        "native_session_id": None,
        "unified_title": unified_title,
        "resolution": "new_session",
        "renamed": False,
        "rename_note": "will_rename_after_first_turn",
    }


def compact_sessions_for_heartbeat(repo_dir: Path, agents: list[str], limit: int = 10) -> list[dict]:
    """Return a slim, token-friendly list of local CLI sessions for War Room heartbeat metadata."""
    sessions = discover_sessions(repo_dir, agents=agents, limit=limit)
    return [
        {
            "agent": s["agent"],
            "id": s["id"],
            "title": s["title"][:80],
            "xy_tagged": s["xy_tagged"],
            "updated_at": s["updated_at"],
        }
        for s in sessions
    ]


# ---------------------------------------------------------------------------
# Standalone CLI for manual inspection / attach / rename
# ---------------------------------------------------------------------------

def main() -> int:
    p = argparse.ArgumentParser(description="XINGYU Local CLI Session Discovery, Attach & Unified Renamer")
    sub = p.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="List existing local CLI sessions for a project directory")
    p_list.add_argument("--dir", default=".", help="Project directory")
    p_list.add_argument("--agents", default="claude,codex,agy", help="Comma-separated agents to scan")
    p_list.add_argument("--limit", type=int, default=20)

    p_att = sub.add_parser("attach", help="Attach a specific native session_id to a War Room & unify its title")
    p_att.add_argument("--room", required=True)
    p_att.add_argument("--session", default="default")
    p_att.add_argument("--agent", required=True, choices=["claude", "claude-us", "codex", "agy", "grok", "gemini"])
    p_att.add_argument("--id", required=True, dest="native_id")
    p_att.add_argument("--title", default="", help="Concise topic for [XY:<room>/<session>] <title>")
    p_att.add_argument("--dir", default=".")

    p_auto = sub.add_parser("auto-attach", help="Auto-find a matching local session, attach it & unify its title")
    p_auto.add_argument("--room", required=True)
    p_auto.add_argument("--session", required=True)
    p_auto.add_argument("--agent", required=True, choices=["claude", "codex", "agy"])
    p_auto.add_argument("--query", default="", help="Keywords to match against existing titles/snippets")
    p_auto.add_argument("--title", default="", help="Concise unified title after joining")
    p_auto.add_argument("--dir", default=".")

    args = p.parse_args()
    repo_dir = Path(args.dir).resolve()

    if args.cmd == "list":
        agents = [a.strip().lower() for a in args.agents.split(",") if a.strip()]
        items = discover_sessions(repo_dir, agents=agents, limit=args.limit)
        print(json.dumps({"dir": str(repo_dir), "count": len(items), "sessions": items}, ensure_ascii=False, indent=2))
        return 0

    if args.cmd == "attach":
        res = resolve_session_for_dispatch(
            room=args.room,
            session_name=args.session,
            agent=args.agent,
            repo_dir=repo_dir,
            explicit_native_id=args.native_id,
            session_title=args.title,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    if args.cmd == "auto-attach":
        res = resolve_session_for_dispatch(
            room=args.room,
            session_name=args.session,
            agent=args.agent,
            repo_dir=repo_dir,
            session_title=args.title or args.query,
            auto_attach=True,
            task_body=args.query,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
