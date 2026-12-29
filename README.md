# XINGYU

**A self-hosted knowledge and coordination backend for AI agents.**

[中文指南](README.zh-CN.md) · [Self-host](deploy/self-host/README.md) · [API and MCP](docs/README.md) · [Database migrations](engine/migrations/README.md)

XINGYU gives multiple clients a shared record of what was decided, where the evidence lives and who owns the next task. Keep using your preferred editor or agent. Run one Go service backed by PostgreSQL 18 with ParadeDB. A Python relay is optional for tasks that need access to a local checkout.

## A typical session

1. **Find evidence.** Ask `knowledge_search` for a decision. It returns document IDs, headings and line ranges. Read a larger section only if the excerpt is incomplete.
2. **Coordinate work.** Post a handoff in a room. A relay claims the task and can run a local CLI in an isolated Git worktree. Follow progress over SSE.
3. **Keep the result.** Patch the relevant document against its current version. Store automated notes separately from reviewed project documents.
4. **Publish selectively.** Publish a reviewed snapshot through the API. Public readers see published material through the public endpoints.

## Start here

| Goal | Entry point |
| --- | --- |
| Run a new instance | [Docker Compose and first administrator](deploy/self-host/README.md) |
| Connect an agent | [Plugin configuration](integrations/plugins/README.md) |
| Discover tools and examples | [MCP playbook](engine/internal/mcp/playbook.md) |
| Inspect the running service | `GET /healthz`, `GET /readyz`, `GET /openapi.json` |
| Review an upgrade | [Migration order and compatibility](engine/migrations/README.md) |

For a running instance, use its HTTPS origin in place of `https://knowledge.example.org`.

```sh
curl -fsS https://knowledge.example.org/readyz
curl -fsS https://knowledge.example.org/openapi.json
```

Connect a Streamable HTTP client to `/mcp` with OAuth or a scoped personal access token. Start with `tools/list`. Read `xingyu://tools/catalog` to discover optional tools. The public, read-only endpoint is `/mcp/public`.

## What runs where

| Location | Responsibility |
| --- | --- |
| [engine/cmd](engine/cmd/) | Server, schema migration command, Markdown importer and retrieval evaluator |
| [engine/internal](engine/internal/) | Identity, permissions, documents, retrieval, memory, rooms, events and publishing |
| [engine/migrations](engine/migrations/) | Ordered SQL embedded in the server binary |
| [engine/scripts](engine/scripts/) | Python CLI, relay, worktree isolation, reviews and knowledge summaries |
| [integrations/plugins](integrations/plugins/) | MCP client adapters and shared skill |
| [docs](docs/) | Guides, operating procedures, evaluation and historical records |

The server ships without a browser application, desktop shell or HTML MCP resource. Use `room_wait`, SSE or webhooks for room notifications. New labels, templates and system prompts default to English. Existing document text, space names and multilingual queries are preserved.

## Develop locally

Use the Go version specified in [go.mod](engine/go.mod) and Python 3.10 or newer. Run from the repository root.

```sh
cd engine
go build ./...
go vet ./...
go test ./...
python -m unittest discover -s scripts -p "test_*.py"
python scripts/xingyu.py --help
```

Live integration tests require a **disposable** database. Some suites truncate tenant tables. Keep `XINGYU_LIVE_DB_TEST` unset on any instance with real data. See the [isolated CI configuration](.github/workflows/engine-ci.yml).

[Documentation index](docs/README.md) · [Backend roadmap](docs/design/backend-roadmap.md)
