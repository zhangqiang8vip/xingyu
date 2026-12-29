#!/usr/bin/env python3
"""Unit tests for XINGYU Two-Tier Scale-Ready Knowledge Flywheel (raw/daily/weekly/monthly)."""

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
    def test_legacy_log_keeps_its_heading_and_rolls_up(self) -> None:
        old = "1. \u4eca\u65e5\u51b3\u7b56 (ADR)"
        body = f"## {old}\n- Use a per-tenant key.\n"
        self.assertEqual(xy_kb._stored_heading(body, xy_kb.SECTION_ADR), old)
        self.assertEqual(xy_kb._extract_section_entries(body)[xy_kb.SECTION_ADR], ["- Use a per-tenant key."])
        self.assertIn("## 1. Decisions (ADR)", xy_kb.build_raw_note_markdown("demo", "2026-12-29", "agent"))

    def test_noise_filtering_and_anchored_format(self) -> None:
        self.assertTrue(xy_kb.is_noise_entry("test", "ok"))
        self.assertTrue(xy_kb.is_noise_entry("[Smoke Test 1/2]", "Test lock behavior"))
        self.assertFalse(xy_kb.is_noise_entry("Idempotency scope", "Scope idempotency by tenant， to prevent conflicts"))

        block = xy_kb.format_structured_entry(
            "## Idempotency scope\nnewline",
            "- Scope idempotency by tenant\nprevent collisions",
            section_heading=xy_kb.SECTION_ADR,
            entry_id="ADR-20261216-01",
            agent="codex",
            module="quota-ledger",
            tags="idempotency,concurrency",
            anchors="src/QuotaLedger.java#L78-L94,IDEMPOTENCY_CONFLICT",
            reason="Tenant isolation",
            ref="1f913fd",
            raw_slug="raw-2026-12-16-codex",
            day_str="2026-12-16",
            time_str="18:30",
        )
        self.assertIn("### [ADR-20261216-01] Idempotency scope newline", block)
        self.assertIn("`#idempotency` `#concurrency`", block)
        self.assertIn("`src/QuotaLedger.java#L78-L94` · `IDEMPOTENCY_CONFLICT`", block)
        self.assertIn("`raw:raw-2026-12-16-codex`", block)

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
        self.assertEqual(created_spaces[0]["parent_space_id"], "sp-tier1")

    def test_lab_projects_reuse_hierarchy_and_ignore_unrelated_spaces(self) -> None:
        spaces = []

        def call(url, pat, tool, args):
            if tool == "space_list":
                return {"spaces": list(spaces)}
            self.assertEqual(tool, "space_create")
            item = dict(args, id=str(len(spaces) + 1))
            spaces.append(item)
            return item

        def ensure(room, create=True):
            return xy_kb.ensure_project_knowledge("http://x", "pat", room, auto_create=create, call_fn=call)

        self.assertFalse(ensure("alpha", False)["ok"])
        self.assertEqual(spaces, [])
        self.assertTrue(ensure("alpha")["ok"])
        self.assertEqual([s["name"] for s in spaces], ["War Room", "alpha", "War Room · Automatic records"])
        self.assertEqual([s.get("parent_space_id") for s in spaces], [None, "1", "2"])
        spaces.extend([{"id": "private", "name": "beta", "slug": "personal"},
                       {"id": "other", "parent_space_id": "private", "slug": "beta-war-room-log"}])
        self.assertEqual(ensure("beta")["log_space_id"], "7")
        self.assertEqual(spaces[5]["parent_space_id"], "1")
        self.assertEqual(spaces[6]["parent_space_id"], "6")
        self.assertEqual(ensure("alpha")["log_space_id"], "3")
        self.assertEqual(ensure("beta")["log_space_id"], "7")
        self.assertEqual(len(spaces), 7)

    def test_missing_lab_id_never_creates_top_level_project(self) -> None:
        call = mock.Mock(side_effect=[{"spaces": []}, {}])
        self.assertFalse(xy_kb.ensure_project_knowledge("http://x", "pat", "alpha", call_fn=call)["ok"])
        self.assertEqual(call.call_count, 2)

    def test_refuse_writing_to_tier1_directly(self) -> None:
        res = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier1",
            section_key="adr", entry_title="Invalid write", summary="Reject direct writes to Tier 1",
        )
        self.assertFalse(res["ok"])
        self.assertIn("Tier 2", res["error"])

    def test_per_agent_raw_note_and_curator_daily_consolidation_with_relations(self) -> None:
        created_docs: list[dict] = []
        relations: list[dict] = []
        codex_md = xy_kb.build_raw_note_markdown("xingyu", "2026-12-16", "codex")
        self.assertIn("vectorize: false", codex_md)

        codex_entry = xy_kb.format_structured_entry(
            "Tenant-specific idempotency",
            "Replay the same amount and reject a changed amount",
            section_heading=xy_kb.SECTION_ADR,
            agent="codex",
            module="quota-ledger",
            anchors="src/QuotaLedger.java#L78",
            ref="1f913fd",
            raw_slug="raw-2026-12-16-codex",
            day_str="2026-12-16",
            time_str="18:10",
        )
        grok_entry = xy_kb.format_structured_entry(
            "Crash between debit and audit",
            "A failure in auditLog.add leaves an unaudited debit",
            section_heading=xy_kb.SECTION_RULES,
            agent="grok",
            module="quota-ledger",
            anchors="src/QuotaLedger.java#L89-L92",
            ref="ae861bf",
            raw_slug="raw-2026-12-16-grok",
            day_str="2026-12-16",
            time_str="18:12",
        )

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                self.assertEqual(args["space_id"], "sp-tier2")
                return {
                    "documents": [
                        {"id": "raw-c", "slug": "raw-2026-12-16-codex"},
                        {"id": "raw-g", "slug": "raw-2026-12-16-grok"},
                    ]
                }
            if tool == "document_get":
                if args["document_id"] == "raw-c":
                    return {"content_markdown": f"## {xy_kb.SECTION_ADR}\n\n{codex_entry}\n"}
                if args["document_id"] == "raw-g":
                    return {"content_markdown": f"## {xy_kb.SECTION_RULES}\n\n{grok_entry}\n"}
            if tool == "document_create":
                self.assertEqual(args["space_id"], "sp-tier2")
                created_docs.append(args)
                return {"document_id": "doc-daily-16"}
            if tool == "relation_create":
                relations.append(args)
                return {"ok": True}
            raise AssertionError(f"unexpected tool: {tool}")

        res = xy_kb.consolidate_daily_from_raw(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            day=_dt.date(2026, 12, 16), call_fn=fake_call,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["agents_consolidated"], ["codex", "grok"])
        self.assertEqual(res["counts"][xy_kb.SECTION_ADR], 1)
        self.assertEqual(res["counts"][xy_kb.SECTION_RULES], 1)
        self.assertEqual(len(relations), 2)
        self.assertEqual(relations[0]["relation_type"], "derived")
        self.assertEqual(relations[0]["source_document_id"], "doc-daily-16")
        self.assertTrue(relations[0]["target_uri"].startswith("xingyu://documents/"))
        daily_md = created_docs[0]["content_markdown"]
        self.assertIn("vectorize: true", daily_md)
        self.assertIn("`raw:raw-2026-12-16-codex`", daily_md)
        self.assertIn("`raw:raw-2026-12-16-grok`", daily_md)

    def test_daily_write_dedup_and_tier1_contradiction_check(self) -> None:
        patched_docs: list[dict] = []
        checked_spaces: list[str] = []
        remembered: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                return {"documents": []}
            if tool == "document_create":
                self.assertEqual(args["space_id"], "sp-tier2")
                return {"document_id": "doc-daily-1"}
            if tool == "document_get":
                return {
                    "head_version": 2,
                    "content_markdown": "# 2026-12-16\n## 1. Decisions (ADR)\n- **10:00 | Previous entry**: Content(`ref:sha-old`)\n",
                }
            if tool == "knowledge_check_contradictions":
                checked_spaces.append(args["space_id"])
                return {
                    "consistent": False,
                    "contradictions": [{"conflict_reason": "Tier 1 conflict"}],
                }
            if tool == "document_patch":
                patched_docs.append(args)
                return {"head_version": 3}
            if tool == "memory_remember":
                remembered.append(args)
                return {"ok": True}
            raise AssertionError(f"unexpected tool: {tool}")

        day = _dt.date(2026, 12, 16)
        dup = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            section_key="adr", entry_title="Duplicate", summary="Duplicate content sample", ref="sha-old",
            day=day, call_fn=fake_call,
        )
        self.assertTrue(dup["skipped"])

        res = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            section_key="adr", entry_title="New proposal", summary="Edit generated files directly", ref="sha-new",
            day=day, remember_key="xingyu:rule-1", call_fn=fake_call,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(checked_spaces, ["sp-tier1"])
        self.assertIn("⚠️ Review potential conflict with Tier 1 policy", res["entry"])
        self.assertFalse(res["memory_recorded"])
        self.assertEqual(len(patched_docs), 1)
        self.assertEqual(len(remembered), 0)

    def test_weekly_and_closed_monthly_preserve_anchored_blocks(self) -> None:
        created_weekly: list[dict] = []
        created_monthly: list[dict] = []
        anchored = xy_kb.format_structured_entry(
            "Partition PG18",
            "Partition by project and time without indexing raw notes",
            section_heading=xy_kb.SECTION_ADR,
            agent="agy",
            module="storage",
            anchors="engine/migrations/0007.sql",
            ref="aa11bb2",
            raw_slug="raw-2026-11-28-agy",
            day_str="2026-11-28",
            time_str="15:00",
        )

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                return {
                    "documents": [
                        {"id": "n1", "slug": "daily-2026-11-28"},
                        {"id": "d1", "slug": "daily-2026-12-16"},
                    ]
                }
            if tool == "document_get":
                if args["document_id"] == "n1":
                    return {"content_markdown": f"## {xy_kb.SECTION_ADR}\n\n{anchored}\n"}
                if args["document_id"] == "d1":
                    return {"content_markdown": f"## {xy_kb.SECTION_MILESTONES}\n- (No integration milestones today)\n- **18:00 | Merge**: Completed tests\n"}
            if tool == "document_create":
                if args["slug"].startswith("weekly-"):
                    created_weekly.append(args)
                    return {"document_id": "doc-w"}
                created_monthly.append(args)
                return {"document_id": "doc-m"}
            raise AssertionError(f"unexpected tool: {tool}")

        today = _dt.date(2026, 12, 16)
        w = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="sp-tier2", week_label="2026-W51", call_fn=fake_call)
        self.assertTrue(w["ok"])
        self.assertIn("tier: weekly", created_weekly[0]["content_markdown"])
        self.assertNotIn("No integration milestones today", created_weekly[0]["content_markdown"])

        skip = xy_kb.sync_monthly_summary("http://x", "pat", room="xingyu", log_space_id="sp-tier2", month_label="2026-12", today=today, call_fn=fake_call)
        self.assertTrue(skip["skipped"])

        m = xy_kb.sync_monthly_summary("http://x", "pat", room="xingyu", log_space_id="sp-tier2", today=today, call_fn=fake_call)
        self.assertTrue(m["ok"])
        self.assertEqual(m["month"], "2026-11")
        self.assertIn("`engine/migrations/0007.sql`", created_monthly[0]["content_markdown"])
        self.assertIn("`raw:raw-2026-11-28-agy`", created_monthly[0]["content_markdown"])

    def test_weekly_scans_all_pages_and_refreshes_existing_cross_year_archive(self) -> None:
        first = {
            "documents": [{"id": f"raw-{i}", "slug": f"raw-2027-01-04-agent-{i}"} for i in range(49)]
            + [{"id": "mon", "slug": "daily-2026-12-28"}],
            "has_more": True, "next_cursor": "next",
        }
        second = {
            "documents": [
                {"id": "fri", "slug": "daily-2027-01-01"},
                {"id": "archive", "slug": "weekly-2026-W53"},
                {"id": "new", "slug": "daily-2027-01-04"},
                {"id": "mon", "slug": "daily-2026-12-28"},  # overlapping page
            ],
            "has_more": False, "next_cursor": "",
        }
        calls = []

        def fake(url, pat, tool, args):
            calls.append((tool, dict(args)))
            if tool == "document_list":
                self.assertEqual(args["space_id"], "tier2")
                return second if args.get("cursor") == "next" else first
            if tool == "document_get":
                if args["document_id"] == "archive":
                    return {"head_version": 3}
                self.assertIn(args["document_id"], {"mon", "fri"})
                return {"content_markdown": f"## {xy_kb.SECTION_ADR}\n- decision {args['document_id']}\n"}
            if tool == "document_update":
                self.assertEqual(args["document_id"], "archive")
                self.assertEqual(args["base_version"], 3)
                self.assertIn("decision mon", args["content_markdown"])
                self.assertIn("decision fri", args["content_markdown"])
                return {"status": "updated", "head_version": 4}
            self.fail(f"unexpected tool {tool}")

        res = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                         week_label="2026-W53", call_fn=fake)
        self.assertTrue(res["ok"])
        self.assertEqual(res["doc_id"], "archive")
        self.assertEqual(res["days_covered"], ["2026-12-28", "2027-01-01"])
        self.assertEqual([tool for tool, _ in calls],
                         ["document_list", "document_list", "document_get", "document_get", "document_get", "document_update"])

    def test_weekly_refuses_partial_directory_or_failed_later_page(self) -> None:
        doc = {"id": "mon", "slug": "daily-2026-12-28"}
        first = {"documents": [doc], "has_more": True, "next_cursor": "cursor"}
        for pages in (
            [first, {"ok": False}],
            [first, first],  # repeated cursor
            [{"documents": [doc], "has_more": True}],  # missing cursor
            [{"documents": [doc] * 50}],  # legacy truncated directory
        ):
            with self.subTest(pages=pages):
                call = mock.Mock(side_effect=pages)
                res = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                                 week_label="2026-W53", call_fn=call)
                self.assertFalse(res["ok"])
                self.assertTrue(all(c.args[2] == "document_list" for c in call.call_args_list))
        # Network/error responses must not result in a partial write either.
        call = mock.Mock(side_effect=[first, RuntimeError("network error")])
        with self.assertRaisesRegex(RuntimeError, "network error"):
            xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                       week_label="2026-W53", call_fn=call)
        self.assertEqual(call.call_count, 2)

    def test_weekly_refuses_failed_source_read_or_uncommitted_write(self) -> None:
        doc = {"id": "mon", "slug": "daily-2026-12-28"}
        archive = {"id": "archive", "slug": "weekly-2026-W53"}
        daily = {"content_markdown": f"## {xy_kb.SECTION_ADR}\n- decision\n"}
        for invalid in ({"ok": False}, {}, {"content_markdown": "partial", "truncated": True}):
            call = mock.Mock(side_effect=[{"documents": [doc]}, invalid])
            with self.assertRaisesRegex(RuntimeError, "could not read full daily log"):
                xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                           week_label="2026-W53", call_fn=call)
            self.assertEqual(call.call_count, 2)
        for status in ("proposal_created", "conflict"):
            call = mock.Mock(side_effect=[{"documents": [doc, archive]}, daily,
                                         {"head_version": 2}, {"status": status, "head_version": 2}])
            res = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                             week_label="2026-W53", call_fn=call)
            self.assertFalse(res["ok"])
            self.assertIn(status, res["error"])
        call = mock.Mock(side_effect=[{"documents": [doc]}, daily, {}])
        res = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                         week_label="2026-W53", call_fn=call)
        self.assertFalse(res["ok"])

    def test_weekly_empty_directory_is_skipped_not_written(self) -> None:
        call = mock.Mock(return_value={"documents": [], "has_more": False})
        res = xy_kb.sync_weekly_summary("http://x", "pat", room="xingyu", log_space_id="tier2",
                                         week_label="2026-W53", call_fn=call)
        self.assertTrue(res["ok"])
        self.assertTrue(res["skipped"])
        self.assertEqual(call.call_count, 1)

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
                            {"title": "TrustMore gateway guide", "snippet": "Unrelated project"},
                            {"title": "warroom-lab architecture", "snippet": "Current project rules"},
                        ],
                        "recent_decisions": [],
                    }
                return {}

            with mock.patch.object(xy_ctx, "_mcp_call", side_effect=fake_mcp):
                brief = xy_ctx.sync_project_brief("http://x", "pat", "warroom-lab", repo, force=True)
            self.assertNotIn("TrustMore", brief)
            self.assertIn("warroom-lab architecture", brief)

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

    def test_promote_entry_from_tier2_to_tier1_with_contradiction_gate(self) -> None:
        patched: list[dict] = []
        rels: list[dict] = []
        entry_block = xy_kb.format_structured_entry(
            "Solo or team",
            "Parallelize independent modules",
            section_heading=xy_kb.SECTION_RULES,
            entry_id="RULE-20261216-2126",
            agent="agy",
            module="war-room",
            day_str="2026-12-16",
            time_str="21:26",
        )
        contradict = [True]

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list" and args["space_id"] == "sp-tier2":
                return {"documents": [{"id": "d-daily", "slug": "daily-2026-12-16"}]}
            if tool == "document_list" and args["space_id"] == "sp-tier1":
                return {"documents": [{"id": "d-canon", "slug": xy_kb.CANONICAL_ADR_SLUG}]}
            if tool == "document_get" and args["document_id"] == "d-daily":
                return {"content_markdown": f"## {xy_kb.SECTION_RULES}\n\n{entry_block}\n"}
            if tool == "document_get" and args["document_id"] == "d-canon":
                return {"head_version": 1, "content_markdown": f"# canonical\n## {xy_kb.CANONICAL_SECTION}\n"}
            if tool == "knowledge_check_contradictions":
                if contradict[0]:
                    return {"consistent": False, "contradictions": [{"conflict_reason": "Policy conflict"}]}
                return {"consistent": True, "contradictions": []}
            if tool == "document_patch":
                patched.append(args)
                return {"head_version": 2}
            if tool == "relation_create":
                rels.append(args)
                return {"ok": True}
            raise AssertionError(f"unexpected tool: {tool}")

        # 1) Blocked when contradiction exists without --force
        blocked = xy_kb.promote_entry_to_tier1(
            "http://x", "pat", room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            entry_id="RULE-20261216-2126", force=False, call_fn=fake_call,
        )
        self.assertFalse(blocked["ok"])
        self.assertTrue(blocked["blocked_by_contradiction"])
        self.assertEqual(len(patched), 0)

        # 2) Succeeds when consistent, patches Tier-1 canonical doc and creates derived link
        contradict[0] = False
        ok = xy_kb.promote_entry_to_tier1(
            "http://x", "pat", room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            entry_id="RULE-20261216-2126", force=False, call_fn=fake_call,
        )
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["canonical_doc_id"], "d-canon")
        self.assertTrue(ok["relation_linked"])
        self.assertEqual(len(patched), 1)
        self.assertEqual(rels[0]["relation_type"], "derived")


