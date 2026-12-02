# Design System & Component Specification

## Kế thừa Workspace v4

Nguồn chính: `apps/web/src/styles/globals.css`, `WorkspaceShell.module.css`, `WorkspaceApps.module.css`, `workspace-app-catalog.ts`, `workspace-prefs.ts`, `LockScreen.tsx` ở SHA f74cd38935c9. Không tạo một design system thay thế; dùng token aliases hiện có và CSS modules hiện hành. Prototype standalone sử dụng CSS variables tương đương và hình nền SVG terrain được dựng lại theo hình học/palette nguồn, không phải ảnh chụp OS đang chạy. Font ưu tiên Be Vietnam Pro như nguồn; fallback Inter/Noto Sans/system trong HTML offline, không nhúng font. Logo lá đơn giản là mẫu icon, không thay nhận diện chính thức.

## Token màu (source chính + adaptation prototype)

| Token | Graphite light | Graphite dark | Emerald light | Emerald dark (source) |
|---|---|---|---|---|
| Page / background | #F3F5F8 | #0E1522 | #F5F7F3 | #0B1712 |
| Foreground | #253147 | #E6EDF7 | #19231E | #E3ECE6 |
| Card | #FFFFFF | #121B2A | #FFFFFF | #112219 |
| Primary | #4D648B | #AAC0F2 | #176C4B | #4CC38A |
| On primary | #FFFFFF | #0B1320 | #FFFFFF | #04140C |
| Secondary | #EAF0F8 | #1C2A40 | #E7F0EA | #173328 |
| Muted text | #526075 | #ACBBD1 | #5D6A63 | #9FB4A8 |
| Border | #DFE4ED | #2F3E55 | #DDE6E0 | #2A4034 |

Graphite và Emerald light lấy từ token source; Graphite dark lấy từ source. Emerald dark lấy đúng từ khối `:root[data-theme="dark"]` trong `apps/web/src/styles/globals.css` (SHA f74cd389; primary `#4cc38a` trùng DESIGN.md dòng Emerald). Lưu ý source đặt các giá trị này là dark mặc định của `:root`, còn selector `data-palette="emerald"` chưa tồn tại riêng; khi tích hợp cần xác nhận lại với source hiện hành. Badge semantic: success `#147A3A` / `#DCFCE7`; warning `#854D0E` / `#FEF3C7`; danger `#B91C1C` / `#FEE2E2`; info `#1D4ED8` / `#DBEAFE` (light). Dark badge dùng foreground sáng trên nền tương phản. Không dùng màu làm tín hiệu duy nhất, luôn có label và/hoặc icon. HPDI series H/P/D/I chỉ để phân biệt trục, không đồng nghĩa mức tốt/xấu. Danger dành cho chặn/rủi ro thật, không để trang trí.

## Typography, spacing, shell

| Thành phần | Đặc tả |
|---|---|
| Font | Be Vietnam Pro trong source; body 14–16 px, mobile/xã viên ưu tiên 16–17 px; nhãn phụ ≥12 px nếu có thể, tránh text thiết yếu quá nhỏ |
| Heading | 24–30 px, weight 600–700; card title 14–16 px; số KPI 24–30 px tabular numbers |
| Spacing | 4/8/12/16/24/32 px; page padding desktop 24–28; mobile 14–16; gap 12–16; chia vùng theo hierarchy |
| Radius | 8–10 px input/button, 12–16 card, 16 system bar, 20 window/dialog/Dock; border 1 px |
| System bar | Source height 52 px, top 14, left/right 16; glass + blur, tenant/role, search, notify, control; không xuống dòng ở desktop target |
| Window | Bar 46 px; drag title, close/min/max, focus; scroll content độc lập; responsive theo window container; mobile fullscreen |
| Dock | 48 px icon desktop; active/running dot; mobile bottom nav 4 hành động, touch 44–48 px, label rõ |
| Motion | 150–200 ms; giảm motion theo prefers-reduced-motion; tránh chuyển động gây cản trở đọc |
| Layout | 1440×900 & 390×844; top information priority, desktop có thể cuộn trong window; không ép mọi card nằm một viewport |

## Component contract

