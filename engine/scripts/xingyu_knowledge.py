#!/usr/bin/env python3
"""
XINGYU Project Knowledge Flywheel (xingyu_knowledge.py)

Strict two-tier knowledge governance + scale-ready data contract (100k -> 1B evolution):
  - Tier 1 (Project Space): `War Room / <room>`
      Reserved for curated human/team specs and architecture docs. AI auto-write NEVER writes here.
  - Tier 2 (Child Space under Tier 1): `War Room · Automatic records` (`parent_space_id = project_space_id`)
      Holds all automated War Room records, cleanly separated by writer & time horizon:
        * Per-agent raw drafts : `raw-YYYY-MM-DD-<agent>` (`vectorize: false`, zero write contention)
        * Daily consolidated   : `daily-YYYY-MM-DD`       (`vectorize: true`, compiled by 1 curator)
        * Weekly digests       : `weekly-YYYY-Www`        (`vectorize: true`, 0-LLM deterministic rollup)
        * Monthly rollups      : `monthly-YYYY-MM`        (`vectorize: true`, closed months only by default)

Design principles:
  1. Never rely on vectors alone: every document carries YAML frontmatter (project/tier/date/agents/modules/vectorize)
     and every entry uses structured BM25 anchors (ID, module, #tags, file/symbol/error anchors, ref, raw pointer).
  2. Graph-first O(1) traceability: daily consolidation links `daily -> raw` via `relation_create`.
  3. Zero recursive LLM compression: deterministic aggregation avoids "compress forever, never work" loops.
"""

from __future__ import annotations

import datetime as _dt
import json
import xingyu_protocol as protocol
import re
import time
import urllib.request
from typing import Any

UA = "XingyuKnowledge/2.8"
LAB_NAME = "War Room"
LAB_SLUG = "war-room-projects"
LOG_SUBSPACE_NAME = "War Room · Automatic records"
LOG_SUBSPACE_SUFFIX = "-war-room-log"

SECTION_ADR = "1. Decisions (ADR)"
SECTION_MILESTONES = "2. Integration milestones"
SECTION_RULES = "3. Constraints and lessons"

# Preserve the exact persisted headings used by pre-English workspaces.
_LEGACY_HEADINGS = {
    SECTION_ADR: "1. \u4eca\u65e5\u51b3\u7b56 (ADR)",
    SECTION_MILESTONES: "2. \u4eca\u65e5\u5408\u6d41\u91cc\u7a0b\u7891",
    SECTION_RULES: "3. \u4eca\u65e5\u7ea2\u7ebf\u4e0e\u8e29\u5751",
    "Canonical ADR": "\u5df2\u664b\u5347\u6b63\u5f0f\u89c4\u8303\u4e0e\u51b3\u7b56 (Canonical ADR)",
}
_SECTION_ALIASES = {old: current for current, old in _LEGACY_HEADINGS.items()}


def _stored_heading(markdown: str, heading: str) -> str:
    """Append to the original section of an existing log without renaming it."""
    legacy = _LEGACY_HEADINGS.get(heading)
    if legacy:
        headings = {line[3:].strip() for line in markdown.splitlines() if line.startswith("## ")}
        if heading not in headings and legacy in headings:
            return legacy
    return heading

VALID_SECTIONS = {
    "adr": SECTION_ADR,
    "milestone": SECTION_MILESTONES,
    "milestones": SECTION_MILESTONES,
    "rule": SECTION_RULES,
    "rules": SECTION_RULES,
}

SECTION_TYPE_CODES = {
    SECTION_ADR: "ADR",
    SECTION_MILESTONES: "MS",
    SECTION_RULES: "RULE",
}

_NOISE_PATTERNS = (
    re.compile(r"\[smoke\s*test", re.IGNORECASE),
    re.compile(r"^\s*(ok|done|test|wip|tmp|asdf)\s*$", re.IGNORECASE),
    re.compile(r"(\u7ec8\u9a8c\u5192\u70df|\u7eed\u804a\u8bb0\u5fc6\u68c0\u67e5|\u7eed\u804a\u590d\u7528\u68c0\u67e5|\u8bb0\u4f4f\u53e3\u4ee4|\u53e3\u4ee4\u662f\u4ec0\u4e48|\u9996\u6b21\s*Relay\s*\u8054\u6d4b|dev-smoke-|dev-reuse-proof)", re.IGNORECASE),
)

_DAILY_SLUG_RE = re.compile(r"^daily-(\d{4}-\d{2}-\d{2})$")
_RAW_SLUG_RE = re.compile(r"^raw-(\d{4}-\d{2}-\d{2})-([a-z0-9_\-]+)$")


