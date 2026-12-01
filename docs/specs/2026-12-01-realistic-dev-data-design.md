<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Bộ dữ liệu dev "thật" cho sáu HTX mẫu — thiết kế

- **Trạng thái:** Đã phát hành, 2026-12-01 (sáu HTX, năm module; chạy trên stack dev, 0 dòng mồ côi trên 108 khoá ngoại; bước CI "Demo Data Smoke"). Khác với thiết kế ở mục "Ghi chú sau triển khai" cuối tài liệu. Chủ dự án yêu cầu ("dữ liệu ở dev cần được seed như thực tế … đủ rộng đủ sâu và thật", 2026-12-01) và cho phép làm không cần duyệt từng bước; ông duyệt khi xong.
- **Nền:** `origin/main` = `cef94923` (1.42.0). Dữ liệu tham chiếu do năm agent nghiên cứu thu từ nguồn công khai ngày 2026-12-01 (mỗi ngành một `reference.json`, `SOURCES.md`, `weather.csv`).

## 1. Mục đích

Hôm nay mỗi HTX mẫu chỉ có vài dòng: chè TC có 15 phiếu cân, 3 lô, 6 nhật ký; ST, BT, LN, MX mỗi bên vài ao, vài khối, vài lô. Trang tổng quan, biểu đồ, báo cáo quyết toán, truy xuất, trợ lý AI đều "chạy" nhưng không cho thấy một HTX thật trông thế nào sau một năm.

Mục tiêu: một lệnh dựng **một năm lịch sử** cho sáu HTX mẫu (`TC`, `LB`, `ST`, `BT`, `LN`, `MX`), **rộng** (mọi bảng nghiệp vụ của ngành có dữ liệu), **sâu** (12 tháng, đủ mùa vụ), **thật** (địa danh sau sáp nhập 2025, giống, lịch thời vụ, vật tư được phép dùng và thời gian cách ly, giá theo mùa có nguồn, thời tiết thật từng ngày), và **nhất quán với luật của từng ngành** (không lô thu trong thời gian cách ly, một số đo AWD mỗi thửa mỗi ngày, thức ăn khớp FCR, lô xuất có chiếu xạ khi thị trường đòi).

## 2. Mục tiêu, ràng buộc, ngoài phạm vi

**Ràng buộc:**
- **Không dữ liệu cá nhân thật.** Người (hộ, xã viên) là hư cấu: họ tên ghép từ danh sách họ, tên đệm, tên phổ biến theo vùng (miền Bắc cho TC/LB/LN; miền Nam cho ST/BT/MX, có một phần họ Khmer phổ biến ở Sóc Trăng cũ: Thạch, Sơn, Kim, Lâm, Danh); số điện thoại theo mẫu sẵn có của seed (`0900<HTX><nnnn>`). Tên công ty, nhãn thuốc, giống, địa danh là thật.
- **Có nguồn.** Mọi con số lấy từ `reference.json` của ngành; chỗ thiếu dùng giá trị mặc định ghi trong `platform/demo/reference/<ngành>/defaults.json` kèm lý do và `confidence: low`, không bịa im lặng.
- **Tái lập được.** Cùng mã nguồn, cùng ngày neo → cùng dữ liệu (`random.Random` theo `<HTX>:<seed>`). Ngày neo mặc định là hôm nay theo giờ Việt Nam; lịch sử phủ 365 ngày trước đó.
- **Chạy lại an toàn, gỡ được.** Chạy lần hai không thêm gì; `--reset` xoá đúng những dòng bộ sinh đã tạo (theo quy ước khoá, mục 4.3), không đụng dữ liệu người dùng hay seed demo cũ.
- **Chỉ dev và CI.** Không chạy trên VPS demo trong việc này (chủ dự án: kiểm thật ở dev trước).
- **Không đi qua API nghiệp vụ.** API chỉ cho ghi lùi 3–7 ngày, nên không thể dựng một năm lịch sử. Bộ sinh ghi thẳng SQL trong từng giao dịch, và tự giữ luật của ngành (mục 5). Hệ quả có chủ ý: lịch sử không có dòng `audit.events` (nhật ký kiểm toán chỉ có thao tác từ lúc chạy trở đi); ghi rõ trong tài liệu.

**Ngoài phạm vi:** dữ liệu chat, thông báo, đề xuất AI cũ; ảnh minh hoạ (không có ảnh thật hợp lệ bản quyền); đổi schema hay plugin; số đo MQTT qua broker (số đo cảm biến được ghi thẳng vào bảng đo).

