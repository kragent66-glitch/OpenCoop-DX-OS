<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `shrimp-farm`: quản lý ao nuôi tôm, viết bằng Go

Plugin ngành đầu tiên sau chè, và là mã Go đầu tiên của kho. Nó chỉ dùng hợp đồng plugin ([`docs/miniapps.md`](../../docs/miniapps.md), mục 10): không sửa lõi. Thư viện chuẩn của Go cộng hai module: `github.com/jackc/pgx/v5` (PostgreSQL, truy vấn có tham số) và `rsc.io/qr` (tạo ma trận mã QR; app tự vẽ SVG từ ma trận đó). Đọc mã này như ví dụ Go cho người viết plugin khác: không framework, lỗi xử lý ngay chỗ phát sinh.

```
miniapps/shrimp-farm/
├── app.yaml                 # manifest: ao nuôi (pond), route, agent, bảng số liệu, menu
├── Dockerfile               # golang:1.27-alpine -> FROM scratch, uid 10001, không shell
├── main.go                  # chạy máy chủ, `healthcheck`, `seed-demo <HTX>`
├── server.go                # chốt gateway, claim, vai trò, giao diện trang
├── core.go                  # client gọi lõi (chế độ người dùng và chế độ app)
├── store.go                 # giao diện Store và bản pgx (mọi câu SQL ở đây)
├── ponds.go feedings.go harvests.go trace.go worker.go qr.go
├── templates/*.html         # html/template, tiếng Việt
├── migrations/001_init.sql  # ponds, feedings, harvests (mọi bảng có htx_code)
└── *_test.go                # go test ./...
```

## Chức năng

| Route (sau `/apps/shrimp-farm`) | Vai | Việc |
| --- | --- | --- |
| `/ponds`, `/ponds/<mã>` | trưởng HTX, cán bộ, nông hộ xem; trưởng HTX và cán bộ thêm, sửa, ngừng | Ao đăng ký làm thực thể `pond` của lõi. Trang ao hiện số đo mới nhất và 24 giờ qua; DO dưới 4 mg/L là cảnh báo, pH ngoài 7,5 đến 8,5 là chú ý |
| `/feedings` | cả ba vai | Nhật ký cho ăn. Sửa tại chỗ chỉ trong ngày ghi (giờ Việt Nam); sau đó chỉ thêm dòng đính chính. Nông hộ chỉ sửa hoặc đính chính dòng của mình |
| `/harvests` | trưởng HTX, cán bộ | Tạo lô `<HTX>-<YYYYMMDD>-<n>` (n đếm từ 1 theo HTX và ngày thu). Mỗi lô ghi `HARVEST_RECORDED` vào chuỗi kiểm toán, chủ thể `lot:<mã lô>`. Lưu xong quay về danh sách, nơi lô mới có đường dẫn "Trang công khai" |
| `/public/<HTX>/lot/<mã lô>` | công khai | Trang truy xuất: ao, ngày thu, khối lượng, cho ăn 30 ngày trước, mã băm sự kiện, "Chuỗi kiểm toán còn nguyên" hoặc "có vấn đề", mã QR. Không hiện tên người, không hiện tên ao |
| `/agent/pond-watch` | token `agent` | Worker mỗi 30 phút: trung bình DO 60 phút gần nhất dưới 4 mg/L thì gợi ý `notify_low_oxygen`. Từ 0.2.0 còn được agent gọi ngay khi lõi báo số đo oxy dưới 4 mg/L (`?subject=pond:<mã>`): xét số đo mới nhất của ao đó trong 60 phút, không lấy trung bình. Cần lõi từ 1.35.0. Chỉ gợi ý |
| `/agent/actions/notify-low-oxygen` | token của `dxos-apps-actor` | Sau khi người duyệt: báo quản lý và cán bộ qua API thông báo của lõi |
| `/agent/actions/record-feeding` | token của `dxos-apps-actor` (người duyệt là trưởng HTX hoặc cán bộ) | Từ 0.3.0, sau khi người duyệt một bản nháp của xã viên: ghi một dòng `feedings` với người ghi là người gửi (`X-Dxos-Requested-By-*`, không phải người duyệt) và ngày cho ăn là ngày Việt Nam của `X-Dxos-Requested-At`. Thiếu người gửi thì 400 "Thiếu người ghi nhật ký."; ao không có hoặc đã ngừng nuôi thì 400; `amount_kg` trên 200 cũng 400 kèm lý do của chặn ("Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg."), vì app tự kiểm lại luật của mình. Cần lõi từ 1.36.0 |
| `/agent/checks/pond_active` | token của `dxos-apps-actor` (mọi vai) | Từ 0.3.0, kiểm của `record_feeding`: `?pond_code=` trả `{ok: true}` hoặc `{ok: false, reason_vi: "Ao <mã> không có hoặc đã ngừng nuôi."}`; chỉ đọc |
| `/dashboards/overview` | trưởng HTX, cán bộ | Thẻ: ao đang nuôi, ao cần chú ý, thu hoạch tháng này (kg), lô tháng này |

