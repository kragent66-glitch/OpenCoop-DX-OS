#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Mini-app actions (M9) for TC with tea-shop: two products with stock 40 and no orders make the agent file two open
# app.tea-shop.promotion.create proposals; the manager approves one from the stub's recorded keyboard, the web runs the
# app's own action as the approver, and the promotion row and the public price follow. Removing the app expires the
# other open proposal (test 16). Sourced by smoke-agentic.sh after smoke-autopilot.sh, which left the owner linked and the
# relay up; it does not run on its own. It adds no PASS line to make platform-smoke, so smoke-apps.sh keeps its count.

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "smoke-app-actions.sh runs only from platform/tests/smoke-agentic.sh" >&2
  exit 2
fi

if [ "${WEB_UP:-0}" != "1" ]; then
  echo "SKIP: app actions smoke needs the web (run make web-up && SMOKE_REQUIRE_WEB=1 bash platform/tests/smoke-agentic.sh)"
  return 0
fi

echo "[app actions]"
M9_T0=$(psql_app "select now()")
M9_RUN=$(python3 -c 'import uuid; print(uuid.uuid4().hex[:8])')
M9_KIND="app.tea-shop.promotion.create"
M9_WAS_INSTALLED=$(./dxos list 2>/dev/null | grep -c 'tea-shop' || true)
# The shrimp-farm block at the end changes the app and the ST agent. A stack that already has shrimp-farm (its data would be purged) skips the
# block altogether; otherwise the ST agent is put back as it was (disabled again when it was not enabled before).
M9S_WAS_INSTALLED=$(./dxos list 2>/dev/null | cut -f1 | grep -cx 'shrimp-farm' || true)
M9S_AGENT_WAS=$(psql_app "select count(*) from platform.agent_settings where htx_code='ST' and enabled" 2>/dev/null || echo 0)

# Restores what this smoke changed: its products and promotions, the app proposals, runs and messages, and the app itself
# (installed again when it was installed before, as the app smoke does). The EXIT trap of smoke-autopilot is replaced,
# so this one chains it after its own cleanup.
app_actions_cleanup() {
  local rows="select id from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND'"
  psql_app "delete from platform.telegram_outbox where proposal_id in ($rows)" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_conversations where proposal_id in ($rows)" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND'" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_runs where htx_code='TC' and agent='app:tea-shop' and started_at >= '$M9_T0'" >/dev/null 2>&1 || true
  ./dxos remove tea-shop --purge >/dev/null 2>&1 || true
  # The shrimp-farm block below (it runs only when the app was not installed): its proposals, runs, the notifications it caused, the
  # memberships it added (the one inserted by hand and the one the web syncs for smoke_manager_st) and the app (the audit history stays).
  if [ "$M9S_WAS_INSTALLED" = "0" ]; then
    local srows="select id from platform.agent_proposals where htx_code='ST' and kind='app.shrimp-farm.notify_low_oxygen'"
    psql_app "delete from platform.telegram_outbox where proposal_id in ($srows)" >/dev/null 2>&1 || true
    psql_app "delete from platform.telegram_conversations where proposal_id in ($srows)" >/dev/null 2>&1 || true
    psql_app "delete from platform.agent_proposals where htx_code='ST' and kind='app.shrimp-farm.notify_low_oxygen'" >/dev/null 2>&1 || true
    psql_app "delete from platform.agent_runs where htx_code='ST' and agent='app:shrimp-farm' and started_at >= '$M9_T0'" >/dev/null 2>&1 || true
    psql_app "delete from telemetry.alert_state where htx_code='ST' and asset_type='pond'" >/dev/null 2>&1 || true  # else a rerun within 15 minutes is debounced
    psql_app "delete from notifications where title = 'Ao B1 thiếu oxy' and created_at >= '$M9_T0'" >/dev/null 2>&1 || true
    psql_app "delete from platform.app_notifications where app_id='shrimp-farm' and htx_code='ST' and created_at >= '$M9_T0'" >/dev/null 2>&1 || true
    psql_app "delete from htx_memberships where htx_profile_id = (select id from htx_profiles where htx_code='ST') and created_at >= '$M9_T0'" >/dev/null 2>&1 || true
    [ "$M9S_AGENT_WAS" != "0" ] || ./dxos agent disable ST >/dev/null 2>&1 || true
    ./dxos remove shrimp-farm --purge >/dev/null 2>&1 || true
  fi
  if [ "$M9_WAS_INSTALLED" != "0" ]; then ./dxos install miniapps/tea-shop >/dev/null 2>&1 || true; fi
}
trap 'app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT

