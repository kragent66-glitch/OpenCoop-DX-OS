#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Event box smoke on a real stack (run after make web-up): a leaf ticket written through the web becomes a core.outbox row, a stub
# receiver subscribed with ./dxos events gets it once and in order, gets the backlog after a stop, and a 422 for one cooperative
# is recorded as a failure while another cooperative's event still arrives; a subscription to a host outside the allow-list is
# refused and alerted; the agent of TC reads its events and the agent of LB none of them. Standalone: it is not sourced by
# smoke-agentic.sh, so the PASS count that CI compares for that script does not change.
set -euo pipefail
cd "$(dirname "$0")/../.."
source platform/tests/lib.sh
source platform/tests/tokens.sh
source platform/tests/lib-zalo.sh  # zalo_web_*: calls to a user route of the web as a signed-in person
set -a; source docker/.env.local; set +a

echo "[outbox]"
STUB="dxos-outbox-stub-$$"
SUB="smoke-outbox"
EVIL="smoke-evil"
# What the stack looks like before this smoke touches anything (taken first, so no later failure can lose it). The exit trap
# restores exactly this and removes only what the smoke itself made.
AGENT_WAS_RUNNING="$($COMPOSE ps -q --status running dxos-agent 2>/dev/null || true)"
AGENT_WAS_ENABLED_TC="$(psql_app "select count(*) from platform.agent_settings where htx_code = 'TC' and enabled")"
AGENT_WAS_ENABLED_LB="$(psql_app "select count(*) from platform.agent_settings where htx_code = 'LB' and enabled")"
SAVED_CURSORS="$(psql_app "select consumer || ',' || last_txid || ',' || last_id from core.outbox_cursors where consumer in ('agent:TC', 'agent:LB')")"
AGENTS_TOUCHED=""  # set just before the agents are stopped, enabled and their cursors cleared

cleanup() {
  set +e
  ./dxos events unsubscribe "$SUB" >/dev/null 2>&1
  psql_app "delete from core.outbox_subscriptions where name = '$EVIL'; delete from core.outbox_cursors where consumer = '$EVIL'" >/dev/null 2>&1
  if [ -n "$AGENTS_TOUCHED" ]; then
    # The agents and their cursors as they were before this smoke (on a real stack they may have been on, with a position).
    psql_app "delete from core.outbox_cursors where consumer in ('agent:TC', 'agent:LB')" >/dev/null 2>&1
    while IFS=, read -r consumer txid last; do
      [ -z "$consumer" ] || psql_app "insert into core.outbox_cursors (consumer, last_txid, last_id) values ('$consumer', '$txid'::xid8, $last)" >/dev/null 2>&1
    done <<<"$SAVED_CURSORS"
    [ "$AGENT_WAS_ENABLED_TC" != 0 ] || ./dxos agent disable TC >/dev/null 2>&1
    [ "$AGENT_WAS_ENABLED_LB" != 0 ] || ./dxos agent disable LB >/dev/null 2>&1
  fi
  docker rm -f -v "$STUB" >/dev/null 2>&1
  # The default allow-list again (n8n and web), and the agent as it was.
  DXOS_OUTBOX_ALLOWED_HOSTS="" $COMPOSE up -d --no-deps --force-recreate dxos-outbox >/dev/null 2>&1
  [ -z "$AGENT_WAS_RUNNING" ] || $COMPOSE up -d --no-deps dxos-agent >/dev/null 2>&1
}
trap cleanup EXIT

kc_wait
ensure_user smoke_manager_tc manager TC
ensure_user smoke_manager_lb manager LB
if [ "$(psql_app "select count(*) from parcels where id in ('pc_tc_1','pc_tc_2','pc_lb_1')")" != "3" ]; then
  $COMPOSE exec -T postgres psql -U agrimarket -d agrimarket -v ON_ERROR_STOP=1 -q < platform/tests/fixtures/two-htx.sql >/dev/null
fi

