#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Demo data for the shrimp cooperative ST ("HTX Nuôi Tôm Sóc Trăng"): installs the shrimp-farm plugin for ST only, fills it with
# ponds, feeding entries and two harvest lots (`shrimp-farm seed-demo ST`), then publishes readings over MQTT: 24 hourly points per
# sensor per pond with past timestamps, and one more point per sensor stamped "now" (to the second). Pond B1 ends with dissolved oxygen
# under 4 mg/L in its last three readings, so the pond-watch worker has a case (it judges the last 60 minutes, so the case lasts one hour
# after the run; run it shortly before the demo).
#   make demo-seed-shrimp        (run from the repo root; needs the stack with the web (`make web-up`), mosquitto and dxos-ingest (`make platform-up` starts them))
# Re-running is safe: the install and the seed change nothing the second time, and the hourly points sit on the clock-hour grid, so a
# rerun in the same hour stores no new hourly point. Each run adds one new "now" point per sensor and pond (that is how the demo stays
# current). DEMO_PASSWORD, when set (make demo-up passes it), is the password given to the three ST accounts, as for the TC ones.
# Needs a device account ST in DXOS_MQTT_DEVICES of docker/.env.local (ST:<password>); only that one line is read (the file is not run as
# shell), into a variable, and the password is never printed. Without it, or when the broker refuses it, the install and the seed stay and
# the readings are skipped with a message (exit 0). The script does not turn the AI layer on: when it is off for ST, one line at the end
# names the two commands the operator runs.
set -euo pipefail
cd "$(dirname "$0")/../.."

HTX=ST
APP=shrimp-farm
PONDS="A1 A2 B1"
SENSORS="dissolved_oxygen ph salinity water_temp"
HOURS=24
PROJECT="${COMPOSE_PROJECT_NAME:-docker}"
RUNTIME="docker/runtime/$PROJECT"
DXOS="${SEED_SHRIMP_DXOS:-./dxos}"  # a seam for the script test
ENV_FILE="${SEED_SHRIMP_ENV_FILE:-docker/.env.local}"
# The route file apisix mounts; the Makefile exports the same value, so a direct run needs it too (compose reads the whole file).
export DXOS_GATEWAY_FILE="${DXOS_GATEWAY_FILE:-../$RUNTIME/gateway/apisix.yaml}"
COMPOSE="docker compose -f docker/docker-compose.yml"

die() { echo "seed-shrimp: $*" >&2; exit 1; }
psql_app() { $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tAc "$1"; }
# The ISO 8601 UTC time of an epoch second: GNU date first, then BSD date.
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
# One reading of sensor <name> of pond number <p> (0, 1, 2), <k> hours before the newest hourly point (k=-1: the point stamped "now").
# B1 (p=2) runs low on oxygen at the end: 3.6, 3.2 and 3.4 in its last three readings.
value() {  # <pond index> <sensor> <k> <pond code>
  awk -v p="$1" -v s="$2" -v k="$3" -v code="$4" 'BEGIN {
    kk = (k < 0) ? 0 : k
    if (s == "dissolved_oxygen") {
      if (code == "B1") v = (k == -1) ? 3.4 : (k == 0) ? 3.2 : (k == 1) ? 3.6 : 5.2 - 0.02 * k
      else v = 5.8 + 0.7 * sin(0.5 * kk + p)
    } else if (s == "ph") v = 7.9 + 0.2 * sin(0.4 * kk + p)
    else if (s == "salinity") v = 18 + 1.5 * sin(0.3 * kk + p)
    else v = 29 + 1.5 * sin(0.26 * kk + p)
    printf "%.2f", v }'
}

# The pond-watch worker and an approved action run only for a cooperative with the agent on: say so when it is off (the owner's choice, never done here).
agent_note() {
  [ "$(psql_app "select count(*) from platform.agent_settings where htx_code='$HTX' and enabled" 2>/dev/null || echo 0)" != 0 ] && return 0
  echo "[agent] Lớp AI chưa bật cho $HTX nên worker pond-watch chưa đề xuất gì. Để có đề xuất oxy thấp: './dxos agent enable $HTX' và './dxos apps actor enable' (stack nhỏ: 'make up-agent' trước)."
}

# Without a broker account the readings cannot be published: say how to add it, and leave the rest of the demo as it is.
skip_readings() {  # <reason>
  echo "[readings] Bỏ qua số đo MQTT của $HTX: $1"
  echo "  Để có số đo: thêm mục '$HTX:<mật khẩu>' vào DXOS_MQTT_DEVICES trong docker/.env.local (cách nhau bằng dấu phẩy với TC và LB), rồi:"
  echo "  - stack phát triển: chạy 'make up-sensors' (tạo lại broker), sau đó 'make demo-seed-shrimp';"
  echo "  - stack bản phát hành (make demo-up): chạy lại 'make demo-up OPENTEA_VERSION=<cùng phiên bản>', không dùng 'make up-sensors' vì nó dùng tệp compose phát triển."
  echo "  Cài đặt và dữ liệu ao đã xong."
  agent_note
  exit 0
}

[ -n "$($COMPOSE ps -q --status running postgres)" ] || die "postgres is not running (make platform-up)"
# seed-demo registers the ponds through the core, which is the web.
[ -n "$($COMPOSE ps -q --status running web)" ] || die "web chưa chạy (stack phát triển: make web-up; bản phát hành: make demo-up): lệnh này đăng ký ao qua lõi, tức là web."
# The base seed (apps/web/prisma/seed.ts) creates ST. A database seeded before ST existed must not run it again (it rebuilds the TC lot A3
# and breaks the demo data on top), so the same row (platform/demo/st-htx.sql) is added here when it is missing.
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/st-htx.sql >/dev/null