## 3. Các cách đã cân nhắc

1. **Một bộ sinh Python trong `dxos-cli`, ghi SQL trực tiếp** (chọn). Một chỗ, một ngôn ngữ, chạy trong container `dxos-cli` đã có quyền vào DB và thấy repo ở `/repo`; CI chạy được ngay sau các seed demo. Rủi ro: lệch schema khi plugin đổi bảng → chặn bằng chạy trong job CI `sector-acceptance` và kiểm bất biến bằng SQL.
2. Mở rộng từng seed hiện có (TS `demo-seed.ts`, `seed-demo` Go của bốn plugin): đúng chủ sở hữu từng bảng, nhưng năm chỗ, ba ngôn ngữ, và dữ liệu tham chiếu phải chép vào từng nơi. Loại.
3. Nhập lùi qua API/biểu mẫu: bị cửa sổ ngày chặn, không có lịch sử. Loại.

## 4. Thiết kế

### 4.1 Dữ liệu tham chiếu trong repo

`platform/demo/reference/<sector>/` với `sector` ∈ `tea`, `shrimp`, `dragon-fruit`, `lychee`, `rice`:
- `reference.json`, `SOURCES.md`: bản nghiên cứu ngày 2026-12-01 (giữ nguyên nội dung; sửa lỗi JSON nếu có).
- `weather.csv`: Open-Meteo, CC BY 4.0 (ghi công trong `SOURCES.md`; REUSE: thêm `LICENSES/CC-BY-4.0.txt` và chú thích trong `REUSE.toml`).
- `defaults.json`: các giá trị bộ sinh cần mà nghiên cứu để trống, mỗi giá trị có `value`, `why`, `confidence`. Đã biết phải có: PHI của thanh long và vải thiều (thực hành: ngừng phun ≥ 15 ngày trước thu, `confidence: low`), PHI lúa (`phi_policy` của nghiên cứu), lịch lứa chè (30–35 ngày, tháng 3–10, lứa đông), tỷ lệ chè tươi/khô (5:1, khoảng 4.5–6), số hộ mỗi HTX (mục 4.2), chuỗi giá theo tháng nội suy giữa các điểm có ngày.

### 4.2 Quy mô (mỗi HTX)

| HTX | Ngành | Hộ | Đơn vị sản xuất | Lịch sử chính |
|---|---|---|---|---|
| TC Tân Cương | chè | 60 | 1–3 thửa/hộ, 0,2–1,2 ha | 7–8 lứa/năm, phiếu cân chè tươi theo lứa, giá ngày theo hạng, mẻ sao, lô, chứng nhận VietGAP, đơn bán, ứng vật tư, quyết toán theo tháng, nhật ký canh tác và phun có PHI, thời tiết |
| LB La Bằng | chè | 45 | như TC | như TC, có diện tích hữu cơ |
| ST Long Phú | tôm | 24 | 2–4 ao/hộ, 3.000–4.700 m² | 2–3 vụ/năm, con giống có kiểm dịch, cho ăn theo sinh khối và FCR, sự cố bệnh theo mùa, thu hoạch theo cỡ con/kg, số đo DO/pH/độ mặn/nhiệt 21 ngày gần nhất theo giờ |
| BT Hàm Thuận Nam | thanh long | 35 | vườn 0,5–2 ha, ~1.100 trụ/ha | chu kỳ ra hoa, chong đèn (kWh), phiếu nhập theo hạng, giá ngày, lô xuất theo thị trường (Mỹ chiếu xạ 400 Gy, Nhật/Hàn/Đài xử lý hơi nước), mã vùng trồng, kho lạnh |
| LN Phượng Sơn | vải thiều | 40 | 1–3 khối/hộ | phun theo mùa có PHI, lô thu tháng 5–7 (sớm/chính vụ), lô xuất có chiếu xạ cho Mỹ/Úc, giá 2025–2026 có nguồn |
| MX Ngọc Tố | lúa–tôm | 30 | 1–2 thửa/hộ, 1–3 ha | một vụ lúa ST25 (sạ 9–11, thu 12–3) sau vụ tôm, giai đoạn, vật tư, AWD theo ngưỡng −15 cm (ngập lúc trổ), lô thu |

Hộ, tài khoản demo sẵn có (`hh_*_1` gắn với `farmer_*`) được giữ; bộ sinh thêm hộ mới.

