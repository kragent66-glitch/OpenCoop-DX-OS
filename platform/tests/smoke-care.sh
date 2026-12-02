#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Customer care (v2.5 Batch 2, A13) for TC against the Bot API stub and the LLM stub: a manager turns care on, a customer
# enters with /start shop_TC and asks, the agent claims the request and the stub answers with placeholders, the web renders
# them into telegram_outbox (a reply with a digit sends nothing and hands the chat to a person), staff list, take over and
# reply (the second person gets 409), the events carry no text, and /dung closes the session and sets care_opt_out.
# Sourced by smoke-agentic.sh after smoke-intake.sh, which left the agent running with the LLM stub; it does not run on its
# own. It adds no PASS line to make platform-smoke. The n8n workflows of tea-shop are not run here (they need the tea-shop
# install and n8n): platform/cli/tests/test_workflows.py checks them statically.

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "smoke-care.sh runs only from platform/tests/smoke-agentic.sh" >&2
  exit 2
fi

echo "[care]"
TG_CUSTOMER=900007  # Telegram account of the simulated customer; it is never linked to a user
CA_MARK="smokecare"  # a word the smoke puts in every customer sentence, to prove it never reaches an event payload
CA_REPLY_STAFF="Dạ, HTX xin chào anh chị ($CA_MARK)."
CA_SID=""
# Empty when TC has no customer_care row; otherwise its enabled flag ('t' or 'f'), put back at cleanup.
CA_PRIOR=$(psql_app "select enabled from platform.agent_settings where htx_code='TC' and agent='customer_care'")
CA_PRIOR_CHOICE=$(psql_app "select provider || '|' || coalesce(model, '') from platform.agent_settings where htx_code='TC' and agent='customer_care'")
CA_T0=$(psql_app "select now()")

# Restores what this smoke changed. The customer's session goes first: its messages and care requests follow it
# (ON DELETE CASCADE). The events in core.outbox are append-only and hold ids only, so they stay.
care_rows_cleanup() {
  psql_app "delete from platform.telegram_outbox where chat_id=$TG_CUSTOMER" >/dev/null 2>&1 || true
  psql_app "delete from platform.chat_sessions where htx_code='TC' and channel='telegram' and external_user_id='$TG_CUSTOMER'" >/dev/null 2>&1 || true
  psql_app "delete from platform.agent_runs where htx_code='TC' and agent='customer_care' and started_at >= '$CA_T0'" >/dev/null 2>&1 || true
}
care_cleanup() {
  care_rows_cleanup
  if [ -n "$CA_PRIOR" ]; then
    psql_app "update platform.agent_settings set enabled='$CA_PRIOR', provider='${CA_PRIOR_CHOICE%%|*}', model=nullif('${CA_PRIOR_CHOICE#*|}', '') where htx_code='TC' and agent='customer_care'" >/dev/null 2>&1 || true
  else
    psql_app "delete from platform.agent_settings where htx_code='TC' and agent='customer_care'" >/dev/null 2>&1 || true
  fi
}
# The EXIT trap of smoke-intake is replaced, so this one chains every earlier cleanup after its own.
trap 'care_cleanup; intake_cleanup; voice_cleanup; strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT

# care_web <keycloak user> <role> <method> <path> [json body]: the answer of the web to that user's browser session, the status
# on the first line and the body after it. The session cookie is built inside the web container with its AUTH_SECRET, as
# web_decide in seed-command-center.sh does; a POST or PUT without a body sends an empty object.
care_web() {
  $COMPOSE exec -T web node -e '
const crypto = require("node:crypto");
async function main() {
  const [accessToken, role, method, path, body] = process.argv.slice(1);
  const token = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString());
  const b64u = (b) => Buffer.from(b).toString("base64url");
  const name = "authjs.session-token";
  const key = Buffer.from(crypto.hkdfSync("sha256", process.env.AUTH_SECRET, name, "Auth.js Generated Encryption Key (" + name + ")", 64));
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: token.sub, role, htxCode: "TC", accessToken, refreshToken: "smoke", accessTokenExpiresAt: token.exp, iat: now, exp: now + 3600, jti: crypto.randomUUID() };
  const header = b64u(JSON.stringify({ alg: "dir", enc: "A256CBC-HS512" }));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key.subarray(32), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(claims)), cipher.final()]);
  const al = Buffer.alloc(8);
  al.writeBigUInt64BE(BigInt(header.length * 8));
  const tag = crypto.createHmac("sha512", key.subarray(0, 32)).update(Buffer.concat([Buffer.from(header), iv, ct, al])).digest().subarray(0, 32);
  const cookie = name + "=" + [header, "", b64u(iv), b64u(ct), b64u(tag)].join(".");
  const hasBody = method === "POST" || method === "PUT";
  const res = await fetch("http://localhost:3000" + path, {
    method,
    headers: { Cookie: cookie, ...(hasBody && { "Content-Type": "application/json" }) },
    ...(hasBody && { body: body || "{}" }),
    redirect: "manual",
  });
  console.log(res.status);
  console.log(await res.text());
}
main().catch((err) => { console.error(err.message); process.exit(1); });
' "$(user_token "$1")" "$2" "$3" "$4" "${5:-}"
}
care_status() { printf '%s\n' "$1" | head -n 1; }
care_body() { printf '%s\n' "$1" | tail -n +2; }