def mcp_call(url: str, pat: str, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    request = protocol.tool_request(tool_name, arguments)
    return protocol.call(url, pat, request, ua=UA, timeout=20)


def slugify_room(room: str) -> str:
    """Normalize a room or agent name into a clean URL-safe slug."""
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
    last_of_prev_month = ref.replace(day=1) - _dt.timedelta(days=1)
    return f"{last_of_prev_month.year:04d}-{last_of_prev_month.month:02d}"


def build_frontmatter(
    *,
    project: str,
    tier: str,
    date_str: str = "",
    week: str = "",
    month: str = "",
    agents: list[str] | None = None,
    modules: list[str] | None = None,
    vectorize: bool = True,
) -> str:
    """Build machine-parseable YAML frontmatter for partition pruning and cold/hot tiering."""
    lines = [
        "---",
        f"project: {project}",
        f"tier: {tier}",
    ]
    if date_str:
        lines.append(f"date: {date_str}")
    if week:
        lines.append(f"week: {week}")
    if month:
        lines.append(f"month: {month}")
    ag_list = sorted({a.strip().lower() for a in (agents or []) if a.strip()})
    mod_list = sorted({m.strip().lower() for m in (modules or []) if m.strip()})
    lines.append(f"agents: [{', '.join(ag_list)}]")
    lines.append(f"modules: [{', '.join(mod_list)}]")
    lines.append(f"vectorize: {'true' if vectorize else 'false'}")
    lines.append("---")
    return "\n".join(lines)


def build_raw_note_markdown(room: str, day_str: str, agent: str) -> str:
    """Template for a single agent's isolated daily raw note (`vectorize: false`)."""
    d_obj = _dt.date.fromisoformat(day_str)
    fm = build_frontmatter(
        project=room,
        tier="raw",
        date_str=day_str,
        week=iso_week_label(d_obj),
        month=day_str[:7],
        agents=[agent],
        vectorize=False,
    )
    return (
        f"{fm}\n\n"
        f"# {day_str} · Raw notes ({room} / @{agent})\n\n"
        f"> Private working log for @{agent} (Tier 2, vectorize: false). "
        f"Separate logs prevent concurrent edits. Run xingyu daily to consolidate into daily-{day_str}.\n\n"
        f"## {SECTION_ADR}\n\n"
        f"## {SECTION_MILESTONES}\n\n"
        f"## {SECTION_RULES}\n"
    )


def build_daily_log_markdown(room: str, day_str: str, agents: list[str] | None = None) -> str:
    """Template for the consolidated daily War Room log (Tier 2 only)."""
    d_obj = _dt.date.fromisoformat(day_str)
    fm = build_frontmatter(
        project=room,
        tier="daily",
        date_str=day_str,
        week=iso_week_label(d_obj),
        month=day_str[:7],
        agents=agents or [],
        vectorize=True,
    )
    return (
        f"{fm}\n\n"
        f"# {day_str} · Daily log ({room})\n\n"
        f"> Automated records in {room} / {LOG_SUBSPACE_NAME}. "
        f"Capture decisions, milestones and lessons with evidence. Run xingyu weekly to aggregate.\n\n"
        f"## {SECTION_ADR}\n\n"
        f"## {SECTION_MILESTONES}\n\n"
        f"## {SECTION_RULES}\n"
    )


def _normalize_tags(tags: list[str] | str | None) -> list[str]:
    if not tags:
        return []
    raw_items = tags.split(",") if isinstance(tags, str) else list(tags)
    out: list[str] = []
    for item in raw_items:
        s = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff_\-]+", "", item.strip().lstrip("#")).lower()
        if s and f"#{s}" not in out:
            out.append(f"#{s}")
    return out[:6]


