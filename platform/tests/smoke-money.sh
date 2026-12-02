#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# The accountant's money flows (v2.5 Batch 3, spec 2026-12-02 section 10) for TC on the real stack: dragon-fruit, coop-finance and
# coop-ledger are installed for TC, and the documents are written through the apps' own routes as signed-in people. The outbox
# delivers each event to the web, which hands it to the receiving app.
#   1. a ticket is weighed: a SALE posting `ticket:<id>:confirmed` appears in the ledger;
#   2. the ticket is voided: a reversing posting; the same outbox event delivered again changes nothing;
#   3. the member confirms a delivery: a LOAN_DISBURSEMENT posting;
#   4. an overdue contract: the agent files loan.remind, the accountant approves, the officer role gets a notification;
#   5. the season has ended: the agent files settlement.issue, the accountant edits the fee and approves: ISSUED with due = issue + 7,
#      the audit chain whole, a SETTLEMENT_OFFSET repayment in coop-finance, loan-balance 0;
#   6. the accountant's list holds no manager-only proposal;
#   7. a batch decision that includes a money proposal is refused.
# Sourced by smoke-agentic.sh after smoke-care.sh (it reuses care_web, which signs a web session); it does not run on its own. It
# adds no PASS line to make platform-smoke. A stack that already has one of the three apps skips the whole smoke, since its cleanup
# purges the apps it installed.

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "smoke-money.sh runs only from platform/tests/smoke-agentic.sh" >&2
  exit 2
fi

echo "[money]"
MM_APPS="dragon-fruit coop-finance coop-ledger"
MM_PRESENT=""
for app in $MM_APPS; do
  [ "$(./dxos list 2>/dev/null | cut -f1 | grep -cx "$app" || true)" = "0" ] || MM_PRESENT="$MM_PRESENT $app"
done
if [ -n "$MM_PRESENT" ]; then
  echo "SKIP: money smoke: installed on this stack already:$MM_PRESENT (its cleanup would purge their data)"
  return 0
fi
for helper in care_web care_status care_body wait_psql user_token; do
  declare -F "$helper" >/dev/null || fail "money smoke needs $helper from an earlier smoke (run it through smoke-agentic.sh)"
done

MM_RUN=$(python3 -c 'import uuid; print(uuid.uuid4().hex[:8])')
MM_T0=$(psql_app "select now()")
MM_SEASON="SMK$MM_RUN"
MM_HH="hh_tc_1"
MM_OFFICER_SUB="smoke-tc-officer-$MM_RUN"
MM_PLAIN_KIND="notification.internal"
MM_PLAIN_KEY="mm-$MM_RUN"
MM_RUNTIME="docker/runtime/${COMPOSE_PROJECT_NAME:-docker}"
MM_APP_GW="http://apisix:9081"  # app routes match only on this internal port; hasura's curl reaches it on the compose network
MM_DIRECT_GRANT=0  # set to 1 once the smoke has switched directAccessGrantsEnabled of nextjs-web on
MM_AGENT_WAS=$(psql_app "select count(*) from platform.agent_settings where htx_code='TC' and enabled" 2>/dev/null || echo 0)

# mm_direct_grant <true|false>: sets directAccessGrantsEnabled on the confidential web client nextjs-web (kcadm, as `make mobile-client` does).
mm_direct_grant() {
  $COMPOSE exec -T keycloak sh -c '
    set -e; K=/opt/keycloak/bin/kcadm.sh
    $K config credentials --server http://localhost:8080 --realm master --user "$KEYCLOAK_ADMIN" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null
    id=$($K get clients -r agrimarket -q clientId=nextjs-web --fields id --format csv --noquotes)
    $K update "clients/$id" -r agrimarket -s directAccessGrantsEnabled='"$1"'' >/dev/null
}
# mm_web_token <user>: a token of that user from the client the web signs people in with (nextjs-web), which is what the core accepts
# when a mini-app forwards a person's token (a user-mode call such as the audit of a confirmed delivery). The client secret is read
# from the web container's environment and goes to curl on stdin; it is never printed.
mm_web_token() {
  local secret; secret="$($COMPOSE exec -T web printenv KEYCLOAK_CLIENT_SECRET | tr -d '\r\n')"
  [ -n "$secret" ] || fail "the web container has no KEYCLOAK_CLIENT_SECRET (money smoke)"
  curl -sf -K - -d grant_type=password -d client_id=nextjs-web -d "username=$1" -d "password=$SMOKE_PASSWORD" \
    "$KC_REALM_URL/protocol/openid-connect/token" <<<"data-urlencode = \"client_secret=$secret\"" | jq -r .access_token
}

