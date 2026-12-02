#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Platform smoke tests. Run from the repo root via `make platform-smoke`.
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh
source platform/tests/tokens.sh

command -v jq >/dev/null || { echo "jq is required (brew/apt install jq)"; exit 1; }
[ -d apps/web/node_modules/minio ] || { echo "Run: (cd apps/web && npm install --no-audit --no-fund)"; exit 1; }

echo "[postgres]"
assert_eq "$(psql_app "select string_agg(extname, ',' order by extname) from pg_extension where extname in ('postgis','vector')")" "postgis,vector" "postgis and vector extensions installed"
# The table list is read from the init script that defines it; every one exists once migrate has run, in core, app_tea or
# public (the schemas a table can be in while phase 2 moves them), and the trigger is looked up wherever the table is.
AUDITED=$(sed -n '/FOREACH t IN ARRAY/,/LOOP/p' platform/postgres/init/03-audit-triggers.sql | grep -o "'[a-z0-9_]*'" | tr -d "'" | paste -sd, -)
[ -n "$AUDITED" ] || fail "no audited tables found in 03-audit-triggers.sql"
assert_eq "$(psql_app "select count(*) from unnest(string_to_array('$AUDITED', ',')) t where not exists (select 1 from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('core', 'app_tea', 'public') and c.relname = t and g.tgname = 'dxos_audit_row')")" "0" "every table of 03-audit-triggers.sql has the dxos_audit_row trigger"
assert_eq "$(psql_app "select pg_get_viewdef('telemetry.registered_assets') ~ 'parcels' and pg_get_viewdef('telemetry.registered_assets') ~ 'processing_batches'")" "t" "telemetry.registered_assets reads parcels and processing_batches"

echo "[storage]"
set -a; source docker/.env.local; set +a
NODE_PATH=apps/web/node_modules node platform/tests/s3-compat.cjs \
  && pass "S3 bucket + presigned PUT/GET round-trip via minio client" \
  || fail "S3 round-trip"

echo "[identity setup]"
kc_wait
ensure_client dxos-smoke dx-os-core,roles,profile
ensure_client dxos-noaud roles,profile
ensure_user smoke_manager_tc manager TC
ensure_user smoke_manager_lb manager LB
ensure_user smoke_manager_none manager
ensure_user smoke_farmer_tc farmer TC
ensure_user smoke_farmer_lb farmer LB
# For the browser story (tests/e2e/story/tea-a3.spec.ts): the demo officers must set up TOTP first.
ensure_user smoke_officer_tc officer TC
pass "smoke client and user ready"

echo "[gateway]"
for p in /api/data/graphql /api/workflow/ping /api/ai/disease/health; do
  assert_http 401 "no token -> 401 on $p" -- -X POST "$GATEWAY$p"
