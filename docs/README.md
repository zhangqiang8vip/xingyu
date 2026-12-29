# XINGYU documentation

[English overview](../README.md) · [中文指南](../README.zh-CN.md)

Start with the current server and client contracts. Dated reports describe the version tested at the time.

## Run and maintain

- [Self-hosting](../deploy/self-host/README.md) covers prerequisites, database roles, startup and health checks.
- [SQL migration map](../engine/migrations/README.md) explains the migration ledger and upgrade sequence.
- [Operator guides](runbooks/) cover engine rollout, smoke tests and recovery drills. Review environment-specific settings before reuse.

## Connect clients

| Interface | First request | Reference |
| --- | --- | --- |
| REST | `GET /openapi.json` | [HTTP handlers](../engine/internal/httpapi/) |
| Authenticated MCP | `initialize` then `tools/list` | [Playbook](../engine/internal/mcp/playbook.md) |
| Public MCP | Connect to `/mcp/public` | [Publishing service](../engine/internal/pub/) |
| Events | `GET /api/v1/events/stream` with an authorized client | [Event service](../engine/internal/events/) |
| Local execution | `python engine/scripts/xingyu.py --help` | [Relay and CLI](../engine/scripts/) |

Start with a [client adapter](../integrations/plugins/README.md). Use the tool catalog supplied by your server to check the available tools. The client's active profile and permissions determine what it can use.

## Understand the data

- [Project bootstrap and curation](guides/2026-12-23-agent-project-bootstrap-and-curator.md) · 中文
- [Structured document blocks](guides/ai-document-blocks-mcp.md) · 中文
- [End-to-end encryption](guides/e2ee-guomi-manual.md) · 中文
- [Retrieval evaluation](eval/README.md) · 中文
- [Design proposals and priorities](design/backend-roadmap.md)

## Historical material

[Archived deployment notes](archive/) cover retired D1 and client workflows. [Performance reports](performance/) and [team handoffs](TEAM_STATE.md) are snapshots. Use the current migration ledger and running API contract for deployments.
