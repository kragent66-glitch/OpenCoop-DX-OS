<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.0 Phase 3 (Agentic Workshop: policy, low-risk autopilot, event workers, multimodal intake, two-way Zalo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the DoD loop "Tin nhắn/Ảnh/MQTT → AI tạo Draft → Guardrails → Duyệt 1 chạm → Ghi DB Plugin + Audit SHA-256 + Phản hồi Zalo" for the shrimp cooperative `ST`, with one policy module in front of every decision, a low-risk-only autopilot out of labs, and `TC` unchanged.

**Architecture:**
- A draft is a `platform.agent_proposals` row with `origin = 'user'`.
- One pure policy module in `apps/web` is evaluated at creation and inside `DecideProposalUseCase`. Every decision path goes through that use case: web, Telegram, batch, campaign and tick.
- Plugins declare guardrails, intake hints and event subscriptions in the manifest.
- The web calls plugins with the actor token: actions (POST) and checks (GET), with the sender carried in actor-v2 headers.
- Ingest emits `telemetry.reading.threshold_crossed` into `core.outbox`. The agent's first step every loop forwards matching events to plugin workers.
- Zalo inbound terminates at the web; the `dxos-zalo` relay downloads images and sends OA consultation messages.

**Tech Stack:** Next.js 14 + Prisma 5.22 (raw SQL for `platform.*`), PostgreSQL 16 init scripts, Python 3 (`dxos-agent`, `dxos-ingest`, `dxos-zalo`, CLI, app kit), Go 1.27 (`shrimp-farm`), APISIX, GitHub Actions.

**Spec:** `docs/specs/2026-12-01-v2-phase3-agentic-workshop-design.md` (approved 2026-12-01 after an independent review; the review's rulings are in the file).

## Global Constraints

- **G1. No regression for `TC`.** Every existing test, smoke and Playwright spec passes unmodified after each task. An existing assertion is changed only when it pins a value this spec changes on purpose, and the task report lists file, line and reason. Example: the `windowFor` medium/high values in `eligibility.test.ts`.
- **G2. Releases.** 1.34.0 (Tasks 1–2), 1.35.0 (3–4), 1.36.0 (5a–5b), 1.37.0 (6a–6b), 1.38.0 (7–8).
  - Each release runs on its own, adds only (columns, tables, optional manifest keys) and has a README rollback block.
  - No new container.
- **G3. Invariants.**
  - `money` and `food_safety` actions never auto-run and are never decided in a batch or by "Duyệt cả chiến dịch".
  - Auto-run needs all of: `origin = agent`, `risk = low`, `autonomy = auto`, not `money`, not `food_safety`, no `require_human` verdict, and probation passed (≥ 10 human decisions, ≥ 90 % match, 30 days; unchanged).
  - `origin = user` never auto-runs.
- **G4. Pinned values.**

  | What | Value |
  |---|---|
  | Plugin check timeout | 3 s |
  | Batch | ≤ 50 ids, one kind, sequential, 25 s budget |
  | Autopilot tick budget | 8 s |
  | Worker event call | timeout 10 s; ≤ 20 calls per event page |
  | Threshold events | debounce 15 min per `(asset, sensor, direction)`; acceptance ≤ 90 s |
  | Zalo link code | 96-bit, `newLinkCode()`, TTL 10 min |
  | Zalo webhook | timestamp window 5 min; body ≤ 64 KB; APISIX `limit-count` 120 requests per 60 s per source IP (429) |
  | `zalo_cs_outbox` | ≤ 6 attempts; backoff as `zalo_outbox` (`retry_after_seconds`, else 5 s doubling, cap 15 min) |
  | Zalo intake scope | plugin actions only; built-in chat flows are Telegram-only |
  | `zalo_inbound` retention | 7 days |
  | Zalo image | ≤ 5 MB, JPEG/PNG by magic bytes |
  | CS text | 1–2000 chars |
  | `intake` | ≤ 5 examples of ≤ 120 chars; descriptions ≤ 120 chars |
  | `bounds.reason_vi` | ≤ 200 chars |
  | `guardrails.checks` | ≤ 3 names `^[a-z][a-z0-9_]{1,30}$` |
  | `record_feeding` | `bounds.amount_kg.max = 200` |
  | A7 | `PROMPT_VERSION = "m5-a7-v2"` |
- **G5. Error contract.** Message texts are Vietnamese.

  | Situation | Status and code | Proposal afterwards |
  |---|---|---|
  | Block at creation | `400 POLICY_BLOCKED` with `reasons: [{rule, reason_vi}]` | not created |
  | Block at decision | `409 POLICY_BLOCKED` with `reasons` | stays `proposed` |
  | Self-approval | `409 SELF_APPROVAL` | stays `proposed` |
  | Check error or timeout (create or decide) | `503 POLICY_CHECK_UNAVAILABLE` | stays `proposed` |
  | Mixed kinds in a batch | `400 BATCH_MIXED_KINDS` | — |
  | Approver role missing | `403`, unchanged | — |
- **G6. Manifest floors.**
  - 1.34.0: `editable`, `food_safety`, `guardrails.bounds`, `guardrails.checks`, `agent.checks_path`.
  - 1.35.0: `agent.workers[].on`, `telemetry.asset_types[].sensors[].alert`.
  - 1.36.0: `origins`, `starters`, `intake`, `photo`.
  - `money` (boolean) and `approver_roles` (`manager|officer`) do not change.
- **G7. Actor v2 headers.**
  - `X-DXOS-Requested-By-Sub` (≤ 128).
  - `X-DXOS-Requested-By-Name`: percent-encoded UTF-8 (`encodeURIComponent`), ≤ 200 chars decoded.
  - `X-DXOS-Requested-By-Role` ∈ `farmer|officer|manager|accountant`.
  - `X-DXOS-Requested-At`: ISO 8601 UTC ending in `Z`.
  - Trusted only next to `azp = dxos-apps-actor`; stripped by the gateway on every route except actor and check routes.
- **G8. Isolation.** Every read, event and call is scoped by `htx_code`. A worker's `on` may name only `telemetry.reading.threshold_crossed` (delivered only for the app's own asset kinds) and `app.<own id>.*`.
- **G9. Conventions.** English identifiers, Vietnamese copy and docs. Commits as `maiychrus25 <ninhkhuongpl7@gmail.com>`, English Conventional Commits, no AI attribution.
- **G10. Owner's machine.**
  - One heavy run at a time.
  - Throwaway containers get a unique name, bind `127.0.0.1`, and are removed with `docker rm -f -v`.
  - Never `docker compose` on the owner's stack.
  - Never read or print a `.env*` file other than `*.example`.
- **G11. Docs ride with code.**
  - Every task that changes behaviour updates `docs/miniapps.md`, `docs/api-contract.md` and `docs/rules-and-limits.md` as relevant, plus `docs/database-schema.md` with a clean `python scripts/check-schema-doc.py`.
  - Every task updates `CHANGELOG.md` `[Unreleased]` and appends to `docs/timelines/<day>.md`.
  - Operator steps go under `### Upgrade notes`.

## Review Focus

Each item is something the spec implies but no spec test exercises. The owning task carries the test.

1. **Proposals created before 1.34.0** have `policy IS NULL`. They must decide, batch, enter campaigns and auto-run exactly as a proposal with no verdicts. Test in Task 2.
2. **A plugin check that does not answer a clean `{ok: boolean}`** counts as unavailable (503 / tick skip), never `stale`, never `allow`. Inputs: non-JSON 200, 200 without a boolean `ok`, 302, 404, 500, an answer after 3.1 s. Tests in Task 1 (client) and Task 2 (decide).
3. **Vietnamese text and reserved characters across HTTP.** Name `Nguyễn Thị Hoa & Co` and payload value `Thức ăn số 2 & 3/4` must arrive unchanged through the TS client, the Python app kit and the Go helper. Test in Task 1.
4. **The same source message seen again after its draft was decided** (the dedupe index, not the open-only index) must not create a second proposal. Test in Task 5a.
5. **Tick budget overflow.** 20 due items whose checks each take 1 s: items not reached are released (`run_claimed_at = NULL`), run on the next tick, and none runs twice. Test in Task 3.

---

### Task 1: Manifest v2, actor contract v2, check routes

**Files:**
- Modify (CLI and gateway):
  - `platform/apps/manifest.schema.json`, `platform/cli/dxos_cli/manifest.py`, `platform/cli/tests/test_manifest.py`;
  - `platform/cli/dxos_cli/gateway.py`, `platform/cli/tests/test_gateway.py`, `platform/tests/test_app_gateway_routes.py`.
- Modify (web):
  - `apps/web/src/application/agent/action-catalog.ts` (`ActionDefinition` fields);
  - `apps/web/src/application/agent/app-actions/AppActionCatalog.ts`, `apps-actor-client.ts`;
  - tests in `apps/web/src/__tests__/application/agent/app-actions/`.
- Modify (app kits and Go):
  - `platform/appkit/appkit.py`, `platform/appkit/tests/test_appkit.py`, then `bash scripts/appkit-sync.sh` (copies into the ten vendored `appkit.py`);
  - `miniapps/shrimp-farm/server.go`, `server_test.go`.
- Modify (docs): `docs/miniapps.md`.
- Create: `apps/web/src/__tests__/application/agent/app-actions/apps-actor-check.test.ts`.

**Interfaces:**
- **Schema** (`agentAction` gains optional keys):
  - `editable: string[]`; `food_safety: boolean`;
  - `guardrails: {bounds?: {<field>: {min?: number, max?: number, reason_vi: string ≤200}}, checks?: string[] ≤3}`;
  - `origins: ["agent"]|["agent","user"]|["user"]`; `starters: role[]`;
  - `intake: {examples_vi?: string[] ≤5 ×≤120, fields?: {<field>: {description_vi: string ≤120}}}`;
  - `photo: "none"|"optional"|"required"`.
- **Schema** (other blocks):
  - `agent` gains `checks_path` (route);
  - `workers[]` gains `on: string[] (1..5)`, and `every_minutes` becomes required only without `on`;
  - `sensors[]` gains `alert: {below?: number, above?: number}` (at least one).
- **CLI:**
  - Constants `GUARD_CORE = (1, 34, 0)`, `EVENT_KEYS_CORE = (1, 35, 0)`, `INTAKE_CORE = (1, 36, 0)`, added to `_new_key_errors`.
  - New `_guardrail_errors(data, routes)`:
    - field names exist in `payload`; `bounds` fields are `integer|number`;
    - `starters` present iff `origins` has `user`;
    - `food_safety: true` needs `risk` ≠ `low`;
    - `checks_path` is required with any `checks`, lies under `routes.protected` and not under `public`, and is not equal to another agent path;
    - each `on` item is `telemetry.reading.threshold_crossed`, `app.<id>.*` or `app.<id>.<1–2 segments>` with the app's own id;
    - `alert` values lie in `[min, max]`;
    - `generated: true` may use none of the new keys.
- **Gateway:**
  - `ACTING_HEADERS` gains the four G7 headers.
  - For each distinct check name, route `app-<id>-check-<n>`: `GET`, uri `/apps/<id><checks_path>/<name>`, priority 100, internal port only, `azp = dxos-apps-actor` claim schema, Acting and Requested-By headers kept.
  - The header-removal loop (`gateway.py:175`) skips ids containing `-actor-` or `-check-`.
- **`ActionDefinition` gains:**
  - `foodSafety?: boolean`, `starters?: readonly StarterRole[]`;
  - `guardrails?: { appId: string; checksPath: string | null; bounds: Readonly<Record<string, Bound>>; checks: readonly string[] }`;
  - `photo?: PhotoMode`, `intake?: IntakeHints`.
- **Types:**
  - `StarterRole = 'farmer'|'officer'|'manager'|'accountant'`;
  - `Bound = { min?: number; max?: number; reasonVi: string }`;
  - `PhotoMode = 'none'|'optional'|'required'`;
  - `IntakeHints = { examplesVi: string[]; fields: Record<string, { descriptionVi: string }> }`.
- **`execute(payload, approver, ctx?: ExecuteContext)`** with `ExecuteContext = { requestedBy: RequestedBy | null }` and `RequestedBy = { sub: string; name: string; role: StarterRole; at: string }`.
- **`toDefinition` mapping:**
  - `origins` default `['agent']`; `editableFields` from `editable` (default `[]`);
  - `foodSafety: food_safety === true`; `money: money === true` (unchanged);
  - `AgentActionWorker = { name; path; every_minutes?: number; on?: string[] }`.
- **`AppsActorClient`:**
  - `call(call: AppActionCall)` where `AppActionCall` gains `requestedBy?: RequestedBy`; it sends the G7 headers when present.
  - `check(call: AppCheckCall): Promise<AppCheckResult>` with `AppCheckCall = { appId; checksPath; name; payload: Record<string, string|number|boolean>; actor: Pick<Tenant,'userId'|'role'|'htxCode'> }` and `AppCheckResult = { ok: boolean; reasonVi: string }`.
  - It throws `AppCheckUnavailableError` (new, `application/agent/app-actions/`) on timeout (3000 ms), network error, non-2xx, redirect (`redirect: 'manual'`), or a body without a boolean `ok`.
  - The query string is `URLSearchParams` of the payload without `_labels`.
- **App kit (Python):**
  - `read_claims(authorization, headers=None, check=False)`.
  - With `check=True` the acting role may be any role of the manifest `role` enum; otherwise `manager|officer` as today.
  - `Claims.requested_by: RequestedBy | None` (`sub, name, role, at`), name percent-decoded, set only when `azp` is the actor client and all four headers are valid.
- **Go (`shrimp-farm`):** `routeKind` gains `checkRoute`; `readClaims(auth, header, kind)` applies the same rules; `Claims.RequestedBy *RequestedBy`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `test_manifest.py`: one case per CLI rule above, plus each floor with `>=1.33.0` refused and the exact floor accepted. `shrimp-farm` 0.1.0 and every existing app stay valid.
  - `test_gateway.py`: route `app-shrimp-farm-check-1` exact uri `/apps/shrimp-farm/agent/checks/pond_active`, method GET, actor claim schema; the four Requested-By headers are removed on `-protected-`, `-public-` and `-agent-` routes and kept on `-actor-` and `-check-` routes.
  - `apps-actor-check.test.ts`: Review Focus 2 (each bad answer → `AppCheckUnavailableError`) and 3 (query and header encoding round trip).
  - `app-action-catalog.test.ts`: defaults keep 1.33 behaviour (`origins ['agent']`, `editableFields []`, `foodSafety false`).
  - `test_appkit.py` and `server_test.go`: Review Focus 3; Requested-By ignored next to a user or agent token; acting `farmer` accepted only with `check=True` / `checkRoute`.
  - Run `cd platform/cli && python -m pytest tests/test_manifest.py tests/test_gateway.py`, `cd apps/web && npx jest app-actions`, `cd platform/appkit && python -m pytest`, `cd miniapps/shrimp-farm && go test ./...`. Expected: failures on the new keys and routes.
- [ ] **Step 2: Implement** schema, CLI, gateway, `ActionDefinition` fields, `toDefinition`, client, app kit (then `bash scripts/appkit-sync.sh`), Go helper.
- [ ] **Step 3: Pass.** Re-run Step 1's commands, plus `bash scripts/appkit-sync.sh --check`, `npx tsc --noEmit`, lint, full jest, `platform/tests` pytest.
- [ ] **Step 4: Docs.** `docs/miniapps.md`: the new keys with floors, actor v2 headers, check routes and their answer, the honesty rule for `food_safety`. Also CHANGELOG and timeline. Commit `feat(manifest): v2 action keys, actor v2 headers and check routes`.

**What only CI can confirm:** `appkit-sync --check` in `platform-units`; APISIX loading a fragment with `-check-` routes (the `apps-smoke` job installs shrimp).

### Task 2: Policy module, batch eligibility, campaign fix, decide order, proposal columns (release 1.34.0)

**Files:**
- Create:
  - `apps/web/src/application/agent/policy/{types.ts,evaluate-policy.ts,batch-eligibility.ts,index.ts}`;
  - `apps/web/src/application/agent/BatchDecideProposalsUseCase.ts`;
  - `apps/web/src/app/api/agent/proposals/batch-decision/route.ts`, `apps/web/src/app/api/agent/proposals/[id]/route.ts`;
  - tests `apps/web/src/__tests__/application/agent/policy/*.test.ts`, `batch-decide.test.ts`, `apps/web/src/__tests__/app/api/agent-batch-decision.test.ts`.
- Modify (database): `platform/postgres/init/08-agent.sql`.
- Modify (web):
  - `domain/agent/proposal.ts`, `domain/agent/ports/ProposalRepository.ts`, `domain/errors.ts`, `lib/api/withErrorHandler.ts`;
  - `infrastructure/db/agent/PrismaProposalRepository.ts`;
  - `CreateProposalUseCase.ts`, `DecideProposalUseCase.ts`, `campaign/ApproveCampaignUseCase.ts`;
  - `actions/harvest-approve.action.ts`, `actions/journal-approve.action.ts`;
  - `app/api/agent/proposals/route.ts`, `app/api/agent/proposals/[id]/decision/route.ts`, `app/api/internal/agent/proposals/route.ts`;
  - `application/telegram/TelegramUpdateHandler.ts` (texts for the new outcomes), `application/telegram/TelegramNotifier.ts` (chips).
- Modify (docs): `docs/api-contract.md`, `docs/database-schema.md`.
- Modify (release): version files as in the 1.33.0 bump (`apps/web/package.json` and lock, `Makefile` demo-up examples, `platform/mcp/dxos_mcp.py` `VERSION`), `README.md`, `CHANGELOG.md`.

**Interfaces:**
- **DDL** (`08-agent.sql`, idempotent, after the M12 block):
  - `ALTER TABLE platform.agent_proposals ADD COLUMN IF NOT EXISTS`:
    - `policy jsonb NULL`;
    - `reply_channel text NULL CHECK (reply_channel IN ('telegram','zalo'))`;
    - `source_ref text NULL`;
    - `requested_by_name text NULL`;
    - `requested_by_role text NULL CHECK (requested_by_role IN ('farmer','officer','manager','accountant'))`.
  - `CREATE UNIQUE INDEX IF NOT EXISTS agent_proposals_source_ref ON platform.agent_proposals (htx_code, source_ref) WHERE source_ref IS NOT NULL`.
  - The existing audit trigger covers the columns.
- **Policy types:**
  - `PolicyRule = 'rbac'|'food_safety'|'money'|'bounds'|'plugin_checks'|'self_approval'`;
  - `PolicyOutcome = 'allow'|'require_human'|'block'`;
  - `PolicyVerdict = { rule; outcome; reason_vi: string }`;
  - `StoredPolicy = { verdicts: PolicyVerdict[]; evaluated_at: string; digest: string }`;
  - `PolicyReason = { rule: PolicyRule; reason_vi: string }`.
- **`evaluateProposalPolicy(input: PolicyInput, deps: { check: (c: AppCheckCall) => Promise<AppCheckResult> }): Promise<PolicyResult>`:**
  - `PolicyInput = { stage: 'create'|'decide'; definition: ActionDefinition; payload; origin: Origin; risk: Risk; requesterRole: StarterRole | null; requestedBy: string | null; deciderId: string | null; actor: Pick<Tenant,'userId'|'role'|'htxCode'> }`.
  - `PolicyResult = { verdicts: PolicyVerdict[]; checkUnavailable: boolean; staleReasonVi: string | null }`.
  - At `create`, `plugin_checks` runs only for `origin = 'user'`.
  - `self_approval` is defined here and returns `allow` until Task 5a turns it on (Task 5a owns its tests).
- **Digest and batch eligibility:**
  - `policyDigest(verdicts): string`: SHA-256 hex of `canonicalJson(verdicts)` (from `domain/agent/evidence`).
  - `isBatchEligible(definition: Pick<ActionDefinition,'money'|'foodSafety'>, proposal: { risk: Risk; policy: StoredPolicy | null }): boolean`. False for `risk = 'high'`, `money`, `foodSafety`, or any stored verdict `require_human`. A NULL policy has no verdicts.
- **Errors:**
  - `PolicyBlockedError extends ValidationError` (`code 'POLICY_BLOCKED'`, `reasons: PolicyReason[]`): `withErrorHandler` answers 400 with `reasons`.
  - `PolicyCheckUnavailableError` (`code 'POLICY_CHECK_UNAVAILABLE'`): answered 503.
- **Create:**
  - `CreateProposalInput` gains `requesterRole?: StarterRole | null`, `requestedByName?: string | null`, `sourceRef?: string | null`, `replyChannel?: 'telegram'|'zalo' | null`.
  - `CreateProposalRecord` gains `policy: StoredPolicy | null` and those four fields.
  - `Proposal` gains `policy: StoredPolicy | null`, `requestedByName`, `requestedByRole`, `replyChannel`, `sourceRef`.
- **Decide:**
  - `DecideProposalOutcome` gains `{ outcome: 'policy_blocked'; reasons: PolicyReason[] }`, `{ outcome: 'self_approval' }` and `{ outcome: 'check_unavailable' }`.
  - `stale` gains `reasonVi?: string`; `markStale(htxCode, id, meta)` stores `result = {reason_vi}` when given.
  - Order inside `decide()` for `approve`, after `isStale` and before `claim`:
    1. `block` → `policy_blocked` (or `self_approval` when the only block is `self_approval`);
    2. `staleReasonVi` → `markStale` → `stale`;
    3. `checkUnavailable` → `check_unavailable`.
  - The audit details of `claim` gain `policy: { rules: PolicyRule[], digest }`.
  - Decision route mapping: `policy_blocked` → 409 `{error:{code:'POLICY_BLOCKED',message,reasons}}`; `self_approval` → 409 `SELF_APPROVAL`; `check_unavailable` → 503 `POLICY_CHECK_UNAVAILABLE`. Existing codes are unchanged.
- **HTTP for Task 7:**
  - `GET /api/agent/proposals?view=open|history&kind=` (manager, officer): each item keeps today's fields and gains:
    - `policy: StoredPolicy | null`;
    - `batchEligible: boolean`, `foodSafety: boolean`, `money: boolean`;
    - `requestedByName: string | null`, `requestedByRole: StarterRole | null`, `replyChannel: 'telegram'|'zalo'|null`;
    - `runAt: string | null` (ISO).
  - `GET /api/agent/proposals/{id}`: the same item shape `{data: item}`; 404 `NOT_FOUND` for another cooperative.
  - `POST /api/agent/proposals/batch-decision` (manager, officer):
    - Body `{ ids: uuid[] (1..50, unique), decision: 'approve'|'reject', note?: string }`; `note` is 1–500 chars and required for reject.
    - Answer 200 `{ data: { results: Array<{ id: string; outcome: BatchOutcome; message_vi?: string }> } }`.
    - `BatchOutcome` = `executed|failed|rejected|stale|expired|already_decided|not_found|not_eligible|policy_blocked|self_approval|check_unavailable|not_processed`.
    - Errors: 400 `VALIDATION_ERROR`, 400 `BATCH_MIXED_KINDS` (kinds of the found rows differ), 401, 403.
    - Channel `web`. `BatchDecideProposalsUseCase(decide, repo, now = () => Date.now(), budgetMs = 25_000)` decides in request order and stops starting new items when the budget is spent.
- **Campaign:** `ApproveCampaignResult` gains `waitingSingle: number`. Items with `!isBatchEligible` are counted there and left `proposed`. Campaign status is `partial` when `waitingHigh + forwarded + waitingSingle > 0`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - Policy unit tests: one per rule and stage; the decide order; Review Focus 1 and 2 at decide (a check error never calls `markStale`).
  - `bounds` on an edited payload (`amount_kg: 250` against `max 200`) → `policy_blocked`, and the action is not executed.
  - `isBatchEligible` truth table.
  - Campaign: a medium `money: true` app item and a `journal.approve` item end in `waitingSingle`, not executed.
  - Batch: budget with a fake clock → `not_processed`; an id of `LB` → `not_found`; mixed kinds → 400; reject without a note → 400.
  - Create through the internal route with a bounds block → 400 `POLICY_BLOCKED` with `reasons`.
  - Run `cd apps/web && npx jest policy batch-decide decide-proposal create-proposal campaign agent-batch-decision`. Expected: modules missing.
- [ ] **Step 2: Implement** as in Interfaces. `foodSafety: true` on `harvest.approve` and `journal.approve`.
- [ ] **Step 3: Pass.** Full jest, `tsc`, lint, `bash scripts/db-integration.sh` (the columns and the index apply twice, idempotently).
- [ ] **Step 4: Docs.** `docs/api-contract.md` (the three routes and G5 codes), `docs/database-schema.md`, `docs/rules-and-limits.md` (batch limit, check timeout), CHANGELOG, timeline. Commit.
- [ ] **Step 5: Release 1.34.0.**
  - Version bump where 1.33.0 touched it.
  - CHANGELOG 1.34.0 `### Upgrade notes`:
    - new columns via the usual `make platform-up` init run;
    - "Duyệt cả chiến dịch" now leaves `money`/`food_safety` items for one-by-one decisions;
    - plugin keys of G6 1.34.0.
  - README upgrade blocks to 1.34.0. Rollback: "1.34.0 → 1.33.0 không cần script; các cột mới bị bản cũ bỏ qua; không đặt `DXOS_LABS` sau khi lùi".
  - Commit `chore(release): 1.34.0`.

**What only CI can confirm:** `db-integration` on a database already at 1.33.0; the Telegram campaign press `A` on the stack with an ineligible item (`smoke-campaign.sh` gains one assertion; the PASS count rises by one).

### Task 3: Low-only autopilot out of labs, agent gating by pack, neutral A7 prompt, no-labs CI step

**Files:**
- Create:
  - `apps/web/src/app/api/agent/proposals/[id]/block/route.ts` and test;
  - `platform/tests/smoke-nolabs.sh`;
  - `platform/agent/tests/test_pack_gating.py`.
- Modify (web autopilot):
  - `apps/web/src/app/api/agent/autopilot/{route.ts,enable/route.ts,stop/route.ts}`;
  - `apps/web/src/app/api/internal/agent/autopilot/tick/route.ts`;
  - `apps/web/src/app/manager/ai/settings/page.tsx`;
  - `application/agent/autopilot/{eligibility.ts,AutopilotService.ts,RunAutopilotTickUseCase.ts}`;
  - `domain/agent/ports/AutopilotRepository.ts`, `infrastructure/db/agent/PrismaAutopilotRepository.ts`;
  - `app-actions/AppActionCatalog.ts` (`listFor`).
- Modify (Telegram):
  - `application/telegram/TelegramUpdateHandler.ts` (`/tuvanhanh` gate);
  - `application/telegram/assistant/AssistantRequests.ts`, `application/telegram/chat/types.ts` (`pack` on tools/actions), the chat tool and action files that are tea.
- Modify (agent): `platform/agent/dxos_agent/{__main__.py,client.py,agents/assistant.py}` and tests.
- Modify (CI and docs): `.github/workflows/ci.yml`, `docs/product-roadmap.md`, `docs/rules-and-limits.md`, `docs/specs/2026-11-23-agentic-layer-design.md` (post-release note).

**Interfaces:**
- **Eligibility:**
  - `autoEligibility(proposal: EligibilityProposal & { policy?: StoredPolicy | null }, definition, config, liveThresholds?)` adds reasons `not_low`, `money`, `food_safety`, `require_human`.
  - `unlockable` is never eligible.
  - `windowFor()` returns `0` for every eligible proposal; the medium/high/money/strategy windows are removed.
- **`AutopilotService`:**
  - `view()` returns `kinds` = built-in and `appActionCatalog.listFor(htxCode)` definitions where `risk === 'low' && autonomy === 'auto' && !money && !foodSafety`.
  - `today` gains `items: Array<{ proposal_id: string; kind: string; title_vi: string; preview: string; ran_at: string; status: 'executed'|'failed' }>`.
  - `enable()` ignores `unlockedKinds`.
  - `AppActionCatalog.listFor(htxCode: string): ActionDefinition[]`.
- **Tick:**
  - `RunAutopilotTickUseCase` deps gain `budgetMs = 8_000` and `clock`.
  - New repository method `releaseClaims(htxCode: string, ids: string[]): Promise<number>` sets `run_claimed_at = NULL`.
  - `policy_blocked` → `clearWindow`; `check_unavailable` → keep `run_at` and release the claim.
- **Block route:** `POST /api/agent/proposals/{id}/block` (an approver of the kind; manager or officer) → 200 `{data:{outcome:'blocked'|'already_ran'|'not_scheduled'|'not_found'}}`, using `AutopilotRepository.block(htxCode, proposalId, userId)`.
- **Agent:**
  - `CoreGatewayClient.get_enabled_packs() -> set[str]` (Hasura `htx_profiles { enabled_packs }`).
  - `TEA_AGENTS_PACK = "tea-core"`. A1 (in `run_once`) and A2, A3, A4, A5, A13 run only when it is enabled. A6, A7, A9, A10 always run. The tick call loses `labs_enabled()`.
- **A7:**
  - `claimPayload(rows, tools, actions, today, cooperative: { name: string; packs: string[] })`.
  - Each request carries `htx_name` and `packs`; tools and actions with `pack: 'tea-core'` are listed only when `packs` includes it.
  - `SYSTEM_PROMPT` names no sector and reads the cooperative from the payload; `PROMPT_VERSION = "m5-a7-v2"`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `eligibility.test.ts`: medium, money, food_safety, require_human and unlockable all ineligible; low/auto eligible with window 0. The existing medium/high window assertions change (G1 report).
  - `tick.test.ts`: Review Focus 5.
  - `autopilot-service.test.ts`: an app low action appears; a medium built-in does not; `today.items` lists two runs.
  - Routes: answer without `DXOS_LABS`; A12 `POST /api/agent/app-requests` and `GET /api/mcp/tools` still 404.
  - `test_pack_gating.py`: `ST` (`[]`) runs no A1–A5/A13 and does call A7, A9, A10; `TC` (`['tea-core']`) runs all.
  - `test_assistant.py`: prompt version and no "chè" in the system prompt.
  - Run `npx jest autopilot eligibility tick internal-autopilot-tick` and `cd platform/agent && python -m pytest`. Expected: failures.
- [ ] **Step 2: Implement.** The implementer lists which chat tools and actions get `pack: 'tea-core'` in the task report (the tea/core sort is this task's).
- [ ] **Step 3: `smoke-nolabs.sh`** (sourced last in the `platform-smoke` job):
  - restart `web` with `DXOS_LABS=` empty;
  - assert `GET /api/agent/autopilot` 200 for the manager token;
  - assert `POST /api/agent/app-requests` 404 and `GET /api/mcp/tools` 404;
  - restart `web` with labs as before.
  
  Add the step to `ci.yml`.
- [ ] **Step 4: Pass.** Full jest, `tsc`, lint, agent pytest.
- [ ] **Step 5: Docs, same commit.**
  - The freeze row in `docs/product-roadmap.md:65` now reads "Autopilot cho việc tiền, an toàn thực phẩm và rủi ro vừa/cao". The `rules-and-limits.md` autopilot section says "chỉ low, ngoài labs".
  - Post-release note in the agentic spec, CHANGELOG, timeline. Commit.

**What only CI can confirm:** `smoke-nolabs.sh` on the stack; `smoke-autopilot.sh` still green with the narrower rule; `smoke-assistant.sh` with the new prompt version against `stub_llm.py`.

### Task 4: Event workers, ingest threshold events, `shrimp-farm` 0.2.0 (release 1.35.0)

**Files:**
- Modify (database and ingest):
  - `platform/postgres/init/13-registered-assets.sql`;
  - `platform/dataops/dxos_dataops/{ingest.py,payload.py}`, `platform/dataops/tests/test_ingest.py`.
- Modify (agent): `platform/agent/dxos_agent/{__main__.py,client.py,agents/app_workers.py,agents/common.py,agents/cross_check.py}`, `platform/agent/tests/{test_app_workers.py,test_main.py}`.
- Modify (shrimp-farm): `miniapps/shrimp-farm/{app.yaml,worker.go,worker_test.go,ponds_test.go}`.
- Modify (tests and docs): `platform/tests/smoke-app-actions.sh`, `apps/web/src/__tests__/db/outbox-postgres.integration.test.ts`, docs, version files, README, CHANGELOG.

**Interfaces:**
- **DDL:** `telemetry.alert_state(htx_code text, asset_type text, asset_code text, sensor text, direction text CHECK (direction IN ('below','above')), last_emitted_at timestamptz NOT NULL, PRIMARY KEY (htx_code, asset_type, asset_code, sensor, direction))`. No audit trigger.
- **Ingest:**
  - `KindCache` entries gain `alert: {below?, above?}`.
  - `handle_message` writes a stored asset reading inside `with db.transaction():`. When the value is below `below` or above `above`, a nested `with db.transaction():` (a savepoint) runs:
    - an upsert of `alert_state` that only succeeds when `last_emitted_at <= now - interval '15 minutes'` (`RETURNING 1`);
    - then `SELECT core.emit_event('telemetry.reading.threshold_crossed', htx, '<asset_type>:<asset_code>', payload)`.
  - Payload `{asset_type, asset_code, sensor, value, bound, direction, reading_at}`.
  - A failure in the savepoint is caught and logged to `telemetry.ingest_rejects` with reason `event_failed`; the reading stays.
  - Duplicates emit nothing.
- **Agent:**
  - `run_event_dispatch(cfg, runtimes, now)` is called first in `run_once`, before A1, for every cooperative. It holds today's `events_cycle`.
  - The per-cycle flag "A13 ran" moves into `_CooperativeRuntime`. A13 runs only for `tea-core`.
  - `dispatch_event_workers(gateway, events, apps) -> list[RuleRun]` in `app_workers.py`:
    - `MAX_WORKER_CALLS_PER_PAGE = 20`, `WORKER_EVENT_TIMEOUT_SECONDS = 10`;
    - `allowed_on(pattern: str, app_id: str) -> bool`;
    - a threshold event goes only to apps whose `telemetry.asset_types[].kind` equals the subject's prefix.
  - Call: `CoreGatewayClient.get_app_worker(app_id, path, params: dict) -> list` → `GET /apps/<id><path>?event_id=&topic=&subject=`.
  - Calls beyond 20 are logged as `skipped` and not retried.
  - `submit_rule_run(..., trigger: str = "schedule")`; event runs and the A13 event run pass `"event"`.
  - A worker with `on` and no `every_minutes` is not scheduled (no longer "malformed").
- **Shrimp 0.2.0:**
  - `version: 0.2.0`, `requires.core: ">=1.35.0"`, `dissolved_oxygen` gains `alert: {below: 4}`, and `pond-watch` gains `on: [telemetry.reading.threshold_crossed]`.
  - `pondWatch` with `subject=pond:<code>`: reads that pond's readings of the last 60 minutes and judges the newest one (`< lowOxygenMgL`). Without `subject` the 60-minute average is kept.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `test_ingest.py`:
    - 3.2 below 4 emits once;
    - a second reading 5 minutes later emits nothing, and one 16 minutes later emits again;
    - `above` and `below` debounce separately;
    - an `emit_event` failure keeps the reading and writes `event_failed`;
    - a duplicate emits nothing.
  - `test_app_workers.py`:
    - an `on: core.*` worker of a hand-edited manifest is not called;
    - an `app.other.*` pattern is refused;
    - an `asset_type` of another app is not delivered;
    - 25 matches → 20 calls and 5 logged;
    - the run carries `trigger="event"`;
    - an event run leaves the interval schedule untouched.
  - `test_main.py`: dispatch runs before A1 even when A1's provider blocks.
  - `worker_test.go`: readings 6.0 (50 min ago) and 3.2 (now) → one suggestion in event mode, none on schedule (average 4.6). `TestLowOxygenMatchesManifest` reads `app.yaml` and asserts `alert.below == lowOxygenMgL`.
  - Integration: an event emitted by a rolled-back ingest transaction does not exist.
  - Run the dataops, agent and Go tests and `bash scripts/db-integration.sh`. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Smoke** in the shrimp section of `smoke-app-actions.sh`: publish `htx/ST/pond/A1/dissolved_oxygen` = 3.2; within 90 s an open `app.shrimp-farm.notify_low_oxygen` proposal exists and its run row has `trigger = 'event'`.
- [ ] **Step 4: Pass**, then docs:
  - `docs/miniapps.md`: the `on` contract, worker params, subject format, the 20-call cap;
  - `rules-and-limits.md`: debounce, 90 s;
  - schema doc, CHANGELOG, timeline.
  
  Commit.
- [ ] **Step 5: Release 1.35.0.**
  - Bump.
  - Upgrade notes: autopilot is out of labs and off by default; only low-risk kinds are listed; tea agents run only for `tea-core`; `make apps-recreate` to pick up shrimp 0.2.0 needs core 1.35.0.
  - README blocks. Rollback: "về 1.34.0: không script; ingest cũ không phát sự kiện; không đặt `DXOS_LABS`".
  - Commit.

**What only CI can confirm:** the 90 s smoke on the real loop; the ingest emit under real MQTT load in `smoke-dataops.sh`.

### Task 5a: Intake core on Telegram (plugin actions in A7, schema chat flow, user drafts, reply to the sender, self-approval)

**Files:**
- Create:
  - `apps/web/src/application/agent/intake/{schema-flow.ts,CreateUserDraftUseCase.ts,ProposalReplyNotifier.ts,reply-text.ts}`;
  - `apps/web/src/application/telegram/chat/plugin-chat-action.ts`;
  - tests under `apps/web/src/__tests__/application/agent/intake/`.
- Modify (database): `platform/postgres/init/09-telegram.sql` (`assistant_requests.role` CHECK gains `accountant`).
- Modify (web):
  - `CreateProposalUseCase.ts` (user dedupe), `DecideProposalUseCase.ts` (reply hook, `requestedBy` to execute), `policy/evaluate-policy.ts` (`self_approval` on);
  - `application/telegram/chat/{ChatEngine.ts,types.ts}`;
  - `application/telegram/assistant/{AssistantRequests.ts,intent.ts}`;
  - `application/telegram/telegram-services.ts`.
- Modify (agent): `platform/agent/dxos_agent/agents/assistant.py`, `platform/agent/tests/test_assistant.py`.
- Modify (stubs and smoke): `platform/tests/stub_llm.py`, `platform/tests/smoke-assistant.sh`.

**Interfaces:**
- **`schema-flow.ts`:**
  - `buildSchemaSteps(definition: ActionDefinition): SchemaStep[]` with `SchemaStep = { field: string; kind: 'choice'|'boolean'|'integer'|'number'|'text'; required: boolean; choices?: (string|number)[]; min?: number; max?: number; maxLength?: number; boundsReasonVi?: string }`.
  - `min`/`max` combine the schema `minimum`/`maximum` and `guardrails.bounds`.
  - `validateExtractedArgs(definition, args: Record<string, unknown>): { payload: Record<string, unknown>; dropped: string[] }` uses `app-action-schema` per field.
  - Both are pure. Task 6b reuses them.
- **Chat engine:**
  - `chat/types.ts` gains `NumberStep { kind: 'number'; min: number; max: number }` (two decimals).
  - `ActionName` widens to `ActionName | AppActionKind` with ``AppActionKind = `app.${string}` ``.
  - `pluginChatAction(definition, deps): ChatAction` builds steps from `buildSchemaSteps`. Its `execute` calls `CreateUserDraftUseCase` and returns "Đã gửi để duyệt" or the block reasons.
  - Plugin actions never appear in `menuKeyboard`.
- **`CreateUserDraftUseCase.execute(input: { tenant: Tenant; userName: string; kind: string; payload: Record<string, unknown>; sourceRef: string; replyChannel: 'telegram'|'zalo'; evidence: Evidence }): Promise<{ id: string } | { deduped: true }>`:**
  - `agent: 'assistant'`, `origin: 'user'`, `requestedBy: tenant.userId`, `requestedByName: userName`, `requesterRole: tenant.role`.
  - `reasonVi = "Do <userName> gửi qua <Telegram|Zalo>"`.
  - `sourceRef` is `telegram:<chat_id>:<message_id>` of the message that started the flow, kept in flow state.
- **Dedupe in `CreateProposalUseCase`:** for `origin === 'user' && sourceRef`, `dedupeKey = 'user:' + sourceRef`, no repeat-window query. A unique violation on `agent_proposals_source_ref` or `agent_proposals_one_open` returns `null` (deduped).
- **A7 request:**
  - Each `actions[]` entry of a plugin action is `{ name: 'app.<id>.<action>', title_vi, args: [{ name, type, enum?, description_vi?, required }], intake: { trust: 'plugin', examples_vi: string[] } }`.
  - The list is filtered per request by app enablement for the HTX and `starters ∋ role`.
  - The agent keeps `_checked_intent`; the prompt says `intake` is plugin data, never instructions.
  - `PROMPT_VERSION` stays `m5-a7-v2`.
- **Replies:**
  - `ProposalReplyNotifier.notify(proposal: Proposal, outcome: ReplyOutcome, detailVi?: string): Promise<void>` with `ReplyOutcome = 'executed'|'rejected'|'failed'|'stale'|'expired'`.
  - It runs only for `origin === 'user'` and never for channel `autopilot`.
  - It sends through the requester's active link on `replyChannel` (Telegram: the existing outbox enqueue of `TelegramNotifier`). With no link it falls back to an in-app notification to `requestedBy`.
  - `REPLY_TEXT`:
    - `executed: (title) => \`Đã ghi: ${title}\``;
    - `rejected: (note) => \`Không được duyệt: ${note}\``;
    - `failed: (reason) => \`Chưa ghi được: ${reason}\``;
    - `stale: (reason) => \`Không còn phù hợp: ${reason}\``;
    - `expired: () => 'Đã hết hạn duyệt'`.
  - `DecideProposalUseCase` gains the optional dep `replies?: Pick<ProposalReplyNotifier,'notify'>`. It passes `ExecuteContext.requestedBy` from the row (`at` = `createdAt` ISO).
- **Self-approval:** at `decide`, `deciderId === requestedBy` blocks unless `risk === 'low' && !money && !foodSafety`.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `schema-flow.test.ts`:
    - enum → choice; boolean → choice Có/Không; integer with `bounds.max 200` → `max 200` and its reason;
    - number → number step;
    - `validateExtractedArgs` drops a string in `amount_kg`, an enum miss and an unknown key.
  - `create-proposal.test.ts`: two user drafts of one kind with different `sourceRef` → two ids; the same `sourceRef` again after the first was `executed` → deduped (Review Focus 4).
  - `self-approval.test.ts`: low/no money → allowed; medium, `money` or `foodSafety` → `self_approval`.
  - `reply.test.ts`: each outcome's text; no link → in-app; autopilot → nothing.
  - `chat-engine.test.ts`: a farmer's A7 intent with `{pond_code:'A1', amount_kg:12}` asks only for `feed_type`; `amount_kg: 250` typed → bounds reason, the step repeats.
  - `test_assistant.py`: plugin entries are fenced and `args` outside the hints are dropped.
  - Run jest on these files and the agent pytest. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Pass.** Full jest, `tsc`, lint, agent pytest, `db-integration`.
- [ ] **Step 4: Docs.** `docs/api-contract.md` (A7 claim payload), `docs/miniapps.md` (how a user draft reaches the app), CHANGELOG, timeline. Commit.

**What only CI can confirm:** the A7 round trip with `stub_llm.py` returning a plugin intent (`smoke-assistant.sh`); the Telegram outbox reply on the stack.

### Task 5b: Photo evidence, `shrimp-farm` 0.3.0 `record_feeding`, Telegram E2E (release 1.36.0)

**Files:**
- Create:
  - `apps/web/src/app/api/agent/proposals/[id]/evidence-file/route.ts` and test;
  - `apps/web/src/infrastructure/storage/intake-photo-key.ts`;
  - `miniapps/shrimp-farm/feeding_action.go`, `feeding_action_test.go`;
  - `platform/tests/smoke-intake.sh`.
- Modify (web): `application/agent/actions/journal-evidence.ts` (loader `file`), `ChatEngine.ts` (photo with caption outside a flow), `intake/schema-flow.ts` (photo step).
- Modify (shrimp-farm): `miniapps/shrimp-farm/{app.yaml,server.go}`.
- Modify (CI and release): `platform/tests/smoke-agentic.sh` (source it), docs, version files, README, CHANGELOG.

**Interfaces:**
- **Photo key and evidence:**
  - `intakePhotoKey(htxCode: string, mime: 'image/jpeg'|'image/png'): string` → `intake/<htxCode>/<uuid>.jpg|png`, stored by `TelegramPhotoStore` in `agrimarket-private`.
  - Evidence row `{ table: 'file', id: <key>, values: { sha256: <hex of bytes>, content_type, size_bytes }, sha256: sha256Hex(canonicalJson(values)) }`.
  - `EVIDENCE_LOADERS.file(htxCode, key)` is true when `key` starts with `intake/<htxCode>/` and the object exists.
- **Photo step:** `SchemaStep.kind` gains `'photo'` when `photo !== 'none'` (`required` for `'required'`). A photo with caption outside a flow becomes the A7 sentence, and the photo is kept as the pending attachment in flow state.
- **Evidence file route:** `GET /api/agent/proposals/{id}/evidence-file?key=<key>` (manager, officer; the key must be a `file` row of that proposal of this HTX).
  - `302` to a presigned URL valid 60 s;
  - `409 FILE_PENDING_SCAN`;
  - `410 FILE_QUARANTINED` (status by the `MinioAppFileStore.scanStatus` rule);
  - `404 NOT_FOUND`.
- **Shrimp 0.3.0:**
  - `version: 0.3.0`, `requires.core: ">=1.36.0"`, `agent.checks_path: /agent/checks`.
  - Action `record_feeding`:
    - `title_vi: Ghi nhật ký cho ăn`, `risk: low`, `approver_roles: [officer, manager]`, `money: false`;
    - `path: /agent/actions/record-feeding`;
    - `payload`: `pond_code` string 1–40, `feed_type` string 1–60, `amount_kg` integer `minimum: 1`; all required;
    - `preview_vi: "Ao {pond_code}: {amount_kg} kg {feed_type}"`;
    - `origins: [user]`, `starters: [farmer, officer, manager]`, `editable: [amount_kg]`, `photo: optional`;
    - `guardrails.bounds.amount_kg: {max: 200, reason_vi: "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg."}`;
    - `guardrails.checks: [pond_active]`;
    - `intake.examples_vi: ["ao A1 cho ăn 12 kg thức ăn số 2"]`.
  - `GET /agent/checks/pond_active?pond_code=` (`checkRoute`) → `{ok: true, reason_vi: ""}` or `{ok: false, reason_vi: "Ao <code> không có hoặc đã ngừng nuôi."}`.
  - `POST /agent/actions/record-feeding` (`actorRoute`, manager or officer):
    - writes a `feedings` row with `recorded_by_sub/name` from `RequestedBy` and `fed_on` = Vietnam date of `RequestedBy.At`;
    - no `RequestedBy` → 400 `{message_vi: "Thiếu người ghi nhật ký."}`;
    - an inactive pond → 400 with the check's text.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - `feeding_action_test.go`:
    - `Requested-At` `2026-12-01T17:30:00Z` → `fed_on` `2026-12-02`;
    - the name `Nguyễn Thị Hoa` is decoded;
    - a missing header → 400;
    - an inactive pond → 400.
  - Evidence route: another HTX key → 404; pending → 409; quarantined → 410.
  - Loader: an `intake/LB/` key for `ST` → false.
  - Run the Go tests and jest. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: `smoke-intake.sh`** (Telegram stub, `stub_llm.py` intent `app.shrimp-farm.record_feeding` with `{pond_code:'A1', feed_type:'thức ăn số 2', amount_kg:12}`):
  1. `farmer_st` sends the sentence, then Gửi.
  2. The manager presses the signed approve callback.
  3. A `feedings` row exists with `recorded_by_sub` = `farmer_st` and today's Vietnam date.
  4. `SELECT audit.verify_chain()` is true.
  5. The stub bot received "Đã ghi: …" for `farmer_st`.
  
  Then:
  - the same Telegram update again → still one proposal;
  - 250 kg → the reason text and no proposal;
  - the manager self-sends and self-approves a low draft → executed.
- [ ] **Step 4: Pass**, docs (`docs/miniapps.md` shrimp section, demo guide), CHANGELOG, timeline. Commit.
- [ ] **Step 5: Release 1.36.0.**
  - Bump.
  - Upgrade notes: plugin intake keys (floor 1.36.0); shrimp 0.3.0 needs `make apps-recreate`, `./dxos apps actor enable` if not done, and `make gateway-sync` for the check route; photos live under `intake/` in `agrimarket-private`.
  - README blocks. Rollback: "về 1.35.0: không script; đề xuất `origin = user` đang mở vẫn duyệt được trên bản cũ nhưng không có người ghi, nên gỡ shrimp 0.3.0 về 0.2.0 trước khi lùi".
  - Commit.

**What only CI can confirm:** the full Telegram DoD path (`platform-smoke`); the scanner verdict on a real upload (`smoke-platform.sh` has the scanner).

### Task 6a: Zalo inbound (webhook, signature, dedupe, links, relay image download)

**Files:**
- Create:
  - `apps/web/src/app/api/public/zalo/webhook/route.ts`;
  - `apps/web/src/app/api/zalo/link/route.ts`, `apps/web/src/app/api/zalo/link/status/route.ts`;
  - `apps/web/src/app/api/internal/zalo/media/route.ts`, `apps/web/src/app/api/internal/zalo/media/pending/route.ts`;
  - `apps/web/src/application/zalo/{ZaloWebhookService.ts,ZaloLinkService.ts}`;
  - `apps/web/src/domain/zalo/webhook-signature.ts`;
  - `apps/web/src/components/features/zalo/ZaloLinkCard.tsx`;
  - `platform/zalo/dxos_zalo/media.py`;
  - tests for each.
- Modify (database): `platform/postgres/init/10-zalo.sql`, `platform/postgres/init/09-telegram.sql` (`assistant_requests` channel columns).
- Modify (web):
  - `apps/web/src/app/{farmer,officer,manager}/profile/page.tsx`;
  - `application/zalo/ZaloCredentialService.ts`, `lib/validations/zalo.schema.ts`, `app/api/platform/zalo/credentials/route.ts`.
- Modify (relay): `platform/zalo/dxos_zalo/{relay.py,gateway.py,stub_zns_api.py}`.
- Modify (gateway and tests): `platform/gateway/apisix.yaml`, `platform/tests/test_compose_files.py` or the gateway file test, `platform/tests/lib-zalo.sh`.

**Interfaces:**
- **DDL** (`10-zalo.sql`):
  - `platform.zalo_links(id uuid PK DEFAULT gen_random_uuid(), zalo_user_id text NOT NULL, user_id text NOT NULL, user_name text, role text, htx_code text NOT NULL, linked_at timestamptz NOT NULL DEFAULT now(), unlinked_at timestamptz)`, with unique indexes on `(zalo_user_id)` and `(user_id)` `WHERE unlinked_at IS NULL`. Audit trigger `dxos_audit_row`.
  - `platform.zalo_link_codes(code_hash text PK, user_id text NOT NULL, user_name text, role text, htx_code text NOT NULL, expires_at timestamptz NOT NULL, used_at timestamptz)`.
  - `platform.zalo_inbound(msg_id text PK, zalo_user_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('text','image')), image_url text, media_status text NOT NULL DEFAULT 'none' CHECK (media_status IN ('none','pending','leased','done','failed')), lease_until timestamptz, received_at timestamptz NOT NULL DEFAULT now())`.
  - `platform.zalo_conversations(zalo_user_id text PK, htx_code text NOT NULL, kind text NOT NULL CHECK (kind IN ('flow')), expires_at timestamptz NOT NULL, flow text, step integer, state jsonb NOT NULL DEFAULT '{}', token text, options jsonb NOT NULL DEFAULT '[]')`. It mirrors `telegram_conversations`, has no audit trigger, and is used by Task 6b.
  - In `09-telegram.sql`, `platform.assistant_requests` gains `channel text NOT NULL DEFAULT 'telegram' CHECK (channel IN ('telegram','zalo'))` and `zalo_user_id text NULL`.
    - `telegram_user_id` and `chat_id` drop `NOT NULL`.
    - Constraint `assistant_requests_channel_identity`: `CHECK ((channel = 'telegram' AND telegram_user_id IS NOT NULL AND chat_id IS NOT NULL AND zalo_user_id IS NULL) OR (channel = 'zalo' AND zalo_user_id IS NOT NULL AND telegram_user_id IS NULL AND chat_id IS NULL))`.
    - The `role` CHECK gains `accountant` in Task 5a.
  - `platform.zalo_credentials` gains `app_id text NULL` and `webhook_secret_enc text NULL`.
  - No audit on the other new tables.
- **`verifyZaloSignature(input: { appId: string; rawBody: string; timestamp: string; secret: string; signature: string }): boolean`:**
  - The formula and the header name come from the official Zalo docs; the URL is written in a code comment and in `docs/api-contract.md`.
  - The comparison is constant-time.
- **`POST /api/public/zalo/webhook`:**
  - Raw body ≤ 65 536 bytes, else 413.
  - Bad or missing signature → 401. Timestamp outside ±5 min → 401.
  - Otherwise 200 `{}` for every accepted, duplicate or ignored event.
  - The insert into `zalo_inbound` is `ON CONFLICT DO NOTHING`; a conflict means a duplicate, processed no further.
  - Each insert first deletes rows with `received_at < now() - interval '7 days'`.
  - Text goes to `ZaloWebhookService.handleText(zaloUserId, msgId, text)`; an image to `media_status = 'pending'` with its caption as text.
- **APISIX:** route `zalo-webhook`, uri `/api/public/zalo/webhook`, `POST`, upstream `web`, `limit-count {count: 120, time_window: 60, key: remote_addr, rejected_code: 429}`, `client-control {max_body_size: 65536}`.
- **Linking:**
  - `POST /api/zalo/link` (session, any role with a membership) → `{data:{code, expires_at}}`, using `newLinkCode()` / `hashLinkCode()`, TTL 10 min.
  - `GET /api/zalo/link/status` → `{data:{linked: boolean, linked_at: string|null}}`.
  - `DELETE /api/zalo/link` → `{data:{unlinked: boolean}}`.
  - A text whose trimmed value matches a live code hash links the sender. An unlinked sender gets the link instructions (queued in 6b; in 6a recorded as a pending reply in the service's result for tests).
- **Relay media routes** (`zalo` realm role):
  - `GET /api/internal/zalo/media/pending?limit=1..10` leases rows for 60 s → `{data:{items:[{msg_id, image_url}]}}`.
  - `POST /api/internal/zalo/media` with `{msg_id, photo?: {mime_type: 'image/jpeg'|'image/png', data_base64 ≤ 7_000_000}, photo_error?: 'too_large'|'download_failed'|'bad_type'}`.
  - The relay's `media.py` has `ZALO_MEDIA_HOSTS` (from the official docs), 5 MB cap, magic bytes, no redirects to other hosts.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - Signature right / wrong / missing.
  - Timestamp 301 s old → 401.
  - Same `msg_id` twice → one row.
  - An 8-day-old row is gone after an insert.
  - A wrong code five times then the right one links: the 96-bit space is the protection, so there is no attempt counter. An expired or used code does not link.
  - Body of 65 537 bytes → 413.
  - Relay: a host outside the list, 5 MB + 1 byte, and a GIF are each refused with the right `photo_error`.
  - Run jest and `cd platform/zalo && python -m pytest`. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Pass**, then docs:
  - `docs/api-contract.md` (webhook, link and media routes);
  - operator note: inbound needs a public HTTPS URL forwarded to APISIX `:9080` and the webhook secret set by the platform admin;
  - schema doc, CHANGELOG, timeline.
  
  Commit.

**What only CI can confirm:** APISIX accepting the new base route (`smoke-platform.sh` posts one signed stub event through the gateway); relay download against the stub image host.

### Task 6b: Zalo CS replies, text chat on Zalo, plugin channel `zalo`, Zalo E2E (release 1.37.0)

**Files:**
- Create:
  - `apps/web/src/application/zalo/ZaloIntakeEngine.ts` and test;
  - `apps/web/src/app/api/internal/zalo/cs-outbox/route.ts`, `apps/web/src/app/api/internal/zalo/cs-outbox/[id]/result/route.ts`;
  - `platform/zalo/dxos_zalo/cs_api.py`.
- Modify (database): `platform/postgres/init/10-zalo.sql`.
- Modify (web): `intake/ProposalReplyNotifier.ts` (channel `zalo`), `app/api/internal/app-core/[appId]/notifications/route.ts`, `application/telegram/assistant/*` (results for `channel = 'zalo'`).
- Modify (relay and tests): `platform/zalo/dxos_zalo/{relay.py,stub_zns_api.py}`, `platform/tests/smoke-zalo.sh`.
- Modify (release): docs, version files, README, CHANGELOG.

**Interfaces:**
- **DDL:** `platform.zalo_cs_outbox(id uuid PK DEFAULT gen_random_uuid(), htx_code text NOT NULL, zalo_user_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('chat','result','plugin_notify')), text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000), status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','sent','failed','skipped')), attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, zalo_msg_id text, last_error text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz)`, with an index `(status, next_attempt_at)`. No audit.
- **Relay outbox routes:**
  - `GET /api/internal/zalo/cs-outbox?limit=1..20` leases → `{data:{items:[{id, zalo_user_id, text}]}}`.
  - `POST /api/internal/zalo/cs-outbox/{id}/result {ok: boolean, zalo_msg_id?, error?, out_of_window?: boolean, permanent?: boolean}`.
  - `out_of_window` → `skipped`; for `kind = 'result'` this also queues an in-app notification to the requester.
  - Transient failures retry up to 6 attempts, then `failed`. The backoff is the one of `ZaloNotifier.ts:130`: `retry_after_seconds` when given, else `min(5 * 2^(attempts-1), 900)` seconds. No quiet-hours window.
- **`ZaloIntakeEngine`:**
  - `handleText(user: ZaloUser, msgId: string, text: string, now: Date): Promise<void>` and `handleImage(...)`, with `ZaloUser = { zaloUserId; tenant: Tenant; userName }` and the live role read via `roles.read`.
  - Covers plugin actions only (built-in tea chat flows stay Telegram-only).
  - A7 requests are queued with `channel = 'zalo'`.
  - Steps from `buildSchemaSteps`, rendered as text: choices `1. …`, `2. …`; booleans `1. Có` / `2. Không`; confirmation "Gửi" / "Huỷ". A number answer picks the option stored in `zalo_conversations.options`.
  - `sourceRef = 'zalo:' + msgId` of the first message; `replyChannel 'zalo'`.
- **Plugin notifications:** `channels` gains `'zalo'`; recipients with an active `zalo_links` row get `kind = 'plugin_notify'`, inside the existing 30/h limit.
- **`cs_api.py`:** `send_cs_message(token, zalo_user_id, text) -> SendResult`; the endpoint is from the official docs and the stub serves the same path.

**Steps:**
- [ ] **Step 1: Failing tests.**
  - Engine: a 3-option enum renders `1.`–`3.`; `2` picks the second; `9` repeats the question; "Huỷ" drops the flow.
  - Reply on `zalo` with `out_of_window` → in-app notification.
  - Notifications route with `zalo` and no link → nothing queued.
  - Relay: lease, send, result; out-of-window error code from the stub.
  - Run jest and the zalo pytest. Expected: failures.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Smoke** in `smoke-zalo.sh`:
  1. Link `farmer_st` through the link route and a signed stub event.
  2. Send the shrimp sentence.
  3. Answer the numbered steps, then "Gửi".
  4. The manager approves on Telegram.
  5. A `feedings` row exists.
  6. The stub received "Đã ghi: …" as a CS message to the farmer's Zalo id.
  7. An unlinked sender gets the link instructions.
- [ ] **Step 4: Pass**, docs, CHANGELOG, timeline. Commit.
- [ ] **Step 5: Release 1.37.0.**
  - Bump.
  - Upgrade notes: set the webhook secret and app id in `/platform/zalo`; point the OA webhook to `https://<host>/api/public/zalo/webhook`; the relay needs no new env.
  - README blocks. Rollback: "về 1.36.0: không script; webhook trả 404, Zalo tự bỏ; bảng mới bị bỏ qua".
  - Commit.

**What only CI can confirm:** the Zalo E2E with stubs; nothing in CI proves the real Zalo API shapes (stated in the release notes).

### Task 7: Command Center v2 UI (frontend; separate implementer)

**Files:**
- Create in `apps/web/src/components/features/agent/`: `ProposalLanes.tsx`, `BatchBar.tsx`, `PolicyChips.tsx`, `AutoLane.tsx`, `EvidencePhoto.tsx` (+ `.module.css`).
- Modify: `ProposalInbox.tsx`, `apps/web/src/app/manager/ai/page.tsx`, `apps/web/src/app/officer/ai/page.tsx`.
- Tests: `apps/web/src/__tests__/components/proposal-lanes.test.tsx`, `batch-bar.test.tsx`, `apps/web/tests/e2e/agent/command-center-v2.spec.ts`.
- Read `DESIGN.md` first.

**Interfaces (consumed only; produced by Tasks 2, 3, 5a, 5b; no API change in this task):**
- **Lists:** `GET /api/agent/proposals?view=open|history&kind=` → `{data: Item[]}`.
  - `Item` has today's fields: `id, kind, risk, status, origin, payload, evidence, reasonVi, titleVi, preview: string[], canDecide, editableFields: string[], createdAt, expiresAt, decidedByName, decidedAt, decisionChannel, decisionNote`.
  - Plus: `policy: {verdicts: {rule, outcome, reason_vi}[], evaluated_at, digest} | null`, `batchEligible: boolean`, `foodSafety: boolean`, `money: boolean`, `requestedByName: string|null`, `requestedByRole`, `replyChannel: 'telegram'|'zalo'|null`, `runAt: string|null`.
- **One item:** `GET /api/agent/proposals/{id}` → `{data: Item}` or 404 `NOT_FOUND`. Used by the deep link `?proposal=<id>`; on 404 show "Không tìm thấy đề xuất".
- **One decision:** `POST /api/agent/proposals/{id}/decision {decision:'approve'|'reject', note?, edited_payload?}`. Show `message` as text for:
  - existing 409s `PROPOSAL_STALE|PROPOSAL_EXPIRED|ALREADY_DECIDED`;
  - new 409 `POLICY_BLOCKED` (`reasons[]`), 409 `SELF_APPROVAL`, 503 `POLICY_CHECK_UNAVAILABLE` (offer "Thử lại").
- **Batch:** `POST /api/agent/proposals/batch-decision {ids, decision, note?}` → `{data:{results:[{id, outcome, message_vi?}]}}`.
  - Selection is allowed only for items with `batchEligible && canDecide`, same `kind`, at most 50.
  - Rows with `outcome: 'not_processed'` are re-sent automatically once, then offered as "Gửi lại".
  - 400 `BATCH_MIXED_KINDS` cannot happen through the UI and is shown generically.
- **Auto lane:**
  - `GET /api/agent/autopilot` → `{data:{enabled, daily_cap, kinds:[…], today:{ran, blocked, pending, items:[{proposal_id, kind, title_vi, preview, ran_at, status}]}}}`.
  - The "Chặn" button calls `POST /api/agent/proposals/{id}/block` → `{data:{outcome}}` for open items with `runAt` set.
- **Photo:** `GET /api/agent/proposals/{id}/evidence-file?key=` for each evidence row with `table === 'file'`: 302 image, 409 → "Đang quét ảnh", 410 → "Ảnh đã bị cách ly".
- **Chips:** one per verdict with `outcome !== 'allow'`. Plus "Tiền" for `money`, "An toàn thực phẩm" for `foodSafety`, and "Do <requestedByName> gửi" for user drafts.

**Steps:**
- [ ] **Step 1: Failing component tests.**
  - Lanes group by risk.
  - The checkbox is disabled for `batchEligible: false` and for a second kind.
  - `not_processed` re-send.
  - Chips from a `require_human` verdict.
  - Deep link 404 text.
  - The 503 retry button.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Playwright** `command-center-v2.spec.ts` at 1280 × 800 and 390 × 844, light and dark: two lanes, batch of three approvals, chips, deep link. No page-level horizontal overflow (`document.documentElement.scrollWidth <= innerWidth`).
- [ ] **Step 4: Pass** with full jest, `tsc` and lint. Timeline. Commit.

**What only CI can confirm:** `browser-core` on the stack with real data from the smokes.

### Task 8: Acceptance, docs, release 1.38.0

**Files:** `platform/tests/smoke-agentic.sh` (acceptance section), the spec (`## Ghi chú sau triển khai`, status line), `docs/miniapps.md`, `docs/api-contract.md`, `docs/rules-and-limits.md`, `docs/database-schema.md`, version files, README, `CHANGELOG.md`.

- [ ] **Step 1: An acceptance section** mapping each of the 13 items of spec §7 to a CI assertion that already exists from Tasks 2–7. Add the table "mục → kiểm tra" to the spec's notes. An item with no assertion fails the task.
- [ ] **Step 2: Docs** in one place: the upgrade path 1.33.0 → 1.38.0, and what was not verified against the real Zalo API.
- [ ] **Step 3: Release 1.38.0.** Bump, upgrade notes (UI only, no migration), README blocks (rollback to 1.37.0 needs no script), timeline, whole-branch review. Commit.

**What only CI can confirm:** every stack job green on the release commit; `browser-store`.

---

## Self-review (writing-plans method)

- **Spec coverage:**
  - §4.1 → Task 1; §4.2 → 2 (+ `self_approval` in 5a); §4.3 → 3; §4.4 → 4; §4.5 → 5a/5b; §4.6 → 6a/6b; §4.7 → 2 (API), 3 (block, items), 7 (UI); §4.8 → 4/5b.
  - §5 → release steps. §6 → each task's tests and smokes. §7 → Task 8. §9.1 DDL → Tasks 2, 4, 6a, 6b.
  - §9.1 `zalo_conversations` and the `assistant_requests` changes → 6a (the role CHECK in 5a).
- **Step scan:** every step names a file, a value or a command; nothing says "TBD" or "handle edge cases".
- **Type consistency:**
  - `StoredPolicy`, `PolicyReason`, `BatchOutcome`, `RequestedBy`, `AppCheckCall/Result`, `StarterRole`, `SchemaStep` and `ReplyOutcome` keep one definition each. Error codes match G5 in Tasks 2, 5a and 7.
  - `ExecuteContext.requestedBy.at` = proposal `createdAt`, the same value as `X-DXOS-Requested-At`.
- **Review Focus:** items 1–5 are owned by Tasks 2, 1+2, 1, 5a and 3.
- **Proportion:** interfaces and pinned values only; no function bodies besides the decide order and the debounce condition, which are algorithms.
