#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# Runs the web's database integration tests (apps/web/src/__tests__/db) against a throwaway Postgres built the way
# `make platform-up` builds the real one: init scripts, `prisma migrate deploy`, init scripts again. Usage:
#   bash scripts/db-integration.sh [jest args]      e.g. --ci, or a test file path
# The container binds 127.0.0.1 on a free port and is removed on every exit path. Needs docker and apps/web/node_modules.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="dxos-db-integration-$$"
HOST=127.0.0.1
USER_NAME=agrimarket
DB_NAME=agrimarket
# Throwaway: the container lives for this run only and listens on 127.0.0.1. Passed to docker by name, not in argv.
export POSTGRES_PASSWORD=throwaway-db-integration POSTGRES_USER=$USER_NAME POSTGRES_DB=$DB_NAME

# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { docker rm -f -v "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM

# The init scripts need postgis and pgvector, which the postgres image of the stack adds.
docker build -q -t dxos-db-integration:local platform/postgres >/dev/null
docker run -d --name "$NAME" -e POSTGRES_PASSWORD -e POSTGRES_USER -e POSTGRES_DB -p "$HOST::5432" dxos-db-integration:local >/dev/null
PORT=$(docker port "$NAME" 5432/tcp | head -n1 | sed 's/.*://')
[ -n "$PORT" ] || { echo "no host port for $NAME" >&2; exit 1; }

# The server restarts once after its own init; answering on TCP means the final server is up.
ready=0
for _ in $(seq 1 60); do
  docker exec "$NAME" psql -h 127.0.0.1 -U "$USER_NAME" -d "$DB_NAME" -tAc 'select 1' >/dev/null 2>&1 && { ready=1; break; }
  sleep 1
done
[ "$ready" = 1 ] || { echo "Postgres did not become ready" >&2; docker logs "$NAME" 2>&1 | tail -20 >&2; exit 1; }

init_scripts() {
  for f in platform/postgres/init/*.sql; do
    docker exec -i "$NAME" psql -U "$USER_NAME" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q <"$f" >/dev/null || { echo "init script failed: $f" >&2; exit 1; }
  done
}

URL="postgresql://$USER_NAME:$POSTGRES_PASSWORD@$HOST:$PORT/$DB_NAME"

init_scripts
(cd apps/web && DATABASE_URL="$URL" npx prisma migrate deploy)
init_scripts
# The demo-seed suite starts from the base sample data (`npm run seed`), as its header says.
(cd apps/web && DATABASE_URL="$URL" npx prisma db seed)

cd apps/web
export APP_ASSETS_TEST_DATABASE_URL=$URL APP_AUDIT_TEST_DATABASE_URL=$URL APP_CORE_TEST_DATABASE_URL=$URL \
  BOARD_TEST_DATABASE_URL=$URL DEMO_TEST_DATABASE_URL=$URL DISEASE_TEST_DATABASE_URL=$URL FORECAST_TEST_DATABASE_URL=$URL \
  LEDGER_TEST_DATABASE_URL=$URL PROCESSING_TEST_DATABASE_URL=$URL REPORT_TEST_DATABASE_URL=$URL SALES_TEST_DATABASE_URL=$URL \
  ZALO_TEST_DATABASE_URL=$URL LAYOUT_TEST_DATABASE_URL=$URL
# Not exec: the trap must still remove the container.
set +e
npx jest src/__tests__/db --runInBand "$@"
code=$?
exit "$code"