# Removes what this smoke made: the proposals it caused, the notifications, the officer membership, the agent runs, then the three apps
# with their schemas (the audit history stays). The EXIT trap of smoke-care is replaced, so this one chains it after its own.
money_cleanup() {
  local rows="select id from platform.agent_proposals where htx_code='TC' and (kind like 'app.coop-finance.%' or kind like 'app.coop-ledger.%' or dedupe_key='$MM_PLAIN_KEY')"
  psql_app "delete from platform.telegram_outbox where proposal_id in ($rows)" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_conversations where proposal_id in ($rows)" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_proposals where id in ($rows)" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_runs where htx_code='TC' and agent in ('app:coop-finance', 'app:coop-ledger', 'app:dragon-fruit') and started_at >= '$MM_T0'" >/dev/null 2>&1 || true
  psql_app "delete from notifications where recipient_id='$MM_OFFICER_SUB'" >/dev/null 2>&1 || true
  psql_app "delete from platform.app_notifications where app_id in ('coop-finance', 'coop-ledger', 'dragon-fruit') and htx_code='TC' and created_at >= '$MM_T0'" >/dev/null 2>&1 || true
  psql_app "delete from htx_memberships where keycloak_user_id='$MM_OFFICER_SUB'" >/dev/null 2>&1 || true
  [ "$MM_DIRECT_GRANT" != "1" ] || mm_direct_grant false >/dev/null 2>&1 || true
  for app in $MM_APPS; do ./dxos remove "$app" --purge >/dev/null 2>&1 || true; done
  [ "$MM_AGENT_WAS" != "0" ] || ./dxos agent disable TC >/dev/null 2>&1 || true
}
trap 'money_cleanup; care_cleanup; intake_cleanup; voice_cleanup; strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT

# mm_day <offset>: the Vietnam calendar day, today plus the offset (the apps count days in Vietnam time).
mm_day() { psql_app "select ((now() at time zone 'Asia/Ho_Chi_Minh')::date + ($1))::text"; }

# mm_app <user> <method> <path> [curl args]: the HTTP status of an app route called through the gateway with that user's token. The
# token goes to curl on stdin, never on a command line. Forms go as --data-urlencode "name=value".
mm_app() {
  local user="$1" method="$2" path="$3" token; shift 3
  # MM_AS_WEB=1: the web client's token, for routes whose handler calls the core in user mode; otherwise the smoke client's.
  if [ "${MM_AS_WEB:-0}" = "1" ]; then token="$(mm_web_token "$user")"; else token="$(user_token "$user")"; fi
  [ -n "$token" ] && [ "$token" != null ] || fail "no token for $user (money smoke)"
  $COMPOSE exec -T hasura curl -s -o /dev/null -w '%{http_code}' -X "$method" -K - "$@" "$MM_APP_GW$path" <<<"header = \"Authorization: Bearer $token\""
}
mm_redirected() {  # <status> <message>: a form that was accepted answers with a redirect
  case "$1" in 302|303) pass "$2" ;; *) fail "$2 (HTTP $1)" ;; esac
}

# mm_read <path under /reads/>: a read of the core as coop-ledger (its gateway secret, TC), the body only.
MM_LEDGER_SECRET=""
mm_read() {
  $COMPOSE exec -T hasura curl -s -K - -H "X-Dxos-Htx: TC" "$MM_APP_GW/api/internal/apps/core/reads/$1" <<<"header = \"X-Dxos-App-Gateway: $MM_LEDGER_SECRET\""
}

