# Handoff — OpenCoop UI/UX Master Design v1.0 (candidate)

## A. Quyết định đã chọn trong thiết kế

1. Giữ visual language, hệ thống cửa sổ, Dock, app launcher, Spotlight, light/dark, Graphite/Emerald. Không tái cấu trúc toàn bộ OS. Giữ menu chuyên ngành và route hiện hữu; bố cục bên trong ưu tiên nhiệm vụ và quyết định.
2. Workspace Action Hub đặt hành động trước báo cáo; HPDI, DTI và Vitality tách nghĩa. Không có điểm tổng khi thiếu evidence; HPDI mini chỉ tự khai, FULL cần catalog chính thức và review. Không dùng tỷ lệ IoT/phê duyệt AI làm tỷ trọng chính thức.
3. Chỉ bổ sung UI còn thiếu trong phạm vi 13 UX nhóm; tích hợp Core staff tasks, PARA, workflow, AI và plugin thay vì tạo engine/DB mới khi đã có năng lực. 41 view prototype không đồng nghĩa 41 route mới.
4. Prototype HTML độc lập, dữ liệu tổng hợp, không network, chỉ state trong bộ nhớ phiên. Dùng để duyệt hierarchy/visual/flow, không là patch Next.js hay production UI. Demo role switch và lock không phải authentication.
5. Chọn HTX chè giả lập làm reference Quick Win; có kịch bản 0-plugin. Không khẳng định HTX thật có số liệu hoặc pain như fixture. Các loại ngành khác, chi tiết màn hình HRM/ERP, public QR, toàn bộ các màn hình nghiệp vụ ngoài pilot giữ lại, chờ discovery/route review. Không tự phát hành hoặc cài app.

## B. Cách sử dụng

Mở `prototype/index.html` bằng browser hiện đại. Bản này chứa CSS/JS inline, không cần backend hoặc package manager. `prototype/app.js`, `style.css`, `index.template.html` là source tham khảo; chạy `python prototype/build.py` để tái tạo file. `Design-Review.html` là gallery PNG có liên kết sang prototype (mở role phù hợp nếu cần). Màn hình đầu tiên mặc định Giám đốc; chọn role/tenant bằng system bar hoặc Control Center; dùng launcher/Spotlight `Ctrl/⌘+K`, Dock, khóa và theme. `#view-id` là deep link demo (role-specific home tự đổi vai, các view khác dùng catalog phù hợp); đây không phải URL thật của dự án. Đổi tenant reset dữ liệu mẫu để tránh nhầm tenant; reload/reset làm mất thay đổi phiên.

## C. Trình tự bàn giao theo Master Plan

| Wave/gate | Dev/Designer phải làm | Điều kiện trước tích hợp production |
|---|---|---|
| G0 / WP01 | Ghim HEAD thực, diff với hai SHA baseline, kiểm kê routes + manifest + shell; characterization test | ADR canonical branch, CI cho integration candidate; không copy prototype toàn bộ |
| G1 / WP02 | BA/key user thực hiện 8 nhiệm vụ review, chọn pain/Quick Win; cập nhật route-level gaps | Biên bản user, baseline, role mapping, pilot scope |
| G2 / WP03/04/16/17/22/23 | Chốt catalog DTI/Supp, metric contract, access/security, recovery | DEC03/04/05/07/08/09; test fixtures/negative/restore |
| G3 / WP05–13/19 | Reuse staff tasks, role homes, workflow, documents, event/agent; triển khai screen theo priority | DEC10 và AC của WP, design review, contract test, UI responsive, rollback |
| G4 | UAT staging cùng key users; đo task success, time, error, comprehension, ROI baseline | Không có P0, proof/receipt, CI, signoff, rollback |
| G5 | Xác nhận nhu cầu và ngưỡng; chỉ mở rộng plugin sau evidence | Không tự mở scope vì prototype có catalog tile |

## D. Hợp đồng dữ liệu UI tối thiểu (candidate)

