# XINGYU client adapters

[中文说明](README.zh-CN.md)

Use [the portable plugin](xingyu-knowledge/) for clients that support a plugin manifest, skills and remote MCP. For client-specific packaging, select [Claude](adapters/claude/), [Codex](adapters/codex/) or [Doubao](adapters/doubao/README.md).

1. Review the server URL in the selected adapter. For self-hosting, point the client at your own HTTPS origin and `/mcp`.
2. Prefer the client's OAuth flow. If using a personal token, keep it in a secret store and send it as a bearer credential.
3. Call `tools/list`, then use `knowledge_search` for a known phrase. Check the document ID and line range.
4. For room events, use `room_wait`, SSE or webhooks. No client UI bundle is required.

## Maintain the routing skill

Edit [the canonical skill](xingyu-knowledge/skills/xingyu-knowledge/SKILL.md). Run `node integrations/plugins/sync-skills.mjs` from the repository root to refresh the adapters and the embedded MCP copy. Rebuild the engine to publish embedded changes.

[Privacy information](PRIVACY.md) · [MCP playbook](../../engine/internal/mcp/playbook.md)
