<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v2.5 Batch 4 Implementation Plan — graduate A8, A11, A12

> For agentic workers: use superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** A8, A11 and A12 run for every cooperative without `DXOS_LABS`:
- A8 turns handed-off customer chats (complaints first) into tasks on a web "Việc của tôi" page;
- A11 plans each quarter on goals that sector plugins declare, plus chat demand signals;
- A12 scaffolds generated apps with `dxos init` (Python) and gates them with `dxos reuse`.

**Architecture:**
- **Tasks.** A new table `platform.staff_tasks` holds tasks. Approving `staff.task.create` inserts a row. The staff-app sync routes read and write that table behind an unchanged contract.
- **Handoff reason.** Chat sessions record why they were handed off.
- **Goals.** The web computes per-cooperative goal definitions and figures from three sources:
  - core (`journal_on_time_rate`);
  - the built-in `tea-core` pack (unchanged keys);
  - plugins that declare `strategy:`, read through the Batch 3 app-actor `read`.

  The Python A11 works on the goal list it is given.

**Tech Stack:** Next.js 14 / TypeScript (Prisma, raw SQL), Python 3.12 (agent, CLI, builder), Go 1.27 (plugins), PostgreSQL 16.

**Spec:** `docs/specs/2026-12-02-v2-5-batch4-graduate-design.md`. It is binding, and §12 settles the open questions. Parent: `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md` §Đợt 4.

## Global Constraints
- G1 Invariants (spec §2):
  - MCP (`/api/mcp/tools*`) and `/api/lots` stay behind `DXOS_LABS`, and so does the agent's autopilot tick.
  - Money actions are never autopiloted.
  - Generated apps are Python only: `BASE_IMAGE` stays `python:3.12.15-slim-bookworm`, the wheels stay offline, `package.json` stays forbidden.
- G2 The staff-app contract is byte-for-byte unchanged: `GET /api/internal/staff/tasks`, `POST /api/internal/staff/tasks/{proposal_id}/ack`, `PUT .../roster`, `POST .../attendance`. The staff-app part of `platform/tests/smoke-staff.sh` (including lines 130-131, title "Hái chè thửa P-TC-910") must pass unedited.
- G3 The core learns no new sector. Tea knowledge stays behind the `tea-core` pack. Other sectors come only through plugin manifests.
- G4 `staff.task.create` keeps `risk: 'medium'`, `approverRoles: ['manager']`, `editableFields` and `repeatAfterHours: 24`. `strategy.adopt` is unchanged.
- G5 English identifiers, Vietnamese user copy, an SPDX header on every new file, small English Conventional Commits made with `git -c user.name=maiychrus25 -c user.email=ninhkhuongpl7@gmail.com commit`. No Co-Authored-By, no AI line.
- G6 Implementers:
  - never run `git stash`, `./dxos` or `make`;
  - never touch `/Users/maiychrus/OpenTea-DX-OS`, the `docker` compose project, or `docker_*` volumes and containers;
  - follow `scratchpad/v25/b4-common.md`.
- G7 Every route and query is scoped by the caller's `htx_code`. Keep every existing guard and test.
- G8 No customer text leaves the core unredacted:
  - `note_vi` of a care task holds only the summary topic (at most 80 characters);
  - A11's `requests_vi` masks every run of 6 or more digits and every email address as `***`.

## Execution lanes
- Lane A, in order: Tasks 1 → 2 → 3 → 4 → 5 → 8 → 9 → 11.
- Lane B, in order, in its own worktree: Tasks 6 → 7.
- Lane C, in its own worktree: Task 10.

The lanes touch disjoint files. They are merged into `feat/v25-b4-graduate` before Task 11, and Task 12 reviews the seams.

## Exact contracts

### C1 Schema (spec §5.1, §5.2, §12.1)
- `platform.staff_tasks` exactly as spec §5.1. Also:
  - `CHECK (char_length(title_vi) BETWEEN 1 AND 120)`;
  - `note_vi` at most 500 characters;
  - `assignee_name` 1..80 characters;
  - `closed_reason` is non-null if and only if `status='done'`.