- Read model role home: `scope`, `role`, `asOf`, `cards[]` gồm `metricId`, `definitionVersion`, `value|null`, `unit`, `period`, `state`, `sourceRef`, `quality`, `actionRef`; `actionItems[]` gồm `severity`, `impact`, `owner`, `dueAt`, `status`, `sourceRef`, `actionRef`. Không lấy toàn schema lên client. Trạng thái dữ liệu partial được truyền rõ, không mặc định 0.
- Assessment: method/status/version/scope, responses, evidence, axis achieved/max/Supp và review; UI chỉ preview kết quả theo quy tắc đã duyệt, backend tính và publish immutable snapshot. FULL không mở khi chưa đủ catalog/evidence. Xem 06 trong Master Plan v0.9; không suy điểm DTI từ prototype.
- Command task/ticket/retry/approval: `id`, `expectedVersion`, `idempotencyKey`, `reason`, `evidenceRefs[]` theo rule; response `receipt`, `status`, `newVersion`, `correlationId`. Error `code`, `messageVi`, `correlationId`. Auth tenant từ server, không từ selector UI. UI chỉ báo thành công khi server trả receipt; xử lý 401/403/404/409/422 theo convention repo.
- File/tri thức: metadata/version/classification, sourceRef; signed URL chỉ cấp sau kiểm tra quyền. Không gửi raw documents hoặc PII không cần thiết cho AI. Scan/quarantine state tách permission.
- AI: proposal/read model có risk, scope, evidence refs, policy digest/verdict, approval state, execution state, outcome nullable, budget/health. Recheck tại execution. Không dùng frontend để quyết định cấp quyền, phê duyệt tiền/PHI hay bật Autopilot.
- Kỳ quyết toán, phiếu cân, số tiền và PHI: gọi use case nguồn hiện có; không copy fixture vào DB hoặc tính số tiền bằng LLM. Chống duplicate side effect; giữ precision/transaction/audit. Mọi thay đổi schema/API phải theo ADR được duyệt.

## E. Mẫu giao việc cho AI coding agent/Dev

```text
Role: Dev phụ trách một WP từ Master Plan v0.9.
Task ID: [WPxx-yy]; PF: [PF-xx]; UX group: [UXxx]; Screen ID: [Sxx/view]; UAT: [Uxx].
Source: lấy HEAD repo và ghi SHA, đối chiếu f74cd38935c9 + 0209a50a6d33. Đọc WP và Gate.
Design: xem 02-Screen-Specifications, 03-Design-System, 04-User-Flows và prototype.
Rule: reuse token, shell, domain, routes và API hiện hữu. Không copy fake state thành production.
Scope: thay đổi đúng view/flow được duyệt; không mở rộng plugin, rewrite OS, đổi stack hoặc xóa dữ liệu.
Before code: xác minh current path, role/permission, API/data contract, pain evidence, dependency, acceptance, migration/rollback.
Implement: patch nhỏ + loading/no_data/error/stale/permission/conflict/offline state; accessible focus; responsive 1440x900/390x844.
Test: unit/integration/negative + regression existing route; screenshot 2 viewport, light/dark, scope đúng; CI log và SHA.
If blocked: không đoán dữ liệu/công thức/quyền; trả blocker/evidence và phương án để PO/Tech Lead duyệt.
Done: PR review, staging receipt, QA, user acceptance khi cần; không tự push/merge/deploy hoặc bật AI/plugin production.
```

## F. Definition of Ready/Done cho thay đổi UI

Ready = PF/WP/UX/view trace, baseline path, actor/goal, verified scope, route/API contract, UI acceptance, data states, accessibility, negative tests, gate approved. Done = code + actual tests + CI SHA, role/scope matrix, screenshot và evidence staging, review, UAT nếu thay đổi workflow, docs cập nhật, rollback đã chuẩn bị; không đánh Done chỉ vì hình ảnh đẹp. Design v1.0 là **candidate để anh duyệt**; chưa thay DEC-10, chưa cấp quyền mở mọi GATED task. Wave 0 vẫn là nghiên cứu/kiểm toán; chỉ chuyển task khi dependency đạt.
