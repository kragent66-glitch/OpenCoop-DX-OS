# Kiến trúc sản phẩm mục tiêu — giữ lõi, kết nối năng lực

**Tính chất:** kiến trúc logic đề xuất, không phải topology đang chạy hay phê duyệt xây mới. Tất cả ADR được review tại G0–G2.

```mermaid
flowchart TD
  A[Chiến lược kinh doanh và pain evidence] --> B[DX Journey: DTI / Supp / HPDI]
  B --> C[Workspace Action Hub theo vai trò]
  C --> H[H: Identity, work, tri thức, giao tiếp]
  C --> P[P: Luồng việc, rào chắn, event, approvals]
  H --> P
  P --> D[D: Master data, metrics, quality, lineage]
  D --> I[I: RAG, phân tích, agentic có kiểm soát]
  I --> P
  D --> C
  C --> V[Vitality / DSS / ROI: outcome]
  V --> A
  P --> X[Plugin ngang và ngành dọc qua contract]
  X --> D
```

## Ranh giới và ownership
| Năng lực | Core sở hữu | Plugin / tích hợp sở hữu |
|---|---|---|
| Định danh và phạm vi | tenant, membership, RBAC, audit, role switch | permission scope bổ sung theo manifest |
| Công việc | task identity, actor, source ref, status, deadlines, evidence | quy tắc hoàn thành nghiệp vụ, nguồn phát sinh |
| Assessment | catalog, version, assessment, evidence, snapshot, mapping DTI→HPDI | adapter evidence có scope, không tự thay rubric |
| Dữ liệu | canonical ID contract, metric definition, provenance, permission | bảng domain, validation và query adapter |
| Workflow | outbox contract, idempotency, policy, run visibility | action/domain logic, bất biến ACID |
| AI | agent identity/scopes/policy/budget/audit | tool/action có contract và rule xác định |
| UI | shell, navigation, role home, accessibility, design tokens | route/function chuyên ngành, action card contract |
| Tuân thủ | access, export contract, audit, retention đã duyệt | dịch vụ kế toán/thuế/pháp lý chuyên biệt theo nhu cầu |

## Luồng giá trị pilot tham chiếu (chưa xác nhận với HTX)
- Trigger: hộ đủ điều kiện giao chè; cán bộ xác minh lứa và PHI. H: chủ thể/owner; P: check cứng backend; D: lứa, chứng cứ, lý do từ chối; I: nhắc nhật ký (không duyệt PHI tự động).
- Nhận và cân: tạo phiếu ID duy nhất; kế toán/điều phối kiểm tra khối lượng, đơn giá, hao hụt; validate source và kỳ. Sổ cái phản ánh giao dịch hợp lệ; không dùng LLM tính tiền.
- Đối soát và quyết toán: ledger, vật tư ứng, phiếu cân; snapshot kỳ; giám đốc duyệt, chống chi trùng. Xã viên xem số tiền/hồ sơ theo quyền. AI chỉ đối chiếu và cảnh báo; human duyệt tiền.
- Mẻ/lô/QR và bán hàng giữ bất biến hiện có; chỉ đưa vào quick win nếu discovery chọn. Nếu CSKH có pain lớn hơn, chọn luồng conversation → ticket → task → evidence → feedback.

## 0-plugin và định cỡ
Tenant không bật ngành: org profile, role home, task, tri thức, assessment, thông báo và các ứng dụng đã được bật theo quyền. Không hiển thị dữ liệu chè, không buộc dùng IoT, không lấy số app làm sức khỏe. Mọi capability có trạng thái available/disabled/not applicable/no data/error. Plugin chỉ đóng góp card có source, scope và next action.

## Nguyên tắc chọn giải pháp
Reuse → integrate → extend → build mới. Tách giao diện dữ liệu/command khỏi implementation; ưu tiên giao dịch nguyên tử nơi rule nghiệp vụ đòi hỏi; không thay engine/schema không cần thiết. Các công cụ ví dụ trong sách là tham chiếu, không phải danh sách mua sắm. Giữ khả năng export/upgrade/rollback. Khi khác phương pháp luận, ghi ADR lý do và minh chứng.
