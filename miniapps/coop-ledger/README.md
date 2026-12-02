<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `coop-ledger`: sổ cái, quyết toán vụ và phân phối thu nhập, viết bằng Go

Plugin bổ trợ ngang (spec `docs/specs/2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md`, mục 3.3, PR 6, quy trình Q8 và Q9): mọi HTX cài được, không khai `pack`. Cùng khuôn với `coop-finance`.

```
miniapps/coop-ledger/
├── app.yaml, Dockerfile, main.go, server.go, core.go, money.go
├── store.go       # giao diện Store và bản pgx
├── ledger.go      # thực lĩnh, phần đem chia, chia theo mức sử dụng (hàm thuần)
├── pages.go       # các trang
├── templates/*.html
├── agent.go       # gợi ý và hành động soạn nháp quyết toán cho trợ lý AI
├── migrations/001_init.sql, 002_posting_season.sql
└── *_test.go
```

## Chức năng

| Route (sau `/apps/coop-ledger`) | Vai | Việc |
| --- | --- | --- |
| `/postings` | trưởng HTX, kế toán | Sổ cái theo năm: ngày, **nội bộ** (với thành viên, bắt buộc gắn thành viên) hay **bên ngoài**, loại (bán, mua, phí dịch vụ, lãi, thu khác, chi khác), số tiền (khoản chi lưu số âm), giá trị sử dụng dịch vụ của thành viên (chỉ ở giao dịch nội bộ), số chứng từ (không ghi trùng). Bút toán không sửa; ghi nhầm thì ghi bút toán đảo. Tổng kết quả nội bộ và bên ngoài của năm |
| `/settlements` | trưởng HTX, kế toán | Quyết toán vụ của một thành viên: tiền bán qua HTX, nợ vay nội bộ đã xác nhận, lãi, phí dịch vụ; **thực lĩnh = bán − nợ − lãi − phí** (CSDL cũng kiểm công thức). Nháp → phát hành (hạn trả đúng 7 ngày sau, ghi chuỗi kiểm toán `SETTLEMENT_ISSUED` trong cùng giao dịch: lõi không nhận sự kiện thì không phát hành, trang báo 502) → đã trả. Quá 7 ngày chưa trả thì hiện "Quá 7 ngày". Thực lĩnh âm (mất vụ) là phần thành viên còn nợ: bảng giữ ở trạng thái đã phát hành, không có nút "Đã trả" và CSDL cũng không cho đánh dấu đã trả (`net_vnd >= 0`); ứng dụng **không xoá nợ**, xử lý theo quy chế Đại hội. Mỗi thành viên một bảng mỗi vụ |
| `/supervisors` | trưởng HTX | Chỉ định thành viên Ban kiểm soát (phải có tài khoản; trưởng HTX không tự chỉ định mình) |
| `/distributions`, `/distributions/<id>` | trưởng HTX, kế toán; thành viên Ban kiểm soát | Phân phối thu nhập năm: kết quả nội bộ, kết quả bên ngoài, % trích quỹ; phần đem chia = kết quả nội bộ × (1 − % quỹ), làm tròn xuống; lỗ không chia. Chia cho thành viên theo giá trị sử dụng dịch vụ trong năm, phương pháp phần dư lớn nhất: **tổng các phần đúng bằng phần đem chia, đến từng đồng**. Ba bước: nháp (huỷ được để tính lại) → **Ban kiểm soát kiểm tra** (người được chỉ định, không phải người lập, không phải trưởng HTX; CSDL cũng chặn người lập) → **trưởng HTX ghi Đại hội duyệt** (số biên bản và ngày; ghi chuỗi kiểm toán `DISTRIBUTION_APPROVED` trong cùng giao dịch: lõi không nhận sự kiện thì không ghi duyệt, trang báo 502). Sau khi duyệt không đổi được gì |
| `/mine` | nông hộ | Bảng quyết toán đã phát hành và phiếu lợi ích đã được Đại hội duyệt của hộ mình; thành viên Ban kiểm soát có đường vào bảng phân phối |

## Chứng từ tự vào sổ (0.2.0, cần lõi 1.44.0)

