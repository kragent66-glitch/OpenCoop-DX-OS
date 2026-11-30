#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# The Phase 3 intake loop on Telegram for the shrimp cooperative ST, against the Bot API stub and the LLM stub: a farmer's sentence
# "ao A1 cho ăn 12 kg thức ăn số 2" goes through A7, the schema flow and a card to a user draft; the manager presses the signed approve
# button; shrimp-farm writes the feeding under the farmer's name; the chain of audit events holds; the farmer is told. Then the same
# message again (one proposal), 250 kg (refused with the bound's reason), a manager who sends and approves their own low draft, and a
# photo with a caption (a file evidence row). Sourced by smoke-agentic.sh after smoke-app-actions.sh (which installed shrimp-farm for ST
# and enabled the ST agent) and the assistant smoke (whose Telegram helpers are in scope); it does not run on its own.
# It adds no PASS line to make platform-smoke, so smoke-apps.sh keeps its count.

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "smoke-intake.sh runs only from platform/tests/smoke-agentic.sh" >&2
  exit 2
fi

echo "[intake]"
if [ "${M9S_WAS_INSTALLED:-1}" != "0" ]; then
  echo "SKIP: shrimp-farm was not installed by this run, so its ponds are not the demo ones (run it on a clean stack)"
  return 0
fi

TG_ST_FARMER=900005   # Telegram account linked to smoke_farmer_st
TG_ST_MANAGER=900006  # Telegram account linked to smoke_manager_st
IN_KIND="app.shrimp-farm.record_feeding"
IN_T0=$(psql_app "select now()")
IN_PROVIDER_WAS=$(psql_app "select provider from platform.agent_settings where htx_code='ST' and agent='assistant'")
IN_HASHES=""
IN_MSG_BASE=$(( $(date +%s) % 1000000 * 10 ))  # message ids of the sentences this smoke sends itself

intake_cleanup() {
  local props="select id from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND'"
  psql_app "delete from platform.telegram_outbox where proposal_id in ($props) or (chat_id in ($TG_ST_FARMER, $TG_ST_MANAGER) and created_at >= '$IN_T0')" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_conversations where telegram_user_id in ($TG_ST_FARMER, $TG_ST_MANAGER) and proposal_id is null" >/dev/null 2>&1 || true
  psql_app "delete from platform.assistant_requests where telegram_user_id in ($TG_ST_FARMER, $TG_ST_MANAGER)" >/dev/null 2>&1 || true
  psql_app "delete from platform.telegram_links where telegram_user_id in ($TG_ST_FARMER, $TG_ST_MANAGER)" >/dev/null 2>&1 || true
  [ -z "$IN_HASHES" ] || psql_app "delete from platform.telegram_link_codes where code_hash in ($IN_HASHES)" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND'" >/dev/null 2>&1 || true
  psql_app "delete from app_shrimp_farm.feedings where recorded_by_sub in ('${IN_FARMER_SUB:-none}', '${IN_MANAGER_SUB:-none}')" >/dev/null 2>&1 || true
  if [ -n "$IN_PROVIDER_WAS" ]; then
    psql_app "update platform.agent_settings set provider='$IN_PROVIDER_WAS' where htx_code='ST' and agent='assistant'" >/dev/null 2>&1 || true
  else
    psql_app "delete from platform.agent_settings where htx_code='ST' and agent='assistant' and not enabled" >/dev/null 2>&1 || true
  fi
}
# The EXIT trap of smoke-voice is replaced, so this one chains every earlier cleanup after its own.
trap 'intake_cleanup; voice_cleanup; strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT

# A text update with a message id of our choosing, so the same message can arrive twice. Arguments: the sender, the message id, the text.
IN_SAY_PY='
import json, sys
sender, message_id, text = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
print(json.dumps({"update_id": "__UPDATE_ID__", "message": {"message_id": message_id, "chat": {"id": sender, "type": "private"}, "from": {"id": sender}, "text": text}}, ensure_ascii=False).replace("\"__UPDATE_ID__\"", "__UPDATE_ID__"))'
intake_say() { stub_inject "$(python3 -c "$IN_SAY_PY" "$1" "$2" "$3")"; }  # <chat> <message id> <text>

