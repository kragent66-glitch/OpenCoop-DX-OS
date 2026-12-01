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
# A full run (no path pattern) first proves both schema moves reversible: it snapshots the eight core and the twenty-eight tea
# tables, applies scripts/schema-move-rollback-tea.sql, compares, applies scripts/schema-move-rollback-core.sql, compares,
# migrates again, compares, and fails on any difference. It also proves the core rollback refuses while app_tea holds tables.
# A full run also runs the Go store test of platform/outbox (OUTBOX_TEST_DB_URL) in a throwaway golang container that shares the
# database container's network, and fails when one of its tests skipped.
# It then runs the Postgres tests of miniapps/lychee-orchard (LYCHEE_TEST_DB_URL, one throwaway schema per test, dropped at the end):
# the real SQL of its store, and the race of a spray and a lot on one block, which no other job executes. Skipped tests fail the run.
# It also runs the Postgres tests of miniapps/rice-coop (RICE_TEST_DB_URL, one throwaway schema per test, dropped at the end): the
# real SQL of its store (one AWD reading per plot per day, closed seasons, lot numbers under concurrency). Skipped tests fail the run.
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
cleanup() { docker rm -f -v "$NAME" "$NAME-go" >/dev/null 2>&1 || true; rm -rf "$TMP_DIR"; }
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
  ZALO_TEST_DATABASE_URL=$URL LAYOUT_TEST_DATABASE_URL=$URL OUTBOX_TEST_DATABASE_URL=$URL \
  PROPOSAL_POLICY_TEST_DATABASE_URL=$URL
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
TEA_TABLES="parcels parcel_crop_cycles journal_entries journal_activities pesticide_products htx_pesticide_labels lots lot_parcels disease_reports disease_labels weather_cache partners leaf_grades daily_leaf_prices fresh_leaf_tickets input_items input_advances settlement_periods member_settlements member_ledger_entries processing_batches processing_batch_outputs lot_batch_sources htx_certificates lot_certificates sales_orders sales_order_lines sales_payments"
psql_db() { docker exec -i "$NAME" psql -U "$USER_NAME" -d "$DB_NAME" -v ON_ERROR_STOP=1 -qtA "$@"; }
# One line per table: name, row count, md5 of its rows in a fixed order; $1 is the schema the tables sit in, $2 the table names.
snapshot() {
  for t in $2; do
    psql_db -F ' ' -c "select '$t', count(*), coalesce(md5(string_agg(x::text, ',' order by x::text)), 'no-rows') from $1.$t x"
  done
}
expect_same() { # $1 label, $2 name of the snapshot before, $3 name of the snapshot after
  if ! diff -u "$TMP_DIR/$2.txt" "$TMP_DIR/$3.txt" >"$TMP_DIR/diff.txt"; then
    echo "FAIL: $1: these tables differ from before the rollback (table, rows, md5):" >&2
    cat "$TMP_DIR/diff.txt" >&2
    exit 1
  fi
}
expect_not_empty() { # $1 name of a snapshot
  [ "$(awk '$2 == 0' "$TMP_DIR/$1.txt" | wc -l | tr -d ' ')" = 0 ] || { echo "FAIL: a table of $1 is empty, the round trip would prove nothing for it:" >&2; awk '$2 == 0' "$TMP_DIR/$1.txt" >&2; exit 1; }
}
# The bridge of the migrations, exactly: `ALTER ROLE ... SET search_path = "$user", public, core, app_tea`.
# shellcheck disable=SC2016  # the $user is literal
BRIDGE='search_path="$user", public, core, app_tea'
expect_in() { # $1 schema, $2 table names: every one of them sits there
  want=$(echo "$2" | wc -w | tr -d ' ')
  [ "$(psql_db -c "select count(*) from pg_tables where schemaname = '$1' and tablename = any(string_to_array('$2', ' '))")" = "$want" ] \
    || { echo "FAIL: the $want tables [$2] are not all in schema $1" >&2; exit 1; }
}
expect_bridge() { # $1 t = the role's search_path setting is exactly the bridge, f = there is none
  want=$BRIDGE; [ "$1" = f ] && want=
  got=$(psql_db -c "select coalesce(string_agg(c, ';'), '') from pg_db_role_setting s join pg_roles r on r.oid = s.setrole join pg_database d on d.oid = s.setdatabase cross join unnest(s.setconfig) c where r.rolname = current_user and d.datname = current_database() and c like 'search_path=%'")
  [ "$got" = "$want" ] || { echo "FAIL: search_path setting of $USER_NAME is [$got], wanted [$want]" >&2; exit 1; }
}
expect_no_migration_row() { # $1 migration name
  [ "$(psql_db -c "select count(*) from public._prisma_migrations where migration_name = '$1'")" = 0 ] \
    || { echo "FAIL: the rollback left the row of $1" >&2; exit 1; }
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
insert into app_tea.htx_pesticide_labels (id, htx_profile_id, pesticide_product_id, label_phi_days, verified_by_id, updated_at)
  select 'rt-label', p.id, (select id from app_tea.pesticide_products order by id limit 1), 7, 'rt-user', now() from core.htx_profiles p order by p.htx_code limit 1;
insert into app_tea.daily_leaf_prices (id, htx_profile_id, grade_id, price_date, price_vnd_per_kg, published_by_id, updated_at)
  select 'rt-price', p.id, (select id from app_tea.leaf_grades order by id limit 1), date '2026-01-01', 10000, 'rt-user', now() from core.htx_profiles p order by p.htx_code limit 1;
insert into app_tea.input_items (id, htx_profile_id, name, unit, unit_price_vnd, kind, updated_at)
  select 'rt-item', p.id, 'rt item', 'kg', 1000, 'OTHER', now() from core.htx_profiles p order by p.htx_code limit 1;
insert into app_tea.input_advances (id, htx_profile_id, advance_no, household_id, item_id, quantity, unit_price_vnd, amount_vnd, advanced_on, created_by_id)
  select 'rt-advance', h.htx_profile_id, 'RT-ADV', h.id, 'rt-item', 1, 1000, 1000, date '2026-01-01', 'rt-user' from core.households h order by h.id limit 1;
insert into app_tea.fresh_leaf_tickets (id, htx_profile_id, ticket_no, household_id, parcel_id, grade_id, weighed_at, gross_kg, deduction_pct, net_kg, price_vnd_per_kg, amount_vnd, created_by_id)
  select 'rt-ticket', h.htx_profile_id, 'RT-TKT', h.id, p.id, (select id from app_tea.leaf_grades order by id limit 1), now(), 10, 0, 10, 1000, 10000, 'rt-user'
  from app_tea.parcels p join core.households h on h.id = p.household_id order by p.id limit 1;
insert into app_tea.settlement_periods (id, htx_profile_id, code, date_from, date_to, created_by_id)
  select 'rt-period', p.id, 'RT-PERIOD', date '2026-01-01', date '2026-01-31', 'rt-user' from core.htx_profiles p
  where exists (select 1 from core.households h where h.htx_profile_id = p.id) order by p.htx_code limit 1;  -- a cooperative with households (BT and ST have none), for the settlement below
insert into app_tea.member_settlements (id, period_id, household_id, leaf_net_kg, leaf_amount_vnd, advances_vnd, debt_in_vnd, payable_vnd, debt_out_vnd)
  select 'rt-settlement', 'rt-period', h.id, 10, 10000, 0, 0, 10000, 0 from core.households h join core.htx_profiles x on x.id = h.htx_profile_id
  where x.id = (select htx_profile_id from app_tea.settlement_periods where id = 'rt-period') order by h.id limit 1;
insert into app_tea.member_ledger_entries (id, htx_profile_id, household_id, entry_type, amount_vnd, created_by_id)
  select 'rt-ledger', h.htx_profile_id, h.id, 'ADJUSTMENT', 1, 'rt-user' from core.households h order by h.id limit 1;
insert into app_tea.processing_batches (id, htx_profile_id, batch_code, processed_on, created_by_id)
  select 'rt-batch', id, 'RT-BATCH', date '2026-01-01', 'rt-user' from core.htx_profiles order by htx_code limit 1;
insert into app_tea.processing_batch_outputs (id, batch_id, grade, kg) values ('rt-output', 'rt-batch', 'DINH', 1);
insert into app_tea.lot_batch_sources (id, lot_id, output_id, kg) select 'rt-source', id, 'rt-output', 1 from app_tea.lots order by id limit 1;
insert into app_tea.htx_certificates (id, htx_profile_id, kind, number, issuer, issued_on, expires_on, file_key, file_name, file_mime, file_size, created_by_id)
  select 'rt-cert', id, 'OTHER', 'RT-1', 'rt issuer', date '2026-01-01', date '2026-12-31', 'rt/key', 'rt.pdf', 'application/pdf', 1000, 'rt-user' from core.htx_profiles order by htx_code limit 1;
insert into app_tea.lot_certificates (id, lot_id, certificate_id) select 'rt-lotcert', id, 'rt-cert' from app_tea.lots order by id limit 1;
insert into app_tea.sales_orders (id, htx_profile_id, order_no, kind, ordered_on, total_vnd, created_by_id)
  select 'rt-order', id, 'RT-ORD', 'RETAIL', date '2026-01-01', 1000, 'rt-user' from core.htx_profiles order by htx_code limit 1;
insert into app_tea.sales_order_lines (id, order_id, lot_id, net_g, amount_vnd) select 'rt-line', 'rt-order', id, 100, 1000 from app_tea.lots order by id limit 1;
insert into app_tea.sales_payments (id, order_id, amount_vnd, paid_on, method, created_by_id) values ('rt-payment', 'rt-order', 1000, date '2026-01-01', 'CASH', 'rt-user');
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
-- member_ledger_entries and sales_payments are append-only: the replica role skips their triggers (and the audit ones).
set session_replication_role = replica;
delete from app_tea.sales_payments where id = 'rt-payment';
delete from app_tea.sales_order_lines where id = 'rt-line';
delete from app_tea.sales_orders where id = 'rt-order';
delete from app_tea.lot_certificates where id = 'rt-lotcert';
delete from app_tea.htx_certificates where id = 'rt-cert';
delete from app_tea.lot_batch_sources where id = 'rt-source';
delete from app_tea.processing_batch_outputs where id = 'rt-output';
delete from app_tea.processing_batches where id = 'rt-batch';
delete from app_tea.member_ledger_entries where id = 'rt-ledger';
delete from app_tea.member_settlements where id = 'rt-settlement';
delete from app_tea.settlement_periods where id = 'rt-period';
delete from app_tea.fresh_leaf_tickets where id = 'rt-ticket';
delete from app_tea.input_advances where id = 'rt-advance';
delete from app_tea.input_items where id = 'rt-item';
delete from app_tea.daily_leaf_prices where id = 'rt-price';
delete from app_tea.htx_pesticide_labels where id = 'rt-label';
SQL
}

