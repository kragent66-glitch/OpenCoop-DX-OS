# User flows và acceptance theo vai trò

Các journey dưới đây là **giả thuyết thiết kế** từ Master Plan, tài liệu DX-OS và mã nguồn đã kiểm toán. Không phải phỏng vấn hoặc hành vi quan sát ở HTX thật. Dùng để review với key users trước UAT.

## Flow A — Giám đốc điều hành trong 60 giây (UX02, WP08, U08)

Start → chọn đúng tổ chức/role → Action Hub → nhìn top 3 vấn đề theo impact/due → mở hồ sơ → đọc source/as-of/status/owner → giao việc hoặc phê duyệt trong phạm vi quyền → nhận receipt → theo dõi outcome. Lỗi: nguồn cũ/thiếu, scope sai, quyền không đủ, xung đột version; UI không kết luận hay thực thi thay server. **KPI thử nghiệm:** tỷ lệ tìm 3 việc đúng, thời gian, số lần mở nhầm, hiểu leading/lagging và phân biệt approval/execution. Target ≤60s chỉ là đề xuất cần đo.

## Flow B — Core 0-plugin và lựa chọn Quick Win (UX03, UX12, WP02/10, U01)

Start ở tổ chức chưa bật ngành → profile/role → việc, tri thức, Mini → xác minh pain → chọn quy trình ưu tiên → ghi baseline/owner/tiêu chuẩn → review. Không yêu cầu IoT, phiếu cân, dữ liệu chè hoặc tự cài app. FULL bị khóa nếu chưa đủ bằng chứng; no_data không phải 0. Store xem điều kiện, quyết định bật plugin do người có thẩm quyền và contract/QA.

## Flow C — DTI – Supp – HPDI (UX04, WP03, U09)

Mini: chọn mode → trả lời P/D/I (0/10/20/30) → đủ 3 câu → H = 100 − P − D − I → mức theo H (Mini) → xem radar và giải thích → lưu bản tự khai riêng. Full: chọn profile/scope/kỳ/method version → khảo sát 360 → catalog DTI đã duyệt + evidence mapping → tính P/D/I theo DTI đạt/max × Supp × 30 → review reviewer → publish immutable snapshot. Nếu một trục thiếu, method chưa duyệt, invalid input, max=0 hoặc evidence stale: no full publication, không suy H. Mini tự khai không được chuyển thành FULL. Tỷ trọng hiển thị nguyên bản, radar H100/P30/D30/I30, H trên P trái D phải I dưới; reference levels không tự suy thành ngưỡng full. `DEC-03/04` cần duyệt. Chỉ prototype luồng MINI có tính toán; FULL minh họa khóa, không chấm DTI quốc gia.

## Flow D — Cá nhân làm việc (UX06, WP05/06, U07)

Capture note → triage → chuyển task với owner/RACI, priority Must/Should/Could, due, criteria, source → lịch cam kết, check conflict → start → thực hiện → nhập bằng chứng → completion receipt → cập nhật outcome/tri thức. Khi ticket/alert đã tạo task, không tạo trùng. Không xóa lịch sử khi đổi owner hoặc version. Prototype chạy state trong phiên, không calendar integration thật.

## Flow E — CODE–PARA / tri thức (UX07, WP07/22, U02)

Chọn Projects/Areas/Resources/Archives → tìm/tải metadata → mở phiên bản có quyền → áp dụng SOP hoặc lưu tài liệu mới có owner/classification → review và publish Resources → archive theo retention/permission. Upload scan/quarantine → khi sạch mới preview/index RAG. Prototype có browse/search/detail/version metadata, export mẫu; **không** upload/file scan, quản lý version thật hay RAG. Tài liệu hiện hành khác bản cũ, export theo quyền, không đồng nghĩa công khai.

## Flow F — Ticket/CSKH (UX08, WP09/12, U07)

Tiếp nhận từ Zalo/Telegram/Web/nhập tay → canonical customer/source → classify, assign → first response (SLA response) → xử lý, task link → resolution proof → close → CSAT nullable → snapshot/report. Trường hợp quá hạn đưa vào queue; duplicate source/double click idempotent; reopen có lý do và audit. Prototype có tạo/nhận, task link, đóng proof, CSAT; không gửi tin nhắn ngoài hệ thống, không tính SLA production.