wait_for() {  # <tries of 1 s> <command...>: true as soon as the command succeeds
  local tries="$1"; shift
  for _ in $(seq 1 "$tries"); do "$@" && return 0; sleep 1; done
  return 1
}
sql_is() { [ "$(psql_app "$1")" = "$2" ]; }  # <query> <expected>: for wait_for, which runs the query again on each try
sql_ge() { [ "$(psql_app "$1")" -ge "$2" ]; }
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' opentea-outbox 2>/dev/null)" = healthy ]; }
stub_port() { docker port "$STUB" 8080/tcp | head -n1 | sed 's/.*://'; }
stub_get() { curl -sf "http://127.0.0.1:$(stub_port)/control/records"; }
stub_post() { curl -sf -X POST "http://127.0.0.1:$(stub_port)$1" -d "$2" >/dev/null; }
stub_ids() { stub_get | jq -r '[.records[].event_id] | join(",")'; }
stub_count() { stub_get | jq --arg id "$1" '[.records[] | select(.event_id == $id)] | length'; }
stub_has() { [ "$(stub_count "$1")" -ge 1 ]; }
newest_event() { psql_app "select max(id) from core.outbox where htx_code = '$1' and topic = 'tea.leaf_ticket.created'"; }

# 1. The dispatcher runs, and says so in platform.service_heartbeats.
wait_for 60 healthy && pass "dxos-outbox is healthy" || fail "dxos-outbox is not healthy after 60 s"
wait_for 45 sql_is "select count(*) from platform.service_heartbeats where service = 'dxos-outbox' and last_seen_at > now() - interval '2 minutes'" 1 \
  && pass "dxos-outbox wrote its heartbeat" || fail "no fresh heartbeat of dxos-outbox"

# 2. A receiver on the stack network, and the dispatcher recreated once with its host added to the (operator-only) allow-list.
NET="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' opentea-outbox)"
[ -n "$NET" ] || fail "could not find the network of opentea-outbox"
docker run -d --name "$STUB" --network "$NET" -p 127.0.0.1::8080 --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v "$PWD/platform/tests/stub_outbox.py:/stub.py:ro" python:3.12.15-slim-bookworm python /stub.py >/dev/null
wait_for 30 stub_get >/dev/null && pass "the stub receiver is up" || fail "the stub receiver did not start"
export DXOS_OUTBOX_ALLOWED_HOSTS="n8n,web,$STUB"
$COMPOSE up -d --no-deps --force-recreate dxos-outbox >/dev/null
wait_for 60 healthy && pass "dxos-outbox runs again with the stub host on its allow-list" || fail "dxos-outbox did not come back"

# 3. The CLI refuses a host outside the list; a row written by hand with such a host is refused by the dispatcher, alerted, never sent.
if ./dxos events subscribe "$EVIL" 'core.*' http://example.com/steal >/dev/null 2>&1; then fail "the CLI accepted a target outside the allow-list"; fi
pass "the CLI refuses a target outside the allow-list"
psql_app "insert into core.outbox_subscriptions (name, topic_pattern, target_url) values ('$EVIL', 'core.*', 'http://example.org/steal')" >/dev/null
wait_for 30 sql_ge "select count(*) from platform.system_alerts where source = 'outbox' and title like '%$EVIL'" 1 \
  && pass "the dispatcher refused the hand-written subscription and raised an alert" || fail "no alert for the refused subscription"
assert_eq "$(psql_app "select count(*) from core.outbox_failures where consumer = '$EVIL'")" "0" "nothing was sent or failed for the refused subscription"
psql_app "delete from core.outbox_subscriptions where name = '$EVIL'; delete from core.outbox_cursors where consumer = '$EVIL'" >/dev/null