done
T=$(user_token smoke_manager_tc)
# Alter the FIRST signature char: the last base64url char carries padding bits, so changing it can leave the signature bytes intact.
SIG="${T##*.}"; FIRST="${SIG:0:1}"; SWAP=A; [ "$FIRST" = A ] && SWAP=B
assert_http 401 "tampered token -> 401" -- -X POST -H "Authorization: Bearer ${T%.*}.${SWAP}${SIG:1}" "$GATEWAY/api/data/graphql"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d '{"query":"{__typename}"}' "$GATEWAY/api/data/graphql")
[[ "$code" =~ ^[1-5][0-9]{2}$ && "$code" != 401 ]] && pass "valid token passes gateway ($code)" || fail "valid token rejected or gateway down ($code)"
assert_http "200 204" "CORS preflight without token" -- -X OPTIONS -H 'Origin: http://localhost:3000' -H 'Access-Control-Request-Method: POST' "$GATEWAY/api/data/graphql"
HDRS=$(curl -s -D - -o /dev/null -X POST "$GATEWAY/api/data/graphql")
grep -qi '^x-request-id:' <<<"$HDRS" && pass "X-Request-Id present" || fail "X-Request-Id missing"
PREFLIGHT=$(curl -s -D - -o /dev/null -X OPTIONS -H 'Origin: http://localhost:3000' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization,content-type,x-hasura-role' "$GATEWAY/api/data/graphql")
grep -i '^access-control-allow-headers:' <<<"$PREFLIGHT" | grep -qi 'x-hasura-role' && pass "CORS preflight allows x-hasura-role" || fail "CORS preflight does not allow x-hasura-role"
for p in /api/workflow/ping /api/ai/disease/health; do
  assert_http 401 "token without dx-os-core audience -> 401 on $p" -- -X POST -H "Authorization: Bearer $(user_token smoke_manager_tc dxos-noaud)" "$GATEWAY$p"
done

echo "[data]"
# make platform-up already ran migrate + platform-init before Hasura started; Hasura must serve the tables with no restart.
got=$($COMPOSE --profile tools run --rm -e POSTGRES_USER=agrimarket -e 'POSTGRES_PASSWORD=p@ss/w:rd' -e POSTGRES_DB=agrimarket --entrypoint node migrate /app/database-url.js)
assert_eq "$got" "postgresql://agrimarket:p%40ss%2Fw%3Ard@postgres:5432/agrimarket" "migrate URL-encodes the password"
TM0=$(user_token smoke_manager_tc); [ -n "$TM0" ] || fail "smoke_manager_tc token empty"
hasura_ok=fail
for _ in $(seq 1 15); do
  R=$(curl -s -X POST "$GATEWAY/api/data/graphql" -H "Authorization: Bearer $TM0" -H 'x-hasura-role: manager' -H 'Content-Type: application/json' -d '{"query":"{htx_profiles(limit:1){id}}"}')
  printf '%s' "$R" | jq -e 'has("data") and (has("errors")|not)' >/dev/null 2>&1 && { hasura_ok=pass; break; }
  sleep 2
done
[ "$hasura_ok" = pass ] && pass "Hasura serves htx_profiles after migrate (no restart)" || fail "Hasura does not serve htx_profiles: $R"
# The admin secret is in the hasura container's own environment (env_file); it goes to curl on stdin (printf is a builtin), so it is
# in no argv, neither here nor in the container.
assert_eq "$($COMPOSE exec -T hasura sh -c 'printf "x-hasura-admin-secret: %s\n" "$HASURA_GRAPHQL_ADMIN_SECRET" | curl -s -H @- -d "{\"type\":\"get_inconsistent_metadata\",\"args\":{}}" http://localhost:8080/v1/metadata' | jq -c '[.is_consistent, (.inconsistent_objects | length)]')" "[true,0]" "Hasura metadata has no inconsistent object"
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/tests/fixtures/two-htx.sql >/dev/null && pass "fixture loaded" || fail "fixture load"
FARMER_ID=$(user_id smoke_farmer_tc); [ -n "$FARMER_ID" ] || fail "smoke_farmer_tc id empty"
psql_app "update households set keycloak_user_id='$FARMER_ID' where id='hh_tc_1'" >/dev/null

# gql <token> <query> [role]: prints the raw JSON response
gql() {
  local h=(); [ -n "${3:-}" ] && h=(-H "x-hasura-role: $3")
  curl -s -X POST "$GATEWAY/api/data/graphql" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' \
    "${h[@]}" -d "$(jq -nc --arg q "$2" '{query:$q}')"
}
# ids <json> <jq path>: sorted comma-joined ids; prints "ERRORS:<json>" if the response has errors (so assert_eq fails)
ids() { printf '%s' "$1" | jq -e 'has("errors")|not' >/dev/null || { printf 'ERRORS:%s' "$1"; return 0; }; printf '%s' "$1" | jq -r "[$2] | sort | join(\",\")"; }

TM=$(user_token smoke_manager_tc); TL=$(user_token smoke_manager_lb); TF=$(user_token smoke_farmer_tc); TN=$(user_token smoke_manager_tc dxos-noaud); TX=$(user_token smoke_manager_none)
[ -n "$TM" ] && [ -n "$TL" ] && [ -n "$TF" ] && [ -n "$TN" ] && [ -n "$TX" ] || fail "data tokens empty"
Q='{households{id}}'
for _ in $(seq 1 60); do gql "$TM" "$Q" manager | jq -e '.data.households' >/dev/null 2>&1 && break; sleep 2; done
# TC and LB may also hold the demo seed: exact sets are scoped to the fixture rows, the HTX check covers every row
# (a row without an HTX shows as NULL, so it fails too).
QF='{households(where:{id:{_in:["hh_tc_1","hh_tc_2","hh_lb_1","hh_none_1"]}}){id}}'
TC_ID=$(psql_app "select id from htx_profiles where htx_code='TC'"); LB_ID=$(psql_app "select id from htx_profiles where htx_code='LB'")
assert_eq "$(ids "$(gql "$TM" "$QF" manager)" '.data.households[].id')" "hh_tc_1,hh_tc_2" "smoke_manager_tc sees only TC fixture households"
assert_eq "$(ids "$(gql "$TL" "$QF" manager)" '.data.households[].id')" "hh_lb_1" "smoke_manager_lb sees only LB fixture households"
assert_eq "$(ids "$(gql "$TM" '{households{htx_profile_id}}' manager)" ".data.households[] | select(.htx_profile_id != \"$TC_ID\") | (.htx_profile_id // \"NULL\")")" "" "smoke_manager_tc sees no household of another HTX"
assert_eq "$(ids "$(gql "$TL" '{households{htx_profile_id}}' manager)" ".data.households[] | select(.htx_profile_id != \"$LB_ID\") | (.htx_profile_id // \"NULL\")")" "" "smoke_manager_lb sees no household of another HTX"
R=$(gql "$TF" '{households{id} parcels{household_id} lots{htx_profile_id}}')
assert_eq "$(ids "$R" '.data.households[].id')" "hh_tc_1" "smoke_farmer_tc sees only own household"
assert_eq "$(ids "$R" '.data.parcels[].household_id')" "hh_tc_1" "smoke_farmer_tc sees only own parcels"
assert_eq "$(ids "$R" '.data.lots[].htx_profile_id')" "$TC_ID" "smoke_farmer_tc sees only own lot"

# Rows the web reads through the gateway (memberships, notifications, bulletins): two farmers of two cooperatives must each see
# only their own. The rows are the smoke's own (ids and commodities with a fixed prefix) and are removed again below.
# The LB farmer owns no household on purpose: its cooperative's rows must not depend on one (Hasura does not apply the
# permission of the target table inside a permission rule).
# requireTenant() keeps one htx_memberships row per (user, cooperative) pair, so a second platform smoke on a database the web
# has touched (the rerun inside smoke-apps.sh) finds rows with other ids for the managers and farmers: the fixture inserts with
# "on conflict do nothing", the assertions go by user id, and the cleanup deletes only the rows this block created (its ids).
FARMER_LB_ID=$(user_id smoke_farmer_lb); [ -n "$FARMER_LB_ID" ] || fail "smoke_farmer_lb id empty"
MANAGER_TC_ID=$(user_id smoke_manager_tc); MANAGER_LB_ID=$(user_id smoke_manager_lb)
TFL=$(user_token smoke_farmer_lb); [ -n "$TFL" ] || fail "smoke_farmer_lb token empty"
gw_cleanup() {
  psql_app "delete from htx_memberships where id like 'mb_smoke_%'; delete from notifications where id like 'nt_smoke_%'; delete from bulletins where commodity like 'smoke-gw-%'" >/dev/null
}
gw_cleanup
psql_app "
insert into htx_memberships (id, keycloak_user_id, htx_profile_id, roles, updated_at) values
  ('mb_smoke_farmer_tc', '$FARMER_ID', '$TC_ID', '{farmer}', now()),
  ('mb_smoke_manager_tc', '$MANAGER_TC_ID', '$TC_ID', '{manager}', now()),
  ('mb_smoke_other_tc', 'smoke-other-user', '$TC_ID', '{farmer}', now()),
  ('mb_smoke_farmer_lb', '$FARMER_LB_ID', '$LB_ID', '{farmer}', now()),
  ('mb_smoke_manager_lb', '$MANAGER_LB_ID', '$LB_ID', '{manager}', now()),
  ('mb_smoke_none', 'smoke-other-user', 'htx_none', '{farmer}', now())
  on conflict (keycloak_user_id, htx_profile_id) do nothing;
insert into notifications (id, type, title, body, recipient_id, htx_profile_id) values
  ('nt_smoke_tc_own', 'ANNOUNCEMENT', 'own TC', 'b', '$FARMER_ID', '$TC_ID'),
  ('nt_smoke_tc_other', 'ANNOUNCEMENT', 'private to another TC user', 'b', 'smoke-other-user', '$TC_ID'),
  ('nt_smoke_tc_all', 'ANNOUNCEMENT', 'broadcast TC', 'b', null, '$TC_ID'),
  ('nt_smoke_lb_own', 'ANNOUNCEMENT', 'own LB', 'b', '$FARMER_LB_ID', '$LB_ID'),
  ('nt_smoke_lb_all', 'ANNOUNCEMENT', 'broadcast LB', 'b', null, '$LB_ID'),
  ('nt_smoke_none_all', 'ANNOUNCEMENT', 'broadcast of the cooperative with an empty code', 'b', null, 'htx_none'),
  ('nt_smoke_shared', 'SYSTEM', 'no cooperative', 'b', null, null);
insert into bulletins (commodity, bulletin_vi, sources_json, model_used, htx_code, status) values
  ('smoke-gw-tc', 'b', '[]', 'm', 'TC', 'published'),
  ('smoke-gw-lb', 'b', '[]', 'm', 'LB', 'published'),
  ('smoke-gw-shared', 'b', '[]', 'm', null, 'published'),
  ('smoke-gw-draft', 'b', '[]', 'm', 'TC', 'draft')" >/dev/null && pass "gateway read fixtures loaded" || fail "gateway read fixtures not loaded"
csv() { printf '%s\n' "$@" | LC_ALL=C sort | paste -sd, -; }
MB_TC="where:{keycloak_user_id:{_in:[\"$FARMER_ID\",\"$MANAGER_TC_ID\",\"smoke-other-user\"]}}"
MB_LB="where:{keycloak_user_id:{_in:[\"$FARMER_LB_ID\",\"$MANAGER_LB_ID\"]}}"
MB='where:{id:{_like:"mb_smoke_%"}}'; NT='where:{id:{_like:"nt_smoke_%"}}'; BL='where:{commodity:{_like:"smoke-gw-%"}}'
assert_eq "$(ids "$(gql "$TF" '{htx_memberships{keycloak_user_id}}' farmer)" '.data.htx_memberships[].keycloak_user_id')" "$FARMER_ID" "smoke_farmer_tc sees exactly its own membership row"
assert_eq "$(ids "$(gql "$TFL" '{htx_memberships{keycloak_user_id}}' farmer)" '.data.htx_memberships[].keycloak_user_id')" "$FARMER_LB_ID" "smoke_farmer_lb, with no household, sees exactly its own membership row"
assert_eq "$(ids "$(gql "$TM" "{htx_memberships($MB_TC){keycloak_user_id}}" manager)" '.data.htx_memberships[].keycloak_user_id')" "$(csv "$FARMER_ID" "$MANAGER_TC_ID" smoke-other-user)" "smoke_manager_tc sees the members of TC"
assert_eq "$(ids "$(gql "$TL" "{htx_memberships($MB_LB){keycloak_user_id}}" manager)" '.data.htx_memberships[].keycloak_user_id')" "$(csv "$FARMER_LB_ID" "$MANAGER_LB_ID")" "smoke_manager_lb sees the members of LB"
assert_eq "$(ids "$(gql "$TM" '{htx_memberships{htx_profile_id}}' manager)" ".data.htx_memberships[] | select(.htx_profile_id != \"$TC_ID\") | (.htx_profile_id // \"NULL\")")" "" "smoke_manager_tc sees no membership of another HTX"
assert_eq "$(ids "$(gql "$TF" "{notifications($NT){id}}" farmer)" '.data.notifications[].id')" "nt_smoke_tc_all,nt_smoke_tc_own" "smoke_farmer_tc sees its own notification and the TC broadcast only"
assert_eq "$(ids "$(gql "$TFL" "{notifications($NT){id}}" farmer)" '.data.notifications[].id')" "nt_smoke_lb_all,nt_smoke_lb_own" "smoke_farmer_lb, with no household, sees its own notification and the LB broadcast only"
assert_eq "$(ids "$(gql "$TM" "{notifications($NT){id}}" manager)" '.data.notifications[].id')" "nt_smoke_tc_all" "smoke_manager_tc sees the TC broadcast and no private notification"
assert_eq "$(gql "$TF" '{notifications_aggregate(where:{recipient_id:{_eq:"'"$FARMER_ID"'"},is_read:{_eq:false}}){aggregate{count}}}' farmer | jq -r '.data.notifications_aggregate.aggregate.count')" \
  "$(psql_app "select count(*) from notifications where recipient_id='$FARMER_ID' and not is_read")" "smoke_farmer_tc unread count is the unread rows addressed to it"
gql "$TF" '{notifications{pushed_to_mattermost}}' farmer | jq -e 'has("errors")' >/dev/null && pass "notification plumbing column is not readable by a farmer" || fail "pushed_to_mattermost readable by a farmer"
assert_eq "$(ids "$(gql "$TF" "{bulletins($BL){commodity}}" farmer)" '.data.bulletins[].commodity')" "smoke-gw-shared,smoke-gw-tc" "smoke_farmer_tc sees the published TC and shared bulletins only"
assert_eq "$(ids "$(gql "$TFL" "{bulletins($BL){commodity}}" farmer)" '.data.bulletins[].commodity')" "smoke-gw-lb,smoke-gw-shared" "smoke_farmer_lb sees the published LB and shared bulletins only"
# A token with no htx_code (the claim defaults to "") must not match the cooperative whose code is empty (htx_none).
assert_eq "$(ids "$(gql "$TX" "{htx_memberships($MB){id}}" manager)" '.data.htx_memberships[].id')" "" "manager without htx_code reads no membership, not even those of the empty-code cooperative"
assert_eq "$(ids "$(gql "$TX" "{notifications($NT){id}}" manager)" '.data.notifications[].id')" "" "manager without htx_code reads no broadcast, not even those of the empty-code cooperative"
gw_cleanup
# A role the token does not carry is denied outright (no data), never silently downgraded to broader access.
printf '%s' "$(gql "$TM" "$Q")" | jq -e '(.data.households // []) | length == 0' >/dev/null && pass "smoke_manager_tc without role header gets no data (default farmer not granted)" || fail "smoke_manager_tc without role header got data"
printf '%s' "$(gql "$TM" "$Q" farmer)" | jq -e '((.data.households // []) | length == 0) and ((has("errors") | not) or (.errors[0].extensions.code == "access-denied"))' >/dev/null && pass "smoke_manager_tc claiming farmer role gets no data" || fail "smoke_manager_tc claiming farmer role got data"
assert_eq "$(ids "$(gql "$TX" "$Q" manager)" '.data.households[].id')" "" "manager without htx_code sees no households (empty-code HTX excluded)"
assert_eq "$(ids "$(gql "$TX" '{htx_profiles{id}}' manager)" '.data.htx_profiles[].id')" "" "manager without htx_code sees no htx_profiles"
gql "$TM" 'mutation{insert_households_one(object:{id:"x",name:"x",phone:"1"}){id}}' manager | jq -e 'has("errors")' >/dev/null && pass "mutation rejected" || fail "mutation not rejected"
gql "$TM" '{__schema{types{name}}}' manager | jq -e '[.data.__schema.types[].name]|map(select(.=="partners"))|length==0' >/dev/null && pass "partners not exposed" || fail "partners exposed"
gql "$TN" "$Q" | jq -e '.errors[0] | (.extensions.code == "invalid-jwt") and (.message | contains("JWTNotInAudience"))' >/dev/null && pass "token without dx-os-core audience rejected" || fail "no-audience token not rejected"

# A client-supplied Hasura admin secret must be stripped at the edge (never escalate to admin).
R=$(curl -s -X POST "$GATEWAY/api/data/graphql" -H "Authorization: Bearer $TF" -H "x-hasura-admin-secret: $HASURA_GRAPHQL_ADMIN_SECRET" -H 'Content-Type: application/json' -d '{"query":"{__schema{mutationType{name}} households{id}}"}')
printf '%s' "$R" | jq -e '.data.__schema.mutationType == null' >/dev/null && pass "admin secret header stripped (no mutation_root)" || fail "admin secret header honoured: $R"
assert_eq "$(ids "$R" '.data.households[].id')" "hh_tc_1" "smoke_farmer_tc with admin secret header still sees only own household"

echo "[audit]"
AID=$(psql_app "select audit.record_event('smoke','PING','smoke/ping','{\"n\":1}'::jsonb)")
[ -n "$AID" ] && pass "record_event returned id $AID" || fail "record_event returned no id"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact"
for stmt in "update audit.events set actor='x' where id=$AID" "delete from audit.events where id=$AID" "truncate audit.events"; do
  out=$(psql_app "BEGIN; $stmt; ROLLBACK;" 2>&1) || true
  case "$out" in *append-only*) pass "append-only blocks: $stmt";; *) fail "not blocked: $stmt ($out)";; esac