class TestDailyEntryMemoryRememberPayload(unittest.TestCase):
    """record_daily_entry must send memory_remember arguments that pass the engine's closed-enum
    validation (memory_type / scope_type / source_type) instead of silently degrading on a
    database CHECK violation."""

    def _run(self, section_key: str) -> dict:
        remembered: list[dict] = []

        def fake_call(url: str, pat: str, tool: str, args: dict) -> dict:
            if tool == "document_list":
                return {"documents": []}
            if tool == "document_create":
                return {"document_id": "doc-daily-1"}
            if tool == "document_get":
                return {"head_version": 2, "content_markdown": "# 2026-12-16\n"}
            if tool == "knowledge_check_contradictions":
                return {"consistent": True, "contradictions": []}
            if tool == "document_patch":
                return {"head_version": 3}
            if tool == "memory_remember":
                remembered.append(args)
                return {"ok": True}
            raise AssertionError(f"unexpected tool: {tool}")

        res = xy_kb.record_daily_entry(
            "http://x", "pat",
            room="xingyu", project_space_id="sp-tier1", log_space_id="sp-tier2",
            section_key=section_key, entry_title="New proposal", summary="Edit generated files directly",
            ref="sha-new", day=_dt.date(2026, 12, 16), remember_key="xingyu:rule-1", call_fn=fake_call,
        )
        self.assertTrue(res["ok"])
        self.assertTrue(res["memory_recorded"])
        self.assertEqual(len(remembered), 1)
        return remembered[0]

    def test_adr_payload_uses_valid_enums(self) -> None:
        args = self._run("adr")
        self.assertEqual(args["memory_type"], "semantic")
        self.assertEqual(args["scope_type"], "space")
        self.assertEqual(args["scope_id"], "sp-tier2")
        self.assertEqual(args["source_type"], "document_extract")
        self.assertEqual(args["canonical_key"], "xingyu:rule-1")

    def test_rule_payload_uses_valid_enums(self) -> None:
        args = self._run("rule")
        self.assertEqual(args["memory_type"], "procedural")
        self.assertEqual(args["scope_type"], "space")
        self.assertEqual(args["scope_id"], "sp-tier2")
        self.assertEqual(args["source_type"], "document_extract")


if __name__ == "__main__":
    unittest.main()
