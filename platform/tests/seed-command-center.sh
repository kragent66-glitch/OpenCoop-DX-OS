#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Fixtures for the command center v2 browser spec (CI job browser-core, after the A3 story, before the spec):
#   (a) one notification.internal proposal of TC, rejected by smoke_manager_tc through the web decision route (a reject
#       notifies nobody);
#   (b) three open, batch-eligible notification.internal proposals of TC, each with its own subject, so each has its
#       own dedupe key.
# They go in through the internal agent API as the TC agent (client credentials, the same helpers as smoke-agent.sh and
# smoke-telegram.sh). Usage: bash platform/tests/seed-command-center.sh seed|cleanup
# `seed` exports COMMAND_CENTER_SEED={"decided":"<id>","batch":["<id>","<id>","<id>"]} to the later steps of the job
# through GITHUB_ENV. `cleanup` removes every row this script made (by the reason_vi marker) and disables the TC agent again.

set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in seed|cleanup) ;; *) echo "usage: bash platform/tests/seed-command-center.sh seed|cleanup" >&2; exit 2 ;; esac
source platform/tests/lib.sh
source platform/tests/tokens.sh
set -a; source docker/.env.local; set +a

# reason_vi of every row this script creates; cleanup matches it.
MARK="Kiểm thử Trung tâm duyệt"

# The credential file as the agent reads it from the dxos-agent-env volume (copied from smoke-agent.sh).
agent_env() {  # <HTX>
  $COMPOSE --profile tools run --rm -T --no-deps dxos-agent-env cat "/run/dxos-agent/$1.env"
}

# The TC agent's client-credentials token (copied from smoke-agent.sh; the agent must be enabled for its client to exist).
client_token() {  # <HTX>
  local creds cid csec
  creds="$(agent_env "$1")"
  cid=$(printf '%s\n' "$creds" | sed -n 's/^DXOS_AGENT_CLIENT_ID=//p')
  csec=$(printf '%s\n' "$creds" | sed -n 's/^DXOS_AGENT_CLIENT_SECRET=//p')
  curl -sf -X POST "$KC_REALM_URL/protocol/openid-connect/token" \
    -d "grant_type=client_credentials" \
    -d "client_id=$cid" \
    -d "client_secret=$csec" | jq -r '.access_token // empty'
}

# web_decide <keycloak user> <htx code> <path> <json body>: POSTs to the web as that manager's browser session and prints
# "<status> <body>". The session cookie is built inside the web container with its AUTH_SECRET, as lib-telegram.sh does.
web_decide() {
  $COMPOSE exec -T web node -e '
const crypto = require("node:crypto");
async function main() {
  const [accessToken, htxCode, path, body] = process.argv.slice(1);
  const token = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString());
  const b64u = (b) => Buffer.from(b).toString("base64url");
  const name = "authjs.session-token";
  const key = Buffer.from(crypto.hkdfSync("sha256", process.env.AUTH_SECRET, name, "Auth.js Generated Encryption Key (" + name + ")", 64));
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: token.sub, role: "manager", htxCode, accessToken, refreshToken: "smoke", accessTokenExpiresAt: token.exp, iat: now, exp: now + 3600, jti: crypto.randomUUID() };
  const header = b64u(JSON.stringify({ alg: "dir", enc: "A256CBC-HS512" }));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key.subarray(32), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(claims)), cipher.final()]);
  const al = Buffer.alloc(8);
  al.writeBigUInt64BE(BigInt(header.length * 8));
  const tag = crypto.createHmac("sha512", key.subarray(0, 32)).update(Buffer.concat([Buffer.from(header), iv, ct, al])).digest().subarray(0, 32);
  const cookie = name + "=" + [header, "", b64u(iv), b64u(ct), b64u(tag)].join(".");
  const res = await fetch("http://localhost:3000" + path, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body,
    redirect: "manual",
  });
  console.log(res.status + " " + (await res.text()).slice(0, 300));
}
main().catch((err) => { console.error(err.message); process.exit(1); });
' "$(user_token "$1")" "$2" "$3" "$4"
}

