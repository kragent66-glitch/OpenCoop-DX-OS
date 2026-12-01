<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Deliver Step 0 (`PR #184` dragon-fruit events) and Batch 1 of OpenCoop DX-OS v2.5 (Anthropic-compatible primary provider, `platform.chat_sessions` / `platform.chat_messages` with rolling summaries, and multi-turn conversational intake v2 on Telegram & Zalo), laying the session seam for Batches 2–4.

**Architecture:** Place conversation memory and channel normalization in Core (`apps/web` + `dxos-agent`) via idempotent SQL tables (`08-agent.sql`, `09-telegram.sql`) and raw parameterized `$queryRaw` repositories (preserving the Prisma core-model access ratchet), normalize `ANTHROPIC_BASE_URL` with `"stream": false` in `AnthropicProvider`, and fall back from fast deterministic slot matching to A7 conversational merging on plugin intake flows.

**Tech Stack:** Python 3.12 (`dxos_agent`, pytest), Next.js / TypeScript (`apps/web`, Jest, Zod, Prisma raw SQL), PostgreSQL 16, Docker Compose.

**Spec:** `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md`

## Global Constraints
- Never commit real secrets (`sk-...`) into tracked files; real keys live only in gitignored `docker/.env.local`.
- Preserve `core-model-access.test.ts` Prisma ratchet count (`27`) by using `$queryRaw`/`$executeRaw` for `platform.*` tables.
- Preserve `check-schema-doc.py` parity (`platform.*` tables stay documented as bullet lists in `docs/database-schema.md`).
- Preserve 100% of existing single-turn, slash command, button, offline fallback, and `stub_llm.py` expectations.
- All code identifiers English-only; REUSE 3.3 SPDX headers on every file; append work log to `docs/timelines/YYYY-MM-DD.md`.

## Review Focus
1. Missing `"stream": false` or `/v1/v1/messages` double suffix against a gateway base URL ending in `/v1` causing SSE `JSONDecodeError` or HTTP 404.
2. Default provider silently skipped when cooperative has no explicit `agent_settings` row or `monthly_limit_usd` is `null` (`exhausted: true` fallback).
3. Multi-turn conversational fallback breaking offline unit tests (`chat-engine.test.ts`, `zalo-intake-engine.test.ts`) when `agentOnline` returns `false`.
4. Bounds guardrail bypassed or losing `boundsReasonVi` when A7 conversational merge returns an out-of-bounds integer (e.g., `250` kg for feeding).
5. `database-layout-postgres.integration.test.ts` or `test_compose_files.py` failing on `platform.chat_sessions` / `platform.chat_messages` triggers or constraints.

---

## Wave 1 Tasks (Current Execution Scope)

### Task 0: Land `PR #184` (`dragon-fruit` Part 5/5) After `PR #187`
- **Files:** `miniapps/dragon-fruit/app.yaml`, `CHANGELOG.md`, `docs/timelines/2026-12-01.md`
- [x] Merge `origin/main` cleanly preserving `#173` file proxy & E2E sync fixes
- [x] Collapse `store.data` from 9 items to 8 items in `miniapps/dragon-fruit/app.yaml` (`dxos_cli validate` 18/18 valid)
- [x] Verify `go vet` & `go test -race` against `postgres:16-alpine` (2 rounds)
- [x] Re-merge `origin/main` after `PR #187` lands, push `feat/dragon-fruit-5-events`, watch CI green, merge `PR #184`, and close superseded `PR #154`

### Task 1: Master Spec, Plan & Local `.env.local`
- **Files:** `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md`, `docs/plans/2026-12-01-v2-5-agentic-workshop-plan.md`, untracked `docker/.env.local`
- [x] Write spec covering Batch 1 through Batch 4 + Review Focus
- [x] Configure `DXOS_AGENT_PROVIDER`, `ANTHROPIC_BASE_URL`, `DXOS_ANTHROPIC_MODEL`, `ANTHROPIC_API_KEY` solely in gitignored `docker/.env.local`

