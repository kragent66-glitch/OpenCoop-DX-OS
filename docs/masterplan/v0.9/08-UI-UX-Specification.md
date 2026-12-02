# UI/UX & kiến trúc thông tin — giữ Workspace v4, hoàn thiện chiều sâu

## Design decisions
Giữ system bar, dock, launcher, spotlight, cửa sổ và visual language hiện có (Graphite/Emerald, sáng/tối). Không lấy giao diện Google Keep/Tasks/Calendar trong sách làm pixel reference bắt buộc. Desktop OS là cách tổ chức tương tác, không phải bản chất DX-OS. Mobile 390×844 tập trung công việc, không ép kéo cửa sổ. Desktop 1440×900; kiểm tra responsive, keyboard, focus, contrast, nhãn tiếng Việt. Mọi thay đổi UI phải có route/component inventory trên SHA tích hợp; prototype giả được gắn DEMO.

## Kiến trúc home theo vai trò (thiết kế logic; cần key user review)
| Vai trò | Trên màn hình đầu tiên | Action ưu tiên | Chi tiết/drill-down |
|---|---|---|---|
| Giám đốc | Rủi ro và việc cần quyết định; tiền/hàng; leading/lagging; HPDI/Vitality tách biệt | Mở 3 việc ưu tiên, giao việc/duyệt theo quyền | Evidence, nguyên nhân, tác động, owner, deadline, source và last updated |
| Kế toán | Phải trả/phải thu theo kỳ, đối soát, giao dịch bất thường | Xem phiếu lệch, lập/chốt kỳ theo quyền | Sổ cái, ID phiếu, số tiền, reason, approval audit |
| Cán bộ | Nhật ký, PHI/lịch hái, công việc hiện trường | Xử lý cảnh báo, xác minh và ghi bằng chứng | Lứa/thửa, status, checklist, offline sync |
| Xã viên | Giá, lịch, tiền của tôi, nhật ký, hỗ trợ | Xem tiền, gửi nhật ký, báo vấn đề | Mobile-first; font dễ đọc, tối thiểu thao tác, rõ sync/receipt |
| Nhân viên | Hôm nay, inbox, task, calendar, tri thức | Capture → triage → làm việc → kết quả | MoSCoW, waiting, source refs, SOP version |
| Admin | Tenant, quyền, plugin, sự cố, dữ liệu, AI | Xử lý incident/revoke/health | Log, policy, run, scope và budget |

## Các màn hình/luồng thay đổi
| ID | Màn hình / hành vi | Quyết định | Dữ liệu và trạng thái |
|---|---|---|---|
| UX01 | Workspace shell và role switch | KEEP + INTEGRATE | active role/tenant; fallback route; permission; không sample state ở prod |
| UX02 | Action Hub / Manager Dashboard | IMPROVE | action queue trước báo cáo; card KPI asOf, source, status, next action; leading/lagging |
| UX03 | 0-plugin core | IMPROVE | no tea route; profile, tasks, docs, assessment, store disabled/empty rõ |
| UX04 | HPDI Assessment | ADD trong Core | Mini vs Full, question/evidence review, version, confidence/coverage, radar raw shares |
| UX05 | Vitality | FIX | mỗi pillar KPI evidence; no_data/stale/error; không composite vô căn cứ |
| UX06 | My Work / task detail | INTEGRATE | RACI, due, criteria, source, status, action guard, notes/priority/calendar |
| UX07 | Knowledge / PARA | IMPROVE | Projects/Areas, Resources current version, Archives, permissions, export |
| UX08 | Request / Ticket | INTEGRATE | conversation source, assignment, status, response & resolution SLA, closure proof, CSAT |
| UX09 | Workflow runs | IMPROVE | trace run, retry theo quyền; editor draft-only nếu chưa publish contract |
| UX10 | Metrics / data issue | IMPROVE | version, freshness, coverage, record refs, owner và quarantine |
| UX11 | AI Command Center | IMPROVE | HITL vs auto; policy result, evidence, agent profile, result/failed/stale, cost, stop |
| UX12 | DX Journey | ADD có điều kiện | pain, quick win, owner, baseline, outcome, next review; không tự bật app |
| UX13 | Sandbox & playbook | IMPROVE | DEMO indicator; synthetic data; version SOP; reset chỉ sandbox |

## Mẫu layout manager (không phải ảnh thiết kế pixel-perfect)
```
System bar: Organization | role | HPDI status | search | alerts | account
------------------------------------------------------------------
Việc cần can thiệp hôm nay (top 3) | Chờ quyết định / phê duyệt
Tiền, hàng, khách hàng và con người | Leading vs lagging
Nguồn dữ liệu / cập nhật / chất lượng | HPDI và Vitality riêng
Mục tiêu / Quick Win / review tiếp theo | Ứng dụng đã bật
Dock / launcher / search theo quyền
```

## Interaction states bắt buộc
Loading skeleton có nhãn; empty có hành động phù hợp (chưa có data không phải 0); stale và error khác nhau; permission/disabled/no plugin; network offline/pending sync; conflict version có hướng reload/review; success có receipt/ref sau server xác nhận. Cảnh báo không chỉ bằng màu; số tiền VND có kỳ, nguồn và đơn vị. Nút duyệt hiện đối tượng, giá trị, lý do, policy và xác nhận; không dùng dữ liệu giả để cập nhật status thật. Trợ lý AI không tự kết luận/phê duyệt khi evidence thiếu.

## Nghiệm thu UX
Key user chạy task không gợi ý trên 1440×900 và 390×844; đo task success, time, errors, rework, comprehension. Mục tiêu manager nhận diện 3 việc trong ≤60 giây là target thử nghiệm, điều chỉnh sau baseline. Contrast AA tham chiếu 4.5:1 chữ thường, focus/keyboard, không tràn ngang mobile; form labels và thông báo accessible. QA U01–U13 và per-PF tests. Không tuyên bố đã kiểm thử với người dùng.
