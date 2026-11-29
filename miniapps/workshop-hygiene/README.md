<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `workshop-hygiene`: sổ vệ sinh xưởng và hiệu chuẩn cân

Cán bộ HTX ghi bảng kiểm vệ sinh 5 mục cho từng ca, kiểm tra nhanh bàn cân bằng quả cân chuẩn, ghi hiệu chuẩn cân và bảo dưỡng máy sao, vò, sấy; trưởng HTX khai báo thiết bị và cài đặt; sổ in A4 cho đoàn kiểm tra VietGAP, ATTP. Trợ lý (khối `agent`) chỉ đề xuất giao việc nhắc hạn. Thiết kế: `docs/specs/2026-11-29-workshop-hygiene-design.md`. Cách viết một mini-app: `docs/miniapps.md`.

## Trang

| Đường dẫn (dưới `/apps/workshop-hygiene`) | Ai vào | Nội dung |
| --- | --- | --- |
| `/` | `officer`, `manager` | Sẵn sàng kiểm tra: ba đèn (vệ sinh ca hôm nay, bàn cân, máy; mỗi đèn là một liên kết) và số việc cần làm đang mở, lưới 3 ca × đầu/cuối ca của hôm nay, cảnh báo khi hôm nay có lô mới mà chưa có nhật ký đầu ca, việc khắc phục còn mở, thiết bị Vàng hoặc Đỏ |
| `/hygiene?date=YYYY-MM-DD` | `officer`, `manager` | Nhật ký của một ngày: lưới 3 ca × đầu ca, cuối ca |
| `/hygiene/new`, `/hygiene/<id>`, `/hygiene/<id>/correct` | `officer`, `manager` | Ghi nhật ký (ca mặc định theo giờ Việt Nam: trước 11:00 ca sáng, trước 17:00 ca chiều, còn lại ca tối; cuối ca nếu đầu ca đã ghi; không chọn sẵn kết quả nào), xem chi tiết (chuỗi bản sửa, nhãn "ghi muộn"), ghi bản sửa; `POST /hygiene/<id>/items/<mục>/remediate` xác nhận đã khắc phục |
| `/equipment`, `/equipment/<id>` | `officer`, `manager` | Khu vực và thiết bị (màn hình 2): bàn cân (tải, sai số, hiệu chuẩn gần nhất kèm đơn vị và số tem, chu kỳ, hạn, kiểm tra nhanh), máy (chu kỳ, lần bảo dưỡng gần nhất, hạn, vật tư an toàn thực phẩm), khu vực kèm số thiết bị; trưởng HTX thêm hoặc ngừng dùng khu vực ngay tại đây, cán bộ chỉ xem; chi tiết và lịch sử từng thiết bị |
| `/calibration` | `officer`, `manager` | Sổ hiệu chuẩn cân và bảo dưỡng máy (màn hình 4): lịch nhắc xếp theo mức khẩn, kiểm tra nhanh bằng quả cân chuẩn, 20 bản ghi gần đây; các nút ghi mở form với `?back=calibration` và quay lại trang này |
| `/equipment/<id>/check`, `/calibration`, `/maintenance` | `officer`, `manager` | Kiểm tra nhanh và hiệu chuẩn (chỉ cân), bảo dưỡng (chỉ máy) |
| `/records/<check\|calibration\|maintenance>/<id>/correct` | `officer`, `manager` | Bản sửa của một bản ghi thiết bị |
| `/followups`, `POST /followups/<id>/close` | `officer`, `manager` | Việc cần làm (từ đề xuất của trợ lý) và việc đã đóng; đóng việc cần ghi chú |
| `/archive?months=1\|6\|12\|24&equipment=&area=&book=` | `officer`, `manager` | Kho sổ: khung chỉ số OCOP và ghi chú lưu giữ 24 tháng, mọi bản ghi kể cả bản đã được sửa, phân trang 25 dòng; `book` = `hygiene`, `check`, `calibration`, `maintenance` lọc theo loại sổ (cả bản in và CSV) |
| `/archive/print`, `/archive/export.csv`, `/archive/metrics.json` | `officer`, `manager` | Bản in A4 độc lập, CSV (UTF-8 có BOM), chỉ số cho `ocop-dossier` (JSON tải về) |
| `/manage/equipment/new`, `/manage/equipment/<id>/edit`, `POST .../archive` | `manager` | Thêm, sửa, ngừng dùng thiết bị |
| `POST /manage/areas`, `POST /manage/areas/<id>/archive` | `manager` | Thêm, ngừng dùng khu vực (từ trang `/equipment`; lỗi hiện lại trang đó) |
| `/manage/settings` | `manager` | Chu kỳ kiểm tra nhanh (hằng ngày, hằng tuần), bật trang bàn cân cho nông dân |
| `/scales` | `farmer`, `officer`, `manager` | Trạng thái các bàn cân thu mua búp tươi; mặc định tắt |
| `GET /agent/suggestions`, `POST /agent/actions/followup-create` | token `agent`; người duyệt qua `dxos-apps-actor` | Gợi ý "Giao việc" và hành động tạo việc cần làm; lỗi trả JSON `{"message_vi": ...}` |

Mọi thao tác ghi là `POST` và trả 303 về một trang dưới `/apps/workshop-hygiene/`; lỗi nhập hiện ngay dưới ô (trang 400) và giữ giá trị đã gõ. Trang in mở ngoài khung (`target="_top"`).

## Quy tắc

