#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Mini-app smoke tests: ./dxos install/remove with the hello and tea-tour apps. Run from the repo root via
# `make apps-smoke` on a seeded stack after `make platform-smoke` (its fixtures: household hh_tc_1 linked to
# smoke_farmer_tc), because tea-tour picks that household as guide and the last check runs the full platform smoke.
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh
source platform/tests/tokens.sh
source platform/tests/lib-zalo.sh  # zalo_web: calls to a user route of the web as a signed-in person (the platform-pack check below)

command -v jq >/dev/null || { echo "jq is required (brew/apt install jq)"; exit 1; }

# This smoke purges fixture data and removes mini-apps, so never run it on a stack where any listed app is really installed.
# Checked before the EXIT trap below, which would otherwise remove them on the way out.
LISTED=$(./dxos list) || { echo "./dxos list failed; apps-smoke did not start"; exit 1; }
for id in tea-tour hello leaf-purchase tea-shop farm-supply custom-books htx-dashboard ocop-dossier shrimp-farm; do
  if grep -qxF "$id" <<<"$(cut -f1 <<<"$LISTED")"; then
    echo "apps-smoke xoá dữ liệu của tea-tour, hello, leaf-purchase, tea-shop, farm-supply, custom-books, ocop-dossier và shrimp-farm và gỡ htx-dashboard, nhưng stack này đang cài $id. Không chạy trên stack có dữ liệu thật;" \
      "hãy chạy trên stack riêng (COMPOSE_PROJECT_NAME=dxos-clean make platform-up) hoặc gỡ $id trước." >&2
    exit 1
  fi
done
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_ocop_dossier'")" 0 "OCOP smoke starts without an existing schema"

# [store queue] state, defined before the trap so the trap can always call it: the background worker and the
# temporary miniapps/broken-health copy.
WORKER_PID=""
OCOP_SMOKE_STARTED=0
WORKER_OUT="$(mktemp)"
cleanup_store() {
  [ -z "$WORKER_PID" ] || kill "$WORKER_PID" 2>/dev/null || true
  rm -r -f miniapps/broken-health miniapps/bad-shot
  for app in leaf-purchase tea-shop farm-supply custom-books; do ./dxos remove "$app" --purge >/dev/null 2>&1 || true; done
  if [ "$OCOP_SMOKE_STARTED" = 1 ]; then
    ./dxos remove ocop-dossier --purge >/dev/null 2>&1 || true
  fi
  ./dxos remove htx-dashboard >/dev/null 2>&1 || true  # an app without a schema: nothing to purge
  psql_app "delete from telemetry.sensor_readings where parcel_code in ('TC-A1','TC-B1','TC-B2','LB-A1')" >/dev/null 2>&1 || true
  # The pack-switch check: LB gets back the packs it had before the smoke switched them, and only when the smoke changed them.
  [ "${LB_PACKS_CHANGED:-0}" != 1 ] || psql_app "update htx_profiles set enabled_packs = '$LB_PACKS_BEFORE' where htx_code = 'LB'" >/dev/null 2>&1 || true
}

# Whatever fails, leave no app behind (the registry, docker/runtime/<project> and the containers outlive this script).
trap 'rc=$?; cleanup_store; ./dxos remove tea-tour --purge >/dev/null 2>&1 || true; ./dxos remove db-app --purge >/dev/null 2>&1 || true; ./dxos remove workflow-app --purge >/dev/null 2>&1 || true; ./dxos remove core-app --purge >/dev/null 2>&1 || true; ./dxos remove broken-health >/dev/null 2>&1 || true; ./dxos remove hello >/dev/null 2>&1 || true; ./dxos remove hello-node --purge >/dev/null 2>&1 || true; ./dxos remove shrimp-farm --purge >/dev/null 2>&1 || true; exit $rc' EXIT

RUNTIME="docker/runtime/${COMPOSE_PROJECT_NAME:-docker}"  # per compose project (R13), as in the Makefile
GW_FILE="$RUNTIME/gateway/apisix.yaml"
HELLO="$COMPOSE -f $RUNTIME/apps/hello.compose.yml"
# App routes match only on the gateway's internal port 9081 (R23), which is not published to the host. Reach it from
# hasura's curl on the compose network, as smoke-dataops does; $GATEWAY (the published 9080) must answer 404.
APP_GW="http://apisix:9081"
app_curl() { $COMPOSE exec -T hasura curl "$@"; }
# assert_app_http "codes" msg -- <curl args...>: assert_http from lib.sh, through app_curl.
assert_app_http() {
  local codes="$1" msg="$2" got; shift 3
  got="$(app_curl -s -o /dev/null -w '%{http_code}' "$@")"
  case " $codes " in *" $got "*) pass "$msg";; *) fail "$msg (expected one of '$codes', got '$got')";; esac
}

# page_ok <token> <path> <label>: a page of the kit answers 200. csv_check <token> <path> <label>: a CSV download answers 200 as
# text/csv with content-disposition: attachment and starts with the UTF-8 BOM. The same download through the web proxy is
# pressed in the browser story, which needs a session (the proxy passes content-disposition: tests in the web suite).
page_ok() { assert_app_http 200 "$3 -> 200" -- -H "Authorization: Bearer $1" "$APP_GW$2"; }
csv_check() {
  local hdrs body
  hdrs="$(app_curl -s -D - -o /dev/null -H "Authorization: Bearer $1" "$APP_GW$2" | tr -d '\r')"
  if grep -q '^HTTP/[0-9.]* 200' <<<"$hdrs" && grep -qi '^content-type: text/csv' <<<"$hdrs" && grep -qi '^content-disposition: attachment' <<<"$hdrs"; then
    pass "$3 -> 200 text/csv as an attachment"
  else fail "$3 is not a CSV download: $hdrs"; fi
  body="$(app_curl -s -H "Authorization: Bearer $1" "$APP_GW$2")"
  assert_eq "$(od -An -tx1 -N3 <<<"$body" | tr -d ' ')" efbbbf "$3 starts with the UTF-8 BOM"
}

# wait_http "codes" msg -- <curl args...>: APISIX reloads the route file within about a second.
wait_http() {  # through app_curl, like assert_app_http
  local codes="$1" msg="$2" got _; shift 3
  for _ in $(seq 1 15); do
    got="$(app_curl -s -o /dev/null -w '%{http_code}' "$@")"
    case " $codes " in *" $got "*) pass "$msg"; return 0;; esac
    sleep 1
  done
  fail "$msg (expected one of '$codes', got '$got')"
}
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
# Fixed container names are not used for apps, so filter by this project (compose's default is the docker/ dir name).
app_containers() { docker ps -aq --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-$1" | wc -l | tr -d ' '; }
hello_container() { $HELLO ps -q --status running app-hello; }
perm() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }  # GNU, then BSD stat

echo "[identity setup]"
kc_wait
ensure_client dxos-smoke dx-os-core,roles,profile
ensure_user smoke_manager_tc manager TC
ensure_user smoke_farmer_tc farmer TC
# Access tokens live 5 minutes and Hasura refuses an expired one (the gateway allows 120 s of slack), so a section must not
# start with an old token.
fresh_tokens() {
  local pair user var t
  for pair in smoke_manager_tc:TM smoke_farmer_tc:TF smoke_officer_tc:TO; do
    user="${pair%%:*}"; var="${pair##*:}"
    t=$(user_token "$user") || t=""; [ -n "$t" ] && [ "$t" != null ] || fail "$user token empty"
    printf -v "$var" %s "$t"
  done
}
ensure_user smoke_officer_tc officer TC
fresh_tokens
pass "smoke client and users ready"

echo "[reinstall after another app may take the old address]"
# CI run 43178558735: Docker gave hello the IP a removed tea-tour had, and the gateway still held tea-tour's old DNS
# answer (600 s TTL), so tea-tour's requests and the user's token went to hello. Each gateway worker keeps its own
# cache: tour_gets asks 30 times, each on a new connection, so the requests spread over the workers.
tour_gets() { app_curl -s -H 'Connection: close' -H "Authorization: Bearer $TM" -w '\n%{http_code} %{size_download}\n' "$APP_GW$1?n=[1-30]"; }
app_ip() { docker inspect -f "{{(index .NetworkSettings.Networks \"${COMPOSE_PROJECT_NAME:-docker}_dxos-apps-net\").IPAddress}}" \
  "$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-$1")"; }
./dxos remove tea-tour --purge >/dev/null 2>&1 || true
./dxos install miniapps/tea-tour >/dev/null && pass "./dxos install miniapps/tea-tour exits 0" || fail "./dxos install miniapps/tea-tour"
wait_http 200 "manager token -> 200 on /apps/tea-tour/" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/tea-tour/"
TITLE="Tour reinstall $$"
HDRS=$(app_curl -s -D - -o /dev/null -H "Authorization: Bearer $TM" --data-urlencode "title=$TITLE" \
  --data-urlencode "starts_at=$(( $(date +%Y) + 1 ))-06-01T07:30" --data-urlencode "meeting_point=Nhà văn hoá xóm Hồng Thái" \
  -d seats=5 -d price_vnd=250000 -d guide=hh_tc_1 "$APP_GW/apps/tea-tour/tours")
LOC=$(grep -i '^location:' <<<"$HDRS" | tr -d '\r' | cut -d' ' -f2)
[[ "$LOC" =~ ^/apps/tea-tour/tours/[0-9a-f-]{36}$ ]] && pass "manager creates a tour before the reinstall" || fail "create tour not 303: $HDRS"
assert_eq "$(tour_gets "$LOC" | grep -c '^200 ')" 30 "tour page -> 200 on 30 connections (every worker caches app-tea-tour)"
OLD_IP=$(app_ip tea-tour)
./dxos remove tea-tour >/dev/null && pass "./dxos remove tea-tour (data kept) exits 0" || fail "./dxos remove tea-tour"
./dxos install miniapps/hello >/dev/null && pass "./dxos install miniapps/hello exits 0" || fail "./dxos install miniapps/hello"
HELLO_IP=$(app_ip hello)
./dxos install miniapps/tea-tour >/dev/null && pass "./dxos reinstall of tea-tour exits 0" || fail "./dxos reinstall of tea-tour"
echo "  app-tea-tour was $OLD_IP, hello got $HELLO_IP$([ "$OLD_IP" = "$HELLO_IP" ] && echo ' (reused)'), app-tea-tour is now $(app_ip tea-tour)"
wait_http 200 "manager token -> 200 on /apps/tea-tour/ after the reinstall" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/tea-tour/"
OUT=$(tour_gets "$LOC")
assert_eq "$(grep -c '^200 ' <<<"$OUT")" 30 "kept tour page -> 200 on all 30 connections after the reinstall"
assert_eq "$(grep -c "<h1>$TITLE</h1>" <<<"$OUT")" 30 "all 30 answers render the kept tour, which only tea-tour has"
grep -q -e '^404 21$' -e 'Không có trang này' <<<"$OUT" && fail "a request to tea-tour got hello's 404: $(grep -c '^404 21$' <<<"$OUT") of 30" \
  || pass "no request to tea-tour got hello's 21-byte 404"
./dxos remove tea-tour --purge >/dev/null && ./dxos remove hello >/dev/null && pass "tea-tour (--purge) and hello removed" \
  || fail "remove tea-tour --purge / hello"

echo "[install hello]"
./dxos remove hello >/dev/null 2>&1 || true  # an orphan app-hello container a crashed run left (the guard refuses a registered hello)
./dxos install miniapps/hello && pass "./dxos install miniapps/hello exits 0" || fail "./dxos install miniapps/hello"
wait_http 200 "manager token -> 200 on /apps/hello/" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
assert_http 404 "published port 9080 -> 404 on /apps/hello/ while hello is installed (R23)" -- \
  -H "Authorization: Bearer $TM" "$GATEWAY/apps/hello/"
BODY=$(app_curl -s -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/")
# The name claim is "first last" only while ensure_user has not re-run for an existing user (its update drops the
# names); without it the app falls back to preferred_username.
grep -Eq 'Xin chào smoke_manager_tc( Smoke)?, HTX TC, vai trò manager' <<<"$BODY" && pass "page greets the token's name, HTX and role" \
  || fail "page greeting wrong: $BODY"
grep -q 'href="/dxos-app.css"' <<<"$BODY" && pass "page links /dxos-app.css" || fail "page does not link /dxos-app.css"
grep -q 'action="/apps/hello/echo"' <<<"$BODY" && pass "form posts under the /apps/hello prefix" || fail "form action not prefixed"
assert_app_http 401 "no token -> 401 on /apps/hello/" -- "$APP_GW/apps/hello/"

echo "[echo form]"
HDRS=$(app_curl -s -D - -o /dev/null -X POST -H "Authorization: Bearer $TM" --data-urlencode 'message=<b>chè</b>' "$APP_GW/apps/hello/echo")
grep -q '^HTTP/[0-9.]* 303' <<<"$HDRS" && pass "POST /apps/hello/echo -> 303" || fail "POST /apps/hello/echo not 303: $HDRS"
LOC=$(grep -i '^location:' <<<"$HDRS" | tr -d '\r' | cut -d' ' -f2)
case "$LOC" in /apps/hello/\?said=*) pass "echo redirects under the prefix ($LOC)";; *) fail "echo Location wrong: '$LOC'";; esac
SAID=$(app_curl -s -H "Authorization: Bearer $TM" "$APP_GW$LOC")
grep -q '&lt;b&gt;chè&lt;/b&gt;' <<<"$SAID" && ! grep -q '<b>chè' <<<"$SAID" && pass "echoed message is HTML-escaped" \
  || fail "echoed message not escaped"
# A call on dxos-apps-net that skipped the gateway has no X-Dxos-App-Gateway header: the app refuses it (the secret never
# leaves the env file and the route, so the test reads it from inside the container).
direct() {  # <method> <path> <header value or "-" for none>: prints the status
  $HELLO exec -T app-hello python -c "import os, sys, urllib.request as u, urllib.error as e
r = u.Request('http://127.0.0.1:8080' + sys.argv[2], data=b'message=x' if sys.argv[1] == 'POST' else None)
if sys.argv[3] == 'secret': r.add_header('X-Dxos-App-Gateway', os.environ['DXOS_APP_GATEWAY_SECRET'])
elif sys.argv[3] != '-': r.add_header('X-Dxos-App-Gateway', sys.argv[3])
try: print(u.urlopen(r).status)
except e.HTTPError as x: print(x.code)" "$@" | tr -d '\r'
}
assert_eq "$(direct POST /echo -)" 403 "direct POST /echo without the gateway header -> 403"
assert_eq "$(direct GET / wrong)" 403 "direct GET / with a wrong gateway header -> 403"
assert_eq "$(direct GET /healthz -)" 200 "direct GET /healthz stays open for the Docker check"
assert_eq "$(direct POST /echo secret)" 401 "direct POST /echo with the gateway secret but no token -> 401"

echo "[install hello-node (a non-Python app with its own healthcheck)]"
./dxos remove hello-node >/dev/null 2>&1 || true  # an orphan container a crashed run left
./dxos install miniapps/hello-node && pass "./dxos install miniapps/hello-node exits 0" || fail "./dxos install miniapps/hello-node"
wait_http 200 "manager token -> 200 through the gateway on /apps/hello-node/" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello-node/"
HN_ID=$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-hello-node")
assert_eq "$(docker inspect -f '{{.State.Health.Status}}' "$HN_ID")" healthy "hello-node's runtime.healthcheck reports healthy"
assert_app_http 401 "no token -> 401 on /apps/hello-node/" -- "$APP_GW/apps/hello-node/"
assert_eq "$(docker exec "$HN_ID" node -e "fetch('http://127.0.0.1:8080/').then(r=>console.log(r.status))")" 403 "direct GET / without the gateway header -> 403"
./dxos remove hello-node >/dev/null && pass "./dxos remove hello-node" || fail "./dxos remove hello-node"