- `platform.chat_sessions.handoff_reason` with values in `('complaint','health','needs_human','timeout','guard_refused','send_failed','staff_takeover')`, nullable.
- New databases get the DDL in `platform/postgres/init/08-agent.sql`. Existing ones get a guarded Prisma migration `apps/web/prisma/migrations/20261202150000_staff_tasks/migration.sql` (same guard style as `20261127170000_staff_sync`). The migration includes the §12.1 backfill with `ON CONFLICT (proposal_id) DO NOTHING`.

### C2 Assignee refs (spec §12.3)
- Module `apps/web/src/domain/agent/staff-assignee.ts`:
  - `parseAssigneeRef(ref: string): { kind: 'user' | 'roster'; ref: string }` (`user:<id>` gives `user`, anything else gives `roster`);
  - `formatAssigneeRef(kind, ref): string`.
- `PUT /api/internal/staff/roster` answers 422 for a `staff_ref` starting with `user:`.

### C3 A8 inputs (spec §5.3)
`GET /api/internal/agent/staff/inputs` keeps `proposals`, `roster` and `attendance` exactly, and adds:

```jsonc
"care": [ { "session_id", "reason", "channel", "assigned_to": "string|null", "handed_off_at": "ISO", "staff_replied": bool, "topic_vi": "≤80" } ],   // ≤20, complaint first then handed_off_at asc
"assignees": [ { "kind": "user", "ref": "user:<id>", "name", "role": "officer|manager", "open_tasks": int },
               { "kind": "roster", "ref": "<staff_ref>", "name", "department": "string|null", "open_tasks": int } ]
```

`open_tasks` counts rows with `status <> 'done'`. When Keycloak fails, the `user` entries are empty and the route still answers 200.

### C4 `staff.task.create` payload (spec §5.5)

```ts
z.object({
  title_vi: z.string().min(1).max(120), note_vi: z.string().max(500).optional(),
  parcel_id: z.string().min(1).optional(), due_date: DAY, assignee_ref: z.string().min(1).max(64),
  assignee_name: z.string().min(1).max(80).optional(),
  source: z.object({ kind: z.string().min(1).max(64), proposal_id: z.string().min(1).optional(), session_id: z.string().uuid().optional() })
    .strict().refine((s) => !(s.proposal_id && s.session_id), 'one source id'),
}).strict()
```

- `subjects()` returns `[proposal_id]` or `['session:' + session_id]`.
- Care `source.kind` is `care.complaint` or `care.handoff`.

### C5 Web tasks API (spec §5.8, §12.4)
- `GET /api/staff-tasks?scope=mine|all&status=open,in_progress|done`:
  - returns `{ tasks: [{ id, title_vi, note_vi, due_date, status, assignee_ref, assignee_name, source_kind, source_session_id, conversation_href|null, created_at }] }`;
  - at most 200 tasks, ordered by `due_date` then `created_at`;
  - `all` is for managers only (officers get 403).
- `POST /api/staff-tasks/{id}/start` and `POST /api/staff-tasks/{id}/done`:
  - return 200 `{ task }`;
  - 404 for a task of another cooperative;
  - 403 when an officer is not the assignee;
  - 409 `STAFF_TASK_TRANSITION` for a forbidden transition.
- `POST /api/staff-tasks/{id}/reassign {assignee_ref}`: manager only; 422 when the assignee is not in the valid set.
- Each successful action records the audit event `staff.task.started`, `staff.task.done` or `staff.task.reassigned`.

### C6 Strategy inputs and plans (spec §6, §12.5)
`GET /api/internal/agent/strategy/inputs?season=` returns:

```jsonc
{ "season", "goals": [ { "key", "label_vi", "unit_vi", "direction": "up|down", "cumulative": bool } ],
  "current": { "<key>": number|null }, "last_year": {...}, "previous": {...},
  "demand": { "sessions", "complaints", "top_products": [{name,count}], "top_intents": [{intent,count}], "requests_vi": [string] },
  "warnings": [string], "adopted": {...}|null, "draft_exists": bool }
```