- **Sổ chỉ thêm, không sửa, không xoá.** Trigger trong CSDL chặn `UPDATE` và `DELETE` trên `hygiene_logs`, `hygiene_items`, `remediations`, `scale_checks`, `calibrations`, `maintenance`. Sửa sai là ghi một bản sửa trỏ về bản cũ (`corrects_id`) kèm lý do bắt buộc; mỗi bản chỉ được sửa một lần, sửa tiếp thì sửa bản mới nhất (bản cũ hơn trả 409). Bản in vẫn hiện bản cũ, ghi "(đã được sửa)". Khi sửa nhật ký vệ sinh, xác nhận khắc phục của mục vẫn "Không đạt" được chép sang bản mới.
- Chỉ ghi nhật ký, kiểm tra nhanh, bảo dưỡng cho hôm nay, hôm qua, hôm kia (giờ Việt Nam). Ghi sau ngày làm việc thì có nhãn "ghi muộn". Hiệu chuẩn được ghi ngày cũ (có biên bản) nhưng không ghi ngày tương lai.
- Một nhật ký gốc cho mỗi ngày + ca + đầu/cuối ca. Mục "Không đạt" bắt buộc hành động khắc phục và cần một bước "Xác nhận đã khắc phục" riêng (người, giờ, ghi chú).
- Màu trạng thái: hiệu chuẩn Xanh khi còn hơn 30 ngày, Vàng khi còn từ 0 đến 30 ngày, Đỏ khi quá hạn, chưa có hoặc lần gần nhất không đạt; kiểm tra nhanh Vàng khi chưa kiểm tra trong chu kỳ, Đỏ khi lệch quá sai số; trạng thái cân là mức xấu hơn trong hai. Máy: Vàng khi còn tối đa 7 ngày hoặc chưa ghi lần nào, Đỏ khi quá hạn.
- Thiết bị không xoá, chỉ "ngừng dùng": không còn trong trạng thái, gợi ý và form ghi mới (404), lịch sử còn trong kho sổ. Sai số của thiết bị được chép vào mỗi lần kiểm tra, đổi sau đó không đổi các lần cũ.
- Agent chỉ đề xuất `followup.create`. Khi người duyệt đồng ý, app tạo một việc cần làm và tự kiểm lại như người bấm (khoá, ngày, thiết bị đúng loại và còn dùng, việc trùng đang mở); agent không bao giờ tạo bản ghi vệ sinh hay hiệu chuẩn. Gợi ý: cân còn 4 đến 15 ngày hoặc 0 đến 3 ngày tới hạn hiệu chuẩn, cân quá hạn, chưa có hoặc lần gần nhất không đạt, máy còn tối đa 3 ngày hoặc quá hạn bảo dưỡng, và hôm nay có lô, phiếu cân hoặc mẻ sao mà chưa có nhật ký đầu ca; tối đa 10, quá hạn trước, bỏ qua khi đã có việc đang mở trùng.
- Chỉ số OCOP (365 ngày): ngày sản xuất = ngày có nhật ký hợp ngày tạo lô của lõi (không đọc được lõi thì chỉ tính ngày có nhật ký); ngày đủ sổ = có cả đầu ca và cuối ca, không còn mục không đạt chưa khắc phục.

## Dữ liệu và mạng

- Bảng trong schema `app_workshop_hygiene` (`migrations/001_init.sql`), đều có `htx_code`; mọi truy vấn lọc theo `htx_code` của token. Khoá ngoại gồm cả `htx_code`, nên một HTX không trỏ được sang dòng của HTX khác.
- App đọc `DXOS_APP_DB_URL`; tối đa 8 kết nối cùng lúc, chờ quá 2 giây thì trả 503 "Hệ thống đang bận".
- Lõi đọc qua `http://apisix:9081/api/data/graphql` bằng header `Authorization` và `x-hasura-role` của người gọi, hết giờ sau 5 giây, lỗi nào cũng thành "không đọc được" (trang vẫn 200), và luôn gọi trước khi mở kết nối database: tên HTX (`htx_profiles`), lô hàng (`lots`, trưởng HTX và cán bộ). Gợi ý của agent đọc thêm `fresh_leaf_tickets` và `processing_batches` bằng token `agent` (chỉ đếm). Cột thời gian của lõi là `timestamp` không múi giờ lưu giờ UTC.
- Giao diện: `/dxos-app.css`, không JavaScript, `?theme=light|dark` đi theo mọi link, form và chuyển hướng. Giờ là giờ Việt Nam (UTC+7), ngày `dd/mm/yyyy`; mọi nơi lấy giờ qua `workshop_hygiene/clock.py`.

## Kiểm thử

Cần Docker và image `opentea-dx-os/postgres:local`:

```
cd miniapps/workshop-hygiene
python -m pip install -r requirements-dev.txt
python -m pytest tests -q -W error
```

## Giới hạn của bản 0.1.0

Ảnh hiện trường và ảnh tem; chặn thu mua/đóng lô khi cân quá hạn; điều khiển PLC máy sao; nhật ký ngoài đồng (thuộc lõi); `ocop-dossier` tự đọc chỉ số (hiện tải JSON thủ công); mở quyền Hasura `processing_batches` cho manager/officer.

## Cài, gỡ

```
./dxos install miniapps/workshop-hygiene
./dxos remove workshop-hygiene            # giữ schema và dữ liệu
./dxos remove workshop-hygiene --purge    # xoá cả schema app_workshop_hygiene và role: MẤT TOÀN BỘ SỔ
```

`--purge` xoá luôn các sổ (nhật ký vệ sinh, kiểm tra, hiệu chuẩn, bảo dưỡng và mọi bản sửa). Hãy in sổ hoặc tải CSV trước khi gỡ.