# Reversibility of both schema moves (migrations 20261130110000_core_schema and 20261130120000_app_tea_schema): tables, rows and
# bridge go back and forth. The rollbacks run in the order an operator runs them: tea first, then core.
round_trip() {
  cd "$ROOT"
  expect_in core "$CORE_TABLES"; expect_in app_tea "$TEA_TABLES"; expect_bridge t
  add_round_trip_rows
  snapshot core "$CORE_TABLES" >"$TMP_DIR/before-core.txt"
  snapshot app_tea "$TEA_TABLES" >"$TMP_DIR/before-tea.txt"
  expect_not_empty before-core; expect_not_empty before-tea
  echo "round trip: core tables before the rollbacks (table, rows, md5)"; cat "$TMP_DIR/before-core.txt"
  echo "round trip: tea tables before the rollbacks (table, rows, md5)"; cat "$TMP_DIR/before-tea.txt"
  # The core rollback refuses while app_tea holds tables (wave 2 must go first), and leaves everything as it was.
  if psql_db -f - <scripts/schema-move-rollback-core.sql >/dev/null 2>&1; then echo "FAIL: the core rollback ran while app_tea held tables" >&2; exit 1; fi
  expect_in core "$CORE_TABLES"; expect_in app_tea "$TEA_TABLES"; expect_bridge t
  # Wave 2 back: the tables return to public, the bridge stays (1.30.x needs it for its core tables).
  psql_db -f - <scripts/schema-move-rollback-tea.sql
  init_scripts   # platform-init runs again on the old layout
  expect_in public "$TEA_TABLES"; expect_in core "$CORE_TABLES"; expect_bridge t
  snapshot public "$TEA_TABLES" >"$TMP_DIR/after-tea-rollback.txt"
  expect_same "after scripts/schema-move-rollback-tea.sql" before-tea after-tea-rollback
  expect_no_migration_row 20261130120000_app_tea_schema
  # The tea rollback again must fail loudly (its tables are no longer in app_tea) and change nothing.
  if psql_db -f - <scripts/schema-move-rollback-tea.sql >/dev/null 2>&1; then echo "FAIL: the tea rollback ran twice" >&2; exit 1; fi
  expect_in public "$TEA_TABLES"
  # Wave 1 back: the core tables return to public and the bridge goes.
  psql_db -f - <scripts/schema-move-rollback-core.sql
  init_scripts
  expect_in public "$CORE_TABLES"; expect_in public "$TEA_TABLES"; expect_bridge f
  snapshot public "$CORE_TABLES" >"$TMP_DIR/after-core-rollback.txt"
  expect_same "after scripts/schema-move-rollback-core.sql" before-core after-core-rollback
  expect_no_migration_row 20261130110000_core_schema
  (cd apps/web && DATABASE_URL="$URL" npx prisma migrate deploy)
  init_scripts
  expect_in core "$CORE_TABLES"; expect_in app_tea "$TEA_TABLES"; expect_bridge t
  snapshot core "$CORE_TABLES" >"$TMP_DIR/after-migrate-core.txt"
  snapshot app_tea "$TEA_TABLES" >"$TMP_DIR/after-migrate-tea.txt"
  expect_same "after prisma migrate deploy again (core)" before-core after-migrate-core
  expect_same "after prisma migrate deploy again (tea)" before-tea after-migrate-tea
  echo "round trip: rows and md5 identical in core and app_tea, then public, then core and app_tea again"
  remove_round_trip_rows
  cd "$ROOT/apps/web"
}