# The agent stays stopped while the products are seeded (lesson 5 of M4); it restarts after them.
$COMPOSE stop dxos-agent >/dev/null

# A clean tea-shop with the app kit's actor client switched on (idempotent).
./dxos apps actor enable >/dev/null || fail "./dxos apps actor enable failed"
./dxos remove tea-shop --purge >/dev/null 2>&1 || true
./dxos install miniapps/tea-shop >/dev/null || fail "./dxos install miniapps/tea-shop failed (app actions smoke)"
pass "tea-shop is installed with its agent block"
psql_app "delete from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND'" >/dev/null

# Two products in stock with no order lines: the suggestion rule (stock >= 20, nothing sold in 21 days) fits both.
M9_SELL=$(psql_app "insert into app_tea_shop.products (htx_code, name, pack, price_vnd, stock) values ('TC', 'Kiểm thử M9 bán $M9_RUN', '200 g', 100000, 40) returning id" | head -n 1)
M9_KEEP=$(psql_app "insert into app_tea_shop.products (htx_code, name, pack, price_vnd, stock) values ('TC', 'Kiểm thử M9 giữ $M9_RUN', '200 g', 100000, 40) returning id" | head -n 1)
[ -n "$M9_SELL" ] && [ -n "$M9_KEEP" ] || fail "the tea-shop products were not seeded"

$COMPOSE up -d --no-deps --force-recreate dxos-agent >/dev/null
wait_psql "select count(*) from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND' and status='proposed' and payload->>'product_id' in ('$M9_SELL', '$M9_KEEP')" "2" 120 \
  || fail "the agent filed no two open $M9_KIND proposals within 240 s (does it read the app's suggestions?)"
pass "the agent files an open app.tea-shop.promotion.create proposal for each product in stock"
assert_eq "$(psql_app "select agent || ':' || risk from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND' and payload->>'product_id'='$M9_SELL'")" \
  "app:tea-shop:medium" "the proposal comes from the app agent with the manifest's risk"

# The manager approves one from the button the stub recorded; the web calls the app as the approver.
M9_PROPOSAL=$(psql_app "select id from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND' and status='proposed' and payload->>'product_id'='$M9_SELL'")
approve_by_telegram app-action "$M9_PROPOSAL"
assert_eq "$(psql_app "select status || ':' || decision_channel from platform.agent_proposals where id='$M9_PROPOSAL'")" \
  "executed:telegram" "the app action is executed only after the Telegram approval"
assert_eq "$(psql_app "select count(*) from app_tea_shop.promotions where product_id='$M9_SELL' and discount_pct=10")" "1" \
  "the promotion row exists with the suggested discount"
assert_eq "$(psql_app "select count(*) from app_tea_shop.promotions where product_id='$M9_KEEP'")" "0" "the other product has no promotion"
M9_PUBLIC="$($COMPOSE exec -T web node -e '
fetch("http://apisix:9081/apps/tea-shop/public/TC").then(async (res) => {
  if (!res.ok) { console.error("status " + res.status); process.exit(1); }
  process.stdout.write(await res.text());
}).catch((err) => { console.error(err); process.exit(1); });')" || fail "the public tea-shop page did not answer"
printf '%s' "$M9_PUBLIC" | python3 -c '
import re, sys
text = re.sub(r"<[^>]+>", " ", sys.stdin.read())
sys.exit(0 if re.search(r"90[.,]?000", text) else 1)' \
  && pass "the public price of the product includes the promotion (90000 for 100000 at 10%)" \
  || fail "the public tea-shop page does not show the promoted price"