done
assert_eq "$(printf "BEGIN;\nALTER TABLE audit.events DISABLE TRIGGER dxos_audit_append_only;\nUPDATE audit.events SET actor='tampered' WHERE id=$AID;\nSELECT first_bad_id FROM audit.verify_chain();\nROLLBACK;\n" | $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tA -q | grep -v '^$')" "$AID" "tamper detected at the modified row"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after rollback"
for _ in 1 2 3; do psql_app "select audit.record_event('smoke','PING','smoke/mid','{}'::jsonb)" >/dev/null; done
MID=$(psql_app "select id from (select id from audit.events order by id desc limit 3) t order by id limit 1 offset 1")
NEXT=$(psql_app "select min(id) from audit.events where id > $MID")
assert_eq "$(printf "BEGIN;\nALTER TABLE audit.events DISABLE TRIGGER dxos_audit_append_only;\nDELETE FROM audit.events WHERE id=$MID;\nSELECT first_bad_id FROM audit.verify_chain();\nROLLBACK;\n" | $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tA -q | grep -v '^$')" "$NEXT" "deleted middle row detected at the following row"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after delete rollback"
MAXID=$(psql_app "select max(id) from audit.events")
assert_eq "$(printf "BEGIN;\nALTER TABLE audit.events DISABLE TRIGGER dxos_audit_append_only;\nDELETE FROM audit.events WHERE id=$MAXID;\nSELECT first_bad_id FROM audit.verify_chain();\nROLLBACK;\n" | $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tA -q | grep -v '^$')" "$MAXID" "deleted tail row detected via chain head"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after tail rollback"
out=$(psql_app "BEGIN; UPDATE audit.chain_head SET last_id = last_id - 1; ROLLBACK;" 2>&1) || true
case "$out" in *"can only advance"*) pass "chain_head cannot move backwards";; *) fail "chain_head rewind not blocked ($out)";; esac
# Repeatable-read session A with a stale snapshot must not fork the chain after B commits.
FIFO=$(mktemp -u); mkfifo "$FIFO"; RROUT=$(mktemp); RRPID=""
rr_cleanup() { exec 3>&-; if [ -n "$RRPID" ]; then kill "$RRPID" 2>/dev/null || true; fi; rm -f "$FIFO" "$RROUT"; }
trap rr_cleanup EXIT
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tA < "$FIFO" > "$RROUT" 2>&1 &
RRPID=$!
exec 3> "$FIFO"
echo "BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT 'RR_READY';" >&3
for _ in $(seq 1 60); do grep -q RR_READY "$RROUT" && break; sleep 0.5; done
grep -q RR_READY "$RROUT" || fail "RR session A never started"
psql_app "select audit.record_event('smoke','PING','smoke/rr-b','{}'::jsonb)" >/dev/null
echo "select audit.record_event('smoke','PING','smoke/rr-a','{}'::jsonb);" >&3
echo "ROLLBACK;" >&3; exec 3>&-
for _ in $(seq 1 60); do kill -0 "$RRPID" 2>/dev/null || break; sleep 0.5; done
grep -q 'could not serialize access' "$RROUT" && pass "repeatable-read append raises serialization error" || fail "repeatable-read append did not fail: $(cat "$RROUT")"
rr_cleanup; RRPID=""; trap - EXIT
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after repeatable-read race"
# Row triggers on business tables (task 2)
assert_eq "$(psql_app "select count(*)>=1 from audit.events where table_name='households' and op='INSERT' and row_id='hh_tc_1'")" "t" "fixture insert audited"
UM=$(psql_app "select coalesce(max(id),0) from audit.events")
psql_app "update households set address='Smoke street' where id='hh_tc_2'" >/dev/null
assert_eq "$(psql_app "select count(*) from audit.events where id>$UM and table_name='households' and op='UPDATE' and row_id='hh_tc_2' and new_data->>'address'='<redacted>' and new_data->'_redacted_changed' ? 'address' and position('Smoke street' in new_data::text)=0")" "1" "update audited exactly once with the address redacted and named as changed"
assert_eq "$(psql_app "select count(*) from audit.events where id>$UM and table_name='households' and row_id='hh_tc_2' and position('Smoke street' in (coalesce(new_data::text,'')||coalesce(old_data::text,'')))>0")" "0" "the household address never appears in the audit trail"
CM=$(psql_app "select coalesce(max(id),0) from audit.events")
CPIDS=""
for w in 1 2; do
  ( for i in $(seq 1 20); do echo "update households set address='conc-$w-$i' where id='hh_tc_1';"; done | $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q >/dev/null ) &
  CPIDS="$CPIDS $!"