# 4. Households and parcels of their own in the two cooperatives, today's prices, and the subscription of the stub.
# households.phone is unique across cooperatives: one phone each, not used by the seeds (0900000001 to 04), the zalo smoke (99) or anything else.
declare -A PHONE=([tc]=0900000097 [lb]=0900000096)
for pair in TC:tc LB:lb; do
  code="${pair%%:*}"; low="${pair##*:}"
  # A rerun finds the same id and skips; the phone is the same too, so it cannot meet its own constraint.
  psql_app "insert into households (id, name, phone, htx_profile_id, updated_at) values
    ('hh_outbox_$low', 'Household Outbox Smoke $code', '${PHONE[$low]}', (select id from htx_profiles where htx_code = '$code'), now()) on conflict (id) do nothing" >/dev/null
  # The seed makes leaf grades for TC only; a ticket needs an active grade of its own cooperative.
  psql_app "insert into leaf_grades (id, htx_profile_id, name, sort_order, active, updated_at) values
    ('lg_outbox_$low', (select id from htx_profiles where htx_code = '$code'), 'Loại 1 (outbox smoke)', 99, true, now()) on conflict (htx_profile_id, name) do nothing" >/dev/null
  psql_app "insert into parcels (id, parcel_code, household_id, crop_type, area_ha, status, updated_at) values
    ('pc_outbox_$low', 'P-$code-OUTBOX', 'hh_outbox_$low', 'Chè Trung du', 0.5, 'TENDING', now()) on conflict (id) do update set status = 'TENDING'" >/dev/null
done
declare -A GRADE
for pair in TC:tc LB:lb; do
  code="${pair%%:*}"; low="${pair##*:}"
  GRADE[$low]="$(zalo_web_body "smoke_manager_$low" manager "$code" GET /api/leaf-grades | jq -r '.data[0].id')"
  [ -n "${GRADE[$low]}" ] && [ "${GRADE[$low]}" != null ] || fail "no leaf grade for $code"
  assert_eq "$(zalo_web_status "smoke_manager_$low" manager "$code" PUT /api/leaf-prices/today "{\"prices\":[{\"grade_id\":\"${GRADE[$low]}\",\"price_vnd_per_kg\":$((100000 + RANDOM))}]}")" "200" "$code publishes today's price"
done
ticket() {  # <tc|lb>: writes a leaf ticket through the web and prints its id
  local low="$1" code body
  code="$(printf '%s' "$low" | tr '[:lower:]' '[:upper:]')"
  body="$(zalo_web "smoke_manager_$low" manager "$code" POST /api/leaf-tickets "{\"household_id\":\"hh_outbox_$low\",\"parcel_id\":\"pc_outbox_$low\",\"grade_id\":\"${GRADE[$low]}\",\"gross_kg\":$((10 + RANDOM % 20)),\"deduction_pct\":2}")"
  [ "${body%% *}" = 201 ] || fail "the leaf ticket of $code was refused: $body"
  printf '%s' "${body#* }" | jq -r '.data.id'
}
./dxos events subscribe "$SUB" 'tea.leaf_ticket.created' "http://$STUB:8080/hook" >/dev/null
pass "the stub is subscribed with ./dxos events subscribe"
EVENTS_LIST="$(./dxos events list)"  # captured first: grep -q ending the pipe early would make a pipefail failure
grep -q "^$SUB	" <<<"$EVENTS_LIST" && pass "./dxos events list shows the subscription" || fail "./dxos events list does not show $SUB"

# 5. A ticket written through the web is a core.outbox row at once; the stub gets two tickets once each and in order.
BASE="$(psql_app "select coalesce(max(id), 0) from core.outbox")"
TICKET_A="$(ticket tc)"; TICKET_B="$(ticket tc)"
wait_for 5 sql_is "select count(*) from core.outbox where id > $BASE and htx_code = 'TC' and topic = 'tea.leaf_ticket.created' and subject in ('$TICKET_A', '$TICKET_B')" 2 \
  && pass "both tickets are core.outbox rows within 5 s" || fail "the ticket events are not in core.outbox within 5 s"