# Test 16: removing the app expires the proposal that is still open, and nothing of it can run any more.
assert_eq "$(psql_app "select status from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND' and payload->>'product_id'='$M9_KEEP'")" \
  "proposed" "the second proposal is still open before the app is removed"
./dxos remove tea-shop >/dev/null || fail "./dxos remove tea-shop failed"
assert_eq "$(psql_app "select status from platform.agent_proposals where htx_code='TC' and kind='$M9_KIND' and payload->>'product_id'='$M9_KEEP'")" \
  "expired" "test 16: the open proposal of the removed app is expired"

# Acceptance item 3 of the phase 1 spec (2026-11-30, section 7), the same chain for shrimp-farm and cooperative ST: a fresh low-oxygen
# reading of a pond, the agent's worker run at its start, the proposal app.shrimp-farm.notify_low_oxygen, the manager's approval through
# the web (as the app's actor), and the notification the app sends to the managers of ST.
echo "[app actions: shrimp-farm]"
if [ "$M9S_WAS_INSTALLED" != "0" ]; then
  echo "SKIP: shrimp-farm is installed on this stack, and this block would purge its data (run it on a clean stack)"
  return 0
fi
M9S_KIND="app.shrimp-farm.notify_low_oxygen"
M9S_DEVICES_PW=$(printf '%s' "${DXOS_MQTT_DEVICES:-}" | tr ',' '\n' | sed -n 's/^ST://p')  # from docker/.env.local, loaded by smoke-agentic.sh
[ -n "$M9S_DEVICES_PW" ] || fail "DXOS_MQTT_DEVICES of docker/.env.local has no ST device"
$COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/demo/st-htx.sql >/dev/null || fail "platform/demo/st-htx.sql did not load"
ensure_user smoke_manager_st manager ST
# The core notifies the members of the cooperative (htx_memberships); the smoke's manager is one, with an id of its own.
psql_app "insert into htx_memberships (id, keycloak_user_id, htx_profile_id, roles, updated_at)
  values ('hm_smoke_st_manager', 'smoke-st-manager', (select id from htx_profiles where htx_code='ST'), '{manager}', now())
  on conflict (keycloak_user_id, htx_profile_id) do update set roles = '{manager}'" >/dev/null
./dxos remove shrimp-farm --purge >/dev/null 2>&1 || true
./dxos install miniapps/shrimp-farm --htx ST >/dev/null || fail "./dxos install miniapps/shrimp-farm --htx ST failed (app actions smoke)"
./dxos agent enable ST >/dev/null || fail "./dxos agent enable ST failed"
M9S_CID=$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-docker}" --filter "label=com.docker.compose.service=app-shrimp-farm")
[ -n "$M9S_CID" ] || fail "app-shrimp-farm is not running"
$COMPOSE -f "docker/runtime/${COMPOSE_PROJECT_NAME:-docker}/apps/shrimp-farm.compose.yml" exec -T app-shrimp-farm /shrimp-farm seed-demo ST >/dev/null \
  || fail "shrimp-farm seed-demo ST failed"
pass "shrimp-farm is installed for ST with its ponds"

# One reading of pond B1 now, under 4 mg/L; the ingest worker caches the asset kinds for 30 s, so repeat the same message (one row by key).
M9S_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
M9S_ROWS="select count(*) from telemetry.asset_readings where htx_code='ST' and asset_kind='pond' and asset_code='B1' and sensor='dissolved_oxygen' and ts = '$M9S_TS'"
for _ in $(seq 1 12); do
  SF_PW="$M9S_DEVICES_PW" $COMPOSE exec -T -e SF_PW mosquitto sh -c 'exec mosquitto_pub -h localhost -u ST -P "$SF_PW" -q 1 -t "$1" -m "$2"' sh \
    htx/ST/pond/B1/dissolved_oxygen "{\"ts\":\"$M9S_TS\",\"value\":3.0}" || fail "ST publish failed"
  sleep 5
  [ "$(psql_app "$M9S_ROWS")" = 1 ] && break
