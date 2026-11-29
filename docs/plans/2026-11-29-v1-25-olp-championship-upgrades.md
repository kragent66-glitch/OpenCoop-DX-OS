<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v1.25.0 — OLP 2026 Championship Upgrades (Smart Workflow, Lineage Recall, HPDI Telemetry & Open Standards) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver five surgical, zero-new-container upgrades on top of `v1.24.0` that eliminate remaining Agentic/UX workflow friction and add verifiable lineage recall, live 0–100 H-P-D-I maturity telemetry, GS1/NGSI-LD open standards, and MQTT batch roasting thermal verification for the OLP 2026 national open-source finals.

**Architecture:** All five upgrades build strictly inside existing Hexagonal boundaries (`apps/web/src/{domain,application,infrastructure,app}` and `platform/dataops`) with zero new Docker containers and zero new third-party npm/pip dependencies. Live cooperative AI Q&A, lineage traversal, HPDI scoring, and roasting-curve evaluation live as pure TypeScript domain functions backed by thin Prisma/Postgres read ports; cryptographic evidence bundles use Node's built-in `node:crypto` Ed25519 primitives; workshop thermal readings extend the existing `mosquitto` -> `dxos-ingest` -> `dxos-lifecycle` Parquet pipeline.

**Tech Stack:** Next.js 14 (App Router, TypeScript), Prisma 5 / PostgreSQL 16, Node.js `node:crypto` (Ed25519 & SHA-256), Python 3.12 (`dxos_dataops`, `psycopg`, `duckdb`), Jest 30 & Pytest 9.

**Spec:** `docs/product-roadmap.md`, `docs/adr/0005-multi-tenant-tea-value-chain-dxos.md`, and the competitive benchmark dossier (`olp2026-competitive-benchmark.md`).

## Global Constraints

- **Zero new containers & zero new third-party packages:** Keep the full stack within `~3.6 GiB RAM` (`~0.75 GiB` `up-core`) and `100%` OSI-approved licenses (`MIT` / `Apache-2.0` / `PostgreSQL`). Do not edit `package.json` dependencies or `requirements.txt`.
- **Strict Tenant & PII Isolation:** Every query filters by `htx_profile_id` / `htx_code` from `requireTenant()`. Public endpoints (`/q/[lot_code]`, `/01/[gtin]/10/[lot_code]`, `/api/public/verify-key`) never expose farmer phone numbers, bank accounts, or household names when `public_show_names = false`.
- **Poka-yoke Invariants Preserved:** Food safety (`harvest.approve`, `journal.approve`) and money actions remain `autonomy: 'never'`. Recall drills are strictly read-only simulations (`dry_run: true`) and never mutate `lots` or `sales_orders`.
- **English-Only Identifiers:** All file names, TypeScript/Python identifiers, SQL tables/columns, and API field names use English only; user-facing UI copy and error messages use clear Vietnamese.
- **Commits:** Conventional Commits in English, no AI attribution trailers. Update `docs/api-contract.md`, `docs/database-schema.md` (`python3 scripts/check-schema-doc.py`), `docs/rules-and-limits.md`, `CHANGELOG.md`, and `docs/timelines/YYYY-MM-DD.md`.

## Review Focus

1. **LLM Hallucinated Numbers or Leaked `<think>` Tags in Cooperative Chat (Task 1):** Small models (`qwen2.5:0.5b` / Qwen3) emit `<think>...</think>` blocks or invent kg/VND numbers not in the snapshot; `sanitizeGroundedReply` must strip `<think>` blocks (including unclosed trailing tags) and drop any sentence containing digits absent from the snapshot + user prompt, falling back to the deterministic snapshot summary when nothing grounded remains.
2. **Monday / Idle-Day Weighing Price Carry-Forward (Task 2):** After an idle Sunday with no `daily_leaf_prices` row on `day - 1`, `pricesFor` must return the most recent prior published price per active grade (`prior_vnd_per_kg` + `prior_date`) rather than `null`, while keeping `price_vnd_per_kg = null` until the Manager clicks 1-click publish for today.
3. **Cyclic or Legacy Pre-Phase-2 Lots in Lineage Traversal (Task 3):** Lots created before Phase 2 have `lot_parcels` without `batch_sources`; `LineageRecallUseCase` must traverse both `LotBatchSource -> ProcessingBatch -> FreshLeafTicket` and legacy `LotParcel -> Parcel` without duplicating `net_g` or looping infinitely.
4. **Empty / Newly Created Cooperative HPDI Inflation (Task 4):** A brand-new HTX with `0` tickets and `0` batches has `0` violations, which naive division turns into `100/100` maturity; `computeHpdiMaturity` must return `ready: false` (`score: null`) until the cooperative has at least `MIN_OPERATING_RECORDS = 5` combined journal entries + leaf tickets, and `AutopilotService` must exclude seeded demo rows when counting the `>= 10` real human decisions required for autonomous promotion.
5. **Workshop Batch Sensor Isolation & Flatline Spoofing (Task 5):** A MQTT client authenticated as `TC` publishing `htx/LB/batch/...` or an unknown `batch_code` must be rejected into `telemetry.ingest_rejects` (`unknown_batch`), and a constant flatline sensor stream (`stddev == 0` over `>= 5` readings) must flag `synthetic_flatline: true` instead of earning a verified roasting badge.

---

## Rulings (2026-11-29, before execution)

These override the task text below where they differ.

- **Task 0 is done on PR #114** (v1.24.0): `hub-mobile` checks `X-Dxos-App-Gateway`; the store hides `htx-dashboard` and `hub-mobile` unless labs is on, with the note "Đang đóng băng" (`FROZEN_APPS` next to `MERGED_INTO_CORE`). Tracks start from that head.
- **Paths that differ from the code:**
  - the chat UI is `apps/web/src/components/ui/chat-interface/chat-interface.tsx`, used by `/manager/chat` and `/officer/chat`. There is no `/accountant/chat`: Task 1 adds that page and its menu entry.
  - farmer diagnosis is `apps/web/src/app/farmer/diagnosis/_components/DiagnosisClient.tsx`, not `diagnose`.