def format_structured_entry(
    entry_title: str,
    summary: str,
    *,
    section_heading: str = SECTION_ADR,
    entry_id: str = "",
    agent: str = "",
    module: str = "",
    tags: list[str] | str | None = None,
    anchors: list[str] | str | None = None,
    reason: str = "",
    ref: str = "",
    raw_slug: str = "",
    conflict_note: str = "",
    day_str: str = "",
    time_str: str = "",
) -> str:
    """Format a compact, BM25-friendly anchored Markdown block for fast exact + semantic lookup."""
    day = day_str or _dt.date.today().isoformat()
    ts = time_str or _dt.datetime.now().strftime("%H:%M")
    type_code = SECTION_TYPE_CODES.get(section_heading, "NOTE")
    eid = entry_id.strip() or f"{type_code}-{day.replace('-', '')}-{ts.replace(':', '')}"
    t = sanitize_single_line(entry_title, 80)
    s = sanitize_single_line(summary, 240)

    tag_list = _normalize_tags(tags)
    tag_str = " ".join(f"`{tg}`" for tg in tag_list) if tag_list else "`#general`"
    mod_str = f"`{sanitize_single_line(module, 40)}`" if module.strip() else "`core`"

    anchor_items = (
        [a.strip() for a in anchors.split(",") if a.strip()]
        if isinstance(anchors, str)
        else [str(a).strip() for a in (anchors or []) if str(a).strip()]
    )
    anchor_str = " · ".join(f"`{sanitize_single_line(a, 80)}`" for a in anchor_items[:5])

    trace_parts: list[str] = [f"`{day} {ts}`"]
    if agent.strip():
        trace_parts.append(f"`@{sanitize_single_line(agent, 24)}`")
    if ref.strip():
        trace_parts.append(f"`ref:{sanitize_single_line(ref, 60)}`")
    if raw_slug.strip():
        trace_parts.append(f"`raw:{sanitize_single_line(raw_slug, 60)}`")

    lines = [
        f"### [{eid}] {t}",
        f"- **Type**: `{type_code}` | **Module**: {mod_str} | **Tags**: {tag_str}",
    ]
    if anchor_str:
        lines.append(f"- **Anchors**: {anchor_str}")
    lines.append(f"- **Provenance**: {' · '.join(trace_parts)}")
    lines.append(f"- **Conclusion**: {s}")
    if reason.strip():
        lines.append(f"- **Evidence**: {sanitize_single_line(reason, 160)}")
    if conflict_note.strip():
        lines.append(f"- **Conflict**: ⚠️ Review potential conflict with Tier 1 policy: {sanitize_single_line(conflict_note, 160)}")
    return "\n".join(lines)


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
    Create project and log spaces under the War Room. Preserve explicit and legacy bindings.
      Tier 1: project space (`room`) — curated human docs only, never written by AI auto-log.
      Tier 2: child space (`War Room · Automatic records`, parent_space_id=Tier 1) — raw/daily/weekly/monthly.
    """
    if not url or not pat:
        return {"ok": False, "error": "missing XINGYU url or pat"}

    root_slug = slugify_room(room)
    log_slug = f"{root_slug}{LOG_SUBSPACE_SUFFIX}"

    spaces: list[dict[str, Any]] = []
    if not project_space_id.strip() or not log_space_id.strip():
        sp_res = call_fn(url, pat, "space_list", {"limit": 50})
        spaces = sp_res.get("spaces") or []

    lab = next((sp for sp in spaces if sp.get("slug") == LAB_SLUG), None)
    if lab and (lab.get("parent_space_id") or lab.get("name") not in (LAB_NAME, "\u4f5c\u6218\u5b9e\u9a8c\u5ba4")):
        return {"ok": False, "error": "The War Room slug is in use. Check the existing space binding."}
    lab_id = str((lab or {}).get("id") or "")
    resolved_root_id = project_space_id.strip()
    created_root = False
    if not resolved_root_id:
        # Prefer the project container. Recognize legacy roots by their log child.
        legacy_parent = next((sp.get("parent_space_id") for sp in spaces if sp.get("slug") == log_slug), None)
        for sp in spaces:
            if lab_id and sp.get("parent_space_id") != lab_id:
                continue
            sp_name = str(sp.get("name") or "").strip().lower()
            sp_slug = str(sp.get("slug") or "").strip().lower()
            if sp_name == room.strip().lower() or sp_slug == root_slug:
                resolved_root_id = str(sp.get("id") or "")
                break
        if not resolved_root_id and legacy_parent and any(
            sp.get("id") == legacy_parent and sp.get("slug") == root_slug for sp in spaces
        ):
            resolved_root_id = str(legacy_parent)

    if not resolved_root_id:
        if not auto_create:
            return {"ok": False, "error": f"project space not found for room={room} (auto_create=False)"}
        if not lab_id:
            lab_created = call_fn(url, pat, "space_create", {
                "name": LAB_NAME, "slug": LAB_SLUG,
                "description": "Project documents and their separate automated logs.",
            })
            lab_id = str(lab_created.get("id") or lab_created.get("space_id") or "")
            if not lab_id:
                return {"ok": False, "error": "Could not create the War Room. No project was created."}
        sp_created = call_fn(url, pat, "space_create", {
            "name": room.strip(),
            "slug": root_slug,
            "parent_space_id": lab_id,
            "description": f"Curated architecture and documents for {room}. Automated notes live in a separate child space.",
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
            if sp_parent == resolved_root_id and (sp_slug == log_slug or sp_name in (LOG_SUBSPACE_NAME, "\u4f5c\u6218\u5b9e\u9a8c\u5ba4 · \u81ea\u52a8\u8bb0\u5f55")):
                resolved_log_id = str(sp.get("id") or "")
                break

    if not resolved_log_id and resolved_root_id and auto_create:
        sub_created = call_fn(url, pat, "space_create", {
            "name": LOG_SUBSPACE_NAME,
            "slug": log_slug,
            "parent_space_id": resolved_root_id,
            "description": f"Raw notes and daily, weekly and monthly summaries for {room}.",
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


def _assert_tier2(project_space_id: str, log_space_id: str) -> str | None:
    if not log_space_id.strip():
        return "log_space_id (Tier 2) is required; refusing to write to Tier 1"
    if log_space_id.strip() == project_space_id.strip():
        return "log_space_id must be a Tier 2 child space distinct from project_space_id"
    return None


def ensure_raw_note_doc(
    url: str,
    pat: str,
    *,
    log_space_id: str,
    room: str,
    agent: str,
    day: _dt.date | None = None,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """Find or create a per-agent daily raw note (`raw-YYYY-MM-DD-<agent>`) in Tier 2."""
    target_day = day or _dt.date.today()
    day_str = target_day.isoformat()
    ag = slugify_room(agent)
    raw_slug = f"raw-{day_str}-{ag}"

    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 50})
    for d in dl.get("documents") or []:
        if str(d.get("slug") or "").strip() == raw_slug:
            return {"doc_id": str(d.get("id") or ""), "slug": raw_slug, "day": day_str, "agent": ag, "created": False}

    dc = call_fn(url, pat, "document_create", {
        "space_id": log_space_id,
        "title": f"{day_str} · Raw notes ({room} / @{ag})",
        "slug": raw_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-raw:{slugify_room(room)}:{day_str}:{ag}",
        "content_markdown": build_raw_note_markdown(room, day_str, ag),
    })
    return {
        "doc_id": str(dc.get("document_id") or dc.get("id") or ""),
        "slug": raw_slug,
        "day": day_str,
        "agent": ag,
        "created": True,
    }


def record_raw_note(
    url: str,
    pat: str,
    *,
    room: str,
    project_space_id: str,
    log_space_id: str,
    agent: str,
    section_key: str,
    entry_title: str,
    summary: str,
    module: str = "",
    tags: list[str] | str | None = None,
    anchors: list[str] | str | None = None,
    reason: str = "",
    ref: str = "",
    day: _dt.date | None = None,
    time_str: str = "",
    entry_block: str = "",
    dedup_token: str = "",
    call_fn=mcp_call,
) -> dict[str, Any]:
    """Write one anchored entry into an agent's own daily raw note (zero cross-agent write conflict).

    `entry_block` lets callers build the Markdown block once and mirror the exact
    same content to a local `.ai/` journal without spending extra model tokens.
    """
    err = _assert_tier2(project_space_id, log_space_id)
    if err:
        return {"ok": False, "error": err}
    if is_noise_entry(entry_title, summary):
        return {"ok": False, "skipped": True, "reason": "filtered as noise/too short"}

    heading = VALID_SECTIONS.get(section_key.strip().lower(), section_key.strip())
    raw_doc = ensure_raw_note_doc(url, pat, log_space_id=log_space_id, room=room, agent=agent, day=day, call_fn=call_fn)
    doc_id = raw_doc["doc_id"]

    doc = call_fn(url, pat, "document_get", {"document_id": doc_id, "mode": "full"})
    existing_body = str(doc.get("content_markdown") or doc.get("content") or "")
    base_version = int(doc.get("head_version") or 1)

    token = sanitize_single_line(dedup_token or ref, 60) if (dedup_token or ref).strip() else sanitize_single_line(entry_title, 80)
    if token and token in existing_body:
        return {
            "ok": True,
            "skipped": True,
            "doc_id": doc_id,
            "slug": raw_doc["slug"],
            "day": raw_doc["day"],
            "agent": raw_doc["agent"],
            "entry": entry_block.strip() if entry_block else "",
            "reason": f"already recorded ({token})",
        }

    block = entry_block.strip() if entry_block.strip() else format_structured_entry(
        entry_title,
        summary,
        section_heading=heading,
        agent=raw_doc["agent"],
        module=module,
        tags=tags,
        anchors=anchors,
        reason=reason,
        ref=ref,
        raw_slug=raw_doc["slug"],
        day_str=raw_doc["day"],
        time_str=time_str,
    )
    patch_res = call_fn(url, pat, "document_patch", {
        "document_id": doc_id,
        "base_version": base_version,
        "change_summary": f"Raw notes [@{raw_doc['agent']} / {heading}] {sanitize_single_line(entry_title, 60)}",
        "ops": [{
            "op": "insert_after_heading",
            "heading": _stored_heading(existing_body, heading),
            "new_text": f"\n{block}\n",
        }],
    })
    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "kind": "raw",
        "agent": raw_doc["agent"],
        "slug": raw_doc["slug"],
        "doc_id": doc_id,
        "day": raw_doc["day"],
        "head_version": patch_res.get("head_version"),
        "entry": block,
    }


def ensure_daily_log_doc(
    url: str,
    pat: str,
    *,
    log_space_id: str,
    room: str,
    day: _dt.date | None = None,
    agents: list[str] | None = None,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """Find or create today's consolidated daily log document strictly inside Tier 2 `log_space_id`."""
    target_day = day or _dt.date.today()
    day_str = target_day.isoformat()
    daily_slug = f"daily-{day_str}"

    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 50})
    for d in dl.get("documents") or []:
        if str(d.get("slug") or "").strip() == daily_slug:
            return {"doc_id": str(d.get("id") or ""), "slug": daily_slug, "day": day_str, "created": False}

    dc = call_fn(url, pat, "document_create", {
        "space_id": log_space_id,
        "title": f"{day_str} · Daily log ({room})",
        "slug": daily_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-daily:{slugify_room(room)}:{day_str}",
        "content_markdown": build_daily_log_markdown(room, day_str, agents=agents),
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
    agent: str = "",
    module: str = "",
    tags: list[str] | str | None = None,
    anchors: list[str] | str | None = None,
    reason: str = "",
    ref: str = "",
    raw_slug: str = "",
    day: _dt.date | None = None,
    check_contradictions: bool = True,
    remember_key: str = "",
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Append one clean, anchored, contradiction-checked entry into Tier 2's daily log doc.
    Never writes to Tier 1 (`project_space_id`); Tier 1 is only read for contradiction checking.
    """
    err = _assert_tier2(project_space_id, log_space_id)
    if err:
        return {"ok": False, "error": err}
    if is_noise_entry(entry_title, summary):
        return {"ok": False, "skipped": True, "reason": "filtered as noise/too short"}

    heading = VALID_SECTIONS.get(section_key.strip().lower(), section_key.strip())
    daily = ensure_daily_log_doc(url, pat, log_space_id=log_space_id, room=room, day=day, call_fn=call_fn)
    doc_id = daily["doc_id"]

    doc = call_fn(url, pat, "document_get", {"document_id": doc_id, "mode": "full"})
    existing_body = str(doc.get("content_markdown") or doc.get("content") or "")
    base_version = int(doc.get("head_version") or 1)

    dedup_token = sanitize_single_line(ref, 60) if ref.strip() else sanitize_single_line(entry_title, 80)
    if dedup_token and dedup_token in existing_body:
        return {"ok": True, "skipped": True, "doc_id": doc_id, "day": daily["day"], "reason": f"already recorded ({dedup_token})"}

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
                    conflict_note = str(contradictions[0].get("conflict_reason") or "Conflict with Tier 1 policy")
        except Exception:
            pass

    block = format_structured_entry(
        entry_title,
        summary,
        section_heading=heading,
        agent=agent,
        module=module,
        tags=tags,
        anchors=anchors,
        reason=reason,
        ref=ref,
        raw_slug=raw_slug,
        conflict_note=conflict_note,
        day_str=daily["day"],
    )
    patch_res = call_fn(url, pat, "document_patch", {
        "document_id": doc_id,
        "base_version": base_version,
        "change_summary": f"Daily log [{daily['day']} / {heading}] {sanitize_single_line(entry_title, 60)}",
        "ops": [{
            "op": "insert_after_heading",
            "heading": _stored_heading(existing_body, heading),
            "new_text": f"\n{block}\n",
        }],
    })

    mem_recorded = False
    if remember_key.strip() and not conflict_note:
        try:
            call_fn(url, pat, "memory_remember", {
                "canonical_key": remember_key.strip(),
                "scope_type": "space",
                "scope_id": log_space_id,
                "memory_type": "semantic" if section_key == "adr" else "procedural",
                "source_type": "document_extract",
                "source_ref": f"{daily['slug']}:{ref or doc_id}",
                "idempotency_key": f"xy-mem:{remember_key.strip()}:{sanitize_single_line(ref or entry_title, 40)}",
                "content": {
                    "room": room,
                    "day": daily["day"],
                    "module": module or "core",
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
        "entry": block,
        "contradictions": contradictions,
        "memory_recorded": mem_recorded,
    }


def _extract_section_entries(markdown: str) -> dict[str, list[str]]:
    """
    Extract both structured `### [ID] Title` blocks and legacy `- **...**` single-line bullets
    grouped by the three canonical sections.
    """
    buckets: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    current_sec = ""
    current_block: list[str] = []

    def flush_block() -> None:
        nonlocal current_block
        if current_sec and current_block:
            text = "\n".join(current_block).strip()
            if text:
                buckets[current_sec].append(text)
        current_block = []

    for raw in markdown.splitlines():
        s = raw.rstrip()
        st = s.strip()
        if st.startswith("## "):
            flush_block()
            h = st[3:].strip()
            h = _SECTION_ALIASES.get(h, h)
            current_sec = h if h in buckets else ""
            continue
        if not current_sec:
            continue
        if st.startswith("### "):
            flush_block()
            current_block = [st]
        elif current_block:
            if st == "":
                flush_block()
            else:
                current_block.append(st)
        elif st.startswith("- "):
            # Exclude empty template bullets from rollups.
            if st.startswith("- (No ") or re.match(r"^-\s*\uff08(\u5f53\u65e5\u65e0|\u672c\u5468\u65e0|\u672c\u6708\u65e0|\u5f85\u8865\u5145|\u91cd\u5927\u6280\u672f\u9009\u578b|\u901a\u8fc7 `xingyu)", st):
                continue
            buckets[current_sec].append(st)
    flush_block()
    return buckets


def _dedup_key(entry_text: str) -> str:
    first_line = entry_text.splitlines()[0].strip()
    m_ref = re.search(r"`ref:([^`]+)`", entry_text)
    if m_ref:
        return f"ref:{m_ref.group(1)}"
    return re.sub(r"\s+", " ", first_line).lower()


def consolidate_daily_from_raw(
    url: str,
    pat: str,
    *,
    room: str,
    project_space_id: str,
    log_space_id: str,
    day: _dt.date | None = None,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Single-curator daily rollup: gather all per-agent `raw-YYYY-MM-DD-*` docs in Tier 2,
    deduplicate entries, write/update `daily-YYYY-MM-DD`, and link `daily -> raw` via `relation_create`.
    """
    err = _assert_tier2(project_space_id, log_space_id)
    if err:
        return {"ok": False, "error": err}

    target_day = day or _dt.date.today()
    day_str = target_day.isoformat()
    daily_slug = f"daily-{day_str}"

    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 50})
    docs = dl.get("documents") or []

    raw_docs: list[tuple[str, str, str]] = []  # (agent, slug, doc_id)
    existing_daily_id = ""
    for d in docs:
        slug = str(d.get("slug") or "").strip()
        if slug == daily_slug:
            existing_daily_id = str(d.get("id") or "")
            continue
        m = _RAW_SLUG_RE.match(slug)
        if m and m.group(1) == day_str:
            raw_docs.append((m.group(2), slug, str(d.get("id") or "")))

    raw_docs.sort(key=lambda x: x[0])
    if not raw_docs:
        return {"ok": True, "skipped": True, "day": day_str, "reason": f"no raw-{day_str}-* notes found"}

    merged: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    seen: set[str] = set()
    agents_found = [ag for ag, _, _ in raw_docs]

    # Preserve existing curated entries in daily-YYYY-MM-DD first
    base_version = 1
    if existing_daily_id:
        cur = call_fn(url, pat, "document_get", {"document_id": existing_daily_id, "mode": "full"}) or {}
        base_version = int(cur.get("head_version") or 1)
        cur_body = str(cur.get("content_markdown") or cur.get("content") or "")
        for sec, items in _extract_section_entries(cur_body).items():
            for it in items:
                k = f"{sec}:{_dedup_key(it)}"
                if k not in seen:
                    seen.add(k)
                    merged[sec].append(it)

    for _ag, _slug, rid in raw_docs:
        r_full = call_fn(url, pat, "document_get", {"document_id": rid, "mode": "full"}) or {}
        body = str(r_full.get("content_markdown") or r_full.get("content") or "")
        for sec, items in _extract_section_entries(body).items():
            for it in items:
                k = f"{sec}:{_dedup_key(it)}"
                if k not in seen:
                    seen.add(k)
                    merged[sec].append(it)

    fm = build_frontmatter(
        project=room,
        tier="daily",
        date_str=day_str,
        week=iso_week_label(target_day),
        month=day_str[:7],
        agents=agents_found,
        vectorize=True,
    )
    raw_refs = ", ".join(f"`{slug}`" for _, slug, _ in raw_docs)
    lines: list[str] = [
        fm,
        "",
        f"# {day_str} · Daily log ({room})",
        "",
        f"> Consolidated from agent notes ({raw_refs}). Includes anchors and source references.",
        "",
        f"## {SECTION_ADR}",
        "",
        *([ "\n\n".join(merged[SECTION_ADR]) ] if merged[SECTION_ADR] else ["- (No new decisions today)"]),
        "",
        f"## {SECTION_MILESTONES}",
        "",
        *([ "\n\n".join(merged[SECTION_MILESTONES]) ] if merged[SECTION_MILESTONES] else ["- (No integration milestones today)"]),
        "",
        f"## {SECTION_RULES}",
        "",
        *([ "\n\n".join(merged[SECTION_RULES]) ] if merged[SECTION_RULES] else ["- (No new lessons today)"]),
        "",
    ]
    daily_md = "\n".join(lines)

    if existing_daily_id:
        upd = call_fn(url, pat, "document_update", {
            "document_id": existing_daily_id,
            "base_version": base_version,
            "title": f"{day_str} · Daily log ({room})",
            "content_markdown": daily_md,
            "change_summary": f"Consolidate {day_str} notes ({', '.join(agents_found)})",
        })
        daily_doc_id = existing_daily_id
        head_ver = upd.get("head_version")
    else:
        created = call_fn(url, pat, "document_create", {
            "space_id": log_space_id,
            "title": f"{day_str} · Daily log ({room})",
            "slug": daily_slug,
            "ownership_type": "personal",
            "idempotency_key": f"xy-daily:{slugify_room(room)}:{day_str}",
            "content_markdown": daily_md,
        })
        daily_doc_id = str(created.get("document_id") or created.get("id") or "")
        head_ver = 1

    # Graph-first O(1) traceability: link daily -> each raw note with verified MCP schema
    linked_raws: list[str] = []
    for _ag, slug, rid in raw_docs:
        try:
            call_fn(url, pat, "relation_create", {
                "source_document_id": daily_doc_id,
                "target_document_id": rid,
                "target_uri": f"xingyu://documents/{rid}",
                "relation_type": "derived",
                "idempotency_key": f"xy-rel:{daily_doc_id}:{rid}:derived",
            })
            linked_raws.append(slug)
        except Exception:
            pass

    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "day": day_str,
        "doc_id": daily_doc_id,
        "head_version": head_ver,
        "agents_consolidated": agents_found,
        "linked_raws": linked_raws,
        "counts": {k: len(v) for k, v in merged.items()},
    }


