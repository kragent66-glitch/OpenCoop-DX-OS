# Lộ trình theo cổng nghiệm thu — không ấn định Sprint khi chưa có capacity

| Cổng | Mục tiêu | Exit gate | Chủ trì |
|---|---|---|---|
| G0 | Baseline, security audit, staging/test prep, discovery prep | Canonical SHA/ADR, CI candidate, synthetic staging, owner; research consent và QA runbook | Tech Lead/DevOps/PO |
| G1 | Discovery, size & chọn 1 Quick Win | Pain evidence, process map, key users, baseline trước thay đổi, sponsor signoff | PO/BA |
| G2 | Trust: assessment, metrics, data quality, security, recovery | HPDI oracle + rubric approval hoặc Mini-only; Vitality no fake score; DQ/metric contract; negative/restore evidence | Data/BE/Security |
| G3 | Operational Workspace & pilot flow | 5 RÕ, task, role home, flow/guard, tri thức, event, AI risk controls; UAT candidate | BE/FE/UX/QA |
| G4 | Pilot/value | UAT on approved staging; production pilot có phép; đủ kỳ/mẫu, outcome + cost; go/no-go | PO/Key Users/QA |
| G5 | Controlled autonomy & expansion | Value verified, AI eval/policy/data gates, capacity & TCO; expansion decision | PO/AI/Architect |

Security, privacy, QA, user research và đo baseline khởi động từ G0; không chờ tới G4. G2/G3 theo dependencies ở Backlog; không ép làm hết 25 WP trước pilot. G5 chỉ mở nếu evidence phù hợp. Các WP có dải gate có thể chuẩn bị trước, phát hành sau exit gate. P0 là severity/prioritization, không tự động đồng nghĩa Ready.

## Wave 0 có thể giao ngay (không chờ toàn bộ)
12 task READY trong workbook: WP01-01 diff; WP02-01 interview prep; WP03-01 characterization; WP04-01 vitality characterization; WP11-01 staging runbook; WP12-01 workflow audit; WP16-01 metric inventory; WP19-01 AI security audit; WP22-01 threat model; WP23-01 recovery plan; WP24-01 baseline framework; WP25-01 5S/load/TCO plan. Chỉ cấp quyền read/test cô lập; không tự merge, deploy, sửa policy, xóa data, bật autopilot. Bàn giao đầu ra để PO/Tech Lead triage và chốt gói tiếp theo.

## Quản trị thực thi
Một task một owner (tên điền sau), estimate do Dev tự sizing sau spike, sprint do Tech Lead chốt theo dependency và capacity. Tối đa WIP do đội thống nhất; P0 security/data/finance ưu tiên. Mỗi PR có PF/WP/task/test ID, source SHA, before/after evidence, migration/rollback, reviewer. Báo cáo tuần: done có evidence, blocked reason, next gate, risks, decision needed. Mọi phát hiện mới tạo PF mới hoặc change record, không xóa 76 ID lịch sử. Rebaseline khi HEAD thay đổi; không sửa task cũ thành Done để phù hợp code.