# Whether the LLM stub recorded a request whose body contains <needle>: prints 1 or 0.
care_llm_saw() {
  curl -sf "$LLM_STUB/control/calls" | python3 -c '
import json, sys
needle = sys.argv[1]
print(1 if any(needle in json.dumps(c["body"], ensure_ascii=False) for c in json.load(sys.stdin)["calls"]) else 0)' "$1"
}

# The reply the AI gave is the grounded one: the stored grounding has the catalogue prices (tea-shop installed) or the cooperative
# page (no catalogue), and the rendered text carries exactly those. Prints "price", "page" or "bad".
CARE_GROUNDED_PY='
import json, re, sys
grounding, text = json.loads(sys.argv[1]), sys.argv[2]
prices = {p["price_vnd"] for p in grounding.get("products") or []}
if prices:
    found = {int(m.replace(".", "")) for m in re.findall(r"(\d[\d.]*)đ", text)}
    print("price" if found and found <= prices else "bad")
else:
    page = grounding.get("htx_url")
    print("page" if page and page in text else "bad")'

# The agent needs its credentials and the LLM stub as its Anthropic endpoint (the same step as smoke-llm.sh).
for helper in tg_text tg_count tg_expect wait_psql llm_stub telegram_relay_up stub_calls; do
  declare -F "$helper" >/dev/null || fail "care smoke needs $helper from an earlier smoke (run it through smoke-agentic.sh)"
done
ensure_user smoke_officer_tc officer TC
CA_MGR_SUB="$(python3 -c 'import base64, json, sys; p = sys.argv[1].split(".")[1]; p += "=" * (-len(p) % 4); print(json.loads(base64.urlsafe_b64decode(p))["sub"])' "$(user_token smoke_manager_tc)")"
[ -n "$CA_MGR_SUB" ] || fail "no token for smoke_manager_tc (care smoke)"
# A leftover of an interrupted run would make "one conversation" false.
care_rows_cleanup

# (a) The manager turns care on for TC.
CA_R="$(care_web smoke_manager_tc manager PUT /api/agent/settings/care '{"enabled":true}')"
assert_eq "$(care_status "$CA_R")" "200" "(a) the manager turns customer care on (PUT /api/agent/settings/care)"
assert_eq "$(psql_app "select enabled from platform.agent_settings where htx_code='TC' and agent='customer_care'")" "t" "(a) the customer_care row of TC is enabled"
# A13 is a configurable agent: the switch's row starts on Ollama, so the smoke points it at Anthropic as the platform admin would
# (care_cleanup restores the row).
psql_app "update platform.agent_settings set provider='anthropic', model=null where htx_code='TC' and agent='customer_care'" >/dev/null

./dxos agent enable TC >/dev/null
llm_stub up
DXOS_AGENT_PROVIDER=anthropic ANTHROPIC_API_KEY="$LLM_KEY" ANTHROPIC_API_BASE="http://llm-test-stub:8082" $COMPOSE up -d --no-deps --force-recreate dxos-agent >/dev/null
wait_psql "select exists(select 1 from platform.service_heartbeats where service='agent:TC' and last_seen_at >= now() - interval '2 minutes')" "t" 60 \
  || fail "agent:TC has no recent heartbeat for the care smoke"
# The relay and the Bot API stub are normally still up from the earlier smokes; bring them up when they are not.
stub_calls >/dev/null 2>&1 || telegram_relay_up

