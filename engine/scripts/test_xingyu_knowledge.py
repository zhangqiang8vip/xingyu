#!/usr/bin/env python3
"""Unit tests for XINGYU Two-Tier Knowledge Flywheel, scoped Brief sync, and merge conflict cleanup."""

from __future__ import annotations

import datetime as _dt
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_context_sync as xy_ctx  # noqa: E402
import xingyu_knowledge as xy_kb  # noqa: E402
import xingyu_merge_gate as xy_mg  # noqa: E402


class TestTwoTierKnowledgeFlywheel(unittest.TestCase):
    def test_noise_filtering_and_sanitization(self) -> None:
        self.assertTrue(xy_kb.is_noise_entry("test", "ok"))
        self.assertTrue(xy_kb.is_noise_entry("[Smoke Test 1/2]", "测试锁是否正常"))
        self.assertFalse(xy_kb.is_noise_entry("幂等键作用域", "按租户隔离幂等键，防止跨租户冲突"))

        line = xy_kb.format_structured_entry(
            "## 幂等键作用域\n换行",
            "- 按租户隔离幂等键\n防止跨租户碰撞",
            reason="多租户安全边界",
            ref="abc1234",
            time_str="18:30",
        )
        self.assertEqual(
            line,
            "- **18:30 | 幂等键作用域 换行**：按租户隔离幂等键 防止跨租户碰撞（依据：多租户安全边界；关联：`abc1234`）",
        )

    def test_ensure_two_tier_spaces_never_writes_doc_to_tier1(self) -> None:
        created_spaces: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "space_list":
                return {"spaces": [{"id": "sp-tier1", "name": "xingyu", "slug": "xingyu"}]}
            if tool == "space_create":
                created_spaces.append(args)
                return {"id": "sp-tier2"}
            raise AssertionError(f"Tier 1 should never create docs during ensure; unexpected tool={tool}")

        res = xy_kb.ensure_project_knowledge("http://x", "pat", "xingyu", call_fn=fake_call)
        self.assertTrue(res["ok"])
        self.assertEqual(res["project_space_id"], "sp-tier1")
        self.assertEqual(res["log_space_id"], "sp-tier2")
        self.assertFalse(res["created_project_space"])
        self.assertTrue(res["created_log_space"])
        self.assertEqual(len(created_spaces), 1)
        self.assertEqual(created_spaces[0]["parent_space_id"], "sp-tier1")
        self.assertEqual(created_spaces[0]["name"], xy_kb.LOG_SUBSPACE_NAME)

    def test_refuse_writing_to_tier1_directly(self) -> None:
        res = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu",
            project_space_id="sp-tier1",
            log_space_id="sp-tier1",
            section_key="adr",
            entry_title="违规写入测试",
            summary="试图直接写入第一层主空间必须被拒绝",
        )
        self.assertFalse(res["ok"])
        self.assertIn("Tier 2", res["error"])

    def test_daily_write_dedup_and_tier1_contradiction_check(self) -> None:
        created_docs: list[dict] = []
        patched_docs: list[dict] = []
        checked_spaces: list[str] = []
        remembered: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                self.assertEqual(args["space_id"], "sp-tier2")
                return {"documents": []}
            if tool == "document_create":
                self.assertEqual(args["space_id"], "sp-tier2")
                created_docs.append(args)
                return {"document_id": "doc-daily-1"}
            if tool == "document_get":
                return {
                    "head_version": 2,
                    "content": "# 2026-12-16 · 作战日志（xingyu）\n## 1. 今日决策 (ADR)\n- **10:00 | 旧条目**：内容（关联：`sha-old`）\n",
                }
            if tool == "knowledge_check_contradictions":
                checked_spaces.append(args["space_id"])
                return {
                    "consistent": False,
                    "contradictions": [{"conflict_reason": "与第一层正式架构规范冲突"}],
                }
            if tool == "document_patch":
                patched_docs.append(args)
                return {"head_version": 3}
            if tool == "memory_remember":
                remembered.append(args)
                return {"ok": True}
            raise AssertionError(f"unexpected tool: {tool}")

        day = _dt.date(2026, 12, 16)
        # 1) Duplicate ref skipped
        dup = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            section_key="adr", entry_title="重复条目", summary="重复内容测试文本", ref="sha-old",
            day=day, call_fn=fake_call,
        )
        self.assertTrue(dup["skipped"])
        self.assertEqual(len(patched_docs), 0)

        # 2) New entry writes to Tier 2 daily doc, checks contradiction against Tier 1, flags conflict & skips memory
        res = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            section_key="adr", entry_title="新方案", summary="改为直接修改生成产物文件", ref="sha-new",
            day=day, remember_key="xingyu:rule-1", call_fn=fake_call,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["tier"], 2)
        self.assertEqual(res["day"], "2026-12-16")
        self.assertEqual(checked_spaces, ["sp-tier1"])
        self.assertIn("⚠️ [与第一层既有规范存在潜在冲突", res["entry"])
        self.assertFalse(res["memory_recorded"])
        self.assertEqual(len(patched_docs), 1)
        self.assertEqual(len(remembered), 0)

    def test_weekly_summary_distills_tier2_daily_logs(self) -> None:
        created_weekly: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                self.assertEqual(args["space_id"], "sp-tier2")
                return {
                    "documents": [
                        {"id": "d1", "slug": "daily-2026-12-15"},
                        {"id": "d2", "slug": "daily-2026-12-16"},
                        {"id": "d-old", "slug": "daily-2026-12-01"},
                    ]
                }
            if tool == "document_get":
                if args["document_id"] == "d1":
                    return {"content": f"## {xy_kb.SECTION_ADR}\n- **14:00 | 决策A**：采用两层空间隔离\n"}
                if args["document_id"] == "d2":
                    return {"content": f"## {xy_kb.SECTION_MILESTONES}\n- **18:00 | 合流**：修复 Windows Relay 参数\n"}
            if tool == "document_create":
                self.assertEqual(args["space_id"], "sp-tier2")
                created_weekly.append(args)
                return {"document_id": "doc-weekly-w51"}
            raise AssertionError(f"unexpected tool: {tool}")

        res = xy_kb.sync_weekly_summary(
            "http://x", "pat", room="xingyu", log_space_id="sp-tier2", week_label="2026-W51", call_fn=fake_call
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["tier"], 2)
        self.assertEqual(res["days_covered"], ["2026-12-15", "2026-12-16"])
        self.assertEqual(len(created_weekly), 1)
        self.assertEqual(created_weekly[0]["slug"], "weekly-2026-W51")
        self.assertIn("2026-12-15 14:00 | 决策A", created_weekly[0]["content_markdown"])
        self.assertIn("2026-12-16 18:00 | 合流", created_weekly[0]["content_markdown"])
        self.assertNotIn("2026-12-01", created_weekly[0]["content_markdown"])

    def test_monthly_summary_only_closed_month_by_default(self) -> None:
        created_monthly: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                self.assertEqual(args["space_id"], "sp-tier2")
                return {
                    "documents": [
                        {"id": "n1", "slug": "daily-2026-11-10"},
                        {"id": "n2", "slug": "daily-2026-11-28"},
                        {"id": "d1", "slug": "daily-2026-12-16"},
                    ]
                }
            if tool == "document_get":
                if args["document_id"] == "n1":
                    return {"content": f"## {xy_kb.SECTION_ADR}\n- **10:00 | 11月决策**：采用 PG18\n"}
                if args["document_id"] == "n2":
                    return {"content": f"## {xy_kb.SECTION_RULES}\n- **17:00 | 11月红线**：禁止直接改生成产物\n"}
            if tool == "document_create":
                self.assertEqual(args["space_id"], "sp-tier2")
                created_monthly.append(args)
                return {"document_id": "doc-monthly-2026-11"}
            raise AssertionError(f"unexpected tool: {tool}")

        today = _dt.date(2026, 12, 16)
        # In-progress month must be skipped unless force=True
        skip = xy_kb.sync_monthly_summary(
            "http://x", "pat", room="xingyu", log_space_id="sp-tier2", month_label="2026-12", today=today, call_fn=fake_call
        )
        self.assertTrue(skip["skipped"])
        self.assertEqual(len(created_monthly), 0)

        # Default summarizes last completed month (2026-11)
        res = xy_kb.sync_monthly_summary(
            "http://x", "pat", room="xingyu", log_space_id="sp-tier2", today=today, call_fn=fake_call
        )
        self.assertTrue(res["ok"])
        self.assertFalse(res["skipped"])
        self.assertEqual(res["month"], "2026-11")
        self.assertEqual(res["days_covered"], ["2026-11-10", "2026-11-28"])
        self.assertEqual(created_monthly[0]["slug"], "monthly-2026-11")
        self.assertIn("2026-11-10 10:00 | 11月决策", created_monthly[0]["content_markdown"])
        self.assertNotIn("2026-12-16", created_monthly[0]["content_markdown"])

    def test_brief_prevents_cross_project_leak_without_space_id(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            (repo / "README.md").write_text("# warroom-lab\nIsolated test repo.\n", encoding="utf-8")

            def fake_mcp(url: str, pat: str, tool: str, args: dict) -> dict:
                if tool == "memory_recall":
                    return {"memories": []}
                if tool == "context_pack":
                    return {
                        "chunks": [
                            {"title": "TrustMore 网关指南", "snippet": "完全不相关的项目内容"},
                            {"title": "warroom-lab 架构", "snippet": "本项目的有效规则"},
                        ],
                        "recent_decisions": [],
                    }
                return {}

            with mock.patch.object(xy_ctx, "_mcp_call", side_effect=fake_mcp):
                brief = xy_ctx.sync_project_brief("http://x", "pat", "warroom-lab", repo, force=True)
            self.assertNotIn("TrustMore", brief)
            self.assertIn("warroom-lab 架构", brief)

    def test_squash_merge_conflict_leaves_clean_worktree(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            def git(*args: str) -> None:
                subprocess.run(["git", *args], cwd=str(repo), check=True, capture_output=True)

            git("init", "-b", "main")
            git("config", "user.name", "test")
            git("config", "user.email", "test@local")
            (repo / "a.txt").write_text("base\n", encoding="utf-8")
            git("add", "a.txt")
            git("commit", "-m", "base")

            git("checkout", "-b", "feat-a")
            (repo / "a.txt").write_text("from-a\n", encoding="utf-8")
            git("commit", "-am", "a")

            git("checkout", "main")
            (repo / "a.txt").write_text("from-main\n", encoding="utf-8")
            git("commit", "-am", "main-change")

            res = xy_mg.squash_merge_branch(repo, "feat-a", target="main")
            self.assertFalse(res["ok"])
            self.assertIn("squash merge conflict", res["error"])
            status = subprocess.run(["git", "status", "--porcelain"], cwd=str(repo), capture_output=True, text=True).stdout.strip()
            self.assertEqual(status, "")


if __name__ == "__main__":
    unittest.main()