EVENT_B="$(newest_event TC)"
EVENT_A="$(psql_app "select id from core.outbox where subject = '$TICKET_A' and topic = 'tea.leaf_ticket.created'")"
wait_for 30 stub_has "$EVENT_B" && pass "the stub received the events" || fail "the stub did not receive the ticket events within 30 s"
sleep 8
assert_eq "$(stub_ids)" "$EVENT_A,$EVENT_B" "the stub got each event exactly once, in order"

# 6. The receiver stopped while an event is written gets the backlog once it is back.
docker stop "$STUB" >/dev/null
TICKET_C="$(ticket tc)"; EVENT_C="$(newest_event TC)"
sleep 3
docker start "$STUB" >/dev/null
wait_for 30 stub_get >/dev/null || fail "the stub did not come back"
wait_for 60 stub_has "$EVENT_C" && pass "the receiver that was stopped got the backlog" || fail "the stub did not get the event written while it was stopped"

# 7. A 422 for one cooperative is skipped after two retries (recorded as a failure and an alert) while another cooperative's event arrives.
stub_post /control '{"reject_htx": "TC", "reject_status": 422}'
TICKET_D="$(ticket tc)"; EVENT_D="$(newest_event TC)"
TICKET_E="$(ticket lb)"; EVENT_E="$(newest_event LB)"
wait_for 10 stub_has "$EVENT_E" && pass "the event of LB arrived within 10 s of a 422 for TC" || fail "the event of LB was held for more than 10 s by the 422 of TC"
assert_eq "$(stub_count "$EVENT_D")" "3" "the 422 event was tried three times: the first attempt and two retries"
wait_for 10 sql_is "select count(*) from core.outbox_failures where consumer = '$SUB' and outbox_id = $EVENT_D and error_class = 'permanent' and status_code = 422 and attempts = 3" 1 \
  && pass "core.outbox_failures records the event with the class, status code and attempts" || fail "no failure row for the 422 event"
assert_eq "$(psql_app "select count(*) from platform.system_alerts where source = 'outbox' and htx_code = 'TC' and title like '%$SUB'")" "1" "one system alert for the skipped event"
assert_eq "$(psql_app "select last_id from core.outbox_cursors where consumer = '$SUB'")" "$EVENT_E" "the cursor moved past the failed event to the next one"
stub_post /control '{"reject_htx": null}'

# 8. The agents: the agent of TC reads its events, the agent of LB none of them; nobody reads an event without a cooperative.
AGENTS_TOUCHED=1
$COMPOSE stop dxos-agent >/dev/null  # the running agent would read and acknowledge these events first
# Both agents start from the box as it was before the tickets of this smoke (BASE): a page of 100 oldest-first events would not reach
# the new ones on a stack with a long history.
psql_app "delete from core.outbox_cursors where consumer in ('agent:TC', 'agent:LB')" >/dev/null
psql_app "insert into core.outbox_cursors (consumer, last_txid, last_id)
  select v.c, coalesce((select txid from core.outbox where id = $BASE), '0'::xid8), $BASE from (values ('agent:TC'), ('agent:LB')) v(c)" >/dev/null