Ba bên nhận sự kiện (`events.receive`), mỗi bên một đường `POST /events/<tên>` mà web chuyển tới bằng token `dxos-apps-actor`, vai `system`. Mỗi sự kiện được xử lý đúng một lần (`received_events` ghi cùng giao dịch với bút toán). Số tiền không đi trong sự kiện: app đọc lại từ app gốc qua route đọc nội bộ của lõi (`reads.use`). Bảng luật nằm ở `rules.go`; thêm một ngành là thêm một luật và một dòng `reads.use`.

| Bên nhận | Chủ đề | Đọc | Bút toán (nội bộ, có hộ) | `source_ref` |
| --- | --- | --- | --- | --- |
| `dragon-fruit-intake` | `intake.confirmed` | `dragon-fruit/ticket-amount` | `SALE` +thành tiền, ngày `harvested_on` | `ticket:<id>:confirmed` |
| `dragon-fruit-intake` | `intake.voided` | `dragon-fruit/ticket-amount` (phải là VOID) | đảo bút toán gốc, `reverses_posting_id` = gốc (một lần) | `ticket:<id>:voided` |
| `df-lighting` | `lighting.advanced` | `dragon-fruit/lighting-cost` | `ADVANCE` +chi phí, ngày `started_on` | `lighting:<id>:advanced` |
| `finance-loans` | `loan.disbursed` | `coop-finance/disbursement` | `LOAN_DISBURSEMENT` +số tiền, ngày `confirmed_at` (giờ Việt Nam) | `delivery:<id>:confirmed` |
| `finance-loans` | `loan.repaid` | `coop-finance/repayment` | `LOAN_REPAYMENT` +số tiền, ngày `paid_on` | `repayment:<id>` |

- **Vụ:** sự kiện của `coop-finance` mang `season_code` của hợp đồng; các chứng từ khác được gán vụ theo ngày chứng từ trong **Lịch vụ** (`/seasons`, kế toán khai, ngày các vụ không chồng nhau). Ngày không thuộc vụ nào thì bút toán vẫn ghi với vụ rỗng và trang sổ cái nhắc thêm vụ.
- **Huỷ:** tìm bút toán gốc theo `(source_app, source_ref gốc)`. Chưa có thì không ghi gì (vẫn ghi nhận sự kiện). Phiếu huỷ khi còn chờ gán hộ thì chứng từ chờ bị huỷ.
- **Chứng từ chưa gán hộ:** phiếu cân hay vườn chưa có hộ không thành bút toán nội bộ; lưu ở `unassigned_documents` và hiện ở `/unassigned`. Kế toán gán hộ thì ghi bút toán với đúng `source_ref` đó.
- **Công nợ nội bộ:** `ADVANCE`, `LOAN_DISBURSEMENT`, `LOAN_REPAYMENT`, `SETTLEMENT_OFFSET` hiện ở nhóm riêng và **không tính** vào kết quả nội bộ, kết quả bên ngoài, phân phối thu nhập hay giá trị sử dụng dịch vụ: các số của phân phối hiện có không đổi (có test giữ). Dấu theo bảng của spec; riêng `SETTLEMENT_OFFSET` luôn âm.
- Chứng từ đổi sau khi quyết toán đã phát hành (ví dụ huỷ phiếu muộn): bút toán đảo vẫn ghi, bảng quyết toán hiện "Có chứng từ thay đổi sau phát hành" để kế toán xử lý bằng các bước tay.

Route đọc cung cấp (`reads.provide`, chỉ dữ liệu của HTX trong `X-Dxos-Htx`, không có tên người): `settlement-offset?settlement_id=` trả `{settlement_id, household_id, season_code, principal_vnd (nợ gốc vay, không gồm tạm ứng), interest_vnd, advances_vnd, issued_on}` cho bảng đã phát hành; `seasons` trả `[{code, name, starts_on, ends_on}]`. `quarter-figures?season=YYYY-Qn` (lõi ≥ 1.45.0, chỉ tiêu `strategy` `member_purchases_vnd`, đồng, tăng là tốt, cộng dồn) trả `{"figures": {"member_purchases_vnd": số hoặc null}}`: tổng `amount_vnd` các bút toán `INTERNAL` loại `SALE` (HTX thu mua từ thành viên) có `posted_on` trong quý, nửa mở `[ngày đầu 00:00 +07:00, ngày đầu quý sau)`; bút toán đảo (`reverses_posting_id`) mang dấu ngược nên đã được trừ; `null` khi quý không có bút toán nào; `400` khi `season` thiếu hoặc sai khuôn. Sự kiện phát: `settlement.issued` (chủ thể `settlement:<id>:issued`, payload `{settlement_id, household_id, season_code}`), ghi vào `pending_events` cùng giao dịch với bảng quyết toán và gửi ngay sau đó; lần gọi `/agent/suggestions` kế tiếp gửi tiếp những sự kiện còn lại.