- **Task 1 grounding:**
  - The numeric guard compares the reply with the snapshot plus the user's message only.
  - Any sentence with a number that is in neither is dropped.
  - When nothing is left, the reply is the deterministic snapshot summary.
- **Task 3 signing key, fail closed:**
  - `DXOS_EVIDENCE_SIGNING_KEY` holds a PKCS#8 PEM, made with `openssl genpkey -algorithm ed25519`.
  - The in-memory key exists only when `NODE_ENV !== 'production'`.
  - In production without the key:
    - `GET /api/lineage/bundle` answers 503 "Chưa cấu hình khoá ký bằng chứng";
    - `GET /api/public/verify-key` answers 404.
  - A bundle signed by a key that dies with the process would be unverifiable, which is worse than no bundle.
- **Task 3 recall drill:** read only, no writes anywhere, and no audit row needed for a read.
- **Task 4 HPDI:**
  - The card says "Chỉ số tự đánh giá, tính từ dữ liệu của HTX". No claim of an official scale.
  - The probation guard turns the existing `MATCH_RATE_WARNING` (0.9) into a hard block, with at least 10 real decisions per kind, inside the autopilot that is already labs-only.
  - Food safety and money stay `never`.
- **Task 5 GS1:**
  - No GTIN column and no migration.
  - `/01/{gtin}/10/{lot}` checks 8, 12, 13 or 14 digits and the GS1 check digit (400 otherwise), then redirects 307 to `/q/{lot}`. EPCIS is returned only on `Accept: application/ld+json` or `?format=epcis`.
  - The docs say the GTIN is the one printed on the label and is not stored.
- **Task 5 batch telemetry:**
  - `12-batch-telemetry.sql` is idempotent.
  - It is mounted in the `postgres` initdb list. Existing stacks get it from `platform-init` on `make platform-up` (upgrade note).
- **Execution:**
  - one integration branch `feat/v1.25-olp-upgrades`, four track branches:
    - U1 = Tasks 1 and 4, web (Sonnet);
    - U2 = Task 2, UX (Codex);
    - U3 = Task 3 (Sonnet);
    - U5 = Task 5 (Sonnet);
  - the main session reviews each track and merges in the order U5, U3, U1, U2, then does Task 6.

## Parallel Execution Tracks

Once Task 0 lands on the integration branch, Tasks 1–5 touch disjoint modules and can run in parallel subagent worktrees:

| Track | Tasks | Scope Boundary |
|---|---|---|
| **Pre-flight** | **Task 0** | Close remaining `PR #114` R24 & App Store freeze gaps (`hub-mobile`, `app-store.usecase.ts`). |
| **Track U1 (Agentic Chat)** | **Task 1** | Operational HTX Chatbot tab (`cooperative` mode), `accountant` access, `<think>` stripper & numeric grounding verifier. |
| **Track U2 (Zero-Friction UX)** | **Task 2** | `A13` formatted evidence & deep-link officer handoff, `A1` badge in `/officer/journal`, 1-click price carry-forward, batch->lot & diagnosis->journal CTAs. |
| **Track U3 (Lineage & Crypto Proof)** | **Task 3** | Forward/backward Lineage DAG, `<1s` read-only Recall Drill, and Ed25519-signed offline evidence bundle (`/api/lineage/*`, `/api/public/verify-key`). |
| **Track U4 (HPDI & Wind-Tunnel)** | **Task 4** | Live `0–100` H-P-D-I maturity calculator + card, hard `>=10` / `>=90%` probationary guard, and 30d Wind-Tunnel threshold simulation. |
| **Track U5 (Open Standards & Kiln IoT)** | **Task 5** | GS1 Digital Link (`/01/[gtin]/10/[lot_code]`) + EPCIS 2.0 JSON-LD, `/api/ngsi-ld/v1/entities`, and `htx/+/batch/+/+` roasting curve verification on `ProcessingBatch` & `/q/`. |

---

### Task 0: Pre-Flight R24 Gateway Guard & App Store Freeze Alignment

**Files:**
- Modify: `miniapps/hub-mobile/app.py`
- Modify: `apps/web/src/application/apps/app-store.usecase.ts`
- Test: `miniapps/hub-mobile/test_app.py` (create if absent)
- Test: `apps/web/src/__tests__/application/apps/app-store.usecase.test.ts`

**Interfaces:**
- Produces: `FROZEN_STORE_APPS = ['leaf-purchase', 'farm-supply', 'htx-dashboard', 'hub-mobile'] as const` in `app-store.usecase.ts`; `X-Dxos-App-Gateway` fail-closed check in `miniapps/hub-mobile/app.py` matching `miniapps/hello/app.py`.

- [ ] **Step 1: Write failing tests for `hub-mobile` R24 gateway secret check and `AppStoreUseCase` freeze filtering**

```python
# miniapps/hub-mobile/test_app.py
def test_refuses_missing_or_wrong_gateway_secret(monkeypatch):
    monkeypatch.setenv("DXOS_APP_GATEWAY_SECRET", "s3cr3t")
    assert request_status("/healthz", headers={}) == 200
    assert request_status("/", headers={}) == 403
    assert request_status("/public/TC", headers={"X-Dxos-App-Gateway": "wrong"}) == 403
    assert request_status("/public/TC", headers={"X-Dxos-App-Gateway": "s3cr3t"}) == 200
```