# mm_deliver <app> <receiver> <outbox id>: the web's receiving route called again with the outbox secret, as the outbox does; the
# status on the first line, the body after it.
mm_deliver() {
  $COMPOSE exec -T web node -e '
const [app, receiver, id] = process.argv.slice(1);
fetch("http://localhost:3000/api/internal/app-events/" + app + "/" + receiver, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Dxos-Outbox-Secret": process.env.DXOS_OUTBOX_SECRET || "" },
  body: JSON.stringify({ id }),
}).then(async (res) => { console.log(res.status); console.log(await res.text()); })
  .catch((err) => { console.error(err.message); process.exit(1); });
' "$1" "$2" "$3"
}

# ---- setup: people, the officer who is told, the three apps, the data the apps read ----
ensure_user smoke_accountant_tc accountant TC
ensure_user smoke_farmer_tc farmer TC
MM_FARMER_SUB="$(python3 -c 'import base64, json, sys; p = sys.argv[1].split(".")[1]; p += "=" * (-len(p) % 4); print(json.loads(base64.urlsafe_b64decode(p))["sub"])' "$(user_token smoke_farmer_tc)")"
MM_MGR_SUB="$(python3 -c 'import base64, json, sys; p = sys.argv[1].split(".")[1]; p += "=" * (-len(p) % 4); print(json.loads(base64.urlsafe_b64decode(p))["sub"])' "$(user_token smoke_manager_tc)")"
[ -n "$MM_FARMER_SUB" ] && [ -n "$MM_MGR_SUB" ] || fail "no token for smoke_farmer_tc or smoke_manager_tc (money smoke)"
# The household of the contract is the farmer's own (the platform smoke links it the same way).
psql_app "update households set keycloak_user_id='$MM_FARMER_SUB' where id='$MM_HH'" >/dev/null
assert_eq "$(psql_app "select count(*) from households where id='$MM_HH' and keycloak_user_id='$MM_FARMER_SUB'")" "1" "household $MM_HH of TC is the farmer's own (fixture two-htx.sql loaded)"
# The core notifies the members of the cooperative by role; the smoke's officer is one.
psql_app "insert into htx_memberships (id, keycloak_user_id, htx_profile_id, roles, updated_at)
  values ('hm_mm_$MM_RUN', '$MM_OFFICER_SUB', (select id from htx_profiles where htx_code='TC'), '{officer}', now())" >/dev/null

mm_direct_grant true || fail "could not switch on direct grants of nextjs-web (money smoke)"
MM_DIRECT_GRANT=1
./dxos apps actor enable >/dev/null || fail "./dxos apps actor enable failed"
for app in $MM_APPS; do
  ./dxos install "miniapps/$app" --htx TC >/dev/null || fail "./dxos install miniapps/$app --htx TC failed (money smoke)"
done
pass "dragon-fruit, coop-finance and coop-ledger are installed for TC"
MM_LEDGER_SECRET=$(sed -n 's/^DXOS_APP_GATEWAY_SECRET=//p' "$MM_RUNTIME/apps/coop-ledger.env")
[ -n "$MM_LEDGER_SECRET" ] || fail "coop-ledger has no gateway secret in its env file"
assert_eq "$(psql_app "select count(*) from core.outbox_subscriptions where name like 'app-coop-ledger-recv-%' or name like 'app-coop-finance-recv-%'")" "5" "the five receivers of the two apps are subscribed with the outbox"
assert_eq "$(psql_app "select count(*) from core.outbox_subscriptions where name like 'app-%-recv-%' and target_url not like 'http://web:3000/api/internal/app-events/%'")" "0" "every receiver subscription targets the web's receiving route"

# What dragon-fruit prices and weighs: one market, one grade, a price for each of the two harvest days, one orchard of the household.
MM_DAY_T1=$(mm_day -3); MM_DAY_T2=$(mm_day -2)
psql_app "insert into app_dragon_fruit.export_markets (htx_code, code, name_vi) values ('TC', 'VN', 'Việt Nam') on conflict do nothing;
  insert into app_dragon_fruit.fruit_grades (htx_code, code, name_vi) values ('TC', 'G1', 'Loại 1') on conflict do nothing;
  insert into app_dragon_fruit.daily_prices (htx_code, price_date, market_code, grade_code, price_vnd) values
    ('TC', '$MM_DAY_T1', 'VN', 'G1', 25000), ('TC', '$MM_DAY_T2', 'VN', 'G1', 25000) on conflict do nothing;
  insert into app_dragon_fruit.orchards (htx_code, household_id, code, name, pillar_count, variety, planted_year)
    values ('TC', '$MM_HH', 'SMK-$MM_RUN', 'Vườn kiểm thử $MM_RUN', 100, 'white', 2020)" >/dev/null || fail "the dragon-fruit fixture rows were not written"