# The store of the dispatcher against the real tables. The golang image is the one the Go tests of the repo use; the module
# cache lives in the container and goes with it, and the binary never touches the working tree (the test binary stays in /tmp).
go_store_test() {
  cd "$ROOT"
  local out="$TMP_DIR/go-store.txt"
  # The URL (it holds the throwaway password) goes to docker by name, not in argv; inside the shared network the port is 5432.
  OUTBOX_TEST_DB_URL="postgresql://$USER_NAME:$POSTGRES_PASSWORD@127.0.0.1:5432/$DB_NAME" \
  docker run --rm --name "$NAME-go" --network "container:$NAME" -v "$ROOT/platform/outbox:/src:ro" -w /src -e OUTBOX_TEST_DB_URL \
    golang:1.27-alpine go test -count=1 -v -run PG ./... 2>&1 | tee "$out"
  [ "${PIPESTATUS[0]}" = 0 ] || { echo "FAIL: the Go store test of platform/outbox failed" >&2; exit 1; }
  if grep -q -e '--- SKIP' "$out" || ! grep -q -e '--- PASS: TestPG' "$out"; then
    echo "FAIL: a Go store test skipped or none ran (is OUTBOX_TEST_DB_URL reaching it?)" >&2; exit 1
  fi
  cd "$ROOT/apps/web"
}