`POST /api/internal/agent/strategy/plans` accepts goal entries `{ key, label_vi, unit_vi, direction, cumulative, baseline, target }`. It answers 422 `UNKNOWN_GOAL` when a key is not in the cooperative's current goals.

### C7 Manifest `strategy:` and the plugin read (spec §6.2, §12.7)
- `strategy: { figures_read: <name in reads.provide>, goals: [1..4 × { key: ^[a-z][a-z0-9_]{1,39}$, label_vi: 1..40, unit_vi: 1..12, direction: up|down, cumulative: bool }] }`. It requires `requires.core >= 1.45.0` and is refused for `generated: true`. Keys are unique within the app.
- Read: `GET /internal/reads/quarter-figures?season=YYYY-Qn` under `readRoute` protection (azp `dxos-apps-actor`, `X-Dxos-Htx`, system).
  - 200 `{"figures": {"<key>": number|null}}`.
  - 400 for a missing or malformed season.
  - Quarter range: `[first day 00:00 +07:00, first day of next quarter 00:00 +07:00)`.

## Review Focus
1. **Keycloak down or slow** while A8 builds inputs: the route still answers, from the roster only, and A8 still proposes for roster staff. Test in Task 4.
2. **The source chat closes between proposal and approval:** approving fails with "Phiên khách đã đóng, không cần giao việc nữa." and no task row is written. Test in Task 3.
3. **A plugin's figures read times out, answers 500, or returns garbage** (strings, NaN, unknown keys): only that plugin's goals are null, a warning is listed, and other goals still plan. Test in Task 8.
4. **Upgrading with staff-app proposals already `sent_to_staff_app`:** the backfilled rows appear in `GET /api/internal/staff/tasks` with identical JSON, and ack still answers 200. Test in Task 2 (Postgres integration).
5. **An officer opens another officer's task id, or a task id of another cooperative:** 403 and 404 respectively, with nothing changed. Test in Task 5.

---

### Task 1: Handoff reason on chat sessions (TypeScript + SQL, Sonnet)
**Files:**
- `platform/postgres/init/08-agent.sql`: the `handoff_reason` column only;
- `domain/agent/ports/ChatSessionRepository.ts`;
- `infrastructure/db/agent/PostgresChatSessionRepository.ts`: `handOff(htx, id, assignedTo, reason)` writes the reason in the same UPDATE; `release` clears it; the `chat.session.handed_off` payload gets `reason`;
- `infrastructure/db/care/PostgresCareReplyWriter.ts:70`: the staff takeover path;
- `application/agent/session/ChatSessionService.ts`: `handOffAutomatically(htx, id, reason)`; `takeOver` writes `staff_takeover` only when the session was `open` and keeps the old reason when it was `handed_off`;
- `application/care/CareService.ts`: one reason per branch (spec §5.2 table). The handoff note's `intent` is `'complaint'` when the reason is complaint;
- the Prisma migration file of C1. This task writes the `handoff_reason` part; Task 2 appends `staff_tasks` to the same file;
- tests.

**Interfaces:**
- Produces: the `HandoffReason` union type exported from `domain/agent/chat-session.ts` (or the existing session domain file), and `chat_sessions.handoff_reason`.

- [ ] Failing jest tests in `__tests__/application/care/care-service.test.ts`. There is one case per reason: health, complaint (both `needs_human`+complaint and complaint alone), needs_human, guard_refused (null result and a refused render), send_failed, timeout (`expire`). Assert the reason passed to `handOffAutomatically`. Assert the handoff part has intent `complaint` only for complaint.
- [ ] Failing tests for `takeOver`: from `open` the reason is `staff_takeover`; from `handed_off` with `complaint`, the reason stays `complaint`. `release` gives NULL.
- [ ] Postgres integration test (existing `chat-sessions-postgres.integration.test.ts` style) for the column write, release, and event payload `reason`.
- [ ] Implement, then run `tsc`, the touched jest suites and lint.
- [ ] Commit `feat(care): record why a chat was handed to a person`.