./dxos agent enable TC >/dev/null; ./dxos agent enable LB >/dev/null
client_token() {  # <HTX>
  local creds cid csec
  creds="$($COMPOSE --profile tools run --rm -T --no-deps dxos-agent-env cat "/run/dxos-agent/$1.env")"
  cid=$(printf '%s\n' "$creds" | sed -n 's/^DXOS_AGENT_CLIENT_ID=//p')
  csec=$(printf '%s\n' "$creds" | sed -n 's/^DXOS_AGENT_CLIENT_SECRET=//p')
  curl -sf -X POST "$KC_REALM_URL/protocol/openid-connect/token" -d grant_type=client_credentials -d "client_id=$cid" -d "client_secret=$csec" | jq -r '.access_token // empty'
}
agent_api() {  # <token> <METHOD> <path> [json body]: prints "<status> <body>" from the internal gateway port
  $COMPOSE exec -T web node -e '
const [token, method, path, body] = process.argv.slice(1);
fetch("http://apisix:9081" + path, { method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body || undefined })
  .then(async (r) => console.log(r.status, (await r.text()).replace(/\n/g, " ")))
  .catch((err) => { console.error(err.message); process.exit(1); });
' "$@"
}
AT_TC="$(client_token TC)"; AT_LB="$(client_token LB)"
[ -n "$AT_TC" ] && [ -n "$AT_LB" ] || fail "agent tokens are empty"
psql_app "select core.emit_event('core.smoke.system', null, 'smoke-no-cooperative', '{}'::jsonb)" >/dev/null
sleep 2  # an event is served once it is a second old
TC_SUBJECTS="$(agent_api "$AT_TC" GET '/api/internal/agent/events?limit=100' | cut -d' ' -f2- | jq -r '[.data.events[].subject] | join(",")')"
LB_SUBJECTS="$(agent_api "$AT_LB" GET '/api/internal/agent/events?limit=100' | cut -d' ' -f2- | jq -r '[.data.events[].subject] | join(",")')"
for t in "$TICKET_A" "$TICKET_B" "$TICKET_C" "$TICKET_D"; do
  case ",$TC_SUBJECTS," in *",$t,"*) ;; *) fail "the agent of TC did not read the event of ticket $t" ;; esac
done
pass "the agent of TC reads the events of its four tickets"
case ",$LB_SUBJECTS," in *",$TICKET_E,"*) pass "the agent of LB reads its own ticket event" ;; *) fail "the agent of LB did not read its own event" ;; esac
for t in "$TICKET_A" "$TICKET_B" "$TICKET_C" "$TICKET_D" smoke-no-cooperative; do
  case ",$LB_SUBJECTS," in *",$t,"*) fail "the agent of LB read the event $t" ;; esac
done
pass "the agent of LB reads none of the events of TC"
case ",$TC_SUBJECTS,$LB_SUBJECTS," in *smoke-no-cooperative*) fail "an event without a cooperative was served" ;; esac
pass "an event without a cooperative is served to nobody"
case ",$TC_SUBJECTS," in *",$TICKET_E,"*) fail "the agent of TC read the event of LB" ;; esac
pass "the agent of TC does not read the event of LB"
assert_eq "$(agent_api "$AT_TC" GET '/api/internal/agent/events?limit=0' | cut -d' ' -f1)" "400" "limit 0 is refused"
assert_eq "$(agent_api "$AT_TC" GET '/api/internal/agent/events?limit=101' | cut -d' ' -f1)" "400" "limit 101 is refused"
assert_eq "$(agent_api "$AT_TC" POST /api/internal/agent/events/ack "{\"last_id\": $EVENT_E}" | cut -d' ' -f1)" "400" "the agent of TC cannot acknowledge the event of LB"
assert_eq "$(agent_api "$AT_LB" POST /api/internal/agent/events/ack "{\"last_id\": $((EVENT_E + 100000))}" | cut -d' ' -f1)" "400" "an acknowledgement beyond the newest event is refused"
assert_eq "$(agent_api "$AT_TC" POST /api/internal/agent/events/ack "{\"last_id\": $EVENT_D}" | cut -d' ' -f1)" "200" "the agent of TC acknowledges its events"
assert_eq "$(psql_app "select last_id from core.outbox_cursors where consumer = 'agent:TC'")" "$EVENT_D" "the cursor of the agent is a row in the database"
AFTER_ACK="$(agent_api "$AT_TC" GET '/api/internal/agent/events?limit=100' | cut -d' ' -f2- | jq -r '[.data.events[].subject] | join(",")')"
for t in "$TICKET_A" "$TICKET_B" "$TICKET_C" "$TICKET_D"; do
  case ",$AFTER_ACK," in *",$t,"*) fail "the event of ticket $t is served again after the acknowledgement" ;; esac
done
pass "the acknowledged events are not served again"
echo "outbox smoke passed"