echo "[registry]"
assert_eq "$(psql_app "select count(*) from platform.installed_apps where id='hello'")" 1 "platform.installed_apps has the hello row"
LIST=$(./dxos list) || fail "./dxos list failed"
grep -Eq $'^hello\t.*\\(healthy\\)$' <<<"$LIST" && pass "./dxos list shows hello healthy" || fail "./dxos list: $LIST"
./dxos install miniapps/hello && pass "installing hello again exits 0 (idempotent)" || fail "second install of hello failed"
assert_eq "$(psql_app "select count(*) from platform.installed_apps where id='hello'")" 1 "still one hello row"
assert_app_http 200 "hello still answers after the second install" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"

echo "[failed install is undone]"
BEFORE=$(sha "$GW_FILE")
rc=0; ./dxos install platform/cli/tests/fixtures/broken-health || rc=$?
assert_eq "$rc" 1 "install broken-health (healthz answers 500) exits 1"
assert_eq "$(sha "$GW_FILE")" "$BEFORE" "gateway file sha256 equals its value before the failed install"
LIST=$(./dxos list) || fail "./dxos list failed"
grep -q broken-health <<<"$LIST" && fail "./dxos list shows broken-health: $LIST" || pass "./dxos list does not show broken-health"
assert_eq "$(psql_app "select count(*) from platform.installed_apps where id='broken-health'")" 0 "no broken-health row"
assert_eq "$(find "$RUNTIME" -name 'broken-health*' | wc -l | tr -d ' ')" 0 "no broken-health runtime file left"
assert_eq "$(app_containers broken-health)" 0 "no app-broken-health container left"
assert_app_http 200 "hello unaffected by the failed install" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"

echo "[database app]"
DB_ENV="$RUNTIME/apps/db-app.env"
./dxos install platform/cli/tests/fixtures/db-app && pass "./dxos install db-app exits 0" || fail "./dxos install db-app"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_db_app'")" 1 "schema app_db_app exists"
assert_eq "$(psql_app "select count(*) from pg_roles where rolname='app_db_app'")" 1 "role app_db_app exists"
assert_eq "$(perm "$DB_ENV")" 600 "db-app env file has mode 600"
URL=$(sed -n 's/^DXOS_APP_DB_URL=//p' "$DB_ENV")  # holds the password: compared, never printed
[ "$($COMPOSE -f "$RUNTIME/apps/db-app.compose.yml" exec -T app-db-app printenv DXOS_APP_DB_URL)" = "$URL" ] \
  && pass "app container gets DXOS_APP_DB_URL from the env file" || fail "app container DXOS_APP_DB_URL differs from the env file"
assert_eq "$($COMPOSE exec -T postgres psql "$URL" -tAc 'select count(*) from notes')" 0 "app role logs in with that URL and reads its own table"
echo "[core API for apps]"
fresh_tokens
# An app proves who it is with its own secret in X-Dxos-App-Gateway; the gateway rewrites the path, the web trusts the path.
# The secrets are read into variables here and handed to curl on stdin (-K -), never echoed or put on a command line.
DB_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$DB_ENV")
./dxos install platform/cli/tests/fixtures/core-app && pass "./dxos install core-app exits 0" || fail "./dxos install core-app"
CORE_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$RUNTIME/apps/core-app.env")
AUDIT_BODY='{"op":"TANK_CLEANED","subject":"sample_tank:T1","details":{"by":"ca sáng","htx_code":"LB"}}'
# core_audit <secret> <htx> [curl args...]: the HTTP code of POST /api/internal/apps/core/audit/events with that app secret.
core_audit() {
  local secret="$1" htx="$2"; shift 2
  app_curl -s -o /dev/null -w '%{http_code}' -K - -H "X-Dxos-Htx: $htx" -H 'Content-Type: application/json' "$@" \
    -d "$AUDIT_BODY" "$APP_GW/api/internal/apps/core/audit/events" <<<"header = \"X-Dxos-App-Gateway: $secret\""
}
audit_rows() { psql_app "select count(*) from audit.events where source = '$1'"; }
enabled_for() { psql_app "select coalesce(string_agg(htx_code, ',' order by htx_code), '') from platform.app_enablements where app_id = '$1'"; }
wait_http 200 "core-app is routed" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/core-app/"
BEFORE_DB=$(audit_rows app:db-app); BEFORE_CORE=$(audit_rows app:core-app)
assert_eq "$(core_audit "$DB_SECRET" TC)" 201 "app mode: db-app secret + X-Dxos-Htx TC -> 201"
assert_eq "$(audit_rows app:db-app)" "$((BEFORE_DB + 1))" "one audit row with source app:db-app"
assert_eq "$(psql_app "select new_data->>'htx_code' || ' ' || (new_data->'details'->>'htx_code') from audit.events where source = 'app:db-app' order by id desc limit 1")" "TC LB" \
  "the row carries htx_code TC from the context; the htx_code in details stays inside details"
assert_eq "$(psql_app "select actor from audit.events where source = 'app:db-app' order by id desc limit 1")" app:db-app "the row's actor is app:db-app"
# Each secret names its own app: with both installed, core-app's secret writes app:core-app and never app:db-app.
assert_eq "$(core_audit "$CORE_SECRET" TC)" 201 "core-app secret + X-Dxos-Htx TC -> 201"
assert_eq "$(audit_rows app:core-app)" "$((BEFORE_CORE + 1))" "one audit row with source app:core-app"
assert_eq "$(audit_rows app:db-app)" "$((BEFORE_DB + 1))" "core-app's call wrote no app:db-app row"
# Refusals write nothing.
ROWS=$(psql_app "select count(*) from audit.events where source like 'app:%'")
CODE=$(core_audit wrong-secret TC); [ "$CODE" != 201 ] && pass "a wrong app secret is not 201 (HTTP $CODE)" || fail "a wrong app secret got 201"
CODE=$(core_audit "" TC); [ "$CODE" != 201 ] && pass "an empty app secret is not 201 (HTTP $CODE)" || fail "an empty app secret got 201"
assert_eq "$(core_audit "$DB_SECRET" XX)" 403 "an htx the app is not enabled for or that does not exist -> 403"
# The manager token of TC with X-Dxos-Htx LB: HTX_MISMATCH (403), or 401 when the web's client binding refuses the smoke client's token.
CODE=$(core_audit "$DB_SECRET" LB -H "Authorization: Bearer $TM"); case "$CODE" in 401|403) pass "manager token of TC + X-Dxos-Htx LB -> HTTP $CODE" ;; *) fail "manager token of TC + X-Dxos-Htx LB got HTTP $CODE" ;; esac
# The rewritten path is not reachable from outside: the gateway has no route to /api/internal/app-core/*.
CODE=$(app_curl -s -o /dev/null -w '%{http_code}' -H 'X-Dxos-Htx: TC' -H 'Content-Type: application/json' -d "$AUDIT_BODY" "$APP_GW/api/internal/app-core/db-app/audit/events")
[ "$CODE" != 201 ] && pass "POST /api/internal/app-core/db-app/audit/events straight on the gateway is not 201 (HTTP $CODE)" || fail "the app-core path answered 201 from outside"
# A traversal in the captured path must not reach core-app's route with db-app's secret (plain and double encoded).
for TRAVERSAL in '..%2f..%2fapp-core/core-app' '%252e%252e%252f%252e%252e%252fapp-core/core-app'; do
  CODE=$(app_curl -s -o /dev/null -w '%{http_code}' --path-as-is -K - -H 'X-Dxos-Htx: TC' -H 'Content-Type: application/json' -d "$AUDIT_BODY" \
    "$APP_GW/api/internal/apps/core/$TRAVERSAL/audit/events" <<<"header = \"X-Dxos-App-Gateway: $DB_SECRET\"")
  [ "$CODE" != 201 ] && pass "traversal $TRAVERSAL is not 201 (HTTP $CODE)" || fail "traversal $TRAVERSAL answered 201"
done
assert_eq "$(audit_rows app:core-app)" "$((BEFORE_CORE + 1))" "the traversal calls wrote no app:core-app row"
assert_eq "$(psql_app "select count(*) from audit.events where source like 'app:%'")" "$ROWS" "no audit row was written by the refused calls"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" t "audit chain still intact after the app events"
./dxos remove core-app --purge && pass "./dxos remove core-app --purge exits 0" || fail "./dxos remove core-app --purge"
assert_eq "$(audit_rows app:core-app)" "$((BEFORE_CORE + 1))" "remove --purge kept core-app's audit row (R2)"
./dxos remove db-app --purge && pass "./dxos remove db-app --purge exits 0" || fail "./dxos remove db-app --purge"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_db_app'")" 0 "--purge dropped schema app_db_app"
assert_eq "$(psql_app "select count(*) from pg_roles where rolname='app_db_app'")" 0 "--purge dropped role app_db_app"
[ ! -e "$DB_ENV" ] && pass "--purge deleted the db-app env file" || fail "db-app env file left after --purge"

echo "[n8n workflow]"
# The app's workflow is a webhook that calls the app's public route /hooks/ping, which counts the call in the app's own table.
# n8n is reached on the compose network like the gateway: through hasura's curl (n8n is part of make platform-up).
HOOK_URL="http://n8n:5678/webhook/app-workflow-app/ping"
hook_status() { app_curl -s -o /dev/null -w '%{http_code}' -X POST "$HOOK_URL"; }
hook_calls() { psql_app "select count(*) from app_workflow_app.hook_calls"; }
# wait_hook <code> <msg>: POST the webhook until it answers <code>, for up to 60 s (n8n applies a publish or an unpublish after about 15 s).
wait_hook() {
  local got _
  for _ in $(seq 1 60); do
    got="$(hook_status)"
    [ "$got" = "$1" ] && { pass "$2"; return 0; }
    sleep 1
  done
  fail "$2 (expected $1, got '$got')"
}
./dxos install platform/cli/tests/fixtures/workflow-app && pass "./dxos install workflow-app exits 0" || fail "./dxos install workflow-app"
assert_eq "$(ls "$RUNTIME/n8n/apps/workflow-app")" "ping.json" "the normalised workflow is staged under docker/runtime/n8n/apps/workflow-app"
wait_hook 200 "the webhook of workflow-app answers 200 after install"
for _ in $(seq 1 30); do [ "$(hook_calls)" -ge 1 ] && break; sleep 1; done
assert_eq "$(hook_calls)" 1 "the workflow called the app's public route once"
./dxos remove workflow-app && pass "./dxos remove workflow-app exits 0" || fail "./dxos remove workflow-app"
wait_hook 404 "the webhook answers 404 within 60 s after remove"
[ ! -e "$RUNTIME/n8n/apps/workflow-app" ] && pass "remove forgot the staged workflow" || fail "staged workflow left after remove"
./dxos install platform/cli/tests/fixtures/workflow-app && pass "./dxos install workflow-app again exits 0" || fail "reinstall workflow-app"
wait_hook 200 "reinstall brings the webhook back (200)"
./dxos remove workflow-app --purge && pass "./dxos remove workflow-app --purge exits 0" || fail "./dxos remove workflow-app --purge"
wait_hook 404 "the webhook answers 404 again after the last remove"

echo "[tea-tour]"
./dxos remove tea-tour --purge >/dev/null 2>&1 || true  # a fresh schema, whatever an earlier run or the browser story left
TEA_ENV="$RUNTIME/apps/tea-tour.env"
./dxos install miniapps/tea-tour && pass "./dxos install miniapps/tea-tour exits 0" || fail "./dxos install miniapps/tea-tour"
fresh_tokens
wait_http 200 "manager token -> 200 on /apps/tea-tour/" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/tea-tour/"
assert_app_http 401 "no token -> 401 on /apps/tea-tour/" -- "$APP_GW/apps/tea-tour/"
assert_http 404 "published port 9080 -> 404 on the public /apps/tea-tour/public/TC (R23)" -- "$GATEWAY/apps/tea-tour/public/TC"
# refused <token> <path> <who>: the gateway's role check (R3) answers before the app. The app refuses a wrong role
# too, but with its own page, which links /dxos-app.css; the gateway's answer must not be such a page.
refused() {
  local out code
  out="$(app_curl -s -w $'\n%{http_code}' -H "Authorization: Bearer $1" "$APP_GW$2")"; code="${out##*$'\n'}"
  case "$code" in 401|403) ;; *) fail "$3 token on $2 not refused: HTTP $code" ;; esac
  grep -q 'dxos-app.css' <<<"${out%$'\n'*}" && fail "$3 token on $2 got an app page (HTTP $code), not the gateway's refusal"
  pass "$3 token on $2 -> HTTP $code from the gateway, no app content"
}
refused "$TF" /apps/tea-tour/ smoke_farmer_tc
refused "$TF" /apps/tea-tour/tours smoke_farmer_tc
refused "$TM" /apps/tea-tour/guide smoke_manager_tc

TITLE="Tour smoke $$"
START="$(( $(date +%Y) + 1 ))-05-01T07:30"
HDRS=$(app_curl -s -D - -o /dev/null -H "Authorization: Bearer $TM" --data-urlencode "title=$TITLE" \
  --data-urlencode "starts_at=$START" --data-urlencode "meeting_point=Nhà văn hoá xóm Hồng Thái" \
  -d seats=5 -d price_vnd=250000 -d guide=hh_tc_1 "$APP_GW/apps/tea-tour/tours")
grep -q '^HTTP/[0-9.]* 303' <<<"$HDRS" && pass "manager creates a tour with guide hh_tc_1 -> 303" || fail "create tour not 303: $HDRS"
LOC=$(grep -i '^location:' <<<"$HDRS" | tr -d '\r' | cut -d' ' -f2)
TOUR="${LOC##*/}"
[[ "$LOC" =~ ^/apps/tea-tour/tours/[0-9a-f-]{36}$ ]] && pass "create redirects to the tour page ($LOC)" || fail "create Location wrong: '$LOC'"
grep -qF "$TITLE" <<<"$(app_curl -s "$APP_GW/apps/tea-tour/public/TC")" && pass "public page lists the tour without a token" \
  || fail "public page does not list $TITLE"
HDRS=$(app_curl -s -D - -o /dev/null --data-urlencode "guest_name=Nguyễn Thị Hoa" -d phone=0912345678 -d party_size=2 \
  "$APP_GW/apps/tea-tour/public/TC/tours/$TOUR/book")
LOC=$(grep -i '^location:' <<<"$HDRS" | tr -d '\r' | cut -d' ' -f2)
CODE=$(sed -n 's/.*[?&]code=\([A-Z0-9]*\).*/\1/p' <<<"$LOC")
[[ "$LOC" == /apps/tea-tour/public/TC/booking\?* && -n "$CODE" ]] && pass "guest books 2 seats without a token -> code $CODE" \
  || fail "booking Location wrong: '$LOC'"
assert_eq "$(psql_app "select party_size || ' ' || status from app_tea_tour.bookings where code = '$CODE'")" "2 PENDING" \
  "booking stored: 2 seats, PENDING"
grep -qF "$TITLE" <<<"$(app_curl -s -H "Authorization: Bearer $TF" "$APP_GW/apps/tea-tour/guide")" \
  && pass "guide farmer sees the tour on /apps/tea-tour/guide" || fail "smoke_farmer_tc /guide does not list $TITLE"