done
( sleep 60; kill $CPIDS 2>/dev/null ) & WD=$!
CFAIL=0; for p in $CPIDS; do wait "$p" || CFAIL=1; done
# The watchdog may already be gone (its sleep ended or was killed): under set -e a failed pkill or kill must not end the smoke.
pkill -P "$WD" 2>/dev/null || true; kill "$WD" 2>/dev/null || true; wait "$WD" 2>/dev/null || true
assert_eq "$CFAIL" "0" "concurrent writer sessions finished cleanly"
assert_eq "$(psql_app "select count(*) from audit.events where id>$CM and table_name='households' and row_id='hh_tc_1' and op='UPDATE'")" "40" "40 concurrent updates audited"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after concurrent writers"
# Non-audited table: rolled back so no row persists.
MD=$(printf "BEGIN;\nSELECT coalesce(max(id),0) FROM audit.events;\nINSERT INTO market_data(id,source,commodity,metric,value,unit,period) VALUES (gen_random_uuid(),'SMOKE','smoke','smoke',1,'u','smoke');\nSELECT count(*) FROM audit.events WHERE table_name='market_data';\nROLLBACK;\n" | $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tA -q | grep -v '^$' | tail -1)
assert_eq "$MD" "0" "non-audited table market_data creates no event"
for _ in 1 2; do $COMPOSE run --rm platform-init >/dev/null 2>&1 && pass "platform-init re-run ok" || fail "platform-init re-run failed"; done
assert_eq "$(psql_app "select count(*) from pg_trigger where tgrelid='audit.events'::regclass and not tgisinternal and tgenabled='O'")" "2" "exactly 2 enabled triggers on audit.events"
assert_eq "$(psql_app "select count(*) from pg_trigger where tgrelid='audit.chain_head'::regclass and not tgisinternal and tgenabled='O'")" "3" "chain_head guard triggers present"
for t in htx_profiles households parcels parcel_crop_cycles journal_entries journal_activities lots lot_parcels disease_reports; do
  assert_eq "$(psql_app "select count(*) from pg_trigger where tgname='dxos_audit_row' and tgrelid='$t'::regclass")" "1" "audit row trigger on $t"
