---
name: xingyu-knowledge
description: Search XINGYU for stored documents, manuals, policies, records and decisions. Exclude local files, shell commands, live web and general chat.
---

# XINGYU Knowledge Routing (Thin Skill)

## Scope
- Use for stored knowledge or explicit requests to search XINGYU.
- Skip local code edits, shell commands, deployments, file reads, live web, general conversation and arithmetic.
- If unsure, try knowledge_search once. Stop if there are no relevant hits.

## Retrieval
1. Call mcp__XINGYU__knowledge_search first. Discover the exact tool name once if needed.
2. Resolve active settings with agent_bootstrap_get(room, agent) or xingyu://bootstrap/current. Precedence: personal > project > organization > global.
3. Read xingyu://skill/<key>/SKILL.md?room=&agent= on demand. Request include_content=true for installation.
4. Pass space_id only when known. Otherwise search all readable spaces.
5. Use detail='auto' for the top excerpt, ast_path, lines, space_id and document identifiers.
6. If snippet_complete=true, cite the title, ast_path and lines without fetching again.
7. Expand truncated hits using document_get(mode='hit', chunk_id, before=0, after=0) or max_snippet_chars.
8. Reserve document_list and section reads for misses or broad queries.
9. Search independent topics in parallel. Stop once evidence is sufficient.
10. Read optional local references only by known path. Avoid recursive scans.

## Response
- Cite document title, ast_path and lines.
- Report missing evidence explicitly.