```typescript
// apps/web/src/__tests__/application/apps/app-store.usecase.test.ts
it('hides leaf-purchase, farm-supply, htx-dashboard and hub-mobile when labs is off', async () => {
  const res = await useCaseWithLabs(false).list('TC')
  expect(res.apps.map((a) => a.id)).toEqual(['tea-shop', 'tea-tour', 'custom-books', 'hello'])
})
```

- [ ] **Step 2: Run both tests to verify they fail**

Run: `pytest miniapps/hub-mobile/test_app.py -v && cd apps/web && npx jest app-store.usecase.test.ts`
Expected: FAIL (`hub-mobile` returns 200 without header; `htx-dashboard` and `hub-mobile` still appear in `res.apps`).

- [ ] **Step 3: Implement `hmac.compare_digest` gateway guard in `miniapps/hub-mobile/app.py` and expand `FROZEN_STORE_APPS` in `apps/web/src/application/apps/app-store.usecase.ts`**

Keep `/healthz` open without header; fail closed (`403`) on all other paths when `DXOS_APP_GATEWAY_SECRET` is unset or mismatched. Keep `MERGED_INTO_CORE` note for `leaf-purchase` and `farm-supply`, and return `'Ứng dụng đang đóng băng (bật DXOS_LABS để thử nghiệm)'` if `requestChange` targets `htx-dashboard` or `hub-mobile` while `!this.labs()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest miniapps/hub-mobile/test_app.py -v && cd apps/web && npx jest app-store.usecase.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add miniapps/hub-mobile/ apps/web/src/application/apps/app-store.usecase.ts apps/web/src/__tests__/application/apps/app-store.usecase.test.ts
git commit -m "fix(apps): enforce gateway secret on hub-mobile and hide frozen apps in store"
```

---

### Task 1: Operational Cooperative Assistant (`cooperative` Chat Mode + Grounding Verifier)

**Files:**
- Create: `apps/web/src/domain/chatbot/grounding.ts`
- Create: `apps/web/src/domain/chatbot/ports/CooperativeSnapshotPort.ts`
- Create: `apps/web/src/infrastructure/db/chat/PrismaCooperativeSnapshotAdapter.ts`
- Modify: `apps/web/src/application/chatbot/ChatbotUseCase.ts`
- Modify: `apps/web/src/app/api/chatbot/route.ts`
- Modify: `apps/web/src/components/features/chatbot/ChatInterface.tsx` (add `"Vận hành HTX"` tab & expose `/accountant/chat` link if present or inline drawer)
- Test: `apps/web/src/__tests__/domain/chatbot-grounding.test.ts`
- Test: `apps/web/src/__tests__/application/chatbot-cooperative.test.ts`

**Interfaces:**
- Produces:
  - `export type ChatMode = 'cooperative' | 'technical' | 'market'`
  - `export function stripThinkBlocks(raw: string): string`
  - `export function sanitizeGroundedReply(raw: string, allowedText: string, fallbackSummaryVi: string): { reply: string; strippedUnverifiedSentences: number }`
  - `export interface CooperativeSnapshot { htxCode: string; htxName: string; asOfVi: string; summaryTextVi: string; sources: string[] }`
  - `export interface CooperativeSnapshotPort { loadSnapshot(htxCode: string, now: Date): Promise<CooperativeSnapshot | null> }`

- [ ] **Step 1: Write failing unit tests for `stripThinkBlocks`, `sanitizeGroundedReply`, and `ChatbotUseCase` in `'cooperative'` mode**

```typescript
// apps/web/src/__tests__/domain/chatbot-grounding.test.ts
it('strips closed and unclosed <think> blocks and drops sentences with invented numbers', () => {
  const context = 'Hôm nay cân 142,5 kg búp tươi. Tồn chè khô Móc câu: 30 kg. Thửa đang cách ly: TC-A3 (hết hạn 2026-12-02).'
  const raw = '<think>suy luận ngầm 9999</think>Hôm nay HTX cân được 142,5 kg búp tươi. Doanh thu đạt 888 triệu đồng. Thửa TC-A3 hết cách ly ngày 2026-12-02.'
  const res = sanitizeGroundedReply(raw, context, 'Tóm tắt dự phòng')
  expect(res.reply).toBe('Hôm nay HTX cân được 142,5 kg búp tươi. Thửa TC-A3 hết cách ly ngày 2026-12-02.')
  expect(res.strippedUnverifiedSentences).toBe(1)
})
```

```typescript
// apps/web/src/__tests__/application/chatbot-cooperative.test.ts
it('allows accountant on cooperative mode and forbids accountant on market mode', async () => {
  // POST /api/chatbot with role='accountant', type='cooperative' -> 200 stream citing 'Sổ vận hành HTX TC'
  // POST /api/chatbot with role='accountant', type='market' -> 403
})
```

- [ ] **Step 2: Run Jest on both new test files to verify failure**

Run: `cd apps/web && npx jest chatbot-grounding.test.ts chatbot-cooperative.test.ts`
Expected: FAIL (`Cannot find module '@/domain/chatbot/grounding'`).

- [ ] **Step 3: Implement `grounding.ts`, `PrismaCooperativeSnapshotAdapter.ts`, `ChatbotUseCase` `'cooperative'` branch, `/api/chatbot` role rule, and UI tab**