echo "[accounts]"
# demo accounts creates a missing user without a password unless --password is given; the password goes to ./dxos as the Makefile gives it.
"$DXOS" demo accounts ${DEMO_PASSWORD:+--password "$DEMO_PASSWORD"} manager_st officer_st farmer_st
echo "[install $APP for $HTX]"
"$DXOS" install "miniapps/$APP" --htx "$HTX"
echo "[seed-demo $HTX]"
# The image has no shell: the command goes as an exec-form argv.
$COMPOSE -f "$RUNTIME/apps/$APP.compose.yml" exec -T "app-$APP" "/$APP" seed-demo "$HTX"

echo "[readings]"
# The broker password of ST: only the last DXOS_MQTT_DEVICES line is read (the owner's file is not run as shell), quotes stripped.
MQTT_PW=$(sed -n 's/^DXOS_MQTT_DEVICES=//p' "$ENV_FILE" 2>/dev/null | tail -n 1 | sed -e "s/^[\"']//" -e "s/[\"']\$//" | tr ',' '\n' | sed -n "s/^$HTX://p") || true
[ -n "$MQTT_PW" ] || skip_readings "docker/.env.local chưa có tài khoản thiết bị $HTX."
export MQTT_PW
[ -n "$($COMPOSE ps -q --status running mosquitto)" ] || skip_readings "broker mosquitto chưa chạy (stack phát triển: make up-sensors; bản phát hành: chạy lại make demo-up)."
[ -n "$($COMPOSE ps -q --status running dxos-ingest)" ] || skip_readings "dxos-ingest chưa chạy (stack phát triển: make up-sensors; bản phát hành: chạy lại make demo-up)."
NOW=$(date +%s)
NEWEST=$((NOW - NOW % 3600))
OLDEST=$((NEWEST - (HOURS - 1) * 3600))
EXPECTED=$((HOURS * $(wc -w <<<"$PONDS") * $(wc -w <<<"$SENSORS")))
NOW_EXPECTED=$(($(wc -w <<<"$PONDS") * $(wc -w <<<"$SENSORS")))
stored() {
  psql_app "select count(*) from telemetry.asset_readings where htx_code='$HTX' and asset_kind='pond' and ts between '$(iso "$OLDEST")' and '$(iso "$NEWEST")' and extract(epoch from ts)::bigint % 3600 = 0"  # the hour grid only: earlier runs' "now" points do not count
}
stored_now() { psql_app "select count(*) from telemetry.asset_readings where htx_code='$HTX' and asset_kind='pond' and ts = '$(iso "$NOW")'"; }
# publish_all [now]: every series in one mosquitto_pub -l each (one message per line). Returns 1 when the broker refuses the publish.
# The password reaches the container by environment, so it is not in the `docker compose` command line. Inside the container it is an
# argument of mosquitto_pub (-P); on a Linux host the arguments of that process are visible in the host's process list while it runs,
# as with the existing smoke-dataops.sh.
publish_all() {
  local idx=0 pond sensor k lines
  for pond in $PONDS; do
    for sensor in $SENSORS; do
      lines=""
      if [ "${1:-}" = now ]; then
        lines="{\"ts\":\"$(iso "$NOW")\",\"value\":$(value "$idx" "$sensor" -1 "$pond")}"$'\n'
      else
        for ((k = HOURS - 1; k >= 0; k--)); do
          lines+="{\"ts\":\"$(iso $((NEWEST - k * 3600)))\",\"value\":$(value "$idx" "$sensor" "$k" "$pond")}"$'\n'
        done
      fi
      # shellcheck disable=SC2016  # $1, $2 and $MQTT_PW expand inside the container, on purpose
      printf '%s' "$lines" | $COMPOSE exec -T -e MQTT_PW mosquitto sh -c \
        'exec mosquitto_pub -h localhost -u "$1" -P "$MQTT_PW" -q 1 -t "$2" -l' sh "$HTX" "htx/$HTX/pond/$pond/$sensor" || return 1
    done
    idx=$((idx + 1))
  done
}
# The ingest worker caches the asset kinds for 30 s, so right after an install the first messages can be rejected: publish the same
# series every 5 s, at most 12 rounds (each round is 12 publishes plus the 5 s, so a few minutes in all), until every one is stored.
# The key (cooperative, kind, asset, sensor, ts) makes repeats one row.
for _ in $(seq 1 12); do
  [ "$(stored)" -ge "$EXPECTED" ] && break
  publish_all || skip_readings "broker từ chối tài khoản $HTX (mật khẩu trong docker/.env.local khác mật khẩu broker đang chạy)."
  sleep 5
done
[ "$(stored)" -ge "$EXPECTED" ] || die "only $(stored) of $EXPECTED hourly readings were stored after 12 rounds (is dxos-ingest healthy? see telemetry.ingest_rejects)"
# The "now" points last, when the asset kinds are surely known: one per sensor and pond, up to 6 rounds of 5 s.
for _ in $(seq 1 6); do
  publish_all now || skip_readings "broker từ chối tài khoản $HTX."
  sleep 5
  [ "$(stored_now)" -ge "$NOW_EXPECTED" ] && break
done
[ "$(stored_now)" -ge "$NOW_EXPECTED" ] || die "only $(stored_now) of $NOW_EXPECTED current readings were stored (see telemetry.ingest_rejects)"
echo "readings: $EXPECTED hourly and $NOW_EXPECTED current readings stored for $HTX (up to $(iso "$NOW")); pond B1 ends under 4 mg/L dissolved oxygen"
agent_note
