#!/usr/bin/env python3
"""Unit tests for XINGYU 4-Layer Checkpoint Rewind (Git snapshots, CLI JSONL rewind, watermark sync, process abort)."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_rewind as xy_rw  # noqa: E402
import xingyu_sessions as xy_sess  # noqa: E402


def _init_repo(root: Path) -> Path:
    subprocess.run(["git", "init", "-b", "main"], cwd=str(root), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "test"], cwd=str(root), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@local"], cwd=str(root), check=True, capture_output=True)
    (root / "app.py").write_text("v = 1\n", encoding="utf-8")
    (root / "keep.txt").write_text("orig\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=str(root), check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=str(root), check=True, capture_output=True)
    return root


class TestCheckpointRewind(unittest.TestCase):
    def test_git_worktree_snapshot_and_restore_without_index_pollution(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _init_repo(Path(td))
            # Modify a tracked file and create an untracked file.
            (repo / "app.py").write_text("v = 2\n", encoding="utf-8")
            (repo / "good_new.txt").write_text("keep me\n", encoding="utf-8")
            status_before = subprocess.run(
                ["git", "status", "--porcelain"], cwd=str(repo), capture_output=True, text=True
            ).stdout

            snap_sha = xy_rw.capture_worktree_snapshot(repo, label="step-1")
            self.assertEqual(len(snap_sha), 40)
            status_after = subprocess.run(
                ["git", "status", "--porcelain"], cwd=str(repo), capture_output=True, text=True
            ).stdout
            # Snapshots must not alter the index.
            self.assertEqual(status_before, status_after)

            # Simulate edits, deletions and unexpected additions.
            (repo / "app.py").write_text("v = 999 // broken\n", encoding="utf-8")
            (repo / "good_new.txt").unlink()
            (repo / "bad.txt").write_text("oops\n", encoding="utf-8")

            res = xy_rw.restore_worktree_snapshot(repo, snap_sha)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["restored_tree_sha"], snap_sha)
            self.assertEqual(len(res["backup_tree_sha"]), 40)
            self.assertIn("bad.txt", res["removed_files"])

            # Verify exact checkpoint restoration.
            self.assertEqual((repo / "app.py").read_text(encoding="utf-8"), "v = 2\n")
            self.assertEqual((repo / "good_new.txt").read_text(encoding="utf-8"), "keep me\n")
            self.assertFalse((repo / "bad.txt").exists())

            # The backup tree must recover the pre-restore state.
            undo_res = xy_rw.restore_worktree_snapshot(repo, res["backup_tree_sha"])
            self.assertTrue(undo_res["ok"])
            self.assertEqual((repo / "app.py").read_text(encoding="utf-8"), "v = 999 // broken\n")
            self.assertTrue((repo / "bad.txt").exists())

    def test_restore_worktree_snapshot_preserves_ai_journal(self) -> None:
        """Code rewind must preserve project records created after the checkpoint."""
        with tempfile.TemporaryDirectory() as td:
            repo = _init_repo(Path(td))
            (repo / "app.py").write_text("v = 2\n", encoding="utf-8")
            snap_sha = xy_rw.capture_worktree_snapshot(repo, label="before-journal")

            ai_daily = repo / ".ai" / "daily"
            ai_daily.mkdir(parents=True, exist_ok=True)
            record = ai_daily / "2026-12-25-100000-codex-demo.md"
            record.write_text("record\n", encoding="utf-8")
            ai_weekly = repo / ".ai" / "weekly"
            ai_weekly.mkdir(parents=True, exist_ok=True)
            weekly = ai_weekly / "2026-W52.md"
            weekly.write_text("weekly\n", encoding="utf-8")
            (repo / "bad.txt").write_text("oops\n", encoding="utf-8")

            res = xy_rw.restore_worktree_snapshot(repo, snap_sha)
            self.assertTrue(res["ok"], res)
            self.assertIn("bad.txt", res["removed_files"])
            self.assertFalse((repo / "bad.txt").exists())
            self.assertTrue(record.is_file())
            self.assertTrue(weekly.is_file())

    def test_cli_jsonl_watermark_truncate_and_local_rewind_auto_sync(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            reg_path = home / ".xingyu" / "relay-sessions.json"
            claude_proj = home / ".claude" / "projects" / "demo"
            claude_proj.mkdir(parents=True)
            sid = "11111111-2222-3333-4444-555555555555"
            jsonl = claude_proj / f"{sid}.jsonl"
            lines = [json.dumps({"turn": i, "text": f"msg-{i}"}) for i in range(1, 7)]
            jsonl.write_text("\n".join(lines) + "\n", encoding="utf-8")

            with mock.patch.object(xy_sess, "SESSIONS_PATH", reg_path), mock.patch.object(
                xy_rw, "SESSION_BACKUPS_DIR", home / ".xingyu" / "session-backups"
            ):
                xy_sess.save_session_entry("demo:default:claude", sid, room="demo", session_name="default", agent="claude")
                xy_rw.record_step_checkpoint_in_registry(
                    room="demo", session_name="default", agent="claude",
                    native_session_id=sid, message_id="msg-step-1", turn_watermark=2, snapshot_sha="a" * 40,
                )
                xy_rw.record_step_checkpoint_in_registry(
                    room="demo", session_name="default", agent="claude",
                    native_session_id=sid, message_id="msg-step-2", turn_watermark=6, snapshot_sha="b" * 40,
                )

                # A stable watermark must not trigger synchronization.
                calls: list[dict] = []
                no_sync = xy_rw.detect_and_sync_local_cli_rewinds(
                    "http://x/mcp", "pat",
                    mcp_call_fn=lambda u, p, t, a: calls.append(a) or {"ok": True},
                    home_dir=home,
                )
                self.assertEqual(no_sync, [])
                self.assertEqual(calls, [])

                # Simulate a transcript rewind to line two.
                jsonl.write_text("\n".join(lines[:2]) + "\n", encoding="utf-8")
                synced = xy_rw.detect_and_sync_local_cli_rewinds(
                    "http://x/mcp", "pat",
                    mcp_call_fn=lambda u, p, t, a: calls.append(a) or {"ok": True},
                    home_dir=home,
                )
                self.assertEqual(len(synced), 1)
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0]["action"], "rewind_to")
                self.assertEqual(calls[0]["to_message_id"], "msg-step-1")
                self.assertEqual(calls[0]["mode"], "messages_and_docs")

                # Verify truncation and automatic backup.
                jsonl.write_text("\n".join(lines) + "\n", encoding="utf-8")
                rw_res = xy_rw.rewind_local_cli_session(
                    room="demo", session_name="default", agent="claude",
                    native_session_id=sid, target_watermark=3, home_dir=home,
                )
                self.assertEqual(rw_res["strategy"], "jsonl_truncate")
                self.assertEqual(rw_res["before_lines"], 6)
                self.assertEqual(rw_res["after_lines"], 3)
                self.assertTrue(Path(rw_res["backup_path"]).is_file())

    def test_abort_active_running_subprocess(self) -> None:
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        tid = "task-abort-test-1"
        try:
            xy_rw.register_active_proc(tid, room="cf-2291a", session="default", agent="codex", proc=proc)
            killed = xy_rw.abort_tasks([tid])
            self.assertEqual(killed, [tid])
            self.assertTrue(xy_rw.is_task_aborted(tid))
            rc = proc.wait(timeout=3)
            self.assertNotEqual(rc, 0)
        finally:
            xy_rw.unregister_active_proc(tid)
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=2)
            for pipe in (proc.stdout, proc.stderr):
                if pipe is not None:
                    pipe.close()


if __name__ == "__main__":
    unittest.main()