## Flow G — Process run & data quality (UX09/10, WP12/16/17, U07/U08)

Event → correlation/run → claim → effect → receipt; lỗi timeout → đọc receipt → retry authorized, reason/version → outcome. Nếu đã thực thi thì dùng receipt, không lặp side effect. Workflow editor chỉ draft, không publish trước contract. Metric → definition/source → DQ issue → owner/recheck evidence → correction snapshot. Prototype có retry mô phỏng sau checkbox xác nhận và DQ review, không thực thi workflow server.

## Flow H — AI có kiểm soát (UX11, WP19/20/21, U10)

Event → context → policy/SOP → risk → reasoning → proposal → HITL (money/food safety và risk policy) → execution → audit/outcome. Proposal detail hiển thị source, đối tượng, giá trị, risk, verdict, reason, version; stale/denied, paused, wrong scope hoặc budget unsafe thì khóa. Con người quyết định đề xuất ≠ AI tự chi tiền. Outcome measured khác approval rate. Autopilot chỉ sau policy và đủ evidence; emergency brake kiểm tra trước action. Prototype thử chấp thuận/từ chối đề xuất, không thực thi; trace luôn ghi chưa thực thi; không có kết nối LLM.

## Flow I — Thu mua và quyết toán (UX02, WP13, U03–U06)

Xã viên xem giá/lịch → nhật ký 3 bước (offline pending nếu mất mạng) → cán bộ xác minh lứa/PHI → bàn cân chọn lứa + kg + giá → guard backend → phiếu/receipt nếu hợp lệ → đối soát sổ cái → kế toán lập kỳ → giám đốc duyệt theo quyền → ghi nhận chi trả có receipt → xã viên xem sổ tiền. Với PHI thiếu: chặn trước ghi phiếu, audit lý do, không tạo bút toán; với chênh lệch: biên bản, không chốt kỳ khi chưa đủ. Prototype bàn cân mô phỏng 2 fixture, kỳ quyết toán chưa chốt, không tạo bút toán thật. Các nghiệp vụ chế biến/lô/QR/bán hàng giữ source route, ngoài redraw chi tiết đợt này. Luồng pilot phải được key user xác nhận G1.

## Flow J — DX-Lab, quyền và vận hành (UX13, WP11/22/23/25, U02/U12/U13)

Key user chọn bài thực hành → DEMO mode tách scope → hướng dẫn SOP có version → thực hiện tác vụ → feedback → reset chỉ sandbox. Admin kiểm tra tenant/role, incident, dependency readiness, backup/recovery/offboarding; không dùng liveness hoặc số app làm sức khỏe. Production cần negative tests cross-tenant/API/signed URL/AI scope, revoke, restore drill và privacy review. Prototype chỉ thể hiện checklist/overlay, không thực hiện các thao tác hệ thống này.

## Kịch bản review với người dùng (chưa chạy)

1. Giám đốc: hãy tìm ba việc cần quyết định mà không được hướng dẫn. Ghi thời gian, diễn giải nguồn và hành động.
2. Kế toán: tìm chênh lệch, giải thích số tiền dự kiến và điều kiện chốt. Ghi lỗi thao tác.
3. Cán bộ: xác định tại sao lứa T02 bị chặn, cần bằng chứng nào.
4. Xã viên: xem số tiền, phân biệt dự kiến/đã trả, ghi nhật ký mất mạng và nhận biết pending.
5. Nhân viên: chuyển ghi chú thành việc, đặt lịch và hoàn thành theo tiêu chuẩn.
6. Quản trị viên: tìm run lỗi, giải thích tại sao phải kiểm tra receipt và không retry mù.
7. Giám đốc tổ chức 0-plugin: xác định công cụ nào có sẵn, chọn quick win mà không bật ngành.
8. Giám đốc/Data lead: phân biệt Mini/Full/Vitality, giải thích tại sao FULL chưa được công bố.

Ghi task success, time, errors, help needed, comprehension, pain evidence; không đưa lời hướng dẫn trong lúc đo, chỉ dùng synthetic data. Duyệt thiết kế không thay UAT. Key users, BA, PO, Tech Lead ký DEC-10 trước triển khai thay đổi lớn.