### Task 2: `platform.staff_tasks`, the action and the staff-app sync (TypeScript + SQL, Sonnet)
**Files:**
- `08-agent.sql` and the C1 migration: the table, indexes, audit trigger and backfill;
- `domain/agent/staff-assignee.ts` (C2);
- `domain/agent/ports/StaffTaskRepository.ts` and `infrastructure/db/agent/PostgresStaffTaskRepository.ts`:
  - `insertFromProposal(tx, row)`;
  - `openCountByAssignee(htx)`;
  - `list(htx, filter)`;
  - `transition(htx, id, to, actor)`;
  - `reassign(...)`;
  - `closeForSession(tx, htx, sessionId)`;
- `application/agent/actions/staff-task-create.action.ts`: the C4 schema, `subjects`, `isStale` (a care source whose session is no longer `handed_off` is stale), and `execute` per spec §5.5;
- `infrastructure/db/agent/PrismaStaffSyncRepository.ts`: `pendingTasks` and `acknowledge` per §5.6 and §12.2; roster 422 per C2;
- `PostgresChatSessionRepository.closeCareSession` and `closeStaleHandedOff`: call `closeForSession` in the same transaction (§5.7);
- `application/agent/staff/StaffAssigneeDirectory.ts`: active officers and managers via `listUsersByRole(role, htxCode)`, cached at most 5 minutes per HTX and role, plus active roster entries. Used by `execute`, by Task 4 and by Task 5;
- new-task notification: the existing notify path the improvement and notification actions use (in-app, plus Telegram when linked), copy "Anh/chị có việc mới: <tiêu đề>";
- tests.

**Interfaces:**
- Consumes: C1, C2, `HandoffReason`.
- Produces: `StaffTaskRepository` and `StaffAssigneeDirectory.list(htxCode): Promise<Assignee[]>`, with `Assignee = { kind, ref /* formatted */, name, role?, department? }`.

- [ ] Failing jest tests for the action:
  - a roster assignee gives `WAITING_FOR_STAFF_APP` plus one row;
  - a `user:` assignee gives executed plus one row plus a notification;
  - an inactive assignee gives the old message (roster) or a user variant;
  - a closed source session gives "Phiên khách đã đóng, không cần giao việc nữa." and no row (Review Focus 2);
  - `proposal_id` together with `session_id` is rejected.
- [ ] Failing Postgres integration tests:
  - backfill from a seeded `sent_to_staff_app` proposal gives identical `GET /api/internal/staff/tasks` JSON before and after (Review Focus 4);
  - ack moves the row to `in_progress` with `external_ref`, and the proposal to `executed` with audit;
  - ack on a row closed by §5.7 still answers 200 and the row stays `done`;
  - closing the session closes its tasks with `source_closed`;
  - transitions refused by SQL.
- [ ] Re-run `internal-staff-routes.test.ts` unchanged and green.
- [ ] Implement, then run `tsc`, jest, lint and the Postgres suite.
- [ ] Commit in two or more steps: `feat(agent): staff tasks table and assignee refs`, `feat(agent): staff task approval writes a task row; staff app sync reads it`.

### Task 3: A8 inputs for care sessions and assignees (TypeScript, Sonnet)
**Files:**
- `application/agent/staff/StaffInputsUseCase.ts` and `app/api/internal/agent/staff/inputs/route.ts` (C3);
- the chat-session repository: `careTaskCandidates(htx, limit=20)`, which applies the four §5.3 conditions;
- tests (`internal-staff-inputs-route.test.ts` and the use-case test).

**Interfaces:**
- Consumes: `StaffAssigneeDirectory`, `StaffTaskRepository.openCountByAssignee`, `HandoffReason`.
- Produces: C3.

