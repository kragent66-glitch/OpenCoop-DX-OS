#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Autonomous mode (M12, low risk only since Phase 3) for TC. The mode is turned on directly in SQL, a smoke shortcut: the
# enable route needs a fresh browser login (auth_time), which a bash smoke cannot hold. Then, through the internal proposals
# route: a low notice runs on the next tick with channel autopilot; with the agent stopped, a low notice blocked through the web
# does not run when the tick is called by hand; a medium tightening settings change gets no run_at and is not shadow-eligible
# (the mode runs low risk only); /dung from the linked manager stops the mode and clears the run_at of a pending low notice;
# a loosening settings change never gets a run_at (test 31). Sourced by smoke-agentic.sh after smoke-staff.sh and
# smoke-mcp.sh, which left the owner linked, the relay up and the agent running; it does not run on its own. It adds no PASS
# line to make platform-smoke, so smoke-apps.sh keeps its count.

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "smoke-autopilot.sh runs only from platform/tests/smoke-agentic.sh" >&2
  exit 2
fi

# The relay and the web are the same preconditions as the MCP smoke, which skips without the web.
if [ "${WEB_UP:-0}" != "1" ]; then
  echo "SKIP: autopilot smoke needs the web (run make web-up && SMOKE_REQUIRE_WEB=1 bash platform/tests/smoke-agentic.sh)"
  return 0
fi

echo "[autopilot]"
M12_T0=$(psql_app "select now()")
M12_NONE="00000000-0000-0000-0000-000000000000"
# The route checks the digest of the evidence rows: for no rows it is sha256 of the canonical JSON "[]".
M12_EMPTY_EVIDENCE="$(python3 -c 'import hashlib; print(hashlib.sha256(b"[]").hexdigest())')"
# One subject per proposal: the 24-hour dedupe of the route judges duplicates by kind and subjects.
M12_SUBJECTS="array['m12-notice-tc','m12-block-tc','m12-dung-tc','harvest-ready.harvest_window_days','field-watch.heat_c','field-watch.heavy_rain_mm','m12-probation']"
M12_ROWS="select id from platform.agent_proposals where htx_code='TC' and subject_ids && $M12_SUBJECTS"

# Restores what this smoke changed: the mode (the row is removed, so TC is back to off), its proposals and their messages,
# and the notices of the run. The EXIT trap of smoke-staff is replaced, so this one chains it after its own cleanup.
autopilot_cleanup() {
  psql_app "delete from platform.autopilot where htx_code='TC'" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_outbox where proposal_id in ($M12_ROWS)" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_conversations where proposal_id in ($M12_ROWS)" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_proposals where id in ($M12_ROWS)" >/dev/null 2>&1 || true
  psql_app "delete from notifications where created_at >= '$M12_T0'" >/dev/null 2>&1 || true
}
trap 'autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT

# Posts one proposal through the internal route as the TC agent and prints its id. A dedupe answer has no id and fails.
m12_post() {  # <agent> <kind> <payload json>
  local body
  body="$(jq -nc --arg agent "$1" --arg kind "$2" --argjson payload "$3" --arg empty "$M12_EMPTY_EVIDENCE" \
    '{agent: $agent, kind: $kind, payload: $payload, reason_vi: "Kiểm thử tự vận hành M12", evidence: {rows: [], sha256: $empty}}')"
  $COMPOSE exec -T web node -e '
const [token, body] = process.argv.slice(1);
fetch("http://apisix:9081/api/internal/agent/proposals", {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body,
}).then(async (res) => {
  const json = await res.json().catch(() => ({}));
  if (res.status !== 201 || !json?.data?.id) { console.error(res.status, JSON.stringify(json)); process.exit(1); }
  console.log(json.data.id);
}).catch((err) => { console.error(err); process.exit(1); });' "$M12_AT" "$body"
}

M12_AT=$(client_token TC)