- `stripThinkBlocks(raw)` removes `/<think>[\s\S]*?(<\/think>|$)/gi` and trims.
- `sanitizeGroundedReply` extracts normalized numeric tokens (stripping `.`/`,` thousand/decimal separators into canonical numeric values plus ISO date parts) from `allowedText` (concatenation of `ragContextStr + "\n" + userMessage`); any sentence in `reply` (excluding the trailing `Nguồn:` line) containing a number not in the allowed set is removed; if 0 content sentences survive, return `fallbackSummaryVi`.
- `PrismaCooperativeSnapshotAdapter.loadSnapshot(htxCode, now)` reuses `loadDirectorBoard` (`DirectorBoardUseCase`) + active withdrawal parcels (`safe_harvest_date > now`) + latest `SettlementPeriod` summary for that `htxCode`, formatting a compact `< 40`-line Vietnamese fact sheet with `sources: ['Bảng điều hành & Sổ cái HTX (trực tiếp)']`.
- `POST /api/chatbot` (`route.ts`): accept `type: z.enum(['market', 'technical', 'cooperative']).default('cooperative')`; allow `role === 'accountant'` when `type === 'cooperative'`, keeping `manager | officer` on all three modes.

- [ ] **Step 4: Run tests and type-check**

Run: `cd apps/web && npx jest chatbot-grounding.test.ts chatbot-cooperative.test.ts && npx tsc --noEmit`
Expected: PASS, 0 TS errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/domain/chatbot/ apps/web/src/infrastructure/db/chat/PrismaCooperativeSnapshotAdapter.ts apps/web/src/application/chatbot/ChatbotUseCase.ts apps/web/src/app/api/chatbot/route.ts apps/web/src/components/features/chatbot/ apps/web/src/__tests__/domain/chatbot-grounding.test.ts apps/web/src/__tests__/application/chatbot-cooperative.test.ts
git commit -m "feat(chatbot): add live cooperative operational mode with numeric grounding guard"
```

---

### Task 2: Zero-Friction 1-Click User Handoffs (`A13`, `A1` Badge, Price Carry-Forward & Chain CTAs)

**Files:**
- Modify: `apps/web/src/application/agent/actions/notification-internal.action.ts`
- Modify: `apps/web/src/components/features/agent/ProposalInbox.tsx`
- Modify: `apps/web/src/domain/weighing/ports/LeafPricePort.ts`
- Modify: `apps/web/src/infrastructure/db/weighing/PrismaLeafPriceRepository.ts`
- Modify: `apps/web/src/components/features/weighing/LeafPricesPanel.tsx`
- Modify: `apps/web/src/components/features/weighing/WeighingForm.tsx`
- Modify: `apps/web/src/components/features/processing/` (batch detail & `lots/from-batches` preselect `?batchId=`)
- Modify: `apps/web/src/app/farmer/diagnose/` (`DiagnosisClient.tsx` -> `/farmer/journal/new?parcelId=...&activity=SPRAYING`)
- Modify: `apps/web/src/app/officer/journal/` (`ApproveList` compact `A1` proposal status badge)
- Test: `apps/web/src/__tests__/components/proposal-inbox-cross-check.test.tsx`
- Test: `apps/web/src/__tests__/components/leaf-price-carry-forward.test.tsx`

**Interfaces:**
- Modifies `TodayPrices['prices'][number]` in `LeafPricePort.ts`: keeps `yesterday_vnd_per_kg: number | null` (populated from the **most recent prior published row `< day`** per grade) and adds `prior_date?: string | null` so idle Sundays/holidays still carry forward cleanly in 1 click.
- Modifies `notificationInternalAction.approverRoles` -> `['manager', 'officer']` and passes `deepLinkUrl` derived from `payload.template` (`advance_without_spraying` -> `/officer/members`, `weighing_over_parcel_norm` -> `/manager/leaf-tickets`).

- [ ] **Step 1: Write failing tests for `A13` evidence formatting/officer approval and multi-day leaf price carry-forward**

```typescript
// apps/web/src/__tests__/components/proposal-inbox-cross-check.test.tsx
it('formats input_advances and fresh_leaf_tickets milli values in Vietnamese with deep links and lets officer decide', () => {
  // net_kg_milli: 705000 -> '705 kg', title 'Phiếu cân búp tươi', link '/officer/members' or '/manager/leaf-tickets'
})
```

```typescript
// apps/web/src/__tests__/components/leaf-price-carry-forward.test.tsx
it('prefills and publishes the most recent prior price when yesterday had no row', async () => {
  // Friday price = 45000, Sunday = none, Monday shows 45.000 đ/kg (kỳ trước 2026-11-27) + 1-click button 'Áp dụng giá kỳ trước cho hôm nay'
})
```

- [ ] **Step 2: Run Jest to verify both tests fail**

Run: `cd apps/web && npx jest proposal-inbox-cross-check.test.tsx leaf-price-carry-forward.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the five surgical workflow connectors**

1. **`A13` Handoff (`notification-internal.action.ts` & `ProposalInbox.tsx`):** Set `approverRoles: ['manager', 'officer']`; pass `deepLinkUrl` into `BroadcastAnnouncementUseCase`; add `advanceView` (`input_advances`) and `leafTicketView` (`fresh_leaf_tickets`) + `evidenceLink` entries in `ProposalInbox.tsx`.
2. **Last-Published Price Carry-Forward (`PrismaLeafPriceRepository.ts`, `LeafPricesPanel.tsx`, `WeighingForm.tsx`):** Query `prisma.dailyLeafPrice.findMany({ where: { htx_profile_id: htxProfileId, price_date: { lt: dateOf(day) } }, orderBy: [{ price_date: 'desc' }], distinct: ['grade_id'] })` to populate `yesterday_vnd_per_kg` and `prior_date`; add 1-click button **"Áp dụng lại giá kỳ trước cho hôm nay"** in `LeafPricesPanel.tsx`; in `WeighingForm.tsx`, show explicit banner *"Chưa công bố bảng giá hôm nay — nhờ Giám đốc bấm duyệt giá ngày"* whenever all grades have `price_vnd_per_kg === null`.
3. **Chain CTAs & `A1` Badge:**
   - On `FINISHED` `ProcessingBatch` detail: add CTA link **"Đóng lô từ mẻ này →"** to `/{role}/lots/from-batches?batchId=${batch.id}` and pre-check that `batchId` on load.
   - On `DiagnosisClient.tsx` result card: add CTA link **"Ghi nhật ký phun cho thửa này →"** to `/farmer/journal/new?parcelId=${parcelId}&activity=SPRAYING`.
   - On `/officer/journal` pending list: read open `journal.approve` / `journal.reject` proposals from `platform.agent_proposals` for the displayed entry IDs and show badge `"AI A1: Đạt quy tắc"` or `"AI A1: Cần kiểm tra"`.

