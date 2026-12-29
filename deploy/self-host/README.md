# Self-host XINGYU

This Compose project runs the Go engine, a one-shot SQL migrator and PostgreSQL 18 with ParadeDB. You need Docker Compose v2 and a host with free port 8080. Use a fresh database for a first installation. The Compose file assigns fixed container names, so check for existing XINGYU containers first.

## 1. Configure a new instance

From the repository root:

```sh
cd deploy/self-host
cp .env.example .env
```

Set `PUBLIC_BASE_URL` to the origin clients will use. Keep `ENGINE_BIND` on loopback behind an HTTPS proxy. Set distinct random, URL-safe values for `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and `WORKER_DB_PASSWORD`. Keep the file private and out of version control. Embedding and chat providers are optional.

Validate and start the database before starting the engine.

```sh
docker compose config --quiet
docker compose up -d --wait paradedb
docker compose run --rm --build migrator
```

## 2. Match the database roles to the configuration

On a new cluster, migration 0002 creates the runtime roles. Editing the Compose environment alone does not change role passwords in PostgreSQL. Open the database console with the configured migration account:

```sh
docker compose exec paradedb sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

At the psql prompt use `\password xingyu_app` and `\password xingyu_worker` to enter their matching secrets, then `\q`. These roles are cluster-wide. Do not reset credentials for an existing installation without coordinating dependent services.

## 3. Start and verify

```sh
docker compose up -d --build
docker compose ps -a
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/readyz
docker compose exec engine xingyu-engine doctor
```

The migrator should exit successfully. The engine and database should remain running. If readiness fails, inspect the migration exit status, database roles and extensions before changing credentials.

For the first administrator, run `docker compose exec engine xingyu-engine bootstrap-admin --help`. Supply the email, handle, name and password from a trusted administrative session. Treat its output as sensitive. Keep credentials out of shell history and CI logs.

## 4. Connect

Use `/mcp` for authenticated access and `/mcp/public` for public read-only queries. A local relay is optional. See [client configuration](../../integrations/plugins/README.md).

## Upgrades

Back up the database and blob volume together. Validate a restore on a separate instance before production changes. Review the [SQL ledger](../../engine/migrations/README.md), run the migration service and check readiness. Never delete the migration ledger or rename applied SQL files to force a rerun.