# ingest <TC agent token> <suffix>: four notification.internal proposals of TC, one proposal id per line. The first one is
# the decided proposal (a); the other three are the open batch (b). Subjects carry the suffix, so reruns do not dedupe.
ingest() {
  $COMPOSE exec -T web node -e '
const crypto = require("node:crypto");
async function main() {
  const [atTc, suffix] = process.argv.slice(1);
  const headers = { Authorization: "Bearer " + atTc, "Content-Type": "application/json" };
  // Evidence with no rows: the server checks sha256 of the canonical rows list, which is "[]".
  const digest = crypto.createHash("sha256").update("[]", "utf8").digest("hex");
  for (const n of [1, 2, 3, 4]) {
    const res = await fetch("http://apisix:9081/api/internal/agent/proposals", { method: "POST", headers, body: JSON.stringify({
      agent: "cross-check", kind: "notification.internal", reason_vi: "Kiểm thử Trung tâm duyệt " + n,
      payload: { template: "sensor_silent", slots: { parcel_code: "TC-CC-" + n, sensor: "soil_moisture", hours: 12 }, subjects: ["cc-" + suffix + "-" + n] },
      evidence: { rows: [], sha256: digest } }) });
    if (res.status !== 201) throw new Error("proposal " + n + " answered " + res.status);
    console.log((await res.json()).data.id);
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
' "$1" "$2"
}

seed() {
  echo "[command center seed]"
  ./dxos agent enable TC >/dev/null
  local at_tc ids decided b1 b2 b3 decision seed_json
  at_tc="$(client_token TC)"
  [ -n "$at_tc" ] || fail "TC agent token empty for the command center seed"

  ids="$(ingest "$at_tc" "$(date +%s)")" || fail "agent API refused the command center proposals"
  decided="$(sed -n 1p <<<"$ids")"; b1="$(sed -n 2p <<<"$ids")"; b2="$(sed -n 3p <<<"$ids")"; b3="$(sed -n 4p <<<"$ids")"
  [ -n "$decided" ] && [ -n "$b1" ] && [ -n "$b2" ] && [ -n "$b3" ] || fail "expected four proposal ids, got: $ids"
  pass "four TC notification proposals created through the internal agent API"

  decision="$(web_decide smoke_manager_tc TC "/api/agent/proposals/$decided/decision" '{"decision":"reject","note":"Kiểm thử: không gửi"}')"
  case "$decision" in "200 "*) pass "smoke_manager_tc rejects the decided proposal through the web decision route";; *) fail "decision answered: $decision";; esac
  assert_eq "$(psql_app "select status from platform.agent_proposals where id='$decided'")" "rejected" "decided proposal is rejected"

  seed_json="$(jq -nc --arg d "$decided" --arg a "$b1" --arg b "$b2" --arg c "$b3" '{decided:$d, batch:[$a,$b,$c]}')"
  echo "COMMAND_CENTER_SEED=$seed_json"
  if [ -n "${GITHUB_ENV:-}" ]; then echo "COMMAND_CENTER_SEED=$seed_json" >> "$GITHUB_ENV"; fi
}

cleanup() {
  echo "[command center cleanup]"
  local rows="select id from platform.agent_proposals where reason_vi like '$MARK%'"
  psql_app "delete from platform.telegram_outbox where proposal_id in ($rows)" >/dev/null
  psql_app "delete from platform.telegram_conversations where proposal_id in ($rows)" >/dev/null
  psql_app "delete from platform.campaign_items where proposal_id in ($rows)" >/dev/null
  psql_app "delete from platform.agent_proposals where reason_vi like '$MARK%'" >/dev/null
  ./dxos agent disable TC >/dev/null 2>&1 || true
  pass "command center proposals removed and the TC agent is disabled again"
}

case "$1" in
  seed) seed ;;
  cleanup) cleanup ;;
esac
