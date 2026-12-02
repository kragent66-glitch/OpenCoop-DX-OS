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
├── finance.go          # các trang
├── money.go            # tiền (đồng, số nguyên), phần trăm (phần vạn)
├── templates/*.html
├── migrations/001_init.sql
└── *_test.go
```

## Chức năng

| Route (sau `/apps/coop-finance`) | Vai | Việc |
| --- | --- | --- |
| `/pool` | trưởng HTX khai; kế toán, cán bộ xem | Vốn dùng cho vay nội bộ, trần mỗi thành viên và trần nợ quá hạn (mặc định 5 %, không đặt được quá 5 %, CSDL cũng chặn). Trang hiện tổng dư nợ, nợ quá hạn và tỉ lệ, đang khoá giải ngân hay không, và dư nợ cộng phần chờ nhận của từng hộ so với trần |
| `/contracts`, `POST /repayments` | trưởng HTX và kế toán lập hợp đồng, ghi khoản trả; cán bộ xem | Hợp đồng: hộ (đọc từ lõi qua Hasura bằng token người dùng, phải có trong danh sách), mã vụ, hạn mức (không vượt trần mỗi thành viên), lãi suất % mỗi năm, hạn trả (sau hôm nay, trong hai năm). Mỗi hộ một hợp đồng mỗi vụ. Khoản trả nợ gốc tối đa bằng dư nợ, ghi vào chuỗi kiểm toán (`LOAN_REPAID`, chủ thể `loan:<hợp đồng>`) |
| `/purchases`, `/purchases/<id>` | trưởng HTX, kế toán, cán bộ; chỉ trưởng HTX chọn giá | Mua chung một loại vật tư: nhiều nhà cung cấp báo đơn giá, chọn một |
| `/deliveries` | trưởng HTX, kế toán, cán bộ | Phiếu giao vật tư của đợt đã chọn giá cho một hợp đồng còn hạn: số lượng nhân đơn giá đã chọn. Phiếu chờ xã viên xác nhận thì huỷ được |
| `/mine`, `POST /deliveries/<id>/confirm` | nông hộ | Phiếu giao chờ xác nhận và hợp đồng của hộ mình. **Chỉ chính xã viên của hộ** bấm "Tôi đã nhận đủ hàng": đó là khoản giải ngân, ghi vào chuỗi kiểm toán (`LOAN_DISBURSED`) trước khi được tính. Không ai xác nhận thay |

## Ba chốt chặn (`gates.go`)

Chạy trong giao dịch có khoá hàng quỹ của HTX (`SELECT ... FOR UPDATE`), nên các phiếu giao, xác nhận và khoản trả của một HTX được kiểm lần lượt (đã thử: 10 phiếu 10 triệu cùng lúc với trần 50 triệu thì đúng 5 phiếu được lưu).

1. **Trần mỗi thành viên:** dư nợ (đã giải ngân trừ đã trả) cộng phần chờ nhận của một hộ, trên mọi hợp đồng, cộng phiếu mới, không vượt `vốn × trần` (làm tròn xuống). Kiểm khi lập phiếu và lại khi xác nhận (vốn có thể đã giảm).
2. **Khoá khi nợ quá hạn cao:** nợ quá hạn (dư nợ của hợp đồng đã qua hạn trả) lớn hơn `trần nợ quá hạn × tổng dư nợ` thì từ chối mọi phiếu giao và mọi xác nhận mới trong HTX, kể cả hộ không nợ gì.
3. **Phiếu chưa xác nhận không phải nợ:** chỉ phiếu `CONFIRMED` vào dư nợ; phiếu chờ chỉ tính vào phần cam kết của chốt 1.

Ngoài ra: không giao thêm trên hợp đồng đã quá hạn (hoặc đang tạm dừng, xem dưới); tổng đã giao và chờ nhận của hợp đồng không vượt hạn mức.

**Căn cứ pháp lý chưa được xác nhận.** Các con số 5 % và cách hiểu "trần mỗi thành viên", "nợ quá hạn" là cách đặc tả đọc Luật Hợp tác xã 2023 (Điều 9.11, 83.2) và Nghị định 113/2024/NĐ-CP (Điều 19). Cần người am hiểu pháp luật HTX duyệt trước khi dùng thật. Thoả thuận dịch vụ bằng văn bản (Điều 4, Q0) thuộc lõi và lõi chưa có: app chưa kiểm hộ vay đã có thoả thuận chưa.

## AI đề xuất tạm dừng giao vật tư (0.2.0)

`GET /agent/suggestions` (token `agent` của HTX, mỗi 30 phút) trả tối đa 10 hợp đồng chưa tạm dừng, còn dư nợ (đã giải ngân trừ đã trả > 0) và đã quá hạn hoặc tới hạn trong 14 ngày (ngày thứ 15 chưa tính), quá hạn lâu nhất trước. Mỗi gợi ý là hành động `loan.hold` ("Tạm dừng giao vật tư trả chậm"): `money: true`, rủi ro `medium`, kế toán hoặc trưởng HTX duyệt từng việc.

`POST /agent/actions/loan-hold` chỉ chạy sau khi có người duyệt (token `dxos-apps-actor`, vai kế toán hoặc trưởng HTX). Payload chỉ có `{contract_id}`; app không tin gì khác. Lúc chạy app kiểm lại dưới khoá quỹ: hợp đồng thuộc HTX của người duyệt, còn dư nợ và còn trong khung 14 ngày, nếu không thì trả 409 kèm lý do tiếng Việt (ví dụ hộ đã trả đủ giữa lúc gợi ý và lúc duyệt). Đặt `held_at`, `held_by` và ghi `LOAN_HELD` vào chuỗi kiểm toán trong cùng giao dịch; chạy lại lần hai không đổi gì.

Hợp đồng đang tạm dừng: phiếu giao mới bị từ chối và phiếu đang chờ xã viên không xác nhận được (409). Khoản trả nợ vẫn ghi bình thường. Kế toán hoặc trưởng HTX bấm "Bỏ tạm dừng" ở trang Hợp đồng vay (`POST /contracts/<id>/release`, ghi `LOAN_RELEASED`).

`approver_roles: [accountant, manager]` cần lõi từ 1.44.0 (chưa có thì `./dxos validate` từ chối); app lên bản 0.2.0 ở bước phát hành.

## Tiền và phần trăm

Tiền là số nguyên đồng (`bigint`, tối đa 10^15), phần trăm là phần vạn (500 = 5 %). Không có số thực ở đâu. Ô nhập nhận `185000`, `185.000` hoặc `185 000`; phần trăm nhận dấu phẩy (`4,5`).

## Cấu hình

| Biến | Ý nghĩa |
| --- | --- |
| `DXOS_APP_GATEWAY_SECRET` | khoá của app; thiếu thì từ chối mọi request trừ `GET /healthz` |
| `DXOS_APP_DB_URL` | URL PostgreSQL của role `app_coop_finance` |
| `DXOS_CORE_INTERNAL_URL` | địa chỉ lõi, mặc định `http://apisix:9081` |

## Chưa làm

- Lãi, quyết toán vụ (cấn trừ tiền bán sản phẩm) và nợ quá hạn mất vụ: thuộc `coop-ledger` (PR 6).
- Tệp hợp đồng đã ký (`signed_file_key` của đặc tả): chưa có ô tải lên; dùng `PUT /files/content` của lõi khi lõi có API này.
- Gợi ý đợt mua chung từ nhu cầu giống của `shrimp-farm`: chờ `core.outbox` (Phase 2).