- [ ] **Step 4: Run tests and full type-check**

Run: `cd apps/web && npx jest proposal-inbox-cross-check.test.tsx leaf-price-carry-forward.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/application/agent/actions/notification-internal.action.ts apps/web/src/components/features/agent/ProposalInbox.tsx apps/web/src/domain/weighing/ports/LeafPricePort.ts apps/web/src/infrastructure/db/weighing/PrismaLeafPriceRepository.ts apps/web/src/components/features/weighing/ apps/web/src/components/features/processing/ apps/web/src/app/ apps/web/src/__tests__/components/proposal-inbox-cross-check.test.tsx apps/web/src/__tests__/components/leaf-price-carry-forward.test.tsx
git commit -m "feat(ux): connect A13/A1 handoffs, prior-day price carry-forward, and 1-click chain CTAs"
```

---

### Task 3: Forward/Backward Lineage DAG, `<1s` Dry-Run Recall Drill & Ed25519 Signed Evidence Bundle

**Files:**
- Create: `apps/web/src/domain/lineage/lineage-graph.ts`
- Create: `apps/web/src/infrastructure/crypto/evidence-bundle-signer.ts`
- Create: `apps/web/src/application/lineage/LineageRecallUseCase.ts`
- Create: `apps/web/src/infrastructure/db/lineage/PrismaLineageRepository.ts`
- Create: `apps/web/src/app/api/lineage/route.ts`
- Create: `apps/web/src/app/api/lineage/bundle/route.ts`
- Create: `apps/web/src/app/api/public/verify-key/route.ts`
- Create: `apps/web/src/components/features/lineage/RecallDrillPanel.tsx` (mounted on `/manager/lots` & `/officer/lots`)
- Test: `apps/web/src/__tests__/domain/lineage-recall.test.ts`
- Test: `apps/web/src/__tests__/infrastructure/evidence-bundle-signer.test.ts`

**Interfaces:**
- Produces:
  - `export type LineageRootKind = 'parcel' | 'pesticide' | 'batch' | 'lot'`
  - `export interface RecallDrillReport { dry_run: true; root: { kind: LineageRootKind; code: string }; elapsed_ms: number; nodes: LineageNode[]; edges: LineageEdge[]; blast_radius: { parcel_codes: string[]; ticket_count: number; batch_codes: string[]; lot_codes: string[]; affected_orders: { order_no: string; kind: 'WHOLESALE' | 'RETAIL'; recipient_label: string; lot_code: string; delivered_g: number }[]; remaining_stock_g: number } }`
  - `export interface SignedLotEvidenceBundle { schema: 'opentea.evidence.v1'; generated_at: string; htx_code: string; lot_code: string; audit_chain_head: { seq: number; hash: string } | null; trace: LotTraceData; payload_sha256: string; signature_ed25519: string; public_key_spki_pem: string }`
  - `export function signEvidenceBundle(payload: Omit<SignedLotEvidenceBundle, 'payload_sha256' | 'signature_ed25519' | 'public_key_spki_pem'>): SignedLotEvidenceBundle`
  - `export function verifyEvidenceBundle(bundle: SignedLotEvidenceBundle): boolean`

- [ ] **Step 1: Write failing tests for pure `buildRecallDrill` (including legacy `lot_parcels` fallback) and `signEvidenceBundle` / `verifyEvidenceBundle` tamper detection**

```typescript
// apps/web/src/__tests__/infrastructure/evidence-bundle-signer.test.ts
it('signs canonical JSON with Ed25519 and rejects any 1-byte mutation of trace or audit_chain_head', () => {
  const signed = signEvidenceBundle(sampleBundleInput)
  expect(verifyEvidenceBundle(signed)).toBe(true)
  const tampered = { ...signed, trace: { ...signed.trace, total_weight_kg: 999 } }
  expect(verifyEvidenceBundle(tampered)).toBe(false)
})
```

```typescript
// apps/web/src/__tests__/domain/lineage-recall.test.ts
it('computes forward blast radius from a parcel through tickets, batches, lots, and wholesale/retail orders without double counting', () => {
  const report = buildRecallDrill({ kind: 'parcel', code: 'TC-A1' }, sampleGraphData, 4)
  expect(report.dry_run).toBe(true)
  expect(report.blast_radius.lot_codes).toEqual(['TC-CHE-A3-001'])
  expect(report.blast_radius.affected_orders[0]).toMatchObject({ order_no: 'TC-DH-20261128-001', delivered_g: 5000 })
})
```

- [ ] **Step 2: Run Jest to verify failure**

