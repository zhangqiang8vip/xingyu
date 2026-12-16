#!/usr/bin/env python3
"""
XINGYU Project Knowledge Flywheel (xingyu_knowledge.py)

Strict two-tier knowledge governance so AI auto-logging never pollutes curated project docs:
  - Tier 1 (Project Root Space): `<room>`
      Reserved for curated human/team specs and architecture docs. AI auto-write NEVER writes here.
  - Tier 2 (Child Space under Tier 1): `作战实验室 · 自动记录` (`parent_space_id = project_space_id`)
      Holds all automated War Room records, organized cleanly by:
        * Daily logs    : `daily-YYYY-MM-DD` ("YYYY-MM-DD · 作战日志")
        * Weekly digests: `weekly-YYYY-Www`  ("YYYY-Www · 周度总结提炼")
        * Monthly rollup: `monthly-YYYY-MM`  ("YYYY-MM · 月度总结提炼", defaults to last closed month)

Quality gates on every write:
  1. Noise filtering (rejects smoke tests, empty/trivial chatter).
  2. Single-line normalization & deduplication by ref/title.
  3. Contradiction Guard checked against Tier 1 curated project rules before writing.
  4. Incremental `document_patch(insert_after_heading)` instead of full overwrite.
"""

from __future__ import annotations

import datetime as _dt
import json
import re
import time
import urllib.request
from typing import Any

UA = "XingyuKnowledge/2.7"
LOG_SUBSPACE_NAME = "作战实验室 · 自动记录"
LOG_SUBSPACE_SUFFIX = "-war-room-log"

SECTION_ADR = "1. 今日决策 (ADR)"
SECTION_MILESTONES = "2. 今日合流里程碑"
SECTION_RULES = "3. 今日红线与踩坑"

VALID_SECTIONS = {
    "adr": SECTION_ADR,
    "milestones": SECTION_MILESTONES,
    "rules": SECTION_RULES,
}

# 过滤明显属于调试/冒烟测试/空洞敷衍的噪音文本，避免污染知识库
_NOISE_PATTERNS = (
    re.compile(r"\[smoke\s*test", re.IGNORECASE),
    re.compile(r"^\s*(ok|done|test|wip|tmp|asdf)\s*$", re.IGNORECASE),
)

_DAILY_SLUG_RE = re.compile(r"^daily-(\d{4}-\d{2}-\d{2})$")


