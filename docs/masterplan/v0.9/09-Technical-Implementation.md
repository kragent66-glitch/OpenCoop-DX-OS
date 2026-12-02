# Technical implementation — các hợp đồng và quy tắc tích hợp

**Phạm vi:** proposal dùng để Tech Lead review; không phải patch, migration chạy thật, hoặc tên API đã tồn tại. Giữ Next.js/Prisma/PostgreSQL/Keycloak/APISIX, workflow/event và plugin protocol hiện hành; không thay stack chỉ vì thuận tiện code mới.

## 1. Release integration (WP01)
Ghim Core `0209a50a6d3339ab69e535b57a8da33923558bcf`, Workspace v4 `f74cd38935c9b6a3ffadd14cb92a5e62b27e4c4a` là audit baseline, không mặc định là HEAD. Dev đọc HEAD và diff trước làm. UI main `cd2c2bad51e9` khác v4. Tạo integration candidate sau ADR, review conflict theo domain/schema/route/manifest/test; không merge toàn bộ một cách mù quáng. CI required: lint/typecheck, unit, db integration, build, browser smoke Core/Store/Apps, sector, Docker, builder, secret scan; bổ sung role/tenant, mock-off, HPDI/Vitality, offline, migration compatibility. Release manifest ghi commit, image digest, schema version, plugin versions, feature flags, demo mode, environment. Staging cô lập, synthetic seed, reset idempotent. Không dùng thông tin đăng nhập demo công khai với production. No writes to production during audit.

## 2. Domain seams và mô hình dữ liệu đề xuất
Trước khi thêm bảng, audit `schema.prisma`, migrations, hiện hữu `StaffTaskService`, workflow/outbox, agent proposals/runs, PARA storage và report. Các tên dưới là logical contracts; thay đổi vật lý có ADR, migration/rollback và review. Mỗi entity mang tenant scope, immutable ID, created/updated, version; indexes theo tenant+state/time, unique keys chống trùng, FK trong phạm vi schema/contract. Không tạo một bảng generic thay cho mọi bất biến ngành.

| Contract | Logical fields chủ yếu | Owner / invariants |
|---|---|---|
| Assessment | Xem 06: method/questions/options/mapping, evidence, responses, snapshot | Core; method approved, tenant & scope, immutable publish |
| Work link | task_id hiện hữu, source_type/id, actor/owner/A, due_at, outcome_criteria, evidence refs, version | Reuse staff tasks; unique tenant+source+action; transition guarded |
| Request | request_id, conversation_ref, subject, owner, status, priority, received/first_response/resolved/closed, sla_policy_version, CSAT response | Reuse care/task nếu phù hợp; close evidence, reopen history |
| Document metadata | storage key, tenant, PARA zone, owner, classification, version, effective pointer, retention, legal_hold | Storage adapter; namespace guard, publish access, archive không mất |
| Workflow trace | event_id, run_id, correlation_id, action, version, idempotency key, attempt, status, error, receipt | Reuse outbox/run store; side effect dedupe, safe retry |
| Master mapping | source_app/entity/external_id, canonical_id, tenant, status, version | Unique per source/tenant; approved merge, no overwrite of domain facts |
| Metric definition | metric_id, version, formula ref, unit, time window, source, owner, aggregation, min coverage, applicability | Immutable version; UI/AI common source |
| Metric observation | value nullable, status, numerator/denominator, as_of, period, source ref/hash, quality flags | No error→0; source timestamp, scope; immutable published snapshot |
| Data issue | rule/version, entity/record_ref, severity, owner, status, reason, resolved_at | Quarantine before inclusion where required, audit corrections |
| Agent profile/run | id, owner, scope/allowlist, version, risk, budget, trigger, evaluation; correlation, context refs, policy verdict, outcome, cost | Fail-safe policy, no raw secrets or excessive PII, money/safety HITL |
| Journey/goal | goal_id existing, pain evidence, baseline, target draft, owner, task refs, review, outcome, decision | Reuse goal/task; scope/metric version; no automatic plugin install |
| Privacy/DR | request/incident/offboard ID, policy, steps, receipt, time, outcome | Store only necessary metadata; legal hold and backup rules |

## 3. Proposed API surface (review before build)
Reuse existing routes where available. New endpoints only if contract gap verified. All endpoints authenticate tenant from server, authorize actor+resource+action, validate types, enforce invariants; never trust role/tenant from frontend. GET supports cursor, filters, bounded pages; errors structured `{code, messageVi, correlationId}`; no sensitive leakage. Commands use idempotency key scoped to tenant/action and version precondition for mutable records; same key different payload ⇒ conflict, same payload ⇒ prior result. Store side effect receipts atomically where possible, outbox transaction for cross-system effects. IDs not authorization.