Run: `cd apps/web && npx jest lineage-recall.test.ts evidence-bundle-signer.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `lineage-graph.ts`, `evidence-bundle-signer.ts`, `PrismaLineageRepository.ts`, API routes, and `RecallDrillPanel.tsx`**

- `evidence-bundle-signer.ts`: reads PEM or 32-byte seed from `process.env.DXOS_EVIDENCE_SIGNING_KEY` (if unset in dev/test, generates one process-lifetime Ed25519 keypair in memory and logs a notice; never throws in dev). Canonicalizes `{ schema, generated_at, htx_code, lot_code, audit_chain_head, trace }` with sorted keys, computes `payload_sha256`, signs `Buffer.from(payload_sha256, 'hex')` via `crypto.sign(null, data, privateKey)`.
- `PrismaLineageRepository.ts`: single tenant-scoped read loading parcels, cycles, spraying activities, `fresh_leaf_tickets`, `processing_batches` + `outputs`, `lots` (`batch_sources` + legacy `lot_parcels`), `sales_orders` + `lines` (`status: 'CONFIRMED'`), plus `SELECT seq, hash FROM audit.chain_head LIMIT 1`. Masks retail `customer_name` to `'Khách lẻ (tea-shop)'` unless caller is `manager | accountant`.
- Routes:
  - `GET /api/lineage?kind=parcel|pesticide|batch|lot&code=...` (`manager | officer | accountant`) -> `{ data: RecallDrillReport }`.
  - `GET /api/lineage/bundle?lot=<lot_code>` (`manager | officer`) -> downloadable `application/json` `SignedLotEvidenceBundle`.
  - `GET /api/public/verify-key` (public) -> `{ public_key_spki_pem }`.
- Mount `RecallDrillPanel.tsx` on `/manager/lots` and `/officer/lots` so in the OLP live demo, selecting parcel `TC-A1` or lot `TC-CHE-A3-001` renders the full supply-chain tree + affected orders in `< 100ms` and downloads the signed `.json` proof!

- [ ] **Step 4: Run unit tests and type-check**

Run: `cd apps/web && npx jest lineage-recall.test.ts evidence-bundle-signer.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/domain/lineage/ apps/web/src/infrastructure/crypto/evidence-bundle-signer.ts apps/web/src/application/lineage/ apps/web/src/infrastructure/db/lineage/ apps/web/src/app/api/lineage/ apps/web/src/app/api/public/verify-key/ apps/web/src/components/features/lineage/ apps/web/src/app/manager/lots/ apps/web/src/app/officer/lots/ apps/web/src/__tests__/domain/lineage-recall.test.ts apps/web/src/__tests__/infrastructure/evidence-bundle-signer.test.ts
git commit -m "feat(lineage): add interactive recall drill DAG and Ed25519 signed lot evidence bundle"
```

---

### Task 4: Live Computed `0–100` H-P-D-I Maturity Telemetry, Probationary AI Guard & 30d Wind-Tunnel Preview

**Files:**
- Create: `apps/web/src/domain/hpdi/hpdi-maturity.ts`
- Create: `apps/web/src/application/hpdi/HpdiMaturityUseCase.ts`
- Create: `apps/web/src/infrastructure/db/hpdi/PrismaHpdiSource.ts`
- Create: `apps/web/src/app/api/board/hpdi/route.ts`
- Create: `apps/web/src/components/features/board/HpdiMaturityCard.tsx` (mounted below the 6 core blocks on `DirectorBoardView.tsx` — never replacing the 6 blocks!)
- Modify: `apps/web/src/domain/agent/autopilot.ts` & `apps/web/src/application/agent/autopilot/AutopilotService.ts`
- Modify: `apps/web/src/application/agent/cross-check-settings.ts` & `apps/web/src/app/api/agent/settings/cross-check/route.ts`
- Test: `apps/web/src/__tests__/domain/hpdi-maturity.test.ts`
- Test: `apps/web/src/__tests__/application/agent/probationary-guard-and-wind-tunnel.test.ts`

**Interfaces:**
- Produces:
  - `export const MIN_OPERATING_RECORDS = 5`
  - `export interface HpdiSpaceScore { space: 'H' | 'P' | 'D' | 'I'; score: number; metricsVi: string[] }`
  - `export interface HpdiMaturityView { ready: boolean; overall: number | null; spaces: HpdiSpaceScore[]; nextStepVi: string; basisRecordCount: number }`
  - `export function computeHpdiMaturity(raw: HpdiRawMetrics): HpdiMaturityView`
  - `export const MIN_PROBATION_DECISIONS = 10` and `export const MIN_PROBATION_MATCH_RATE = 0.9` enforced in `AutopilotService` before autonomous execution of any kind.
  - `GET /api/agent/settings/cross-check?preview_grace_days=...&preview_norm=...&preview_tolerance=...` returns `wind_tunnel_30d: { current_alerts: number; simulated_alerts: number; delta: number }`.

- [ ] **Step 1: Write failing tests for `computeHpdiMaturity` (including `< 5` records empty guard), probationary `>=10` / `>=90%` hard block, and 30d cross-check wind-tunnel simulation**

```typescript
// apps/web/src/__tests__/domain/hpdi-maturity.test.ts
it('returns ready=false when combined journals and leaf tickets are below 5', () => {
  const res = computeHpdiMaturity({ ...emptyMetrics, journalCount: 2, ticketCount: 2 })
  expect(res.ready).toBe(false)
  expect(res.overall).toBeNull()
})

it('computes deterministic 0-100 H, P, D, I scores and picks the lowest-scoring space for nextStepVi', () => {
  const res = computeHpdiMaturity(sampleActiveMetrics)
  expect(res.ready).toBe(true)
  expect(res.spaces.map((s) => s.space)).toEqual(['H', 'P', 'D', 'I'])
  expect(res.overall).toBeGreaterThanOrEqual(0)
  expect(res.overall).toBeLessThanOrEqual(100)
})
```

- [ ] **Step 2: Run Jest to verify failure**

Run: `cd apps/web && npx jest hpdi-maturity.test.ts probationary-guard-and-wind-tunnel.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `hpdi-maturity.ts`, `PrismaHpdiSource.ts`, `/api/board/hpdi`, `HpdiMaturityCard.tsx`, `AutopilotService` hard probation check, and `cross-check` wind-tunnel replay**