| Component logic | Props / dữ liệu tối thiểu | Hành vi và state |
|---|---|---|
| `SystemBar` | tenantLabel, roles, activeRole, capability flags, assessmentStatus, notificationCount | Không suy quyền từ UI; role/tenant change reset context, focus; no plugin không hiện ngành |
| `DockLauncher` | app manifest, visible routes, permission, pinned/running state | Launch theo manifest; focus existing; minimize/restore; search keyboard; route guard |
| `ActionQueueItem` | id, title, severity, reason, impact, owner, dueAt, sourceRef, actionRef, state | Click chi tiết có quyền; label trạng thái; đọc không đồng nghĩa giải quyết; overdue có source |
| `MetricCard` | metricId, version, title, raw value/null, unit, period, asOf, status, sourceRef, quality, leading/lagging | Nullable không chuyển 0; state chip, drill-down; currency VND và đơn vị khối lượng đúng precision |
| `HPDIRadar` | method, scope, version, H/P/D/I shares, evidence coverage, status | H max100; P/D/I max30; H trên, P trái, D phải, I dưới; value thật hiển thị cạnh; chỉ vẽ khi đủ input; MINI label; không kéo slider đổi result thật |
| `VitalityPillar` | KPI definitions, observations, scope, status, owner, asOf | Không default điểm tốt, không bonus app, không tính tổng nếu policy/coverage chưa đủ |
| `TaskRow` / `TaskDetail` | sourceRef, RACI, priority, due, criteria, state, version, receipt/evidence | Transition guarded; tạo/convert dedupe; completion proof, conflict reload |
| `EvidenceRow` | sourceType/ref, observedAt, scope, status, reviewer, classification | Missing/error/NA/stale/verified khác nhau; không lộ raw PII; review theo quyền |
| `FileCard` | storage ref, owner, PARA zone, classification, version, effectiveAt, scan/status, permissions | Preview/download có signed URL theo quyền; scan/quarantine; archive giữ version |
| `TicketRow` / `TicketDetail` | conversation/sourceRef, owner, status, timestamps, SLA policy, CSAT nullable, closureProof | Assign/transition idempotency; close guard; response vs resolution SLA; reopen history |
| `RunTrace` | eventId, runId, correlationId, action, attempt, status, error, receipt | Retry only authorized, check receipt, pending/failed distinct; editor draft not publish |
| `AIProposalCard` / `DecisionDialog` | proposalId, policy digest/verdict, risk, value, source/evidence, approver, version, execution status, outcome, cost | HITL for money/food safety; stale/denied/budget fail locked; reason confirm; approval ≠ execution |
| `PageState` | state enum, cause, messageVi, correlationId, recovery action | Loading, no_data, not_applicable, disabled, permission, stale, error, offline, pending, conflict, success; don't expose secrets |

## Interaction states & accessibility

| State | Visual / copy | Action / guard |
|---|---|---|
| Loading | Skeleton + status "Đang tải" | Không bấm command dựa vào dữ liệu chưa tải |
| Empty / no_data | Giải thích chưa có hồ sơ | CTA tạo/thu thập nếu có quyền; không default 0 |
| Not applicable | Không áp dụng theo profile/rule | Nêu lý do; không tính vào mẫu số tùy tiện |
| Stale | As of + nhãn cũ | Refresh / đối soát; block sensitive decision nếu rule yêu cầu |
| Error | Mã lỗi, hướng khôi phục | Retry idempotent nếu đủ điều kiện, không lộ stack trace |
| Permission / disabled | Thiếu quyền / chưa bật plugin | Không leak record; liên hệ owner, no bypass |
| Offline / pending | Chờ đồng bộ + local record state | Không báo thành công/đã duyệt trước server receipt |
| Conflict | Phiên bản đã thay đổi | Reload và review, không ghi đè tự động |
| Success | Receipt / timestamp / reference | Chỉ khi server xác nhận; demo ghi rõ mô phỏng |

- Contrast AA 4.5:1 cho chữ thường, 3:1 cho large text/UI boundary phù hợp; review màu thực trên từng nền. Prototype kiểm tra các cặp màu chủ yếu, không tuyên bố chứng nhận WCAG toàn bộ.
- Keyboard tab order, visible focus, modal focus trap và Esc, form label, error/status announced. Touch target ưu tiên 44–48 px. Chữ tiếng Việt rõ ràng, không dùng viết tắt kỹ thuật thay hướng dẫn hành động; giải thích DTI/HPDI/Supp và SLA lần đầu.
- Table: giữ tiêu đề, unit, sort/filter, scroll bên trong khi cần trên mobile, không tạo overflow toàn màn hình. Không mất dữ liệu khi responsive; thiết kế detail theo thứ tự đọc.
- Không dùng local demo state để thay đổi quyền, đánh giá FULL, giao dịch tiền, PHI, plugin installation hoặc AI execution thật.