### 4.3 Khoá và chạy lại

- Mọi dòng bộ sinh tạo có khoá nhận ra được: id dạng `rd_<htx>_<bảng>_<n>` ở bảng có id chuỗi; mã nghiệp vụ có tiền tố riêng không trùng seed demo (ví dụ khối `K01…`, thửa `T01…`, ao `A01…`) ở bảng khoá theo mã; bảng khoá bigserial ghi dấu ở cột ghi chú/nguồn nếu có, nếu không thì theo khoá ngoại tới dòng của bộ sinh.
- Chạy lại: mỗi HTX một giao dịch; nếu đã có hộ `rd_<htx>_hh_*` thì bỏ qua HTX đó (in "đã có, không thêm gì").
- `--reset <HTX>` xoá theo đúng quy ước trên, theo thứ tự khoá ngoại, trong một giao dịch.

### 4.4 Lệnh

`./dxos demo data [HTX…] [--reset] [--seed N] [--anchor YYYY-MM-DD]` (mặc định cả sáu HTX có trong DB; bỏ qua HTX chưa có, plugin chưa cài cho HTX đó thì in lý do và bỏ qua phần ngành). Chạy trong `dxos-cli` (`python -m dxos_cli demo-data …`). `make demo-data` gọi lệnh đó. Bộ sinh in tổng số dòng theo bảng.

Mã nguồn: `platform/cli/dxos_cli/demo_data/` với `common.py` (seed ngẫu nhiên, ngày Việt Nam, tên người, thời tiết, chuỗi giá, khoá) và một module mỗi ngành (`tea.py`, `shrimp.py`, `dragon_fruit.py`, `lychee.py`, `rice.py`). Mỗi module đọc tên bảng và cột từ migration của plugin / schema Prisma hiện có — không đổi schema.

## 5. Luật bộ sinh phải giữ (kiểm bằng test và SQL)

- **Chè:** không phiếu cân/lô từ thửa có nhật ký phun còn trong PHI của thuốc; phiếu cân chỉ trong tháng có lứa; giá phiếu = giá ngày của hạng; mẻ sao dùng tỷ lệ tươi/khô; lô truy xuất về mẻ và thửa; quyết toán khớp tổng phiếu trừ ứng.
- **Tôm:** vụ ≤ thời gian nuôi tham chiếu; thức ăn theo sinh khối và FCR trong khoảng tham chiếu; cỡ thu khớp ngày nuôi; số đo trong khoảng bình thường trừ vài đợt cảnh báo có lý do (mưa lớn, nắng nóng theo `weather.csv`); thuốc có thời gian ngừng trước thu.
- **Thanh long:** phun ngừng ≥ PHI (mặc định 15 ngày) trước phiếu nhập; lô xuất Mỹ có chiếu xạ ≥ 400 Gy; mã vùng trồng hợp lệ.
- **Vải thiều:** luật PHI của plugin (lô chỉ khi `harvested_on ≥ max(sprayed_on + phi_days)`), cờ vi phạm = không; lô xuất Mỹ/Úc có hồ sơ chiếu xạ; lô thu chỉ tháng 5–7.
- **Lúa:** một số đo AWD mỗi thửa mỗi ngày; giai đoạn trổ bông giữ ngập; vụ đóng không có ghi mới; lô sau giai đoạn chín.
- **Chung:** mọi dòng có `htx_code` đúng HTX; không dòng nào trỏ chéo HTX; giá nằm trong khoảng tham chiếu ± biên độ ghi trong `defaults.json`.

## 6. Kiểm thử

- `pytest platform/cli/tests/test_demo_data*.py` không cần DB: tái lập (cùng seed → cùng kết quả), các luật mục 5 trên dữ liệu sinh ra trong bộ nhớ, tên người không lấy từ danh sách người thật (chỉ từ danh sách thành phần tên).
- Job CI `sector-acceptance`: sau các seed demo, chạy `./dxos demo data`, rồi một bước SQL kiểm số dòng tối thiểu từng bảng chính và các bất biến mục 5; chạy lần hai không đổi số dòng; `--reset` một HTX về đúng số dòng trước khi sinh. Thời gian thêm đo được ghi vào `docs/dev-setup.md`.
- Dev: chạy trên stack dev của chủ dự án, đếm dòng, mở các trang chính của từng HTX (tổng quan, biểu đồ, quyết toán, truy xuất) bằng trình duyệt headless trên máy tính và điện thoại.