- `computeHpdiMaturity` formula (pure arithmetic, clamped `0..100`):
  - **`H`:** `30 * (activeRolesCount / 4)` + `40 * journalsDecidedWithin48hRatio` + `30 * householdsZaloDecidedRatio`.
  - **`P`:** `40 * zeroWithdrawalTicketViolationRatio` + `30 * batchesInBandRatio` + `30 * lotsFromBatchesWithValidCertRatio`.
  - **`D`:** `40 * ticketsWithParcelAndCycleRatio` + `30 * (auditChainIntact ? 1 : 0)` + `30 * (hasRecentTelemetryOrWeather ? 1 : 0.5)`.
  - **`I`:** `50 * agentReviewedActivityRatio` + `50 * humanAgentMatchRatio`.
- `AutopilotService`: before allowing an eligible proposal kind to auto-execute, check `realHumanDecisions >= 10 && matchRate >= 0.90` on proposals whose `decided_by` does not start with `seed:` (rejecting with code `PROBATION_INCOMPLETE` otherwise).
- `CrossCheckSettingsUseCase`: add `simulate30d(htxCode, candidateThresholds)` counting R1 (valid pesticide advances in last 30d without spray within `grace_days`) and R2 (flushes in last 30d exceeding `area_ha * fresh_norm_kg_per_ha_flush * norm_tolerance`) under current vs candidate thresholds.

- [ ] **Step 4: Run tests and type-check**

Run: `cd apps/web && npx jest hpdi-maturity.test.ts probationary-guard-and-wind-tunnel.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/domain/hpdi/ apps/web/src/application/hpdi/ apps/web/src/infrastructure/db/hpdi/ apps/web/src/app/api/board/hpdi/ apps/web/src/components/features/board/ apps/web/src/domain/agent/autopilot.ts apps/web/src/application/agent/autopilot/AutopilotService.ts apps/web/src/application/agent/cross-check-settings.ts apps/web/src/app/api/agent/settings/cross-check/route.ts apps/web/src/__tests__/domain/hpdi-maturity.test.ts apps/web/src/__tests__/application/agent/probationary-guard-and-wind-tunnel.test.ts
git commit -m "feat(hpdi): add live 0-100 HPDI maturity telemetry, probationary AI guard, and 30d wind-tunnel preview"
```

---

### Task 5: GS1 Digital Link (`TCVN 13274`), ETSI NGSI-LD Endpoint & Workshop Roasting Thermal Curve

**Files:**
- Create: `platform/postgres/init/12-batch-telemetry.sql`
- Modify: `docker/docker-compose.yml` (mount `12-batch-telemetry.sql` on `postgres`)
- Modify: `platform/mosquitto/acl.py` (or ACL generator in `platform/mosquitto/`) & `platform/dataops/dxos_dataops/{payload.py,ingest.py,lifecycle.py}`
- Create: `apps/web/src/domain/processing/roasting-curve.ts`
- Create: `apps/web/src/domain/standards/epcis-ngsi.ts`
- Create: `apps/web/src/app/01/[gtin]/10/[lot_code]/route.ts`
- Create: `apps/web/src/app/api/ngsi-ld/v1/entities/route.ts`
- Modify: `apps/web/src/domain/entities/lot-trace-data.ts`, `apps/web/src/infrastructure/db/repositories/prisma-lot-trace-repository.ts`, and `/q/[lot_code]` view (render optional roasting curve summary badge when batch telemetry exists)
- Test: `platform/dataops/tests/test_batch_ingest.py`
- Test: `apps/web/src/__tests__/domain/roasting-curve-and-standards.test.ts`

**Interfaces:**
- SQL (`12-batch-telemetry.sql`):
  ```sql
  CREATE TABLE IF NOT EXISTS telemetry.batch_readings (
    htx_code    text             NOT NULL,
    batch_code  text             NOT NULL,
    sensor      text             NOT NULL,
    ts          timestamptz      NOT NULL,
    value       double precision NOT NULL,
    ingested_at timestamptz      NOT NULL DEFAULT now(),
    PRIMARY KEY (htx_code, batch_code, sensor, ts)
  );
  ```
- Allowed workshop sensors in `dxos_dataops/payload.py`: `roast_temp` (`0..400 °C`), `dry_temp` (`0..200 °C`), `dry_humidity` (`0..100 %`) on topic `htx/<HTX>/batch/<batch_code>/<sensor>`.
- Produces in TypeScript:
  - `export interface RoastingCurveSummary { readings_count: number; peak_roast_c: number | null; hold_minutes_240c: number; heat_work_c_min: number; peak_dry_c: number | null; synthetic_flatline: boolean; verified: boolean }`
  - `export function evaluateRoastingCurve(readings: { sensor: string; ts: Date; value: number }[]): RoastingCurveSummary | null`
  - `export function toEpcisDocument(trace: LotTraceData, gtin: string, baseUrl: string): Record<string, unknown>`
  - `export function toNgsiLdEntities(htxCode: string, parcels: NgsiParcelRow[], batches: NgsiBatchRow[]): Record<string, unknown>[]`

- [ ] **Step 1: Write failing Python & Jest tests for `htx/+/batch/+/+` MQTT ingestion, `evaluateRoastingCurve` (including flatline spoofing rejection), GS1 Digital Link / EPCIS 2.0 JSON-LD, and NGSI-LD entity serialization**

```python
# platform/dataops/tests/test_batch_ingest.py
def test_stores_valid_batch_roast_temp_and_rejects_unknown_batch():
    assert handle_message(db, "htx/TC/batch/TC-MS-20261128-01/roast_temp", b'{"ts":"2026-11-28T08:00:00Z","value":265.0}', now) == "stored"
    assert handle_message(db, "htx/TC/batch/NO-SUCH-BATCH/roast_temp", b'{"ts":"2026-11-28T08:00:00Z","value":265.0}', now) == "unknown_batch"
```

