#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Demo data for the shrimp cooperative ST ("HTX Nuôi Tôm Sóc Trăng"): installs the shrimp-farm plugin for ST only, fills it with
# ponds, feeding entries and two harvest lots (`shrimp-farm seed-demo ST`), then publishes 24 hourly readings per sensor per pond
# over MQTT with past timestamps. Pond B1 ends with dissolved oxygen under 4 mg/L, so the pond-watch worker has a case.
#   make demo-seed-shrimp        (run from the repo root; needs the stack, mosquitto and dxos-ingest: `make up-sensors`)
# Re-running is safe: the install and the seed change nothing the second time, and the readings sit on the clock-hour grid, so a rerun
# in the same hour stores nothing new (a later run adds the hours since, which keeps the demo current).
# Needs a device account ST in DXOS_MQTT_DEVICES of docker/.env.local (ST:<password>); the password is read into a variable and never
# printed. The cooperative ST comes from the base seed, or is added here when the database is older than ST.
set -euo pipefail
cd "$(dirname "$0")/../.."

HTX=ST
APP=shrimp-farm
PONDS="A1 A2 B1"
SENSORS="dissolved_oxygen ph salinity water_temp"
HOURS=24
PROJECT="${COMPOSE_PROJECT_NAME:-docker}"
RUNTIME="docker/runtime/$PROJECT"
# The route file apisix mounts; the Makefile exports the same value, so a direct run needs it too (compose reads the whole file).
export DXOS_GATEWAY_FILE="${DXOS_GATEWAY_FILE:-../$RUNTIME/gateway/apisix.yaml}"
COMPOSE="docker compose -f docker/docker-compose.yml"

die() { echo "seed-shrimp: $*" >&2; exit 1; }
psql_app() { $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -tAc "$1"; }
# The ISO 8601 UTC time of an epoch second: GNU date first, then BSD date.
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
# One reading of sensor <name> of pond number <p> (0, 1, 2), <k> hours before the newest point. B1 (p=2) runs low on oxygen at the end.
value() {  # <pond index> <sensor> <k> <pond code>
  awk -v p="$1" -v s="$2" -v k="$3" -v code="$4" 'BEGIN {
    if (s == "dissolved_oxygen") {
      if (code == "B1") v = (k == 0) ? 3.2 : (k == 1) ? 3.6 : 5.2 - 0.02 * k
      else v = 5.8 + 0.7 * sin(0.5 * k + p)
    } else if (s == "ph") v = 7.9 + 0.2 * sin(0.4 * k + p)
    else if (s == "salinity") v = 18 + 1.5 * sin(0.3 * k + p)
    else v = 29 + 1.5 * sin(0.26 * k + p)
    printf "%.2f", v }'
}

[ -n "$($COMPOSE ps -q --status running postgres)" ] || die "postgres is not running (make platform-up)"
[ -n "$($COMPOSE ps -q --status running mosquitto)" ] || die "mosquitto is not running (make up-sensors)"
[ -n "$($COMPOSE ps -q --status running dxos-ingest)" ] || die "dxos-ingest is not running (make up-sensors)"
# The base seed (apps/web/prisma/seed.ts, from demo-cooperatives.ts) creates ST. On a database seeded before ST existed it must not run
# again (it rebuilds the TC lot A3 and breaks the demo data on top), so the same profile row is added here when it is missing.
psql_app "insert into htx_profiles (id, htx_code, name, address, contact_phone, crop_types, enabled_packs, updated_at)
  values ('htx_st', '$HTX', 'HTX Nuôi Tôm Sóc Trăng', 'Xã Long Phú, Huyện Long Phú, Tỉnh Sóc Trăng', '0900300000', ARRAY['Tôm thẻ chân trắng'], '{}', now())
  on conflict (htx_code) do nothing" >/dev/null
# The broker password of ST: in a subshell, so the other variables of the file are not kept.
# shellcheck disable=SC1091  # the file is the owner's, not in the repo
MQTT_PW=$(set -a; source docker/.env.local >/dev/null 2>&1 || true; printf '%s' "${DXOS_MQTT_DEVICES:-}" | tr ',' '\n' | sed -n "s/^$HTX://p")
[ -n "$MQTT_PW" ] || die "DXOS_MQTT_DEVICES of docker/.env.local has no $HTX device: add $HTX:<password> and recreate mosquitto (docker compose up -d --force-recreate mosquitto)"
export MQTT_PW

echo "[accounts]"
./dxos demo accounts manager_st officer_st farmer_st
echo "[install $APP for $HTX]"
./dxos install "miniapps/$APP" --htx "$HTX"
echo "[seed-demo $HTX]"
# The image has no shell: the command goes as an exec-form argv.
$COMPOSE -f "$RUNTIME/apps/$APP.compose.yml" exec -T "app-$APP" "/$APP" seed-demo "$HTX"

echo "[readings]"
NOW=$(date +%s)
NEWEST=$((NOW - NOW % 3600))
OLDEST=$((NEWEST - (HOURS - 1) * 3600))
EXPECTED=$((HOURS * $(wc -w <<<"$PONDS") * $(wc -w <<<"$SENSORS")))
stored() {
  psql_app "select count(*) from telemetry.asset_readings where htx_code='$HTX' and asset_kind='pond' and ts between '$(iso "$OLDEST")' and '$(iso "$NEWEST")'"
}
publish_all() {
  local idx=0 pond sensor k lines
  for pond in $PONDS; do
    for sensor in $SENSORS; do
      lines=""
      for ((k = HOURS - 1; k >= 0; k--)); do
        lines+="{\"ts\":\"$(iso $((NEWEST - k * 3600)))\",\"value\":$(value "$idx" "$sensor" "$k" "$pond")}"$'\n'
      done
      # shellcheck disable=SC2016  # $1, $2 and $MQTT_PW expand inside the container, on purpose
      # -l: one message per line, so one connection per series. The password goes in by environment, not by argv.
      printf '%s' "$lines" | $COMPOSE exec -T -e MQTT_PW mosquitto sh -c \
        'exec mosquitto_pub -h localhost -u "$1" -P "$MQTT_PW" -q 1 -t "$2" -l' sh "$HTX" "htx/$HTX/pond/$pond/$sensor" \
        || die "publish to htx/$HTX/pond/$pond/$sensor failed"
    done
    idx=$((idx + 1))
  done
}
# The ingest worker caches the asset kinds for 30 s, so right after an install the first messages can be rejected: publish the same
# series every 5 s, for up to 60 s, until every one is stored. The key (cooperative, kind, asset, sensor, ts) makes repeats one row.
for _ in $(seq 1 12); do
  [ "$(stored)" -ge "$EXPECTED" ] && break
  publish_all
  sleep 5
done
[ "$(stored)" -ge "$EXPECTED" ] || die "only $(stored) of $EXPECTED readings were stored within 60 s (is dxos-ingest healthy? see telemetry.ingest_rejects)"
echo "readings: $EXPECTED stored for $HTX ($(iso "$OLDEST") to $(iso "$NEWEST")); pond B1 ends under 4 mg/L dissolved oxygen"
