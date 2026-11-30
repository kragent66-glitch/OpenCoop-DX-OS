#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
#
# Runs the web's database integration tests (apps/web/src/__tests__/db) against a throwaway Postgres built the way
# `make platform-up` builds the real one: init scripts, `prisma migrate deploy`, init scripts again. Usage:
#   bash scripts/db-integration.sh [jest args]      e.g. --ci, or a file pattern: ledger-postgres runs that one file
# Without a path pattern it runs every suite of src/__tests__/db (jest ORs patterns, so the directory is passed only then).
# A skipped or pending test fails the run (a suite skips itself when its URL variable is missing or misspelled), except with
# -t/--testNamePattern, which skips on purpose.
# A full run (no path pattern) first proves the schema move reversible: it snapshots the eight core tables, applies
# scripts/schema-move-rollback-core.sql, compares, migrates again, compares, and fails on any difference.
# The container binds 127.0.0.1 on a free port and is removed on every exit path. Needs docker and apps/web/node_modules.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)

NAME="dxos-db-integration-$$"
HOST=127.0.0.1
USER_NAME=agrimarket
DB_NAME=agrimarket
# Throwaway: a new password per run; the container lives for this run only and listens on 127.0.0.1. Passed to docker by name.
POSTGRES_PASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
export POSTGRES_PASSWORD POSTGRES_USER=$USER_NAME POSTGRES_DB=$DB_NAME
TMP_DIR=$(mktemp -d)

# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { docker rm -f -v "$NAME" >/dev/null 2>&1 || true; rm -rf "$TMP_DIR"; }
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
# A positional argument that is not the value of a known flag is a path pattern.
patterns=0; filtered=0; skip_next=0
for arg in "$@"; do
  if [ "$skip_next" = 1 ]; then skip_next=0; continue; fi
  case "$arg" in
    -t|--testNamePattern) filtered=1; skip_next=1 ;;
    --testNamePattern=*) filtered=1 ;;
    -w|--maxWorkers|--outputFile|--config|-c) skip_next=1 ;;
    -*) ;;
    *) patterns=1 ;;
  esac
done
default_dir=src/__tests__/db; [ "$patterns" = 1 ] && default_dir=

CORE_TABLES="htx_profiles htx_memberships households notifications bulletins chat_history fx_rates market_data"
psql_db() { docker exec -i "$NAME" psql -U "$USER_NAME" -d "$DB_NAME" -v ON_ERROR_STOP=1 -qtA "$@"; }
# One line per moved table: name, row count, md5 of its rows in a fixed order; $1 is the schema the tables sit in.
snapshot() {
  for t in $CORE_TABLES; do
    psql_db -F ' ' -c "select '$t', count(*), coalesce(md5(string_agg(x::text, ',' order by x::text)), 'no-rows') from $1.$t x"
  done
}
expect_same() { # $1 label, $2 file of the snapshot before
  if ! diff -u "$TMP_DIR/before.txt" "$TMP_DIR/$2.txt" >"$TMP_DIR/diff.txt"; then
    echo "FAIL: $1: these core tables differ from before the rollback (table, rows, md5):" >&2
    cat "$TMP_DIR/diff.txt" >&2
    exit 1
  fi
}
# The bridge of the migration, exactly: `ALTER ROLE ... SET search_path = "$user", public, core, app_tea`.
# shellcheck disable=SC2016  # the $user is literal
BRIDGE='search_path="$user", public, core, app_tea'
expect_in() { # $1 schema: every moved table sits there, $2 the role's search_path setting: t = exactly the bridge, f = none
  [ "$(psql_db -c "select count(*) from pg_tables where schemaname = '$1' and tablename = any(string_to_array('$CORE_TABLES', ' '))")" = 8 ] \
    || { echo "FAIL: the eight core tables are not all in schema $1" >&2; exit 1; }
  want=$BRIDGE; [ "$2" = f ] && want=
  got=$(psql_db -c "select coalesce(string_agg(c, ';'), '') from pg_db_role_setting s join pg_roles r on r.oid = s.setrole join pg_database d on d.oid = s.setdatabase cross join unnest(s.setconfig) c where r.rolname = current_user and d.datname = current_database() and c like 'search_path=%'")
  [ "$got" = "$want" ] || { echo "FAIL: search_path setting of $USER_NAME is [$got], wanted [$want]" >&2; exit 1; }
}