```typescript
// apps/web/src/__tests__/domain/roasting-curve-and-standards.test.ts
it('computes trapezoidal heat work, verifies kill-green peak 240-300C, and flags constant flatline streams', () => {
  const real = evaluateRoastingCurve(sampleKillGreenReadings)
  expect(real?.verified).toBe(true)
  expect(real?.synthetic_flatline).toBe(false)

  const flat = evaluateRoastingCurve(Array.from({ length: 6 }, (_, i) => ({ sensor: 'roast_temp', ts: new Date(i * 60_000), value: 260 })))
  expect(flat?.synthetic_flatline).toBe(true)
  expect(flat?.verified).toBe(false)
})
```

- [ ] **Step 2: Run Pytest and Jest to verify failure**

Run: `pytest platform/dataops/tests/test_batch_ingest.py -v && cd apps/web && npx jest roasting-curve-and-standards.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `12-batch-telemetry.sql`, `dxos_dataops` batch topic support, `roasting-curve.ts`, `epcis-ngsi.ts`, GS1 & NGSI-LD routes, and `/q/` badge**

- `dxos_dataops`: subscribe to ` [("htx/+/plot/+/+", 1), ("htx/+/batch/+/+", 1)]`; validate `batch_code` ownership in `public.processing_batches` joined to `public.htx_profiles`; grant MQTT ACL `htx/%u/batch/#` alongside `htx/%u/plot/#`.
- `evaluateRoastingCurve`: returns `null` when `readings.length === 0`; computes trapezoidal integral `heat_work_c_min` above `100 °C`, `hold_minutes_240c` in `[240, 300] °C`, flags `synthetic_flatline = true` if `>= 5` temperature readings have zero variance, and sets `verified = !synthetic_flatline && peak_roast_c !== null && peak_roast_c >= 240 && peak_roast_c <= 310 && hold_minutes_240c >= 2`.
- `GET /01/[gtin]/10/[lot_code]`: validates `/^\d{8,14}$/` for `gtin` (`400` otherwise); if `Accept` contains `application/ld+json` or `?format=epcis`, loads public `LotTraceData` (`404` if not `QR_EXPORTED`) and returns `toEpcisDocument(...)` with `Content-Type: application/ld+json`; otherwise returns `307` redirect to `/q/${encodeURIComponent(lot_code)}`.
- `GET /api/ngsi-ld/v1/entities` (`requireTenant`, `manager | officer`, optional `?type=AgriParcel|TeaProcessingBatch`): returns ETSI NGSI-LD `application/ld+json` array.
- Add 1 realistic roasting curve (`8` `roast_temp` points peaking at `268 °C` + `4` `dry_temp` points at `95 °C`) to `apps/web/prisma/demo-seed.ts` for `TC`'s demo batch so `/q/TC-CHE-A3-001` displays the verified roasting badge out of the box!

- [ ] **Step 4: Run Pytest, Jest, compose tests, and schema check**

Run: `pytest platform/dataops/tests/ platform/tests/test_compose_files.py -v && cd apps/web && npx jest roasting-curve-and-standards.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add platform/postgres/init/12-batch-telemetry.sql docker/docker-compose.yml platform/mosquitto/ platform/dataops/ apps/web/src/domain/processing/roasting-curve.ts apps/web/src/domain/standards/epcis-ngsi.ts apps/web/src/app/01/ apps/web/src/app/api/ngsi-ld/ apps/web/src/domain/entities/lot-trace-data.ts apps/web/src/infrastructure/db/repositories/prisma-lot-trace-repository.ts apps/web/src/app/q/ apps/web/prisma/demo-seed.ts apps/web/src/__tests__/domain/roasting-curve-and-standards.test.ts
git commit -m "feat(standards,iot): add GS1 Digital Link, EPCIS 2.0, NGSI-LD, and batch roasting curve verification"
```

---

### Task 6: Documentation Sync, 2 UI Stress-Test Rounds & Full Quality Gate (`v1.25.0`)

**Files:**
- Modify: `docs/api-contract.md`
- Modify: `docs/database-schema.md`
- Modify: `docs/rules-and-limits.md`
- Modify: `CHANGELOG.md`
- Modify: `docs/timelines/2026-11-29.md`

- [ ] **Step 1: Update `docs/api-contract.md`, `docs/database-schema.md` (`telemetry.batch_readings`), `docs/rules-and-limits.md` (§3.36–§3.40), `CHANGELOG.md`, and `docs/timelines/2026-11-29.md`**

- [ ] **Step 2: Run structure, schema-doc, lint, type-check, Jest, Pytest, and production build**

Run:
```bash
bash scripts/validate-structure.sh && \
python3 scripts/check-schema-doc.py && \
(cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build) && \
pytest platform/dataops/tests platform/agent/tests platform/zalo/tests platform/tests/test_compose_files.py
```
Expected: All suites PASS, `0` warnings, production build succeeds.

- [ ] **Step 3: Execute 2 UI verification rounds (desktop `1366px` & mobile `390px`, light & dark mode)**

Verify:
1. `/manager/chat` (`Vận hành HTX` tab), `/manager/dashboard` (`HpdiMaturityCard` below the 6 blocks), `/manager/leaf-prices` (1-click carry-forward), `/manager/lots` (`RecallDrillPanel` + Ed25519 bundle download), `/manager/ai` (`A13` formatted evidence + 30d wind-tunnel preview).
2. `/q/TC-CHE-A3-001` (4 layers + verified roasting thermal badge) and `/01/08930000000012/10/TC-CHE-A3-001` (`307` browser redirect & `application/ld+json` EPCIS 2.0 output).

- [ ] **Step 4: Commit documentation & verification log**

```bash
git add docs/ CHANGELOG.md
git commit -m "docs: document v1.25.0 operational chat, lineage recall, HPDI maturity, and GS1/NGSI-LD/roasting curve"
```