- [ ] Failing tests:
  - complaints come first;
  - a session with an open task, or with an open `staff.task.create` proposal (`proposed`/`approved`), is excluded;
  - an `intake`/`general` session is excluded;
  - `staff_replied` is true after a staff turn later than `handed_off_at`;
  - `topic_vi` is cut to 80 characters from `summary_parts` "Chủ đề chính";
  - `assignees` merges users and roster with `open_tasks`;
  - Keycloak throwing gives roster-only, still 200 (Review Focus 1);
  - the old keys are byte-identical for an existing fixture.
- [ ] Implement, run, commit `feat(agent): A8 inputs list handed-off chats and every assignee`.

### Task 4: A8 agent: care pass and assignees (Python, Sonnet)
**Files:**
- `platform/agent/dxos_agent/agents/staff_tasks.py`;
- `platform/agent/dxos_agent/__main__.py` (this task alone edits it in Batch 4): un-gate A8, A11 and A12 (§4); keep the autopilot gate; add `staff_tasks_care: IntervalSchedule(CARE_IDLE_SCAN_INTERVAL)` and the `run_staff_care(gateway, now)` call every 15 minutes; the daily 05:50 run is unchanged;
- `platform/agent/tests/test_staff_tasks.py`, `test_labs.py`, `test_pack_gating.py`, `test_main.py`.

**Interfaces:**
- Consumes: C3, C4.
- Produces: `staff_task_proposals(inputs, now)` (daily), `care_task_proposals(inputs, now) -> list[Proposal]`, `run_staff_care(gateway, now) -> RuleRun | None`.

- [ ] Failing pytest cases (rules in spec §5.4 and §12.6):
  - a complaint is proposed at once (title "Xử lý khiếu nại của khách (Zalo)", due today, source `care.complaint`);
  - a non-complaint with `staff_replied=false` waiting at least 30 minutes gets "Trả lời khách đang chờ (Telegram)" with source `care.handoff`;
  - one waiting under 30 minutes is skipped;
  - non-complaints are skipped when `assigned_to` is set, `staff_replied` is true, or the reason is `staff_takeover`;
  - assignee order is `assigned_to` in assignees, then officer with fewest open tasks, then manager, then roster;
  - no assignee means skipped and recorded;
  - at most 10;
  - `note_vi` equals `topic_vi`, or is absent when that is empty;
  - `assignee_name` is set.
  - Channel labels: telegram gives "Telegram", zalo gives "Zalo", web gives "Web".
- [ ] Failing pytest: the daily tea sources keep the titles in `TITLES` and pick from `assignees` (inspection prefers department "Kỹ thuật", then roster, then users). The existing tests stay green.
- [ ] `test_labs.py` and `test_pack_gating.py`: A8, A11 and A12 are scheduled with `DXOS_LABS` empty; the autopilot tick is still gated.
- [ ] Implement, run `pytest platform/agent`, commit `feat(agent): A8 turns handed-off chats into staff tasks for every cooperative`.

### Task 5: Web tasks API and "Việc của tôi" page (TypeScript/React, Sonnet)
**Files:**
- `application/agent/staff/StaffTaskService.ts`;
- `app/api/staff-tasks/route.ts` and `app/api/staff-tasks/[id]/{start,done,reassign}/route.ts` (C5);
- `app/officer/tasks/page.tsx` and `app/manager/tasks/page.tsx`;
- `components/features/staff-tasks/` (list, row, reassign dialog);
- `lib/navigation/role-menus.ts`: "Việc của tôi" right after "Hội thoại khách" for both roles, icon `ListChecks`;
- `application/care/conversation-link.ts` for `conversation_href`;
- tests.

**Interfaces:**
- Consumes: `StaffTaskRepository`, `StaffAssigneeDirectory`, C2.
- Produces: C5.

- [ ] Failing jest route tests:
  - every status code in C5 (Review Focus 5);
  - `scope=mine` excludes roster tasks;
  - a manager's `all` includes them;
  - reassigning to an unknown ref gives 422;
  - an audit event per action.