def mcp_call(url: str, pat: str, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """Invoke a XINGYU MCP tool over Streamable HTTP and parse its JSON text payload."""
    payload = {
        "jsonrpc": "2.0",
        "id": int(time.time() * 1000) % 1_000_000,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {pat}",
            "Content-Type": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = json.loads(resp.read().decode("utf-8", "replace"))
    if "error" in raw:
        raise RuntimeError(str(raw["error"]))
    result = raw.get("result") or {}
    if result.get("isError"):
        content = result.get("content") or []
        msg = content[0].get("text", "") if content else str(result)
        raise RuntimeError(msg)
    content = result.get("content") or []
    text = content[0].get("text", "{}") if content else "{}"
    return json.loads(text)


def slugify_room(room: str) -> str:
    """Normalize a room name into a clean URL-safe space slug."""
    s = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff\-]+", "-", room.strip().lower()).strip("-")
    return s or "project"


def sanitize_single_line(text: str, max_len: int) -> str:
    """Collapse whitespace/newlines and strip raw Markdown heading markers to keep entries tidy."""
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    cleaned = re.sub(r"^[#>\-\*\s]+", "", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[: max_len - 1].rstrip() + "…"
    return cleaned


def is_noise_entry(title: str, summary: str) -> bool:
    """Reject smoke-test chatter or empty/trivial lines from entering the knowledge base."""
    combined = f"{title} {summary}".strip()
    if len(summary.strip()) < 6:
        return True
    for pat in _NOISE_PATTERNS:
        if pat.search(combined) or pat.search(title.strip()) or pat.search(summary.strip()):
            return True
    return False


def iso_week_label(day: _dt.date) -> str:
    """Return ISO week label like '2026-W51'."""
    iso_year, iso_week, _ = day.isocalendar()
    return f"{iso_year}-W{iso_week:02d}"


def previous_month_label(today: _dt.date | None = None) -> str:
    """Return the last completed calendar month label like '2026-11'."""
    ref = today or _dt.date.today()
    first_of_this_month = ref.replace(day=1)
    last_of_prev_month = first_of_this_month - _dt.timedelta(days=1)
    return f"{last_of_prev_month.year:04d}-{last_of_prev_month.month:02d}"


def build_daily_log_markdown(room: str, day_str: str) -> str:
    """Generate a clean, structured daily War Room log template (Tier 2 only)."""
    return (
        f"# {day_str} · 作战日志（{room}）\n\n"
        f"> 本文件位于 `{room} / {LOG_SUBSPACE_NAME}`（第二层自动记录区），"
        f"按日期记录当日高信号决策、合流里程碑与红线踩坑；周末由 `xingyu.py weekly` 汇总提炼。\n\n"
        f"## {SECTION_ADR}\n\n"
        f"## {SECTION_MILESTONES}\n\n"
        f"## {SECTION_RULES}\n"
    )


def format_structured_entry(
    entry_title: str,
    summary: str,
    *,
    reason: str = "",
    ref: str = "",
    conflict_note: str = "",
    time_str: str = "",
) -> str:
    """Format a compact, consistent single-bullet Markdown knowledge entry."""
    ts = time_str or _dt.datetime.now().strftime("%H:%M")
    t = sanitize_single_line(entry_title, 80)
    s = sanitize_single_line(summary, 240)
    meta_parts: list[str] = []
    if reason.strip():
        meta_parts.append(f"依据：{sanitize_single_line(reason, 120)}")
    if ref.strip():
        meta_parts.append(f"关联：`{sanitize_single_line(ref, 60)}`")
    meta = f"（{'；'.join(meta_parts)}）" if meta_parts else ""
    warn = f" ⚠️ [与第一层既有规范存在潜在冲突，需复核：{sanitize_single_line(conflict_note, 140)}]" if conflict_note.strip() else ""
    return f"- **{ts} | {t}**：{s}{meta}{warn}"


def ensure_project_knowledge(
    url: str,
    pat: str,
    room: str,
    *,
    project_space_id: str = "",
    log_space_id: str = "",
    auto_create: bool = True,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Ensure two-tier space hierarchy for `room`:
      Tier 1: project root space (`room`) — curated human docs only, never written by AI auto-log.
      Tier 2: child space (`作战实验室 · 自动记录`, parent_space_id=Tier 1) — daily logs & weekly digests.
    """
    if not url or not pat:
        return {"ok": False, "error": "missing XINGYU url or pat"}

    root_slug = slugify_room(room)
    log_slug = f"{root_slug}{LOG_SUBSPACE_SUFFIX}"

    spaces: list[dict[str, Any]] = []
    if not project_space_id.strip() or not log_space_id.strip():
        sp_res = call_fn(url, pat, "space_list", {"limit": 100})
        spaces = sp_res.get("spaces") or []

    resolved_root_id = project_space_id.strip()
    created_root = False
    if not resolved_root_id:
        for sp in spaces:
            sp_name = str(sp.get("name") or "").strip().lower()
            sp_slug = str(sp.get("slug") or "").strip().lower()
            if sp_name == room.strip().lower() or sp_slug == root_slug:
                resolved_root_id = str(sp.get("id") or "")
                break

    if not resolved_root_id:
        if not auto_create:
            return {"ok": False, "error": f"project space not found for room={room} (auto_create=False)"}
        sp_created = call_fn(url, pat, "space_create", {
            "name": room.strip(),
            "slug": root_slug,
            "description": f"项目 `{room}` 一级主知识空间（放置正式架构与核心文档；AI 自动记录隔离在二级子空间）",
        })
        resolved_root_id = str(sp_created.get("id") or sp_created.get("space_id") or "")
        created_root = True

    resolved_log_id = log_space_id.strip()
    created_log = False
    if not resolved_log_id and resolved_root_id:
        for sp in spaces:
            sp_slug = str(sp.get("slug") or "").strip().lower()
            sp_parent = str(sp.get("parent_space_id") or "").strip()
            sp_name = str(sp.get("name") or "").strip()
            if sp_slug == log_slug or (sp_parent == resolved_root_id and sp_name == LOG_SUBSPACE_NAME):
                resolved_log_id = str(sp.get("id") or "")
                break

    if not resolved_log_id and resolved_root_id and auto_create:
        sub_created = call_fn(url, pat, "space_create", {
            "name": LOG_SUBSPACE_NAME,
            "slug": log_slug,
            "parent_space_id": resolved_root_id,
            "description": f"项目 `{room}` 的二级自动记录空间：按日期记录作战日志，按周生成总结提炼。",
        })
        resolved_log_id = str(sub_created.get("id") or sub_created.get("space_id") or "")
        created_log = True

    return {
        "ok": bool(resolved_root_id and resolved_log_id),
        "room": room,
        "project_space_id": resolved_root_id,
        "log_space_id": resolved_log_id,
        "created_project_space": created_root,
        "created_log_space": created_log,
    }


def ensure_daily_log_doc(
    url: str,
    pat: str,
    *,
    log_space_id: str,
    room: str,
    day: _dt.date | None = None,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """Find or create today's daily log document strictly inside the Tier 2 `log_space_id`."""
    target_day = day or _dt.date.today()
    day_str = target_day.isoformat()
    daily_slug = f"daily-{day_str}"

    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 100})
    for d in dl.get("documents") or []:
        if str(d.get("slug") or "").strip() == daily_slug:
            return {"doc_id": str(d.get("id") or ""), "slug": daily_slug, "day": day_str, "created": False}

    dc = call_fn(url, pat, "document_create", {
        "space_id": log_space_id,
        "title": f"{day_str} · 作战日志（{room}）",
        "slug": daily_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-daily:{slugify_room(room)}:{day_str}",
        "content_markdown": build_daily_log_markdown(room, day_str),
    })
    return {
        "doc_id": str(dc.get("document_id") or dc.get("id") or ""),
        "slug": daily_slug,
        "day": day_str,
        "created": True,
    }


def record_daily_entry(
    url: str,
    pat: str,
    *,
    room: str,
    project_space_id: str,
    log_space_id: str,
    section_key: str,
    entry_title: str,
    summary: str,
    reason: str = "",
    ref: str = "",
    day: _dt.date | None = None,
    check_contradictions: bool = True,
    remember_key: str = "",
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Append one clean, deduplicated, contradiction-checked entry into Tier 2's daily log doc.
    Never writes to Tier 1 (`project_space_id`); Tier 1 is only read for contradiction checking.
    """
    if not log_space_id.strip():
        return {"ok": False, "error": "log_space_id (Tier 2) is required; refusing to write to Tier 1"}
    if log_space_id.strip() == project_space_id.strip():
        return {"ok": False, "error": "log_space_id must be a Tier 2 child space distinct from project_space_id"}
    if is_noise_entry(entry_title, summary):
        return {"ok": False, "skipped": True, "reason": "filtered as noise/too short"}

    heading = VALID_SECTIONS.get(section_key.strip().lower(), section_key.strip())
    daily = ensure_daily_log_doc(url, pat, log_space_id=log_space_id, room=room, day=day, call_fn=call_fn)
    doc_id = daily["doc_id"]

    # 1. Read existing daily doc to deduplicate and fetch latest base_version
    doc = call_fn(url, pat, "document_get", {"document_id": doc_id, "mode": "full"})
    existing_body = str(doc.get("content") or doc.get("content_markdown") or "")
    base_version = int(doc.get("head_version") or 1)

    dedup_token = sanitize_single_line(ref, 60) if ref.strip() else sanitize_single_line(entry_title, 80)
    if dedup_token and dedup_token in existing_body:
        return {"ok": True, "skipped": True, "doc_id": doc_id, "day": daily["day"], "reason": f"already recorded ({dedup_token})"}

    # 2. Contradiction Guard against Tier 1 curated project space
    conflict_note = ""
    contradictions: list[dict[str, Any]] = []
    if check_contradictions and project_space_id.strip():
        try:
            stmt = f"{entry_title}: {summary}" + (f" ({reason})" if reason else "")
            cg = call_fn(url, pat, "knowledge_check_contradictions", {
                "statement": stmt,
                "space_id": project_space_id,
                "top_k": 5,
            })
            if cg.get("consistent") is False:
                contradictions = cg.get("contradictions") or []
                if contradictions:
                    conflict_note = str(contradictions[0].get("conflict_reason") or "与第一层既有规范冲突")
        except Exception:
            pass

    line = format_structured_entry(entry_title, summary, reason=reason, ref=ref, conflict_note=conflict_note)
    patch_res = call_fn(url, pat, "document_patch", {
        "document_id": doc_id,
        "base_version": base_version,
        "change_summary": f"每日作战日志 [{daily['day']} / {heading}] {sanitize_single_line(entry_title, 60)}",
        "ops": [{
            "op": "insert_after_heading",
            "heading": heading,
            "new_text": f"\n{line}",
        }],
    })

    mem_recorded = False
    if remember_key.strip() and not conflict_note:
        try:
            call_fn(url, pat, "memory_remember", {
                "canonical_key": remember_key.strip(),
                "scope_type": "project",
                "memory_type": "decision" if section_key == "adr" else "rule",
                "source_ref": f"{daily['slug']}:{ref or doc_id}",
                "idempotency_key": f"xy-mem:{remember_key.strip()}:{sanitize_single_line(ref or entry_title, 40)}",
                "content": {
                    "room": room,
                    "day": daily["day"],
                    "title": sanitize_single_line(entry_title, 80),
                    "summary": sanitize_single_line(summary, 240),
                    "reason": sanitize_single_line(reason, 120),
                },
            })
            mem_recorded = True
        except Exception:
            pass

    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "log_space_id": log_space_id,
        "doc_id": doc_id,
        "day": daily["day"],
        "head_version": patch_res.get("head_version"),
        "section": heading,
        "entry": line,
        "contradictions": contradictions,
        "memory_recorded": mem_recorded,
    }


def _extract_section_bullets(markdown: str) -> dict[str, list[str]]:
    """Extract bullet lines grouped by the three canonical daily sections."""
    buckets: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    current = ""
    for raw in markdown.splitlines():
        s = raw.strip()
        if s.startswith("## "):
            h = s[3:].strip()
            current = h if h in buckets else ""
            continue
        if current and s.startswith("- "):
            buckets[current].append(s)
    return buckets


def sync_weekly_summary(
    url: str,
    pat: str,
    *,
    room: str,
    log_space_id: str,
    week_label: str = "",
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Distill all daily logs in Tier 2 (`log_space_id`) for the target ISO week into a clean
    `weekly-YYYY-Www` summary document (strictly inside Tier 2).
    """
    if not log_space_id.strip():
        return {"ok": False, "error": "log_space_id (Tier 2) is required"}

    target_week = week_label.strip() or iso_week_label(_dt.date.today())
    weekly_slug = f"weekly-{target_week}"

    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 100})
    docs = dl.get("documents") or []

    daily_matches: list[tuple[str, str]] = []
    existing_weekly_id = ""
    for d in docs:
        slug = str(d.get("slug") or "").strip()
        if slug == weekly_slug:
            existing_weekly_id = str(d.get("id") or "")
            continue
        m = _DAILY_SLUG_RE.match(slug)
        if not m:
            continue
        try:
            d_obj = _dt.date.fromisoformat(m.group(1))
        except ValueError:
            continue
        if iso_week_label(d_obj) == target_week:
            daily_matches.append((m.group(1), str(d.get("id") or "")))

    daily_matches.sort(key=lambda x: x[0])
    if not daily_matches:
        return {"ok": True, "skipped": True, "week": target_week, "reason": "no daily logs found for this week"}

    merged: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    seen: set[str] = set()
    for day_str, did in daily_matches:
        d_full = call_fn(url, pat, "document_get", {"document_id": did, "mode": "full"}) or {}
        body = str(d_full.get("content_markdown") or d_full.get("content") or "")
        sec_map = _extract_section_bullets(body)
        for sec, items in sec_map.items():
            for it in items:
                norm = f"{sec}:{it}"
                if norm not in seen:
                    seen.add(norm)
                    # 在周报条目中补上日期前缀，便于回溯
                    merged[sec].append(it.replace("- **", f"- **{day_str} ", 1) if it.startswith("- **") else f"- [{day_str}] {it[2:]}")

    days_list = ", ".join(d for d, _ in daily_matches)
    lines: list[str] = [
        f"# {target_week} · 周度总结提炼（{room}）",
        "",
        f"> 汇总自 `{room} / {LOG_SUBSPACE_NAME}` 本周每日作战日志（覆盖日期：{days_list}）。"
        f"经人工审阅后，可将成熟结论择优晋升至第一层 `{room}` 正式知识空间。",
        "",
        "## 1. 本周核心决策 (ADR)",
        *(merged[SECTION_ADR] or ["- （本周无新增 ADR 决策）"]),
        "",
        "## 2. 本周合流里程碑",
        *(merged[SECTION_MILESTONES] or ["- （本周无合流里程碑）"]),
        "",
        "## 3. 本周红线与避坑提炼",
        *(merged[SECTION_RULES] or ["- （本周无新增红线记录）"]),
        "",
    ]
    weekly_md = "\n".join(lines)

    if existing_weekly_id:
        cur = call_fn(url, pat, "document_get", {"document_id": existing_weekly_id, "mode": "full"})
        base_ver = int(cur.get("head_version") or 1)
        upd = call_fn(url, pat, "document_update", {
            "document_id": existing_weekly_id,
            "base_version": base_ver,
            "title": f"{target_week} · 周度总结提炼（{room}）",
            "content_markdown": weekly_md,
            "change_summary": f"刷新周度总结提炼 {target_week}（汇总 {len(daily_matches)} 天日志）",
        })
        return {
            "ok": True,
            "skipped": False,
            "tier": 2,
            "week": target_week,
            "doc_id": existing_weekly_id,
            "head_version": upd.get("head_version"),
            "days_covered": [d for d, _ in daily_matches],
            "counts": {k: len(v) for k, v in merged.items()},
        }

    created = call_fn(url, pat, "document_create", {
        "space_id": log_space_id,
        "title": f"{target_week} · 周度总结提炼（{room}）",
        "slug": weekly_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-weekly:{slugify_room(room)}:{target_week}",
        "content_markdown": weekly_md,
    })
    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "week": target_week,
        "doc_id": str(created.get("document_id") or created.get("id") or ""),
        "days_covered": [d for d, _ in daily_matches],
        "counts": {k: len(v) for k, v in merged.items()},
    }


