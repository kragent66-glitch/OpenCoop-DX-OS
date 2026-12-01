#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Demo data for the dragon fruit cooperative BT ("HTX Thanh Long Hàm Thuận Nam", spec section 5 of
# docs/specs/2026-11-30-dragon-fruit-plugin-design.md): installs the dragon-fruit plugin for BT only, fills it with four orchards, the
# overlapping cycles of orchard A, a lighting log, the markets, codes, prices and a sprayed fungicide (`dragon-fruit seed-demo BT`), then
# publishes cold room readings over MQTT: 24 hourly points per sensor of cold room KL-01 with past timestamps, and one more point per
# sensor stamped "now". KL-01 ends warmer than 8 °C in its last three readings, so the orchard-and-cold-watch worker has a case (it judges
# a reading younger than 60 minutes, so the case lasts one hour after the run; run it shortly before the demo).
#   make demo-seed-dragon-fruit   (run from the repo root; needs the stack with the web (`make web-up`), mosquitto and dxos-ingest (`make platform-up`))
# Re-running is safe: the install and the seed change nothing the second time, and the hourly points sit on the clock-hour grid. Each run
# adds one new "now" point per sensor. DEMO_PASSWORD, when set (make demo-up passes it), is the password given to the three BT accounts.
# Needs a device account BT in DXOS_MQTT_DEVICES of docker/.env.local (BT:<password>); only that one line is read (the file is not run as
# shell), into a variable, and the password is never printed. Without it, or when the broker refuses it, the install and the seed stay and
# the readings are skipped with a message (exit 0).
set -euo pipefail
cd "$(dirname "$0")/../.."

HTX=BT
APP=dragon-fruit
ROOM=KL-01
SENSORS="temperature humidity"
HOURS=24
PROJECT="${COMPOSE_PROJECT_NAME:-docker}"
RUNTIME="docker/runtime/$PROJECT"
DXOS="${SEED_DRAGON_DXOS:-./dxos}"  # a seam for the script test
ENV_FILE="${SEED_DRAGON_ENV_FILE:-docker/.env.local}"
# The route file apisix mounts; the Makefile exports the same value, so a direct run needs it too (compose reads the whole file).
export DXOS_GATEWAY_FILE="${DXOS_GATEWAY_FILE:-../$RUNTIME/gateway/apisix.yaml}"
COMPOSE="docker compose -f docker/docker-compose.yml"

die() { echo "seed-dragon-fruit: $*" >&2; exit 1; }
psql_app() { $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tAc "$1"; }
# The ISO 8601 UTC time of an epoch second: GNU date first, then BSD date.
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }

# One reading of <sensor>, <k> hours before the newest hourly point (k=-1: the point stamped "now"). The temperature stays between 5.6
# and 7.4 °C, then ends at 8.6, 9.0 and 9.2 °C; the humidity stays around 90 %.
value() {  # <sensor> <k>
  awk -v s="$1" -v k="$2" 'BEGIN {
    kk = (k < 0) ? 0 : k
    if (s == "temperature") v = (k == -1) ? 9.2 : (k == 0) ? 9.0 : (k == 1) ? 8.6 : 6.5 + 0.9 * sin(0.4 * kk)
    else v = 90 + 3 * sin(0.3 * kk)
    printf "%.2f", v }'
}

skip_readings() {  # <reason>
  echo "[readings] Bỏ qua số đo MQTT của $HTX: $1"
  echo "  Để có số đo: thêm mục '$HTX:<mật khẩu>' vào DXOS_MQTT_DEVICES trong docker/.env.local (cách nhau bằng dấu phẩy với TC, LB và ST), rồi:"
  echo "  - stack phát triển: chạy 'make up-sensors' (tạo lại broker), sau đó 'make demo-seed-dragon-fruit';"
  echo "  - stack bản phát hành (make demo-up): chạy lại 'make demo-up OPENTEA_VERSION=<cùng phiên bản>'."
  echo "  Cài đặt và dữ liệu vườn đã xong."
  exit 0
}

[ -n "$($COMPOSE ps -q --status running postgres)" ] || die "postgres is not running (make platform-up)"
# seed-demo registers the cold room through the core, which is the web.
[ -n "$($COMPOSE ps -q --status running web)" ] || die "web chưa chạy (stack phát triển: make web-up; bản phát hành: make demo-up): lệnh này đăng ký kho lạnh qua lõi, tức là web."

# The base seed (apps/web/prisma/seed.ts) creates BT. A database seeded before BT existed must not run it again, so the same row
# (platform/demo/bt-htx.sql) is added here when it is missing.
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/bt-htx.sql >/dev/null