# Calls the tick by hand, as the agent does, and prints its answer. Defined above its first use.
m12_tick() {
  $COMPOSE exec -T web node -e '
fetch("http://apisix:9081/api/internal/agent/autopilot/tick", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.argv[1], "Content-Type": "application/json" },
  body: "{}",
}).then(async (res) => {
  const text = await res.text();
  if (res.status !== 200) { console.error(res.status, text); process.exit(1); }
  console.log(text);
}).catch((err) => { console.error(err); process.exit(1); });' "$M12_AT"
}
[ -n "$M12_AT" ] || fail "agent token for TC is empty (autopilot smoke)"
M12_SUB="$(python3 -c 'import base64, json, sys; p = sys.argv[1].split(".")[1]; p += "=" * (-len(p) % 4); print(json.loads(base64.urlsafe_b64decode(p))["sub"])' "$(user_token smoke_manager_tc)")"

# Clean slate: no leftover of a crashed run, and no open TC proposal that the mode could pick up while it is on.
autopilot_cleanup
psql_app "update platform.agent_proposals set status = 'expired' where htx_code = 'TC' and status = 'proposed'" >/dev/null

# The mode on for TC, enabled by smoke_manager_tc (an officer or manager of TC is who the real enable screen records).
psql_app "insert into platform.autopilot (htx_code, enabled, enabled_by, enabled_by_name, enabled_at, unlocked_kinds, daily_cap, last_manager_activity_at)
  values ('TC', true, '$M12_SUB', 'Smoke Manager TC', now(), '{}', 50, now())" >/dev/null
assert_eq "$(psql_app "select enabled::text from platform.autopilot where htx_code='TC'")" "true" "autonomous mode is on for TC (seeded in SQL)"

# The probation (v1.25): a kind runs on its own only after at least 10 decisions of a person in 30 days, at least 90% of
# them matching what the mode would have done (shadow_auto). Seed that history for the two kinds this smoke runs; it is
# removed as soon as this section ends, so no later smoke reads it.
psql_app "insert into platform.agent_proposals (htx_code, agent, kind, payload, reason_vi, evidence, risk, status, origin, dedupe_key,
    expires_at, decision_channel, decided_by, decided_by_name, decided_at, shadow_auto, subject_ids)
  select 'TC', 'smoke', k.kind, '{}'::jsonb, 'Lịch sử thử thách (smoke)', '[]'::jsonb, k.risk, 'executed', 'agent',
    'm12-probation-' || k.kind || '-' || g, now() + interval '1 day', 'web', '$M12_SUB', 'Smoke Manager TC',
    now() - interval '1 hour', true, array['m12-probation']
  from (values ('notification.internal', 'low'), ('agent.settings.update', 'medium')) as k(kind, risk), generate_series(1, 10) as g" >/dev/null
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='TC' and subject_ids && array['m12-probation']")" "20" \
  "the probation history is seeded: 10 matched decisions for each kind the mode will run"

# 1. A low notice runs on the next tick (window 0) as the agent's tick reaches the web, with channel autopilot.
M12_NOTICE=$(m12_post field-watch notification.internal "$(jq -nc \
  '{template: "sensor_silent", slots: {parcel_code: "P-TC-002", sensor: "soil_moisture", hours: 8}, subjects: ["m12-notice-tc"]}')") \
  || fail "the internal notice was not accepted by the internal proposals route (autopilot smoke)"
assert_eq "$(psql_app "select shadow_auto::text from platform.agent_proposals where id='$M12_NOTICE'")" "true" \
  "the low notice is recorded as one the mode would run (shadow_auto)"
wait_psql "select status || ':' || coalesce(decision_channel, '') from platform.agent_proposals where id='$M12_NOTICE'" "executed:autopilot" 60 \
  || fail "the low notice was not executed with channel autopilot within 120 s (does dxos-agent post the tick?)"
pass "a low notice runs on the next tick, executed with channel autopilot"

# 2. A low notice blocked through the web before the tick does not run. The agent is stopped so that no tick of its own runs
# between the creation and the block (a low proposal is due at once); the smoke calls the tick by hand afterwards.
$COMPOSE stop dxos-agent >/dev/null
M12_BLOCKED=$(m12_post field-watch notification.internal "$(jq -nc \
  '{template: "sensor_silent", slots: {parcel_code: "P-TC-002", sensor: "soil_moisture", hours: 9}, subjects: ["m12-block-tc"]}')") \
  || fail "the notice to block was not accepted by the internal proposals route (autopilot smoke)"
assert_eq "$(psql_app "select (run_at is not null)::text || ':' || status from platform.agent_proposals where id='$M12_BLOCKED'")" "true:proposed" \
  "a low notice is due at once (run_at set) and waits for the tick"