# (b) The customer's deep link gives a greeting; a question gives a care request.
N=$(tg_count "$TG_CUSTOMER" "Bạn đang trò chuyện với")
tg_text "$TG_CUSTOMER" "/start shop_TC"
tg_expect "$TG_CUSTOMER" "Bạn đang trò chuyện với" "$N" || fail "(b) /start shop_TC was not greeted within 90 s"
CA_SID="$(psql_app "select id from platform.chat_sessions where htx_code='TC' and channel='telegram' and external_user_id='$TG_CUSTOMER' and workflow_kind in ('sales','cs') order by created_at desc limit 1")"
[ -n "$CA_SID" ] || fail "(b) /start shop_TC opened no sales session"
assert_eq "$(psql_app "select status from platform.chat_sessions where id='$CA_SID'")" "open" "(b) the deep link opened an open care session for TC"
tg_text "$TG_CUSTOMER" "Cho hỏi giá chè $CA_MARK"
wait_psql "select count(*) from platform.care_requests where session_id='$CA_SID'" "1" 20 || fail "(b) the customer's question made no care request"
pass "(b) the customer's question made one care request"

# (c) The agent answers through the stub; the rendered reply is in telegram_outbox.
wait_psql "select count(*) from platform.chat_messages where session_id='$CA_SID' and role='assistant'" "1" 45 \
  || fail "(c) no AI reply within 90 s (care request: $(psql_app "select status from platform.care_requests where session_id='$CA_SID' order by created_at limit 1"))"
CA_OUT="$(psql_app "select o.text from platform.telegram_outbox o join platform.chat_messages m on m.content=o.text where m.session_id='$CA_SID' and m.role='assistant' and o.chat_id=$TG_CUSTOMER and o.purpose='reply' limit 1")"
[ -n "$CA_OUT" ] || fail "(c) the AI reply has no row in telegram_outbox with purpose 'reply'"
pass "(c) the AI reply is queued in telegram_outbox (purpose reply)"
case "$CA_OUT" in *"{"*|*"}"*) fail "(c) the queued reply still has a placeholder brace: $CA_OUT" ;; esac
pass "(c) the queued reply has no unrendered brace"
CA_GROUND="$(psql_app "select grounding::text from platform.care_requests where session_id='$CA_SID' order by created_at limit 1")"
CA_KIND="$(python3 -c "$CARE_GROUNDED_PY" "$CA_GROUND" "$CA_OUT")"
case "$CA_KIND" in
  price) pass "(c) every price in the reply equals a catalogue price of the grounding" ;;
  page) pass "(c) no catalogue in this job: the reply carries the cooperative page from the grounding" ;;
  *) fail "(c) the reply is not what the grounding allows: $CA_OUT" ;;
esac
assert_eq "$(care_llm_saw "$CA_MARK")" "1" "(c) the agent asked the LLM stub (not the local model) about the customer's sentence"

# (d) A reply with a digit outside a placeholder sends nothing and hands the session to a person.
CA_REPLIES=$(psql_app "select count(*) from platform.telegram_outbox where chat_id=$TG_CUSTOMER and purpose='reply'")
tg_text "$TG_CUSTOMER" "smokebad hỏi giá $CA_MARK"
wait_psql "select status from platform.chat_sessions where id='$CA_SID'" "handed_off" 45 || fail "(d) the session was not handed off after the refused reply"
assert_eq "$(care_llm_saw "smokebad")" "1" "(d) the handoff came from the agent's answer, not from the 60 s expiry"
assert_eq "$(psql_app "select status from platform.care_requests where session_id='$CA_SID' order by created_at desc limit 1")" "done" "(d) the refused request is finished as done, not expired"
# The refused text never reaches the customer: the only new reply is the fixed handoff note (CARE_HANDOFF_NOTE), sent once.
assert_eq "$(psql_app "select count(*) from platform.telegram_outbox where chat_id=$TG_CUSTOMER and purpose='reply'")" "$((CA_REPLIES + 1))" "(d) a reply with a digit queued only the handoff note for the customer"
assert_eq "$(psql_app "select text from platform.telegram_outbox where chat_id=$TG_CUSTOMER and purpose='reply' order by created_at desc limit 1")" "Dạ, em đã chuyển tin nhắn của anh/chị tới cán bộ HTX. Anh/chị vui lòng chờ trong giây lát ạ." "(d) the customer gets the handoff note, not the refused reply"
assert_eq "$(psql_app "select count(*) || ' ' || count(*) filter (where content like '%50000%') from platform.chat_messages where session_id='$CA_SID' and role='assistant'")" "2 0" "(d) the refused reply is not stored: the assistant turns are the first reply and the handoff note"
assert_eq "$(psql_app "select status || ' ' || coalesce(assigned_to, '-') from platform.chat_sessions where id='$CA_SID'")" "handed_off -" "(d) the session is handed_off and held by nobody yet"

