# OpenCoop DX-OS — Product Master Plan v0.9

**03/12/2026 | Product Consolidation | Bản bàn giao có điều kiện (không phải v1.0 đã nghiệm thu)**

## Quyết định chiến lược đề xuất
Giữ Open-Core, plugin protocol, Desktop Workspace, nghiệp vụ chè và AI guardrails. Chuyển từ mở rộng chiều rộng sang hoàn thiện chiều sâu. Không tạo thêm ngành dọc/agent/stack khi chưa có nỗi đau và giá trị được kiểm chứng. Tổ chức có 0 plugin vẫn phải có năng lực Core trung tính và trải nghiệm đánh giá chuyển đổi số. HTX chè là ứng viên pilot do độ sâu mã nguồn; lựa chọn cuối cùng phụ thuộc discovery. Một luồng ưu tiên có thể là thu mua → quyết toán; mở đến mẻ/lô/bán hàng khi bằng chứng đòi hỏi.

## 5 bài toán trung tâm
1. Đồng bộ release Core/UI; tách prototype/demo khỏi production, đưa CI và staging vào cổng phát hành.
2. Khôi phục độ tin cậy của DTI–Supp–HPDI, Vitality, SSOT và chỉ số; không dùng điểm cao thiếu chứng cứ để điều hành.
3. Tổ chức Workspace theo việc của từng người; gắn 5 RÕ, tri thức, trách nhiệm, luồng nghiệp vụ và bằng chứng.
4. Khép kín quy trình hàng–tiền, kiểm soát AI, quyền truy cập, dữ liệu và phục hồi. Không đập đi xây lại.
5. Đo nỗi đau và giá trị trước/sau pilot, thay vì KPI số tính năng. Mở rộng sau quyết định go/no-go.

## Phạm vi bàn giao
- 76 mã PF gốc được bảo toàn; 25 gói công việc, 83 nhiệm vụ; mỗi PF có liên kết nguyên lý, hiện trạng, hành động, nghiệm thu và test.
- 12 nhiệm vụ READY là các việc khảo sát/thiết kế sơ bộ/kiểm thử tái hiện có thể khởi động, không phải 12 tính năng đã được phép release. 3 REVIEW, 55 GATED, 9 EXTERNAL, 4 DEFERRED. Không có ticket nào tự động được coi là Done.
- Kết quả thực địa/UAT chưa có. Các gói có yếu tố nghiệp vụ, API, database, security, scoring cần PO/Tech Lead/owner phê duyệt. Không tự chuyển một giả thuyết thành yêu cầu code.
- Workbook `10-Delivery-Register.xlsx` là nguồn quản lý duy nhất cho PF, Work Packages, Backlog, QA, Gates, Decisions, Sources và theo dõi thực thi. Tài liệu Markdown là đặc tả và căn cứ; không duy trì ba backlog trùng nhau.

## North Star đề xuất
Tỷ lệ hồ sơ luồng trọng yếu hoàn thành đúng chuẩn, đủ bằng chứng và không phải làm lại ngoài hệ thống trên tổng hồ sơ phát sinh đã đối soát. Dữ liệu không đủ mẫu = chưa đánh giá. Không dùng số app, số tài khoản, số lần duyệt AI thay cho outcome.

## Phê duyệt cần có
Chủ dự án/PO chốt scope và pilot; Tech Lead chốt canonical SHA, ADR và ước lượng; Security/đại diện pháp lý chốt policy; Data Lead + người phụ trách phương pháp luận chốt DTI; key users xác nhận UAT và baseline. Không có tên cá nhân, deadline hoặc capacity giả định. V1.0 chỉ sau các quyết định và UAT/ROI thực tế.