case "$(web_status_as smoke_manager_tc TC "/api/agent/proposals/$M12_BLOCKED/block" POST body)" in
  '200 '*'"outcome":"blocked"'*) pass "the web's block route answers blocked" ;;
  *) fail "POST /api/agent/proposals/<id>/block did not answer 200 blocked" ;;
esac
assert_eq "$(psql_app "select (blocked_by is not null)::text || ':' || (run_at is null)::text || ':' || status from platform.agent_proposals where id='$M12_BLOCKED'")" \
  "true:true:proposed" "the block sets blocked_by, clears run_at and leaves the proposal proposed"
m12_tick >/dev/null || fail "the tick called by hand did not answer 200 (autopilot smoke)"
assert_eq "$(psql_app "select status || ':' || coalesce(decision_channel, '') from platform.agent_proposals where id='$M12_BLOCKED'")" "proposed:" \
  "the blocked notice did not run on the tick"

# A medium tightening settings change is for a person: no run_at, not shadow-eligible, and it stays proposed.
M12_MEDIUM=$(m12_post improvement agent.settings.update '{"agent": "harvest-ready", "thresholds": {"harvest_window_days": 5}}') \
  || fail "the tightening settings change was not accepted by the internal proposals route (autopilot smoke)"
assert_eq "$(psql_app "select (run_at is null)::text || ':' || coalesce(shadow_auto::text, 'null') || ':' || status from platform.agent_proposals where id='$M12_MEDIUM'")" \
  "true:false:proposed" "a medium proposal gets no run_at, is not shadow-eligible and stays proposed (low risk only)"

# 3. A loosening change never gets a run_at (test 31).
M12_LOOSE=$(m12_post improvement agent.settings.update '{"agent": "field-watch", "thresholds": {"heavy_rain_mm": 20}}') \
  || fail "the loosening settings change was not accepted by the internal proposals route (autopilot smoke)"
assert_eq "$(psql_app "select (run_at is null)::text || ':' || coalesce(shadow_auto::text, 'null') from platform.agent_proposals where id='$M12_LOOSE'")" \
  "true:false" "test 31: a loosening settings change gets no run_at and is not shadow-eligible"
# 4. /dung from the linked manager stops the mode and returns every pending window to normal approval (test 21). The agent is
# still stopped, so the low notice created now keeps its run_at until /dung clears it.
M12_PENDING=$(m12_post field-watch notification.internal "$(jq -nc \
  '{template: "sensor_silent", slots: {parcel_code: "P-TC-002", sensor: "soil_moisture", hours: 10}, subjects: ["m12-dung-tc"]}')") \
  || fail "the notice for /dung was not accepted by the internal proposals route (autopilot smoke)"
assert_eq "$(psql_app "select (run_at is not null)::text from platform.agent_proposals where id='$M12_PENDING'")" "true" \
  "a pending low notice has a run_at before /dung"

M12_STOP_TEXT="Đã dừng tự vận hành. Các việc đang chờ chuyển về chờ duyệt."
n=$(tg_count "$TG_OWNER" "$M12_STOP_TEXT")
tg_text "$TG_OWNER" "/dung"
tg_expect "$TG_OWNER" "$M12_STOP_TEXT" "$n" || fail "no '$M12_STOP_TEXT' reply to /dung within 90 s"
pass "/dung replies with the stop text"
assert_eq "$(psql_app "select enabled::text || ':' || coalesce(stop_reason, '') from platform.autopilot where htx_code='TC'")" "false:manual" \
  "/dung stops the mode with reason manual"
# Pending means still proposed: the notice that already ran keeps its run_claimed_at.
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='TC' and status = 'proposed' and (run_at is not null or run_claimed_at is not null)")" "0" \
  "every pending run_at of TC is cleared by the stop"
assert_eq "$(psql_app "select status || ':' || (run_at is null)::text from platform.agent_proposals where id='$M12_PENDING'")" "proposed:true" "the pending proposal is back to normal approval"

# The probation history served this section only.
psql_app "delete from platform.agent_proposals where htx_code='TC' and subject_ids && array['m12-probation']" >/dev/null

# The agent ran before this section (the staff and MCP smokes leave it up); the sections after it need it.
$COMPOSE up -d --no-deps dxos-agent >/dev/null
