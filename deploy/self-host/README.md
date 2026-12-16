# XINGYU 5-Minute Self-Host Guide

Run your own sovereign **Go v2 + PostgreSQL 18 ParadeDB (BM25 + pgvector) + 40-tool MCP** server on any Linux/ARM64/x86_64 VPS with Docker.

## 1. Clone & Configure

```bash
git clone https://github.com/zhangqiang8vipp/xingyu.git
cd xingyu/deploy/self-host
cp .env.example .env
# Edit .env: set strong POSTGRES_PASSWORD / APP_DB_PASSWORD / WORKER_DB_PASSWORD
# and your PUBLIC_BASE_URL (plus optional EMBEDDING_* / LLM_* keys)
```

## 2. Boot the Stack

```bash
docker compose up -d --build
docker compose ps
```

`paradedb` (PostgreSQL 18), `migrator` (auto-applies all SQL migrations & RLS policies), and `engine` (Go v2 HTTP + MCP + OAuth 2.1) will start automatically.

Verify health:

```bash
curl -s http://127.0.0.1:8080/healthz
```

Put your favorite HTTPS reverse proxy (Caddy, Nginx, or Cloudflare Tunnel) in front of `127.0.0.1:8080`:
- Authenticated MCP (OAuth 2.1 / PAT): `https://your-domain.example.com/mcp`
- Unauthenticated Read-Only Public MCP: `https://your-domain.example.com/mcp/public`

## 3. Install the Local `xingyu` CLI (1 Command)

On your desktop / laptop (Windows, macOS, or Linux, Python >= 3.10, zero third-party deps):

```bash
uv tool install "git+https://github.com/zhangqiang8vipp/xingyu.git#subdirectory=engine/scripts"
# or from a local clone:
uv tool install ./engine/scripts
```

Then initialize and start your local War Room relay from any project directory:

```bash
xingyu init
xingyu doctor --fix
xingyu up
```
