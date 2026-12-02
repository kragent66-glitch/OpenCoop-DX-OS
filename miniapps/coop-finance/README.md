<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `coop-finance`: mua chung vật tư và cho vay nội bộ, viết bằng Go

Plugin bổ trợ ngang (spec `docs/specs/2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md`, mục 3.2, PR 5, quy trình Q3): mọi HTX cài được, không khai `pack`. Cùng khuôn với `shrimp-farm` (Go `FROM scratch`, chỉ dùng hợp đồng plugin, không sửa lõi). Thư viện chuẩn của Go cộng `github.com/jackc/pgx/v5`.

```
miniapps/coop-finance/
├── app.yaml            # manifest: route theo vai, menu, dịch vụ audit
├── Dockerfile          # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go             # chạy máy chủ, `healthcheck`
├── server.go           # chốt gateway, claim, vai trò, giao diện trang
├── core.go             # client gọi lõi: nông hộ qua Hasura, sự kiện kiểm toán
├── store.go            # giao diện Store và bản pgx (mọi câu SQL ở đây)
├── gates.go            # ba chốt chặn, hàm thuần
├── interest.go         # lãi đơn theo ngày, dư nợ theo ngày, kẹp khoản bù trừ (hàm thuần)
├── events.go, store_events.go   # phát loan.disbursed, loan.repaid (bảng pending_events)
├── receive.go          # nhận sự kiện của dragon-fruit và coop-ledger
├── reads.go            # route đọc nội bộ: loan-balance, disbursement, repayment
├── agent.go, remind.go # bốn tín hiệu rủi ro, loan.hold, loan.remind
├── finance.go          # các trang
├── money.go            # tiền (đồng, số nguyên), phần trăm (phần vạn)
├── templates/*.html
├── migrations/001_init.sql, 002_hold.sql, 003_events_advances.sql, 004_offset_without_contract.sql
└── *_test.go
```

## Chức năng

| Route (sau `/apps/coop-finance`) | Vai | Việc |
| --- | --- | --- |
| `/pool` | trưởng HTX khai; kế toán, cán bộ xem | Vốn dùng cho vay nội bộ, trần mỗi thành viên và trần nợ quá hạn (mặc định 5 %, không đặt được quá 5 %, CSDL cũng chặn). Trang hiện tổng dư nợ, nợ quá hạn và tỉ lệ, đang khoá giải ngân hay không, và dư nợ cộng phần chờ nhận của từng hộ so với trần |
| `/contracts`, `POST /repayments` | trưởng HTX và kế toán lập hợp đồng, ghi khoản trả; cán bộ xem | Hợp đồng: hộ (đọc từ lõi qua Hasura bằng token người dùng, phải có trong danh sách), mã vụ, hạn mức (không vượt trần mỗi thành viên), lãi suất % mỗi năm, hạn trả (sau hôm nay, trong hai năm). Mỗi hộ một hợp đồng mỗi vụ. Ô "Tài khoản xã viên" gắn hợp đồng với tài khoản của hộ (`member_user_id`, phải là tài khoản của chính hộ đó) để nhắc nợ tới xã viên; ô vụ là danh sách vụ của `coop-ledger` (nhập tay mã vụ khi chưa cài sổ cái). Khoản trả nợ gốc tối đa bằng dư nợ, ghi vào chuỗi kiểm toán (`LOAN_REPAID`, chủ thể `loan:<hợp đồng>`) |
| `/purchases`, `/purchases/<id>` | trưởng HTX, kế toán, cán bộ; chỉ trưởng HTX chọn giá | Mua chung một loại vật tư: nhiều nhà cung cấp báo đơn giá, chọn một |
| `/deliveries` | trưởng HTX, kế toán, cán bộ | Phiếu giao vật tư của đợt đã chọn giá cho một hợp đồng còn hạn: số lượng nhân đơn giá đã chọn. Phiếu chờ xã viên xác nhận thì huỷ được |
| `/advances` | trưởng HTX, kế toán, cán bộ | Tạm ứng điện HTX ứng thay hộ (từ sự kiện của `dragon-fruit`) và số mỗi hộ còn nợ. Hoàn lại bằng khoản trả loại "Hoàn tạm ứng điện" ở trang Hợp đồng vay (tối đa bằng số còn nợ) hoặc bằng bù trừ khi quyết toán |
| `/mine`, `POST /deliveries/<id>/confirm` | nông hộ | Phiếu giao chờ xác nhận và hợp đồng của hộ mình. **Chỉ chính xã viên của hộ** bấm "Tôi đã nhận đủ hàng": đó là khoản giải ngân, ghi vào chuỗi kiểm toán (`LOAN_DISBURSED`) trước khi được tính. Không ai xác nhận thay |