def sync_monthly_summary(
    url: str,
    pat: str,
    *,
    room: str,
    log_space_id: str,
    month_label: str = "",
    force: bool = False,
    today: _dt.date | None = None,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Distill a completed calendar month's Tier-2 daily logs into `monthly-YYYY-MM` (0 LLM calls).
    Defaults to the last closed month; skips an in-progress month unless `force=True`.
    """
    if not log_space_id.strip():
        return {"ok": False, "error": "log_space_id (Tier 2) is required"}

    ref_today = today or _dt.date.today()
    current_month = f"{ref_today.year:04d}-{ref_today.month:02d}"
    target_month = month_label.strip() or previous_month_label(ref_today)
    if not re.match(r"^\d{4}-\d{2}$", target_month):
        return {"ok": False, "error": f"invalid month format {target_month!r}, expected YYYY-MM"}
    if target_month >= current_month and not force:
        return {
            "ok": True,
            "skipped": True,
            "month": target_month,
            "reason": f"month {target_month} is not closed yet (current={current_month}); pass force=True to override",
        }

    monthly_slug = f"monthly-{target_month}"
    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 200})
    docs = dl.get("documents") or []

    daily_matches: list[tuple[str, str]] = []
    existing_monthly_id = ""
    for d in docs:
        slug = str(d.get("slug") or "").strip()
        if slug == monthly_slug:
            existing_monthly_id = str(d.get("id") or "")
            continue
        m = _DAILY_SLUG_RE.match(slug)
        if m and m.group(1).startswith(target_month + "-"):
            daily_matches.append((m.group(1), str(d.get("id") or "")))

    daily_matches.sort(key=lambda x: x[0])
    if not daily_matches:
        return {"ok": True, "skipped": True, "month": target_month, "reason": "no daily logs found for this month"}

    merged: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    seen: set[str] = set()
    for day_str, did in daily_matches:
        d_full = call_fn(url, pat, "document_get", {"document_id": did, "mode": "full"}) or {}
        body = str(d_full.get("content_markdown") or d_full.get("content") or "")
        sec_map = _extract_section_bullets(body)
        for sec, items in sec_map.items():
            for it in items:
                norm = f"{sec}:{it}"
                if norm not in seen:
                    seen.add(norm)
                    merged[sec].append(it.replace("- **", f"- **{day_str} ", 1) if it.startswith("- **") else f"- [{day_str}] {it[2:]}")

    lines: list[str] = [
        f"# {target_month} · 月度总结提炼（{room}）",
        "",
        f"> 汇总自 `{room} / {LOG_SUBSPACE_NAME}` {target_month} 完整月份的 {len(daily_matches)} 天作战日志（零 LLM 确定性归档，原始细节可回溯对应日/周日志或用 `context_pack` 定点检索）。",
        "",
        "## 1. 本月核心决策 (ADR)",
        *(merged[SECTION_ADR] or ["- （本月无新增 ADR 决策）"]),
        "",
        "## 2. 本月合流里程碑",
        *(merged[SECTION_MILESTONES] or ["- （本月无合流里程碑）"]),
        "",
        "## 3. 本月红线与避坑提炼",
        *(merged[SECTION_RULES] or ["- （本月无新增红线记录）"]),
        "",
    ]
    monthly_md = "\n".join(lines)

    if existing_monthly_id:
        cur = call_fn(url, pat, "document_get", {"document_id": existing_monthly_id, "mode": "full"})
        base_ver = int(cur.get("head_version") or 1)
        upd = call_fn(url, pat, "document_update", {
            "document_id": existing_monthly_id,
            "base_version": base_ver,
            "title": f"{target_month} · 月度总结提炼（{room}）",
            "content_markdown": monthly_md,
            "change_summary": f"刷新月度总结提炼 {target_month}（汇总 {len(daily_matches)} 天日志）",
        })
        return {
            "ok": True,
            "skipped": False,
            "tier": 2,
            "month": target_month,
            "doc_id": existing_monthly_id,
            "head_version": upd.get("head_version"),
            "days_covered": [d for d, _ in daily_matches],
            "counts": {k: len(v) for k, v in merged.items()},
        }

    created = call_fn(url, pat, "document_create", {
        "space_id": log_space_id,
        "title": f"{target_month} · 月度总结提炼（{room}）",
        "slug": monthly_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-monthly:{slugify_room(room)}:{target_month}",
        "content_markdown": monthly_md,
    })
    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "month": target_month,
        "doc_id": str(created.get("document_id") or created.get("id") or ""),
        "days_covered": [d for d, _ in daily_matches],
        "counts": {k: len(v) for k, v in merged.items()},
    }
