<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `lychee-orchard`: HTX vải thiều xuất khẩu, viết bằng Go

Plugin ngành thứ tư (chè, tôm, thanh long, vải thiều), cùng khuôn `shrimp-farm`: Go 1.27, `pgx/v5`, ảnh `FROM scratch`, schema riêng `app_lychee_orchard`, mọi bảng có `htx_code`. Đặc tả: [`docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md`](../../docs/specs/2026-12-01-v2-phase4-sectors-and-sdk-design.md), mục 4.4.

```
miniapps/lychee-orchard/
├── app.yaml                  # manifest: route theo vai, menu, thông tin cửa hàng
├── Dockerfile                # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go                   # chạy máy chủ, `healthcheck`, `seed-demo <HTX>`
├── server.go core.go         # chốt gateway, claim, vai trò; client gọi lõi (kiểm toán, sự kiện, hộ qua Hasura)
├── rules.go                  # luật thuần: khoá cách ly, cửa sổ ngày, cờ vi phạm, mã, sự kiện xuất khẩu
├── store.go                  # giao diện Store, bản pgx (mọi câu SQL ở đây), lỗi có kiểu
├── blocks.go products.go sprays.go lots.go batches.go format.go
├── agent.go dashboard.go     # hành động có người duyệt, worker phi-watch, kiểm phi_clear, bảng số liệu
├── seed.go                   # `seed-demo <HTX>`: dữ liệu mẫu của HTX LN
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
| `GET /dashboards/overview` | officer, manager | bốn thẻ: khối đang hoạt động; khối còn cách ly hôm nay; kg thu 30 ngày; lô xuất khẩu đang mở |
| `GET /agent/phi-watch` | agent | worker `phi-watch` (mỗi 1440 phút): khối có ngày hết cách ly lớn nhất là ngày mai và chưa có lô ngày mai, gợi ý `notify_phi_ending` (tối đa 10) |
| `GET /agent/checks/phi_clear?block_code=` | actor (vai nào của người gửi, cả kế toán) | `{ok, reason_vi}` theo ngày Việt Nam của `Requested-At` nếu đủ bốn header hợp lệ, không thì hôm nay; khối không có, ngừng hoặc còn cách ly thì `ok: false`; ngày của bản nháp ngoài [hôm nay − 3, hôm nay] cũng `ok: false`; với người gửi `farmer`, khối phải thuộc hộ của người gửi; chỉ đọc, không khoá |
| `POST /agent/actions/record-harvest-lot` | actor | ghi lô `source = message` từ tin nhắn, xem dưới |
| `POST /agent/actions/notify-phi-ending` | actor | báo cán bộ, trưởng HTX và tài khoản của hộ |
| `GET /healthz` | không cần token | kiểm tra sống |

Mọi route khác cần header `X-Dxos-App-Gateway` đúng và token hợp lệ. Nông hộ chỉ ghi nhật ký phun trên khối có `household_user_id` bằng `sub` của chính họ; luật này được kiểm lại trong giao dịch, trên dòng khối đang khoá, nên đổi hộ giữa chừng không lách được.

## Cửa sổ ngày và khoá cách ly

- `harvested_on` trong [hôm nay − 3, hôm nay]; `sprayed_on` trong [hôm nay − 7, hôm nay]; "hôm nay" là ngày Việt Nam của đồng hồ máy chủ (17:30 UTC đã là ngày hôm sau). Ngoài cửa sổ: 400 kèm khoảng được phép.
- Lô thu khối K ngày D chỉ được ghi khi D ≥ max(`phi_until`) của mọi lần phun chưa huỷ của K, bất kể ngày phun. Vi phạm: 409 "Khối {mã} còn trong thời gian cách ly đến {ngày} (thuốc {tên}); chưa thu được."
- Ghi một lần phun làm các lô đã có của khối bị `phi_breach` nếu ngày hết cách ly sau ngày thu (kể cả lô thu trước ngày phun, hệ quả đã chấp nhận); huỷ lần phun thì cờ được tính lại. Lô vi phạm không vào được lô xuất khẩu.
- Kiểm toán: `HARVEST_LOT_RECORDED`, `SPRAY_VOIDED`, `PHI_BREACH_FOUND`, `PHI_BREACH_CLEARED`, `EXPORT_BATCH_CLOSED`, `SPRAY_PRODUCT_CHANGED` (thuốc mới hoặc đổi số ngày cách ly hay trạng thái duyệt: giá trị cũ và mới, người đổi), `IRRADIATION_RECORDED` (cơ sở, ngày, liều, số giấy, người ghi) và `BLOCK_HOUSEHOLD_CHANGED`, ghi trong hook của giao dịch (sau khi ghi dữ liệu, trước commit), trừ `BLOCK_HOUSEHOLD_CHANGED` ghi trước giao dịch. Các sửa khối khác (tên, diện tích, giống) không ghi kiểm toán, vì không phải an toàn thực phẩm. `PHI_BREACH_FOUND` kèm `batch_code` và `batch_status` khi lô nằm trong một lô xuất khẩu. Mục kiểm toán và sự kiện ghi ở chế độ app (HTX lấy từ claim đã xác thực, khoá riêng của app; người ghi nằm trong `details` bằng mã, không bằng tên), vì web chỉ nhận token người dùng của chính client `nextjs-web` ở chế độ người dùng. Lõi không nhận thì 502 "Lõi chưa nhận được, chưa ghi; thử lại" và không có gì được lưu.
- Đóng lô xuất khẩu còn phát sự kiện `export_batch.closed` (`{batch_code, market, total_kg, lines: [{household_id, quantity_kg}]}`, không tên, không tiền).

## Hành động của agent

Cả hai hành động khai `food_safety: true`, `risk: medium`: không bao giờ tự chạy và không vào lô duyệt hàng loạt.

- **`record_harvest_lot`** ("khối B1 thu 800 kg vải"): cần người gửi hợp lệ (bốn header `Requested-By`, không thì 400). Ngày thu là ngày Việt Nam của `Requested-At`, ngoài [hôm nay − 3, hôm nay] thì 409. Nếu người gửi là `farmer`, khối phải có `household_user_id` bằng `sub` của người gửi (kiểm dưới khoá dòng khối; sai thì 409). Chạy đúng `RecordLot` của biểu mẫu (khoá, khoá cách ly, kiểm toán trong giao dịch) với `source = message`, `recorded_by_*` của người gửi, `approved_by_sub` của người duyệt. Khối còn cách ly thì 409 kèm `message_vi` và không lưu gì; lõi không nhận thì 502. Chặn trên 10 tấn một lô, kiểm `phi_clear` trước khi duyệt.
- **`notify_phi_ending`**: đọc lại khối, báo vai `officer`, `manager` và tài khoản của hộ nếu có (hai lần gọi, hộ trước: cán bộ đã biết vì chính họ duyệt, hộ là bên duy nhất chỉ biết nhờ tin này). Khối đã hết cách ly thì 409.

## Số liệu quý cho trợ lý chiến lược (lõi ≥ 1.45.0)

App khai chỉ tiêu `harvest_kg` (kg, tăng là tốt, cộng dồn) trong `strategy:`. Lõi đọc `GET /internal/reads/quarter-figures?season=YYYY-Qn` qua relay đọc (chỉ token `dxos-apps-actor`, HTX trong `X-Dxos-Htx`, người đăng nhập nhận `403`) và nhận `{"figures": {"harvest_kg": số hoặc null}}`: tổng `quantity_kg` của các lô thu hoạch có `harvested_on` trong quý. Quý là nửa mở `[ngày đầu 00:00 +07:00, ngày đầu quý sau)`; `null` khi quý không có dòng nào; `400` khi `season` thiếu hoặc sai khuôn. Không bao giờ đếm dòng của HTX khác.

## Dữ liệu mẫu

`seed-demo LN` (chỉ nhận mã `LN`; chạy trong container, `./dxos` gọi ở bước demo): hai thuốc, bốn khối B1 đến B4 (hộ 1 có tài khoản `farmer_ln`), bốn lần phun, hai lô thu và một lô xuất khẩu `US` đang mở chứa hai lô đó, chưa có hồ sơ chiếu xạ. Ngày tính từ ngày chạy: B2 đang cách ly, B4 hết cách ly ngày mai (ca nhắc của `phi-watch`). Ghi thẳng qua kho nên không chịu cửa sổ ngày của biểu mẫu. Chạy lần đầu in `seed-demo LN: blocks=4 sprays=4 lots=2 batches=1`; chạy lại, vào ngày nào cũng vậy, in `seed-demo LN: nothing added` (chỉ nạp khi HTX chưa có khối nào).

## Giới hạn đã biết

- **Cơ sở dữ liệu không thực thi khoá cách ly.** Một CHECK không đọc được bảng `spray_logs`; luật chạy trong mã Go dưới `SELECT … FOR UPDATE` dòng `orchard_blocks`, và thứ tự khoá được ghim bằng test đọc cây cú pháp (CI).
- **Test đua hai luồng thật** (`store_pg_test.go`, một lần phun và một lô cùng khối, 50 vòng) chạy trên PostgreSQL thật: ở job `db-integration` của CI và ở máy dev với `LYCHEE_TEST_DB_URL=postgresql://…@127.0.0.1:…/db go test -run PG ./...` (chỉ chấp nhận máy cục bộ).
- Lô trong lô xuất `CLOSED` vẫn bị đánh dấu hoặc gỡ cờ khi có lần phun hay huỷ muộn, nhưng không bị gỡ khỏi lô đã đóng và sự kiện đã phát không thu hồi. Khi một lô của lô xuất đã đóng bị đánh dấu, kiểm toán `PHI_BREACH_FOUND` ghi mã lô xuất và `CLOSED`, và cán bộ cùng quản lý nhận một thông báo cho mỗi lô xuất (gửi sau khi lưu, chỉ thử một lần; không gửi được thì chỉ còn dòng kiểm toán).
- **Kiểm toán và sự kiện ghi vào lõi trước lúc plugin commit.** Nếu lõi đã nhận mà commit sau đó lỗi, lõi giữ một mục kiểm toán cho lần ghi không xảy ra (đã biết, chấp nhận; thử lại có thể phát thêm một sự kiện).
- Hook kiểm toán chạy khi đang giữ khoá dòng khối: một lần gọi lõi chậm (tối đa 2 giây, `coreHookTimeout`) chặn các lần ghi khác trên cùng khối.

## Cài và gỡ

```
./dxos install miniapps/lychee-orchard --htx LN
./dxos uninstall lychee-orchard --htx LN
```

Không khai `pack`: bật theo từng HTX. Gỡ không xoá dòng kiểm toán nào.