page_ok "$TM" /apps/tea-tour/bookings "tea-tour bookings list"
page_ok "$TM" "/apps/tea-tour/bookings?q=Ho%25&status=PENDING&page=999999" "tea-tour bookings list with wildcard search and a page far out"
csv_check "$TM" /apps/tea-tour/tours/$TOUR/guests/export.csv "tea-tour guest list CSV"
page_ok "$TM" /apps/tea-tour/tours/$TOUR/print "tea-tour group list print page"
refused "$TF" /apps/tea-tour/tours/$TOUR/guests/export.csv smoke_farmer_tc

./dxos remove tea-tour && pass "./dxos remove tea-tour exits 0" || fail "./dxos remove tea-tour"
wait_http 404 "removed tea-tour public route -> 404" -- "$APP_GW/apps/tea-tour/public/TC"
assert_eq "$(psql_app "select count(*) from app_tea_tour.bookings where code = '$CODE'")" 1 "remove without --purge keeps the bookings"
./dxos remove tea-tour --purge && pass "./dxos remove tea-tour --purge exits 0" || fail "./dxos remove tea-tour --purge"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_tea_tour'")" 0 "--purge dropped schema app_tea_tour"
assert_eq "$(psql_app "select count(*) from pg_roles where rolname='app_tea_tour'")" 0 "--purge dropped role app_tea_tour"
[ ! -e "$TEA_ENV" ] && pass "--purge deleted the tea-tour env file" || fail "tea-tour env file left after --purge"

echo "[platform-up with hello installed]"
CID=$(hello_container); [ -n "$CID" ] || fail "app-hello not running before platform-up"
PG_BEFORE=$($COMPOSE ps -q postgres)
make platform-up >/dev/null || fail "make platform-up with hello installed"
pass "make platform-up exits 0 with hello installed"
# Rebuilding unchanged images must not recreate a running core container (CI runs 43224292853, 43224322784: postgres
# was recreated under keycloak, whose next admin call got a 500).
assert_eq "$($COMPOSE ps -q postgres)" "$PG_BEFORE" "postgres container kept running through platform-up"
# Even a legitimate restart must not fail the next steps: wait for the admin API, the token endpoint and the gateway.
kc_ready
for _ in $(seq 1 30); do
  TM=$(user_token smoke_manager_tc 2>/dev/null) && [ -n "$TM" ] && [ "$TM" != null ] && break
  TM=""; sleep 2
done
[ -n "$TM" ] || fail "smoke_manager_tc token not available 60s after platform-up"
wait_http 200 "/apps/hello/ still 200 after platform-up" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
assert_eq "$(hello_container)" "$CID" "app-hello container kept running through platform-up"

echo "[remove hello]"
./dxos remove hello && pass "./dxos remove hello exits 0" || fail "./dxos remove hello"
wait_http 404 "removed app route -> 404" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
assert_eq "$(app_containers hello)" 0 "app-hello container removed"
assert_eq "$(psql_app "select count(*) from platform.installed_apps")" 0 "registry empty after remove"

echo "[gateway guard]"
# A hand-typed compose command (no DXOS_GATEWAY_FILE) recreates apisix on the base route file; install must refuse.
env -u DXOS_GATEWAY_FILE $COMPOSE up -d --no-deps apisix >/dev/null 2>&1 || fail "recreate apisix on the base route file"
ERR=$(./dxos install miniapps/hello 2>&1 >/dev/null) && fail "install succeeded while the gateway read the base route file" \
  || pass "./dxos install exits non-zero while the gateway reads the base route file"
grep -q 'make gateway-up' <<<"$ERR" && pass "the refusal names make gateway-up" || fail "the refusal does not name make gateway-up: $ERR"
assert_eq "$(psql_app "select count(*) from platform.installed_apps" | sed -n 1p)" 0 "registry still empty after the refusal"
make gateway-up >/dev/null 2>&1 && pass "make gateway-up exits 0" || fail "make gateway-up"
SRC=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/usr/local/apisix/conf/apisix.yaml"}}{{.Source}}{{end}}{{end}}' "$($COMPOSE ps -q apisix)")
case "$SRC" in */"$RUNTIME/gateway/apisix.yaml") pass "gateway mounts the runtime route file";; *) fail "gateway mount source is '$SRC'";; esac
wait_http 404 "gateway answers again" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
fresh_tokens
./dxos install miniapps/hello && pass "./dxos install exits 0 once the gateway is back" || fail "./dxos install after make gateway-up"
wait_http 200 "manager token -> 200 on /apps/hello/ after the guard" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
./dxos remove hello >/dev/null && pass "hello removed after the guard section" || fail "./dxos remove hello after the guard section"
assert_eq "$(psql_app "select count(*) from platform.installed_apps" | sed -n 1p)" 0 "registry empty after the guard section"

echo "[business apps]"
# The three business apps of the store: install, role routes through the gateway, one write each, purge.
# post_loc <token|""> <path> <curl data args...>: the Location of a 303, otherwise the status line.
post_loc() {
  local tok="$1" path="$2" hdrs auth=(); shift 2
  [ -z "$tok" ] || auth=(-H "Authorization: Bearer $tok")
  hdrs=$(app_curl -s -D - -o /dev/null ${auth[@]+"${auth[@]}"} "$@" "$APP_GW$path")
  if grep -q '^HTTP/[0-9.]* 303' <<<"$hdrs"; then grep -i '^location:' <<<"$hdrs" | tr -d '\r' | cut -d' ' -f2
  else head -n 1 <<<"$hdrs" | tr -d '\r'; fi
}
get_page() { app_curl -s -H "Authorization: Bearer $1" "$APP_GW$2"; }
purged() {  # <app id> <schema>
  ./dxos remove "$1" --purge && pass "./dxos remove $1 --purge exits 0" || fail "./dxos remove $1 --purge"
  assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='$2'")" 0 "--purge dropped schema $2"
  assert_eq "$(psql_app "select count(*) from pg_roles where rolname='$2'")" 0 "--purge dropped role $2"
}
DAY=$(TZ=Asia/Ho_Chi_Minh date +%F)
NOID=00000000-0000-0000-0000-000000000000

echo "[leaf-purchase]"
./dxos remove leaf-purchase --purge >/dev/null 2>&1 || true
./dxos install miniapps/leaf-purchase && pass "./dxos install miniapps/leaf-purchase exits 0" || fail "./dxos install miniapps/leaf-purchase"
fresh_tokens
LP=/apps/leaf-purchase
wait_http 200 "officer token -> 200 on $LP/" -- -H "Authorization: Bearer $TO" "$APP_GW$LP/"
assert_app_http 200 "manager token -> 200 on $LP/periods" -- -H "Authorization: Bearer $TM" "$APP_GW$LP/periods"
assert_app_http 200 "manager token -> 200 on $LP/prices" -- -H "Authorization: Bearer $TM" "$APP_GW$LP/prices"
assert_app_http 200 "farmer token -> 200 on $LP/mine" -- -H "Authorization: Bearer $TF" "$APP_GW$LP/mine"
assert_app_http 401 "no token -> 401 on $LP/" -- "$APP_GW$LP/"
assert_http 404 "published port 9080 -> 404 on $LP/ (R23)" -- -H "Authorization: Bearer $TM" "$GATEWAY$LP/"
refused "$TF" $LP/ smoke_farmer_tc
refused "$TF" $LP/tickets/$NOID/edit smoke_farmer_tc  # /tickets/* falls under the "/" prefix rule
refused "$TO" $LP/prices smoke_officer_tc
refused "$TO" $LP/periods smoke_officer_tc
refused "$TO" $LP/periods/$NOID smoke_officer_tc  # /periods/* falls under the /periods prefix rule
refused "$TM" $LP/mine smoke_manager_tc
assert_app_http 404 "officer on an unknown ticket reaches the app: 404, not the gateway's refusal" -- \
  -H "Authorization: Bearer $TO" "$APP_GW$LP/tickets/$NOID/edit"
assert_app_http 404 "manager on an unknown period reaches the app: 404" -- -H "Authorization: Bearer $TM" "$APP_GW$LP/periods/$NOID"

# The household lists come from Hasura with the caller's own token and role.
grep -q '<option value="hh_tc_1"' <<<"$(get_page "$TO" $LP/)" && pass "officer's household list (Hasura, role officer) offers hh_tc_1" \
  || fail "officer page does not offer hh_tc_1"
grep -q '<option value="hh_lb_' <<<"$(get_page "$TO" $LP/)" && fail "officer page offers an LB household" || pass "officer page offers no household of another HTX"
grep -q '<option value="hh_tc_1"' <<<"$(get_page "$TM" $LP/)" && pass "manager's household list (Hasura, role manager) offers hh_tc_1" \
  || fail "manager page does not offer hh_tc_1"
grep -q 'app-header-subtitle">Hộ ' <<<"$(get_page "$TF" $LP/mine)" && pass "farmer's /mine names the farmer's own household (Hasura, role farmer)" \
  || fail "farmer /mine shows no household"

LOC=$(post_loc "$TM" $LP/prices --data-urlencode "name=Búp tươi loại 1" -d price_vnd=9000)
assert_eq "$LOC" "$LP/prices?notice=price" "manager adds a grade -> 303"
GRADE=$(psql_app "select id from app_leaf_purchase.grades where name = 'Búp tươi loại 1'")
LOC=$(post_loc "$TO" $LP/tickets -d household=hh_tc_1 -d "weighed_on=$DAY" -d "grade=$GRADE" --data-urlencode "kg=12,5")
assert_eq "$LOC" "$LP/?day=$DAY&notice=saved" "officer writes a ticket for hh_tc_1 -> 303"
assert_eq "$(psql_app "select kg || ' ' || amount_vnd from app_leaf_purchase.tickets where household_id = 'hh_tc_1'")" "12.5 112500" \
  "ticket stored: 12.5 kg at 9000 = 112500"
LOC=$(post_loc "$TM" $LP/periods -d "date_from=$DAY" -d "date_to=$DAY")
[[ "$LOC" =~ ^$LP/periods/[0-9a-f-]{36}$ ]] && pass "manager closes a period -> 303 ($LOC)" || fail "close period Location wrong: '$LOC'"
PERIOD="${LOC##*/}"
assert_eq "$(psql_app "select household_id || ' ' || total_vnd from app_leaf_purchase.payouts where period_id = '$PERIOD'")" "hh_tc_1 112500" \
  "the period holds one payout: hh_tc_1 112500"
PAYOUT=$(psql_app "select id from app_leaf_purchase.payouts where period_id = '$PERIOD'")
page_ok "$TM" $LP/overview "leaf-purchase overview"
page_ok "$TO" "$LP/tickets?q=Household%25&page=0" "leaf-purchase ticket list (officer, wildcard search, page 0)"
csv_check "$TM" "$LP/tickets/export.csv?from=$DAY&to=$DAY" "leaf-purchase ticket CSV"
TICKET=$(psql_app "select id from app_leaf_purchase.tickets where household_id = 'hh_tc_1'" | sed -n 1p)
page_ok "$TO" $LP/tickets/$TICKET/print "leaf-purchase weighing slip print page"
csv_check "$TM" $LP/periods/$PERIOD/export.csv "leaf-purchase payout CSV"
page_ok "$TM" $LP/periods/$PERIOD/print "leaf-purchase payout sheet print page"
refused "$TF" $LP/tickets/export.csv smoke_farmer_tc
grep -q 'Chưa trả' <<<"$(get_page "$TF" $LP/mine)" && pass "farmer sees the payout as unpaid" || fail "farmer /mine shows no unpaid payout"
LOC=$(post_loc "$TM" $LP/periods/$PERIOD/payouts/$PAYOUT/paid -X POST)
[[ "$LOC" == $LP/periods/$PERIOD* ]] && pass "manager marks the payout paid -> 303" || fail "mark paid Location wrong: '$LOC'"
grep -q 'Đã trả' <<<"$(get_page "$TF" $LP/mine)" && pass "farmer sees the payout as paid" || fail "farmer /mine does not show Đã trả"
./dxos remove leaf-purchase >/dev/null && pass "./dxos remove leaf-purchase exits 0"
assert_eq "$(psql_app "select count(*) from app_leaf_purchase.tickets")" 1 "remove without --purge keeps the ticket"
purged leaf-purchase app_leaf_purchase
wait_http 404 "removed leaf-purchase route -> 404" -- -H "Authorization: Bearer $TO" "$APP_GW$LP/"

echo "[tea-shop]"
./dxos remove tea-shop --purge >/dev/null 2>&1 || true
./dxos install miniapps/tea-shop && pass "./dxos install miniapps/tea-shop exits 0" || fail "./dxos install miniapps/tea-shop"
fresh_tokens
TS=/apps/tea-shop
wait_http 200 "manager token -> 200 on $TS/" -- -H "Authorization: Bearer $TM" "$APP_GW$TS/"
assert_app_http 401 "no token -> 401 on $TS/" -- "$APP_GW$TS/"
assert_app_http 200 "no token -> 200 on the public $TS/public/TC" -- "$APP_GW$TS/public/TC"
assert_http 404 "published port 9080 -> 404 on the public $TS/public/TC (R23)" -- "$GATEWAY$TS/public/TC"
assert_http 404 "published port 9080 -> 404 on $TS/ (R23)" -- -H "Authorization: Bearer $TM" "$GATEWAY$TS/"
refused "$TF" $TS/ smoke_farmer_tc
refused "$TO" $TS/ smoke_officer_tc
LOC=$(post_loc "$TM" $TS/products --data-urlencode "name=Chè Shan Tuyết" --data-urlencode "pack=Gói 200g" -d price_vnd=95000 -d stock=10 -d active=on)
assert_eq "$LOC" "$TS/" "manager adds a product -> 303"
PRODUCT=$(psql_app "select id from app_tea_shop.products where htx_code = 'TC' and name = 'Chè Shan Tuyết'")
grep -q 'Chè Shan Tuyết' <<<"$(app_curl -s "$APP_GW$TS/public/TC")" && pass "public page lists the product without a token" || fail "public page does not list the product"
grep -q 'Chè Shan Tuyết' <<<"$(app_curl -s "$APP_GW$TS/public/LB")" && fail "the product of TC shows on the LB public page" || pass "LB's public page does not show TC's product"
LOC=$(post_loc "" $TS/public/TC/order -d "product_id=$PRODUCT" -d quantity=2 --data-urlencode "customer_name=Nguyễn Thị Hoa" -d phone=0912345678 \
  --data-urlencode "address=Xóm Hồng Thái")
CODE=$(sed -n 's/.*[?&]code=\([A-Z0-9]*\).*/\1/p' <<<"$LOC")
[[ "$LOC" == $TS/public/TC/order\?* && -n "$CODE" ]] && pass "guest orders 2 packs without a token -> code $CODE" || fail "order Location wrong: '$LOC'"
assert_eq "$(psql_app "select o.status || ' ' || p.stock from app_tea_shop.orders o, app_tea_shop.products p where o.code = '$CODE' and p.id = '$PRODUCT'")" "NEW 8" \
  "order stored NEW and stock 10 -> 8"
OID=$(psql_app "select id from app_tea_shop.orders where code = '$CODE'")
LOC=$(post_loc "$TM" $TS/orders/$OID/advance -X POST)
[[ "$LOC" == $TS/orders/$OID* ]] && pass "manager confirms the order -> 303" || fail "advance Location wrong: '$LOC'"
assert_eq "$(psql_app "select status from app_tea_shop.orders where id = '$OID'")" CONFIRMED "order is CONFIRMED"
page_ok "$TM" "$TS/orders?status=CONFIRMED&q=Nguy%25" "tea-shop order list (status filter, wildcard search)"
page_ok "$TM" $TS/products "tea-shop product list"
csv_check "$TM" "$TS/orders/export.csv?status=CONFIRMED" "tea-shop order CSV"
page_ok "$TM" $TS/orders/$OID/print "tea-shop delivery note print page"
refused "$TF" $TS/orders/export.csv smoke_farmer_tc
grep -q 'Nguyễn Thị Hoa' <<<"$(app_curl -s "$APP_GW$TS/public/TC/order?code=$CODE&phone=0912345678")" \
  && pass "lookup with code and phone shows the order" || fail "lookup with code and phone shows nothing"