### Task 2: Anthropic-Compatible Primary Provider
- **Files:** `platform/agent/dxos_agent/providers/{anthropic,openai}.py`, `platform/agent/dxos_agent/{config,settings,__main__}.py`, `platform/agent/dxos_agent/agents/assistant.py`, `apps/web/src/application/agent/agent-settings.ts`, `docker/docker-compose.yml`, `docker/.env.local.example`
- **Tests:** `platform/agent/tests/test_external_providers.py`, `platform/agent/tests/test_main.py`, `apps/web/src/__tests__/application/agent/agent-settings.test.ts`
- [x] Add `normalize_anthropic_base_url` (`/v1` strip), `"stream": False`, and `User-Agent` header in `AnthropicProvider` (plus `OPENAI_BASE_URL` symmetry)
- [x] Read `ANTHROPIC_BASE_URL` before `ANTHROPIC_API_BASE` in `Config.from_env`, with no vendor-specific model guess (the generic `claude-haiku-5-5` default when `DXOS_ANTHROPIC_MODEL` is empty) (`DXOS_ANTHROPIC_MODEL` is required there)
- [x] Add `defaultAgentProvider` in `apps/web/src/application/agent/agent-settings.ts` and `default_provider` + `budget_has_limit` handling in `settings.py`, `__main__.py`, `assistant.py`
- [x] Wire `DXOS_AGENT_PROVIDER`, and `ANTHROPIC_BASE_URL` in `docker/docker-compose.yml` & `docker/.env.local.example`

### Task 3: Chat Sessions, Message History & Rolling Summary
- **Files:** `platform/postgres/init/{08-agent,09-telegram}.sql`, `apps/web/src/domain/agent/chat-session.ts`, `apps/web/src/domain/agent/ports/ChatSessionRepository.ts`, `apps/web/src/infrastructure/db/agent/PostgresChatSessionRepository.ts`, `apps/web/src/application/agent/session/ChatSessionService.ts`, `apps/web/src/app/api/internal/agent/sessions/summaries/route.ts`, `platform/agent/dxos_agent/{client,__main__}.py`, `platform/agent/dxos_agent/agents/session_summarizer.py`, `docs/database-schema.md`, `docs/api-contract.md`
- **Tests:** `apps/web/src/__tests__/application/agent/session/chat-session-service.test.ts`, `apps/web/src/__tests__/db/chat-sessions-postgres.integration.test.ts`, `platform/agent/tests/test_session_summarizer.py`
- [x] Add idempotent DDL for `platform.chat_sessions`, `platform.chat_messages`, and `platform.assistant_requests(session_id, session_context)`
- [x] Implement domain slicer, Postgres `$queryRaw` repository, `ChatSessionService`, internal summary claim/save route, and `session_summarizer` agent

### Task 4: Multi-Turn Conversational Intake v2 (`Telegram` + `Zalo` + `assistant.py`)
- **Files:** `platform/agent/dxos_agent/agents/assistant.py`, `apps/web/src/application/telegram/assistant/{AssistantRequests,AssistantResult,intent}.ts`, `apps/web/src/domain/telegram/ports/AssistantRequestRepository.ts`, `apps/web/src/infrastructure/db/telegram/PrismaAssistantRequestRepository.ts`, `apps/web/src/application/telegram/chat/{ChatEngine,types}.ts`, `apps/web/src/application/zalo/ZaloIntakeEngine.ts`
- **Tests:** `platform/agent/tests/test_assistant.py`, `apps/web/src/__tests__/application/telegram/chat/conversational-intake.test.ts`, existing `chat-engine.test.ts` & `zalo-intake-engine.test.ts`
- [x] Extend `ASSISTANT_SCHEMA` with optional `reply_vi` & `reset`, fence `session` history/draft context in `_build_messages`, and preserve sanitized `reply_vi`/`reset` in `_checked_intent`
- [x] Persist `sessionId` & `sessionContext` through `AssistantRequests` and attach `session` snapshot in `claimPayload`
- [x] Wire `ChatSessionService` + conversational multi-turn fallback on open plugin flows in `ChatEngine` and `ZaloIntakeEngine` without regressing offline deterministic paths or guardrail `boundsReasonVi` enforcement

---

## Upcoming Waves (Batches 2–4 — Detailed Plans After Batch 1 Review)
- **Batch 2 (Sales AI & Customer Care Workflows):** Core `customer_care` reply/classify endpoints grounded in real lot stock/QR, `/manager/conversations` & `/officer/conversations` UI with Human Handoff, and 5 `n8n` workflow templates via `app.yaml -> workflows:`.
- **Batch 3 (`coop-finance` & `coop-ledger` AI):** `accountant` approval role for `money: true` actions, `core.outbox` intake workers, `notify_loan_risk`, and `draft_season_settlement`.
- **Batch 4 (Graduate Labs Agents):** Remove `DXOS_LABS` gates on `staff-tasks`, `strategy`, and `app-builder`, generalize across all 5 sectors + customer handoffs + `dxos-sdk` scaffolding.