## Ba chốt chặn (`gates.go`)

Chạy trong giao dịch có khoá hàng quỹ của HTX (`SELECT ... FOR UPDATE`), nên các phiếu giao, xác nhận và khoản trả của một HTX được kiểm lần lượt (đã thử: 10 phiếu 10 triệu cùng lúc với trần 50 triệu thì đúng 5 phiếu được lưu).

1. **Trần mỗi thành viên:** dư nợ (đã giải ngân trừ đã trả) cộng phần chờ nhận của một hộ, trên mọi hợp đồng, cộng phiếu mới, không vượt `vốn × trần` (làm tròn xuống). Kiểm khi lập phiếu và lại khi xác nhận (vốn có thể đã giảm).
2. **Khoá khi nợ quá hạn cao:** nợ quá hạn (dư nợ của hợp đồng đã qua hạn trả) lớn hơn `trần nợ quá hạn × tổng dư nợ` thì từ chối mọi phiếu giao và mọi xác nhận mới trong HTX, kể cả hộ không nợ gì.
3. **Phiếu chưa xác nhận không phải nợ:** chỉ phiếu `CONFIRMED` vào dư nợ; phiếu chờ chỉ tính vào phần cam kết của chốt 1.

Ngoài ra: không giao thêm trên hợp đồng đã quá hạn (hoặc đang tạm dừng, xem dưới); tổng đã giao và chờ nhận của hợp đồng không vượt hạn mức.

**Căn cứ pháp lý chưa được xác nhận.** Các con số 5 % và cách hiểu "trần mỗi thành viên", "nợ quá hạn" là cách đặc tả đọc Luật Hợp tác xã 2023 (Điều 9.11, 83.2) và Nghị định 113/2024/NĐ-CP (Điều 19). Cần người am hiểu pháp luật HTX duyệt trước khi dùng thật. Thoả thuận dịch vụ bằng văn bản (Điều 4, Q0) thuộc lõi và lõi chưa có: app chưa kiểm hộ vay đã có thoả thuận chưa.

## Sự kiện, route đọc và lãi (0.2.0, cần lõi từ 1.44.0)

**Phát sự kiện** (`pending_events`, ghi cùng giao dịch với việc nghiệp vụ, gửi ngay sau khi lưu và gửi lại ở lượt hỏi gợi ý mỗi 30 phút; chỉ mã và số lượng, không có tiền):

| Chủ đề (`app.coop-finance.<topic>`) | Chủ thể | Payload |
| --- | --- | --- |
| `loan.disbursed` | `delivery:<id>:confirmed` | `{delivery_id, contract_id, household_id, season_code, quantity}` |
| `loan.repaid` | `repayment:<id>` | `{repayment_id, contract_id, household_id, season_code}` |

`loan.repaid` không phát cho khoản bù trừ quyết toán (sổ cái tự ghi bút toán bù trừ trong giao dịch phát hành).