echo "[accounts]"
"$DXOS" demo accounts ${DEMO_PASSWORD:+--password "$DEMO_PASSWORD"} manager_bt officer_bt farmer_bt

echo "[install $APP for $HTX]"
"$DXOS" install "miniapps/$APP" --htx "$HTX"

echo "[seed-demo $HTX]"
# The image has no shell: the command goes as an exec-form argv.
$COMPOSE -f "$RUNTIME/apps/$APP.compose.yml" exec -T "app-$APP" "/$APP" seed-demo "$HTX"

echo "[readings]"
MQTT_PW=$(sed -n 's/^DXOS_MQTT_DEVICES=//p' "$ENV_FILE" 2>/dev/null | tail -n 1 | sed -e "s/^[\"']//" -e "s/[\"']\$//" | tr ',' '\n' | sed -n "s/^$HTX://p") || true
[ -n "$MQTT_PW" ] || skip_readings "docker/.env.local chưa có tài khoản thiết bị $HTX."
export MQTT_PW
[ -n "$($COMPOSE ps -q --status running mosquitto)" ] || skip_readings "broker mosquitto chưa chạy (stack phát triển: make up-sensors; bản phát hành: chạy lại make demo-up)."
[ -n "$($COMPOSE ps -q --status running dxos-ingest)" ] || skip_readings "dxos-ingest chưa chạy (stack phát triển: make up-sensors; bản phát hành: chạy lại make demo-up)."

NOW=$(date +%s)
NEWEST=$((NOW - NOW % 3600))
OLDEST=$((NEWEST - (HOURS - 1) * 3600))
EXPECTED=$((HOURS * $(wc -w <<<"$SENSORS")))
NOW_EXPECTED=$(wc -w <<<"$SENSORS")
stored() {
  psql_app "select count(*) from telemetry.asset_readings where htx_code='$HTX' and asset_kind='cold_room' and ts between '$(iso "$OLDEST")' and '$(iso "$NEWEST")' and extract(epoch from ts)::bigint % 3600 = 0"
}
stored_now() { psql_app "select count(*) from telemetry.asset_readings where htx_code='$HTX' and asset_kind='cold_room' and ts = '$(iso "$NOW")'"; }

# publish_all [now]: every series in one mosquitto_pub -l each. The password reaches the container by environment, so it is not in the
# `docker compose` command line; inside the container it is an argument of mosquitto_pub (-P), as in seed-shrimp.sh.
publish_all() {
  local sensor k lines
  for sensor in $SENSORS; do
    lines=""
    if [ "${1:-}" = now ]; then
      lines="{\"ts\":\"$(iso "$NOW")\",\"value\":$(value "$sensor" -1)}"$'\n'
    else
      for ((k = HOURS - 1; k >= 0; k--)); do
        lines+="{\"ts\":\"$(iso $((NEWEST - k * 3600)))\",\"value\":$(value "$sensor" "$k")}"$'\n'
      done
    fi
    # shellcheck disable=SC2016  # $1, $2 and $MQTT_PW expand inside the container, on purpose
    printf '%s' "$lines" | $COMPOSE exec -T -e MQTT_PW mosquitto sh -c \
      'exec mosquitto_pub -h localhost -u "$1" -P "$MQTT_PW" -q 1 -t "$2" -l' sh "$HTX" "htx/$HTX/cold_room/$ROOM/$sensor" || return 1
  done
}

# The ingest worker caches the asset kinds for 30 s, so right after an install the first messages can be rejected: publish every 5 s,
# at most 12 rounds, until every hourly point is stored. The key (cooperative, kind, asset, sensor, ts) makes repeats one row.
for _ in $(seq 1 12); do
  [ "$(stored)" -ge "$EXPECTED" ] && break
  publish_all || skip_readings "broker từ chối tài khoản $HTX (mật khẩu trong docker/.env.local khác mật khẩu broker đang chạy)."
  sleep 5
done
[ "$(stored)" -ge "$EXPECTED" ] || die "only $(stored) of $EXPECTED hourly readings were stored after 12 rounds (is dxos-ingest healthy? see telemetry.ingest_rejects)"
for _ in $(seq 1 6); do
  publish_all now || skip_readings "broker từ chối tài khoản $HTX."
  sleep 5
  [ "$(stored_now)" -ge "$NOW_EXPECTED" ] && break
done
[ "$(stored_now)" -ge "$NOW_EXPECTED" ] || die "only $(stored_now) of $NOW_EXPECTED current readings were stored (see telemetry.ingest_rejects)"
echo "readings: $EXPECTED hourly and $NOW_EXPECTED current readings stored for $HTX cold room $ROOM (up to $(iso "$NOW")); it ends above 8 °C"