# The accountant keeps the season calendar: the season has ended (yesterday), and both harvest days are inside it.
mm_redirected "$(mm_app smoke_accountant_tc POST /apps/coop-ledger/seasons --data-urlencode "code=$MM_SEASON" --data-urlencode "name=Vụ kiểm thử $MM_RUN" --data-urlencode "starts_on=$(mm_day -6)" --data-urlencode "ends_on=$(mm_day -1)")" "the accountant adds the season $MM_SEASON to the ledger's calendar"
# The manager declares the pool and the contract (the member's account is the household's own), then buys and delivers the input.
mm_redirected "$(mm_app smoke_manager_tc POST /apps/coop-finance/pool --data-urlencode "equity_pool_vnd=1000000000" --data-urlencode "max_member_pct=5" --data-urlencode "max_overdue_pct=5")" "the manager declares the lending pool"
mm_redirected "$(mm_app smoke_manager_tc POST /apps/coop-finance/contracts --data-urlencode "household_id=$MM_HH" --data-urlencode "season_code=$MM_SEASON" --data-urlencode "member_user_id=$MM_FARMER_SUB" --data-urlencode "limit_vnd=20000000" --data-urlencode "interest_pct=12" --data-urlencode "due_on=$(mm_day 3)")" "the manager makes a loan contract for $MM_HH, season $MM_SEASON"
MM_CONTRACT=$(psql_app "select id from app_coop_finance.loan_contracts where htx_code='TC' and season_code='$MM_SEASON'")
[ -n "$MM_CONTRACT" ] || fail "the loan contract was not stored"

# (1) A ticket of 400 kg at 25000 is weighed: the SALE posting of the ledger carries its subject as source_ref.
mm_redirected "$(mm_app smoke_manager_tc POST /apps/dragon-fruit/intake/tickets --data-urlencode "orchard_code=SMK-$MM_RUN" --data-urlencode "market_code=VN" --data-urlencode "grade_code=G1" --data-urlencode "harvested_on=$MM_DAY_T1" --data-urlencode "weight_kg=400")" "(1) the manager weighs ticket 1 (400 kg, VN, G1)"
MM_T1=$(psql_app "select id from app_dragon_fruit.intake_tickets where htx_code='TC' and recorded_by_sub='$MM_MGR_SUB' and harvested_on='$MM_DAY_T1' and orchard_id=(select id from app_dragon_fruit.orchards where htx_code='TC' and code='SMK-$MM_RUN')")
[ -n "$MM_T1" ] || fail "(1) ticket 1 was not stored"
MM_T1_AMOUNT=$(psql_app "select amount_vnd from app_dragon_fruit.intake_tickets where id='$MM_T1'")
wait_psql "select count(*) from app_coop_ledger.postings where htx_code='TC' and source_app='dragon-fruit' and source_ref='ticket:$MM_T1:confirmed' and kind='SALE'" "1" 45 \
  || fail "(1) no SALE posting for ticket $MM_T1 within 90 s (outbox -> web -> coop-ledger)"
assert_eq "$(psql_app "select amount_vnd || ' ' || household_id || ' ' || scope || ' ' || season_code from app_coop_ledger.postings where htx_code='TC' and source_ref='ticket:$MM_T1:confirmed'")" "$MM_T1_AMOUNT $MM_HH INTERNAL $MM_SEASON" "(1) the SALE posting is the ticket's amount, internal, for the household, in the season of the harvest day"