| Candidate contract | Methods / request | Response / rejection |
|---|---|---|
| Assessment | See 06 | Snapshot/draft; 422 missing evidence; no official score if rubric not approved |
| My Work / tasks | existing task API; list by actor/status; start/complete/reassign with version & evidence | receipt/task version; invalid transition/owner 403/409/422 |
| Action Hub | GET role home/read model with scope/date | cards `{metricId, value, unit, status, asOf, sourceRef, actionRef}`; partial sources explicit |
| Requests | list/create/assign/transition/feedback using existing care/task contracts | close only with proof; opt-out, SLA calendar; dedupe external source |
| Metrics | GET definitions/observations, source detail permission | value nullable, state and coverage; snapshot version |
| Workflow runs | GET run trace; POST retry with version/reason | authorized retry, no duplicate effects; draft not publishable |
| Documents | existing PARA routes; metadata version/publish/archive/export | signed URL scope; no foreign key access; export manifest |
| AI | existing proposal/policy/agent run routes, profile/trace/outcome | evidence + verdict + receipt; no stale/forbidden/budget-unsafe auto |
| Journey/ROI | read assessment/goal, create review/evidence using goal API | versioned baseline, unknown outcomes, owner/action |

## 4. Data, quality và domain integrity
Pilot entity map from `core` + `app_tea` + installed apps. SSOT từng entity/metric, không replicate toàn schema; contract mapping with provenance. DQ checks validity/duplicate/completeness/freshness/reconciliation; validate ở backend dù UI có guard. PHI rejection: ghi audit tối thiểu (actor, rule version, subject ref, result, time), không tạo phiếu giả hay bút toán. Tiền VND dùng integer/decimal theo domain; khối lượng theo đơn vị và precision đã duyệt; không dùng floating LLM outputs. Snapshot kỳ/assessment không sửa; correction version mới. Error/empty/not applicable/stale tách biệt. Event correlation qua các hệ, idempotency per effect; retry sau timeout đọc receipt; không hứa exactly-once trên distributed side effects.

## 5. Security/AI/ops
Threat model trước pilot: cross-tenant, IDOR, role bypass, signed file URLs, PII export, prompt injection/indirect data, plugin scope, webhook signature, CSRF/XSS theo framework, revoked token. Check budget trước tác vụ tốn phí; fallback lỗi đọc budget không mặc định unrestricted; deny self-approval khi money/food safety/high risk; emergency brake, cap, policy recheck ngay trước execution. RAG không đảm bảo hết hallucination; source citation, abstain, evaluation và data scope. Không ghi raw PII/prompt secrets vào audit không cần thiết. Tách liveness/readiness; health dependency tối thiểu không lộ secrets; backup DB/object/config với checksum, restore rehearsal; RTO/RPO do risk owner duyệt, tài liệu tham chiếu 2h/24h không cam kết. Offboarding IdP/session/plugin/AI/channels/file URL + reassignment. Legal/privacy policy do người có thẩm quyền rà soát; không tự chứng nhận tuân thủ.

## 6. Migration/rollout
(1) Characterization tests & inventory (2) ADR/schema/API review (3) additive migration, giữ legacy adapters (4) staging dry run, backfill kiểm integrity và unknown flags (5) feature flag shadow/dual read đối soát (6) UAT/negative tests/restore & rollback rehearsal (7) release candidate approval (8) monitor và rollback nếu P0. Không xóa trường cũ trước khi xác nhận downstream; không migrate old HPDI score sang DTI; không ghi đè settlement/lot records. Tiêu chí rollback: critical permission, data integrity, PHI, money, loss/duplicate, demo fake, major regression. Runbook ghi owner, SHA, migrations, backup, restore và evidence link.

## 7. Definition of Ready & Done
Ready: PF mapping, verified baseline path, business evidence hoặc diagnostic scope, owner/actor, scope & exclusions, dependency, API/schema/design ADR khi cần, acceptance/test fixture, privacy/security và rollback plan, PO/Tech Lead approval. Done: PR review, code+tests tại SHA, CI pass, staging evidence, no P0 regression, docs/telemetry updated, rollback tested nếu thay state, acceptance signed by owner; business release cần UAT. Trạng thái READY trong workbook chỉ dành cho research/spike/prep. Không tự đánh Done khi AI báo đã code.