done

echo "[quarantine]"
S3T="node platform/tests/s3-tool.cjs"
export NODE_PATH=apps/web/node_modules
QDIR=$(mktemp -d); RUN="$(date +%s)-$$"
# EICAR key is unique per run: identical bytes under an old key would reuse a previous (key, etag) scan row.
EICAR_KEY="smoke/Lô thử nghiệm/eicar test $RUN.txt"; CLEAN_KEY="smoke/clean $RUN.txt"
EICAR_P1='X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR'; EICAR_P2='-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
printf '%s%s' "$EICAR_P1" "$EICAR_P2" > "$QDIR/eicar.txt"   # assembled at runtime, never stored whole
printf 'clean smoke file %s\n' "$RUN" > "$QDIR/clean.txt"
q_cleanup() { $S3T rm dxos-quarantine "agrimarket-docs/$EICAR_KEY" 2>/dev/null || true; $S3T rm agrimarket-docs "$CLEAN_KEY" 2>/dev/null || true; rm -rf "$QDIR"; }
trap q_cleanup EXIT
Q_BEFORE=$(psql_app "select count(*) from audit.events where op='QUARANTINE' and row_id='agrimarket-docs/$EICAR_KEY'")
$S3T put agrimarket-docs "$EICAR_KEY" "$QDIR/eicar.txt" && $S3T put agrimarket-docs "$CLEAN_KEY" "$QDIR/clean.txt" && pass "uploaded EICAR and clean test files" || fail "upload test files"
quarantined=0
for _ in $(seq 1 60); do
  if ! $S3T exists agrimarket-docs "$EICAR_KEY" && $S3T exists dxos-quarantine "agrimarket-docs/$EICAR_KEY"; then quarantined=1; break; fi
  sleep 0.5
