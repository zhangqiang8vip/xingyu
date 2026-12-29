#!/usr/bin/env python3
"""
XINGYU Checkpoint Rewind Local Engine (xingyu_rewind.py)

Recover local work and agent sessions at a checkpoint.
  1. Snapshot the worktree with a separate Git index and preserve HEAD.
     Back up dirty state under refs/xingyu/rewind-backups/ before restoring.
  2. Stop active subprocesses and ignore responses from canceled tasks.
  3. Restore or fork local CLI sessions.
     Back up JSONL transcripts before truncating to a known watermark.
     When a transcript is unavailable, archive the session and pass recovery context.
  4. Detect local rewinds during heartbeats and synchronize room_rewind.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_sessions as xy_sess  # noqa: E402

SESSION_BACKUPS_DIR = Path.home() / ".xingyu" / "session-backups"

_PROC_LOCK = threading.Lock()
_ACTIVE_PROCS: dict[str, dict[str, Any]] = {}
_ABORTED_TASK_IDS: set[str] = set()


# ---------------------------------------------------------------------------
# Process registration and cancellation.
# ---------------------------------------------------------------------------

def register_active_proc(
    task_id: str,
    *,
    room: str,
    session: str,
    agent: str,
    proc: subprocess.Popen,
) -> None:
    if not task_id:
        return
    with _PROC_LOCK:
        _ACTIVE_PROCS[task_id] = {
            "task_id": task_id,
            "room": room,
            "session": session,
            "agent": agent.lower(),
            "proc": proc,
        }


def unregister_active_proc(task_id: str) -> None:
    if not task_id:
        return
    with _PROC_LOCK:
        _ACTIVE_PROCS.pop(task_id, None)


def is_task_aborted(task_id: str) -> bool:
    if not task_id:
        return False
    with _PROC_LOCK:
        return task_id in _ABORTED_TASK_IDS


def list_active_procs() -> list[dict[str, str]]:
    """List active subprocesses, excluding those that have exited."""
    items: list[dict[str, str]] = []
    with _PROC_LOCK:
        for tid, info in list(_ACTIVE_PROCS.items()):
            proc = info.get("proc")
            try:
                if proc is None or proc.poll() is not None:
                    continue
            except Exception:
                continue
            items.append({
                "task_id": str(tid),
                "room": str(info.get("room") or ""),
                "session": str(info.get("session") or ""),
                "agent": str(info.get("agent") or "").lower(),
            })
    return items


def _kill_proc_tree(proc: subprocess.Popen) -> None:
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=8,
            )
            return
        except Exception:
            pass
    try:
        proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def abort_tasks(
    task_ids: list[str] | None = None,
    *,
    room: str = "",
    session: str = "",
) -> list[str]:
    """Stop task process trees by ID or by room and session."""
    id_set = {str(x).strip() for x in (task_ids or []) if str(x).strip()}
    targets: list[tuple[str, subprocess.Popen]] = []
    with _PROC_LOCK:
        for tid in id_set:
            _ABORTED_TASK_IDS.add(tid)
        for tid, info in list(_ACTIVE_PROCS.items()):
            match_by_id = tid in id_set
            match_by_scope = (
                bool(room)
                and info.get("room") == room
                and (not session or info.get("session") == session)
                and not id_set
            )
            if match_by_id or match_by_scope:
                _ABORTED_TASK_IDS.add(tid)
                targets.append((tid, info["proc"]))

    aborted: list[str] = []
    for tid, proc in targets:
        _kill_proc_tree(proc)
        aborted.append(tid)
    return aborted


# ---------------------------------------------------------------------------
# Worktree snapshots and rollback.
# ---------------------------------------------------------------------------

def _git(work_dir: Path, *args: str, env: dict[str, str] | None = None, timeout: int = 20) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(work_dir),
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def _git_bytes(work_dir: Path, *args: str, env: dict[str, str] | None = None, timeout: int = 20) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(work_dir),
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=timeout,
    )


def capture_worktree_snapshot(
    work_dir: Path,
    *,
    label: str = "snapshot",
    ref_prefix: str = "refs/xingyu/snapshots",
) -> str:
    """
    Capture tracked and untracked files without changing the real index or HEAD.
    Anchor the tree with a private commit ref so Git retains it.
    """
    if not work_dir or not work_dir.is_dir():
        return ""
    inside = _git(work_dir, "rev-parse", "--is-inside-work-tree")
    if inside.returncode != 0 or inside.stdout.strip().lower() != "true":
        return ""

    idx_proc = _git(work_dir, "rev-parse", "--git-path", "index")
    if idx_proc.returncode != 0:
        return ""
    real_idx = Path(idx_proc.stdout.strip())
    if not real_idx.is_absolute():
        real_idx = (work_dir / real_idx).resolve()

    tmp_dir = Path(tempfile.mkdtemp(prefix="xy-idx-"))
    try:
        tmp_idx = tmp_dir / "index"
        if real_idx.is_file():
            shutil.copy2(real_idx, tmp_idx)
        env = os.environ.copy()
        env["GIT_INDEX_FILE"] = str(tmp_idx)

        add_res = _git(work_dir, "add", "-A", env=env)
        if add_res.returncode != 0:
            return ""
        wt_res = _git(work_dir, "write-tree", env=env)
        if wt_res.returncode != 0:
            return ""
        tree_sha = wt_res.stdout.strip()
        if not tree_sha:
            return ""

        # Pin the commit under a private ref so Git will retain it.
        head_chk = _git(work_dir, "rev-parse", "--verify", "HEAD")
        ct_args = ["commit-tree", tree_sha, "-m", f"xingyu {label}"]
        if head_chk.returncode == 0 and head_chk.stdout.strip():
            ct_args = ["commit-tree", tree_sha, "-p", head_chk.stdout.strip(), "-m", f"xingyu {label}"]
        ct_res = _git(work_dir, *ct_args)
        if ct_res.returncode == 0 and ct_res.stdout.strip():
            ts = int(time.time() * 1000)
            _git(work_dir, "update-ref", f"{ref_prefix}/{ts}-{tree_sha[:8]}", ct_res.stdout.strip())
        return tree_sha
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def restore_worktree_snapshot(work_dir: Path, target_tree_sha: str) -> dict[str, Any]:
    """
    Back up current changes before restoring the target tree.
    Preserve ignored files, Git state, worktrees and relay logs.
    Project records under .ai/ survive code rewinds.
    """
    target_sha = (target_tree_sha or "").strip()
    if not target_sha:
        return {"ok": False, "error": "target_tree_sha is empty"}
    if not work_dir or not work_dir.is_dir():
        return {"ok": False, "error": f"work_dir not found: {work_dir}"}

    chk = _git(work_dir, "cat-file", "-t", target_sha)
    if chk.returncode != 0 or chk.stdout.strip() != "tree":
        return {"ok": False, "error": f"snapshot tree {target_sha} not found in repo"}

    backup_sha = capture_worktree_snapshot(
        work_dir,
        label="pre-rewind-backup",
        ref_prefix="refs/xingyu/rewind-backups",
    )

    tree_list = _git_bytes(work_dir, "ls-tree", "-r", "-z", "--name-only", target_sha)
    if tree_list.returncode != 0:
        return {"ok": False, "error": "failed to list target snapshot tree"}
    target_files = {
        part.decode("utf-8", "replace")
        for part in tree_list.stdout.split(b"\x00")
        if part
    }

    cur_list = _git_bytes(work_dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    removed: list[str] = []
    if cur_list.returncode == 0:
        for part in cur_list.stdout.split(b"\x00"):
            if not part:
                continue
            rel = part.decode("utf-8", "replace")
            if rel in target_files:
                continue
            if (
                rel.startswith(".git/")
                or rel.startswith(".xingyu-worktrees/")
                or rel.startswith(".xingyu-relay-logs/")
                or rel.startswith(".ai/")
            ):
                continue
            victim = (work_dir / rel).resolve()
            try:
                victim.relative_to(work_dir.resolve())
            except ValueError:
                continue
            if victim.is_file() or victim.is_symlink():
                victim.unlink(missing_ok=True)
                removed.append(rel)

    co_res = _git(work_dir, "checkout", target_sha, "--", ".")
    if co_res.returncode != 0:
        return {
            "ok": False,
            "error": co_res.stderr.strip() or "git checkout snapshot tree failed",
            "backup_tree_sha": backup_sha,
        }
    _git(work_dir, "read-tree", target_sha)

    return {
        "ok": True,
        "restored_tree_sha": target_sha,
        "backup_tree_sha": backup_sha,
        "removed_files": removed,
    }


# ---------------------------------------------------------------------------
# Transcript backups, watermarks and forks.
# ---------------------------------------------------------------------------

def locate_session_jsonl(
    agent: str,
    native_session_id: str,
    *,
    home_dir: Path | None = None,
) -> Path | None:
    """Locate a native JSONL transcript for a supported CLI."""
    sid = (native_session_id or "").strip()
    if not sid:
        return None
    home = home_dir or Path.home()
    a = (agent or "").strip().lower()

    if a == "claude":
        root = home / ".claude" / "projects"
        if root.is_dir():
            for hit in root.glob(f"*/{sid}.jsonl"):
                if hit.is_file():
                    return hit
            for hit in root.glob(f"*/*{sid}*.jsonl"):
                if hit.is_file():
                    return hit
    elif a == "codex":
        sdir = home / ".codex" / "sessions"
        if sdir.is_dir():
            # Codex filenames often include the session UUID.
            for hit in sorted(sdir.rglob(f"*{sid}*.jsonl"), reverse=True):
                if hit.is_file():
                    return hit
            # Fall back to session_meta.id near the beginning of the file.
            for hit in sorted(sdir.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:40]:
                try:
                    with hit.open("r", encoding="utf-8", errors="ignore") as fp:
                        for _ in range(8):
                            ln = fp.readline()
                            if not ln:
                                break
                            obj = json.loads(ln)
                            payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}
                            found_id = str(payload.get("id") or payload.get("session_id") or obj.get("id") or "").strip()
                            if found_id == sid:
                                return hit
                except Exception:
                    continue
    elif a == "grok":
        gdir = home / ".grok" / "sessions"
        if gdir.is_dir():
            for hit in gdir.rglob(f"*{sid}*.jsonl"):
                if hit.is_file():
                    return hit
    return None


def get_session_turn_watermark(
    agent: str,
    native_session_id: str,
    *,
    home_dir: Path | None = None,
) -> int:
    """Count nonempty transcript lines for the current watermark."""
    p = locate_session_jsonl(agent, native_session_id, home_dir=home_dir)
    if not p:
        return 0
    try:
        with p.open("r", encoding="utf-8", errors="ignore") as fp:
            return sum(1 for ln in fp if ln.strip())
    except Exception:
        return 0


def _update_session_registry_entry(skey: str, updater: Callable[[dict[str, Any]], dict[str, Any] | None]) -> None:
    with xy_sess._REGISTRY_LOCK:
        reg = xy_sess._load_registry_unlocked()
        cur = dict(reg.get(skey) or {})
        nxt = updater(cur)
        if nxt is None:
            reg.pop(skey, None)
        else:
            reg[skey] = nxt
        xy_sess._save_registry_unlocked(reg)


def record_step_checkpoint_in_registry(
    *,
    room: str,
    session_name: str,
    agent: str,
    native_session_id: str,
    message_id: str,
    turn_watermark: int,
    snapshot_sha: str,
) -> None:
    """Associate a cloud message ID with the local watermark and snapshot."""
    if not native_session_id or not message_id:
        return
    skey = f"{room}:{session_name}:{agent}"

    def _apply(cur: dict[str, Any]) -> dict[str, Any]:
        cur.setdefault("native_session_id", native_session_id)
        cur["room"] = room
        cur["session"] = session_name
        cur["agent"] = agent
        if turn_watermark > 0:
            cur["last_watermark"] = turn_watermark
        cps = list(cur.get("checkpoints") or [])
        cps.append({
            "message_id": message_id,
            "watermark": int(turn_watermark or 0),
            "snapshot_sha": snapshot_sha or "",
            "at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        })
        cur["checkpoints"] = cps[-25:]
        return cur

    _update_session_registry_entry(skey, _apply)


def rewind_local_cli_session(
    *,
    room: str,
    session_name: str,
    agent: str,
    native_session_id: str = "",
    target_watermark: int = 0,
    checkpoint_summary: str = "",
    home_dir: Path | None = None,
) -> dict[str, Any]:
    """
    Restore the local session at target_watermark.
      For a positive watermark, back up the transcript before truncation
        and remove checkpoints beyond the restored position.
      Otherwise archive the session, reset its slot and store a recovery note.
        Clients with native forks may use --fork-session.
    """
    skey = f"{room}:{session_name}:{agent}"
    entry = xy_sess.get_session_entry(skey) or {}
    sid = (native_session_id or entry.get("native_session_id") or "").strip()
    jsonl_path = locate_session_jsonl(agent, sid, home_dir=home_dir) if sid else None

    if jsonl_path and target_watermark > 0:
        lines = [ln for ln in jsonl_path.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
        if len(lines) > target_watermark:
            backups_dir = (home_dir / ".xingyu" / "session-backups") if home_dir else SESSION_BACKUPS_DIR
            backups_dir.mkdir(parents=True, exist_ok=True)
            ts = int(time.time())
            backup_file = backups_dir / f"{room}_{session_name}_{agent}_{sid}_{ts}.jsonl"
            backup_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
            kept = lines[:target_watermark]
            jsonl_path.write_text("\n".join(kept) + "\n", encoding="utf-8")
            _update_session_registry_entry(
                skey,
                lambda cur: {
                    **cur,
                    "last_watermark": target_watermark,
                    "last_session_backup": str(backup_file),
                    "checkpoints": [
                        c for c in (cur.get("checkpoints") or [])
                        if int(c.get("watermark") or 0) <= target_watermark
                    ],
                },
            )
            return {
                "ok": True,
                "strategy": "jsonl_truncate",
                "jsonl_path": str(jsonl_path),
                "backup_path": str(backup_file),
                "before_lines": len(lines),
                "after_lines": len(kept),
            }
        return {
            "ok": True,
            "strategy": "jsonl_already_at_or_before_target",
            "jsonl_path": str(jsonl_path),
            "after_lines": len(lines),
        }

    # Without a transcript, reset the slot and retain recovery context.
    x99_reset: bool | None = None
    if agent.strip().lower() == "claude-us":
        x99_reset = _reset_claude_us_x99_if_active(sid)

    def _reset_slot(cur: dict[str, Any]) -> dict[str, Any]:
        archived = cur.get("native_session_id") or sid
        if archived:
            cur["previous_session_id"] = archived
        cur.pop("native_session_id", None)
        cur["last_watermark"] = 0
        cur["checkpoints"] = []
        if checkpoint_summary.strip():
            cur["rewind_context_note"] = checkpoint_summary.strip()[:1200]
        return cur

    if entry or sid or checkpoint_summary.strip():
        _update_session_registry_entry(skey, _reset_slot)
    out: dict[str, Any] = {
        "ok": True,
        "strategy": "fresh_branch_with_checkpoint_note",
        "archived_session_id": sid,
    }
    if x99_reset is not None:
        out["x99_reset"] = x99_reset
    return out


def _reset_claude_us_x99_if_active(rewound_sid: str) -> bool:
    """Reset an active Claude ZH session on a best-effort basis."""
    target_sid = (rewound_sid or "").strip()
    if not target_sid:
        return False
    latest_sid = xy_sess.get_latest_agent_session_id("claude-us")
    if not latest_sid or target_sid != latest_sid:
        return False
    base_url = (os.environ.get("CLAUDE_US_URL") or "http://127.0.0.1:18765").strip().rstrip("/")
    try:
        req = urllib.request.Request(
            f"{base_url}/api/agent/new-chat",
            data=b"{}",
            headers={"Content-Type": "application/json", "User-Agent": "XingyuRewind/2.6"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            return resp.status == 200
    except Exception:
        return False


def consume_rewind_context_note(room: str, session_name: str, agent: str) -> str:
    """Return pending recovery context until the next turn succeeds."""
    skey = f"{room}:{session_name}:{agent}"
    entry = xy_sess.get_session_entry(skey) or {}
    return str(entry.get("rewind_context_note") or "").strip()


def clear_rewind_context_note(room: str, session_name: str, agent: str) -> None:
    skey = f"{room}:{session_name}:{agent}"
    entry = xy_sess.get_session_entry(skey)
    if entry and "rewind_context_note" in entry:
        _update_session_registry_entry(
            skey,
            lambda cur: {k: v for k, v in cur.items() if k != "rewind_context_note"},
        )


# ---------------------------------------------------------------------------
# Detect local rewinds and update the cloud watermark.
# ---------------------------------------------------------------------------

def detect_and_sync_local_cli_rewinds(
    url: str,
    pat: str,
    *,
    mcp_call_fn: Callable[[str, str, str, dict[str, Any]], dict[str, Any]],
    rooms_filter: set[str] | None = None,
    home_dir: Path | None = None,
) -> list[dict[str, Any]]:
    """
    Inspect local transcripts during each heartbeat.
    If a transcript shrank after a local rewind, locate the corresponding message
    and synchronize the cloud checkpoint via room_rewind.
    """
    with xy_sess._REGISTRY_LOCK:
        reg = xy_sess._load_registry_unlocked()

    synced: list[dict[str, Any]] = []
    for skey, entry in reg.items():
        room = str(entry.get("room") or "").strip()
        sess = str(entry.get("session") or "default").strip()
        agent = str(entry.get("agent") or "").strip().lower()
        sid = str(entry.get("native_session_id") or "").strip()
        last_wm = int(entry.get("last_watermark") or 0)
        if not room or not agent or not sid or last_wm <= 0:
            continue
        if rooms_filter is not None and room not in rooms_filter:
            continue

        cur_wm = get_session_turn_watermark(agent, sid, home_dir=home_dir)
        if cur_wm <= 0 or cur_wm >= last_wm:
            continue

        checkpoints = sorted(
            list(entry.get("checkpoints") or []),
            key=lambda c: int(c.get("watermark") or 0),
        )
        if not checkpoints:
            continue

        anchor = None
        for cp in checkpoints:
            if int(cp.get("watermark") or 0) <= cur_wm:
                anchor = cp
        if anchor and anchor.get("message_id"):
            payload = {
                "room": room,
                "session": sess,
                "action": "rewind_to",
                "to_message_id": anchor["message_id"],
                "mode": "messages_and_docs",
                "reason": f"local_cli_rewind_detected ({last_wm} -> {cur_wm})",
            }
        else:
            first_id = str(checkpoints[0].get("message_id") or "").strip()
            if not first_id:
                continue
            payload = {
                "room": room,
                "session": sess,
                "action": "retract_one",
                "retract_id": first_id,
                "mode": "messages_and_docs",
                "reason": f"local_cli_rewind_to_start ({last_wm} -> {cur_wm})",
            }

        try:
            res = mcp_call_fn(url, pat, "room_rewind", payload)
            _update_session_registry_entry(
                skey,
                lambda cur: {
                    **cur,
                    "last_watermark": cur_wm,
                    "checkpoints": [
                        c for c in (cur.get("checkpoints") or [])
                        if int(c.get("watermark") or 0) <= cur_wm
                    ],
                },
            )
            synced.append({"session_key": skey, "old_wm": last_wm, "new_wm": cur_wm, "result": res})
        except Exception as exc:
            synced.append({"session_key": skey, "old_wm": last_wm, "new_wm": cur_wm, "error": str(exc)})
    return synced


def apply_pending_rewind_locally(
    *,
    url: str,
    pat: str,
    room: str,
    repo_dir: Path,
    rewind_item: dict[str, Any],
    use_worktree: bool,
    mcp_call_fn: Callable[[str, str, str, dict[str, Any]], dict[str, Any]],
    resolve_work_dir_fn: Callable[[Path, str, str, str], Path],
) -> dict[str, Any]:
    """Stop the task, restore the worktree and session, then acknowledge the rewind."""
    cp_id = str(rewind_item.get("checkpoint_id") or "").strip()
    batch_id = str(rewind_item.get("batch_id") or "").strip()
    sess = str(rewind_item.get("session") or "default").strip() or "default"
    target_agent = str(rewind_item.get("target_agent") or "").strip().lower()
    snapshot_sha = str(rewind_item.get("snapshot_sha") or "").strip()
    turn_watermark = int(rewind_item.get("turn_watermark") or 0)
    native_sid = str(rewind_item.get("native_session_id") or "").strip()
    aborted_ids = [str(x) for x in (rewind_item.get("aborted_ids") or []) if x]

    killed = abort_tasks(aborted_ids, room=room, session=sess)

    git_res: dict[str, Any] = {"skipped": True}
    if snapshot_sha:
        target_dir = (
            resolve_work_dir_fn(repo_dir, room, sess, target_agent)
            if (use_worktree and target_agent)
            else repo_dir
        )
        git_res = restore_worktree_snapshot(target_dir, snapshot_sha)

    cli_res: dict[str, Any] = {"skipped": True}
    if target_agent:
        cli_res = rewind_local_cli_session(
            room=room,
            session_name=sess,
            agent=target_agent,
            native_session_id=native_sid,
            target_watermark=turn_watermark,
            checkpoint_summary=(
                f"[Restored checkpoint batch={batch_id}] Later attempts were reverted."
                + (f" Restored worktree {snapshot_sha[:8]}." if snapshot_sha else "")
            ),
        )

    ack_res: dict[str, Any] = {}
    if cp_id and url and pat:
        summary_parts = [
            f"[Local Rewind Applied | batch={batch_id}]",
            f"killed={len(killed)}",
            f"git_restored={git_res.get('restored_tree_sha', '-')[:8] if git_res.get('ok') else 'no'}",
            f"git_backup={git_res.get('backup_tree_sha', '-')[:8] if git_res.get('backup_tree_sha') else '-'}",
            f"cli_strategy={cli_res.get('strategy', 'none')}",
        ]
        try:
            ack_res = mcp_call_fn(url, pat, "room_post", {
                "room": room,
                "session": sess,
                "from_agent": target_agent or "relay",
                "kind": "status",
                "rewind_ack_id": cp_id,
                "body": " · ".join(summary_parts),
            })
        except Exception as exc:
            ack_res = {"error": str(exc)}

    return {
        "ok": True,
        "checkpoint_id": cp_id,
        "batch_id": batch_id,
        "killed_tasks": killed,
        "git": git_res,
        "cli": cli_res,
        "ack": ack_res,
    }
