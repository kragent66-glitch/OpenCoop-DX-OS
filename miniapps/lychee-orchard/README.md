<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `lychee-orchard`: HTX vải thiều xuất khẩu, viết bằng Go

Plugin ngành thứ tư (chè, tôm, thanh long, vải thiều), cùng khuôn `shrimp-farm`: Go 1.27, `pgx/v5`, ảnh `FROM scratch`, schema riêng `app_lychee_orchard`, mọi bảng có `htx_code`. Đặc tả: [`docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md`](../../docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md), mục 4.4. Bản 0.1.0 này chưa có hành động của agent, bảng điều khiển và dữ liệu mẫu (việc 4c).

```
miniapps/lychee-orchard/
├── app.yaml                  # manifest: route theo vai, menu, thông tin cửa hàng
├── Dockerfile                # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go                   # chạy máy chủ và `healthcheck`
├── server.go core.go         # chốt gateway, claim, vai trò; client gọi lõi (kiểm toán, sự kiện, hộ qua Hasura)
├── rules.go                  # luật thuần: khoá cách ly, cửa sổ ngày, cờ vi phạm, mã, sự kiện xuất khẩu
├── store.go                  # giao diện Store, bản pgx (mọi câu SQL ở đây), lỗi có kiểu
├── blocks.go products.go sprays.go lots.go batches.go format.go
├── templates/*.html          # html/template, tiếng Việt, không script
├── migrations/001_init.sql
└── *_test.go                 # go test ./...; store_pg_test.go cần LYCHEE_TEST_DB_URL
```

## Route và vai

| Route | Vai | Việc |
|---|---|---|
| `GET /blocks`, `POST /blocks`, `POST /blocks/{code}/deactivate` | xem: farmer, officer, manager; ghi: officer, manager | khối vườn, hộ, "được thu từ" |
| `GET/POST /products`, `POST /products/{id}/approval` | officer, manager | danh mục thuốc, bật hoặc tắt `approved` |
| `GET/POST /sprays`, `POST /sprays/{id}/void` | ghi: officer, manager (mọi khối), farmer (khối của hộ mình); huỷ: manager | nhật ký phun |
| `GET/POST /lots` | officer, manager | lô thu hoạch, khoá cách ly |
| `GET/POST /batches`, `GET /batches/{code}`, `POST /batches/{code}/lots`, `.../lots/{lot}/remove`, `.../irradiation`, `.../close` | officer, manager; đóng: manager | lô xuất khẩu |
| `GET /healthz` | không cần token | kiểm tra sống |

Mọi route khác cần header `X-Dxos-App-Gateway` đúng và token hợp lệ. Nông hộ chỉ ghi nhật ký phun trên khối có `household_user_id` bằng `sub` của chính họ; luật này được kiểm lại trong giao dịch, trên dòng khối đang khoá, nên đổi hộ giữa chừng không lách được.

## Cửa sổ ngày và khoá cách ly

- `harvested_on` trong [hôm nay − 3, hôm nay]; `sprayed_on` trong [hôm nay − 7, hôm nay]; "hôm nay" là ngày Việt Nam của đồng hồ máy chủ (17:30 UTC đã là ngày hôm sau). Ngoài cửa sổ: 400 kèm khoảng được phép.
- Lô thu khối K ngày D chỉ được ghi khi D ≥ max(`phi_until`) của mọi lần phun chưa huỷ của K, bất kể ngày phun. Vi phạm: 409 "Khối {mã} còn trong thời gian cách ly đến {ngày} (thuốc {tên}); chưa thu được."
- Ghi một lần phun làm các lô đã có của khối bị `phi_breach` nếu ngày hết cách ly sau ngày thu (kể cả lô thu trước ngày phun, hệ quả đã chấp nhận); huỷ lần phun thì cờ được tính lại. Lô vi phạm không vào được lô xuất khẩu.
- Kiểm toán: `HARVEST_LOT_RECORDED`, `SPRAY_VOIDED`, `PHI_BREACH_FOUND`, `PHI_BREACH_CLEARED`, `EXPORT_BATCH_CLOSED`, ghi trong cùng giao dịch với dữ liệu. Lõi không nhận thì 502 "Lõi chưa nhận được, chưa ghi; thử lại" và không có gì được lưu.
- Đóng lô xuất khẩu còn phát sự kiện `export_batch.closed` (`{batch_code, market, total_kg, lines: [{household_id, quantity_kg}]}`, không tên, không tiền).

## Giới hạn đã biết

- **Cơ sở dữ liệu không thực thi khoá cách ly.** Một CHECK không đọc được bảng `spray_logs`; luật chạy trong mã Go dưới `SELECT … FOR UPDATE` dòng `orchard_blocks`, và thứ tự khoá được ghim bằng test đọc cây cú pháp (CI).
- **Test đua hai luồng thật** (`store_pg_test.go`, một lần phun và một lô cùng khối, 50 vòng) chạy trên PostgreSQL thật: ở job `db-integration` của CI và ở máy dev với `LYCHEE_TEST_DB_URL=postgresql://…@127.0.0.1:…/db go test -run PG ./...` (chỉ chấp nhận máy cục bộ).
- Lô trong lô xuất `CLOSED` vẫn bị đánh dấu hoặc gỡ cờ khi có lần phun hay huỷ muộn, nhưng không bị gỡ khỏi lô đã đóng và sự kiện đã phát không thu hồi.
- Hook kiểm toán chạy khi đang giữ khoá dòng khối: một lần gọi lõi chậm (tối đa 5 giây) chặn các lần ghi khác trên cùng khối.

## Cài và gỡ

```
./dxos install miniapps/lychee-orchard --htx LN
./dxos uninstall lychee-orchard --htx LN
```

Không khai `pack`: bật theo từng HTX. Gỡ không xoá dòng kiểm toán nào.
