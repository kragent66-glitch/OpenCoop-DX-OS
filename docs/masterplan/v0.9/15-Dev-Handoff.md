# Handoff cho đội Dev / AI coding agents

## Mệnh lệnh chung (đề xuất PO phê duyệt)
Đọc README, 00, 02, 03, 06, 09 và dòng task trong workbook trước khi code. Lấy repo hiện tại, ghi SHA và so sánh audit baseline. Không tạo module mới nếu repo đã có capability tương đương. Thực hiện nhiệm vụ READY trước, gửi evidence/decision cho lead; không tự chuyển GATED/EXTERNAL/DEFERRED sang Ready. Không tự push/merge/deploy production, thay policy, cài plugin, bật autopilot, xóa/migrate destructive hoặc dùng dữ liệu người thật nếu chưa có quyền. Không sửa tiền/PHI/bảo mật để demo chạy.

## Mẫu giao task (copy vào GitHub issue/AI prompt)
**Task:** WPxx-yy — [title từ Backlog]; **PF:** [IDs]; **Owner:** [tên]; **Baseline:** [repo/branch/SHA]; **Dependency/gate:** [đã duyệt?]; **Business pain:** [evidence ID]; **Scope/non-scope:** [WP + PRD]; **Current code:** [file:line, behavior]; **Expected:** [AC + test IDs]; **Contract/ADR:** [link]; **Test plan:** [fixture, negative, regression]; **Migration/rollback:** [plan]; **Deliverables:** diff nhỏ, tests, CI log, screenshots nếu UI, source link, blockers. Nếu source đã thay đổi hoặc yêu cầu mâu thuẫn, dừng phần thay đổi, báo evidence, đề xuất phương án; không tự đoán. Báo cáo: what changed, why, test results actual vs planned, remaining risk, ready for review.

## Definition of Done / kiểm soát chất lượng
Không dùng `Done` khi mới có UI, mới có test viết hoặc AI nói đã hoàn thành. Ghi PR/SHA, test thực chạy và evidence, peer review, QA, user acceptance khi cần, release flag, docs, rollback. Đảm bảo 76 PF truy vết không bị mất; nhiều PF có thể cùng WP/task; mục DEFERRED có trigger mở lại. Nghiên cứu trực tiếp và UAT do đội có tiếp cận người dùng thực hiện. Không công bố HPDI, Vitality hoặc ROI giả là dữ liệu thật.

## Việc anh cần giao trong buổi kickoff
Chọn PO chịu trách nhiệm cuối cùng, Tech Lead canonical branch, BA/key users, Security/DevOps, Data/AI lead, QA. Cho phép 12 task READY ở Wave 0, yêu cầu mỗi đầu ra có link evidence; chưa giao tất cả 83 task code song song. Chốt các quyết định trong sheet Decisions trước khi chuyển gate. Không có deadline giả định: estimate/capacity do đội xác nhận sau characterization.
