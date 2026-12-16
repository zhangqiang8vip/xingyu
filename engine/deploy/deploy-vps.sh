#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ ! -f .env.prod ]; then
  echo "ERROR: .env.prod not found. Copy .env.prod.example to .env.prod and set strong passwords first." >&2
  exit 1
fi

echo "==> Building and starting XINGYU Go + PostgreSQL 18.7 ParadeDB + Caddy..."
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build

echo "==> Waiting for xingyu-engine health..."
for i in $(seq 1 30); do
  if docker exec xingyu-engine /usr/local/bin/xingyu-engine doctor --quiet 2>/dev/null; then
    echo "==> xingyu-engine is healthy!"
    docker exec xingyu-engine wget -qO- http://127.0.0.1:8080/readyz || true
    echo ""
    exit 0
  fi
  sleep 2
done

echo "ERROR: xingyu-engine did not become healthy in time." >&2
docker compose --env-file .env.prod -f docker-compose.prod.yml logs --tail=50 engine
exit 1