Địa chỉ công khai có HTX ngay sau `/public/` vì web proxy chỉ phục vụ trang công khai của HTX đã bật app (`docs/miniapps.md`, mục 2).

**Số đo.** Thiết bị xuất bản `htx/<mã HTX>/pond/<mã ao>/<cảm biến>` với `{"value": 5.2, "ts": "<ISO 8601 có múi giờ>"}`. Cảm biến: `dissolved_oxygen` (0 đến 20 mg/L), `ph` (0 đến 14), `salinity` (0 đến 50 ppt), `water_temp` (0 đến 45 °C). Ao phải đăng ký trước (trang Ao nuôi hoặc `seed-demo`).

**Giới hạn và độ bền.** Mỗi request có một hạn chót cho cả lời gọi lõi và truy vấn (8 giây cho trang, 12 giây cho worker). Trang ao đọc bốn cảm biến cùng lúc; worker đọc tối đa 4 ao cùng lúc và trả 502 khi không đọc được ao nào (lỗi một phần thì bỏ qua ao đó và ghi log). Số đo chỉ được đánh giá khi mới hơn 60 phút; cũ hơn thì hiện "Số đo cũ", chưa có thì "Chưa có số đo". Kết quả kiểm chuỗi của một lô được nhớ 60 giây (tối đa 500 lô) để lượt xem công khai không tốn lời gọi lõi nào. Lô và sự kiện kiểm toán của nó được lưu trong một giao dịch: ghi kiểm toán lỗi thì không có lô nào được lưu. Token của agent và token của `dxos-apps-actor` (nhận ra qua vai `agent` và `azp`) chỉ được nhận ở route của chúng, không ở trang của người dùng.

**Trang công khai lộ gì.** Mã lô `<HTX>-<YYYYMMDD>-<n>` đánh số tuần tự nên đoán được. Với mỗi HTX đã bật app, ai biết mã đều đọc được mã ao, ngày thu, khối lượng, cỡ tôm, các dòng cho ăn chưa bị đính chính, mã băm sự kiện và kết quả kiểm chuỗi; không có tên người hay tên ao.

**Nhắn một câu là ghi nhật ký (từ 0.3.0).** Hành động `record_feeding` khai `origins: [user]`, nên trên Telegram trưởng HTX, cán bộ và nông hộ ST chỉ cần nhắn "ao A1 cho ăn 12 kg thức ăn số 2" (hoặc gửi ảnh kèm chú thích đó). Trợ lý tách ao, loại thức ăn và số kg; trường nào thiếu được hỏi lại, ảnh là tuỳ chọn. Số kg là số nguyên từ 1, và trên 200 kg bị chặn ngay với lời giải thích "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg." (con số chặn lỗi gõ thêm số 0, không thay cho định mức). Người duyệt (trưởng HTX hoặc cán bộ) bấm duyệt một chạm; người gửi nhận "Đã ghi: …". Trưởng HTX tự gửi và tự duyệt được vì việc này `low`, không `money`, không `food_safety`.

