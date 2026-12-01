#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Demo data for the rice cooperative MX ("HTX Lúa Tôm Mỹ Xuyên", spec section 4.7 of
# docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md): adds the cooperative and its three households when the database has none,
# installs the rice-coop plugin for MX only and fills it (`rice-coop seed-demo MX`): four plots (two on AWD, two rice-shrimp), two seasons,
# four plantings, ten days of AWD readings for R1 and R2, four input entries and one harvest lot. The tillering stage of R2 is due tomorrow
# and there is no reading for today, whatever day the demo runs. There are no sensors, so nothing is published over MQTT.
#   make demo-seed-rice   (run from the repo root; needs the stack with the web: `make web-up`)
# Re-running is safe: the install and the seed change nothing the second time. DEMO_PASSWORD, when set (make demo-up passes it), is the
# password given to the three MX accounts, as for the TC ones. The script does not turn the AI layer on: when it is off for MX, one line at
# the end names the two commands the operator runs.
set -euo pipefail
cd "$(dirname "$0")/../.."

HTX=MX
APP=rice-coop
PROJECT="${COMPOSE_PROJECT_NAME:-docker}"
RUNTIME="docker/runtime/$PROJECT"
DXOS="${SEED_RICE_DXOS:-./dxos}"  # a seam for the script test
# The route file apisix mounts; the Makefile exports the same value, so a direct run needs it too (compose reads the whole file).
export DXOS_GATEWAY_FILE="${DXOS_GATEWAY_FILE:-../$RUNTIME/gateway/apisix.yaml}"
COMPOSE="docker compose -f docker/docker-compose.yml"

die() { echo "seed-rice: $*" >&2; exit 1; }
psql_app() { $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tAc "$1"; }

# The season-watch worker and an approved action run only for a cooperative with the agent on: say so when it is off (the owner's choice, never done here).
agent_note() {
  [ "$(psql_app "select count(*) from platform.agent_settings where htx_code='$HTX' and enabled" 2>/dev/null || echo 0)" != 0 ] && return 0
  echo "[agent] Lớp AI chưa bật cho $HTX nên worker season-watch chưa đề xuất gì. Để có đề xuất nhắc mốc thời vụ: './dxos agent enable $HTX' và './dxos apps actor enable' (stack nhỏ: 'make up-agent' trước)."
}

[ -n "$($COMPOSE ps -q --status running postgres)" ] || die "postgres is not running (make platform-up)"
# seed-demo reads the households through the core, which is the web.
[ -n "$($COMPOSE ps -q --status running web)" ] || die "web chưa chạy (stack phát triển: make web-up; bản phát hành: make demo-up): lệnh này đọc nông hộ qua lõi, tức là web."
# MX is not in the base seed: the cooperative and its three households (platform/demo/mx-htx.sql) are added when they are missing.
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/mx-htx.sql >/dev/null

echo "[accounts]"
# demo accounts creates a missing user without a password unless --password is given; the password goes to ./dxos as the Makefile gives it.
"$DXOS" demo accounts ${DEMO_PASSWORD:+--password "$DEMO_PASSWORD"} manager_mx officer_mx farmer_mx
echo "[install $APP for $HTX]"
"$DXOS" install "miniapps/$APP" --htx "$HTX"
echo "[seed-demo $HTX]"
# The image has no shell: the command goes as an exec-form argv.
$COMPOSE -f "$RUNTIME/apps/$APP.compose.yml" exec -T "app-$APP" "/$APP" seed-demo "$HTX"
agent_note