# callback_data of the approve button signed for one proposal, on the newest keyboard sent to <chat>; empty when there is none.
intake_approve_data() {  # <chat> <proposal uuid>
  local id64
  id64="$(python3 -c 'import base64, sys; print(base64.urlsafe_b64encode(bytes.fromhex(sys.argv[1].replace("-", ""))).decode().rstrip("="))' "$2")"
  stub_calls | python3 -c '
import json, sys
chat, prefix = int(sys.argv[1]), "v1|" + sys.argv[2] + "|a|"
for call in reversed(json.load(sys.stdin)):
    if call["method"] not in ("sendMessage", "editMessageText") or call["params"].get("chat_id") != chat:
        continue
    for row in call["params"].get("reply_markup", {}).get("inline_keyboard", []):
        for button in row:
            if button.get("callback_data", "").startswith(prefix):
                print(button["callback_data"])
                sys.exit(0)
sys.exit(1)' "$1" "$id64" 2>/dev/null || true
}
# Presses the approve button of a proposal as <chat>'s own user, once the card has reached it.
intake_approve() {  # <chat> <proposal uuid>
  local data="" i
  for i in $(seq 1 30); do
    data="$(intake_approve_data "$1" "$2")"
    [ -n "$data" ] && break
    sleep 2
  done
  [ -n "$data" ] || fail "no approve button for proposal $2 reached chat $1 within 60 s (intake smoke)"
  tg_callback "$1" "$1" private "$data" "cq-intake-$TG_UPDATE_ID"
}
# The id of the open proposal made from a message: intake_proposal <sender sub> <chat> <message id>
intake_proposal() { psql_app "select id from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND' and requested_by='$1' and source_ref='telegram:$2:$3'"; }
# A sentence to the sent draft: the optional photo is skipped (or came with the message), the card is confirmed.
#   intake_send <chat> <message id> <text> <skip|attached>
intake_send() {
  local n
  if [ "$4" = skip ]; then
    n=$(tg_count "$1" "Gửi một ảnh minh chứng")
    intake_say "$1" "$2" "$3"
    tg_expect "$1" "Gửi một ảnh minh chứng" "$n" || fail "the sentence '$3' did not reach the photo step within 90 s (intake smoke)"
    tg_answer "$1" button "Bỏ qua" "Không bấm Xác nhận"
  else
    n=$(tg_count "$1" "Không bấm Xác nhận")
    tg_photo_caption "$1" "$3"
    tg_expect "$1" "Không bấm Xác nhận" "$n" || fail "the photo with '$3' did not reach the card within 90 s (intake smoke)"
  fi
  tg_answer "$1" button "Xác nhận" "Đã gửi để duyệt"
}
# Links one Telegram account to a smoke user with a one-time code (stored as its SHA-256 only), then /start.
intake_link() {  # <chat> <keycloak sub> <name> <role>
  local code hash n
  code="$(python3 -c 'import secrets; print(secrets.token_hex(4).upper())')"
  hash="$(python3 -c 'import hashlib, sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())' "$code")"
  IN_HASHES="${IN_HASHES:+$IN_HASHES, }'$hash'"
  psql_app "insert into platform.telegram_link_codes (code_hash, kind, user_id, user_name, role, htx_code, expires_at)
    values ('$hash', 'user', '$2', '$3', '$4', 'ST', now() + interval '10 minutes')" >/dev/null
  n=$(tg_count "$1" "Đã kết nối tài khoản")
  tg_text "$1" "/start $code"
  tg_expect "$1" "Đã kết nối tài khoản" "$n" || fail "the /start code of chat $1 was not answered (intake smoke)"
}
intake_sub() { python3 -c 'import base64, json, sys; p = sys.argv[1].split(".")[1]; p += "=" * (-len(p) % 4); print(json.loads(base64.urlsafe_b64decode(p))["sub"])' "$(user_token "$1")"; }