- [ ] Failing component tests:
  - the empty state ("Chưa có việc nào"), loading and error;
  - "Bắt đầu" shows only for `open`;
  - "Xong" shows for `open` and `in_progress`;
  - "Giao lại" shows only for a manager;
  - the source label: `care.complaint` is "Khiếu nại", `care.handoff` is "Khách chờ", `harvest.approve` is "Thu hoạch", `disease.inspection` is "Kiểm tra bệnh", `notification.households` is "Tưới";
  - the link to the conversation.
- [ ] Implement, following `DESIGN.md` and the conversation list components. Dark and light mode; no horizontal overflow at 360 px.
- [ ] Run `tsc`, jest and lint. Take headless Playwright screenshots of desktop 1440 and mobile 375, light and dark, against `next dev` with mocked API routes. Save them under `scratchpad/v25/shots-b4/`.
- [ ] Commit `feat(web): Việc của tôi for officers and managers`.

### Task 6: Manifest `strategy:` (Python CLI + JSON schema, Sonnet, small)
**Files:**
- `platform/apps/manifest.schema.json` and the CLI validator in `platform/cli/dxos_cli/` (wherever `reads` is validated today);
- copy the schema to `platform/cli/dxos_cli/sdk_data/manifest.schema.json` with `cp`, which is what `make sdk-sync` does;
- `platform/tests/` or `platform/cli/tests/`;
- `docs/miniapps.md`: a new section on `strategy:` in the style of `dashboards`.

**Interfaces:** Produces C7 (manifest half).

- [ ] Failing tests:
  - a valid block passes;
  - `figures_read` not found in `reads.provide` is refused;
  - more than 4 goals is refused;
  - a bad key, a duplicate key, or a label over 40 characters is refused;
  - `requires.core` below 1.45.0 is refused;
  - `generated: true` with `strategy:` is refused.
- [ ] Implement, run the CLI tests, commit `feat(sdk): plugins declare strategy goals and a quarterly figures read`.

### Task 7: Plugin figures reads (Go, Sonnet)
**Files:** for each of `shrimp-farm`, `dragon-fruit`, `lychee-orchard`, `rice-coop` and `coop-ledger`:
- `app.yaml`: `reads.provide` `quarter-figures`, the `strategy:` block (spec §6.2 table), `requires.core: ">=1.45.0"`, and a minor version bump;
- a handler for `GET /internal/reads/quarter-figures` under `readRoute`. shrimp-farm, lychee-orchard and rice-coop first gain `readRoute` copied from `coop-finance/server.go`'s `protectedAs`/`readClaims` pattern;
- a store query and tests;
- the README line.

**Interfaces:** Produces C7 (read half). The figure values per spec §6.2:

| Plugin | Figure |
|---|---|
| `shrimp-farm` | `harvest_kg` = sum of harvest weights in the quarter |
| `dragon-fruit` | `intake_kg` = sum of confirmed, not voided ticket weights |
| `lychee-orchard` | `harvest_kg` = sum of harvest lot weights |
| `rice-coop` | `harvest_kg` = sum of harvest lot weights |
| `coop-ledger` | `member_purchases_vnd` = sum of internal purchase postings net of reversals |

Each is null when no rows exist.

- [ ] For each plugin, failing Go tests:
  - a person's token gives 403 and a system token gives 200;
  - a missing or malformed season gives 400;
  - rows on the quarter boundaries in +07:00;
  - null with no rows;
  - another cooperative's rows are not counted.
- [ ] Run `gofmt -l`, `go vet` and `go test` (with Postgres per `b4-common.md`).
- [ ] Run the manifest through the CLI validator in-process.
- [ ] Commit one commit per plugin: `feat(<app>): quarterly figures for the strategy agent`.

### Task 8: Dynamic goals and demand signals in the web (TypeScript, Sonnet)
**Files:**
- `domain/agent/strategy.ts`:
  - `GoalKey = string` plus `GOAL_KEY_PATTERN`;
  - `GoalDef = { key, labelVi, unitVi, direction, cumulative }`;
  - `TEA_GOAL_DEFS`, holding today's three tea keys with `yield_kg` and `shop_revenue_vnd` cumulative;
  - `CORE_GOAL_DEFS` for `journal_on_time_rate`;
  - `Figures = Record<string, number | null>`;
  - `PlanGoal.cumulative?: boolean`;