## Quyết toán do AI đề xuất, một lần duyệt (0.2.0)

Mỗi 30 phút trợ lý (`GET /agent/suggestions`, token agent của HTX) đề xuất tối đa 10 cặp (thành viên, vụ) của **vụ đã kết thúc** trong Lịch vụ, có bút toán nội bộ gắn vụ và chưa có bảng quyết toán ở bất kỳ trạng thái nào. Số liệu:

| Khoản | Nguồn |
| --- | --- |
| Tiền bán | tổng `SALE` của hộ trong vụ, đã tính cả bút toán đảo (tổng âm tính 0) |
| Nợ gốc | `principal_outstanding_vnd` + `advances_outstanding_vnd` đọc từ `coop-finance/loan-balance` tại ngày đề xuất (`as_of`); trong đó tạm ứng điện lưu ở `settlements.advances_vnd` |
| Lãi | `interest_due_vnd`, cùng nguồn (lãi trong sổ cái thủ công không còn dùng) |
| Phí | tổng `SERVICE_FEE` của hộ trong vụ (kế toán sửa được) |

Không có `coop-finance` (hoặc hộ không có hợp đồng) thì nợ gốc và lãi bằng 0, và lời đề xuất nói rõ. Không đọc được số vay vì lỗi khác thì bỏ qua cặp đó lượt này.

Hành động `settlement.issue` (`money: true`, rủi ro `high`, kế toán hoặc trưởng HTX duyệt từng việc; người tạo không tự duyệt) nhận `household_id`, `season_code`, `service_fee_vnd` (sửa được, 0 đến 10.000.000.000), `basis_digest` và `as_of`. Lúc chạy, app:

1. trả bảng đã có của cặp đó nếu có (chạy lần hai không tạo thêm); riêng bảng nháp tay thì từ chối và chỉ về bảng đó;
2. từ chối đề xuất quá 3 ngày hoặc ngày ở tương lai ("Đề xuất đã quá 3 ngày, AI sẽ soạn lại");
3. tính lại mọi số liệu và `basis_digest` (SHA-256 của tập bút toán `SALE` và `SERVICE_FEE` đã dùng, ba số vay và `as_of`; không gồm phí vì phí do người duyệt sửa); lệch thì từ chối ("Số liệu đã thay đổi, AI sẽ soạn lại");
4. trong **một giao dịch**: tạo bảng `ISSUED` (hạn = ngày phát hành + 7), ghi `SETTLEMENT_ISSUED` vào chuỗi kiểm toán (lõi không nhận thì rollback, trả 502), ghi các bút toán `SETTLEMENT_OFFSET` âm cho nợ gốc vay, lãi và tạm ứng, và ghi sự kiện `settlement.issued`.

Thực lĩnh = bán − nợ gốc − lãi − phí; âm thì là phần thành viên còn nợ. Luồng tay (nhập bút toán, nháp, phát hành, đã trả, phân phối) giữ nguyên và **không** ghi bút toán bù trừ hay phát sự kiện.

## Còn tạm thời

- Lô bán chung của `shrimp-farm` chưa nối vào sổ (chưa có luật trong `rules.go`); kế toán vẫn chép số.
- **Ban kiểm soát chỉ định trong app**, vì lõi chưa có vai `supervisor`. Khi có, kiểm tra bằng vai đó.
- **Căn cứ pháp lý chưa xác nhận:** chỉ chia kết quả nội bộ, kết quả bên ngoài không chia, trích quỹ trước khi chia, lỗ không chia, hạn quyết toán 7 ngày. Cần người am hiểu Luật HTX 2023 (Điều 86) duyệt.

## Cấu hình

`DXOS_APP_GATEWAY_SECRET`, `DXOS_APP_DB_URL` (role `app_coop_ledger`), `DXOS_CORE_INTERNAL_URL` như mọi plugin.
