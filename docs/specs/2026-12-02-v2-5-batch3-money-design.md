<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v2.5 Đợt 3 — Đề xuất AI có tiền: kế toán duyệt, sổ vay và sổ cái

- **Trạng thái:** Thiết kế, 2026-12-02. Chủ dự án giao em tự chốt ("continue" sau hai câu hỏi, như Đợt 2 "làm đúng spec"). Các lựa chọn dưới đây là của em; anh xem lại khi rà soát.
- **Spec cha:** `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md`, mục Đợt 3.

## 1. Mục đích

Kế toán HTX có một hộp đề xuất của riêng mình cho các việc dính tới tiền. AI soạn sẵn; kế toán (hoặc trưởng HTX) xem từng việc và duyệt hay từ chối. Đợt này làm hai việc mà spec cha nêu tên:

- **Rủi ro khoản vay** (`coop-finance`): khoản vay quá hạn hoặc sắp tới hạn mà còn nợ. AI đề xuất **tạm dừng giao vật tư trả chậm** cho hộ đó tới khi trả.
- **Soạn quyết toán vụ** (`coop-ledger`): thành viên đã có bút toán trong vụ nhưng chưa có bảng quyết toán. AI đề xuất **tạo bản nháp quyết toán** từ chính sổ cái.

## 2. Bất biến (giữ nguyên, không có ngoại lệ)

- Mọi hành động `money: true` được duyệt **từng việc một** bởi người. Không tự chạy (autopilot loại trừ), không duyệt gộp, không nằm trong "duyệt cả chiến dịch".
- Hành động chạy lại toàn bộ kiểm tra của app lúc thực thi. App **không tin số tiền trong payload**: nó tính lại từ dữ liệu của chính nó.
- Người tạo bản nháp không tự duyệt. Luật tự duyệt hiện có vẫn áp dụng.
- `accountant` **chỉ** duyệt được hành động có `money: true`. Một app khai `accountant` trong `approver_roles` của hành động không có tiền sẽ bị từ chối khi cài (`./dxos validate`).

## 3. Phạm vi

### 3.1 Lõi: kế toán là người duyệt
- `ApproverRole` thêm `accountant`. Enum `agentRole` trong `manifest.schema.json` thêm `accountant` (cả bản sao trong SDK). Thêm luật kiểm khi cài: `accountant` trong `approver_roles` thì bắt buộc `money: true`.
- Ba route đề xuất (`GET /api/agent/proposals`, `POST .../[id]/decision`, `POST .../batch-decision`) nhận thêm vai `accountant`. Kế toán chỉ **thấy và quyết** đề xuất của các hành động có tên mình trong `approver_roles`. Duyệt gộp vẫn loại các hành động có tiền.
- Telegram: không đổi. Kế toán chỉ dùng web (như hiện nay).
- Trang `/accountant/ai`, mục menu "Đề xuất AI" của kế toán, dùng lại hộp đề xuất (`ProposalInbox`) đã có, lọc theo vai.

### 3.2 `coop-finance` 0.2.0
- `agent.suggestions: /agent/suggestions`: các hợp đồng vay còn nợ (giao vật tư đã xác nhận trừ phần đã trả > 0) mà đã quá hạn hoặc tới hạn trong 14 ngày, chưa tạm dừng. Tối đa 10, quá hạn lâu nhất trước.
- Hành động `loan.hold` ("Tạm dừng giao vật tư trả chậm"), `money: true`, rủi ro `medium`, `approver_roles: [accountant, manager]`, payload `{contract_id}`. Lúc chạy app kiểm lại điều kiện; đúng thì đặt `held_at`, `held_by`. Khi hợp đồng đang tạm dừng, giao vật tư mới cho hợp đồng đó bị từ chối. Kế toán hoặc trưởng HTX bỏ tạm dừng bằng tay trên trang của app.
- Migration `002`: cột `held_at`, `held_by` của `loan_contracts`.