**Nhận sự kiện** (`events.receive`, qua web của lõi; ghi `received_events` cùng giao dịch với tác động nên giao lặp không đổi gì; nguồn đã mất thì trả 2xx và bỏ qua; lõi của nguồn lỗi thì trả 502 để outbox thử lại):
- `df-lighting` (`app.dragon-fruit.lighting.advanced`): đọc `dragon-fruit/lighting-cost`, ghi một khoản ứng vào `advances` (chỉ khi `advanced_by_htx`). Tạm ứng không tính lãi. Lần chong đèn chưa gán hộ (vườn chưa có chủ) không vào sổ vay; khi vườn được gán hộ, Sổ cái có thể ghi khoản ứng đó (chứng từ chưa gán hộ) nhưng sổ vay không theo dõi nó, nên nhập tay một khoản ứng nếu cần thu qua quyết toán.
- `ledger-settlement` (`app.coop-ledger.settlement.issued`): đọc `coop-ledger/settlement-offset`, ghi một khoản trả loại `SETTLEMENT_OFFSET` (`source_ref` `settlement:<id>:issued`, duy nhất) lên hợp đồng của hộ trong vụ, kẹp theo số còn nợ (gốc và tạm ứng tính cả khoản trả tay sau ngày `as_of`; lãi tính tới `as_of`, ngày sổ cái tính lãi, cũng là ngày của khoản trả; thiếu `as_of` thì dùng `issued_on`), lấy lãi trước, rồi gốc, rồi tạm ứng. Hộ không có hợp đồng trong vụ vẫn được trừ tạm ứng (khoản trả gắn với hộ, không gắn hợp đồng). Mỗi quyết toán chỉ bù trừ một lần dù sự kiện giao lại dưới mã khác. Ghi `LOAN_OFFSET` kèm số đề nghị (`asked_vnd`), số áp dụng (`applied_vnd`) và phần thiếu; phần thiếu (thành viên bị trừ quá số nợ) hiện ở trang Hợp đồng vay là "Bù trừ vượt dư nợ, cần hoàn cho thành viên" cho tới khi kế toán bấm "Đã hoàn".

**Route đọc** (`reads.provide`, chỉ qua lõi, mọi truy vấn theo `X-Dxos-Htx`, không có tên người):

| Đọc | Query | Trả |
| --- | --- | --- |
| `loan-balance` | `household_id`, `season_code`, `as_of` (mặc định hôm nay) | `{contract_id, principal_outstanding_vnd, interest_due_vnd, advances_outstanding_vnd, as_of}`; hộ chưa có hợp đồng trong vụ thì `contract_id` rỗng |
| `disbursement` | `delivery_id` | `{delivery_id, contract_id, household_id, season_code, confirmed_at, amount_vnd}`; 404 nếu phiếu chưa được xác nhận |
| `repayment` | `repayment_id` | `{repayment_id, contract_id, household_id, season_code, paid_on, amount_vnd, kind}` |

**Công thức lãi** (lãi đơn theo ngày): lãi của một khoản = số tiền x `interest_bp_per_year` / 10000 x số ngày thực / 365, làm tròn xuống đồng ở từng khoản. Mỗi phiếu giao đã xác nhận tính từ ngày (giờ Việt Nam) xã viên xác nhận tới ngày trả hoặc `as_of` cho phần còn lại. Khoản trả nợ gốc trừ vào phiếu giao sớm nhất trước. Tạm ứng điện không tính lãi. Khoản trả tay không giảm lãi: lãi chỉ được trả bằng bù trừ khi quyết toán (thứ tự lãi, gốc, tạm ứng). Ví dụ: 10 triệu ngày 1/1 và 5 triệu ngày 1/2 ở 12 %/năm, trả 12 triệu ngày 1/3, tính ngày 1/4: lãi 193.972 + 18.410 + 58.191 = 270.573 đ, gốc còn 3 triệu.

## AI nhắc nợ và tạm dừng giao vật tư

`GET /agent/suggestions` (token `agent` của HTX, mỗi 30 phút; trước khi trả lời, gửi các sự kiện còn chờ) trả tối đa 10 gợi ý, nặng nhất trước, mỗi gợi ý có số liệu trong lý do và mã chứng từ trong `subjects` (`contract:`, `delivery:`, `lighting:`). Bốn tín hiệu:
1. Hợp đồng còn dư nợ, đã quá hạn hoặc tới hạn trong 14 ngày (ngày thứ 15 chưa tính): `loan.remind`, và `loan.hold` nếu chưa tạm dừng.
2. Dư nợ cộng phiếu chờ nhận cộng tạm ứng điện của một hộ đạt từ 80 % trần mỗi thành viên: `loan.remind`.
3. Nợ quá hạn của cả quỹ đạt từ 80 % trần nợ quá hạn: `loan.remind` trên hợp đồng quá hạn lớn nhất.
4. Hộ còn nợ tạm ứng điện: `loan.remind` trên hợp đồng của hộ.