# (e) Staff: list, takeover (a second person gets 409), reply (only the holder).
CA_R="$(care_web smoke_manager_tc manager GET "/api/agent/conversations?status=handed_off")"
assert_eq "$(care_status "$CA_R")" "200" "(e) the manager lists the conversations"
assert_eq "$(care_body "$CA_R" | jq -r '[.data.total, .data.items[0].id] | join(" ")')" "1 $CA_SID" "(e) the list has exactly the customer's conversation"
CA_R="$(care_web smoke_manager_tc manager POST "/api/agent/conversations/$CA_SID/takeover")"
assert_eq "$(care_status "$CA_R")" "200" "(e) the manager takes the conversation over"
assert_eq "$(psql_app "select status || ' ' || coalesce(assigned_to, '-') from platform.chat_sessions where id='$CA_SID'")" "handed_off $CA_MGR_SUB" "(e) the session is held by the manager"
CA_R="$(care_web smoke_officer_tc officer POST "/api/agent/conversations/$CA_SID/takeover")"
assert_eq "$(care_status "$CA_R")" "409" "(e) a second takeover by the officer is refused with 409"
CA_R="$(care_web smoke_officer_tc officer POST "/api/agent/conversations/$CA_SID/messages" '{"text":"Em chào anh chị"}')"
assert_eq "$(care_status "$CA_R") $(care_body "$CA_R" | jq -r '.error.code')" "409 care_session_not_yours" "(e) the officer's reply on the manager's conversation is refused with care_session_not_yours"
CA_R="$(care_web smoke_manager_tc manager POST "/api/agent/conversations/$CA_SID/messages" "$(jq -nc --arg text "$CA_REPLY_STAFF" '{text: $text}')")"
assert_eq "$(care_status "$CA_R")" "201" "(e) the manager's staff reply is accepted"
assert_eq "$(psql_app "select count(*) from platform.telegram_outbox where chat_id=$TG_CUSTOMER and purpose='reply' and text=coalesce('[' || (select name from htx_profiles where htx_code='TC') || '] ', '') || '$CA_REPLY_STAFF'")" "1" "(e) the staff reply is in telegram_outbox with purpose reply, after the cooperative's name"
assert_eq "$(psql_app "select count(*) from platform.chat_messages where session_id='$CA_SID' and role='staff'")" "1" "(e) the staff turn is stored with role staff"

# (f) The events of the session hold ids only.
assert_eq "$(psql_app "select count(*) >= 2 from core.outbox where htx_code='TC' and topic='chat.customer.message' and subject='$CA_SID'")" "t" "(f) core.outbox has chat.customer.message for the session"
assert_eq "$(psql_app "select count(*) >= 2 from core.outbox where htx_code='TC' and topic='chat.session.handed_off' and subject='$CA_SID'")" "t" "(f) core.outbox has chat.session.handed_off for the session (the guard's handoff and the takeover)"
assert_eq "$(psql_app "select count(*) from core.outbox where subject='$CA_SID' and (payload::text ~* '$CA_MARK' or payload ?| array['text','content','name','message','phone'])")" "0" "(f) no event payload of the session carries message text, a name or a phone"

# (g) /dung ends it.
N=$(tg_count "$TG_CUSTOMER" "Bạn sẽ không nhận tin tự động")
tg_text "$TG_CUSTOMER" "/dung"
tg_expect "$TG_CUSTOMER" "Bạn sẽ không nhận tin tự động" "$N" || fail "(g) /dung was not answered within 90 s"
assert_eq "$(psql_app "select status || ' ' || care_opt_out::text from platform.chat_sessions where id='$CA_SID'")" "closed true" "(g) /dung closes the session and sets care_opt_out"
assert_eq "$(psql_app "select first_bad_id is null from audit.verify_chain()")" "t" "audit chain intact after the care smoke"

# (h) Care off again, then the smoke's rows go (the API and the cleanup both leave TC as it was).
CA_R="$(care_web smoke_manager_tc manager PUT /api/agent/settings/care '{"enabled":false}')"
assert_eq "$(care_status "$CA_R")" "200" "(h) the manager turns customer care off again"
care_cleanup
assert_eq "$(psql_app "select count(*) from platform.chat_sessions where htx_code='TC' and external_user_id='$TG_CUSTOMER'") $(psql_app "select count(*) from platform.telegram_outbox where chat_id=$TG_CUSTOMER")" "0 0" "(h) the smoke's sessions and outbox rows are deleted"
assert_eq "$(psql_app "select enabled from platform.agent_settings where htx_code='TC' and agent='customer_care'")" "$CA_PRIOR" "(h) the customer_care row of TC is as it was before the smoke"