# The agent stays stopped while the rows are seeded (lesson 5 of M4); it restarts with the stub as its provider after the seeds.
$COMPOSE stop dxos-agent >/dev/null
./dxos agent enable ST >/dev/null || fail "./dxos agent enable ST failed (intake smoke)"
ensure_user smoke_farmer_st farmer ST
ensure_user smoke_manager_st manager ST
IN_FARMER_SUB="$(intake_sub smoke_farmer_st)"
IN_MANAGER_SUB="$(intake_sub smoke_manager_st)"
[ -n "$IN_FARMER_SUB" ] && [ -n "$IN_MANAGER_SUB" ] || fail "no token for the smoke users of ST (intake smoke)"
psql_app "insert into platform.agent_settings (htx_code, agent, provider) values ('ST', 'assistant', 'anthropic')
  on conflict (htx_code, agent) do update set provider = 'anthropic'" >/dev/null
intake_link "$TG_ST_FARMER" "$IN_FARMER_SUB" "Smoke Farmer ST" farmer
intake_link "$TG_ST_MANAGER" "$IN_MANAGER_SUB" "Smoke Manager ST" manager
assert_eq "$(psql_app "select count(*) from platform.telegram_links where telegram_user_id in ($TG_ST_FARMER, $TG_ST_MANAGER) and htx_code='ST' and unlinked_at is null")" "2" "the ST farmer and the ST manager are linked to Telegram"

llm_stub up
ANTHROPIC_API_KEY="$LLM_KEY" ANTHROPIC_API_BASE="http://llm-test-stub:8082" $COMPOSE up -d --no-deps --force-recreate dxos-agent >/dev/null
wait_psql "select exists(select 1 from platform.service_heartbeats where service='agent:ST' and last_seen_at >= now() - interval '2 minutes')" "t" 60 \
  || fail "agent:ST has no recent heartbeat for the intake smoke"

# The done-when: a farmer's sentence becomes a feeding line under the farmer's name, approved by one tap, with the audit chain whole.
IN_MSG1=$((IN_MSG_BASE + 1))
intake_send "$TG_ST_FARMER" "$IN_MSG1" "ao A1 cho ăn 12 kg thức ăn số 2" skip
IN_P1=$(intake_proposal "$IN_FARMER_SUB" "$TG_ST_FARMER" "$IN_MSG1")
[ -n "$IN_P1" ] || fail "the confirmed card made no proposal (intake smoke)"
assert_eq "$(psql_app "select origin || ' ' || status || ' ' || (payload->>'pond_code') || ' ' || (payload->>'amount_kg') || ' ' || (payload->>'feed_type') from platform.agent_proposals where id='$IN_P1'")" \
  "user proposed A1 12 thức ăn số 2" "the draft is a user proposal with the sentence's pond, amount and feed type"
assert_eq "$(psql_app "select count(*) from app_shrimp_farm.feedings where recorded_by_sub='$IN_FARMER_SUB'")" "0" "no feeding line is written before the manager approves"
N_REPLY=$(tg_count "$TG_ST_FARMER" "Đã ghi:")
intake_approve "$TG_ST_MANAGER" "$IN_P1"
wait_psql "select status from platform.agent_proposals where id='$IN_P1'" "executed" 30 || fail "the approved draft did not reach 'executed' within 60 s (intake smoke)"
assert_eq "$(psql_app "select recorded_by_sub || ' ' || recorded_by_name || ' ' || (fed_on = (now() at time zone 'Asia/Ho_Chi_Minh')::date)::text from app_shrimp_farm.feedings where htx_code='ST' and pond_code='A1' and feed_type='thức ăn số 2' and amount_kg=12 and recorded_by_sub='$IN_FARMER_SUB'")" \
  "$IN_FARMER_SUB Smoke Farmer ST true" "the feeding line is recorded by the farmer, not the approver, on today's Vietnam date"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after the approved feeding"
tg_expect "$TG_ST_FARMER" "Đã ghi:" "$N_REPLY" || fail "the farmer was not told 'Đã ghi:' within 90 s (intake smoke)"
pass "the farmer gets 'Đã ghi:' in Telegram after the approval"