# The Postgres tests of lychee-orchard: its migration is applied by the tests themselves in a schema of their own, so only the
# database has to exist. Same shared-network container as the outbox test; the URL reaches docker by name, not in argv.
lychee_store_test() {
  cd "$ROOT"
  local out="$TMP_DIR/lychee-store.txt" list="$TMP_DIR/lychee-list.txt" want
  local -a run=(docker run --rm --name "$NAME-go" --network "container:$NAME" -v "$ROOT/miniapps/lychee-orchard:/src:ro" -w /src -e LYCHEE_TEST_DB_URL golang:1.27-alpine go test -count=1)
  export LYCHEE_TEST_DB_URL="postgresql://$USER_NAME:$POSTGRES_PASSWORD@127.0.0.1:5432/$DB_NAME"
  # The number of tests to expect is the number of TestPG functions of the package, not a number written here.
  "${run[@]}" -list '^TestPG' ./... >"$list" || { echo "FAIL: could not list the TestPG tests of miniapps/lychee-orchard" >&2; exit 1; }
  want=$(grep -c '^TestPG' "$list" || true)
  [ "$want" -gt 0 ] || { echo "FAIL: miniapps/lychee-orchard has no TestPG test" >&2; exit 1; }
  # With pipefail a failing go test makes the pipeline fail, so this message is reached.
  "${run[@]}" -v -run PG ./... 2>&1 | tee "$out" || { echo "FAIL: the Go store tests of miniapps/lychee-orchard failed" >&2; exit 1; }
  if grep -q -e '--- SKIP' "$out" || [ "$(grep -c -e '--- PASS: TestPG' "$out")" -ne "$want" ]; then
    echo "FAIL: a lychee-orchard store test skipped, or not all $want ran (is LYCHEE_TEST_DB_URL reaching it?)" >&2; exit 1
  fi
  unset LYCHEE_TEST_DB_URL
  cd "$ROOT/apps/web"
}