- `application/agent/strategy/goal-sources.ts`: `goalDefs(htxCode)` and `seasonFigures(htxCode, season)` across core, the `tea-core` pack (enabled-packs check as other pack gating) and enabled plugins with `strategy:` (manifest from the installed-app registry, `AppsActorClient.read`, C7 parsing, a warning per failed plugin);
- `season-figures.ts` kept as the core and tea source;
- `application/agent/strategy/demand-signals.ts`: refactor the query out of `PostgresWorkflowCoreStore` (lines 105-132) into one function `demandSignals(htxCode, from, to)`, used by both `care.demand_signals` and A11, plus `complaints` and `requests_vi` with the G8 masking;
- `StrategyInputsUseCase.ts` and `CreateStrategyPlanUseCase.ts` (C6);
- `season-progress.ts`: cumulative from the plan goal snapshot, falling back to `TEA_GOAL_DEFS`;
- `ImprovementInputsUseCase.ts` and `CampaignCandidatesUseCase.ts` compile and behave unchanged;
- tests.

**Interfaces:**
- Consumes: C7, `AppsActorClient.read`, `handoff_reason`.
- Produces: C6.

- [ ] Failing tests:
  - a non-tea cooperative with `shrimp-farm` enabled gets goals `journal_on_time_rate` and `shrimp-farm.harvest_kg` only;
  - a tea cooperative gets today's four keys;
  - a plugin read that times out, answers 500, or returns a string, NaN or an unknown key gives null goals for that plugin plus the warning "<app_id>: không đọc được số liệu" (Review Focus 3);
  - a disabled plugin contributes nothing;
  - plan POST with an unknown key gives 422 `UNKNOWN_GOAL`;
  - an old plan without `cumulative` keeps pro-rating `yield_kg`;
  - demand masking: `"gọi 0912345678 hoặc a@b.vn"` becomes `"gọi *** hoặc ***"`;
  - `care.demand_signals` output is unchanged for an existing fixture;
  - A9 and A10 test suites stay green.
- [ ] Implement, run `tsc`, jest and lint. Commit in steps: `refactor(agent): one demand-signal query for care and strategy`, `feat(agent): strategy goals come from core, the tea pack and plugins`.

### Task 9: A11 agent on dynamic goals (Python, Sonnet, small)
**Files:**
- `platform/agent/dxos_agent/agents/strategy.py`:
  - remove the `GOALS` table;
  - `plan_goals(goals, last_year)` works on the C6 list, with the same GROWTH and CUT rules and the same rounding;
  - no goals or no last-year figure means the goal is skipped, as today;
  - no plannable goal means the run is recorded as skipped "chưa có chỉ tiêu";
  - the prompt has no "chè", lists the sectors from goal labels, and adds "Nhu cầu khách" when `demand.sessions > 0`;
  - `PROMPT_VERSION = "b4-a11-v1"`;
- `platform/agent/tests/test_strategy.py`.

- [ ] Failing pytest cases:
  - plugin goal keys pass through with label, unit, direction and cumulative;
  - the tea fixture gives identical targets to today;
  - no goals means skipped with no LLM call;
  - the prompt contains "Nhu cầu khách" and the products only when there are sessions;
  - "chè" is not in `SYSTEM_PROMPT`.
- [ ] Implement, run `pytest`, commit `feat(agent): A11 plans on the cooperative's own goals`.

