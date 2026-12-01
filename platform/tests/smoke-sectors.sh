#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Acceptance of the Phase 4 sectors (spec docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md, section 4.6): the household page and
# API for every cooperative, the lychee-orchard plugin installed for LN and the rice-coop plugin installed for MX. Run by the CI job `sector-acceptance` on a seeded stack with
# the web (make platform-up, npm run seed, make web-up); platform/tests/smoke-apps.sh is not touched, so the two plugins live only here.
# The smoke installs lychee-orchard and rice-coop and removes each with --purge at the end of its section (the audit history stays); the job seeds the demos afterwards.
# shellcheck disable=SC1091,SC2015  # the sourced helpers are not followed; `check && pass || fail` is the idiom of the smokes (pass never fails)
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh
source platform/tests/tokens.sh
source platform/tests/lib-zalo.sh  # zalo_web: calls to a user route of the web as a signed-in person

command -v jq >/dev/null || { echo "jq is required (brew/apt install jq)"; exit 1; }

# This smoke installs and purges plugins, so never run it on a stack where one of them is really installed.
LISTED=$(./dxos list) || { echo "./dxos list failed; smoke-sectors did not start"; exit 1; }
for id in lychee-orchard rice-coop; do
  if grep -qxF "$id" <<<"$(cut -f1 <<<"$LISTED")"; then
    echo "smoke-sectors cài rồi gỡ (--purge) lychee-orchard và rice-coop, nhưng stack này đang cài $id. Không chạy trên stack có dữ liệu thật;" \
      "hãy chạy trên stack riêng (COMPOSE_PROJECT_NAME=dxos-clean make platform-up) hoặc gỡ $id trước." >&2
    exit 1
  fi
done

RUNTIME="docker/runtime/${COMPOSE_PROJECT_NAME:-docker}"  # per compose project, as in the Makefile
# App routes match only on the gateway's internal port 9081, which is not published to the host: reach it from hasura's curl on the
# compose network, as smoke-apps.sh does.
APP_GW="http://apisix:9081"
app_curl() { $COMPOSE exec -T hasura curl "$@"; }
LN_FARMER_ID=6f2c9a10-1b3d-4e5f-8a01-0000000000c1
MX_FARMER_ID=6f2c9a10-1b3d-4e5f-8a01-0000000000d1
TC_FARMER_ID=6f2c9a10-1b3d-4e5f-8a01-0000000000a1
DEMO_PW="${DEMO_PASSWORD:-Test1234!}"  # the password of the demo accounts (realm default, or what make demo-up gave them)

