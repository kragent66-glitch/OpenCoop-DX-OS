# OpenCoop DX-OS | Implementation Package v0.9

**Bản bàn giao có điều kiện | 03/12/2026**

Bắt đầu với `00-Executive-Summary.md`, sau đó `10-Delivery-Register.xlsx` (sheet Start, Backlog, PF Trace, QA). `15-Dev-Handoff.md` dùng cho kickoff và giao việc. Đọc 06 trước mọi sửa đổi HPDI/DTI, 09 trước sửa API/DB/AI. `reference/Product-Master-Plan-v0.1.md` là nguồn audit trước; toàn bộ file hiện tại kế thừa SHA được ghim, chưa xác nhận HEAD mới. 82 trang gốc được lập danh mục, không đóng gói lại 82 file của tác giả.

**Không phải tất cả nhiệm vụ đã Ready.** READY chỉ research/spike/prep có phạm vi an toàn; REVIEW cần phê duyệt; GATED cần dependency/ADR; EXTERNAL cần người dùng/staging/owner; DEFERRED chỉ mở khi có evidence. Tất cả execution status ban đầu là Not started, test status Not run. 76 PF không phải 76 lỗi đã chứng minh hay 76 tính năng mới.

## Cấu trúc
- 00: executive; 01: knowledge base & nguồn 82 trang; 02: As-Is và 41 nguyên lý; 03: gap register 76 PF; 04: nghiên cứu trực tiếp; 05: To-Be; 06: HPDI/DTI/Vitality.
- 07-Functional-Requirements/: đặc tả 25 WP (scope, non-scope, dependencies, tasks, acceptance); 08: UI/UX; 09: kỹ thuật/API/DB; 10: workbook tích hợp; 11: QA/UAT; 12: roadmap; 13: ROI; 14: truy vết & quyết định; 15: handoff; reference: audit cũ và oracle kiểm thử.

## Cách sử dụng workbook
Filter `Backlog` theo Readiness=READY. Điền Owner cụ thể, Estimate, Sprint, Execution, PR/evidence, Blocker (cột xanh). Không tự đánh Done. Sheet `PF Trace` lưu 76 ID và liên kết task/test; `Work Packages` lưu scope/gate; `QA` lưu test plan, actual/status/evidence; `Gates` và `Decisions` chốt release; `Evidence` là 41 nguyên lý có link code và trạng thái; `DX Sources` danh mục nguyên bản. Một workbook thay cho ba file XLSX để tránh divergence. Có thể import `backlog-import.csv` vào tracker sau khi review mapping cột; không tự tạo GitHub issue.

## Giới hạn
Bản này không thực hiện UAT runtime, phỏng vấn trực tiếp, CI mới, merge/commit, patch, migration hoặc production test. DTI catalog/weights/TOPSIS/industry max chưa được phê duyệt; official mode gated. Role owners là đề xuất; không gán người thật, ngày Sprint hay capacity. Thiết kế API/schema và ngưỡng KPI là đề xuất cần Tech Lead/PO/owner duyệt. Những phát hiện C đã có evidence ở baseline, P một phần, U chưa đủ; không suy diễn U là chắc chắn thiếu. QA chưa chạy trừ oracle tham chiếu riêng, không phải app test.
