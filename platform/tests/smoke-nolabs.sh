#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# The no-labs path on a real stack (run last, after make web-up): CI sets DXOS_LABS=1 for every stack job, so without this
# the way a cooperative really runs (labs off) is never tried. It restarts the web with DXOS_LABS empty and asks the web itself
# (not the gateway: it has no route for the user API, and a gateway 404 would pass for any value of the flag) as a signed-in
# manager: the autopilot answers (it left labs in Phase 3) and so do the A12 app requests (they left in 1.45.0), while the MCP
# tool list still answers the web's own "Tính năng này chưa mở" 404. Then it restarts the web as it was. Standalone: it is not sourced by smoke-agentic.sh,
# so no PASS count that CI compares changes. It must stay the LAST step of the job: the restart gives the web the job's own
# environment, so a step-level variable of an earlier step (the Start Web step's DXOS_APP_PUBLIC_LIMIT) is not carried over.
set -euo pipefail
cd "$(dirname "$0")/../.."
# What the stack had before (the job sets DXOS_LABS=1): read before docker/.env.local is sourced.
LABS_BEFORE="${DXOS_LABS-}"
source platform/tests/lib.sh
source platform/tests/tokens.sh
source platform/tests/lib-telegram.sh  # web_status_as: a call to the web as a signed-in manager (a session cookie, as a browser)
set -a; source docker/.env.local; set +a

# The web has no healthcheck, so `--wait` returns when the container runs: poll the health route the other smokes use, up to 60 s.
wait_web() {
  local i
  for i in $(seq 1 30); do
    curl -sf -o /dev/null "${WEB:-http://localhost:3000}/api/health" && return 0
    sleep 2
  done
  return 1
}
restart_web() {  # <DXOS_LABS value>; compose reads the value from the environment of this command only
  DXOS_LABS="$1" $COMPOSE up -d --no-deps --force-recreate --wait web
  wait_web
}
# Restored on any exit, so the steps after this one see the web as they left it; a failed restore is reported, not hidden.
restore_web() {
  local status=$?
  set +e
  restart_web "$LABS_BEFORE" >/dev/null 2>&1 || echo "WARN: the web could not be restarted and reached with DXOS_LABS='$LABS_BEFORE'" >&2
  exit $status
}
trap restore_web EXIT

# The web's own answer of a frozen route: status 404 and the body of labsNotFound(), not a gateway or framework 404.
assert_frozen() {  # <path> <method> <message>
  local got; got="$(web_status_as smoke_manager_tc TC "$1" "$2" body)"
  case "$got" in
    "404 "*'"code":"NOT_FOUND"'*'chưa mở'*) pass "$3" ;;
    *) fail "$3 (expected the web's 404 'Tính năng này chưa mở', got '$got')" ;;
  esac
}

echo "[nolabs]"
kc_wait
ensure_user smoke_manager_tc manager TC

# Control, with labs still on: the frozen route is open, so the 404 below is the flag and not a missing route.
case "$(web_status_as smoke_manager_tc TC /api/mcp/tools GET body)" in
  *'chưa mở'*) fail "the MCP tool route is frozen while DXOS_LABS=$LABS_BEFORE (the control is wrong)" ;;
  *) pass "control: the MCP tool route is not the frozen 404 while labs is on" ;;
esac

restart_web "" || fail "the web did not answer /api/health within 60 s after the restart"
assert_eq "$($COMPOSE exec -T web printenv DXOS_LABS || true)" "" "the web runs with DXOS_LABS empty"

assert_eq "$(web_status_as smoke_manager_tc TC /api/agent/autopilot)" "200" "GET /api/agent/autopilot answers 200 for the manager without labs"
# A12 left labs in 1.45.0: an empty body is refused by validation (400/422), never by the labs 404.
case "$(web_status_as smoke_manager_tc TC /api/agent/app-requests POST body)" in
  *'chưa mở'*|404*) fail "POST /api/agent/app-requests is still frozen without labs" ;;
  *) pass "POST /api/agent/app-requests is open without labs (not the web's 404)" ;;
esac
assert_frozen /api/mcp/tools GET "GET /api/mcp/tools is still frozen without labs (the web's own 404)"
echo "no-labs smoke passed"