assert_app_http 404 "lookup with the wrong phone -> 404" -- "$APP_GW$TS/public/TC/order?code=$CODE&phone=0987654321"
./dxos remove tea-shop >/dev/null && pass "./dxos remove tea-shop exits 0"
assert_eq "$(psql_app "select count(*) from app_tea_shop.orders where code = '$CODE'")" 1 "remove without --purge keeps the order"
purged tea-shop app_tea_shop

echo "[farm-supply]"
./dxos remove farm-supply --purge >/dev/null 2>&1 || true
./dxos install miniapps/farm-supply && pass "./dxos install miniapps/farm-supply exits 0" || fail "./dxos install miniapps/farm-supply"
fresh_tokens
FS=/apps/farm-supply
wait_http 200 "manager token -> 200 on $FS/" -- -H "Authorization: Bearer $TM" "$APP_GW$FS/"
assert_app_http 200 "farmer token -> 200 on $FS/mine" -- -H "Authorization: Bearer $TF" "$APP_GW$FS/mine"
assert_app_http 401 "no token -> 401 on $FS/" -- "$APP_GW$FS/"
assert_http 404 "published port 9080 -> 404 on $FS/ (R23)" -- -H "Authorization: Bearer $TM" "$GATEWAY$FS/"
refused "$TF" $FS/ smoke_farmer_tc
refused "$TF" $FS/rounds/$NOID smoke_farmer_tc
refused "$TM" $FS/mine smoke_manager_tc
refused "$TO" $FS/ smoke_officer_tc
grep -q 'Nông hộ: ' <<<"$(get_page "$TF" $FS/mine)" && pass "farmer's /mine names the farmer's own household (Hasura, role farmer)" \
  || fail "farmer /mine shows no household"