# (2) The ticket is voided: one reversing posting. The outbox event of the void is delivered again: nothing changes.
mm_redirected "$(mm_app smoke_manager_tc POST "/apps/dragon-fruit/intake/tickets/$MM_T1/void" --data-urlencode "reason=Cân nhầm, kiểm thử $MM_RUN")" "(2) the manager voids ticket 1"
wait_psql "select count(*) from app_coop_ledger.postings where htx_code='TC' and source_ref='ticket:$MM_T1:voided' and kind='SALE' and amount_vnd=-$MM_T1_AMOUNT and reverses_posting_id=(select id from app_coop_ledger.postings where htx_code='TC' and source_ref='ticket:$MM_T1:confirmed')" "1" 45 \
  || fail "(2) no reversing posting for ticket $MM_T1 within 90 s"
pass "(2) the void wrote a reversing SALE posting that points at the original"
MM_BEFORE="$(psql_app "select count(*) || ' ' || coalesce(sum(amount_vnd), 0) from app_coop_ledger.postings where htx_code='TC' and household_id='$MM_HH'")"
MM_VOID_EVENT=$(psql_app "select id from core.outbox where htx_code='TC' and topic='app.dragon-fruit.intake.voided' and subject='ticket:$MM_T1:voided'")
[ -n "$MM_VOID_EVENT" ] || fail "(2) core.outbox has no intake.voided event for ticket $MM_T1"
MM_R="$(mm_deliver coop-ledger dragon-fruit-intake "$MM_VOID_EVENT")"
assert_eq "$(care_status "$MM_R")" "200" "(2) the web answers 200 when the void event is delivered again"
assert_eq "$(psql_app "select count(*) || ' ' || coalesce(sum(amount_vnd), 0) from app_coop_ledger.postings where htx_code='TC' and household_id='$MM_HH'")" "$MM_BEFORE" "(2) the repeated delivery wrote no posting"
assert_eq "$(psql_app "select count(*) from app_coop_ledger.postings where htx_code='TC' and reverses_posting_id is not null")" "1" "(2) the ticket is reversed exactly once"

# A second ticket stays confirmed: it is the season's sale. 1000 kg at 25000.
mm_redirected "$(mm_app smoke_manager_tc POST /apps/dragon-fruit/intake/tickets --data-urlencode "orchard_code=SMK-$MM_RUN" --data-urlencode "market_code=VN" --data-urlencode "grade_code=G1" --data-urlencode "harvested_on=$MM_DAY_T2" --data-urlencode "weight_kg=1000")" "the manager weighs ticket 2 (1000 kg), which stays"
MM_T2=$(psql_app "select id from app_dragon_fruit.intake_tickets where htx_code='TC' and recorded_by_sub='$MM_MGR_SUB' and harvested_on='$MM_DAY_T2' and orchard_id=(select id from app_dragon_fruit.orchards where htx_code='TC' and code='SMK-$MM_RUN')")
[ -n "$MM_T2" ] || fail "ticket 2 was not stored"
MM_T2_AMOUNT=$(psql_app "select amount_vnd from app_dragon_fruit.intake_tickets where id='$MM_T2'")
wait_psql "select count(*) from app_coop_ledger.postings where htx_code='TC' and source_ref='ticket:$MM_T2:confirmed'" "1" 45 || fail "no SALE posting for ticket $MM_T2 within 90 s"