# The Postgres tests of rice-coop: its migration is applied by the tests themselves in a schema of their own, so only the database
# has to exist. Same shared-network container as the outbox test; the URL reaches docker by name, not in argv.
rice_store_test() {
  cd "$ROOT"
  local out="$TMP_DIR/rice-store.txt" list="$TMP_DIR/rice-list.txt" want
  local -a run=(docker run --rm --name "$NAME-go" --network "container:$NAME" -v "$ROOT/miniapps/rice-coop:/src:ro" -w /src -e RICE_TEST_DB_URL golang:1.27-alpine go test -count=1)
  export RICE_TEST_DB_URL="postgresql://$USER_NAME:$POSTGRES_PASSWORD@127.0.0.1:5432/$DB_NAME"
  # The number of tests to expect is the number of TestPG functions of the package, not a number written here.
  "${run[@]}" -list '^TestPG' ./... >"$list" || { echo "FAIL: could not list the TestPG tests of miniapps/rice-coop" >&2; exit 1; }
  want=$(grep -c '^TestPG' "$list" || true)
  [ "$want" -gt 0 ] || { echo "FAIL: miniapps/rice-coop has no TestPG test" >&2; exit 1; }
  # With pipefail a failing go test makes the pipeline fail, so this message is reached.
  "${run[@]}" -v -run PG ./... 2>&1 | tee "$out" || { echo "FAIL: the Go store tests of miniapps/rice-coop failed" >&2; exit 1; }
  if grep -q -e '--- SKIP' "$out" || [ "$(grep -c -e '--- PASS: TestPG' "$out")" -ne "$want" ]; then
    echo "FAIL: a rice-coop store test skipped, or not all $want ran (is RICE_TEST_DB_URL reaching it?)" >&2; exit 1
  fi
  unset RICE_TEST_DB_URL
  cd "$ROOT/apps/web"
}

[ "$patterns" = 1 ] || { round_trip; go_store_test; lychee_store_test; rice_store_test; }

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