def _collect_daily_docs(
    url: str,
    pat: str,
    log_space_id: str,
    daily_matches: list[tuple[str, str]],
    call_fn=mcp_call,
    *,
    require_full: bool = False,
) -> dict[str, list[str]]:
    merged: dict[str, list[str]] = {SECTION_ADR: [], SECTION_MILESTONES: [], SECTION_RULES: []}
    seen: set[str] = set()
    for day_str, did in daily_matches:
        d_full = call_fn(url, pat, "document_get", {"document_id": did, "mode": "full"}) or {}
        if require_full and (
            d_full.get("ok") is False or d_full.get("truncated")
            or not isinstance(d_full.get("content_markdown", d_full.get("content")), str)
        ):
            raise RuntimeError(f"could not read full daily log {day_str}")
        body = str(d_full.get("content_markdown") or d_full.get("content") or "")
        for sec, items in _extract_section_entries(body).items():
            for it in items:
                k = f"{sec}:{_dedup_key(it)}"
                if k in seen:
                    continue
                seen.add(k)
                if it.startswith("### "):
                    merged[sec].append(it)
                elif it.startswith("- **"):
                    merged[sec].append(it.replace("- **", f"- **{day_str} ", 1))
                else:
                    merged[sec].append(f"- [{day_str}] {it[2:]}")
    return merged