done
assert_eq "$(psql_app "$M9S_ROWS")" 1 "a dissolved oxygen reading of 3.0 mg/L for pond B1 of ST is stored"

# The agent runs every app worker once when it starts.
$COMPOSE up -d --no-deps --force-recreate dxos-agent >/dev/null
wait_psql "select count(*) from platform.agent_proposals where htx_code='ST' and kind='$M9S_KIND' and status='proposed' and payload->>'pond_code'='B1'" "1" 120 \
  || fail "the agent filed no open $M9S_KIND proposal for pond B1 of ST within 240 s"
pass "the agent files an open app.shrimp-farm.notify_low_oxygen proposal for the pond with low oxygen"
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='ST' and kind='$M9S_KIND' and payload->>'pond_code' <> 'B1'")" "0" "no proposal for a pond without low oxygen"
assert_eq "$(psql_app "select agent from platform.agent_proposals where htx_code='ST' and kind='$M9S_KIND' limit 1")" "app:shrimp-farm" "the proposal comes from the app agent"

M9S_PROPOSAL=$(psql_app "select id from platform.agent_proposals where htx_code='ST' and kind='$M9S_KIND' and status='proposed' and payload->>'pond_code'='B1'")
assert_eq "$(zalo_web_status smoke_manager_st manager ST POST "/api/agent/proposals/$M9S_PROPOSAL/decision" '{"decision":"approve"}')" "200" "the manager of ST approves the proposal through the web"
wait_psql "select status from platform.agent_proposals where id='$M9S_PROPOSAL'" "executed" 30 || fail "the approved proposal did not reach 'executed'"
pass "the approved action ran as the app's actor"
assert_eq "$(psql_app "select count(*) from notifications where recipient_id = 'smoke-st-manager' and title = 'Ao B1 thiếu oxy'")" "1" "the manager of ST got the notification of the action"

# Phase 3, event workers: a reading under the alert of pond A1 (dissolved_oxygen below 4) makes the ingest emit an event, the agent hands it to
# the app's worker as its first step, and the proposal comes from an event run, within 90 s. The worker's own 30-minute schedule cannot be the
# cause: the agent started its workers minutes ago, and a scheduled run is due again only 30 minutes after that one.
M9S_EVENT_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
SF_PW="$M9S_DEVICES_PW" $COMPOSE exec -T -e SF_PW mosquitto sh -c 'exec mosquitto_pub -h localhost -u ST -P "$SF_PW" -q 1 -t "$1" -m "$2"' sh \
  htx/ST/pond/A1/dissolved_oxygen "{\"ts\":\"$M9S_EVENT_TS\",\"value\":3.2}" || fail "ST publish for pond A1 failed"
wait_psql "select count(*) from platform.agent_proposals p join platform.agent_runs r on r.id = p.run_id where p.htx_code='ST' and p.kind='$M9S_KIND' and p.status='proposed' and p.payload->>'pond_code'='A1' and r.trigger = 'event'" "1" 45 \
  || { echo "diagnosis: outbox rows of the topic for pond:A1 (latest 3):"
       psql_app "select id, occurred_at from core.outbox where htx_code='ST' and topic='telemetry.reading.threshold_crossed' and subject='pond:A1' order by id desc limit 3"
       echo "diagnosis: alert_state row of pond A1:"
       psql_app "select sensor, direction, last_emitted_at from telemetry.alert_state where htx_code='ST' and asset_code='A1'"
       echo "diagnosis: last agent_runs of app:shrimp-farm:"
       psql_app "select trigger, status, started_at from platform.agent_runs where htx_code='ST' and agent='app:shrimp-farm' order by started_at desc limit 3"
       fail "no open $M9S_KIND proposal of an event run for pond A1 of ST within 90 s of a reading of 3.2 mg/L (diagnosis above: no outbox row = the ingest emitted nothing; a row but no run = the agent was slow or the worker failed)"; }
pass "a reading under the alert of pond A1 becomes an open proposal of an event run within 90 s"