LOC=$(post_loc "$TM" $FS/rounds --data-urlencode "title=Phân bón vụ xuân" -d "deadline=$(( $(date +%Y) + 1 ))-03-01T17:00")
[[ "$LOC" =~ ^$FS/rounds/[0-9a-f-]{36}$ ]] && pass "manager opens a round -> 303 ($LOC)" || fail "open round Location wrong: '$LOC'"
ROUND="${LOC##*/}"
LOC=$(post_loc "$TM" $FS/rounds/$ROUND/items --data-urlencode "name=Phân NPK" --data-urlencode "unit=bao 50kg" -d price_vnd=450000)
assert_eq "$LOC" "$FS/rounds/$ROUND?notice=saved" "manager adds the first item -> 303"
LOC=$(post_loc "$TM" $FS/rounds/$ROUND/items --data-urlencode "name=Thuốc trừ sâu sinh học" --data-urlencode "unit=chai" -d price_vnd=85000)
assert_eq "$LOC" "$FS/rounds/$ROUND?notice=saved" "manager adds the second item -> 303"
[[ "$(post_loc "$TM" $FS/rounds/$ROUND/items -d name= -d unit=bao -d price_vnd=1)" == HTTP/*\ 400* ]] && pass "an item without a name -> 400" \
  || fail "an item without a name was not refused with 400"
ITEM1=$(psql_app "select id from app_farm_supply.items where name = 'Phân NPK'")
ITEM2=$(psql_app "select id from app_farm_supply.items where name = 'Thuốc trừ sâu sinh học'")
LOC=$(post_loc "$TF" $FS/mine/rounds/$ROUND -d "q_$ITEM1=2" --data-urlencode "q_$ITEM2=1,5")
assert_eq "$LOC" "$FS/mine?notice=saved" "farmer registers 2 bao and 1,5 chai -> 303"
assert_eq "$(psql_app "select household_id || ' ' || count(*) from app_farm_supply.requests group by household_id")" "hh_tc_1 2" "two requests stored for hh_tc_1"
page_ok "$TM" "$FS/?status=open&page=999999" "farm-supply round list (status filter, a page far out)"
csv_check "$TM" $FS/rounds/$ROUND/items/export.csv "farm-supply item CSV"
csv_check "$TM" $FS/rounds/$ROUND/households/export.csv "farm-supply household CSV"
page_ok "$TM" $FS/rounds/$ROUND/print "farm-supply delivery sheet print page"
refused "$TF" $FS/rounds/$ROUND/items/export.csv smoke_farmer_tc
LOC=$(post_loc "$TM" $FS/rounds/$ROUND/close -X POST)
assert_eq "$LOC" "$FS/rounds/$ROUND" "manager closes the round -> 303"
LOC=$(post_loc "$TF" $FS/mine/rounds/$ROUND -d "q_$ITEM1=9")
[ "$LOC" != "$FS/mine?notice=saved" ] && pass "farmer cannot register after the close ($LOC)" || fail "a registration was accepted after the close"
LOC=$(post_loc "$TM" $FS/rounds/$ROUND/settlements/hh_tc_1/delivered -X POST)
assert_eq "$LOC" "$FS/rounds/$ROUND?notice=marked" "manager marks hh_tc_1 delivered -> 303"
assert_eq "$(psql_app "select (delivered_at is not null) || ' ' || (paid_at is not null) from app_farm_supply.settlements where household_id = 'hh_tc_1'")" "true false" \
  "settlement: delivered, not yet paid"
grep -q 'Đã giao' <<<"$(get_page "$TM" $FS/rounds/$ROUND)" && pass "round page shows Đã giao" || fail "round page does not show Đã giao"
./dxos remove farm-supply >/dev/null && pass "./dxos remove farm-supply exits 0"
assert_eq "$(psql_app "select count(*) from app_farm_supply.rounds")" 1 "remove without --purge keeps the round"
purged farm-supply app_farm_supply

echo "[custom-books]"
./dxos remove custom-books --purge >/dev/null 2>&1 || true
./dxos install miniapps/custom-books && pass "./dxos install miniapps/custom-books exits 0" || fail "./dxos install miniapps/custom-books"
fresh_tokens
CB=/apps/custom-books
wait_http 200 "manager token -> 200 on $CB/" -- -H "Authorization: Bearer $TM" "$APP_GW$CB/"
assert_app_http 200 "farmer token -> 200 on $CB/" -- -H "Authorization: Bearer $TF" "$APP_GW$CB/"
assert_app_http 401 "no token -> 401 on $CB/" -- "$APP_GW$CB/"
assert_http 404 "published port 9080 -> 404 on $CB/ (R23)" -- -H "Authorization: Bearer $TM" "$GATEWAY$CB/"
refused "$TF" $CB/books smoke_farmer_tc
refused "$TO" $CB/books/new smoke_officer_tc
assert_eq "$(get_page "$TM" $CB/feed | jq -c '{n: (.entries | length), create: .create.path}')" '{"n":0,"create":"/books/new"}' "feed of an empty HTX: no entries, the manager gets the create link"
assert_eq "$(get_page "$TF" $CB/feed | jq -c 'has("create")')" false "feed: a farmer gets no create link"
page_ok "$TM" $CB/books/new "template chooser"
# A book from the handover template (the manager then opens it to the farmer with approval on) and one from the cashbook template (farmer: none).
LOC=$(post_loc "$TM" $CB/books -d template=handover)
[[ "$LOC" =~ ^$CB/books/[0-9a-f-]{36}/design$ ]] && pass "manager creates a book from the handover template -> 303 ($LOC)" || fail "create book Location wrong: '$LOC'"
BOOK=$(sed -E 's#.*/books/([0-9a-f-]{36})/design#\1#' <<<"$LOC")
# The handover template gives the farmer no access; the manager saves the design with farmer: own and approval on, as the designer form does.
DESIGN=(--data-urlencode "name=Sổ giao nhận vật tư" -d description= -d icon=truck -d officer_access=all -d farmer_access=own -d approval=on)
for row in "1|f1|Ngày|date||on|on|" "2|f2|Nông hộ|household||on|on|" "3|f3|Vật tư|text||on|on|" "4|f4|Số lượng|number||on|on|on" \
           "5|f5|Giao hay nhận lại|choice|Giao; Nhận lại|on|on|" "6|f6|Ghi chú|long_text||||"; do
  IFS='|' read -r n key label type options required in_list summary <<<"$row"
  DESIGN+=(-d "key_$n=$key" --data-urlencode "label_$n=$label" -d "type_$n=$type" --data-urlencode "options_$n=$options" -d "unit_$n=" -d "order_$n=$((n * 10))")
  [ -z "$required" ] || DESIGN+=(-d "required_$n=on")
  [ -z "$in_list" ] || DESIGN+=(-d "in_list_$n=on")
  [ -z "$summary" ] || DESIGN+=(-d "summary_$n=on")
done
assert_eq "$(post_loc "$TM" $CB/books/$BOOK/design "${DESIGN[@]}")" "$CB/books/$BOOK/design?notice=saved" "manager saves the design: farmer own, approval on -> 303"
assert_eq "$(get_page "$TM" $CB/feed | jq '.entries | length')" 0 "a draft book is not in the feed"
LOC=$(post_loc "$TM" $CB/books/$BOOK/publish -X POST)
assert_eq "$LOC" "$CB/b/$BOOK" "manager publishes the book -> 303"
LOC=$(post_loc "$TM" $CB/books -d template=cashbook)
CASH=$(sed -E 's#.*/books/([0-9a-f-]{36})/design#\1#' <<<"$LOC")
assert_eq "$(post_loc "$TM" $CB/books/$CASH/publish -X POST)" "$CB/b/$CASH" "manager publishes the cashbook (farmer: none)"
fresh_tokens
FEED_O=$(get_page "$TO" $CB/feed); FEED_F=$(get_page "$TF" $CB/feed)
assert_eq "$(jq -r --arg p "/b/$BOOK" '[.entries[] | select(.path == $p)] | length' <<<"$FEED_O")" 1 "feed: the officer lists the handover book"
assert_eq "$(jq -r --arg p "/b/$CASH" '[.entries[] | select(.path == $p)] | length' <<<"$FEED_O")" 1 "feed: the officer lists the cashbook (level own)"
assert_eq "$(jq -r --arg p "/b/$BOOK" '[.entries[] | select(.path == $p)] | length' <<<"$FEED_F")" 1 "feed: the farmer lists the handover book"
assert_eq "$(jq -r --arg p "/b/$CASH" '[.entries[] | select(.path == $p)] | length' <<<"$FEED_F")" 0 "feed: a role at level none does not list the cashbook"
assert_eq "$(jq -r '.entries[0] | [.label, .icon] | join("|")' <<<"$FEED_F")" "Sổ giao nhận vật tư|truck" "feed entry carries the book's name and icon"
assert_eq "$(jq -c 'has("create")' <<<"$FEED_F")" false "feed: no create link for the farmer"
assert_app_http 403 "farmer token on the cashbook (level none) -> 403 from the app" -- -H "Authorization: Bearer $TF" "$APP_GW$CB/b/$CASH"
# Rows: the farmer's own household, the officer's row for the same household.
MARK_F=12.5; MARK_O=77.7
LOC=$(post_loc "$TF" $CB/b/$BOOK/records -d "f1=$DAY" -d f2=hh_tc_1 --data-urlencode "f3=Phân hữu cơ" -d "f4=$MARK_F" --data-urlencode "f5=Giao")
assert_eq "$LOC" "$CB/b/$BOOK?notice=saved" "farmer adds a row -> 303"
LOC=$(post_loc "$TO" $CB/b/$BOOK/records -d "f1=$DAY" -d f2=hh_tc_1 --data-urlencode "f3=Phân NPK" -d "f4=$MARK_O" --data-urlencode "f5=Nhận lại")
assert_eq "$LOC" "$CB/b/$BOOK?notice=saved" "officer adds a row -> 303"
assert_eq "$(psql_app "select string_agg(status, ',' order by status) from app_custom_books.records where book_id = '$BOOK'")" "PENDING,PENDING" "both rows wait for approval"
OFFICER_ROW=$(psql_app "select id from app_custom_books.records where book_id = '$BOOK' and (data->>'f4')::numeric = $MARK_O" | sed -n 1p)
FARM_ROW=$(psql_app "select id from app_custom_books.records where book_id = '$BOOK' and (data->>'f4')::numeric = $MARK_F" | sed -n 1p)
LIST_F=$(get_page "$TF" $CB/b/$BOOK)
grep -q "12,5" <<<"$LIST_F" && pass "farmer's list shows the farmer's own row" || fail "farmer's list lacks their own row"
grep -q "77,7" <<<"$LIST_F" && fail "farmer (level own) sees the officer's row in the list" || pass "farmer (level own) does not see the officer's row in the list"
assert_app_http 404 "farmer opening the officer's row by its URL -> 404" -- -H "Authorization: Bearer $TF" "$APP_GW$CB/b/$BOOK/r/$OFFICER_ROW/edit"
grep -q "77,7\|77.7" <<<"$(get_page "$TF" $CB/b/$BOOK/export.csv)" && fail "farmer's CSV holds the officer's row" || pass "farmer's CSV holds only their own rows"
grep -q "77,7" <<<"$(get_page "$TF" $CB/b/$BOOK/print)" && fail "farmer's print page holds the officer's row" || pass "farmer's print page holds only their own rows"
grep -q "77,7" <<<"$(get_page "$TF" $CB/b/$BOOK/summary)" && fail "farmer's summary counts the officer's row" || pass "farmer's summary counts only their own rows"
grep -q "12,5" <<<"$(get_page "$TM" $CB/b/$BOOK/summary)" && fail "summary counts a row that is not approved" || pass "summary does not count pending rows"
[[ "$(post_loc "$TF" $CB/b/$BOOK/r/$FARM_ROW/approve -X POST)" == HTTP/*\ 403* ]] && pass "farmer cannot approve a row (403)" || fail "farmer approve was not refused with 403"
LOC=$(post_loc "$TM" $CB/b/$BOOK/r/$FARM_ROW/reject --data-urlencode "reason=Thiếu ghi chú lô chè")
[[ "$LOC" == $CB/b/$BOOK* ]] && pass "manager rejects the farmer's row with a reason ($LOC)" || fail "reject Location wrong: '$LOC'"
assert_eq "$(psql_app "select status from app_custom_books.records where id = '$FARM_ROW'")" REJECTED "the row is REJECTED"
LOC=$(post_loc "$TF" $CB/b/$BOOK/r/$FARM_ROW/edit -d "f1=$DAY" -d f2=hh_tc_1 --data-urlencode "f3=Phân hữu cơ" -d "f4=$MARK_F" --data-urlencode "f5=Giao")
[[ "$LOC" == $CB/b/$BOOK* ]] && pass "farmer edits the rejected row ($LOC)" || fail "edit Location wrong: '$LOC'"
assert_eq "$(psql_app "select status from app_custom_books.records where id = '$FARM_ROW'")" PENDING "an edited row is PENDING again"
LOC=$(post_loc "$TM" $CB/b/$BOOK/r/$FARM_ROW/approve -X POST)
[[ "$LOC" == $CB/b/$BOOK* ]] && pass "manager approves the farmer's row ($LOC)" || fail "approve Location wrong: '$LOC'"
assert_eq "$(psql_app "select status from app_custom_books.records where id = '$FARM_ROW'")" APPROVED "the row is APPROVED"
grep -q "12,5" <<<"$(get_page "$TM" $CB/b/$BOOK/summary)" && pass "summary counts the row after approval" || fail "summary lacks the approved row"
LOC=$(post_loc "$TF" $CB/b/$BOOK/r/$FARM_ROW/edit -d "f1=$DAY" -d f2=hh_tc_1 --data-urlencode "f3=Phân NPK" -d "f4=99" --data-urlencode "f5=Giao")
[[ "$LOC" == $CB/b/$BOOK?notice=saved ]] && fail "an approved row was edited by its author" || pass "an approved row is locked for its author ($LOC)"
csv_check "$TM" $CB/b/$BOOK/export.csv "custom-books CSV"
grep -q "77,7\|77.7" <<<"$(get_page "$TM" $CB/b/$BOOK/export.csv)" && pass "manager's CSV holds every row" || fail "manager's CSV lacks the officer's row"
page_ok "$TM" $CB/b/$BOOK/print "custom-books print page"
page_ok "$TM" $CB/b/$BOOK/summary "custom-books summary"
# Archive: the entry leaves the feed; publish again: it returns.
assert_eq "$(post_loc "$TM" $CB/books/$BOOK/archive -X POST)" "$CB/books" "manager archives the book -> 303"
assert_eq "$(get_page "$TO" $CB/feed | jq -r --arg p "/b/$BOOK" '[.entries[] | select(.path == $p)] | length')" 0 "an archived book leaves the feed"
assert_eq "$(post_loc "$TM" $CB/books/$BOOK/publish -X POST)" "$CB/b/$BOOK" "manager publishes the archived book again"
assert_eq "$(get_page "$TO" $CB/feed | jq -r --arg p "/b/$BOOK" '[.entries[] | select(.path == $p)] | length')" 1 "the book is back in the feed"
[[ "$(post_loc "$TM" $CB/books/$BOOK/delete -X POST)" == HTTP/*\ 409* ]] && pass "a book with rows cannot be deleted (409)" || fail "delete of a book with rows was not refused with 409"
./dxos remove custom-books >/dev/null && pass "./dxos remove custom-books exits 0"
assert_eq "$(psql_app "select count(*) from app_custom_books.records")" 2 "remove without --purge keeps the rows"
purged custom-books app_custom_books

echo "[ocop-dossier]"
OCOP_SMOKE_STARTED=1
./dxos install miniapps/ocop-dossier || fail "./dxos install miniapps/ocop-dossier"
pass "./dxos install miniapps/ocop-dossier exits 0"
fresh_tokens
OCOP=/apps/ocop-dossier
wait_http 200 "manager token -> 200 on $OCOP/" -- -H "Authorization: Bearer $TM" "$APP_GW$OCOP/"
page_ok "$TO" "$OCOP/" "officer OCOP home"
assert_app_http 401 "no token -> 401 on $OCOP/" -- "$APP_GW$OCOP/"
OCOP_HOME=$(get_page "$TM" "$OCOP/")
grep -q 'Hồ sơ OCOP' <<<"$OCOP_HOME" || fail "OCOP home is missing the dossier heading"
pass "OCOP home renders the dossier heading"
OCOP_COMPOSE="$RUNTIME/apps/ocop-dossier.compose.yml"
OCOP_LANGS=$($COMPOSE -f "$OCOP_COMPOSE" exec -T app-ocop-dossier tesseract --list-langs)
grep -qx vie <<<"$OCOP_LANGS" || fail "OCOP container lacks Tesseract vie"
pass "OCOP container has Vietnamese OCR data"
for tool in pdftotext pdftoppm; do
  $COMPOSE -f "$OCOP_COMPOSE" exec -T app-ocop-dossier "$tool" -v >/dev/null 2>&1 || fail "OCOP container lacks $tool"
done
pass "OCOP container has Poppler PDF tools"
purged ocop-dossier app_ocop_dossier
OCOP_SMOKE_STARTED=0
wait_http 404 "removed OCOP route -> 404" -- -H "Authorization: Bearer $TM" "$APP_GW$OCOP/"

echo "[htx-dashboard]"
# Read-only app without a database: the checks are the gateway's roles, every tab against the real core (Hasura names, variable
# types and permissions that the app's stubbed tests cannot prove) and the figures of the readings seeded below.
ensure_user smoke_manager_lb manager LB
./dxos remove htx-dashboard >/dev/null 2>&1 || true
HD=/apps/htx-dashboard
BLOCK_ERROR='Chưa lấy được dữ liệu'
# 3 parcels x 5 sensors x 10 days for TC, one LB reading; the newest soil moisture of TC-A1 is 47.3 and TC-B2's rainfall is silent.
seed_readings() { $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q <platform/tests/fixtures/htx-dashboard-readings.sql >/dev/null; }
seed_readings && pass "sensor readings seeded for TC-A1, TC-B1, TC-B2 and LB-A1" || fail "seed sensor readings"
assert_eq "$(psql_app "select count(*) from telemetry.sensor_readings where htx_code='TC' and parcel_code in ('TC-A1','TC-B1','TC-B2')")" 596 "seeded 596 readings (3 parcels x 5 sensors x 40, minus 4 of the silent sensor)"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_htx_dashboard'")" 0 "the app has no schema before the install"
./dxos install miniapps/htx-dashboard && pass "./dxos install miniapps/htx-dashboard exits 0" || fail "./dxos install miniapps/htx-dashboard"
fresh_tokens
wait_http 200 "manager token -> 200 on $HD/" -- -H "Authorization: Bearer $TM" "$APP_GW$HD/"
assert_app_http 401 "no token -> 401 on $HD/" -- "$APP_GW$HD/"
assert_http 404 "published port 9080 -> 404 on $HD/ (R23)" -- -H "Authorization: Bearer $TM" "$GATEWAY$HD/"
refused "$TO" $HD/ smoke_officer_tc
refused "$TF" $HD/ smoke_farmer_tc
refused "$TO" $HD/data smoke_officer_tc
refused "$TF" $HD/parcels/TC-A1 smoke_farmer_tc

# dash_get <path> <label>: 200 for the TC manager and no block-error text, the page in $DASH_BODY. A wrong root field, variable type or
# column in a query makes the app show that text in place of the block, with the status still 200.
DASH_BODY=""
dash_get() {
  local out code
  out="$(app_curl -s -w $'\n%{http_code}' -H "Authorization: Bearer $TM" "$APP_GW$HD$1")"; code="${out##*$'\n'}"; DASH_BODY="${out%$'\n'*}"
  assert_eq "$code" 200 "$2 -> 200"
  if grep -qF "$BLOCK_ERROR" <<<"$DASH_BODY"; then fail "$2 shows the block-error text '$BLOCK_ERROR'"; else pass "$2 shows no block-error text"; fi
}
dash_has() { grep -qF -- "$1" <<<"$DASH_BODY" && pass "$2" || fail "$2 (no '$1' in the page)"; }
dash_get / "overview"
dash_has "HTX TC" "overview names the cooperative"
dash_has 'data-attention="sensor"' "overview lists the silent sensor among the things to watch"
dash_has "Giá thị trường mới nhất" "overview has the market block"
dash_get /production "production tab"
dash_get /parcels "parcels tab"
for code in TC-A1 TC-B1 TC-B2; do dash_get "/parcels?q=$code" "parcels tab filtered on $code"; dash_has ">$code<" "parcels tab lists the seeded parcel $code"; done
dash_get "/parcels?q=TC-A1" "parcels tab filtered on TC-A1"
dash_has "47,3" "parcels tab shows the newest seeded soil moisture 47,3"
dash_get /parcels "parcels tab"
if grep -qF 'LB-A1' <<<"$DASH_BODY"; then fail "parcels tab lists the LB parcel to the TC manager"; else pass "parcels tab lists no parcel of LB"; fi
dash_get /health "health tab"
dash_get /lots "lots tab"
dash_get /data "data tab"
dash_has "TC-B2" "data tab lists the silent sensor's parcel"
dash_has "Lượng mưa" "data tab names the silent sensor"
HOT=$(psql_app "select count(*) from telemetry.sensor_readings where htx_code='TC' and (ts at time zone 'Asia/Ho_Chi_Minh')::date >= (now() at time zone 'Asia/Ho_Chi_Minh')::date - 29" | sed -E ':a;s/([0-9])([0-9]{3})($|\.)/\1.\2\3/;ta')
dash_has ">$HOT<" "data tab counts the hot readings of the last 30 days: $HOT"
dash_get /parcels/TC-A1 "parcel page of TC-A1"
dash_has "47,3" "parcel page shows the newest soil moisture 47,3"
dash_has "Độ ẩm đất" "parcel page names the sensor"
assert_eq "$(grep -o 'class="line-chart"' <<<"$DASH_BODY" | wc -l | tr -d ' ')" 5 "parcel page draws one chart for each of the 5 sensors"
dash_get /parcels/TC-B2 "parcel page of TC-B2 (silent rainfall)"
dash_has "Không gửi số đo quá 6 giờ" "parcel page flags the silent sensor"
# The parcel of another cooperative is filtered out by Hasura: the app answers not-found, as for a code that does not exist.
OUT="$(app_curl -s -w $'\n%{http_code}' -H "Authorization: Bearer $TM" "$APP_GW$HD/parcels/LB-A1")"
assert_eq "${OUT##*$'\n'}" 404 "a parcel of another HTX -> 404 for the TC manager"
grep -qF 'Không tìm thấy thửa LB-A1' <<<"${OUT%$'\n'*}" && pass "...with the not-found page" || fail "the LB parcel page is not the not-found page"
grep -qF '47' <<<"${OUT%$'\n'*}" && fail "the not-found page leaks a figure" || pass "the not-found page carries no reading"
assert_app_http 404 "a code that is not a parcel code -> 404" -- -H "Authorization: Bearer $TM" "$APP_GW$HD/parcels/x.y"
for tab in production parcels health lots data; do
  csv_check "$TM" "$HD/$tab/export.csv" "$tab CSV"
  page_ok "$TM" "$HD/$tab/print" "$tab print page"
done
assert_eq "$(app_curl -s -H "Authorization: Bearer $TM" "$APP_GW$HD/parcels/print" | grep -cF "$BLOCK_ERROR")" 0 "the print page shows no block-error text"
fresh_tokens
TL=$(user_token smoke_manager_lb); [ -n "$TL" ] && [ "$TL" != null ] || fail "smoke_manager_lb token empty"
# The same view, asked from Hasura as the platform tests ask it: only the caller's cooperative, and not for a farmer.
hasura() { # <token> <role> <query>
  app_curl -s -X POST "$APP_GW/api/data/graphql" -H "Authorization: Bearer $1" -H "x-hasura-role: $2" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg q "$3" '{query:$q}')"
}
VQ='{telemetry_sensor_daily(where:{parcel_code:{_in:["TC-A1","LB-A1"]}}){htx_code parcel_code}}'
assert_eq "$(hasura "$TM" manager "$VQ" | jq -r '[.data.telemetry_sensor_daily[].htx_code] | unique | join(",")')" TC "manager TC reads daily rows of TC and none of LB"
assert_eq "$(hasura "$TL" manager "$VQ" | jq -r '[.data.telemetry_sensor_daily[].htx_code] | unique | join(",")')" LB "manager LB reads only the daily row of LB"
assert_eq "$(hasura "$TO" officer "$VQ" | jq -r '[.data.telemetry_sensor_daily[].htx_code] | unique | join(",")')" TC "officer TC reads the daily rows of its own cooperative"
hasura "$TF" farmer "$VQ" | jq -e 'has("errors")' >/dev/null && pass "farmer gets an error on telemetry_sensor_daily" || fail "farmer can query telemetry_sensor_daily"

# Time of each tab on the seeded data, printed (not asserted): the first request after the install and the second.
for tab in "" production parcels health lots data parcels/TC-A1; do
  t1=$(app_curl -s -o /dev/null -w '%{time_total}' -H "Authorization: Bearer $TM" "$APP_GW$HD/$tab")
  t2=$(app_curl -s -o /dev/null -w '%{time_total}' -H "Authorization: Bearer $TM" "$APP_GW$HD/$tab")
  echo "  timing htx-dashboard /${tab:-overview}: first ${t1} s, second ${t2} s"
done

./dxos remove htx-dashboard >/dev/null && pass "./dxos remove htx-dashboard exits 0" || fail "./dxos remove htx-dashboard"
wait_http 404 "removed htx-dashboard route -> 404" -- -H "Authorization: Bearer $TM" "$APP_GW$HD/"
assert_eq "$(app_containers htx-dashboard)" 0 "app-htx-dashboard container removed"
assert_eq "$(psql_app "select count(*) from platform.installed_apps where id='htx-dashboard'")" 0 "no htx-dashboard row in the registry"
assert_eq "$(grep -c 'htx-dashboard' "$GW_FILE" || true)" 0 "no htx-dashboard route left in the gateway file"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_htx_dashboard'")" 0 "remove left no schema behind"
assert_eq "$(psql_app "select count(*) from pg_roles where rolname='app_htx_dashboard'")" 0 "remove left no role behind"
psql_app "delete from telemetry.sensor_readings where parcel_code in ('TC-A1','TC-B1','TC-B2','LB-A1')" >/dev/null

echo "[hello-node acceptance (spec 2026-11-30, section 7)]"
# One real plugin proves the whole protocol: a migration, the sample_tank asset kind, an n8n webhook, audit through the core and
# MQTT readings, with nothing outside miniapps/hello-node/ changed. User mode cannot be reached from here (the core accepts a
# forwarded user token only from the web's own client, so a smoke token answers 401): this section calls the core in app mode, with
# the app's own secret and X-Dxos-Htx; the user-mode flow (POST /tanks) is the browser story apps/web/tests/e2e/story/hello-node.spec.ts.
HN_ENV="$RUNTIME/apps/hello-node.env"
HN_AUDIT_SOURCE=app:hello-node
HN_HOOK="http://n8n:5678/webhook/app-hello-node/ping"
# The count lives in the app's memory (a restart resets it): read it through its public route.
hn_calls() { app_curl -s "$APP_GW/apps/hello-node/hooks/count" | jq -r .calls; }
hn_registered() { psql_app "select count(*) from telemetry.registered_assets where tenant_code='TC' and asset_kind='sample_tank' and asset_code='T1'"; }
hn_reading_rows() { psql_app "select count(*) from telemetry.asset_readings where htx_code='TC' and asset_kind='sample_tank' and asset_code='T1' and sensor='level' and ts = '$1'"; }
hn_rejects() { psql_app "select count(*) from telemetry.ingest_rejects where topic='htx/TC/sample_tank/T1/level' and reason='$1'"; }
hn_all_readings() { psql_app "select count(*) from telemetry.asset_readings"; }
hn_all_audit() { psql_app "select count(*) from audit.events"; }
hn_outside() { git status --porcelain | grep -v -F ' miniapps/hello-node/' | LC_ALL=C sort || true; }
chain_ok() { assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" t "$1"; }
# hn_core <secret> <htx> <method> <path> [json body]: prints the body, then the HTTP code on the last line. The secret goes to curl on
# stdin, never on a command line.
hn_core() {
  local secret="$1" htx="$2" method="$3" path="$4" body="${5:-}"
  local args=(-s -w $'\n%{http_code}' -X "$method" -K - -H "X-Dxos-Htx: $htx")
  [ -z "$body" ] || args+=(-H 'Content-Type: application/json' -d "$body")
  app_curl "${args[@]}" "$APP_GW/api/internal/apps/core$path" <<<"header = \"X-Dxos-App-Gateway: $secret\""
}
hn_code() { local out; out="$(hn_core "$@")"; printf '%s' "${out##*$'\n'}"; }
# hn_publish_until <ts> <value> <msg>: the ingest worker caches the asset kinds for 30 s, so publish the same message every 5 s for up
# to 60 s until the reading is stored. The key (cooperative, kind, asset, sensor, ts) makes the repeats one row.
hn_publish_until() {
  local rows="" _
  for _ in $(seq 1 12); do
    hn_pub htx/TC/sample_tank/T1/level "{\"ts\":\"$1\",\"value\":$2}" || fail "TC publish failed"
    sleep 5
    rows="$(hn_reading_rows "$1")"
    [ "$rows" = 1 ] && break
  done
  assert_eq "$rows" 1 "$3"
}
# hn_wait_rows <sql> <expected> <msg> [seconds]: poll a count.
hn_wait_rows() {
  local got="" _
  for _ in $(seq 1 "${4:-30}"); do
    got="$(psql_app "$1")"
    [ "$got" = "$2" ] && break
    sleep 1
  done
  assert_eq "$got" "$2" "$3"
}
HN_DEVICES=$(set -a; source docker/.env.local >/dev/null 2>&1 || true; printf '%s' "${DXOS_MQTT_DEVICES:-}")  # in a subshell: the other variables of the file are not kept
HN_TC_PW=$(printf '%s' "$HN_DEVICES" | tr ',' '\n' | sed -n 's/^TC://p')
[ -n "$HN_TC_PW" ] || fail "DXOS_MQTT_DEVICES of docker/.env.local has no TC device"
hn_pub() { $COMPOSE exec -T mosquitto mosquitto_pub -h localhost -u TC -P "$HN_TC_PW" -q 1 -t "$1" -m "$2"; }

./dxos remove hello-node --purge >/dev/null 2>&1 || true  # a fresh schema and counters, whatever an earlier run left
OUTSIDE_BEFORE="$(hn_outside)"
# 1. install; the schema has the app's table
./dxos install miniapps/hello-node && pass "./dxos install miniapps/hello-node exits 0 (item 1)" || fail "./dxos install miniapps/hello-node (acceptance)"
assert_eq "$(psql_app "select count(*) from information_schema.columns where table_schema='app_hello_node' and table_name='hook_calls' and column_name='htx_code'")" 1 "schema app_hello_node has the app's table hook_calls with its htx_code column (item 1)"
assert_eq "$(hn_outside)" "$OUTSIDE_BEFORE" "git status shows no change outside miniapps/hello-node/ after the install (item 9)"
# Install enables the app for every cooperative ('*'); narrow it to TC so that LB is a cooperative the app is not enabled for (item 6).
psql_app "delete from platform.app_enablements where app_id='hello-node'; insert into platform.app_enablements (app_id, htx_code, enabled_by) values ('hello-node', 'TC', 'smoke')" >/dev/null
assert_eq "$(enabled_for hello-node)" TC "hello-node is enabled for TC only"
HN_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$HN_ENV")  # compared and handed to curl on stdin, never printed
[ -n "$HN_SECRET" ] || fail "hello-node has no gateway secret in its env file"

# 2. the n8n webhook reaches the app, which counts the call in its own table
HOOK_URL="$HN_HOOK"
wait_http 200 "hello-node answers its public count route" -- "$APP_GW/apps/hello-node/hooks/count"
CALLS0=$(hn_calls)
wait_hook 200 "the webhook app-hello-node/ping answers 200 (item 2)"
for _ in $(seq 1 30); do [ "$(hn_calls)" -gt "$CALLS0" ] && break; sleep 1; done
assert_eq "$(hn_calls)" "$((CALLS0 + 1))" "the workflow called the app's public route once (item 2)"
assert_app_http 200 "POST /apps/hello-node/hooks/ping through the gateway can be repeated" -- -X POST "$APP_GW/apps/hello-node/hooks/ping"
assert_eq "$(hn_calls)" "$((CALLS0 + 2))" "the second call was counted too"

# 3. the kind is declared and the app registers T1 for TC (app mode: the app's key and X-Dxos-Htx)
assert_eq "$(psql_app "select count(*) from telemetry.asset_kinds where kind='sample_tank' and owner_app='hello-node' and active")" 1 "sample_tank is an active kind owned by hello-node (item 3)"
CODE=$(hn_code "$HN_SECRET" TC PUT /assets/sample_tank/T1 '{"name_vi":"Bể mẫu T1","attributes":{}}')
case "$CODE" in 200|201) pass "app mode: PUT /assets/sample_tank/T1 for TC -> $CODE (item 3)";; *) fail "PUT /assets/sample_tank/T1 got HTTP $CODE";; esac
assert_eq "$(hn_registered)" 1 "(TC, sample_tank, T1) is in telemetry.registered_assets (item 3)"
assert_eq "$(psql_app "select count(*) from telemetry.registered_assets where tenant_code='LB' and asset_kind='sample_tank'")" 0 "no sample_tank is registered for LB"

# 4. MQTT: a valid level is stored, an out-of-range one is rejected, a plot reading still lands in its own table
TS1=$(date -u +%Y-%m-%dT%H:%M:%SZ)
hn_publish_until "$TS1" 120 "htx/TC/sample_tank/T1/level 120 gives one row in telemetry.asset_readings (item 4)"
assert_eq "$(psql_app "select value from telemetry.asset_readings where htx_code='TC' and asset_kind='sample_tank' and asset_code='T1' and sensor='level' and ts = '$TS1'")" 120 "the stored value is 120"
sleep 1
TS2=$(date -u +%Y-%m-%dT%H:%M:%SZ)
OOR_BEFORE=$(hn_rejects out_of_range)
hn_pub htx/TC/sample_tank/T1/level "{\"ts\":\"$TS2\",\"value\":301}" || fail "TC publish failed"
hn_wait_rows "select count(*) from telemetry.ingest_rejects where topic='htx/TC/sample_tank/T1/level' and reason='out_of_range'" "$((OOR_BEFORE + 1))" "301 cm is rejected as out_of_range (item 4)"
assert_eq "$(hn_reading_rows "$TS2")" 0 "the rejected reading was not stored"
sleep 1
TS3=$(date -u +%Y-%m-%dT%H:%M:%SZ)
assert_eq "$(psql_app "select count(*) from telemetry.registered_assets where tenant_code='TC' and asset_kind='plot' and asset_code='TC-A1'")" 1 "parcel TC-A1 is registered for the plot check"
hn_pub htx/TC/plot/TC-A1/soil_moisture "{\"ts\":\"$TS3\",\"value\":23.4}" || fail "TC publish failed"
hn_wait_rows "select count(*) from telemetry.sensor_readings where htx_code='TC' and parcel_code='TC-A1' and sensor='soil_moisture' and ts = '$TS3'" 1 "a plot reading still lands in telemetry.sensor_readings (item 4)"
sleep 1
TS6=$(date -u +%Y-%m-%dT%H:%M:%SZ)
HN_BATCH="SMK-HN-$$"
psql_app "insert into telemetry.assets (tenant_code, asset_kind, asset_code) values ('TC', 'batch', '$HN_BATCH') on conflict do nothing" >/dev/null  # stays: nothing in telemetry is deleted
hn_pub "htx/TC/batch/$HN_BATCH/roast_temp" "{\"ts\":\"$TS6\",\"value\":180}" || fail "TC publish failed"
hn_wait_rows "select count(*) from telemetry.batch_readings where htx_code='TC' and batch_code='$HN_BATCH' and sensor='roast_temp' and ts = '$TS6'" 1 "a batch reading still lands in telemetry.batch_readings (item 4)"

# 5. the app writes an audit event; the chain stays intact
AUDIT_BEFORE=$(audit_rows "$HN_AUDIT_SOURCE")
OUT=$(hn_core "$HN_SECRET" TC POST /audit/events '{"op":"TANK_CLEANED","subject":"sample_tank:T1","details":{"by":"ca sáng"}}')
assert_eq "${OUT##*$'\n'}" 201 "app mode: POST /audit/events for TC -> 201 (item 5)"
assert_eq "$(audit_rows "$HN_AUDIT_SOURCE")" "$((AUDIT_BEFORE + 1))" "one audit row with source app:hello-node (item 5)"
assert_eq "$(psql_app "select new_data->>'htx_code' from audit.events where source = '$HN_AUDIT_SOURCE' order by id desc limit 1")" TC "the row's htx_code is TC (item 5)"
chain_ok "audit chain intact after the app event (item 5)"

# 6. isolation: only the cooperatives the app is enabled for, only with the app's own key, and no way round the gateway
AUDIT_ROWS=$(psql_app "select count(*) from audit.events where source like 'app:%'")
ASSET_ROWS=$(psql_app "select count(*) from telemetry.assets where owner_app = 'hello-node'")
DB_APP_ROWS=$(audit_rows app:db-app)
assert_eq "$(hn_code "$HN_SECRET" LB POST /audit/events '{"op":"TANK_CLEANED","subject":"sample_tank:T1"}')" 403 "app mode with X-Dxos-Htx LB, a cooperative the app is not enabled for -> 403 (item 6)"
assert_eq "$(hn_code "$HN_SECRET" LB PUT /assets/sample_tank/T1 '{"name_vi":"Bể của LB","attributes":{}}')" 403 "app mode PUT /assets for LB -> 403 (item 6)"
for BAD_SECRET in wrong-secret ""; do
  CODE=$(hn_code "$BAD_SECRET" TC POST /audit/events '{"op":"TANK_CLEANED","subject":"sample_tank:T1"}')
  case "$CODE" in 2??) fail "a wrong or empty app secret got HTTP $CODE";; *) pass "a wrong or empty app secret does not reach the core (HTTP $CODE) (item 6)";; esac
done
# The rewritten path of ANOTHER app (db-app, not installed here) is not reachable either, not even with hello-node's own valid key.
CODE=$(app_curl -s -o /dev/null -w '%{http_code}' -X POST -K - -H 'X-Dxos-Htx: TC' -H 'Content-Type: application/json' \
  -d '{"op":"TANK_CLEANED","subject":"sample_tank:T1"}' "$APP_GW/api/internal/app-core/db-app/audit/events" <<<"header = \"X-Dxos-App-Gateway: $HN_SECRET\"")
case "$CODE" in 2??) fail "the app-core path of db-app answered HTTP $CODE from outside";; *) pass "POST /api/internal/app-core/db-app/... on the gateway with hello-node's key does not reach the core (HTTP $CODE) (item 6)";; esac
assert_eq "$(audit_rows app:db-app)" "$DB_APP_ROWS" "no app:db-app audit row came from the refused calls (item 6)"
assert_eq "$(psql_app "select count(*) from audit.events where source like 'app:%'")" "$AUDIT_ROWS" "the refused calls wrote no audit row"
assert_eq "$(psql_app "select count(*) from telemetry.assets where owner_app = 'hello-node'")" "$ASSET_ROWS" "the refused calls registered no asset"

# 7. remove: the app goes, the history stays
READS_BEFORE=$(hn_all_readings); AUDIT_ALL_BEFORE=$(hn_all_audit); APP_READS_BEFORE=$(hn_reading_rows "$TS1")
./dxos remove hello-node >/dev/null && pass "./dxos remove hello-node exits 0 (item 7)" || fail "./dxos remove hello-node (acceptance)"
assert_eq "$(app_containers hello-node)" 0 "app-hello-node container removed (item 7)"
assert_eq "$(grep -c 'hello-node' "$GW_FILE" || true)" 0 "no hello-node route left in the gateway file, the core route included (item 7)"
[ ! -e "$RUNTIME/gateway/apps/hello-node.yaml" ] && [ ! -e "$RUNTIME/apps/hello-node.compose.yml" ] && pass "the gateway fragment and the compose file are gone (item 7)" || fail "gateway fragment or compose file left after remove"
# The env file of an app with a database stays after remove, like its schema (--purge deletes it); its key must no longer be honoured.
CODE=$(hn_code "$HN_SECRET" TC POST /audit/events '{"op":"TANK_CLEANED","subject":"sample_tank:T1"}')
case "$CODE" in 2??) fail "the key of the removed app got HTTP $CODE";; *) pass "the key of the removed app is refused (HTTP $CODE) (item 7)";; esac
assert_eq "$(hn_outside)" "$OUTSIDE_BEFORE" "git status shows no change outside miniapps/hello-node/ after the remove (item 9)"
wait_hook 404 "the webhook answers 404 within 60 s after remove (item 7)"
assert_eq "$(psql_app "select active::text from telemetry.asset_kinds where kind='sample_tank'")" false "sample_tank is inactive (item 7)"
assert_eq "$(hn_registered)" 0 "T1 is no longer in registered_assets while the kind is inactive"
sleep 1
TS4=$(date -u +%Y-%m-%dT%H:%M:%SZ)
UK_BEFORE=$(hn_rejects unknown_kind)
for _ in $(seq 1 12); do
  hn_pub htx/TC/sample_tank/T1/level "{\"ts\":\"$TS4\",\"value\":120}" || fail "TC publish failed"
  sleep 5
  [ "$(hn_rejects unknown_kind)" -gt "$UK_BEFORE" ] && break
done
[ "$(hn_rejects unknown_kind)" -gt "$UK_BEFORE" ] && pass "a new reading is rejected as unknown_kind (item 7)" || fail "no unknown_kind reject within 60 s after remove"
assert_eq "$(hn_reading_rows "$TS4")" 0 "the reading after remove was not stored"
[ "$(hn_all_readings)" -ge "$READS_BEFORE" ] && pass "count(*) of telemetry.asset_readings is not lower than before the remove (item 7)" || fail "asset_readings lost rows on remove"
[ "$(hn_all_audit)" -ge "$AUDIT_ALL_BEFORE" ] && pass "count(*) of audit.events is not lower than before the remove (item 7)" || fail "audit.events lost rows on remove"
assert_eq "$(hn_reading_rows "$TS1")" "$APP_READS_BEFORE" "the reading of T1 is still there"
chain_ok "audit chain intact after the remove (item 7)"

# 8. reinstall: T1 receives readings again, the workflow runs again
./dxos install miniapps/hello-node && pass "./dxos install miniapps/hello-node again exits 0 (item 8)" || fail "reinstall hello-node"
assert_eq "$(hn_registered)" 1 "the old T1 is registered again with the kind (item 8)"
wait_http 200 "hello-node answers its public count route again" -- "$APP_GW/apps/hello-node/hooks/count"
CALLS_BEFORE=$(hn_calls)
wait_hook 200 "reinstall brings the webhook back: 200 (item 8)"
for _ in $(seq 1 30); do [ "$(hn_calls)" -gt "$CALLS_BEFORE" ] && break; sleep 1; done
[ "$(hn_calls)" -gt "$CALLS_BEFORE" ] && pass "the restored workflow called the app again (item 8)" || fail "the restored workflow did not reach the app"
sleep 1
TS5=$(date -u +%Y-%m-%dT%H:%M:%SZ)
hn_publish_until "$TS5" 150 "a reading for T1 is stored again after the reinstall (item 8)"

# 9. nothing outside miniapps/hello-node/ was needed, installed, removed or reinstalled
assert_eq "$(hn_outside)" "$OUTSIDE_BEFORE" "git status shows no change outside miniapps/hello-node/ after the reinstall (item 9)"

# --purge drops the app's schema and still leaves the history alone (R2)
READS_BEFORE=$(hn_all_readings); AUDIT_ALL_BEFORE=$(hn_all_audit)
./dxos remove hello-node --purge >/dev/null && pass "./dxos remove hello-node --purge exits 0" || fail "./dxos remove hello-node --purge (acceptance)"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_hello_node'")" 0 "--purge dropped schema app_hello_node"
[ "$(hn_all_readings)" -ge "$READS_BEFORE" ] && [ "$(hn_all_audit)" -ge "$AUDIT_ALL_BEFORE" ] && pass "--purge deleted no row of telemetry.asset_readings or audit.events (R2)" || fail "--purge lost history rows"
chain_ok "audit chain intact after --purge (R2)"
wait_hook 404 "the webhook answers 404 after the last remove"

echo "[shrimp-farm acceptance (spec 2026-11-30 phase 1, section 7)]"
# The second industry on the same core: the plugin is installed for the shrimp cooperative ST only. The user-mode half (the manager adds a
# pond, sees it listed, the menus and the dashboard) is the browser story apps/web/tests/e2e/story/shrimp-farm.spec.ts; the agent half
# (pond-watch proposes, the manager approves, the notification) is the section [app actions: shrimp-farm] of smoke-app-actions.sh.
SF_ENV="$RUNTIME/apps/shrimp-farm.env"
SF="$COMPOSE -f $RUNTIME/apps/shrimp-farm.compose.yml"
SF_AUDIT_SOURCE=app:shrimp-farm
# The audit history outlives --purge, so a rerun counts only the rows of this run (those after the last event now).
SF_AUDIT_FLOOR=$(psql_app "select coalesce(max(id), 0) from audit.events")
sf_outside() { git status --porcelain | grep -v -F ' miniapps/shrimp-farm/' | LC_ALL=C sort || true; }
sf_audit_rows() { psql_app "select count(*) from audit.events where source = '$SF_AUDIT_SOURCE' and id > $SF_AUDIT_FLOOR$1"; }
SF_ST_PW=$(printf '%s' "$HN_DEVICES" | tr ',' '\n' | sed -n 's/^ST://p')  # HN_DEVICES: the device accounts read for hello-node above
[ -n "$SF_ST_PW" ] || fail "DXOS_MQTT_DEVICES of docker/.env.local has no ST device"
# The password reaches the container by environment, so it is not in the `docker compose` command line. Inside the container it is an
# argument of mosquitto_pub (-P); on a Linux host the arguments of that process are visible in the host's process list while it runs,
# as with the existing smoke-dataops.sh.
sf_pub() { SF_PW="$SF_ST_PW" $COMPOSE exec -T -e SF_PW mosquitto sh -c 'exec mosquitto_pub -h localhost -u ST -P "$SF_PW" -q 1 -t "$1" -m "$2"' sh "$1" "$2"; }
sf_reading_rows() { psql_app "select count(*) from telemetry.asset_readings where htx_code='ST' and asset_kind='pond' and asset_code='A1' and sensor='dissolved_oxygen' and ts = '$1'"; }
# sf_publish_until <ts> <value> <msg>: the same wait as hn_publish_until (the ingest worker caches the asset kinds for 30 s).
sf_publish_until() {
  local rows="" _
  for _ in $(seq 1 12); do
    sf_pub htx/ST/pond/A1/dissolved_oxygen "{\"ts\":\"$1\",\"value\":$2}" || fail "ST publish failed"
    sleep 5
    rows="$(sf_reading_rows "$1")"
    [ "$rows" = 1 ] && break
  done
  assert_eq "$rows" 1 "$3"
}
# sf_page <path>: prints the body and then the HTTP code on the last line, through the gateway, without a token.
sf_page() { app_curl -s -w $'\n%{http_code}' "$APP_GW$1"; }

# Cooperative ST exists before the install (the base seed makes it; on a database without the seed the fixture does), has no pack, and the tea cooperatives keep theirs.
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/st-htx.sql >/dev/null || fail "platform/demo/st-htx.sql did not load"
assert_eq "$(psql_app "select count(*) from htx_profiles where htx_code='ST' and cardinality(enabled_packs) = 0")" 1 "cooperative ST exists with no industry pack (item 1)"
assert_eq "$(psql_app "select count(*) from htx_profiles where htx_code in ('TC','LB') and 'tea-core' = any(enabled_packs)")" 2 "TC and LB keep tea-core (item 5)"

# Item 6: the platform admin switches a cooperative's tea pack off and on; the tea API of that cooperative answers 403 PACK_NOT_ENABLED in
# between, and its data is untouched. Needs the web (a user route); LB is restored by the EXIT trap whatever happens.
if [ -n "$($COMPOSE ps -q --status running web)" ]; then
  ensure_user smoke_platform_admin platform_admin
  ensure_user smoke_manager_lb manager LB
  LB_GRADES="select count(*) from leaf_grades where htx_profile_id = (select id from htx_profiles where htx_code = 'LB')"
  LB_GRADES_BEFORE=$(psql_app "$LB_GRADES")
  LB_PACKS_BEFORE=$(psql_app "select enabled_packs::text from htx_profiles where htx_code = 'LB'")  # e.g. {tea-core}; restored by cleanup_store
  LB_PACKS_CHANGED=1
  assert_eq "$(zalo_web_status smoke_manager_lb manager LB GET /api/leaf-grades)" 200 "the LB manager reads a tea API while LB has tea-core (item 6)"
  assert_eq "$(zalo_web_status smoke_platform_admin platform_admin - PUT /api/platform/htx/LB/packs '{"packs":[]}')" 200 "the platform admin switches the packs of LB off (item 6)"
  assert_eq "$(zalo_web_status smoke_manager_lb manager LB GET /api/leaf-grades)" 403 "the tea API of LB answers 403 without tea-core (item 6)"
  grep -q PACK_NOT_ENABLED <<<"$(zalo_web_body smoke_manager_lb manager LB GET /api/leaf-grades)" && pass "the answer says PACK_NOT_ENABLED" || fail "the 403 does not say PACK_NOT_ENABLED"
  assert_eq "$(zalo_web_status smoke_platform_admin platform_admin - PUT /api/platform/htx/LB/packs '{"packs":["tea-core"]}')" 200 "the platform admin switches tea-core of LB on again (item 6)"
  assert_eq "$(zalo_web_status smoke_manager_lb manager LB GET /api/leaf-grades)" 200 "the tea API of LB answers again (item 6)"
  assert_eq "$(psql_app "$LB_GRADES")" "$LB_GRADES_BEFORE" "the leaf grades of LB are unchanged by the switch (item 6)"
else
  echo "SKIP: the pack switch check needs the web (make web-up)"
fi

./dxos remove shrimp-farm --purge >/dev/null 2>&1 || true  # a fresh schema, whatever an earlier run left
SF_OUTSIDE_BEFORE="$(sf_outside)"
./dxos install miniapps/shrimp-farm --htx ST && pass "./dxos install miniapps/shrimp-farm --htx ST exits 0 (item 2)" || fail "./dxos install miniapps/shrimp-farm --htx ST"
assert_eq "$(enabled_for shrimp-farm)" ST "shrimp-farm is enabled for ST only (item 2)"
SF_CID=$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-shrimp-farm")
[ -n "$SF_CID" ] || fail "app-shrimp-farm is not running"
assert_eq "$(docker inspect -f '{{.State.Health.Status}}' "$SF_CID")" healthy "app-shrimp-farm is healthy by its own healthcheck (a scratch image: no shell)"
# The general addition of this release: every app container knows the web's public address (only the name is checked, not the value).
assert_eq "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$SF_CID" | grep -c '^DXOS_PUBLIC_BASE_URL=http')" 1 "app-shrimp-farm has DXOS_PUBLIC_BASE_URL"
# ... and it is the web's own: the value in the app is the AUTH_URL of the running web (a URL, not a secret).
if [ -n "$($COMPOSE ps -q --status running web)" ]; then
  SF_WEB_URL=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$($COMPOSE ps -q web | head -n 1)" | sed -n 's/^AUTH_URL=//p')
  assert_eq "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$SF_CID" | sed -n 's/^DXOS_PUBLIC_BASE_URL=//p')" "$SF_WEB_URL" "DXOS_PUBLIC_BASE_URL of the app equals AUTH_URL of the web"
fi
SF_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$SF_ENV")  # compared and handed to curl on stdin, never printed
[ -n "$SF_SECRET" ] || fail "shrimp-farm has no gateway secret in its env file"

# seed-demo runs inside the container as an exec-form argv; a second run adds nothing.
OUT=$($SF exec -T app-shrimp-farm /shrimp-farm seed-demo ST) || fail "shrimp-farm seed-demo ST failed"
grep -q 'seed-demo ST: ponds=3 feedings=42 harvests=2' <<<"$OUT" && pass "seed-demo ST registers 3 ponds, 42 feedings and 2 lots (item 2)" || fail "seed-demo ST printed: $OUT"
OUT=$($SF exec -T app-shrimp-farm /shrimp-farm seed-demo ST) || fail "the second shrimp-farm seed-demo ST failed"
grep -q 'nothing added' <<<"$OUT" && pass "a second seed-demo ST adds nothing" || fail "second seed-demo ST printed: $OUT"
assert_eq "$(psql_app "select count(*) from app_shrimp_farm.harvests where htx_code='ST'")" 2 "ST has 2 harvest lots"
assert_eq "$(psql_app "select count(*) from app_shrimp_farm.ponds where htx_code <> 'ST'")" 0 "the app holds no pond of another cooperative"

# The ponds were registered through the core in app mode.
assert_eq "$(psql_app "select count(*) from telemetry.registered_assets where tenant_code='ST' and asset_kind='pond' and asset_code in ('A1','A2','B1')")" 3 "ponds A1, A2 and B1 are in telemetry.registered_assets for ST (item 2)"
assert_eq "$(psql_app "select count(*) from telemetry.registered_assets where tenant_code <> 'ST' and asset_kind='pond'")" 0 "no pond is registered for another cooperative"

# An MQTT reading of pond A1 lands in telemetry.asset_readings.
SF_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
sf_publish_until "$SF_TS" 6.1 "htx/ST/pond/A1/dissolved_oxygen 6.1 gives one row in telemetry.asset_readings (item 2)"
assert_eq "$(psql_app "select value from telemetry.asset_readings where htx_code='ST' and asset_kind='pond' and asset_code='A1' and sensor='dissolved_oxygen' and ts = '$SF_TS'")" 6.1 "the stored value is 6.1"

# A harvest lot made by the seed has an audit event from the app, and the chain is whole.
SF_LOT=$(psql_app "select lot_code from app_shrimp_farm.harvests where htx_code='ST' order by harvested_on desc limit 1")
[[ "$SF_LOT" =~ ^ST-[0-9]{8}-[0-9]+$ ]] || fail "the seeded lot code is '$SF_LOT'"
assert_eq "$(sf_audit_rows " and op = 'HARVEST_RECORDED' and row_id = 'lot:$SF_LOT' and new_data->>'htx_code' = 'ST'")" 1 "lot $SF_LOT has one audit event with source app:shrimp-farm (item 2)"
assert_eq "$(sf_audit_rows "")" 2 "the two lots of the seed are the only app:shrimp-farm audit rows of this run"
chain_ok "audit chain intact after the seed (item 2)"

# The public trace page, through the gateway: the audit read of the core and the QR drawn from DXOS_PUBLIC_BASE_URL.
SF_PAGE_PATH="/apps/shrimp-farm/public/ST/lot/$SF_LOT"
wait_http 200 "the public trace page of $SF_LOT answers 200 (item 2)" -- "$APP_GW$SF_PAGE_PATH"
SF_PAGE=$(sf_page "$SF_PAGE_PATH")
grep -q 'Chuỗi kiểm toán còn nguyên' <<<"$SF_PAGE" && pass "the trace page says 'Chuỗi kiểm toán còn nguyên' (item 2)" || fail "trace page does not report an intact chain"
grep -q '<svg' <<<"$SF_PAGE" && grep -q "href=\"http[^\"]*$SF_PAGE_PATH\"" <<<"$SF_PAGE" && pass "the trace page draws the QR code of its own public address" || fail "trace page has no QR code of its address"
grep -q 'smoke_\|manager_st\|seed-demo\|Dữ liệu mẫu' <<<"$SF_PAGE" && fail "the trace page shows a name" || pass "the trace page shows no name"
assert_app_http 404 "the lot of ST under the path of TC -> 404" -- "$APP_GW/apps/shrimp-farm/public/TC/lot/$SF_LOT"

# Isolation: the app serves ST only, so app mode for TC (a cooperative it is not enabled for) is refused by the core.
assert_eq "$(hn_code "$SF_SECRET" TC POST /audit/events '{"op":"HARVEST_RECORDED","subject":"lot:TC-20261130-1"}')" 403 "app mode with X-Dxos-Htx TC, a cooperative shrimp-farm is not enabled for -> 403 (item 6 of the plugin, R3)"
assert_eq "$(hn_code "$SF_SECRET" TC PUT /assets/pond/A1 '{"name_vi":"Ao của TC","attributes":{}}')" 403 "app mode PUT /assets/pond for TC -> 403"
assert_eq "$(sf_audit_rows "")" 2 "the refused calls wrote no audit row"

# Remove with --purge: the app, its route and its schema go; the audit history stays.
AUDIT_ALL_BEFORE=$(hn_all_audit)
./dxos remove shrimp-farm --purge >/dev/null && pass "./dxos remove shrimp-farm --purge exits 0" || fail "./dxos remove shrimp-farm --purge"
assert_eq "$(app_containers shrimp-farm)" 0 "app-shrimp-farm container removed"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname='app_shrimp_farm'")" 0 "--purge dropped schema app_shrimp_farm"
[ "$(hn_all_audit)" -ge "$AUDIT_ALL_BEFORE" ] && pass "--purge deleted no row of audit.events" || fail "--purge lost audit rows"
chain_ok "audit chain intact after the shrimp-farm purge"
assert_eq "$(sf_outside)" "$SF_OUTSIDE_BEFORE" "git status shows no change outside miniapps/shrimp-farm/ after the install, the seed and the remove (item 7)"

echo "[store queue]"
fresh_tokens
# The App Store page queues rows in platform.app_requests; ./dxos worker installs, enables and removes per HTX.
start_worker() {
  local _
  ./dxos worker >>"$WORKER_OUT" 2>&1 & WORKER_PID=$!
  # Until the worker holds its lock a second ./dxos worker could win it, so wait for the pid file.
  for _ in $(seq 1 60); do [ "$(cat "$RUNTIME/worker.lock/pid" 2>/dev/null)" = "$WORKER_PID" ] && return 0; sleep 0.5; done
  fail "worker did not take its lock within 30 s"
}
stop_worker() {
  local _
  [ -z "$WORKER_PID" ] || kill "$WORKER_PID" 2>/dev/null || true
  for _ in $(seq 1 40); do kill -0 "$WORKER_PID" 2>/dev/null || break; sleep 1; done
  kill -0 "$WORKER_PID" 2>/dev/null && fail "worker did not stop within 40 s after TERM"
  WORKER_PID=""
}
# sed -n 1p, not head -n 1: head closes the pipe early and docker compose exec then exits 255 without a message.
request() { psql_app "insert into platform.app_requests (app_id, htx_code, action, requested_by) values ('$1', '$2', '$3', 'smoke') returning id" | sed -n 1p; }
request_status() { psql_app "select status from platform.app_requests where id = '$1'"; }
# wait_request <id> <status> <msg> [seconds]: poll until the request is closed or has the status.
wait_request() {
  local got="" _
  for _ in $(seq 1 "${4:-60}"); do
    got="$(request_status "$1")"
    case "$got" in "$2"|DONE|FAILED) break;; esac
    sleep 2
  done
  assert_eq "$got" "$2" "$3"
}
installed_count() { psql_app "select count(*) from platform.installed_apps where id = '$1'"; }
# Descendants of a pid, the pid first: a crashed host takes the whole install with it, so kill the whole tree.
proc_tree() { local c; echo "$1"; for c in $(pgrep -P "$1" || true); do proc_tree "$c"; done; }
cli_run() { $COMPOSE --profile tools run --rm -T --user "$(id -u):$(id -g)" dxos-cli "$@"; }

cli_run catalog-sync >/dev/null
assert_eq "$(psql_app "select count(*) from platform.app_catalog where id = 'hello'")" 1 "catalog-sync lists hello"
# Store details: catalog-sync copies the store block and the screenshot rows; the manifest is the source of the count.
assert_eq "$(psql_app "select store->>'category' from platform.app_catalog where id = 'tea-shop'")" sales "catalog-sync: tea-shop category is sales"
assert_eq "$(psql_app "select has_database::text from platform.app_catalog where id = 'tea-shop'")" true "catalog-sync: tea-shop has a database"
SHOTS=$(grep -c '^    - { file: ' miniapps/tea-shop/app.yaml)
assert_eq "$(psql_app "select count(*) from platform.app_catalog_screenshots where app_id = 'tea-shop'")" "$SHOTS" \
  "catalog-sync: tea-shop screenshot rows equal the $SHOTS in its manifest"
# A text file declared as a screenshot is refused by validate; the copy without it is the positive control.
rm -r -f miniapps/bad-shot
cp -R miniapps/hello miniapps/bad-shot
./dxos validate miniapps/bad-shot >/dev/null 2>&1 && pass "validate accepts a copy of hello" || fail "validate refused the clean copy of hello"
echo "not an image" > miniapps/bad-shot/notes.txt
printf '  screenshots:\n    - { file: notes.txt, caption: "Không phải ảnh" }\n' >> miniapps/bad-shot/app.yaml
./dxos validate miniapps/bad-shot >/dev/null 2>&1 && rc=0 || rc=$?
assert_eq "$rc" 1 "validate exits 1 for a text file declared as a screenshot"
rm -r -f miniapps/bad-shot
start_worker
OUT=$(./dxos worker 2>&1) && rc=0 || rc=$?
assert_eq "$rc" 1 "a second ./dxos worker exits 1"
grep -q 'Một worker khác đang chạy (pid ' <<<"$OUT" && pass "second worker names the running pid" || fail "second worker message: $OUT"

R1=$(request hello TC ENABLE)
wait_request "$R1" DONE "ENABLE hello for TC -> DONE" 60
assert_eq "$(installed_count hello)" 1 "hello was installed by the worker"
assert_eq "$(enabled_for hello)" TC "hello is enabled for TC only, not for *"
CID=$(hello_container); [ -n "$CID" ] || fail "app-hello not running after the worker installed it"

R2=$(request hello LB ENABLE)
wait_request "$R2" DONE "ENABLE hello for LB -> DONE"
assert_eq "$(hello_container)" "$CID" "second ENABLE did not reinstall: same container"
assert_eq "$(enabled_for hello)" LB,TC "hello is enabled for LB and TC"

R3=$(request hello TC DISABLE)
wait_request "$R3" DONE "DISABLE hello for TC -> DONE"
assert_eq "$(enabled_for hello)" LB "hello stays enabled for LB"
assert_eq "$(hello_container)" "$CID" "container still runs while LB uses it"
R4=$(request hello LB DISABLE)
wait_request "$R4" DONE "DISABLE hello for LB -> DONE"
for _ in $(seq 1 30); do [ "$(app_containers hello)" = 0 ] && break; sleep 2; done
assert_eq "$(app_containers hello)" 0 "container removed once no HTX is left"
for _ in $(seq 1 30); do [ "$(installed_count hello)" = 0 ] && break; sleep 2; done  # remove stops the container, then unregisters
assert_eq "$(installed_count hello)" 0 "hello is no longer installed"
wait_http 404 "removed app route -> 404 after the last DISABLE" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"

# Review focus 2: a failing install fails the request and leaves nothing behind.
cp -R platform/cli/tests/fixtures/broken-health miniapps/broken-health
cli_run catalog-sync >/dev/null
BEFORE=$(sha "$GW_FILE")
R5=$(request broken-health TC ENABLE)
wait_request "$R5" FAILED "ENABLE of the broken app -> FAILED" 90
grep -q 'Cài đặt hỏng' <<<"$(psql_app "select error from platform.app_requests where id = '$R5'")" \
  && pass "request carries the Vietnamese failure message" || fail "request error: $(psql_app "select error from platform.app_requests where id = '$R5'")"
assert_eq "$(psql_app "select phase from platform.app_requests where id = '$R5'")" build "the failed install keeps the phase of the step that failed"
assert_eq "$(installed_count broken-health)" 0 "broken-health is not installed"
assert_eq "$(enabled_for broken-health)" "" "broken-health is enabled for nobody"
assert_eq "$(app_containers broken-health)" 0 "no app-broken-health container left"
assert_eq "$(sha "$GW_FILE")" "$BEFORE" "gateway file sha256 unchanged by the failed request"
rm -r -f miniapps/broken-health
cli_run catalog-sync >/dev/null

# A worker killed in the middle of an install: the next worker fails the request and undoes the half install.
R6=$(request hello TC ENABLE)
for _ in $(seq 1 60); do [ -e "$RUNTIME/apps/hello.pending.json" ] && break; sleep 0.5; done
[ -e "$RUNTIME/apps/hello.pending.json" ] || fail "worker never started installing hello"
# shellcheck disable=SC2046  # pids, one per word
kill -9 $(proc_tree "$WORKER_PID") 2>/dev/null || true
WORKER_PID=""
sleep 3
assert_eq "$(request_status "$R6")" RUNNING "killed worker left the request RUNNING"
start_worker
wait_request "$R6" FAILED "restarted worker fails the half-done request" 90
assert_eq "$(psql_app "select error from platform.app_requests where id = '$R6'")" "Trình cài đặt khởi động lại giữa chừng." \
  "request carries the restart message"
assert_eq "$(installed_count hello)" 0 "half-done hello is not installed"
# The worker marks the request FAILED first and undoes the half install after that, so wait for the undo.
for _ in $(seq 1 30); do [ "$(app_containers hello)" = 0 ] && [ "$(grep -c 'app-hello' "$GW_FILE" || true)" = 0 ] && break; sleep 2; done
assert_eq "$(app_containers hello)" 0 "no app-hello container left after the crash"
assert_eq "$(grep -c 'app-hello' "$GW_FILE" || true)" 0 "no hello route left after the crash"
R7=$(request hello TC ENABLE)
wait_request "$R7" DONE "a new ENABLE after the crash -> DONE"
assert_eq "$(enabled_for hello)" TC "hello enabled for TC after the retry"
R8=$(request hello TC DISABLE)
wait_request "$R8" DONE "DISABLE after the retry -> DONE"
for _ in $(seq 1 30); do [ "$(app_containers hello)" = 0 ] && break; sleep 2; done
assert_eq "$(app_containers hello)" 0 "hello removed again"

# tea-shop through the queue: enablement is per HTX, and a disabled shop keeps its products.
WEB="${E2E_BASE_URL:-http://localhost:3000}"
web_up() { [ -n "$($COMPOSE ps -q --status running web)" ]; }
web_status() { curl -s -o /dev/null -w '%{http_code}' "$WEB$1"; }
./dxos remove tea-shop --purge >/dev/null 2>&1 || true
RS1=$(request tea-shop TC ENABLE)
# Poll the phase while the worker installs. A warm image cache can finish between two polls, so the phases seen are not the only proof:
# a finished request must still carry the last phase, register.
SEEN=""; RS1_STATUS=""; RS1_PHASE=""
for _ in $(seq 1 600); do
  got="$(psql_app "select status || ' ' || coalesce(phase, '') from platform.app_requests where id = '$RS1'")"
  RS1_STATUS="${got%% *}"; RS1_PHASE="${got#* }"
  case "$RS1_PHASE" in prepare|build|register) case " $SEEN " in *" $RS1_PHASE "*) ;; *) SEEN="$SEEN $RS1_PHASE";; esac;; esac
  case "$RS1_STATUS" in DONE|FAILED) break;; esac
  sleep 0.5
done
assert_eq "$RS1_STATUS" DONE "ENABLE tea-shop for TC -> DONE"
if [ -n "$SEEN" ]; then pass "install phases seen while the worker worked:$SEEN"
elif [ "$RS1_PHASE" = register ]; then pass "install finished between polls with phase register"
else fail "no install phase seen and the request ended with phase '$RS1_PHASE'"; fi
assert_eq "$RS1_PHASE" register "a finished install keeps the last phase, register"
fresh_tokens
assert_eq "$(enabled_for tea-shop)" TC "tea-shop is enabled for TC only"
wait_http 200 "manager token -> 200 on /apps/tea-shop/ after the worker installed it" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/tea-shop/"
LOC=$(post_loc "$TM" /apps/tea-shop/products --data-urlencode "name=Chè Oolong" --data-urlencode "pack=Hộp 100g" -d price_vnd=120000 -d stock=5 -d active=on)
assert_eq "$LOC" "/apps/tea-shop/" "manager adds a product to the queue-installed shop"
if web_up; then
  assert_eq "$(web_status /apps/tea-shop/public/TC)" 200 "web proxy: /apps/tea-shop/public/TC -> 200 for the enabled HTX"
  assert_eq "$(web_status /apps/tea-shop/public/LB)" 404 "web proxy: /apps/tea-shop/public/LB -> 404 for an HTX that has not enabled it"
else
  echo "SKIP: web container not running, the proxy checks for tea-shop are left to the browser story"
fi
RS2=$(request tea-shop TC DISABLE)
wait_request "$RS2" DONE "DISABLE tea-shop for TC -> DONE"
for _ in $(seq 1 30); do [ "$(app_containers tea-shop)" = 0 ] && break; sleep 2; done
assert_eq "$(app_containers tea-shop)" 0 "tea-shop container removed once no HTX is left"
wait_http 404 "removed tea-shop public route -> 404" -- "$APP_GW/apps/tea-shop/public/TC"
assert_eq "$(psql_app "select count(*) from app_tea_shop.products where name = 'Chè Oolong'")" 1 "the product survives the disable"
RS3=$(request tea-shop TC ENABLE)
wait_request "$RS3" DONE "ENABLE tea-shop for TC again -> DONE" 120
fresh_tokens
wait_http 200 "tea-shop answers again after the second enable" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/tea-shop/"
# The public route can reach the gateway a moment after the manager route, so poll instead of reading once. 40 tries: the cause is a
# hypothesis, not proven: an APISIX worker that resolved app-tea-shop while the container was gone may keep the negative DNS answer for
# 30 s (+4 s), the same cache the tenant spec waits out; 15 s failed once in three rounds.
for _ in $(seq 1 40); do
  grep -q 'Chè Oolong' <<<"$(app_curl -s "$APP_GW/apps/tea-shop/public/TC")" && break
  sleep 1
done
grep -q 'Chè Oolong' <<<"$(app_curl -s "$APP_GW/apps/tea-shop/public/TC")" && pass "the product created before the disable is on the public page again" \
  || { fail "the product is gone after the second enable"
       echo "  diagnostics: public page status/size: $(app_curl -s -o /dev/null -w '%{http_code} %{size_download}' "$APP_GW/apps/tea-shop/public/TC"); product rows: $(psql_app "select count(*) || ' active=' || count(*) filter (where active) from app_tea_shop.products where name = 'Chè Oolong'"); page head: $(app_curl -s "$APP_GW/apps/tea-shop/public/TC" | head -c 300 | tr '\n' ' ')"; }
RS4=$(request tea-shop TC DISABLE)
wait_request "$RS4" DONE "DISABLE tea-shop for TC again -> DONE"
for _ in $(seq 1 30); do [ "$(installed_count tea-shop)" = 0 ] && break; sleep 2; done
purged tea-shop app_tea_shop
stop_worker
pass "worker stops on TERM and frees its lock"
[ ! -e "$RUNTIME/worker.lock" ] && pass "worker lock directory removed" || fail "worker.lock left behind"

# Upgrade from a stack without the store: the first run of 06-app-store.sql gives an installed app '*', later runs do not.
requests_state() { psql_app "select count(*) || ' ' || md5(coalesce(string_agg(id::text || status || coalesce(phase, '-'), ',' order by id), '')) from platform.app_requests"; }
BEFORE_REQUESTS=$(requests_state)
./dxos install miniapps/hello >/dev/null && pass "./dxos install miniapps/hello exits 0 (upgrade check)" || fail "install hello for the upgrade check"
assert_eq "$(requests_state)" "$BEFORE_REQUESTS" "a hand ./dxos install adds no request row and changes no phase"
psql_app "drop table platform.app_catalog_screenshots, platform.app_requests, platform.app_enablements, platform.app_worker, platform.app_catalog" >/dev/null
$COMPOSE run --rm platform-init >/dev/null 2>&1 || fail "platform-init after dropping the store tables"
fresh_tokens
assert_eq "$(psql_app "select app_id || ' ' || htx_code || ' ' || enabled_by from platform.app_enablements")" "hello * dxos-upgrade" \
  "first run of 06-app-store.sql enables the installed app for *"
wait_http 200 "hello still answers after the upgrade" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
# ./dxos upgrade of the installed app: exit 0, the registry version, the same enablement rows, still answering; of an app that is not installed: exit 1.
ENABLEMENTS=$(psql_app "select app_id || '|' || htx_code || '|' || enabled_by from platform.app_enablements order by app_id, htx_code")
./dxos upgrade miniapps/hello >/dev/null && pass "./dxos upgrade miniapps/hello exits 0" || fail "./dxos upgrade miniapps/hello"
assert_eq "$(psql_app "select version from platform.installed_apps where id = 'hello'" | sed -n 1p)" "$(sed -n 's/^version: *"\{0,1\}\([0-9.]*\).*/\1/p' miniapps/hello/app.yaml | sed -n 1p)" "upgrade leaves the registry at the manifest version"
assert_eq "$(psql_app "select app_id || '|' || htx_code || '|' || enabled_by from platform.app_enablements order by app_id, htx_code")" "$ENABLEMENTS" "upgrade keeps the enablement rows"
fresh_tokens
wait_http 200 "hello still answers after ./dxos upgrade" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
if ./dxos upgrade miniapps/leaf-purchase >/dev/null 2>&1; then fail "./dxos upgrade of an app that is not installed exited 0"; else pass "./dxos upgrade of an app that is not installed exits non-zero"; fi
psql_app "delete from platform.app_enablements" >/dev/null
$COMPOSE run --rm platform-init >/dev/null 2>&1 || fail "second platform-init"
assert_eq "$(enabled_for hello)" "" "a later platform-init does not hand a removed enablement back"
cli_run catalog-sync >/dev/null

# A restarted worker must fail a stale request but leave the container of a registered app alone.
CID=$(hello_container); [ -n "$CID" ] || fail "app-hello not running before the stale-request check"
R9=$(psql_app "insert into platform.app_requests (app_id, htx_code, action, requested_by, status, started_at) values ('hello', 'LB', 'ENABLE', 'smoke', 'RUNNING', now()) returning id" | sed -n 1p)
start_worker
wait_request "$R9" FAILED "stale ENABLE of an installed app -> FAILED" 30
fresh_tokens
assert_eq "$(hello_container)" "$CID" "restarted worker kept the container of the installed app"
wait_http 200 "hello still answers after the worker restart" -- -H "Authorization: Bearer $TM" "$APP_GW/apps/hello/"
stop_worker
./dxos remove hello >/dev/null && pass "hello removed after the upgrade checks" || fail "remove hello after the upgrade checks"
# The platform without the apps, minus the checks that go through the web (agent, Telegram and Zalo: 42 checks), which
# the CI job "Platform Smoke Test" runs with the web up. An address nothing listens on makes them skip, so the count is
# fixed whatever ran before on this database and the step takes about 3 min instead of 6.
OUT=$(WEB=http://127.0.0.1:9 make platform-smoke 2>&1) || { tail -20 <<<"$OUT" >&2; fail "make platform-smoke after remove"; }
assert_eq "$(grep -c '^PASS' <<<"$OUT")" 167 "platform smoke still gives 167 PASS without apps (web checks skipped)"

echo "apps smoke: all checks passed"