**Worker không tự làm gì.** `pond-watch` lấy HTX từ claim `htx_code` của token agent, gọi lõi ở chế độ app (`X-Dxos-Htx`) để đọc số đo, và chỉ trả `suggestions`. Hành động `notify_low_oxygen` (tên hành động của manifest không nhận dấu `-`) do web gọi sau khi người duyệt, bằng token của `dxos-apps-actor`. Danh tính người duyệt nằm ở ba header `X-Dxos-Acting-Sub`, `-Role`, `-Htx`; app chỉ đọc chúng khi `azp` của token là `dxos-apps-actor` và vai là `manager` hoặc `officer` (như `read_claims` của app kit). Gọi trực tiếp hành động bằng token người dùng bị từ chối (403). Hành động gửi một thông báo cho cả quản lý và cán bộ (một lời gọi, không kèm đường dẫn).

## Cấu hình

| Biến | Ý nghĩa |
| --- | --- |
| `DXOS_APP_GATEWAY_SECRET` | khoá của app (`./dxos` ghi vào tệp env); thiếu thì từ chối mọi request trừ `GET /healthz` |
| `DXOS_APP_DB_URL` | URL PostgreSQL của role `app_shrimp_farm`; app đặt `search_path` về schema của mình |
| `DXOS_CORE_INTERNAL_URL` | địa chỉ lõi, mặc định `http://apisix:9081` |
| `DXOS_PUBLIC_BASE_URL` | từ lõi v1.29.0 `./dxos` đặt biến này cho mọi app (lấy từ `AUTH_URL` của web); tuỳ chọn, gốc địa chỉ công khai của hệ thống: `http` hoặc `https`, có máy chủ, không đường dẫn, không `?` hay `#` (ví dụ `https://opentea.example.com`); giá trị sai bị bỏ qua và ghi một dòng log. Có thì trang truy xuất vẽ mã QR của chính địa chỉ đó; không có thì trang không hiện mã QR, vì app không biết địa chỉ ngoài của mình (header tới app không mang `Host`) |

## Container

`FROM scratch`, một tệp chạy `/shrimp-farm`, múi giờ nhúng sẵn (`time/tzdata`), `uid 10001`, không ghi tệp nào. Health check của Docker là `["CMD", "/shrimp-farm", "healthcheck"]`: tệp chạy tự gọi `http://127.0.0.1:8080/healthz`.

## Dữ liệu mẫu

`shrimp-farm seed-demo <HTX>` (chạy trong container của app qua `exec` dạng mảng, vì image không có shell; `make demo-seed-shrimp` gọi nó) đăng ký ba ao `A1`, `A2`, `B1` qua lõi ở chế độ app, thêm nhật ký cho ăn 14 ngày và hai lô thu hoạch (mỗi lô có sự kiện kiểm toán), rồi in một dòng tóm tắt. Chạy lại không thêm gì khi HTX đã có nhật ký hoặc lô. Nó không gửi số đo MQTT.

## Kiểm thử

```
cd miniapps/shrimp-farm && go vet ./... && go test ./...
```

- Không cần cơ sở dữ liệu: `Store` và `Core` là interface, test dùng bản giả trong bộ nhớ; câu SQL được kiểm bằng văn bản (hằng số, có tham số, `htx_code = $1`).
- `store_pg_test.go` chạy bản pgx trên Postgres thật khi đặt `SHRIMP_TEST_DB_URL` (chỉ nhận `127.0.0.1` hoặc `localhost`; cần schema `app_shrimp_farm` đã chạy `migrations/001_init.sql`).
- `testdata/qr_vector.svg` là mã QR của một địa chỉ mẫu, đã được đọc ngược bằng một bộ đọc QR độc lập (`gozxing`, ngoài kho) ra đúng địa chỉ đó.
- Go chạy trong container tạm: `docker run --rm -v "$PWD":/src -w /src golang:1.27-alpine go test ./...`.