# --- helpers: every one is defined above its first use ---
enabled_for() { psql_app "select coalesce(string_agg(htx_code, ',' order by htx_code), '') from platform.app_enablements where app_id = '$1'"; }
app_containers() { docker ps -aq --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-$1" | wc -l | tr -d ' '; }
chain_ok() { assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" t "$1"; }
ly_outside() { git status --porcelain | grep -v -F ' miniapps/lychee-orchard/' | LC_ALL=C sort || true; }
# vn_day <days back>: the Vietnam calendar day, which is the day the plugin counts in (the runner clock is UTC): GNU date first, then BSD date.
vn_day() { TZ=Asia/Ho_Chi_Minh date -d "$1 days ago" +%Y-%m-%d 2>/dev/null || TZ=Asia/Ho_Chi_Minh date -v-"$1"d +%Y-%m-%d; }
# demo_token <username>: a token of a demo account (password grant on the smoke client, which ensure_client makes).
demo_token() {
  curl -sf -d grant_type=password -d client_id=dxos-smoke -d "username=$1" --data-urlencode "password=$DEMO_PW" \
    "$KC_REALM_URL/protocol/openid-connect/token" | jq -r '.access_token // empty'
}
# ly_post <token> <path> [curl args]: a form POST (always -X POST: several routes take no body, and curl would send a GET) to a page of the plugin through the gateway; prints the body, then the HTTP code on the last line.
ly_post() {
  local token="$1" path="$2"; shift 2
  app_curl -s -X POST -w $'\n%{http_code}' -H "Authorization: Bearer $token" "$@" "$APP_GW/apps/lychee-orchard$path"
}
ly_code() { local out; out="$(ly_post "$@")"; printf '%s' "${out##*$'\n'}"; }
# ly_core <secret> <htx> <method> <path> [json body]: the app mode of the core API as the plugin; prints the HTTP code. The secret goes to
# curl on stdin, never on a command line.
ly_core() {
  local secret="$1" htx="$2" method="$3" path="$4" body="${5:-}"
  local args=(-s -o /dev/null -w '%{http_code}' -X "$method" -K - -H "X-Dxos-Htx: $htx")
  [ -z "$body" ] || args+=(-H 'Content-Type: application/json' -d "$body")
  app_curl "${args[@]}" "$APP_GW/api/internal/apps/core$path" <<<"header = \"X-Dxos-App-Gateway: $secret\""
}
ly_rows() { psql_app "select count(*) from app_lychee_orchard.$1"; }
rc_outside() { git status --porcelain | grep -v -F ' miniapps/rice-coop/' | LC_ALL=C sort || true; }
# rc_post <token> <path> [curl args]: as ly_post for rice-coop (the water and lots forms take a urlencoded body as well as multipart).
rc_post() {
  local token="$1" path="$2"; shift 2
  app_curl -s -X POST -w $'\n%{http_code}' -H "Authorization: Bearer $token" "$@" "$APP_GW/apps/rice-coop$path"
}
rc_code() { local out; out="$(rc_post "$@")"; printf '%s' "${out##*$'\n'}"; }
rc_rows() { psql_app "select count(*) from app_rice_coop.$1"; }

# Whatever fails, leave nothing behind: the smoke household, the plugin (its containers, route and schema outlive this script),
# the phone and address of the household the lock check touched.
SMOKE_HH=""
TC_HH=""; TC_HH_PHONE=""; TC_HH_ADDRESS=""
cleanup() {
  [ -z "$SMOKE_HH" ] || psql_app "delete from households where id = '$SMOKE_HH'" >/dev/null 2>&1 || true
  [ -z "$TC_HH" ] || psql_app "update households set phone = '$TC_HH_PHONE', address = nullif('$TC_HH_ADDRESS', '') where id = '$TC_HH'" >/dev/null 2>&1 || true
  ./dxos remove lychee-orchard --purge >/dev/null 2>&1 || true
  ./dxos remove rice-coop --purge >/dev/null 2>&1 || true
}
on_exit() { local rc=$?; cleanup; exit "$rc"; }
trap on_exit EXIT

echo "[identity setup]"
kc_wait
ensure_client dxos-smoke dx-os-core,roles,profile
ensure_user smoke_manager_st manager ST
ensure_user smoke_officer_st officer ST
ensure_user smoke_manager_tc manager TC
ensure_user smoke_accountant_tc accountant TC
pass "smoke client and users ready"

echo "[households: every cooperative]"
# The household page and API are core paths: a cooperative with no industry pack (ST) reads and writes its households, the tea-only
# routes stay closed to it, and a linked household keeps its phone. Needs the web.
[ -n "$($COMPOSE ps -q --status running web)" ] || fail "the web is not running (make web-up): the households section calls its user routes"
# ST exists before the checks (the base seed makes it; on a database without the seed the fixture does).
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/st-htx.sql >/dev/null || fail "platform/demo/st-htx.sql did not load"
assert_eq "$(psql_app "select count(*) from htx_profiles where htx_code='ST' and cardinality(enabled_packs) = 0")" 1 "cooperative ST exists with no industry pack"
HH_CODE="SMK-ST-$$"
HH_PHONE="09003$(printf '%05d' $((RANDOM % 100000)))"
OUT=$(zalo_web smoke_manager_st manager ST POST /api/farm/households "{\"household_code\":\"$HH_CODE\",\"owner_name\":\"Hộ thử smoke\",\"phone\":\"$HH_PHONE\",\"address\":\"Xã Long Phú\"}")
assert_eq "${OUT%% *}" 201 "the manager of ST creates a household through POST /api/farm/households"
SMOKE_HH=$(jq -r '.data.id // empty' <<<"${OUT#* }")
[ -n "$SMOKE_HH" ] || fail "the created household has no id: $OUT"
assert_eq "$(psql_app "select count(*) from households h join htx_profiles p on p.id = h.htx_profile_id where h.id = '$SMOKE_HH' and p.htx_code = 'ST'")" 1 "the household belongs to ST"
OUT=$(zalo_web smoke_officer_st officer ST GET /api/farm/households)
assert_eq "${OUT%% *}" 200 "the officer of ST lists the households of ST"
assert_eq "$(jq -r --arg id "$SMOKE_HH" '[.data[]? | select(.id == $id)] | length' <<<"${OUT#* }")" 1 "the list of the officer holds the new household"
assert_eq "$(zalo_web_status smoke_manager_st manager ST GET '/api/households?q=a')" 403 "the tea search GET /api/households?q= stays closed to ST"
grep -q PACK_NOT_ENABLED <<<"$(zalo_web_body smoke_manager_st manager ST GET '/api/households?q=a')" && pass "the answer says PACK_NOT_ENABLED" || fail "the 403 does not say PACK_NOT_ENABLED"

TC_HH=$(psql_app "select id from households where keycloak_user_id = '$TC_FARMER_ID'")
[ -n "$TC_HH" ] || fail "no household of TC is linked to farmer_tc (npm run seed makes hh_tc_1)"
TC_HH_PHONE=$(psql_app "select phone from households where id = '$TC_HH'")
TC_HH_ADDRESS=$(psql_app "select coalesce(address, '') from households where id = '$TC_HH'")
assert_eq "$(zalo_web_status smoke_accountant_tc accountant TC PUT "/api/farm/households/$TC_HH" '{"address":"Địa chỉ không được đổi"}')" 403 "the accountant of TC cannot PUT a household"
assert_eq "$(psql_app "select coalesce(address, '') from households where id = '$TC_HH'")" "$TC_HH_ADDRESS" "the refused PUT changed nothing"
assert_eq "$(zalo_web_status smoke_manager_tc manager TC PUT "/api/farm/households/$TC_HH" '{"phone":"0900000077"}')" 409 "changing the phone of the household linked to farmer_tc -> 409"
grep -q HOUSEHOLD_PHONE_LOCKED <<<"$(zalo_web_body smoke_manager_tc manager TC PUT "/api/farm/households/$TC_HH" '{"phone":"0900000077"}')" && pass "the answer says HOUSEHOLD_PHONE_LOCKED" || fail "the 409 does not say HOUSEHOLD_PHONE_LOCKED"
assert_eq "$(psql_app "select phone from households where id = '$TC_HH'")" "$TC_HH_PHONE" "the locked phone is unchanged"
assert_eq "$(zalo_web_status smoke_manager_tc manager TC PUT "/api/farm/households/$TC_HH" "{\"phone\":\"$TC_HH_PHONE\"}")" 200 "re-sending the same phone of a linked household -> 200 (the edit form does)"
psql_app "delete from households where id = '$SMOKE_HH'" >/dev/null
assert_eq "$(psql_app "select count(*) from households where id = '$SMOKE_HH'")" 0 "the smoke household is removed"
SMOKE_HH=""

echo "[lychee-orchard acceptance]"
# The fourth industry on the same core: the plugin is installed for the lychee cooperative LN only. The user-mode half through the browser
# is apps/web/tests/e2e/story/lychee-orchard.spec.ts; here the gateway, the core API and the database are checked.
LY_ENV="$RUNTIME/apps/lychee-orchard.env"
LY="$COMPOSE -f $RUNTIME/apps/lychee-orchard.compose.yml"
# The audit history and the outbox outlive --purge, so a rerun counts only the rows of this run (those after the last row now).
LY_AUDIT_FLOOR=$(psql_app "select coalesce(max(id), 0) from audit.events")
LY_OUTBOX_FLOOR=$(psql_app "select coalesce(max(id), 0) from core.outbox")
./dxos remove lychee-orchard --purge >/dev/null 2>&1 || true  # a fresh schema, whatever an earlier run left
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/ln-htx.sql >/dev/null || fail "platform/demo/ln-htx.sql did not load"
assert_eq "$(psql_app "select count(*) from htx_profiles where htx_code='LN' and cardinality(enabled_packs) = 0")" 1 "cooperative LN exists with no industry pack"
assert_eq "$(psql_app "select count(*) from households h join htx_profiles p on p.id = h.htx_profile_id where p.htx_code='LN' and h.id in ('hh_ln_1','hh_ln_2','hh_ln_3')")" 3 "LN has its three households"
assert_eq "$(psql_app "select keycloak_user_id from households where id = 'hh_ln_1'")" "$LN_FARMER_ID" "hh_ln_1 is linked to farmer_ln"
./dxos demo accounts ${DEMO_PASSWORD:+--password "$DEMO_PASSWORD"} manager_ln officer_ln farmer_ln >/dev/null && pass "./dxos demo accounts manager_ln officer_ln farmer_ln exits 0" || fail "./dxos demo accounts for LN"
TM_LN=$(demo_token manager_ln); [ -n "$TM_LN" ] || fail "manager_ln token empty"
TF_LN=$(demo_token farmer_ln); [ -n "$TF_LN" ] || fail "farmer_ln token empty"

LY_OUTSIDE_BEFORE="$(ly_outside)"
./dxos install miniapps/lychee-orchard --htx LN && pass "./dxos install miniapps/lychee-orchard --htx LN exits 0" || fail "./dxos install miniapps/lychee-orchard --htx LN"
assert_eq "$(enabled_for lychee-orchard)" LN "lychee-orchard is enabled for LN only"
LY_CID=$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-lychee-orchard")
[ -n "$LY_CID" ] || fail "app-lychee-orchard is not running"
assert_eq "$(docker inspect -f '{{.State.Health.Status}}' "$LY_CID")" healthy "app-lychee-orchard is healthy by its own healthcheck (a scratch image: no shell)"
LY_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$LY_ENV")  # handed to curl on stdin, never printed
[ -n "$LY_SECRET" ] || fail "lychee-orchard has no gateway secret in its env file"

# seed-demo runs inside the container as an exec-form argv; a second run adds nothing.
OUT=$($LY exec -T app-lychee-orchard /lychee-orchard seed-demo LN) || fail "lychee-orchard seed-demo LN failed"
grep -q 'seed-demo LN: blocks=4 sprays=4 lots=2 batches=1' <<<"$OUT" && pass "seed-demo LN adds 4 blocks, 4 sprays, 2 lots and 1 export batch" || fail "seed-demo LN printed: $OUT"
OUT=$($LY exec -T app-lychee-orchard /lychee-orchard seed-demo LN) || fail "the second lychee-orchard seed-demo LN failed"
grep -q 'nothing added' <<<"$OUT" && pass "a second seed-demo LN adds nothing" || fail "second seed-demo LN printed: $OUT"
assert_eq "$(ly_rows "orchard_blocks where htx_code = 'LN'")" 4 "LN has 4 blocks"
assert_eq "$(ly_rows "harvest_lots where htx_code = 'LN'")" 2 "LN has 2 harvest lots"
assert_eq "$(ly_rows "export_batches where htx_code = 'LN' and market = 'US' and status = 'OPEN' and irradiated_on is null")" 1 "LN has one open US batch without an irradiation record"
# No row of another cooperative in any table. This is a weak check while only LN is installed: no other cooperative has a row to find, so it
# guards the schema (every table filters on htx_code) rather than the isolation; the isolation is the 403 of app mode for TC just below.
# of the plugin (every table carries htx_code).
LY_TABLES=$(psql_app "select table_name from information_schema.columns where table_schema = 'app_lychee_orchard' and column_name = 'htx_code' order by 1")
assert_eq "$(wc -w <<<"$LY_TABLES" | tr -d ' ')" 5 "the plugin has five tables that carry htx_code"
for t in $LY_TABLES; do
  assert_eq "$(ly_rows "$t where htx_code <> 'LN'")" 0 "$t holds no row of another cooperative"
done

# Isolation: the app serves LN only, so app mode for TC (a cooperative it is not enabled for) is refused by the core.
assert_eq "$(ly_core "$LY_SECRET" TC POST /audit/events '{"op":"EXPORT_BATCH_CLOSED","subject":"batch:TC-XK-20261201-1"}')" 403 "app mode with X-Dxos-Htx TC, a cooperative lychee-orchard is not enabled for -> 403"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'EXPORT_BATCH_CLOSED' and id > $LY_AUDIT_FLOOR")" 0 "the refused call wrote no audit row"

# The PHI gate through the gateway, as a signed-in manager. B2 was sprayed three days ago with a 14 day product.
LY_TODAY=$(vn_day 0)
OUT=$(ly_post "$TM_LN" /lots --data-urlencode block_code=B2 --data-urlencode "harvested_on=$LY_TODAY" --data-urlencode quantity_kg=100)
assert_eq "${OUT##*$'\n'}" 409 "a lot for block B2 inside its pre-harvest interval -> 409"
grep -q 'còn trong thời gian cách ly' <<<"$OUT" && pass "the answer says 'còn trong thời gian cách ly'" || fail "the 409 does not name the interval: $OUT"
assert_eq "$(ly_rows "harvest_lots where htx_code = 'LN' and block_code = 'B2'")" 0 "no lot was stored for B2"
OUT=$(ly_post "$TM_LN" /lots --data-urlencode block_code=B1 --data-urlencode "harvested_on=$(vn_day 4)" --data-urlencode quantity_kg=100)
assert_eq "${OUT##*$'\n'}" 400 "a lot for block B1 dated 4 days back (the window is 3) -> 400"
grep -q 'phải từ' <<<"$OUT" && pass "the answer names the allowed dates" || fail "the 400 does not name the window: $OUT"
assert_eq "$(ly_rows "harvest_lots where htx_code = 'LN'")" 2 "the refused lots left the 2 seeded lots only"

# A farmer writes spray logs only on the blocks of their own household: B3 belongs to hh_ln_2, the farmer's household is hh_ln_1.
LY_PRODUCT=$(psql_app "select id from app_lychee_orchard.spray_products where htx_code = 'LN' and name = 'Abamectin'")
[ -n "$LY_PRODUCT" ] || fail "the seed made no Abamectin product"
assert_eq "$(ly_code "$TF_LN" /sprays --data-urlencode block_code=B3 --data-urlencode "sprayed_on=$LY_TODAY" --data-urlencode "product_id=$LY_PRODUCT" --data-urlencode dose_amount=10 --data-urlencode dose_unit=ML_PER_16L --data-urlencode tanks=2)" 403 "farmer_ln spraying a block of another household -> 403"
assert_eq "$(ly_rows "spray_logs where htx_code = 'LN' and block_code = 'B3'")" 1 "the refused spray left B3 with its seeded spray only"

# The US batch: refused without an irradiation record, closes with one, and the close is audited and announced.
LY_BATCH=$(psql_app "select batch_code from app_lychee_orchard.export_batches where htx_code = 'LN' and market = 'US' and status = 'OPEN'")
[[ "$LY_BATCH" =~ ^LN-XK-[0-9]{8}-[0-9]+$ ]] || fail "the seeded US batch code is '$LY_BATCH'"
OUT=$(ly_post "$TM_LN" "/batches/$LY_BATCH/close")
assert_eq "${OUT##*$'\n'}" 422 "closing the US batch without an irradiation record is refused"
assert_eq "$(psql_app "select status from app_lychee_orchard.export_batches where htx_code = 'LN' and batch_code = '$LY_BATCH'")" OPEN "the refused batch is still open"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'EXPORT_BATCH_CLOSED' and id > $LY_AUDIT_FLOOR")" 0 "the refused close wrote no audit row"
assert_eq "$(ly_code "$TM_LN" "/batches/$LY_BATCH/irradiation" --data-urlencode "facility=Cơ sở chiếu xạ Gia Lâm" --data-urlencode "irradiated_on=$LY_TODAY" --data-urlencode dose_kgy=0.4 --data-urlencode cert_no=CX-2026-0001)" 303 "the irradiation record of the batch is saved"
# The breach flag: a spray recorded today on B1 (its lot was harvested yesterday, inside the new interval) flags the lot, which then blocks the close;
# voiding the spray (manager only) recomputes the flag and the close goes through.
assert_eq "$(ly_code "$TM_LN" /sprays --data-urlencode block_code=B1 --data-urlencode "sprayed_on=$LY_TODAY" --data-urlencode "product_id=$LY_PRODUCT" --data-urlencode dose_amount=10 --data-urlencode dose_unit=ML_PER_16L --data-urlencode tanks=2)" 303 "a spray recorded today on B1 -> 303"
assert_eq "$(ly_rows "harvest_lots where htx_code = 'LN' and block_code = 'B1' and phi_breach")" 1 "the lot of B1 is flagged as a breach"
OUT=$(ly_post "$TM_LN" "/batches/$LY_BATCH/close")
assert_eq "${OUT##*$'\n'}" 422 "closing the batch holding the flagged lot is refused"
grep -q 'vi phạm thời gian cách ly' <<<"$OUT" && pass "the answer names the breach" || fail "the refusal does not name the breach: $OUT"
LY_SPRAY=$(psql_app "select id from app_lychee_orchard.spray_logs where htx_code = 'LN' and block_code = 'B1' and sprayed_on = '$LY_TODAY' and voided_at is null")
[ -n "$LY_SPRAY" ] || fail "the new spray of B1 is not in spray_logs"
assert_eq "$(ly_code "$TM_LN" "/sprays/$LY_SPRAY/void" --data-urlencode "reason=Ghi nhầm khi thử smoke")" 303 "the manager voids the spray -> 303"
assert_eq "$(ly_rows "harvest_lots where htx_code = 'LN' and block_code = 'B1' and phi_breach")" 0 "voiding the spray clears the flag"
assert_eq "$(ly_code "$TM_LN" "/batches/$LY_BATCH/close")" 303 "closing the US batch with the record -> 303"
assert_eq "$(psql_app "select status from app_lychee_orchard.export_batches where htx_code = 'LN' and batch_code = '$LY_BATCH'")" CLOSED "the batch is closed"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'EXPORT_BATCH_CLOSED' and row_id = 'batch:$LY_BATCH' and source = 'app:lychee-orchard' and id > $LY_AUDIT_FLOOR")" 1 "audit.events has one EXPORT_BATCH_CLOSED row from app:lychee-orchard"
assert_eq "$(psql_app "select count(*) from core.outbox where htx_code = 'LN' and topic = 'app.lychee-orchard.export_batch.closed' and subject = 'export_batch:$LY_BATCH' and id > $LY_OUTBOX_FLOOR")" 1 "core.outbox has one app.lychee-orchard.export_batch.closed event of LN"
assert_eq "$(psql_app "select count(*) from core.outbox where topic like 'app.lychee-orchard.%' and htx_code <> 'LN' and id > $LY_OUTBOX_FLOOR")" 0 "no event of the plugin is stamped for another cooperative"
chain_ok "audit chain intact after the close"

# Remove with --purge: the app, its route and its schema go; the audit history and the outbox stay.
# Every row present before the purge must still be there; the live stack may append rows meanwhile, so the total is not compared.
LY_AUDIT_MAX=$(psql_app "select coalesce(max(id), 0) from audit.events")
LY_AUDIT_BEFORE=$(psql_app "select count(*) from audit.events where id <= $LY_AUDIT_MAX")
LY_OUTBOX_MAX=$(psql_app "select coalesce(max(id), 0) from core.outbox")
LY_OUTBOX_BEFORE=$(psql_app "select count(*) from core.outbox where id <= $LY_OUTBOX_MAX")
./dxos remove lychee-orchard --purge >/dev/null && pass "./dxos remove lychee-orchard --purge exits 0" || fail "./dxos remove lychee-orchard --purge"
assert_eq "$(app_containers lychee-orchard)" 0 "app-lychee-orchard container removed"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_lychee_orchard'")" 0 "--purge dropped schema app_lychee_orchard"
assert_eq "$(psql_app "select count(*) from audit.events where id <= $LY_AUDIT_MAX")" "$LY_AUDIT_BEFORE" "--purge deleted no row of audit.events"
assert_eq "$(psql_app "select count(*) from core.outbox where id <= $LY_OUTBOX_MAX")" "$LY_OUTBOX_BEFORE" "--purge deleted no row of core.outbox"
chain_ok "audit chain intact after the lychee-orchard purge"
assert_eq "$(ly_outside)" "$LY_OUTSIDE_BEFORE" "git status shows no change outside miniapps/lychee-orchard/ after the install, the seed and the remove"

echo "[rice-coop acceptance]"
# The fifth industry on the same core: the plugin is installed for the rice cooperative MX only. The user-mode half through the browser
# is apps/web/tests/e2e/story/rice-coop.spec.ts (it attaches no photo); here the gateway, the core API and the database are checked, and
# one reading with a photo goes through the real files service (the plugin tests use a fake core).
RC_ENV="$RUNTIME/apps/rice-coop.env"
RC="$COMPOSE -f $RUNTIME/apps/rice-coop.compose.yml"
# The audit history and the outbox outlive --purge, so a rerun counts only the rows of this run (those after the last row now).
RC_AUDIT_FLOOR=$(psql_app "select coalesce(max(id), 0) from audit.events")
RC_OUTBOX_FLOOR=$(psql_app "select coalesce(max(id), 0) from core.outbox")
./dxos remove rice-coop --purge >/dev/null 2>&1 || true  # a fresh schema, whatever an earlier run left
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/mx-htx.sql >/dev/null || fail "platform/demo/mx-htx.sql did not load"
assert_eq "$(psql_app "select count(*) from htx_profiles where htx_code='MX' and cardinality(enabled_packs) = 0")" 1 "cooperative MX exists with no industry pack"
assert_eq "$(psql_app "select count(*) from households h join htx_profiles p on p.id = h.htx_profile_id where p.htx_code='MX' and h.id in ('hh_mx_1','hh_mx_2','hh_mx_3')")" 3 "MX has its three households"
assert_eq "$(psql_app "select keycloak_user_id from households where id = 'hh_mx_1'")" "$MX_FARMER_ID" "hh_mx_1 is linked to farmer_mx"
./dxos demo accounts ${DEMO_PASSWORD:+--password "$DEMO_PASSWORD"} manager_mx officer_mx farmer_mx >/dev/null && pass "./dxos demo accounts manager_mx officer_mx farmer_mx exits 0" || fail "./dxos demo accounts for MX"
TM_MX=$(demo_token manager_mx); [ -n "$TM_MX" ] || fail "manager_mx token empty"
TF_MX=$(demo_token farmer_mx); [ -n "$TF_MX" ] || fail "farmer_mx token empty"

RC_OUTSIDE_BEFORE="$(rc_outside)"
./dxos install miniapps/rice-coop --htx MX && pass "./dxos install miniapps/rice-coop --htx MX exits 0" || fail "./dxos install miniapps/rice-coop --htx MX"
assert_eq "$(enabled_for rice-coop)" MX "rice-coop is enabled for MX only"
RC_CID=$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-rice-coop")
[ -n "$RC_CID" ] || fail "app-rice-coop is not running"
assert_eq "$(docker inspect -f '{{.State.Health.Status}}' "$RC_CID")" healthy "app-rice-coop is healthy by its own healthcheck (a scratch image: no shell)"
RC_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$RC_ENV")  # handed to curl on stdin, never printed
[ -n "$RC_SECRET" ] || fail "rice-coop has no gateway secret in its env file"

# seed-demo runs inside the container as an exec-form argv; a second run adds nothing.
OUT=$($RC exec -T app-rice-coop /rice-coop seed-demo MX) || fail "rice-coop seed-demo MX failed"
grep -q 'seed-demo MX: plots=4 plantings=4 readings=20 lots=1' <<<"$OUT" && pass "seed-demo MX adds 4 plots, 4 plantings, 20 readings and 1 lot" || fail "seed-demo MX printed: $OUT"
OUT=$($RC exec -T app-rice-coop /rice-coop seed-demo MX) || fail "the second rice-coop seed-demo MX failed"
grep -q 'nothing added' <<<"$OUT" && pass "a second seed-demo MX adds nothing" || fail "second seed-demo MX printed: $OUT"
assert_eq "$(rc_rows "plots where htx_code = 'MX'")" 4 "MX has 4 plots"
assert_eq "$(rc_rows "water_readings where htx_code = 'MX'")" 20 "MX has 20 AWD readings"
assert_eq "$(rc_rows "harvest_lots where htx_code = 'MX'")" 1 "MX has 1 harvest lot"
# Weak while only MX is installed (no other cooperative has a row to find): it guards the schema, the isolation is the 403 just below.
RC_TABLES=$(psql_app "select table_name from information_schema.columns where table_schema = 'app_rice_coop' and column_name = 'htx_code' order by 1")
assert_eq "$(wc -w <<<"$RC_TABLES" | tr -d ' ')" 7 "the plugin has seven tables that carry htx_code"
for t in $RC_TABLES; do
  assert_eq "$(rc_rows "$t where htx_code <> 'MX'")" 0 "$t holds no row of another cooperative"
done

# Isolation: the app serves MX only, so app mode for TC (a cooperative it is not enabled for) is refused by the core.
assert_eq "$(ly_core "$RC_SECRET" TC POST /audit/events '{"op":"RICE_LOT_RECORDED","subject":"lot:TC-LUA-1"}')" 403 "app mode with X-Dxos-Htx TC, a cooperative rice-coop is not enabled for -> 403"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'RICE_LOT_RECORDED' and id > $RC_AUDIT_FLOOR")" 0 "the refused call wrote no audit row"

# AWD: one reading per plot and day. The seed leaves R1 without a reading for today.
RC_TODAY=$(vn_day 0)
assert_eq "$(rc_code "$TM_MX" /water --data-urlencode plot_code=R1 --data-urlencode "measured_on=$RC_TODAY" --data-urlencode level_cm=-10)" 303 "an AWD reading for R1 today -> 303"
OUT=$(rc_post "$TM_MX" /water --data-urlencode plot_code=R1 --data-urlencode "measured_on=$RC_TODAY" --data-urlencode level_cm=-12)
assert_eq "${OUT##*$'\n'}" 409 "a second AWD reading for R1 the same day -> 409"
grep -q 'đã có số đo' <<<"$OUT" && pass "the answer says 'đã có số đo'" || fail "the 409 does not name the duplicate: $OUT"
assert_eq "$(rc_rows "water_readings where htx_code = 'MX' and plot_code = 'R1' and measured_on = '$RC_TODAY'")" 1 "R1 has one reading for today"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'AWD_RECORDED' and row_id = 'plot:R1' and source = 'app:rice-coop' and id > $RC_AUDIT_FLOOR")" 1 "audit.events has one AWD_RECORDED row for R1 from app:rice-coop"
# A farmer writes readings only on the plots of their own household: R2 belongs to hh_mx_2, the farmer's household is hh_mx_1.
assert_eq "$(rc_code "$TF_MX" /water --data-urlencode plot_code=R2 --data-urlencode "measured_on=$RC_TODAY" --data-urlencode level_cm=-5)" 403 "farmer_mx recording a reading for the plot of another household -> 403"
assert_eq "$(rc_rows "water_readings where htx_code = 'MX' and plot_code = 'R2' and measured_on = '$RC_TODAY'")" 0 "the refused reading left R2 without one for today"

# A reading with a photo: R2 today is free (the refusal above stored nothing; R1 today is the browser story's). The plugin calls the files
# service in app mode (the app's key and the cooperative), the scanner clears the 1x1 PNG, and the photo page serves it back.
RC_PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
OUT=$(base64 -d <<<"$RC_PNG" | rc_post "$TM_MX" /water -F plot_code=R2 -F "measured_on=$RC_TODAY" -F level_cm=-8 -F 'photo=@-;filename=ong.png;type=image/png')
assert_eq "${OUT##*$'\n'}" 303 "an AWD reading for R2 today with a PNG photo -> 303"
assert_eq "$(rc_rows "water_readings where htx_code = 'MX' and plot_code = 'R2' and measured_on = '$RC_TODAY' and photo_key <> ''")" 1 "the reading keeps the key of its photo"
RC_READING=$(psql_app "select id from app_rice_coop.water_readings where htx_code = 'MX' and plot_code = 'R2' and measured_on = '$RC_TODAY'")
RC_PHOTO=""
for _ in $(seq 1 45); do  # the scanner polls every 5 s; until it has cleared the file the page says "Đang quét" (200, html)
  RC_PHOTO=$(app_curl -s -o /dev/null -w '%{http_code} %{content_type}' -H "Authorization: Bearer $TM_MX" "$APP_GW/apps/rice-coop/water/$RC_READING/photo")
  [ "$RC_PHOTO" = "200 image/png" ] && break
  sleep 2
done
assert_eq "$RC_PHOTO" "200 image/png" "the photo of the R2 reading is served back once the scanner cleared it"

# A harvest lot: refused for the closed season, stored for the open one, audited and announced.
assert_eq "$(rc_code "$TM_MX" /lots --data-urlencode season_code=HT26 --data-urlencode plot_code=R1 --data-urlencode "harvested_on=$RC_TODAY" --data-urlencode weight_kg=500)" 409 "a lot for the closed season HT26 -> 409"
assert_eq "$(rc_rows "harvest_lots where htx_code = 'MX'")" 1 "the refused lot left the seeded lot only"
assert_eq "$(rc_code "$TM_MX" /lots --data-urlencode season_code=DX2627 --data-urlencode plot_code=R1 --data-urlencode "harvested_on=$RC_TODAY" --data-urlencode weight_kg=500)" 303 "a lot for R1 in the open season DX2627 -> 303"
assert_eq "$(rc_rows "harvest_lots where htx_code = 'MX'")" 2 "MX has 2 harvest lots"
assert_eq "$(psql_app "select count(*) from audit.events where op = 'RICE_LOT_RECORDED' and source = 'app:rice-coop' and id > $RC_AUDIT_FLOOR")" 1 "audit.events has one RICE_LOT_RECORDED row from app:rice-coop"
assert_eq "$(psql_app "select count(*) from core.outbox where htx_code = 'MX' and topic = 'app.rice-coop.harvest_lot.recorded' and id > $RC_OUTBOX_FLOOR")" 1 "core.outbox has one app.rice-coop.harvest_lot.recorded event of MX"
assert_eq "$(psql_app "select count(*) from core.outbox where topic like 'app.rice-coop.%' and htx_code <> 'MX' and id > $RC_OUTBOX_FLOOR")" 0 "no event of the plugin is stamped for another cooperative"
chain_ok "audit chain intact after the lot"

# Remove with --purge: the app, its route and its schema go; the audit history and the outbox stay.
# Every row present before the purge must still be there; the live stack may append rows meanwhile, so the total is not compared.
RC_AUDIT_MAX=$(psql_app "select coalesce(max(id), 0) from audit.events")
RC_AUDIT_BEFORE=$(psql_app "select count(*) from audit.events where id <= $RC_AUDIT_MAX")
RC_OUTBOX_MAX=$(psql_app "select coalesce(max(id), 0) from core.outbox")
RC_OUTBOX_BEFORE=$(psql_app "select count(*) from core.outbox where id <= $RC_OUTBOX_MAX")
./dxos remove rice-coop --purge >/dev/null && pass "./dxos remove rice-coop --purge exits 0" || fail "./dxos remove rice-coop --purge"
assert_eq "$(app_containers rice-coop)" 0 "app-rice-coop container removed"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_rice_coop'")" 0 "--purge dropped schema app_rice_coop"
assert_eq "$(psql_app "select count(*) from audit.events where id <= $RC_AUDIT_MAX")" "$RC_AUDIT_BEFORE" "--purge deleted no row of audit.events"
assert_eq "$(psql_app "select count(*) from core.outbox where id <= $RC_OUTBOX_MAX")" "$RC_OUTBOX_BEFORE" "--purge deleted no row of core.outbox"
chain_ok "audit chain intact after the rice-coop purge"
assert_eq "$(rc_outside)" "$RC_OUTSIDE_BEFORE" "git status shows no change outside miniapps/rice-coop/ after the install, the seed and the remove"