# The seed leaves most moved tables empty, so the round trip adds one row to each of them and removes them at the end.
add_round_trip_rows() {
  psql_db <<'SQL'
insert into core.htx_memberships (id, keycloak_user_id, htx_profile_id, roles, updated_at)
  select 'rt-membership', 'rt-user', id, '{farmer}', now() from core.htx_profiles order by htx_code limit 1;
insert into core.notifications (id, type, title, body) values ('rt-notification', 'SYSTEM', 'rt', 'rt body');
insert into core.bulletins (id, commodity, bulletin_vi, sources_json, model_used) values ('00000000-0000-0000-0000-0000000000b1', 'rt', 'rt', '[]', 'rt');
insert into core.chat_history (id, session_id, user_id, role, content, chat_type) values ('rt-chat', 'rt', 'rt-user', 'USER', 'rt', 'market');
insert into core.fx_rates (id, rates) values ('00000000-0000-0000-0000-0000000000f1', '{"USD": 1}');
insert into core.market_data (id, source, commodity, metric, value, unit, period) values ('00000000-0000-0000-0000-0000000000a1', 'RT', 'rt', 'rt', 1, 'u', 'rt');
SQL
}
remove_round_trip_rows() {
  psql_db <<'SQL'
delete from core.htx_memberships where id = 'rt-membership';
delete from core.notifications where id = 'rt-notification';
delete from core.bulletins where id = '00000000-0000-0000-0000-0000000000b1';
delete from core.chat_history where id = 'rt-chat';
delete from core.fx_rates where id = '00000000-0000-0000-0000-0000000000f1';
delete from core.market_data where id = '00000000-0000-0000-0000-0000000000a1';
SQL
}

# Reversibility of the schema move (migration 20261130110000_core_schema): tables, rows and bridge go back and forth.
round_trip() {
  cd "$ROOT"
  expect_in core t
  add_round_trip_rows
  snapshot core >"$TMP_DIR/before.txt"
  [ "$(awk '$2 == 0' "$TMP_DIR/before.txt" | wc -l | tr -d ' ')" = 0 ] || { echo "FAIL: a core table is empty, the round trip would prove nothing for it" >&2; exit 1; }
  echo "round trip: core tables before the rollback"; cat "$TMP_DIR/before.txt"
  # The rollback refuses while app_tea holds tables (wave 2 must go first), and leaves everything as it was.
  psql_db -c "create schema app_tea; create table app_tea.rt_guard (id int)"
  if psql_db -f - <scripts/schema-move-rollback-core.sql >/dev/null 2>&1; then echo "FAIL: the rollback ran while app_tea held a table" >&2; exit 1; fi
  expect_in core t
  psql_db -c "drop schema app_tea cascade"
  psql_db -f - <scripts/schema-move-rollback-core.sql
  init_scripts   # platform-init runs again on the old layout
  expect_in public f
  snapshot public >"$TMP_DIR/after-rollback.txt"
  expect_same "after scripts/schema-move-rollback-core.sql" after-rollback
  [ "$(psql_db -c "select count(*) from public._prisma_migrations where migration_name = '20261130110000_core_schema'")" = 0 ] \
    || { echo "FAIL: the rollback left the migration row" >&2; exit 1; }
  (cd apps/web && DATABASE_URL="$URL" npx prisma migrate deploy)
  init_scripts
  expect_in core t
  snapshot core >"$TMP_DIR/after-migrate.txt"
  expect_same "after prisma migrate deploy again" after-migrate
  echo "round trip: rows and md5 identical in core, public and core again"
  remove_round_trip_rows
  cd "$ROOT/apps/web"
}
[ "$patterns" = 1 ] || round_trip

# Not exec: the trap must still remove the container.
set +e
# shellcheck disable=SC2086  # default_dir is one word or empty
npx jest $default_dir --runInBand --json --outputFile "$TMP_DIR/jest.json" "$@"
code=$?
set -e
if [ "$filtered" = 1 ]; then
  echo "skipped-test check is off: -t/--testNamePattern skips tests on purpose" >&2
elif [ -s "$TMP_DIR/jest.json" ]; then
  skipped=$(node -e '
    const r = require(process.argv[1]); const out = [];
    for (const f of r.testResults) {
      if (f.assertionResults.length === 0 && f.status !== "passed") out.push(f.name + " (suite did not run)");
      for (const t of f.assertionResults) if (t.status === "pending" || t.status === "skipped" || t.status === "todo") out.push(f.name + ": " + t.fullName);
    }
    console.log(out.join("\n"))' "$TMP_DIR/jest.json")
  if [ -n "$skipped" ]; then
    echo "FAIL: these database tests were skipped (is their *_TEST_DATABASE_URL exported by this script?):" >&2
    echo "$skipped" >&2
    [ "$code" = 0 ] && code=1
  fi
fi
exit "$code"