done
assert_eq "$quarantined" "1" "infected file moved to dxos-quarantine within 30s"
assert_eq "$(psql_app "select status || ':' || (coalesce(signature,'') <> '')::text from audit.file_scans where bucket='agrimarket-docs' and key='$EICAR_KEY' order by scanned_at desc limit 1")" "infected:true" "file_scans: infected with signature"
CLEAN_COUNT=0
for _ in $(seq 1 60); do
  CLEAN_COUNT=$(psql_app "select count(*) from audit.file_scans where bucket='agrimarket-docs' and key='$CLEAN_KEY' and status='clean'")
  [ "$CLEAN_COUNT" = "1" ] && break
  sleep 0.5
done
assert_eq "$CLEAN_COUNT" "1" "file_scans: clean file recorded clean (unique key per run)"
$S3T exists agrimarket-docs "$CLEAN_KEY" && pass "clean file still present" || fail "clean file was removed"
assert_eq "$(psql_app "select count(*) from audit.events where op='QUARANTINE' and row_id='agrimarket-docs/$EICAR_KEY'")" "$((Q_BEFORE + 1))" "QUARANTINE audit event recorded"
# Identical bytes under the same key (same etag as the infected row) must be quarantined again.
$S3T put agrimarket-docs "$EICAR_KEY" "$QDIR/eicar.txt" || fail "re-upload EICAR"
requarantined=0
for _ in $(seq 1 60); do
  if ! $S3T exists agrimarket-docs "$EICAR_KEY"; then requarantined=1; break; fi
  sleep 0.5