Nhiều tín hiệu cùng một hợp đồng gộp thành một gợi ý nhắc nợ. Cả hai hành động `money: true`, `approver_roles: [accountant, manager]`, kế toán hoặc trưởng HTX duyệt từng việc.

`POST /agent/actions/loan-remind` (rủi ro `low`): payload chỉ có `{contract_id}`; app tính lại dư nợ (gốc, lãi, tạm ứng) và trả 409 nếu hộ không còn nợ gốc hay tạm ứng. Gửi hai thông báo qua dịch vụ `notify` (lõi chỉ nhận vai hoặc người, không cả hai): một tới tài khoản xã viên của hợp đồng (nếu có `member_user_id`), một tới vai `officer`. Mỗi thông báo có khoá chống lặp theo ngày (`sent_reminders`), nên duyệt lại cùng ngày hoặc thử lại sau lỗi giữa chừng không báo ai hai lần (lõi giới hạn 30 thông báo một giờ cho mỗi app và HTX). Mỗi lần gửi được ghi `LOAN_REMINDED` ngay sau khi gửi (một dòng cho mỗi đối tượng); lần duyệt sau chỉ gửi đối tượng chưa được báo trong ngày và nói đã báo ai trước đó.

`POST /agent/actions/loan-hold` chỉ chạy sau khi có người duyệt (token `dxos-apps-actor`, vai kế toán hoặc trưởng HTX). Payload chỉ có `{contract_id}`; app không tin gì khác. Lúc chạy app kiểm lại dưới khoá quỹ: hợp đồng thuộc HTX của người duyệt, còn dư nợ và còn trong khung 14 ngày, nếu không thì trả 409 kèm lý do tiếng Việt (ví dụ hộ đã trả đủ giữa lúc gợi ý và lúc duyệt). Đặt `held_at`, `held_by` và ghi `LOAN_HELD` vào chuỗi kiểm toán trong cùng giao dịch; chạy lại lần hai không đổi gì.

Hợp đồng đang tạm dừng: phiếu giao mới bị từ chối và phiếu đang chờ xã viên không xác nhận được (409). Khoản trả nợ vẫn ghi bình thường. Kế toán hoặc trưởng HTX bấm "Bỏ tạm dừng" ở trang Hợp đồng vay (`POST /contracts/<id>/release`, ghi `LOAN_RELEASED`).

## Tiền và phần trăm

Tiền là số nguyên đồng (`bigint`, tối đa 10^15), phần trăm là phần vạn (500 = 5 %). Không có số thực ở đâu. Ô nhập nhận `185000`, `185.000` hoặc `185 000`; phần trăm nhận dấu phẩy (`4,5`).

## Cấu hình

| Biến | Ý nghĩa |
| --- | --- |
| `DXOS_APP_GATEWAY_SECRET` | khoá của app; thiếu thì từ chối mọi request trừ `GET /healthz` |
| `DXOS_APP_DB_URL` | URL PostgreSQL của role `app_coop_finance` |
| `DXOS_CORE_INTERNAL_URL` | địa chỉ lõi, mặc định `http://apisix:9081` |

## Chưa làm

- Quyết toán vụ (cấn trừ tiền bán sản phẩm) thuộc `coop-ledger`; ở đây chỉ ghi khoản nợ đã trừ. Trang Hợp đồng vay chưa hiện lãi từng hợp đồng (đọc qua `loan-balance`).
- Tệp hợp đồng đã ký (`signed_file_key` của đặc tả): chưa có ô tải lên; dùng `PUT /files/content` của lõi khi lõi có API này.
- Gợi ý đợt mua chung từ nhu cầu giống của `shrimp-farm`.