def sync_weekly_summary(
    url: str,
    pat: str,
    *,
    room: str,
    log_space_id: str,
    week_label: str = "",
    call_fn=mcp_call,
) -> dict[str, Any]:
    """Distill all daily logs in Tier 2 (`log_space_id`) for the target ISO week into `weekly-YYYY-Www`."""
    if not log_space_id.strip():
        return {"ok": False, "error": "log_space_id (Tier 2) is required"}

    target_week = week_label.strip() or iso_week_label(_dt.date.today())
    weekly_slug = f"weekly-{target_week}"

    # The directory is sorted by updated_at, not by the date embedded in a
    # slug. Even older pages can contain a target daily log or its weekly doc.
    daily_by_date: dict[str, str] = {}
    existing_weekly_id = ""
    cursor = ""
    seen_cursors: set[str] = set()
    while True:
        args: dict[str, Any] = {"space_id": log_space_id, "limit": 50}
        if cursor:
            args["cursor"] = cursor
        dl = call_fn(url, pat, "document_list", args)
        if not isinstance(dl, dict) or dl.get("ok") is False or not isinstance(dl.get("documents"), list):
            return {"ok": False, "week": target_week, "error": "could not list weekly source documents"}
        docs = dl["documents"]
        for d in docs:
            slug = str(d.get("slug") or "").strip()
            if slug == weekly_slug:
                did = str(d.get("id") or "")
                if not did or (existing_weekly_id and existing_weekly_id != did):
                    return {"ok": False, "week": target_week, "error": "ambiguous weekly document ID"}
                existing_weekly_id = did
                continue
            m = _DAILY_SLUG_RE.match(slug)
            if not m:
                continue
            try:
                d_obj = _dt.date.fromisoformat(m.group(1))
            except ValueError:
                continue
            if iso_week_label(d_obj) == target_week:
                day_str = m.group(1)
                did = str(d.get("id") or "")
                if not did or (day_str in daily_by_date and daily_by_date[day_str] != did):
                    return {"ok": False, "week": target_week, "error": f"ambiguous daily document ID for {day_str}"}
                daily_by_date[day_str] = did

        # A full page from a legacy server without pagination metadata cannot
        # prove completeness. Never overwrite the archive from that partial list.
        if "has_more" not in dl and len(docs) >= args["limit"]:
            return {"ok": False, "week": target_week, "error": "document_list pagination metadata missing"}
        if not dl.get("has_more"):
            break
        cursor = dl.get("next_cursor")
        if not isinstance(cursor, str) or not cursor or cursor in seen_cursors:
            return {"ok": False, "week": target_week, "error": "invalid or repeated document_list cursor"}
        seen_cursors.add(cursor)

    daily_matches = sorted(daily_by_date.items())
    if not daily_matches:
        return {"ok": True, "skipped": True, "week": target_week, "reason": "no daily logs found for this week"}

    merged = _collect_daily_docs(url, pat, log_space_id, daily_matches, call_fn=call_fn, require_full=True)
    days_list = ", ".join(d for d, _ in daily_matches)
    fm = build_frontmatter(project=room, tier="weekly", week=target_week, month=daily_matches[-1][0][:7], vectorize=True)
    lines: list[str] = [
        fm,
        "",
        f"# {target_week} · Weekly summary ({room})",
        "",
        f"> Daily logs from {room} / {LOG_SUBSPACE_NAME} for {days_list}. Includes original anchors and raw: references.",
        "",
        "## 1. Weekly decisions (ADR)",
        "",
        *([ "\n\n".join(merged[SECTION_ADR]) ] if merged[SECTION_ADR] else ["- (No new decisions this week)"]),
        "",
        "## 2. Weekly milestones",
        "",
        *([ "\n\n".join(merged[SECTION_MILESTONES]) ] if merged[SECTION_MILESTONES] else ["- (No integration milestones this week)"]),
        "",
        "## 3. Weekly lessons",
        "",
        *([ "\n\n".join(merged[SECTION_RULES]) ] if merged[SECTION_RULES] else ["- (No new lessons this week)"]),
        "",
    ]
    weekly_md = "\n".join(lines)

    if existing_weekly_id:
        cur = call_fn(url, pat, "document_get", {"document_id": existing_weekly_id, "mode": "full"})
        if not isinstance(cur, dict) or cur.get("ok") is False or not cur.get("head_version"):
            return {"ok": False, "week": target_week, "error": "could not read existing weekly document version"}
        base_ver = int(cur["head_version"])
        upd = call_fn(url, pat, "document_update", {
            "document_id": existing_weekly_id,
            "base_version": base_ver,
            "title": f"{target_week} · Weekly summary ({room})",
            "content_markdown": weekly_md,
            "change_summary": f"Refresh weekly summary {target_week} from {len(daily_matches)} daily logs",
        })
        # MCP update may return a proposal or conflict without changing the head.
        if upd.get("ok") is False or upd.get("status") != "updated" or not upd.get("head_version"):
            return {"ok": False, "week": target_week, "error": f"weekly update not committed: {upd.get('status') or 'unknown'}"}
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
        "title": f"{target_week} · Weekly summary ({room})",
        "slug": weekly_slug,
        "ownership_type": "personal",
        "idempotency_key": f"xy-weekly:{slugify_room(room)}:{target_week}",
        "content_markdown": weekly_md,
    })
    doc_id = str(created.get("document_id") or created.get("id") or "")
    if created.get("ok") is False or not doc_id:
        return {"ok": False, "week": target_week, "error": "weekly document creation not confirmed"}
    return {
        "ok": True,
        "skipped": False,
        "tier": 2,
        "week": target_week,
        "doc_id": doc_id,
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
    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 50})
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

    merged = _collect_daily_docs(url, pat, log_space_id, daily_matches, call_fn=call_fn)
    fm = build_frontmatter(project=room, tier="monthly", month=target_month, vectorize=True)
    lines: list[str] = [
        fm,
        "",
        f"# {target_month} · Monthly summary ({room})",
        "",
        f"> Monthly archive for {target_month} from {len(daily_matches)} logs in {room} / {LOG_SUBSPACE_NAME}. Includes original anchors and raw: references.",
        "",
        "## 1. Monthly decisions (ADR)",
        "",
        *([ "\n\n".join(merged[SECTION_ADR]) ] if merged[SECTION_ADR] else ["- (No new decisions this month)"]),
        "",
        "## 2. Monthly milestones",
        "",
        *([ "\n\n".join(merged[SECTION_MILESTONES]) ] if merged[SECTION_MILESTONES] else ["- (No integration milestones this month)"]),
        "",
        "## 3. Monthly lessons",
        "",
        *([ "\n\n".join(merged[SECTION_RULES]) ] if merged[SECTION_RULES] else ["- (No new lessons this month)"]),
        "",
    ]
    monthly_md = "\n".join(lines)

    if existing_monthly_id:
        cur = call_fn(url, pat, "document_get", {"document_id": existing_monthly_id, "mode": "full"})
        base_ver = int(cur.get("head_version") or 1)
        upd = call_fn(url, pat, "document_update", {
            "document_id": existing_monthly_id,
            "base_version": base_ver,
            "title": f"{target_month} · Monthly summary ({room})",
            "content_markdown": monthly_md,
            "change_summary": f"Refresh monthly summary {target_month} from {len(daily_matches)} daily logs",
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
        "title": f"{target_month} · Monthly summary ({room})",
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


def build_curator_dispatch_prompt(
    *,
    room: str,
    log_space_id: str,
    day_str: str,
    repo_dir: str,
) -> str:
    """
    Build the prompt for a dedicated Knowledge Curator running in an isolated session (`session="curator"`).
    The curator is encouraged to read source code or ask authoring agents if any raw note is unclear,
    then synthesize a cohesive, readable daily article with strict anchors and O(1) derived relations.
    """
    return (
        f"[XINGYU Knowledge Curator — Isolated Session `curator` | room={room} | date={day_str}]\n"
        f"You are the dedicated Knowledge Curator (separate from coding sessions). Do NOT edit repository source code.\n"
        f"Your goal: produce a clear, cohesive, high-signal daily article for `{room}` in Tier-2 space `{log_space_id}` (`daily-{day_str}`), and refresh this week's summary.\n\n"
        f"Workflow:\n"
        f"1. Read all per-agent raw notes (`raw-{day_str}-*`) in Tier-2 space `{log_space_id}` via XINGYU MCP (`document_list` + `document_get`).\n"
        f"2. Verify clarity & accuracy: if any claim, line number, or root cause is vague or contradictory, you MAY:\n"
        f"   - Read the actual repository files under `{repo_dir}` (read-only) to verify exact file paths, symbols, and line numbers;\n"
        f"   - Or post a targeted `kind=\"question\"` in War Room `{room}` to the authoring agent if critical context is missing.\n"
        f"3. Run deterministic rollup & relation linking first:\n"
        f"   `Remove-Item Env:SSLKEYLOGFILE -ErrorAction SilentlyContinue; uv run --no-project python E:\\ProjectMyNew\\xingyu\\engine\\scripts\\xingyu.py daily --dir \"{repo_dir}\" --date {day_str}`\n"
        f"4. Polish `daily-{day_str}` (ONLY in Tier-2 space `{log_space_id}`, NEVER touch Tier-1) by adding a crisp `## 0. Daily highlights` (3-5 lines synthesizing how today's findings connect into one coherent story) via `document_patch`, while keeping YAML frontmatter and all `### [ADR/MS/RULE-...]` anchored blocks intact.\n"
        f"5. Refresh the weekly rollup:\n"
        f"   `Remove-Item Env:SSLKEYLOGFILE -ErrorAction SilentlyContinue; uv run --no-project python E:\\ProjectMyNew\\xingyu\\engine\\scripts\\xingyu.py weekly --dir \"{repo_dir}\"`\n"
        f"6. Reply concisely with: daily doc_id, weekly doc_id, linked_raws count, and any code verifications or follow-up questions raised."
    )


CANONICAL_ADR_SLUG = "canonical-architecture-adr"
CANONICAL_SECTION = "Canonical ADR"


def promote_entry_to_tier1(
    url: str,
    pat: str,
    *,
    room: str,
    project_space_id: str,
    log_space_id: str,
    entry_id: str,
    force: bool = False,
    call_fn=mcp_call,
) -> dict[str, Any]:
    """
    Human-invoked promotion gate: locate an anchored `### [<entry_id>] ...` block in Tier-2
    (`daily-*` / `weekly-*` / `monthly-*`), run Contradiction Guard against Tier-1, and promote it
    into Tier-1's canonical architecture document (`canonical-architecture-adr`) with a `derived` link.
    """
    eid = entry_id.strip().strip("[]")
    if not eid:
        return {"ok": False, "error": "entry_id is required (e.g. ADR-20261216-1907)"}
    if not project_space_id.strip() or not log_space_id.strip():
        return {"ok": False, "error": "both project_space_id (Tier 1) and log_space_id (Tier 2) are required"}

    # 1. Locate the entry block in Tier-2 curated logs (prefer daily -> weekly -> monthly)
    dl = call_fn(url, pat, "document_list", {"space_id": log_space_id, "limit": 50})
    candidates = [
        d for d in (dl.get("documents") or [])
        if str(d.get("slug") or "").startswith(("daily-", "weekly-", "monthly-"))
    ]
    found_block = ""
    source_doc_id = ""
    source_slug = ""
    marker = f"### [{eid}]"
    for d in candidates:
        did = str(d.get("id") or "")
        full = call_fn(url, pat, "document_get", {"document_id": did, "mode": "full"}) or {}
        body = str(full.get("content_markdown") or full.get("content") or "")
        if marker not in body:
            continue
        for items in _extract_section_entries(body).values():
            for it in items:
                if it.startswith(marker):
                    found_block = it
                    source_doc_id = did
                    source_slug = str(d.get("slug") or "")
                    break
            if found_block:
                break
        if found_block:
            break

    if not found_block:
        return {"ok": False, "error": f"entry [{eid}] not found in Tier-2 daily/weekly/monthly logs"}

    # 2. Contradiction Guard against Tier-1 before promotion
    contradictions: list[dict[str, Any]] = []
    try:
        cg = call_fn(url, pat, "knowledge_check_contradictions", {
            "statement": found_block[:800],
            "space_id": project_space_id,
            "top_k": 5,
        })
        if cg.get("consistent") is False:
            contradictions = cg.get("contradictions") or []
            if contradictions and not force:
                return {
                    "ok": False,
                    "blocked_by_contradiction": True,
                    "entry_id": eid,
                    "contradictions": contradictions,
                    "hint": "Review the conflict with existing Tier 1 policy before overriding with --force.",
                }
    except Exception:
        pass

    # 3. Find or create Tier-1 canonical document
    t1_docs = call_fn(url, pat, "document_list", {"space_id": project_space_id, "limit": 50})
    canonical_doc_id = ""
    for d in t1_docs.get("documents") or []:
        if str(d.get("slug") or "").strip() == CANONICAL_ADR_SLUG:
            canonical_doc_id = str(d.get("id") or "")
            break

    if not canonical_doc_id:
        fm = build_frontmatter(project=room, tier="canonical", vectorize=True)
        init_md = (
            f"{fm}\n\n"
            f"# {room} · Architecture and decisions\n\n"
            f"> Tier 1 decisions for {room}. Promote only reviewed items from Tier 2.\n\n"
            f"## {CANONICAL_SECTION}\n"
        )
        dc = call_fn(url, pat, "document_create", {
            "space_id": project_space_id,
            "title": f"{room} · Architecture and decisions",
            "slug": CANONICAL_ADR_SLUG,
            "ownership_type": "personal",
            "idempotency_key": f"xy-canonical:{slugify_room(room)}",
            "content_markdown": init_md,
        })
        canonical_doc_id = str(dc.get("document_id") or dc.get("id") or "")

    cur = call_fn(url, pat, "document_get", {"document_id": canonical_doc_id, "mode": "full"}) or {}
    cur_body = str(cur.get("content_markdown") or cur.get("content") or "")
    base_ver = int(cur.get("head_version") or 1)
    if marker in cur_body:
        return {"ok": True, "skipped": True, "entry_id": eid, "canonical_doc_id": canonical_doc_id, "reason": "already promoted"}

    promoted_block = f"{found_block}\n- **Promoted from**: `{source_slug}` (`{_dt.date.today().isoformat()}`)"
    patch_res = call_fn(url, pat, "document_patch", {
        "document_id": canonical_doc_id,
        "base_version": base_ver,
        "change_summary": f"Promote [{eid}] to Tier 1",
        "ops": [{
            "op": "insert_after_heading",
            "heading": _stored_heading(cur_body, CANONICAL_SECTION),
            "new_text": f"\n{promoted_block}\n",
        }],
    })

    relation_linked = False
    if source_doc_id:
        try:
            call_fn(url, pat, "relation_create", {
                "source_document_id": canonical_doc_id,
                "target_document_id": source_doc_id,
                "target_uri": f"xingyu://documents/{source_doc_id}",
                "relation_type": "derived",
                "idempotency_key": f"xy-promote:{canonical_doc_id}:{source_doc_id}:{eid}",
            })
            relation_linked = True
        except Exception:
            pass

    return {
        "ok": True,
        "skipped": False,
        "entry_id": eid,
        "source_slug": source_slug,
        "canonical_doc_id": canonical_doc_id,
        "head_version": patch_res.get("head_version"),
        "relation_linked": relation_linked,
        "contradictions": contradictions,
    }