done
assert_eq "$requarantined" "1" "identical re-upload quarantined again within 30s"
$S3T exists dxos-quarantine "agrimarket-docs/$EICAR_KEY" && pass "quarantine copy exists after re-quarantine" || fail "quarantine copy missing after re-quarantine"
assert_eq "$(psql_app "select count(*) from audit.events where op='QUARANTINE' and row_id='agrimarket-docs/$EICAR_KEY'")" "$((Q_BEFORE + 2))" "second QUARANTINE audit event recorded"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after quarantine"
assert_eq "$(psql_app "select count(*) from pg_stat_activity where application_name='dxos-scanner' and state='idle in transaction'")" "0" "scanner holds no idle-in-transaction session"
# SeaweedFS must reject (PreconditionFailed) a copy whose copy-source-if-match etag is wrong.
$S3T copy-mismatch agrimarket-docs "$CLEAN_KEY" dxos-quarantine "smoke-mismatch-$RUN" && pass "copy with wrong match_etag rejected (copy-source-if-match honoured)" || fail "copy-source-if-match not honoured or unexpected error"
$S3T rm dxos-quarantine "smoke-mismatch-$RUN" 2>/dev/null || true
# Archives clamd can only judge by heuristics: nested deeper than MaxRecursion and encrypted must be quarantined (fail closed).
python3 - "$QDIR/eicar.txt" "$QDIR/nested.zip" <<'PYEOF'
import sys, zipfile
data = open(sys.argv[1], 'rb').read()
name = 'eicar.txt'
for _ in range(21):  # MaxRecursion is 17
    path = sys.argv[2]
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(name, data)
    data, name = open(path, 'rb').read(), 'inner.zip'