### 3.3 `coop-ledger` 0.2.0
- `agent.suggestions: /agent/suggestions`: cặp (thành viên, vụ) có bút toán nội bộ nhưng chưa có bảng quyết toán. Tối đa 10.
- Hành động `settlement.draft` ("Soạn bản nháp quyết toán vụ"), `money: true`, rủi ro `medium`, `approver_roles: [accountant, manager]`, payload `{household_id, season_code}`. Lúc chạy app tính tiền bán, nợ gốc, lãi, phí từ bút toán của chính nó rồi tạo bảng `DRAFT`. Ràng buộc `UNIQUE(htx_code, household_id, season_code)` giữ cho việc này chạy một lần. Phát hành vẫn là bước tay như cũ.

### 3.4 `dragon-fruit`: việc còn tồn của PR #184
- Sự kiện huỷ phiếu dùng chủ thể riêng `ticket:<id>:void`, để bên nhận dùng `subject` làm khoá chống trùng không bỏ mất nó. README sửa theo.
- `requires.core` nâng lên `>=1.38.0`.
- README nói rõ: sự kiện không mang số tiền và chưa có route đọc, nên chưa có bên nhận nào ghi sổ tự động.

## 4. Lệch khỏi spec cha (cần chủ dự án biết)

Spec cha muốn nối sự kiện phiếu cân, lô thu và tạm ứng điện từ `core.outbox` vào hai app sổ. Đợt này **chưa nối**, vì:
- Lõi cố ý không cho một plugin nghe sự kiện của plugin khác (`docs/miniapps.md`, "plugin phát nhưng không đăng ký"). Worker chỉ nghe được chủ đề của chính app.
- Sự kiện của `dragon-fruit` không có số tiền, và chưa có route nào để hỏi lại.
- `dragon-fruit` không phát sự kiện "lô thu".

Làm đúng việc này cần một thay đổi kiến trúc của lõi: đăng ký chéo giữa các app có sự đồng ý của HTX, cộng với một route đọc số tiền. Em đề xuất tách thành Đợt 3b, có thiết kế riêng để anh duyệt. Đợt 3 vẫn giao giá trị chính: AI soạn việc có tiền từ dữ liệu sẵn có trong sổ, và kế toán duyệt từng việc.

## 5. Phát hành
- Lõi 1.44.0. Hai app lên 0.2.0 với `requires.core: ">=1.44.0"` (cần enum mới). `dragon-fruit` lên bản vá.
- Tài liệu: `docs/miniapps.md` (vai `accountant` trong `approver_roles`), `docs/rules-and-limits.md`, `docs/api-contract.md`, README của ba app, CHANGELOG có ghi chú nâng cấp.

## 6. Kiểm thử
- Web: kế toán thấy và quyết được hành động có tên mình, không thấy hành động khác; không duyệt gộp được việc có tiền; trưởng HTX vẫn như cũ; luật cài từ chối `accountant` trên hành động không có tiền.
- Go: gợi ý đúng điều kiện và giới hạn 10; hành động kiểm lại điều kiện lúc chạy, bỏ qua số tiền trong payload, chạy hai lần chỉ có một kết quả; giao vật tư bị từ chối khi hợp đồng đang tạm dừng.
- Smoke: cài hai app 0.2.0 trong job mini-app; một đề xuất `settlement.draft` đi từ gợi ý tới bảng `DRAFT` khi kế toán duyệt.

## 7. Phương án đã cân nhắc
1. **Gợi ý định kỳ từ dữ liệu của chính app** (chọn). Dùng lại cơ chế `suggestions` đã chạy với `tea-shop`, không đổi kiến trúc lõi, làm xong trong hạn.
2. Nghe sự kiện chéo giữa các plugin. Đúng ý spec cha hơn, nhưng mở một đường dữ liệu giữa các plugin mà lõi đang cố ý chặn, và vẫn thiếu số tiền. Để Đợt 3b.
3. Đi qua n8n như Đợt 2. n8n không giữ bí mật và chỉ gọi được các thao tác cố định của lõi; ghi sổ tiền qua đó sẽ cần thêm thao tác lõi chuyên cho tiền, tức là phương án 2 đi đường vòng.