# The same message once more, after its draft was decided: the source dedupes it, so no second proposal and no second line.
n=$(tg_count "$TG_ST_FARMER" "Gửi một ảnh minh chứng")
intake_say "$TG_ST_FARMER" "$IN_MSG1" "ao A1 cho ăn 12 kg thức ăn số 2"
tg_expect "$TG_ST_FARMER" "Gửi một ảnh minh chứng" "$n" || fail "the repeated message did not reach the photo step (intake smoke)"
tg_answer "$TG_ST_FARMER" button "Bỏ qua" "Không bấm Xác nhận"
tg_answer "$TG_ST_FARMER" button "Xác nhận" "đã được gửi để duyệt trước đó"
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND' and source_ref='telegram:$TG_ST_FARMER:$IN_MSG1'")" "1" "the same Telegram message again is still one proposal"

# 250 kg is over the bound: the farmer is told why in the chat and nothing reaches the approver.
IN_BEFORE=$(psql_app "select count(*) from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND'")
N_BOUND=$(tg_count "$TG_ST_FARMER" "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg.")
N_AMOUNT=$(tg_count "$TG_ST_FARMER" "Số kg cho ăn")
intake_say "$TG_ST_FARMER" $((IN_MSG_BASE + 2)) "ao A1 cho ăn 250 kg thức ăn số 2"
tg_expect "$TG_ST_FARMER" "Số kg cho ăn" "$N_AMOUNT" || fail "the 250 kg sentence did not ask the amount again (intake smoke)"
tg_text "$TG_ST_FARMER" "250"
tg_expect "$TG_ST_FARMER" "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg." "$N_BOUND" \
  || fail "250 kg was not refused with the bound's reason within 90 s (intake smoke)"
pass "250 kg is refused in the chat with the reason of the bound"
assert_eq "$(psql_app "select count(*) from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND'")" "$IN_BEFORE" "the refused 250 kg made no proposal"
psql_app "delete from platform.telegram_conversations where telegram_user_id=$TG_ST_FARMER and proposal_id is null" >/dev/null

# A manager sends a low draft of their own and approves it: allowed, because it is low risk and not money.
IN_MSG3=$((IN_MSG_BASE + 3))
intake_send "$TG_ST_MANAGER" "$IN_MSG3" "ao A2 cho ăn 5 kg thức ăn số 1" skip
IN_P3=$(intake_proposal "$IN_MANAGER_SUB" "$TG_ST_MANAGER" "$IN_MSG3")
[ -n "$IN_P3" ] || fail "the manager's confirmed card made no proposal (intake smoke)"
intake_approve "$TG_ST_MANAGER" "$IN_P3"
wait_psql "select status from platform.agent_proposals where id='$IN_P3'" "executed" 30 || fail "the manager's own approved draft did not reach 'executed' (intake smoke)"
assert_eq "$(psql_app "select count(*) from app_shrimp_farm.feedings where htx_code='ST' and pond_code='A2' and amount_kg=5 and recorded_by_sub='$IN_MANAGER_SUB'")" "1" "a manager's own low draft, approved by the same manager, is written under their name"

# A photo with a caption: the caption is the sentence and the photo rides along as a file evidence row under intake/ST/.
intake_send "$TG_ST_FARMER" 0 "ao A1 cho ăn 7 kg thức ăn số 3" attached
IN_P4=$(psql_app "select id from platform.agent_proposals where htx_code='ST' and kind='$IN_KIND' and requested_by='$IN_FARMER_SUB' and payload->>'amount_kg'='7'")
[ -n "$IN_P4" ] || fail "the photo with a caption made no proposal (intake smoke)"
assert_eq "$(psql_app "select jsonb_array_length(evidence->'rows') || ' ' || (evidence->'rows'->0->>'table') || ' ' || ((evidence->'rows'->0->>'id') like 'intake/ST/%')::text from platform.agent_proposals where id='$IN_P4'")" \
  "1 file true" "the draft cites one file row, the photo kept under intake/ST/"
intake_approve "$TG_ST_MANAGER" "$IN_P4"
wait_psql "select status from platform.agent_proposals where id='$IN_P4'" "executed" 30 || fail "the draft with a photo did not reach 'executed' (intake smoke)"
assert_eq "$(psql_app "select count(*) from app_shrimp_farm.feedings where htx_code='ST' and pond_code='A1' and amount_kg=7 and recorded_by_sub='$IN_FARMER_SUB'")" "1" "the draft with a photo is carried out"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after the intake smoke"