## 7. Phần để người làm quyết

Cấu trúc chi tiết từng module, cách nội suy giá giữa các điểm, phân phối diện tích, tên module con — miễn giữ ràng buộc mục 2, luật mục 5 và lệnh mục 4.4.

## Ghi chú sau triển khai

Chỗ mã khác thiết kế:

- **Chỉ dev và CI, kiểm bằng mã chứ không chỉ bằng lời** (xem lại sau review PR #191): cần người gọi chủ ý đặt `DXOS_ALLOW_DEMO_DATA=1` trên dòng lệnh (`make demo-data` và smoke CI tự đặt; compose mặc định `0`, vì `./dxos` chỉ dùng compose dev kể cả trên stack phát hành), từ chối cơ sở dữ liệu có HTX ngoài sáu HTX mẫu, từ chối ngày neo ở tương lai, in tên cơ sở dữ liệu trước khi ghi, khoá tư vấn mỗi HTX, lỗi một HTX không dừng các HTX khác.
- **Tắt trigger bằng `session_replication_role = replica`** trong giao dịch của từng HTX (bắt buộc superuser, không có thì dừng; trước khi chốt, ghi và xoá đều đếm dòng mồ côi của mọi khoá ngoại và huỷ nếu có thêm): lịch sử không có `audit.events`, không có sự kiện hộp thư đi (kể cả `pending_events` của thanh long, do mã plugin ghi chứ không do trigger, nên bộ sinh không ghi bảng đó) và khoá ngoại không được cơ sở dữ liệu kiểm trong lúc ghi; `Plan.validate()` kiểm trước.
- **Khoá `rd_<HTX>_...` chỉ dùng được ở bảng có cột khoá.** Bảng của plugin khoá bằng uuid dùng **uuid đánh dấu đủ dạng** (`marker_uuid`) và `TableSpec.reset_where`; số đo cảm biến và giá thanh long mang **thời điểm đánh dấu** `2000-01-01` ở `ingested_at` và `updated_at`. `--reset` chỉ chạy khi HTX đã có hộ do bộ sinh tạo (hoặc `--force-reset`).
- **Dòng danh mục dùng chung** (thị trường, hạng quả, kênh, trại giống, thuốc thú y, kho lạnh, tài sản cảm biến, thuốc BVTV của vải, mùa vụ lúa) vào bằng `conflict_skip` và `keep_on_reset`: không bao giờ bị xoá, vì người dùng hoặc seed cũng sở hữu chúng và không có cột để đánh dấu; không còn xoá theo danh sách mã. Bộ đếm lô của thanh long không được ghi, lô sinh ra đánh số từ 501 trong ngày (lô tôm cũng vậy).
- **Lúa:** vụ `LT2526` bắt đầu trước cửa sổ 365 ngày (số đo từ 2025-09-11), vì vụ sạ 9-11 phải có mặt từ đầu.
- **Vải thiều:** không có lần phun sau thu hoạch (phun chỉ trước thu và giữ đúng PHI); lô thu chỉ tháng 5-7.
- **Thanh long:** lược đồ không có cột chiếu xạ, nên liều 400 Gy của lô Mỹ chỉ nằm trong chữ của `box_spec`; mọi phiếu không hủy cũ hơn ba ngày đều vào mẻ đóng gói của đúng thị trường (kể cả nội địa).
- **Số đo cảm biến** (ao tôm, kho lạnh) chạy tới giờ hiện tại khi ngày neo là hôm nay theo giờ Việt Nam; ngày neo cố định trong quá khứ thì không đọc đồng hồ và kết quả luôn như nhau.
- Tệp chứng nhận, ảnh báo bệnh và tệp mã vùng trồng không có tệp thật trong kho đối tượng.

Giá trị mặc định độ tin cậy thấp (`defaults.json`, `confidence: low`) cần thay khi có số thật:

- **PHI của vải thiều, thanh long và lúa**: nghiên cứu không tìm được thời gian cách ly cho từng thuốc; thanh long dùng 15 ngày cho mọi thị trường và 21 ngày cho EU (theo tập quán ngừng phun trước thu và khoảng EU của seed demo), vải thiều và lúa theo chính sách ghi trong `defaults.json` của từng ngành.
- Tỉ lệ nhiều giá trị khác (giá xuất khẩu của thanh long, thời gian cách ly của thuốc thú y tôm trừ doxycycline, tên trại giống) cũng ghi `low`; xem lý do ngay trong tệp.