# (3) A delivery of 100 bags at 100000 on the contract; the member confirms it: a LOAN_DISBURSEMENT posting.
mm_redirected "$(mm_app smoke_manager_tc POST /apps/coop-finance/purchases --data-urlencode "item_name=Phân kiểm thử $MM_RUN" --data-urlencode "unit=bao")" "(3) the manager opens a joint purchase"
MM_PURCHASE=$(psql_app "select id from app_coop_finance.purchases where htx_code='TC' and item_name='Phân kiểm thử $MM_RUN'")
mm_redirected "$(mm_app smoke_manager_tc POST "/apps/coop-finance/purchases/$MM_PURCHASE/quotes" --data-urlencode "supplier_name=NCC kiểm thử" --data-urlencode "unit_price_vnd=100000")" "(3) a supplier quotes 100000 a bag"
MM_QUOTE=$(psql_app "select id from app_coop_finance.supplier_quotes where purchase_id='$MM_PURCHASE'")
mm_redirected "$(mm_app smoke_manager_tc POST "/apps/coop-finance/purchases/$MM_PURCHASE/award" --data-urlencode "quote_id=$MM_QUOTE")" "(3) the manager picks the quote"
mm_redirected "$(mm_app smoke_manager_tc POST /apps/coop-finance/deliveries --data-urlencode "purchase_id=$MM_PURCHASE" --data-urlencode "contract_id=$MM_CONTRACT" --data-urlencode "quantity=100")" "(3) the manager writes a delivery of 100 bags on the contract"
MM_DELIVERY=$(psql_app "select id from app_coop_finance.deliveries where htx_code='TC' and contract_id='$MM_CONTRACT'")
[ -n "$MM_DELIVERY" ] || fail "(3) the delivery was not stored"
assert_eq "$(psql_app "select count(*) from core.outbox where htx_code='TC' and topic='app.coop-finance.loan.disbursed' and subject='delivery:$MM_DELIVERY:confirmed'")" "0" "(3) a delivery nobody confirmed is not a disbursement: no event yet"
mm_redirected "$(MM_AS_WEB=1 mm_app smoke_farmer_tc POST "/apps/coop-finance/deliveries/$MM_DELIVERY/confirm" --data "")" "(3) the member confirms the delivery"
wait_psql "select count(*) from app_coop_ledger.postings where htx_code='TC' and source_app='coop-finance' and source_ref='delivery:$MM_DELIVERY:confirmed' and kind='LOAN_DISBURSEMENT' and amount_vnd=10000000 and season_code='$MM_SEASON'" "1" 45 \
  || fail "(3) no LOAN_DISBURSEMENT posting of 10000000 for delivery $MM_DELIVERY within 90 s"
pass "(3) the confirmed delivery is a LOAN_DISBURSEMENT posting of the contract's season"

# The contract is now overdue (a hand edit of the smoke's own row: the app refuses a due date in the past when it is made).
psql_app "update app_coop_finance.loan_contracts set due_on='$(mm_day -1)' where id='$MM_CONTRACT'" >/dev/null

# The agent runs every app worker once when it starts: loan.remind (overdue debt) and settlement.issue (the season has ended).
./dxos agent enable TC >/dev/null || fail "./dxos agent enable TC failed (money smoke)"
$COMPOSE up -d --no-deps --force-recreate dxos-agent >/dev/null
MM_REMIND_Q="select count(*) from platform.agent_proposals where htx_code='TC' and kind='app.coop-finance.loan.remind' and status='proposed' and payload->>'contract_id'='$MM_CONTRACT'"
MM_SETTLE_Q="select count(*) from platform.agent_proposals where htx_code='TC' and kind='app.coop-ledger.settlement.issue' and status='proposed' and payload->>'household_id'='$MM_HH' and payload->>'season_code'='$MM_SEASON'"
wait_psql "$MM_REMIND_Q" "1" 120 || fail "(4) the agent filed no open loan.remind for contract $MM_CONTRACT within 240 s"
wait_psql "$MM_SETTLE_Q" "1" 60 || fail "(5) the agent filed no open settlement.issue for $MM_HH, season $MM_SEASON within 120 s"
MM_REMIND=$(psql_app "select id from platform.agent_proposals where htx_code='TC' and kind='app.coop-finance.loan.remind' and status='proposed' and payload->>'contract_id'='$MM_CONTRACT'")
MM_SETTLE=$(psql_app "select id from platform.agent_proposals where htx_code='TC' and kind='app.coop-ledger.settlement.issue' and status='proposed' and payload->>'household_id'='$MM_HH' and payload->>'season_code'='$MM_SEASON'")
pass "(4)(5) the agent filed a loan.remind and a settlement.issue proposal for TC"
assert_eq "$(psql_app "select risk from platform.agent_proposals where id='$MM_SETTLE'") $(psql_app "select risk from platform.agent_proposals where id='$MM_REMIND'")" "high low" "the proposals carry the manifest's risks (settlement high, reminder low)"