### Task 10: A12 scaffold with `dxos init` and the `reuse` gate (Python, Sonnet)
**Files:**
- `platform/builder/entrypoint.py`: `scaffold()` calls `dxos_cli.scaffold.init(app_id, 'python', work, name, publisher, year)` in round 1, keeping existing files and the kit copy;
- `platform/builder/Dockerfile`: drop `COPY hello /opt/hello`, keep the kit;
- the build-context script, if one stages `hello/`;
- `platform/builder/gates.py`:
  - add `gate_reuse` after `gate_manifest` (`python -m dxos_cli reuse <dir>`);
  - remove the SPDX part of `gate_files` (keep its other checks);
  - gate order: manifest, reuse, markup, kit, tests, deps, files, run;
- `platform/builder/replay/`: add one recording based on the `dxos init` scaffold, keep the old ones valid;
- `platform/agent/dxos_agent/agents/app_builder.py`: drop "hợp tác xã chè", pass enabled pack and plugin names, `PROMPT_VERSION = "b4-a12-v1"` (do not edit `__main__.py`; Task 4 un-gates A12);
- the manager app-request detail page, which shows the `validate` and `reuse` lines (they come from the gate report);
- tests in `platform/builder/tests/` and `platform/agent/tests/test_app_builder.py`.

- [ ] Failing tests:
  - the scaffold produces the `dxos init` Python files with id, version and `generated: true` enforced;
  - a file without SPDX fails the `reuse` gate with its name;
  - the gate list order;
  - the `files` gate no longer reports SPDX;
  - no "chè" in the A12 prompt.
- [ ] Run `pytest platform/builder platform/agent`, commit `feat(builder): generated apps start from dxos init and pass dxos reuse`.

### Task 11: Un-gate the web, smokes, CI and docs (TypeScript + shell, Sonnet)
**Files:**
- Remove `labsOnly`/`labsNotFound` from every route and page listed in spec §4. Keep MCP and `/api/lots`.
- `ProposalInbox` and `app/manager/ai/page.tsx`: the mini-app tab is always shown.
- The `AppStoreClient` and `AppStoreDetail` generated actions.
- Tests:
  - `labs-frozen-routes.test.ts`: A8/A11/A12 routes are open, MCP is still 404;
  - `manager-ai-settings-labs.test.tsx`;
  - `platform/tests/test_smoke_scripts.py`.
- `platform/tests/smoke-nolabs.sh`: `/api/agent/app-requests` is not 404; `/api/mcp/tools` still asserts frozen 404.
- `platform/tests/smoke-staff.sh`: append the care section of spec §8. Do not edit the staff-app part.
- `platform/tests/smoke-strategy.sh`: a non-tea cooperative with `shrimp-farm` gets a plan with `shrimp-farm.harvest_kg`.
- `platform/tests/smoke-builder.sh`: assert the `reuse` gate line.
- `.github/workflows/ci.yml`: drop `DXOS_LABS: '1'` where only A8/A11/A12 needed it; keep it where MCP is exercised.
- Docs:
  - ADR 0005 and ADR 0006 "Ghi chú sau 1.45.0";
  - `docs/product-roadmap.md` §4 freeze row;
  - `docs/rules-and-limits.md`;
  - `docs/deviation-register.md` DEV-016;
  - `docs/api-contract.md` (C3, C5, C6).

- [ ] Run `tsc`, jest, lint, `pytest platform/tests/test_smoke_scripts.py` and `bash -n` on every edited script.
- [ ] Commit in steps: `feat(core): A8, A11 and A12 leave DXOS_LABS`, `test(smoke): care tasks, non-tea strategy, reuse gate`, `docs: unfreeze A8, A11, A12`.

### Task 12: Integration, acceptance and release 1.45.0 (controller)
- Whole-branch seam review on Opus, focused on C1–C7 across tasks.
- Version 1.45.0 in every place the release checklist names. CHANGELOG `[1.45.0]`. `SYSTEM_DOCUMENTATION.md` if present. `node scripts/check-docs.js` must be clean.
- Push, open the PR, CI fully green, merge, tag and release with the tarball and `SHA256SUMS`.
- Deploy to dev per the owner's stack rules. Two stress rounds, with desktop and mobile shots of "Việc của tôi".
- Timeline entry in `docs/timelines/2026-12-02.md`.
