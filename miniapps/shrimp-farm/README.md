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
├── canals.go plans.go       # tuyến kênh và lịch thả giống (0.2.0)
├── seed.go                  # trại giống, giấy kiểm dịch, lô giống và chốt Seed Gate (0.3.0)
├── health.go                # danh mục thuốc, nhật ký ao, báo bệnh, khuyến cáo tuyến kênh (0.4.0)
├── sales.go                 # lịch thu, bán chung, báo giá theo cỡ, phiếu cân, xác nhận kép (0.5.0)
├── reminders.go             # nhắc mốc giám sát và lịch thu trong thời gian ngưng thuốc (0.6.0)
├── templates/*.html         # html/template, tiếng Việt
├── migrations/001_init.sql  # ponds, feedings, harvests (mọi bảng có htx_code)
├── migrations/002_canals_and_plans.sql  # canal_routes, cột mới của ponds, crop_plans (0.2.0)
├── migrations/003_seed_batches.sql      # hatcheries, quarantine_certs, seed_batches (0.3.0)
├── migrations/004_pond_health.sql       # aquaculture_drugs, pond_events, disease_incidents, water_advisories (0.4.0)
├── migrations/005_harvest_sales.sql     # harvest_schedules, lot_rfqs, lot_rfq_items, buyer_quotes, weigh_tickets (0.5.0)
└── *_test.go                # go test ./...
```

## Chức năng

| Route (sau `/apps/shrimp-farm`) | Vai | Việc |
| --- | --- | --- |
| `/ponds`, `/ponds/<mã>` | trưởng HTX, cán bộ, nông hộ xem; trưởng HTX và cán bộ thêm, sửa, ngừng | Ao đăng ký làm thực thể `pond` của lõi. Trang ao hiện số đo mới nhất và 24 giờ qua; DO dưới 4 mg/L là cảnh báo, pH ngoài 7,5 đến 8,5 là chú ý |
| `/canals` | trưởng HTX, cán bộ | Tuyến kênh cấp nước: mã, tên, vùng triều, tình trạng lấy nước (Mở, Khuyến cáo, Chặn do dịch) và các ao đang gắn với tuyến. Thêm hoặc sửa theo mã |
| `/plans` | cả ba vai xem; trưởng HTX và cán bộ xếp và huỷ | Lịch thả giống: mỗi lịch là một vụ (ao thâm canh) hoặc một đợt thả bổ sung (ao quảng canh cải tiến), gồm mã vụ, ngày bắt đầu và kết thúc lấy nước (tối đa 30 ngày), ngày thả, số giống. **Hai lịch còn hiệu lực trên cùng tuyến kênh không được có ngày lấy nước chung** (tính cả hai đầu); ao chưa gắn tuyến kênh không xếp lịch được. Bảng "Nhu cầu giống theo vụ" cộng số giống của các lịch đã xếp theo mã vụ |
| `/hatcheries` | trưởng HTX, cán bộ | Trại giống: mã, tên, địa chỉ, số giấy phép, đã duyệt chưa, số lô và tỉ lệ sống trung bình của các lô đã ghi kết quả. **Chỉ trưởng HTX duyệt được trại**; cán bộ sửa thì giữ nguyên trạng thái duyệt, trại mới bắt đầu ở "chưa duyệt" |
| `/certificates` | trưởng HTX, cán bộ | Giấy kiểm dịch: chọn trại đã duyệt, số giấy, ngày cấp (trong vòng một năm), ảnh JPEG/PNG/WebP hoặc PDF tối đa 10 MB (loại tệp xét theo byte, không theo tên). App gửi tệp lên kho tệp của lõi (`POST /files` rồi `PUT /files/content`), lõi quét virus. Danh sách hỏi lõi kết quả quét của từng giấy (Đang quét, Sạch, Bị cách ly); giấy đã sạch có nút "Mở tệp" (app đọc tệp qua `GET /files/content` rồi trả về dạng tệp tải xuống) |
| `/seed-batches` | cả ba vai xem; trưởng HTX và cán bộ nhập và ghi tỉ lệ sống | Lô giống: ao đang nuôi, lịch thả đang xếp của chính ao đó (tuỳ chọn), trại đã duyệt, giấy kiểm dịch của đúng trại đó, ngày thả (từ 60 ngày trước tới hôm nay), số giống, cỡ, SPF. **Seed Gate:** khi lưu, app hỏi lõi kết quả quét của giấy ngay lúc đó; chỉ `clean` mới lưu, `pending` và `quarantined` là 422, lõi không trả lời là 502. Cuối vụ ghi tỉ lệ sống (0 đến 100, nhận dấu phẩy) để chấm điểm trại |
| `/drugs` | trưởng HTX, cán bộ | Danh mục thuốc: tên, hoạt chất, số ngày ngưng thuốc (0 đến 365). Chỉ trưởng HTX duyệt; chỉ thuốc đã duyệt ghi được vào nhật ký ao |
| `/pond-log` | cả ba vai; nông hộ chỉ thấy và ghi ao của hộ mình | Nhật ký ao: bón vôi, chế phẩm, lấy nước, xả nước, dùng thuốc, việc khác; ngày từ 7 ngày trước tới hôm nay. Dòng không sửa được, chỉ thêm một dòng đính chính (nút "Đính chính" ở mỗi dòng). Cán bộ ghi cho ao có hộ thì dòng được đánh dấu "ghi hộ". **Dùng thuốc** giữ số ngày ngưng thuốc của thuốc lúc ghi; ngày hết ngưng thuốc của ao được tính lại từ mọi dòng thuốc chưa bị đính chính (ngày dùng cộng số ngày, lấy ngày muộn nhất). **Biosecurity Gate:** ao có báo bệnh chưa đóng không ghi được "xả nước" (409); ao trên tuyến đang "Chặn do dịch" không ghi được "lấy nước" (409) |
| `/incidents` | cả ba vai báo; nông hộ chỉ thấy báo bệnh ao của hộ mình; trưởng HTX và cán bộ đóng | Báo tôm bất thường: dấu hiệu, bệnh nghi ngờ, đã khai báo thú y chưa, tối đa 3 ảnh JPEG/PNG/WebP (mỗi ảnh 10 MB, gửi lên kho tệp của lõi). Lưu báo bệnh khoá xả nước của ao (`disease_lock`) tới khi mọi báo bệnh mở của ao được đóng. Thông báo: trưởng HTX và cán bộ nhận tên ao và dấu hiệu; hộ của các ao khác trên cùng tuyến nhận cảnh báo **không nêu tên ao hay tên hộ** |
| `POST /advisories` | trưởng HTX, cán bộ (form ở trang Tuyến kênh) | Khuyến cáo theo tuyến (thường từ kết quả quan trắc của Chi cục): tình trạng lấy nước mới, nội dung, nguồn. Lưu xong đổi tình trạng lấy nước của tuyến và báo cho mọi hộ có ao trên tuyến |
| `/harvest-schedules` | cả ba vai xem (nông hộ chỉ ao của hộ mình); trưởng HTX và cán bộ báo thu và huỷ | Báo thu: ao, ngày thu dự kiến (hôm nay tới 180 ngày), sản lượng (kg, tối đa 3 chữ số thập phân), cỡ dự kiến. **Khoá đỏ, điểm xếp lịch:** ngày thu không được nằm trong thời gian ngưng thuốc của ao (409) |
| `/lots`, `/lots/<id>` | cả ba vai xem lô có ao của mình; trưởng HTX và cán bộ gom lô, ghi giá, cân, đóng lô; chỉ trưởng HTX chọn thương lái | Bán chung: gom các lịch "đã báo thu" thành một lô (mỗi lịch chỉ ở một lô, gom có khoá dòng). Ghi báo giá của nhiều thương lái theo khoảng cỡ (con/kg; một thương lái không có hai khoảng chồng nhau); giá công khai cho xã viên có ao trong lô. Trưởng HTX chọn thương lái. **Phiếu cân:** ao của lô, cân tổng, % trừ băng đá (0 đến 30), cỡ đếm được; giá lấy từ khoảng cỡ của thương lái đã chọn; cân tịnh và thành tiền tính bằng số nguyên gam và đồng (làm tròn nửa lên). **Khoá đỏ, điểm cân:** ao còn ngưng thuốc hôm nay thì không lập phiếu. Xã viên xác nhận phiếu của ao mình; cán bộ xác nhận hộ thì ghi rõ "xác nhận hộ". Phiếu chưa đủ hai xác nhận thì huỷ được và lập lại. **Đóng lô:** mọi phiếu chưa huỷ phải đủ hai xác nhận (xác nhận kép, 409) và không ao nào còn ngưng thuốc (409); mỗi ao thành một lô thu hoạch (`harvests.rfq_id`, cân là tổng cân tịnh, cỡ là trung bình theo cân) có trang truy xuất và sự kiện kiểm toán. Đóng lại sau lỗi kiểm toán không tạo lô trùng (chỉ mục duy nhất theo lô bán chung và ao) |
| `/public/<HTX>/ticket/<mã>` | thương lái, không cần tài khoản | Trang phiếu cân cho thương lái: ao, cân, băng đá, cỡ, giá, thành tiền, không tên người; nút xác nhận. Mã là 128 bit ngẫu nhiên, chỉ phiếu chưa huỷ mới mở được. Trang lô hiện link này và mã QR của nó (khi có `DXOS_PUBLIC_BASE_URL`) để thương lái quét tại bờ |
| `/feedings` | cả ba vai | Nhật ký cho ăn. Sửa tại chỗ chỉ trong ngày ghi (giờ Việt Nam); sau đó chỉ thêm dòng đính chính. Nông hộ chỉ sửa hoặc đính chính dòng của mình |
| `/harvests` | trưởng HTX, cán bộ | Tạo lô `<HTX>-<YYYYMMDD>-<n>` (n đếm từ 1 theo HTX và ngày thu). Mỗi lô ghi `HARVEST_RECORDED` vào chuỗi kiểm toán, chủ thể `lot:<mã lô>`. Lưu xong quay về danh sách, nơi lô mới có đường dẫn "Trang công khai" |
| `/public/<HTX>/lot/<mã lô>` | công khai | Trang truy xuất: ao, ngày thu, khối lượng, cho ăn 30 ngày trước, mã băm sự kiện, "Chuỗi kiểm toán còn nguyên" hoặc "có vấn đề", mã QR. Không hiện tên người, không hiện tên ao |
| `/agent/pond-watch` | token `agent` | Worker mỗi 30 phút: trung bình DO 60 phút gần nhất dưới 4 mg/L thì gợi ý `notify_low_oxygen`, rồi gợi ý `notify_pond_reminder` cho mốc giám sát và lịch thu vướng ngưng thuốc. Còn được agent gọi ngay khi lõi báo số đo oxy dưới 4 mg/L (`?subject=pond:<mã>`): xét số đo mới nhất của ao đó trong 60 phút, không lấy trung bình. Cần lõi từ 1.35.0. Chỉ gợi ý |
| `/agent/actions/notify-low-oxygen` | token của `dxos-apps-actor` | Sau khi người duyệt: báo quản lý và cán bộ qua API thông báo của lõi |
| `/agent/actions/notify-pond-reminder` | token của `dxos-apps-actor` | Sau khi người duyệt: kiểm lại lý do nhắc việc, báo quản lý, cán bộ và hộ nuôi của ao |
| `/agent/actions/record-feeding` | token của `dxos-apps-actor` (người duyệt là trưởng HTX hoặc cán bộ) | Từ 0.3.0, sau khi người duyệt một bản nháp của xã viên: ghi một dòng `feedings` với người ghi là người gửi (`X-Dxos-Requested-By-*`, không phải người duyệt) và ngày cho ăn là ngày Việt Nam của `X-Dxos-Requested-At`. Thiếu người gửi thì 400 "Thiếu người ghi nhật ký."; ao không có hoặc đã ngừng nuôi thì 400; `amount_kg` trên 200 cũng 400 kèm lý do của chặn ("Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg."), vì app tự kiểm lại luật của mình. Cần lõi từ 1.36.0 |
| `/agent/checks/pond_active` | token của `dxos-apps-actor` (mọi vai) | Từ 0.3.0, kiểm của `record_feeding`: `?pond_code=` trả `{ok: true}` hoặc `{ok: false, reason_vi: "Ao <mã> không có hoặc đã ngừng nuôi."}`; chỉ đọc |
| `/dashboards/overview` | trưởng HTX, cán bộ | Thẻ: ao đang nuôi, ao cần chú ý, thu hoạch tháng này (kg), lô tháng này |

Địa chỉ công khai có HTX ngay sau `/public/` vì web proxy chỉ phục vụ trang công khai của HTX đã bật app (`docs/miniapps.md`, mục 2).

**Số đo.** Thiết bị xuất bản `htx/<mã HTX>/pond/<mã ao>/<cảm biến>` với `{"value": 5.2, "ts": "<ISO 8601 có múi giờ>"}`. Cảm biến: `dissolved_oxygen` (0 đến 20 mg/L), `ph` (0 đến 14), `salinity` (0 đến 50 ppt), `water_temp` (0 đến 45 °C). Ao phải đăng ký trước (trang Ao nuôi hoặc `seed-demo`).

**Giới hạn và độ bền.** Mỗi request có một hạn chót cho cả lời gọi lõi và truy vấn (8 giây cho trang, 12 giây cho worker). Trang ao đọc bốn cảm biến cùng lúc; worker đọc tối đa 4 ao cùng lúc và trả 502 khi không đọc được ao nào (lỗi một phần thì bỏ qua ao đó và ghi log). Số đo chỉ được đánh giá khi mới hơn 60 phút; cũ hơn thì hiện "Số đo cũ", chưa có thì "Chưa có số đo". Kết quả kiểm chuỗi của một lô được nhớ 60 giây (tối đa 500 lô) để lượt xem công khai không tốn lời gọi lõi nào. Lô và sự kiện kiểm toán của nó được lưu trong một giao dịch: ghi kiểm toán lỗi thì không có lô nào được lưu. Token của agent và token của `dxos-apps-actor` (nhận ra qua vai `agent` và `azp`) chỉ được nhận ở route của chúng, không ở trang của người dùng.

**Trang công khai lộ gì.** Mã lô `<HTX>-<YYYYMMDD>-<n>` đánh số tuần tự nên đoán được. Với mỗi HTX đã bật app, ai biết mã đều đọc được mã ao, ngày thu, khối lượng, cỡ tôm, các dòng cho ăn chưa bị đính chính, mã băm sự kiện và kết quả kiểm chuỗi; không có tên người hay tên ao.

**Nhắn một câu là ghi nhật ký (từ 0.3.0).** Hành động `record_feeding` khai `origins: [user]`, nên trên Telegram trưởng HTX, cán bộ và nông hộ ST chỉ cần nhắn "ao A1 cho ăn 12 kg thức ăn số 2" (hoặc gửi ảnh kèm chú thích đó). Trợ lý tách ao, loại thức ăn và số kg; trường nào thiếu được hỏi lại, ảnh là tuỳ chọn. Số kg là số nguyên từ 1, và trên 200 kg bị chặn ngay với lời giải thích "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg." (con số chặn lỗi gõ thêm số 0, không thay cho định mức). Người duyệt (trưởng HTX hoặc cán bộ) bấm duyệt một chạm; người gửi nhận "Đã ghi: …". Trưởng HTX tự gửi và tự duyệt được vì việc này `low`, không `money`, không `food_safety`.

**Worker không tự làm gì.** `pond-watch` lấy HTX từ claim `htx_code` của token agent, gọi lõi ở chế độ app (`X-Dxos-Htx`) để đọc số đo, và chỉ trả `suggestions`. Hành động `notify_low_oxygen` (tên hành động của manifest không nhận dấu `-`) do web gọi sau khi người duyệt, bằng token của `dxos-apps-actor`. Danh tính người duyệt nằm ở ba header `X-Dxos-Acting-Sub`, `-Role`, `-Htx`; app chỉ đọc chúng khi `azp` của token là `dxos-apps-actor` và vai là `manager` hoặc `officer` (như `read_claims` của app kit). Gọi trực tiếp hành động bằng token người dùng bị từ chối (403). Hành động gửi một thông báo cho cả quản lý và cán bộ (một lời gọi, không kèm đường dẫn).

## Thông tin ao từ 0.2.0 (spec 2026-11-30, Q0 và Q1)

Trang ao có thêm: hình thức nuôi (`THAM_CANH` hoặc `QCCT`), tuyến kênh, hộ nuôi, mã đăng ký nuôi trồng thủy sản và VietGAP. Ao của 0.1.0 được coi là thâm canh, chưa gắn tuyến và hộ.

- **Hộ nuôi** là `core.households.id`. App đọc danh sách nông hộ qua `http://apisix:9081/api/data/graphql` bằng token của người dùng (và vai cao nhất của họ trong header `X-Hasura-Role`), không gửi khoá của app; Hasura chỉ trả hộ của HTX trong token. Hộ được chọn phải có trong danh sách đó. Khi lõi không trả lời, form không hiện ô hộ nuôi và ao giữ hộ đang có.
- **Đổi tuyến kênh** bị từ chối (409) khi ao còn lịch thả đã xếp mà chưa lấy nước xong: lịch đó sẽ sang tuyến mới mà không được kiểm tra trùng ngày.
- **Form cũ** (không có trường ẩn `facts`) chỉ đổi tên và diện tích; ao giữ mọi thông tin khác.
- `disease_lock` và `withdrawal_until` có cột và hiện trên trang ao nhưng không form nào ghi; các chốt chặn dùng chúng (khoá xả nước, khoá đỏ 3 điểm) đến ở bản sau cùng báo bệnh và nhật ký thuốc.
- **Kiểm tra trùng lịch an toàn khi lưu cùng lúc:** lưu một lịch khoá hàng của tuyến kênh trong giao dịch (`SELECT ... FOR UPDATE`), nên hai lịch cùng tuyến lưu cùng lúc được kiểm lần lượt.

## Giống và giấy kiểm dịch từ 0.3.0 (spec 2026-11-30, Q2)

- **Cần lõi có `PUT /files/content` và `GET /files/content`** (cùng PR này). App trong `dxos-apps-net` không tới được `upload_url` của `POST /files`, nên gửi nội dung tệp qua cổng; khi mở tệp, app đọc byte qua cổng và trả về dạng tệp tải xuống, vì web không cho trang của app chuyển hướng ra địa chỉ S3. Manifest khai `requires.core: ">=1.38.0"`, bản đầu có API này, nên CLI từ chối cài trên lõi cũ hơn; nếu lõi vẫn thiếu route (lùi web về 1.37.x), tải giấy kiểm dịch và ảnh báo bệnh báo "Lõi chưa nhận tệp" (502).
- Kết quả quét không lưu trong app: mỗi lần hiện danh sách giấy và mỗi lần lưu lô giống, app hỏi lõi, vì bộ quét có thể cách ly tệp muộn.
- Khoá ngoại của `seed_batches` tới giấy kiểm dịch, lịch thả, trại và ao đều mang `htx_code`, nên một lô không thể trỏ sang dữ liệu của HTX khác dù app có lỗi.
- Hai form nhận tệp: `POST /certificates` được thân tới 10 MB + 64 KB, `POST /incidents` tới 30 MB + 64 KB; mọi route khác vẫn 16 KB.

## Sức khoẻ ao từ 0.4.0 (spec 2026-11-30, Q4 đến Q6)

- **Khoá đỏ, điểm đóng lô:** ao còn trong thời gian ngưng thuốc (hôm nay chưa qua `withdrawal_until`) không tạo được lô thu hoạch (409). Hai điểm còn lại của khoá đỏ (xếp lịch thu, lập phiếu cân) đến cùng lịch thu và phiếu cân ở bản sau.
- **Tài khoản hộ trên ao:** khi trưởng HTX hoặc cán bộ gắn hộ cho ao, app chép mã tài khoản của hộ (`household_user_id`). Cảnh báo trên tuyến dùng các mã này, nên báo bệnh của nông hộ (token chỉ đọc được hộ mình) vẫn tới được các hộ khác. Mã chỉ đổi khi gắn lại hộ.
- Báo bệnh vẫn được lưu và ao vẫn bị khoá khi thông báo không gửi được; trang báo rõ "chưa gửi được thông báo". Ảnh không tải lên được thì không lưu báo bệnh nào.
- Danh mục thuốc trong dữ liệu mẫu là thuốc **Mẫu** (tên có chữ "Mẫu"); danh mục thật và số ngày ngưng thuốc phải lấy từ cơ quan thú y, thuỷ sản.
- Từ 0.6.0, worker `pond-watch` cũng gợi ý nhắc việc (xem "Nhắc việc" dưới).

## Bán chung từ 0.5.0 (spec 2026-11-30, Q7)

- Khoá đỏ giờ đủ ba điểm: xếp lịch thu (ngày thu trong thời gian ngưng thuốc), lập phiếu cân (hôm nay còn trong thời gian ngưng thuốc) và đóng lô (hôm nay **hoặc** ngày thu ghi trên lô còn trong thời gian ngưng thuốc, nên không nhập lùi ngày thu vào khoảng ngưng thuốc được). Lô tạo ở trang Thu hoạch cũng theo điểm đóng lô. Gom lịch thành lô bán chung cũng kiểm lại: ao được ghi thuốc sau khi báo thu mà ngày thu của lô còn trong thời gian ngưng thuốc thì không chào bán được (409). Lúc gom, app khoá dòng ao (`FOR SHARE`), nên dòng thuốc ghi cùng lúc phải chờ.
- Thương lái không có tài khoản trong hệ thống: họ xác nhận bằng địa chỉ riêng của phiếu (mở được với ai có địa chỉ, nên chỉ đưa tại bờ ao). Xã viên xác nhận bằng tài khoản của mình; khi hộ không có tài khoản, cán bộ xác nhận hộ và phiếu ghi rõ điều đó.
- Giao diện là khung chức năng; màn hình phiếu cân trên điện thoại chờ thiết kế.

## Nhắc việc từ 0.6.0 (spec 2026-11-30, mục 4)

Sau các cảnh báo oxy, `pond-watch` thêm gợi ý `notify_pond_reminder` (tối đa 10 gợi ý mỗi lần, cảnh báo oxy đi trước), chỉ đọc bảng của app, không gọi lõi:

- **Mốc giám sát:** ngày thứ 20 và ngày thứ 60 sau lần thả giống mới nhất của ao (mở đầu hai giai đoạn 20 đến 45 và 60 đến 65 ngày). Chỉ gợi ý đúng ngày mở đầu; đối tượng là `<ao>:<lô giống>:<mốc>`, nên với quy tắc 24 giờ của agent mỗi mốc được nhắc một lần. Worker không chạy đúng ngày đó thì mốc ấy không được nhắc.
- **Lịch thu trong thời gian ngưng thuốc:** lịch thu đã báo hoặc đang chào bán trong 14 ngày tới mà rơi vào thời gian ngưng thuốc (thuốc ghi sau khi báo thu). Nhắc lại mỗi ngày cho tới khi lịch được lùi hay huỷ.

Hành động chạy sau khi người duyệt: kiểm lại lý do (lịch đã lùi, dòng thuốc đã đính chính thì 409), báo trưởng HTX và cán bộ, rồi báo hộ nuôi của ao nếu ao có tài khoản hộ (nếu lỗi thì chỉ ghi log, vì văn phòng đã được báo). Lỗi khi đọc bảng để nhắc việc không làm mất cảnh báo oxy.

## Số liệu quý cho trợ lý chiến lược (lõi ≥ 1.45.0)

App khai chỉ tiêu `harvest_kg` (kg, tăng là tốt, cộng dồn) trong `strategy:`. Lõi đọc `GET /internal/reads/quarter-figures?season=YYYY-Qn` qua relay đọc (chỉ token `dxos-apps-actor`, HTX trong `X-Dxos-Htx`, người đăng nhập nhận `403`) và nhận `{"figures": {"harvest_kg": số hoặc null}}`: tổng `weight_kg` của các lô thu hoạch có `harvested_on` trong quý. Quý là nửa mở `[ngày đầu 00:00 +07:00, ngày đầu quý sau)`; `null` khi quý không có dòng nào; `400` khi `season` thiếu hoặc sai khuôn. Không bao giờ đếm dòng của HTX khác.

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

`shrimp-farm seed-demo <HTX>` (chạy trong container của app qua `exec` dạng mảng, vì image không có shell; `make demo-seed-shrimp` gọi nó) lưu hai thuốc mẫu `MAU-A` (đã duyệt, 7 ngày) và `MAU-B` (chưa duyệt), hai trại giống `BL01` (đã duyệt) và `CM02` (chưa duyệt), hai tuyến kênh `K1` (ao `A1`, `A2`) và `K2` (ao `B1`), đăng ký ba ao `A1`, `A2`, `B1` qua lõi ở chế độ app, thêm nhật ký cho ăn 14 ngày và hai lô thu hoạch (mỗi lô có sự kiện kiểm toán), rồi in một dòng tóm tắt. Chạy lại không thêm gì khi HTX đã có nhật ký hoặc lô. Nó không gửi số đo MQTT.

## Kiểm thử

```
cd miniapps/shrimp-farm && go vet ./... && go test ./...
```

- Không cần cơ sở dữ liệu: `Store` và `Core` là interface, test dùng bản giả trong bộ nhớ; câu SQL được kiểm bằng văn bản (hằng số, có tham số, `htx_code = $1`).
- `store_pg_test.go` chạy bản pgx trên Postgres thật khi đặt `SHRIMP_TEST_DB_URL` (chỉ nhận `127.0.0.1` hoặc `localhost`; cần schema `app_shrimp_farm` đã chạy `migrations/001_init.sql`).
- `testdata/qr_vector.svg` là mã QR của một địa chỉ mẫu, đã được đọc ngược bằng một bộ đọc QR độc lập (`gozxing`, ngoài kho) ra đúng địa chỉ đó.
- Go chạy trong container tạm: `docker run --rm -v "$PWD":/src -w /src golang:1.27-alpine go test ./...`.