# (6) A proposal only a manager or an officer decides is in the manager's list and not in the accountant's.
psql_app "insert into platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status, dedupe_key, expires_at)
  values ('TC', 'field-watch', '$MM_PLAIN_KIND', '{\"template\":\"sensor_silent\",\"slots\":{\"parcel_code\":\"P-TC-002\",\"sensor\":\"soil_moisture\",\"hours\":8},\"subjects\":[\"$MM_PLAIN_KEY\"]}', 'Kiểm thử tiền $MM_RUN', '{}', 'low', 'proposed', '$MM_PLAIN_KEY', now() + interval '1 day')" >/dev/null
MM_R="$(care_web smoke_manager_tc manager GET /api/agent/proposals)"
assert_eq "$(care_body "$MM_R" | jq -r --arg k "$MM_PLAIN_KIND" '[.data[] | select(.kind == $k and .reasonVi == "Kiểm thử tiền '"$MM_RUN"'")] | length')" "1" "(6) the manager's list holds the manager-only proposal"
MM_R="$(care_web smoke_accountant_tc accountant GET /api/agent/proposals)"
assert_eq "$(care_status "$MM_R")" "200" "(6) the accountant lists the proposals"
assert_eq "$(care_body "$MM_R" | jq -r --arg k "$MM_PLAIN_KIND" '[.data[] | select(.kind == $k)] | length')" "0" "(6) the accountant's list has no manager-only proposal"
assert_eq "$(care_body "$MM_R" | jq -r --arg a "$MM_REMIND" --arg b "$MM_SETTLE" '[.data[] | select(.id == $a or .id == $b)] | length')" "2" "(6) the accountant's list has the two money proposals"
assert_eq "$(care_body "$MM_R" | jq -r '[.data[] | select(.money != true)] | length')" "0" "(6) every proposal the accountant sees is a money action"
MM_PLAIN_ID=$(psql_app "select id from platform.agent_proposals where htx_code='TC' and dedupe_key='$MM_PLAIN_KEY'")
MM_R="$(care_web smoke_accountant_tc accountant POST "/api/agent/proposals/$MM_PLAIN_ID/decision" '{"decision":"approve"}')"
assert_eq "$(care_status "$MM_R")" "404" "(6) the accountant who tries to decide the manager-only proposal gets 404, as for a detail route"
assert_eq "$(psql_app "select status from platform.agent_proposals where id='$MM_PLAIN_ID'")" "proposed" "(6) the manager-only proposal is still open"

# (7) A batch decision that includes a money proposal is refused, whoever asks; nothing is decided.
MM_R="$(care_web smoke_accountant_tc accountant POST /api/agent/proposals/batch-decision "{\"ids\":[\"$MM_REMIND\"],\"decision\":\"approve\"}")"
assert_eq "$(care_body "$MM_R" | jq -r '.data.results[0].outcome')" "not_eligible" "(7) the batch decision refuses the money proposal (not_eligible)"
assert_eq "$(psql_app "select status from platform.agent_proposals where id='$MM_REMIND'")" "proposed" "(7) the money proposal is still open after the batch"

# (4) The accountant approves the reminder: the officer role is told, and the audit chain records it.
MM_R="$(care_web smoke_accountant_tc accountant POST "/api/agent/proposals/$MM_REMIND/decision" '{"decision":"approve"}')"
assert_eq "$(care_status "$MM_R")" "200" "(4) the accountant approves loan.remind"
wait_psql "select status from platform.agent_proposals where id='$MM_REMIND'" "executed" 30 || fail "(4) the approved reminder did not reach 'executed': $(psql_app "select result::text from platform.agent_proposals where id='$MM_REMIND'")"
assert_eq "$(psql_app "select count(*) from notifications where recipient_id='$MM_OFFICER_SUB' and title='Nhắc thu hồi nợ' and created_at >= '$MM_T0'")" "1" "(4) the officer role got the reminder notification"
assert_eq "$(psql_app "select count(*) from audit.events where op='LOAN_REMINDED' and row_id='loan:$MM_CONTRACT'")" "2" "(4) LOAN_REMINDED is in the audit chain once for the member and once for the officers"
assert_eq "$(psql_app "select decided_by_name is not null and decision_channel = 'web' from platform.agent_proposals where id='$MM_REMIND'")" "t" "(4) the proposal records who approved it, on the web"

