#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# The no-labs path on a real stack (run last, after make web-up): CI sets DXOS_LABS=1 for every stack job, so without this
# the way a cooperative really runs (labs off) is never tried. It restarts the web with DXOS_LABS empty and checks that the
# autopilot answers (it left labs in Phase 3) while the frozen routes (A12 app requests, MCP tools) still answer 404, then
# restarts the web as it was. Standalone: it is not sourced by smoke-agentic.sh, so no PASS count that CI compares changes.
set -euo pipefail
cd "$(dirname "$0")/../.."
# What the stack had before (the job sets DXOS_LABS=1): read before docker/.env.local is sourced.
LABS_BEFORE="${DXOS_LABS-}"
source platform/tests/lib.sh
source platform/tests/tokens.sh
set -a; source docker/.env.local; set +a

# Restored on any exit, so the steps after this one see the web as they left it.
restart_web() {  # <DXOS_LABS value>; compose reads the value from the environment of this command only
  DXOS_LABS="$1" $COMPOSE up -d --no-deps --force-recreate --wait web
}
restore_web() {
  set +e
  restart_web "$LABS_BEFORE" >/dev/null 2>&1
}
trap restore_web EXIT

echo "[nolabs]"
kc_wait
ensure_user smoke_manager_tc manager TC
MGR="$(user_token smoke_manager_tc)"
[ -n "$MGR" ] || fail "manager token is empty (no-labs smoke)"

restart_web ""
assert_eq "$($COMPOSE exec -T web printenv DXOS_LABS || true)" "" "the web runs with DXOS_LABS empty"

assert_http 200 "GET /api/agent/autopilot answers 200 for the manager without labs" -- \
  -H "Authorization: Bearer $MGR" "$GATEWAY/api/agent/autopilot"
assert_http 404 "POST /api/agent/app-requests is still frozen without labs (404)" -- \
  -X POST -H "Authorization: Bearer $MGR" -H 'Content-Type: application/json' -d '{}' "$GATEWAY/api/agent/app-requests"
assert_http 404 "GET /api/mcp/tools is still frozen without labs (404)" -- \
  -H "Authorization: Bearer $MGR" "$GATEWAY/api/mcp/tools"
echo "no-labs smoke passed"