PYEOF
(cd "$QDIR" && zip -q -P smoke-pass encrypted.zip eicar.txt)   # zip is preinstalled on macOS and ubuntu runners
NESTED_KEY="smoke/nested $RUN.zip"; ENC_KEY="smoke/encrypted $RUN.zip"
q_cleanup() { for k in "$EICAR_KEY" "$NESTED_KEY" "$ENC_KEY"; do $S3T rm dxos-quarantine "agrimarket-docs/$k" 2>/dev/null || true; $S3T rm agrimarket-docs "$k" 2>/dev/null || true; done; rm -rf "$QDIR"; }
$S3T put agrimarket-docs "$NESTED_KEY" "$QDIR/nested.zip" && $S3T put agrimarket-docs "$ENC_KEY" "$QDIR/encrypted.zip" || fail "upload archive test files"
for pair in "nested (21 levels):$NESTED_KEY" "encrypted:$ENC_KEY"; do
  label=${pair%%:*}; key=${pair#*:}; moved=0
  for _ in $(seq 1 60); do
    if ! $S3T exists agrimarket-docs "$key" && $S3T exists dxos-quarantine "agrimarket-docs/$key"; then moved=1; break; fi
    sleep 0.5
  done
  assert_eq "$moved" "1" "$label EICAR zip quarantined within 30s"
done
q_cleanup; trap - EXIT

source platform/tests/smoke-dataops.sh
source platform/tests/smoke-agent.sh
source platform/tests/smoke-telegram.sh
source platform/tests/smoke-zalo.sh

echo "[pins]"
unpinned=$(grep -nE '^\s*image:\s*(\S+:latest|[^:[:space:]#]+)(\s|$)' docker/docker-compose.yml || true)
[ -z "$unpinned" ] && pass "no unpinned images" || fail "unpinned images: $unpinned"
grep -qE '^\s*image:\s*quay\.io/keycloak/keycloak:24\.0\.[0-9]+\s*(#.*)?$' docker/docker-compose.yml && pass "keycloak pinned to patch tag" || fail "keycloak not pinned to 24.0.x"