# (5) The accountant raises the service fee to 50000 and approves the settlement.
MM_R="$(care_web smoke_accountant_tc accountant POST "/api/agent/proposals/$MM_SETTLE/decision" '{"decision":"approve","edited_payload":{"service_fee_vnd":50000}}')"
assert_eq "$(care_status "$MM_R")" "200" "(5) the accountant edits service_fee_vnd and approves settlement.issue"
wait_psql "select status from platform.agent_proposals where id='$MM_SETTLE'" "executed" 30 || fail "(5) the approved settlement did not reach 'executed': $(psql_app "select result::text from platform.agent_proposals where id='$MM_SETTLE'")"
assert_eq "$(psql_app "select status || ' ' || (due_on - issued_on)::text from app_coop_ledger.settlements where htx_code='TC' and household_id='$MM_HH' and season_code='$MM_SEASON'")" "ISSUED 7" "(5) the settlement is ISSUED and due 7 days after the issue day"
assert_eq "$(psql_app "select sales_vnd || ' ' || principal_vnd || ' ' || service_fee_vnd from app_coop_ledger.settlements where htx_code='TC' and household_id='$MM_HH' and season_code='$MM_SEASON'")" "$MM_T2_AMOUNT 10000000 50000" "(5) sales are the one ticket left (the voided one is netted), the debt is the delivery, the fee is the accountant's edit"
MM_SETTLEMENT=$(psql_app "select id from app_coop_ledger.settlements where htx_code='TC' and household_id='$MM_HH' and season_code='$MM_SEASON'")
assert_eq "$(psql_app "select count(*) from audit.events where op='SETTLEMENT_ISSUED' and row_id='settlement:$MM_SETTLEMENT'")" "1" "(5) SETTLEMENT_ISSUED is in the audit chain"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "(5) the audit chain is intact"
assert_eq "$(psql_app "select coalesce(sum(amount_vnd), 0) = -(s.principal_vnd + s.interest_vnd) from app_coop_ledger.postings p, app_coop_ledger.settlements s where p.htx_code='TC' and p.kind='SETTLEMENT_OFFSET' and p.source_ref like 'settlement:$MM_SETTLEMENT:offset-%' and s.id='$MM_SETTLEMENT' group by s.principal_vnd, s.interest_vnd")" "t" "(5) the ledger wrote the offset postings of the settlement (principal and interest, negative)"
# The event settlement.issued reaches coop-finance, which writes the offset repayment and closes the loan.
wait_psql "select count(*) from app_coop_finance.repayments where htx_code='TC' and contract_id='$MM_CONTRACT' and kind='SETTLEMENT_OFFSET'" "1" 45 \
  || fail "(5) coop-finance wrote no SETTLEMENT_OFFSET repayment within 90 s"
pass "(5) coop-finance wrote the SETTLEMENT_OFFSET repayment of the contract"
MM_BALANCE="$(mm_read "coop-finance/loan-balance?household_id=$MM_HH&season_code=$MM_SEASON")"
assert_eq "$(printf '%s' "$MM_BALANCE" | jq -r '[.principal_outstanding_vnd, .interest_due_vnd, .advances_outstanding_vnd] | join(" ")')" "0 0 0" "(5) loan-balance of the household in the season is 0 (read through the core)"

# ---- cleanup: the smoke's rows go, the apps with them ----
money_cleanup
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='TC' and (kind like 'app.coop-finance.%' or kind like 'app.coop-ledger.%' or dedupe_key='$MM_PLAIN_KEY')")" "0" "the smoke's proposals are deleted"
assert_eq "$(psql_app "select count(*) from core.outbox_subscriptions where name like 'app-coop-%-recv-%'")" "0" "the receiver subscriptions of the removed apps are gone"
assert_eq "$(psql_app "select count(*) from pg_namespace where nspname in ('app_dragon_fruit', 'app_coop_finance', 'app_coop_ledger')")" "0" "the three app schemas are purged"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after the money smoke"
