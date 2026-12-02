<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Hướng dẫn viết mini-app cho DX-OS

Mini-app là một dịch vụ riêng (container, schema Postgres, route gateway) được cắm vào DX-OS bằng một manifest `app.yaml` và lệnh `./dxos`, không sửa và không build lại lõi. Tài liệu này dành cho người viết mini-app. Thiết kế và lý do nằm ở [đặc tả Tầng 3](./specs/2026-11-11-tier3-miniapps-design.md) (kèm "Ghi chú sau triển khai 3") và [ADR 0002](./adr/0002-miniapp-architecture.md).

Các app mẫu trong repo:
- [`miniapps/hello`](../miniapps/hello/README.md): khoảng 80 dòng Python, chỉ dùng thư viện chuẩn, không có database. Nên đọc trước.
- [`miniapps/hello-node`](../miniapps/hello-node/README.md): viết bằng Node.js (chỉ thư viện chuẩn, không có npm), dùng `runtime.healthcheck` và vai `accountant`. Từ 0.2.0 cũng là plugin nghiệm thu của giao thức lõi (§10): đăng ký bể và ghi kiểm toán qua dịch vụ lõi, loại thực thể `sample_tank` nhận số đo MQTT, một workflow n8n. Mẫu cho app không dùng Python.
- [`miniapps/shrimp-farm`](../miniapps/shrimp-farm/README.md): plugin Go đầu tiên và mẫu cho ngành thứ hai (nuôi tôm): chỉ dùng hợp đồng plugin, ao đăng ký làm thực thể `pond` của lõi, số đo MQTT, nhật ký cho ăn, lô thu hoạch ghi vào chuỗi kiểm toán kèm trang truy xuất công khai và mã QR, worker `pond-watch` đề xuất báo oxy thấp, và (từ 0.3.0) hành động `record_feeding`: xã viên nhắn một câu như "ao A1 cho ăn 12 kg thức ăn số 2" trên Telegram, người duyệt bấm một chạm, dòng nhật ký được ghi dưới tên người nhắn. Không khai `pack`, nên bật theo HTX (`./dxos install miniapps/shrimp-farm --htx ST`).
- [`miniapps/dragon-fruit`](../miniapps/dragon-fruit/README.md): plugin Go ngành thứ ba (thanh long xuất khẩu), cùng khuôn `shrimp-farm`: vườn và số trụ, nhiều đợt hoa mở cùng lúc, nhật ký chong đèn, danh mục thị trường, mã vùng trồng (PUC) và cơ sở đóng gói (PHC); bản scan chứng nhận đi qua dịch vụ `files` của lõi (`POST /files`, `PUT /files/content`, chỉ tải về qua `GET /files/content` khi đã quét sạch), tên hộ đọc qua Hasura bằng token người dùng. Không khai `pack` (`./dxos install miniapps/dragon-fruit --htx BT`).
- [`miniapps/lychee-orchard`](../miniapps/lychee-orchard/README.md): plugin Go ngành thứ tư (vải thiều xuất khẩu), cùng khuôn `shrimp-farm`: khối vườn, danh mục thuốc, nhật ký phun, khoá thời gian cách ly dưới khoá dòng khối (ghi lô thu, cờ vi phạm khi phun ghi muộn), lô xuất khẩu có hồ sơ chiếu xạ; kiểm toán trong giao dịch và sự kiện `export_batch.closed`; nông hộ chỉ ghi phun trên khối của hộ mình; hai hành động có người duyệt `record_harvest_lot` và `notify_phi_ending` (`food_safety`, không tự chạy), worker `phi-watch`, kiểm `phi_clear`, bảng số liệu và `seed-demo LN`. HTX mẫu `LN` do `make demo-seed-lychee` dựng (xem docs/dev-setup.md); nghiệm thu bằng `platform/tests/smoke-sectors.sh` và truyện `lychee-orchard.spec.ts` trong job CI `sector-acceptance`.
- [`miniapps/rice-coop`](../miniapps/rice-coop/README.md): plugin Go ngành thứ năm (lúa gạo), cùng khuôn `shrimp-farm`: thửa ruộng (hình thức luân canh lúa–tôm chỉ là mã chữ nối tới ao của `shrimp-farm`), vụ có khung xuống giống và lịch thời vụ sáu mốc tính từ ngày sạ, nhật ký vật tư, số đo mực nước AWD mỗi thửa một số đo mỗi ngày kèm ảnh ống đo tuỳ chọn qua dịch vụ `files` của lõi (chỉ mở khi đã quét sạch; số đo không sửa, không xoá), lô thu hoạch ghi kiểm toán `RICE_LOT_RECORDED` và phát sự kiện `harvest_lot.recorded` trong giao dịch; vụ đã đóng chặn gieo sạ, vật tư và lô nhưng không chặn số đo AWD; nông hộ chỉ ghi trên thửa của hộ mình. Hai hành động có người duyệt `record_water_level` (nhắn mực nước, người gửi là người ghi) và `notify_stage_due` (`risk: low`, không `food_safety`: lúa chưa có khoá cách ly), worker `season-watch`, kiểm `plot_awd`, bảng số liệu và `seed-demo MX`. HTX mẫu `MX` do `make demo-seed-rice` dựng (`platform/demo/mx-htx.sql`, ba tài khoản `_mx`), nghiệm thu bằng phần `[rice-coop acceptance]` của `platform/tests/smoke-sectors.sh` và truyện `apps/web/tests/e2e/story/rice-coop.spec.ts` trong job `sector-acceptance`. Cần lõi `>=1.38.0` (ảnh ống đo dùng `PUT /files/content`). Không khai `pack` (`./dxos install miniapps/rice-coop --htx MX`).
- [`miniapps/hub-mobile`](../miniapps/hub-mobile/README.md): trang tải app OpenTea trên điện thoại (APK Android, thêm bản web vào màn hình chính trên iPhone); chỉ hiển thị liên kết, không lưu dữ liệu.
- [`miniapps/tea-tour`](../miniapps/tea-tour/): FastAPI và Jinja2, có database, route công khai và route theo vai trò.
- Ba app nghiệp vụ cùng khuôn với `tea-tour` (mỗi app có README riêng): [`miniapps/leaf-purchase`](../miniapps/leaf-purchase/README.md) (thu mua búp tươi, route theo ba vai trò, đọc nông hộ qua Hasura bằng token của người gọi), [`miniapps/tea-shop`](../miniapps/tea-shop/README.md) (cửa hàng, đặt hàng công khai, tồn kho; từ 0.4.0 bán gói chè từ lô thật của HTX và xác nhận đơn qua lõi, xem "Ghi vào lõi" ở mục 3) và [`miniapps/farm-supply`](../miniapps/farm-supply/README.md) (đợt mua chung vật tư).
- [`miniapps/ocop-dossier`](../miniapps/ocop-dossier/README.md) (hồ sơ OCOP: gom giấy tờ minh chứng, tự chấm điểm ba phần A–B–C, xuất bản tóm tắt nộp Hội đồng; chỉ đọc số liệu HTX từ lõi bằng token của người gọi).
- [`miniapps/tea-cupping`](../miniapps/tea-cupping/README.md): sổ thử nếm trà theo TCVN 3218 (nhiều người chấm, chấm mù, chốt phiên, phiếu kết quả công khai kèm mã QR, biểu đồ xu hướng); đọc lô qua Hasura bằng token của người gọi, có database và route công khai.
- [`miniapps/workshop-hygiene`](../miniapps/workshop-hygiene/README.md): sổ vệ sinh xưởng theo ca, kiểm tra nhanh và hiệu chuẩn bàn cân, bảo dưỡng máy sao vò; sổ chỉ thêm không sửa (sửa sai bằng bản sửa), in A4 cho đoàn kiểm tra, có khối `agent` giao việc nhắc hạn. Cùng khuôn với `leaf-purchase`.
- [`miniapps/htx-dashboard`](../miniapps/htx-dashboard/README.md): app chỉ đọc, **không có database** (xem "App chỉ đọc không database" ở §5): đọc số liệu của HTX từ lõi qua Hasura bằng token của người gọi và vẽ biểu đồ bằng SVG dựng ở server.

App có `description` trong manifest sẽ hiện thành thẻ trong **Kho ứng dụng** của trưởng HTX (§8). Chỉ app nằm trong `miniapps/` của repo mới có thẻ.

## 1. Đường đi của một request

```
trình duyệt ──▶ web  /apps/<id>/<path>?<query>
                 │  chỉ id có trong platform.installed_apps (đọc mỗi request)
                 │  bỏ cookie, authorization, x-hasura-* của trình duyệt
                 │  route cần đăng nhập: gắn access token của người dùng
                 ▼
               APISIX :9081  /apps/<id>/<path>?<query>
                 │  route app chỉ khớp ở cổng nội bộ 9081 (R23)
                 │  route cần đăng nhập: openid-connect bearer_only + kiểm vai trò
                 │  cắt tiền tố /apps/<id>
                 ▼
               app-<id>:<runtime.port>  /<path>?<query>
```

- App nhận đường dẫn **đã cắt tiền tố**: `/apps/tea-tour/tours/abc` tới app thành `/tours/abc`, còn `/apps/tea-tour/` thành `/`.
- Trình duyệt luôn đi qua web và gateway, nên **mọi link, form và chuyển hướng trong trang phải ghi đầy đủ tiền tố `/apps/<id>`**.
  - `hello` dùng hằng `PREFIX = "/apps/hello"`.
  - Với FastAPI/Starlette, chạy uvicorn với `--root-path /apps/<id>` để app biết tiền tố của chính nó (xem `miniapps/tea-tour/Dockerfile`).
- Route của app chỉ khớp ở cổng nội bộ `9081` của gateway (`vars: [["server_port", "==", "9081"]]`, R23), cổng mà chỉ mạng compose thấy. Cổng `9080` mở ra máy chủ trả 404 cho mọi `/apps/...`, nên request từ ngoài luôn phải qua web và các kiểm tra của web proxy. `gateway-sync` từ chối route app thiếu điều kiện này.
- Gateway chỉ có route cho các tiền tố khai trong manifest. Đường dẫn ngoài mọi tiền tố trả 404 từ gateway. `/apps/<id>` không có dấu `/` cuối cũng trả 404 ở gateway, nhưng web proxy luôn gửi `/apps/<id>/...`.
- Header request tới app chỉ gồm `content-type`, `accept`, `content-length`, và `authorization` trên route cần đăng nhập. App không nhận cookie.
- Header phản hồi về trình duyệt chỉ giữ `content-type`, `location` và `content-disposition` (chỉ khi giá trị bắt đầu bằng `attachment`, để liên kết "Tải CSV" tải được tệp). `set-cookie` và CSP riêng của app bị bỏ, nên **app không dùng được cookie hay session**; trạng thái nằm trong URL, form và database.
- Chuyển hướng (`location`) chỉ được trỏ tới một trang khác của chính app (cùng origin, dưới `/apps/<id>`). Nếu không, web trả 502.
- App không trả lời trong 10 giây thì web trả 503.

## 2. Manifest `app.yaml`

Chuẩn là JSON Schema tại [`platform/apps/manifest.schema.json`](../platform/apps/manifest.schema.json). Mọi đối tượng có `additionalProperties: false`, nên trường lạ (cổng ra máy chủ, volume, quyền container, ...) làm manifest bị từ chối.

| Trường | Bắt buộc | Quy tắc |
| --- | --- | --- |
| `apiVersion` | có | đúng `dxos/v1` |
| `id` | có | `^[a-z][a-z0-9-]{1,30}$`, duy nhất trong các app đã cài. Schema và role DB tên `app_<id>`, với `-` đổi thành `_`. Id đổi ra schema `core` hoặc `app_tea` (tức id `tea`) bị `validate`, `install` và Kho ứng dụng từ chối vì schema ấy dành riêng cho lõi và gói chè; `tea-shop`, `tea-tour` và `core` (thành `app_core`) vẫn hợp lệ |
| `name` | có | 1–80 ký tự, tên hiện cho người dùng (cũng là `title` của khung iframe) |
| `description` | không | 1–200 ký tự, mô tả ngắn hiện trong cửa hàng ứng dụng |
| `version` | có | SemVer, ví dụ `0.1.0` |
| `license` | có | thuộc danh sách OSI của CLI: `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `MPL-2.0`, `EPL-2.0`, `LGPL-3.0-only`, `LGPL-3.0-or-later`, `GPL-2.0-only`, `GPL-3.0-only`, `GPL-3.0-or-later`, `AGPL-3.0-only`, `AGPL-3.0-or-later` |
| `publisher` | có | 1–80 ký tự |
| `requires.core` | có | `>=X.Y.Z`. Lõi hiện tại là `version` trong `apps/web/package.json` (hiện là `1.46.0`; dịch vụ `events` cần `>=1.32.0`) |
| `requires.services` | không | (từ v1.27.0) tập con không trùng của `audit`, `events`, `files`, `notify`: dịch vụ lõi app được gọi (xem "Dịch vụ lõi cho app" dưới đây). App khai khoá này phải khai `requires.core: ">=1.27.0"` (riêng `events` cần `">=1.32.0"`); app do AI sinh ra (`generated: true`) không được khai |
| `runtime.build` / `runtime.image` | đúng một trong hai | `build`: thư mục tương đối trong thư mục app (thường là `.`). `image`: phải ghim digest, dạng `<ref>@sha256:<64 ký tự hex>` |
| `runtime.port` | có | 1–65535, cổng app nghe trong container |
| `runtime.health` | có | đường dẫn health check (đã cắt tiền tố), ví dụ `/healthz`, phải trả 2xx |
| `runtime.healthcheck` | không | (từ v1.26.0) lệnh health check của Docker dạng exec: mảng chuỗi, bắt đầu bằng `CMD`, ít nhất hai phần tử; ví dụ app Node.js: `["CMD", "node", "-e", "fetch('http://127.0.0.1:8080/healthz')..."]`. Thiếu thì dùng lệnh Python mặc định dưới đây, nên các app đã cài không đổi. App khai trường này nên khai `requires.core: ">=1.26.0"` |
| `database.migrations` | không | thư mục migration. Không khai thì app không có database (§5) |
| `routes` | có | ít nhất một trong `public` và `protected` |
| `routes.public` | không | danh sách tiền tố không cần đăng nhập, ví dụ `[/public/]` |
| `routes.protected` | không | ánh xạ tiền tố → danh sách vai trò (`farmer`, `officer`, `accountant`, `manager`, ít nhất một; `accountant` từ v1.26.0) |
| `feed` | không | đường dẫn (cùng quy tắc với route) mà app trả danh sách app con của người gọi; phải nằm dưới một tiền tố trong `routes.protected`. Xem mục dưới. App khai `feed` nên khai `requires.core: ">=1.12.0"` |
| `agent` | không | khối cho lớp AI: đường dẫn gợi ý và các hành động agent được đề xuất; xem mục "Khối `agent`" dưới. App khai `agent` nên khai `requires.core` từ phiên bản có M9 |
| `generated` | không | `true` cho app do AI sinh ra (M13). App `generated: true` không được khai `agent.actions` |
| `pack` | không | (từ v1.29.0) mã gói ngành của app, khớp `^[a-z][a-z0-9-]{1,30}$` (hiện có `tea-core`). App có `pack` chỉ hiện với HTX có gói đó trong `htx_profiles.enabled_packs`: menu, thẻ trang tổng quan, Kho ứng dụng, cổng `/apps/<id>/` (kể cả trang công khai) và hành động của agent đều theo quy tắc này; HTX chưa có hồ sơ thì chỉ thấy app không có `pack`. App không khai `pack` là trung tính và chạy như cũ. Phải khai `requires.core: ">=1.29.0"`; app `generated: true` không được khai |
| `menu[]` | không | `label` (1–60 ký tự), `path` (đường dẫn trong app), `roles` (ít nhất một) |
| `store` | không | thông tin cho trang chi tiết trong cửa hàng; mọi khoá đều tuỳ chọn, khoá lạ bị từ chối (bảng dưới). App khai `store` nên khai `requires.core: ">=1.10.0"` |

**Khối `store`** (từ v1.10.0). Văn bản chỉ được hiển thị dạng văn bản thuần; biểu tượng chỉ là tên trong danh sách cho phép.

| Khoá | Quy tắc |
| --- | --- |
| `category` | một trong `production`, `sales`, `members`, `tourism`, `sample` |
| `icon` | một trong `leaf`, `scale`, `shopping-bag`, `package`, `map-pinned`, `users`, `calendar`, `clipboard-list`, `truck`, `sparkles` |
| `about` | 1–2000 ký tự, giới thiệu đầy đủ |
| `data` | tối đa 8 mục, mỗi mục 1–160 ký tự: app lưu những dữ liệu nào |
| `personal_data` | 1–300 ký tự: app có xử lý dữ liệu cá nhân không |
| `core_reads` | tối đa 6 mục, mỗi mục 1–160 ký tự: app đọc gì từ lõi |
| `screenshots[]` | tối đa 4 mục `{file, caption}`, cả hai bắt buộc. `file`: đường dẫn tương đối trong thư mục app (không bắt đầu bằng `/`, không có `..`, `[A-Za-z0-9._/-]`, tối đa 120 ký tự); `caption`: 1–120 ký tự |

**Ảnh màn hình.** Tệp là PNG, WebP hoặc JPEG (nhận theo byte đầu, không theo đuôi tệp; không nhận SVG), tối đa 409600 byte mỗi ảnh, nằm trong thư mục app (liên kết trỏ ra ngoài thư mục bị từ chối). Quy ước của kho: đặt trong `store/`, chụp từ app thật ở 1280×800, giao diện sáng, chỉ phần trang của app, dữ liệu mẫu không có người thật. `./dxos validate` báo lỗi tệp sai loại, quá cỡ hoặc ra ngoài thư mục; `catalog-sync` bỏ qua tệp như vậy và ghi một dòng cảnh báo. Thư mục `store/` không vào image của app vì Dockerfile chỉ chép các đường dẫn nêu tên.

**Bước cài.** Khi cài qua `./dxos worker`, `./dxos` báo `prepare`, `build`, `register` bằng `./dxos worker-progress <mã yêu cầu> <bước>`; trang chi tiết hiện các bước này. Lỗi của lệnh báo không làm hỏng lần cài, và `./dxos install` gõ tay không ghi bước nào.

**Nguồn app con `feed`** (từ v1.12.0). App khai `feed: /feed` có thể tự sinh ra các "app con" cho từng người dùng, ví dụ sổ do trưởng HTX tự tạo. Web gọi `GET /apps/<id><feed>` kèm token của người dùng (`authorization: Bearer ...`, `accept: application/json`), chờ tối đa 1,5 giây, chỉ đọc thân khi mã là 200 và thân không quá 64 KB, rồi nhớ kết quả 15 giây cho mỗi bộ (app, HTX, vai trò). Mọi lỗi (quá hạn, mã khác 200, thân quá lớn hoặc không phải JSON) cho danh sách rỗng, được ghi một dòng log, không làm hỏng menu và được nhớ 5 giây (trong lúc đó web không gọi lại, để app đang hỏng không làm chậm mọi lần mở trang). Chỉ app có mục menu cho vai trò đó mới được gọi `feed`. Phản hồi:

```json
{"entries": [{"label": "Sổ thu mua", "path": "/books/1", "icon": "leaf", "description": "Ghi chép thu mua"}],
 "create": {"label": "Tạo sổ", "path": "/new"}}
```

Luật kiểm tra của web, mục sai bị bỏ chứ không làm hỏng cả danh sách: tối đa 30 `entries` (phần thừa bị bỏ); `label` 1–60 ký tự sau khi cắt khoảng trắng; `description` tối đa 200 ký tự (dài hơn thì bị cắt), mặc định rỗng; `path` khớp `^/[a-z0-9_-]+(/[a-z0-9_-]+)*$` và không có đoạn `.`/`..`, nên không thể là `//host` hay URL tuyệt đối; `icon` chỉ nhận tên trong danh sách của khối `store`, tên khác thành biểu tượng mặc định; `create` (tuỳ chọn) kiểm tra như một mục. Văn bản luôn hiện dạng văn bản thuần. Mỗi mục thành một mục menu `/<vai trò>/apps/<id><path>` ngay sau các mục menu tĩnh của app, và trong Kho ứng dụng có phần "Ứng dụng do HTX tự tạo" (lấy `feed` của vai trò `manager`). Mục mới hiện ở lần tải trang kế tiếp (menu do máy chủ dựng, không tự cập nhật trong trang đang mở), trễ tối đa 15 giây sau khi app đổi `feed`; đã đo trên stack thật: người dùng không cần làm gì thêm. Bấm một mục mở app con trong khung; địa chỉ của trang bao quanh không đổi khi người dùng đi tiếp bên trong khung. Khi app tắt, `feed` hỏng ngay (không chờ hết thời hạn) nên trang vẫn dựng bình thường với các mục menu tĩnh. Bộ nhớ đệm theo vai trò, không theo người dùng: app không nên đưa vào `feed` thứ gì mà hai người cùng vai trò trong một HTX không được thấy chung.

**Khối `agent`** (M9). App khai gợi ý và hành động để lớp AI đề xuất thay cho người dùng; mọi hành động vẫn đi qua đề xuất và chờ người có quyền duyệt (trên web hoặc Telegram), không bao giờ tự chạy khi chưa có quyết định (hoặc chế độ tự vận hành của M12, mục 3.15 trong [rules-and-limits.md](./rules-and-limits.md)).

```yaml
agent:
  suggestions: /agent/suggestions          # GET, dưới routes.protected; có thể bỏ nếu khai workers
  actions:                                 # tối đa 10
    - name: promotion.create               # ^[a-z][a-z0-9_.]{2,40}$, duy nhất trong app
      title_vi: Tạo khuyến mãi              # 1-80 ký tự
      risk: medium                         # low | medium | high
      approver_roles: [manager]            # tập con của officer, manager, accountant; accountant chỉ khi money: true
      money: true                          # true: động tới tiền, không bao giờ tự chạy, không vào lô hay "Duyệt cả chiến dịch"
      path: /agent/actions/promotion-create   # POST, dưới routes.protected
      payload:                             # tập con của JSON Schema (bên dưới)
        type: object
        required: [product_id, discount_pct, days]
        additionalProperties: false        # bắt buộc ghi false
        properties:
          product_id: { type: string, maxLength: 64 }
          discount_pct: { type: integer, minimum: 5, maximum: 30 }
      preview_vi: "Giảm {discount_pct}% cho sản phẩm {product_name}"   # chỗ trống lấy từ payload hoặc `labels` của gợi ý
```

- **Tập con JSON Schema của `payload`:** `type: object`, `additionalProperties: false`, `required`, `properties` (tối đa 20, tên `^[a-z][a-z0-9_]{0,40}$`; không dùng `_labels`). Mỗi thuộc tính có `type` là `string`, `integer`, `number` hoặc `boolean`, và chỉ các từ khoá `enum`, `minimum`, `maximum`, `minLength`, `maxLength` (đúng kiểu: độ dài cho `string`, giới hạn số cho `integer` và `number`). Từ khoá khác (`pattern`, `format`, `$ref`, `oneOf`, ...) bị `./dxos validate` từ chối. Dùng `integer` thay `number` khi được, vì bằng chứng của đề xuất chỉ có số nguyên (gợi ý có số thực bị agent bỏ qua).
- **`./dxos validate` còn từ chối:** `suggestions` và `path` không nằm dưới một tiền tố trong `routes.protected` hoặc nằm dưới tiền tố công khai; hai hành động trùng `name` hoặc `path`; `required` nêu tên không có trong `properties`; app `generated: true` có `agent.actions`; thêm với `workers`: `path` trùng `suggestions`, một hành động hoặc worker khác, tên worker trùng, `every_minutes` ngoài 30–1440, khối `agent` có `actions` mà không có `suggestions` lẫn `workers`.
- **Gợi ý.** Mỗi 30 phút `dxos-agent` gọi `GET /apps/<id><suggestions>` bằng token của HTX (vai `agent`, claim `htx_code`), chỉ với app đã bật cho HTX đó. App trả tối đa 10 gợi ý: `{"suggestions": [{"action", "payload", "labels", "reason_vi", "subjects"}]}`. Agent đăng mỗi gợi ý thành đề xuất loại `app.<id>.<action>` (nhãn `labels` nằm trong `payload._labels`); web từ chối gợi ý sai khuôn (HTTP 400, agent ghi log và đi tiếp), và không lặp đề xuất cùng loại, cùng đối tượng trong 24 giờ.
- **Worker nền (`agent.workers`, từ v1.27.0).** Thay cho (hoặc thêm vào) `suggestions`, app khai 1–5 worker để tự theo dõi dữ liệu của mình và đề xuất việc. Cần `requires.core: ">=1.27.0"`; app `generated: true` không được khai.

  ```yaml
  agent:
    actions: [ ... ]                       # bắt buộc; cần ít nhất một trong suggestions, workers
    workers:
      - name: tank-watch                   # ^[a-z][a-z0-9-]{1,30}$, không trùng
        path: /agent/tank-watch            # GET, dưới routes.protected, không trùng suggestions, hành động hay worker khác
        every_minutes: 30                  # nguyên, 30-1440; tuỳ chọn khi có `on` (v1.35.0)
  ```

  `dxos-agent` gọi `GET /apps/<id><path>` bằng token agent của từng HTX đã bật app, mỗi worker không dày hơn `every_minutes` một lần. Vì agent kiểm app mỗi 30 phút, khoảng chạy thực tế là bội số của 30 phút tính từ lần chạy trước (`every_minutes: 45` chạy mỗi 60 phút). App trả đúng khuôn của `suggestions` (tối đa 10 mục) và agent đăng mỗi mục thành đề xuất `app.<id>.<action>` qua đúng đường duyệt hiện có: web kiểm khuôn, không lặp đề xuất cùng loại cùng đối tượng trong 24 giờ, người duyệt theo `approver_roles`, hành động `money` luôn cần người. **Worker không bao giờ tự thực thi gì**, chỉ tạo đề xuất; mỗi lần chạy để lại một dòng lượt chạy của agent `app:<id>`. Worker lỗi được thử lại ở chu kỳ sau và không làm hỏng worker hay app khác. Muốn đọc dữ liệu lõi trong lúc xử lý, worker gọi API lõi ở chế độ app, với `X-Dxos-Htx` lấy từ claim `htx_code` của token agent vừa nhận (lõi không nhận token agent làm `Authorization`). Gateway thêm route `app-<id>-agent-<n>` cho mỗi worker, chỉ nhận token `agent`: route `suggestions` giữ số 1, worker đánh số tiếp theo (nếu không có `suggestions` thì worker đầu là số 1).
- **Worker theo sự kiện (`agent.workers[].on`, từ v1.35.0).** Worker khai `on: [chủ đề, ...]` (1–5 mục) để được gọi ngay khi có sự kiện, không chờ lịch. Cần `requires.core: ">=1.35.0"`. Một worker có `every_minutes`, `on` hoặc cả hai; chỉ có `on` thì không có lịch định kỳ. Chủ đề chấp nhận: `telemetry.reading.threshold_crossed` và `app.<id của chính app>.*` hay `app.<id>.<một hoặc hai đoạn>`; chủ đề của lõi (`core.*`) và của app khác bị `./dxos validate` từ chối, và agent kiểm lại quy tắc này trước khi gọi (một manifest sửa tay không qua được).

  ```yaml
  workers:
    - { name: pond-watch, path: /agent/pond-watch, every_minutes: 30, on: [telemetry.reading.threshold_crossed] }
  telemetry:
    asset_types:
      - kind: pond
        sensors:
          - { name: dissolved_oxygen, unit: mg/L, min: 0, max: 20, alert: { below: 4 } }   # sàn 1.35.0
  ```

  Một khoá `on:` không đặt trong dấu nháy vẫn đọc đúng: `./dxos` đổi khoá `true` mà YAML 1.1 sinh ra cho `on` về `on`. **Sự kiện ngưỡng.** Khi số đo của một sensor có `alert` nằm ngoài `below` hay `above` (so sánh chặt, bằng ngưỡng thì không tính), `dxos-ingest` ghi sự kiện `telemetry.reading.threshold_crossed` vào hộp sự kiện trong cùng giao dịch với số đo; chủ đề `subject` là `<asset_type>:<asset_code>` (ví dụ `pond:A1`), `payload` gồm `asset_type`, `asset_code`, `sensor`, `value`, `bound`, `direction` (`below` hay `above`), `reading_at`; không có dữ liệu cá nhân. Mỗi (tài sản, sensor, hướng) chỉ phát một sự kiện mỗi 15 phút (bảng `telemetry.alert_state`). Sự kiện chỉ đến app khai `telemetry.asset_types[].kind` bằng phần trước dấu `:` của `subject`.

  **Cách gọi.** Là bước đầu tiên của mỗi vòng agent, cho mọi HTX (trước agent dùng LLM), `dxos-agent` đọc từng trang sự kiện (100 sự kiện) và với mỗi sự kiện khớp gọi `GET /apps/<id><path>?event_id=<id>&topic=<chủ đề>&subject=<subject>` bằng token agent của HTX, hạn 10 giây. App trả đúng khuôn `{"suggestions": [...]}` (tối đa 10); mỗi lần gọi thành một lượt chạy của agent `app:<id>` với `trigger = 'event'`. Một lời gọi không có tham số là lượt định kỳ: lượt theo sự kiện không đặt lại lịch của `every_minutes`. **Mỗi trang tối đa 20 lời gọi worker**; lời gọi thứ 21 trở đi bị bỏ qua, ghi log `skipped` và không thử lại (lịch định kỳ là lưới an toàn). Lời gọi lỗi hay quá hạn ghi một lượt chạy `failed` rồi trang vẫn được xác nhận. `shrimp-farm` 0.2.0 dùng `subject=pond:<mã>`: đọc số đo 60 phút của ao đó và xét số đo mới nhất (`< 4 mg/L`); không có `subject` thì giữ trung bình 60 phút.
- **Thực thi.** Khi có người duyệt, web gọi `POST /apps/<id><path>` với token của client `dxos-apps-actor` và ba header `X-DXOS-Acting-Sub`, `X-DXOS-Acting-Role`, `X-DXOS-Acting-Htx` (người duyệt). Thân là `payload` không có `_labels`. App trả 2xx kèm JSON để thành công, hoặc 4xx kèm `{"message_vi": "..."}` để đề xuất ghi `failed` kèm câu đó; không có gì tự thử lại.
- **App phải tự kiểm lại luật của mình** khi hành động chạy, như khi người dùng bấm trên giao diện (sản phẩm còn không, có thuộc HTX không, có trùng không).
- **Các header Acting chỉ tin khi token là của `dxos-apps-actor`.** Gateway xoá bảy header (ba `X-DXOS-Acting-*` và bốn `X-DXOS-Requested-*`, xem "Hợp đồng actor v2" bên dưới) khỏi mọi request tới app (đường người dùng, đường agent, đường công khai), chỉ giữ ở route hành động và route kiểm. App dùng `read_claims(authorization, headers)` của app kit: nó chỉ đọc header khi `azp` của token là `dxos-apps-actor`, và trên route hành động chỉ nhận vai `manager` hoặc `officer` từ header. Với mọi token khác, header bị bỏ qua.
- **Gateway sinh thêm route cho khối này,** chỉ trên cổng nội bộ 9081: `app-<id>-agent-1` (đúng đường dẫn gợi ý, chỉ nhận token `agent` của HTX; mỗi worker có thêm một route `agent-<n>` tiếp theo), `app-<id>-actor-<n>` (đúng đường dẫn từng hành động, chỉ nhận `azp = dxos-apps-actor`) và `app-<id>-check-<n>` (một route cho mỗi tên kiểm khác nhau, xem "Route kiểm"). Người dùng không vào được các đường dẫn này.
- **Gỡ app:** hành động rời danh mục và các đề xuất đang mở của app chuyển `expired`. App tắt cho một HTX thì không có gợi ý mới cho HTX đó.
- Bật máy chủ cho hành động: chạy một lần `./dxos apps actor enable` (mục 8).

**Khoá manifest v2 của `agent.actions[]` (Giai đoạn 3, từ v1.34.0).** Tất cả tuỳ chọn; thiếu thì giữ đúng hành vi 1.33.0. Mỗi khoá có sàn `requires.core` riêng; `./dxos validate` từ chối manifest dùng khoá mà `requires.core` thấp hơn sàn của nó (đúng sàn thì nhận), và app `generated: true` không được dùng khoá nào trong bảng này hay hai khoá `workers[].on`, `sensors[].alert` bên dưới.

| Khoá | Kiểu | Ý nghĩa | Sàn |
|---|---|---|---|
| `editable` | mảng tên trường của `payload` | trường người duyệt được sửa trước khi duyệt | 1.34.0 |
| `food_safety` | boolean | việc ảnh hưởng an toàn thực phẩm: không tự chạy, không vào lô; bắt buộc `risk` là `medium` hoặc `high` | 1.34.0 |
| `guardrails.bounds` | `{<trường số>: {min?, max?, reason_vi}}` | ngưỡng an toàn cứng; `reason_vi` ≤ 200 ký tự, hiện cho người gửi; trường phải là `integer` hoặc `number` | 1.34.0 |
| `guardrails.checks` | mảng ≤ 3 tên `^[a-z][a-z0-9_]{1,30}$` | điều kiện sống do app tự kiểm qua route kiểm | 1.34.0 |
| `origins` | `["agent"]`, `["agent","user"]` hoặc `["user"]` | ai được tạo bản nháp; mặc định `["agent"]` | 1.36.0 |
| `starters` | mảng vai (`farmer`, `officer`, `manager`, `accountant`) | ai được tạo bản nháp `user`; bắt buộc khi `origins` có `user`, và chỉ khi đó | 1.36.0 |
| `intake` | `{examples_vi: [≤ 5 câu ≤ 120 ký tự], fields: {<trường>: {description_vi ≤ 120}}}` | gợi ý cho bộ trích ý định | 1.36.0 |
| `photo` | `none` (mặc định), `optional`, `required` | bản nháp nhận ảnh làm bằng chứng không | 1.36.0 |

Khoá cấp `agent`: `checks_path` (route, bắt buộc khi có `guardrails.checks`, sàn 1.34.0). `agent.workers[]` nhận thêm `on` (1–5 chủ đề; `every_minutes` thành tuỳ chọn khi có `on`, nhưng phải có một trong hai; sàn 1.35.0). `telemetry.asset_types[].sensors[]` nhận thêm `alert: {below?, above?}` (ít nhất một giá trị, nằm trong `[min, max]` của cảm biến; sàn 1.35.0). `money` và `approver_roles` không đổi. Từ 1.44.0 `approver_roles` nhận thêm `accountant`, nhưng chỉ cho hành động có `money: true`: `./dxos validate` từ chối manifest khai `accountant` cho hành động không có tiền, và danh mục của lõi bỏ qua hành động đó. Kế toán chỉ thấy và quyết đề xuất của hành động có tên mình; hành động `money` vẫn duyệt từng việc một.

`./dxos validate` còn từ chối: tên trong `editable`, `intake.fields`, `guardrails.bounds` không có trong `payload.properties`; trường của `bounds` không phải số; `starters` thiếu khi `origins` có `user` (hoặc có mà `origins` không có `user`); `food_safety: true` với `risk: low`; `checks_path` không nằm dưới `routes.protected`, nằm dưới tiền tố công khai hoặc trùng đường dẫn agent khác (gợi ý, worker, hành động); một mục của `on` không phải `telemetry.reading.threshold_crossed`, `app.<id của chính app>.*` hay `app.<id>.<một hoặc hai đoạn>`; `alert` ngoài `[min, max]`.

- **Quy tắc trung thực của `food_safety`.** Lõi không tự biết một hành động có chạm an toàn thực phẩm hay không: nó chỉ tin cờ do app khai. Hành động liên quan thời gian cách ly, thuốc, thu hoạch hay xuất lô phải khai `food_safety: true` (kéo theo `risk` từ `medium`), để nó luôn cần người duyệt và không bao giờ nằm trong duyệt lô hay tự chạy. Khai `false` cho một việc thật ra chạm an toàn thực phẩm là bỏ mất chốt đó; ADR 0006 vẫn là ranh giới cuối: `harvest.approve`, việc liên quan thời gian cách ly và mọi hành động `money` luôn cần người.
- **Bản nháp của người dùng đến app thế nào (từ 1.36.0, Telegram).** Hành động có `origins ∋ user` chỉ vào được bằng câu nói, không có nút trong menu: A7 chọn hành động trong danh sách của app đã bật cho HTX mà vai người gửi nằm trong `starters`, kèm các trường nó tách được từ câu (`intake` chỉ là gợi ý, không phải mệnh lệnh; không có LLM thì không điền sẵn gì). Luồng chat sinh từ `payload` hỏi các trường bắt buộc còn trống: `enum` thành nút chọn, `boolean` thành Có/Không, `integer` và `number` (hai chữ số thập phân) kiểm `minimum`/`maximum` và `guardrails.bounds` ngay và nói `reason_vi` của plugin, `string` nhập chữ theo `maxLength`. Ảnh: `photo: required` thêm bước ảnh sau các trường (không có Bỏ qua); `photo: optional` không bao giờ được hỏi, ảnh chỉ được giữ khi người gửi gửi kèm câu. Ngoài luồng, một ảnh có chú thích thành câu nói cho A7 và ảnh được giữ cho bản nháp (chỉ khi HTX có hành động nhận ảnh cho vai người gửi; HTX chè không đổi gì). Ảnh nằm ở `intake/<mã HTX>/<uuid>.jpg|png` trong bucket riêng tư `agrimarket-private`, nơi `dxos-scanner` quét. Ảnh bị xoá khi bản nháp bị từ chối lúc gửi (luật chặn), bị huỷ trong luồng, bị trùng tin nhắn, khi yêu cầu A7 hết hạn, khi người gửi không còn liên kết, hoặc khi ý định không tạo luồng nào giữ ảnh; ảnh của một đề xuất đã gửi được giữ cùng đề xuất (kể cả khi người duyệt từ chối hoặc đề xuất hết hạn). Bản nháp trích dẫn ảnh bằng một dòng bằng chứng bảng `file` (`id` là khoá, `values` là `{sha256 của các byte, content_type, size_bytes}`); lõi không đọc nội dung ảnh. Lúc quyết, lõi đọc lại ảnh: ảnh mất, bị cách ly hoặc đã đổi thì đề xuất thành `stale`; kho ảnh lỗi thì `503` và đề xuất giữ nguyên. Người duyệt xem ảnh qua `GET /api/agent/proposals/{id}/evidence-file?key=` (đường dẫn ký hiệu lực 60 giây, sau khi quét sạch). Bấm Xác nhận tạo một đề xuất `origin = user` (người gửi là `requested_by`), đi qua lớp chính sách như mọi đề xuất; khi người duyệt bấm duyệt, web gọi hành động của app với bốn header `Requested-By-*` (hợp đồng bên dưới). Thẻ xác nhận liệt kê lý do của luật (tối đa 3 dòng, mỗi dòng 120 ký tự) tính trên payload đã điền, không gồm kiểm của plugin; luật `block` thì thẻ không có nút Xác nhận. Máy chủ vẫn kiểm lại khi gửi. Người gửi được báo kết quả khi bản nháp được quyết (duyệt, từ chối, lỗi, cũ, hoặc quyết khi đã hết hạn); không có quét định kỳ nên bản nháp không ai chạm tới thì hết hạn mà không báo. Trường không có `intake.fields.<tên>.description_vi` được hỏi bằng tên trường, nên plugin nên khai mô tả cho mọi trường bắt buộc. Bản nháp `user` không bao giờ tự chạy. Người gửi chỉ tự duyệt được bản nháp `low` không `money`, không `food_safety`; việc khác cần người duyệt khác (`409 SELF_APPROVAL`).
- **Hợp đồng actor v2 (bản nháp của người dùng).** Với đề xuất `origin = user`, web thêm vào lời gọi hành động bốn header lấy từ dòng đề xuất: `X-DXOS-Requested-By-Sub` (≤ 128 ký tự), `X-DXOS-Requested-By-Name` (mã hoá phần trăm UTF-8 như `encodeURIComponent`, ≤ 200 ký tự sau khi giải mã), `X-DXOS-Requested-By-Role` (`farmer`, `officer`, `manager` hoặc `accountant`) và `X-DXOS-Requested-At` (ISO 8601 UTC, kết thúc bằng `Z`). App kit (`read_claims`, `Claims.requested_by` với `sub`, `name`, `role`, `at`) và helper Go của `shrimp-farm` (`Claims.RequestedBy`) chỉ đọc chúng khi `azp = dxos-apps-actor` và cả bốn đều hợp lệ; thiếu hoặc sai một cái thì `requested_by` là rỗng (người duyệt vẫn là người gọi, không bị từ chối). Vai Acting trên route hành động vẫn chỉ `manager` hoặc `officer`.
- **Route kiểm (`guardrails.checks`).** Mỗi tên kiểm khác nhau của app sinh một route gateway `app-<id>-check-<n>`: `GET` đúng đường dẫn `/apps/<id><checks_path>/<tên>`, ưu tiên 100, chỉ trên cổng nội bộ 9081, chỉ nhận `azp = dxos-apps-actor` và giữ các header Acting. Web gọi `GET …/<tên>?<payload phẳng dạng query, bỏ _labels>` kèm header Acting của người gửi (lúc tạo bản nháp), người duyệt (lúc quyết) hoặc người đã bật chế độ tự chạy (lúc tự chạy), không theo redirect, và đợi tối đa 3 giây. Trên route kiểm, `read_claims(authorization, headers, check=True)` (Go: `checkRoute`) nhận vai Acting là bất kỳ vai nào của manifest, kể cả `farmer`. App trả `200 {"ok": boolean, "reason_vi": "..."}`. Mọi câu trả lời khác (không phải JSON, thiếu `ok` kiểu boolean, redirect, 4xx, 5xx, quá 3 giây, lỗi mạng) làm web ném `AppCheckUnavailableError`: web coi là "chưa kiểm được" (503 `POLICY_CHECK_UNAVAILABLE` khi tạo hoặc quyết), không bao giờ coi là `stale` hay cho qua. Đây chỉ là bộ lọc trước; route hành động vẫn là nơi quyết cuối ("App phải tự kiểm lại luật của mình").

**Đường dẫn** (route, menu, `health`, `feed`) phải khớp `^/([a-z0-9_-]+(/[a-z0-9_-]+)*/?)?$`: bắt đầu bằng `/`, chỉ gồm `[a-z0-9/_-]`, không có `..` hay `//`. Mọi route nằm dưới `/apps/<id>/`; trong manifest chỉ ghi phần sau tiền tố đó.

**Trang công khai nằm dưới `/public/<htxCode>/...`.** Từ v1.9.0, web proxy chỉ phục vụ trang công khai của app khi HTX có mã `<htxCode>` đã bật app đó; HTX chưa bật thì trả 404. Vì vậy mã HTX phải là đoạn đầu tiên sau `/public/` (khớp `^[A-Za-z0-9_-]{1,20}$`) và app lấy HTX từ đường dẫn này. Khai `public: [/public/]` trong manifest như trước.

**Luật về tiền tố**, CLI từ chối khi:
- một tiền tố vừa nằm trong `public` vừa là khoá của `protected`;
- một tiền tố cần đăng nhập nằm dưới một tiền tố công khai, ví dụ `public: [/public/]` cùng `protected: {/public/admin: [manager]}`. Web coi mọi đường dẫn bắt đầu bằng một tiền tố công khai là công khai và không gắn token, nên route đó không bao giờ vào được.

Gateway chọn tiền tố khớp dài nhất. Trong `tea-tour`, `/guide` (chỉ `farmer`) thắng `/` (chỉ `manager`).

**Vai trò:**
- Gateway kiểm vai trò trong `realm_access.roles` của token. Sai vai trò thì gateway trả **401** (không phải 403) và request không tới app.
- Menu hiện mục theo `menu[].roles`. Khung ứng dụng `/<role>/apps/<id>/...` chỉ mở được khi manifest có ít nhất một mục menu cho vai trò đó; nếu không thì trả 404.
- Nên cấp ít quyền nhất: `tea-tour` cho `/` riêng `manager` và `/guide` riêng `farmer`.

Ví dụ đầy đủ là `miniapps/tea-tour/app.yaml`. Kiểm tra manifest mà không cài: `./dxos validate miniapps/<thư mục>` (nhận nhiều thư mục; CI chạy nó cho mọi thư mục trong `miniapps/`).

### Dịch vụ lõi cho app (từ v1.27.0)

App gọi lõi ở `${DXOS_CORE_INTERNAL_URL}/api/internal/apps/core/...` (mặc định `http://apisix:9081`) và gửi header `X-Dxos-App-Gateway` bằng `DXOS_APP_GATEWAY_SECRET` trong tệp env của chính nó, tức khoá riêng gateway đã dùng để chứng minh mình với app. Khi app khai `requires.services` (hoặc `telemetry.asset_types`), `./dxos` ghi thêm route `app-<id>-core-1` vào mảnh gateway của app: route chỉ khớp khi header đúng bằng khoá của đúng app đó, viết lại đường dẫn thành `/api/internal/app-core/<id>/...` rồi bỏ `X-Dxos-App-Gateway` và gắn khoá nội bộ của lõi, giới hạn 300 yêu cầu mỗi phút cho mỗi app. Mã app nằm trong đường dẫn do gateway viết lại, không nằm trong header do app gửi; không route nào khác dẫn tới `/api/internal/app-core/*`.

Lõi biết `htx_code` theo một trong hai chế độ, và không bao giờ đọc nó từ thân hay tham số:

- **Chế độ người dùng:** app chuyển nguyên `Authorization: Bearer <token người dùng>`; `htx_code` lấy từ token đã kiểm chữ ký. `X-Dxos-Htx` nếu có phải trùng, không thì 403 `HTX_MISMATCH`. Token không hợp lệ hoặc là token dịch vụ: 401, không bao giờ rơi về chế độ app. `actor` là `user:<sub>`.
- **Chế độ app** (việc chạy nền): không có `Authorization`, bắt buộc `X-Dxos-Htx: <htx_code>` (`^[A-Z0-9_-]{1,20}$`, thiếu hoặc sai: 400 `HTX_REQUIRED`). `actor` là `app:<id>`.

Sau đó lõi kiểm app được bật cho HTX (`APP_NOT_ENABLED`) và đã khai dịch vụ (`SERVICE_NOT_DECLARED`, cùng mã 403). Giai đoạn này có dịch vụ `audit`: `POST /api/internal/apps/core/audit/events` với `{ "op": "TANK_CLEANED", "subject": "sample_tank:T1", "details": { ... } }` ghi một sự kiện vào chuỗi kiểm toán SHA-256 với nguồn `app:<id>`; xem [api-contract.md](./api-contract.md). Gỡ app (kể cả `--purge`) không xóa dòng kiểm toán nào.

#### Loại thực thể và cảm biến của plugin (`telemetry.asset_types`)

App khai loại thực thể của mình để bộ nhận MQTT nhận số đo cho loại đó, không cần sửa lõi:

```yaml
requires: { core: ">=1.27.0" }
telemetry:
  asset_types:
    - kind: sample_tank          # ^[a-z][a-z0-9_]{1,30}$, không được là plot hay batch
      label_vi: Bể mẫu           # 1-60 ký tự
      ngsi_type: Tank            # tùy chọn, ^[A-Z][A-Za-z0-9]{1,40}$; thiếu thì dùng kind viết hoa chữ đầu
      sensors:                   # 1-12 cảm biến, tên ^[a-z][a-z0-9_]{1,40}$, không trùng, không được là id, type hay name (trùng khoá của thực thể NGSI-LD)
        - { name: level, unit: cm, min: 0, max: 300 }   # min < max, đều hữu hạn
```

Tối đa 5 loại mỗi app, hai loại của một app không được có cùng loại NGSI-LD (`ngsi_type`, hoặc `kind` viết hoa chữ đầu khi thiếu), mỗi loại thuộc đúng một app (cài app khai loại đang do app khác giữ là lỗi, không cài). Manifest dùng khóa này phải khai `requires.core` từ `>=1.27.0`, và app `generated: true` không được dùng. `./dxos install` đăng ký loại vào `telemetry.asset_kinds` (bước `telemetry`, sau `database`, trước `gateway`); lỗi ở bước sau hoàn tác đúng thứ lần cài này tạo ra, loại đã có từ trước (cài lại) trở về y như cũ. `upgrade` cập nhật loại và chuyển loại bị bỏ khỏi manifest sang ngừng; `remove` (kể cả `--purge`) chỉ chuyển loại sang ngừng, không xóa thực thể hay số đo.

**Đăng ký thực thể** (cần `telemetry.asset_types`, chỉ với loại do chính app khai): `PUT /assets/{kind}/{code}` với `{ "name_vi", "attributes" }` (201 khi tạo, 200 khi cập nhật hoặc bật lại), `GET /assets?kind=`, `DELETE /assets/{kind}/{code}` (204, chỉ chuyển sang ngừng), `GET /assets/{kind}/{code}/readings`, `GET /ngsi-ld/entities?type=`; chi tiết ở [api-contract.md](./api-contract.md). Mỗi app tối đa 1.000 thực thể đang hoạt động cho một HTX.

**Tệp và thông báo** (cần khai `files` hoặc `notify` trong `requires.services`): `POST /files` trả `key` do lõi dựng (`apps/<id>/<htx_code>/<uuid>/<tên đã làm sạch>`) cùng `upload_url` hiệu lực 300 giây vào bucket riêng tư mà `dxos-scanner` quét (tối đa 50 MB; JPEG, PNG, WebP, PDF, CSV, XLSX); `GET /files/status?key=` trả `pending`, `clean` hoặc `quarantined`; `POST /files/download-url` chỉ cấp URL tải khi tệp đã quét sạch, không thì 409 `FILE_NOT_CLEAN`. Plugin chạy trong `dxos-apps-net` (mạng nội bộ, chỉ có `apisix` và `postgres`) không tới được `upload_url`, nên từ bản phát hành sau 1.32.0 nó gửi chính nội dung tệp bằng `PUT /files/content?key=<key của POST /files>` (tối đa 10 MB, ghi một lần, byte đầu phải khớp loại); tệp rồi cũng chờ bộ quét như trên. Để đưa tệp cho người dùng, trang của plugin không chuyển hướng tới URL của `download-url` (web trả 502 cho chuyển hướng ra ngoài `/apps/<id>/`) mà đọc `GET /files/content?key=` (chỉ tệp đã sạch, không thì 409 `FILE_NOT_CLEAN`) rồi tự trả về với `Content-Disposition: attachment`. App không đọc được tệp của app khác hay HTX khác (403). `POST /notifications` báo cho các vai (`roles`) hoặc tối đa 20 người (`users`) của chính HTX trong ngữ cảnh, qua `in_app`, `telegram` và/hoặc `zalo` (chỉ người đã liên kết Zalo); `link` chỉ được nằm trong khu vực của app (`/<vai trò>/apps/<id>/...`); tối đa 30 thông báo mỗi giờ cho mỗi app và HTX (vượt: 429). Bảng `platform.app_notifications` (`14-app-core.sql`) giữ mỗi lời gọi để đếm. Chi tiết ở [api-contract.md](./api-contract.md). Cần biết khi viết plugin: (1) `upload_url` không ép dung lượng 50 MB hay loại tệp (URL ký sẵn không ràng buộc hai thứ đó); bộ quét cách ly tệp quá 50 MB và mọi lần tải xuống là tệp đính kèm, nên đừng coi `POST /files` là bằng chứng về dung lượng hay loại của tệp đã tải lên; trạng thái `clean` chỉ đúng cho đúng nội dung (etag và `LastModified`) bộ quét đã quét, tệp ghi đè sau đó quay về `pending`. (2) `link` của thông báo không được có chuỗi truy vấn (`?`) hay đoạn neo (`#`). (3) Thông báo trong ứng dụng của plugin dùng loại sẵn có `SYSTEM` (không thêm giá trị enum, không migration), và vượt giới hạn trả 429 với mã `RATE_LIMITED`. Lời gọi không có người nhận nào (mã không phải thành viên, vai chưa ai giữ) trả 202 với số 0 và không tốn lượt trong giới hạn; Telegram lỗi sau khi đã ghi thông báo trong ứng dụng thì trả 202 với `telegram: 0`.

**Gửi số đo:** thiết bị của HTX đăng nhập broker bằng tài khoản mang mã HTX và xuất bản `htx/<htx_code>/<asset_kind>/<asset_code>/<sensor>` với thân `{"value": <số>, "ts": "<ISO 8601 có múi giờ>"}`. Bộ nhận tra loại trong `telemetry.asset_kinds` (nhớ 30 giây, nên loại mới nhận số đo sau tối đa 30 giây) rồi kiểm theo thứ tự `bad_topic`, `bad_json`, `bad_ts`, `future_ts`, `unknown_kind`, `unknown_sensor`, `out_of_range`, `unknown_asset`; số đo hợp lệ vào `telemetry.asset_readings`, tin sai vào `telemetry.ingest_rejects`. `plot` và `batch` giữ nguyên ngưỡng, lý do từ chối và bảng lưu.

**Sự kiện của plugin (từ v1.32.0, cần khai `events` trong `requires.services` và `requires.core: ">=1.32.0"`).** Plugin báo cho phần còn lại của hệ thống một việc vừa xảy ra bằng `POST /api/internal/apps/core/events`. Lõi ghi sự kiện vào hộp `core.outbox` của HTX trong ngữ cảnh; dịch vụ đẩy `dxos-outbox` (từ v1.32.0) giao nó cho nơi người vận hành đã đăng ký nhận chủ đề đó.

```
POST ${DXOS_CORE_INTERNAL_URL}/api/internal/apps/core/events
X-Dxos-App-Gateway: <DXOS_APP_GATEWAY_SECRET>
X-Dxos-Htx: TC                      (chế độ app; chế độ người dùng gửi Authorization: Bearer ... thay cho nó)
Content-Type: application/json

{ "topic": "pond.drained", "subject": "pond:T1", "payload": { "pond_id": "T1", "level_cm": 12 } }
```

```
201 Created
{ "id": 4812, "topic": "app.shrimp-ponds.pond.drained" }
```

- `topic`: 1 hoặc 2 đoạn nối bằng dấu chấm, mỗi đoạn `^[a-z][a-z0-9_-]*$`. Lõi luôn thêm tiền tố `app.<id>.` (id do cổng đặt, không do plugin gửi), nên chủ đề lưu có tối đa 4 đoạn và plugin không thể giả chủ đề `core.*` hay `tea.*` hay của app khác.
- `subject` (tuỳ chọn, 1-200 ký tự): mã đối tượng của sự kiện, ví dụ `pond:T1`. `payload` (tuỳ chọn, một đối tượng JSON): tối đa 4096 byte, tính trên văn bản JSON mà Postgres lưu (dài hơn thân gửi một chút vì có dấu cách sau `:` và `,`). Chỉ để mã định danh và trường phân loại; không tên người, số điện thoại, địa chỉ hay số tiền, vì mọi nơi đăng ký nhận chủ đề đó đều thấy.
- `htx_code` không bao giờ lấy từ thân: HTX là của ngữ cảnh (token người dùng, hoặc `X-Dxos-Htx` đã được bật cho plugin). Agent của một HTX chỉ đọc sự kiện của chính HTX đó (con trỏ và bộ lọc theo `htx_code` nằm ở máy chủ).
- Tối đa 300 sự kiện trong 60 phút gần nhất cho mỗi cặp (plugin, HTX), đếm ngay trên `core.outbox` dưới khoá advisory; vượt: 429 `RATE_LIMITED`. HTX khác và plugin khác không bị ảnh hưởng. Lỗi khác: 400 `VALIDATION_ERROR` (nêu trường: `topic`, `subject`, `payload`), 403 `SERVICE_NOT_DECLARED`, `APP_NOT_ENABLED`, `HTX_MISMATCH`.
- **Plugin phát được và, từ v1.44.0, tự khai bên nhận.** Ngoài các đích do người vận hành đăng ký bằng `./dxos events subscribe <tên> <mẫu chủ đề> <url>` (n8n và web, trong một danh sách cho phép), plugin khai `events.receive` trong manifest để nhận sự kiện của plugin khác (xem mục "Nhận sự kiện của plugin khác" dưới đây). Một đích webhook do người vận hành đăng ký nhận sự kiện của **mọi** HTX mà mẫu chủ đề của nó khớp, mỗi sự kiện mang `htx_code` của nó (đích tự lọc nếu cần); riêng agent của một HTX chỉ đọc sự kiện của HTX mình.
- **Đăng ký nhận (người vận hành, không phải plugin):** `./dxos events subscribe pond-alerts "app.shrimp-ponds.*" http://n8n:5678/webhook/pond-alerts` (tên `[a-z][a-z0-9-]{1,40}`, mẫu là một chủ đề đủ hoặc tiền tố kết thúc bằng `.*`, đích nằm trong danh sách cho phép; chạy lại là cập nhật, giữ con trỏ), `./dxos events list` xem vị trí con trỏ và số lần thử, `./dxos events unsubscribe pond-alerts` gỡ cả con trỏ. Hướng dẫn cài đặt: [dev-setup.md](./dev-setup.md), mục "Hộp sự kiện".
- **Cách giao.** Mỗi đăng ký có con trỏ riêng và nhận sự kiện theo thứ tự `(txid, id)` (thứ tự giao dịch bắt đầu, rồi thứ tự dòng trong giao dịch; không phải thứ tự `id` thuần, để không bỏ sót sự kiện của giao dịch commit muộn), **ít nhất một lần**: nhận được 2xx thì con trỏ mới đi tiếp, nên một sự kiện có thể tới hai lần (sau khi dịch vụ khởi động lại giữa lúc gửi và lúc ghi con trỏ); đích dùng tiêu đề `X-Dxos-Event-Id` để bỏ trùng. Thân yêu cầu là `{id, occurred_at, htx_code, topic, subject, payload}`, `Content-Type: application/json`, thời hạn 10 giây, không theo chuyển hướng (3xx tính là lỗi vĩnh viễn). Lỗi tạm thời (lỗi mạng, hết giờ, mọi `5xx`, `408`, `429`): thử lại sau 5 giây rồi gấp đôi đến tối đa 5 phút, tối đa 12 lần. Lỗi vĩnh viễn (mọi `4xx` khác, ví dụ `400`, `401`, `403`, `404`, `410`, `422`): thử lại hai lần cách nhau 2 giây. Hết lượt thì trong một giao dịch: ghi `core.outbox_failures` (mã trạng thái và loại lỗi), ghi một dòng `platform.system_alerts` (nguồn `outbox`, báo cho quản lý) và đẩy con trỏ qua sự kiện đó. Một sự kiện hỏng vĩnh viễn của HTX này chỉ giữ sự kiện của HTX khác tối đa bốn giây; một đích tạm thời không nhận được (ví dụ đang tắt) giữ đăng ký đó tới khoảng 30 phút cho mỗi sự kiện. Đăng ký mới bắt đầu sau sự kiện mới nhất, không phát lại lịch sử.
- **Giới hạn đã biết.** `core.outbox` chưa có đường xoá hay giữ hạn: bảng chỉ lớn lên (chỉ ghi thêm, trigger từ chối `DELETE`). Một giao dịch nghiệp vụ còn mở làm chậm việc giao mọi sự kiện sau nó cho tới khi nó kết thúc (không sự kiện nào bị mất).
- Giao ít nhất một lần và đúng thứ tự trong từng nơi nhận; nơi nhận phải chịu được sự kiện lặp (dùng `id`). Hộp chỉ ghi thêm: không sửa hay xoá được sự kiện đã ghi.

**Nhận sự kiện của plugin khác (từ v1.44.0, cần `requires.core: ">=1.44.0"` và `events` trong `requires.services`).**

```yaml
events:
  receive:                        # 1-5 bên nhận
    - name: dragon-fruit-intake   # ^[a-z][a-z0-9-]{1,30}$, duy nhất trong app
      on: [app.dragon-fruit.intake.confirmed, app.dragon-fruit.intake.voided]   # 1-5 chủ đề đủ hoặc tiền tố ".*"
      path: /events/dragon-fruit-intake   # POST, không công khai, không trùng đường dẫn agent, kiểm tra, worker hay hành động
```

- **Đăng ký.** `./dxos install`, `upgrade` và `remove` ghi, cập nhật và xoá mỗi bên nhận thành một đăng ký `app-<id>-recv-<tên>` (tối đa 41 ký tự) trỏ tới `http://web:3000/api/internal/app-events/<id>/<tên>`. Một đăng ký chỉ có một mẫu chủ đề, nên mẫu là chủ đề đó (khi `on` chỉ có một chủ đề) hoặc tiền tố chung dài nhất của các chủ đề (`a.b.c` và `a.b.d` cho `a.b.*`); các chủ đề của một bên nhận phải có chung đoạn đầu, nếu không thì tách thành hai bên nhận. Web vẫn kiểm từng sự kiện với đúng danh sách `on`. Danh sách cho phép của outbox không đổi.
- **Cách giao.** `dxos-outbox` gửi tới web kèm `X-Dxos-Outbox-Secret`; web đọc lại sự kiện theo `id`, kiểm chủ đề, `htx_code` và việc app đang bật cho HTX đó, rồi gọi app qua cổng `:9081` bằng token `dxos-apps-actor` với `X-Dxos-Event-Id` và `X-Dxos-Htx`; thân là dòng outbox chuẩn. Route cổng loại `event` chỉ nhận POST từ token đó và xoá các header `X-DXOS-Acting-*` từ ngoài.
- **Việc của app.** Giao ít nhất một lần: ghi `received_events(event_id PRIMARY KEY, ...)` cùng giao dịch với tác động, gặp lại thì trả 2xx và không làm gì. Trả 5xx, 408 hoặc 429 là lỗi tạm (outbox thử lại), 4xx khác là lỗi vĩnh viễn. Sự kiện chỉ mang mã và đại lượng vật lý, không bao giờ mang số tiền hay thông tin cá nhân: muốn số tiền thì đọc qua `reads`.
- **Cấm.** App `generated: true` không được khai `events.receive`.

**Đọc số liệu của plugin khác (từ v1.44.0, `requires.core: ">=1.44.0"`).**

```yaml
reads:
  provide:                        # app cung cấp (1-10)
    - { name: ticket-amount, path: /internal/reads/ticket-amount }   # GET, tham số qua query, không công khai
  use:                            # app dùng (1-10)
    - { app: dragon-fruit, name: ticket-amount }
```

- **Gọi.** App dùng gọi `GET /core/reads/<app cung cấp>/<tên>?<query>` trên route `app-core` sẵn có (xác thực bằng `X-Dxos-App-Gateway` của chính nó, HTX lấy từ `X-Dxos-Htx`). Web kiểm app dùng đã khai `use`, app cung cấp đã khai `provide`, cả hai đang bật cho HTX, rồi gọi app cung cấp qua route cổng loại `read` (GET, `:9081`, token `dxos-apps-actor`, `X-Dxos-Htx`).
- **Giới hạn.** Chờ tối đa 5 giây, thân tối đa 64 KB, 600 lần mỗi phút cho mỗi cặp (app dùng, app cung cấp, HTX). Route `app-core` của cổng còn giới hạn chung 300 lần mỗi phút cho mỗi app gọi, nên trên thực tế một app đọc tối đa 300 lần mỗi phút. Mã trạng thái của app cung cấp được chuyển nguyên; quá giờ hoặc thân quá lớn trả 502.
- **App cung cấp** chỉ trả dữ liệu của HTX trong `X-Dxos-Htx`, chỉ các trường đã nêu trong README của nó, không có thông tin cá nhân.
- **Cấm.** App `generated: true` không được khai `reads`.

**Chủ đề của lõi và gói chè (từ v1.32.0, tên cố định; do web phát, đích nhận do người vận hành đăng ký như trên):**

| Chủ đề | Phát khi | Khoá của `payload` |
| --- | --- | --- |
| `core.notification.created` | một thông báo được ghi (một sự kiện cho mỗi người nhận) | `notification_id`, `type` |
| `core.proposal.created` | đề xuất của agent được tạo | `proposal_id`, `kind`, `agent`, `risk`, `origin` |
| `core.proposal.decided` | đề xuất được duyệt hoặc từ chối | `proposal_id`, `kind`, `agent`, `risk`, `decision` (`approved` hoặc `rejected`), `channel` |
| `tea.leaf_ticket.created` | phiếu cân chè tươi được ghi | `ticket_id`, `household_id`, `parcel_id`, `grade_id` |
| `tea.journal_entry.created` | nhật ký canh tác được ghi | `entry_id`, `parcel_id`, `activity_type`, `status` |
| `tea.disease_report.created` | báo cáo bệnh được gửi | `report_id`, `parcel_id`, `household_id`, `ai_disease_name` |
| `tea.batch.closed` | mẻ chế biến đóng | `batch_id`, `batch_code`, `out_of_band` |
| `tea.lot.created` | lô truy xuất được tạo | `lot_id`, `lot_code`, `status` |
| `app.<id>.<tên>` | plugin tự phát (trên) | tuỳ plugin |

`subject` của các chủ đề lõi là mã của đối tượng (mã thông báo, đề xuất, phiếu cân, ...). Mọi sự kiện thông báo mang HTX của ngữ cảnh nơi thông báo được ghi (HTX của yêu cầu, của nhật ký, của thửa), không đoán từ người nhận. `htx_code` NULL chỉ khi nơi ghi thật sự không có HTX (một nông hộ chưa thuộc HTX nào); sự kiện đó không giao cho agent của HTX nào. `tea.journal_entry.created` phát khi nhật ký được ghi, và khi một bản nháp (bản nháp phun thuốc do duyệt báo cáo bệnh tạo) được nông dân gửi đi và thành nhật ký chính thức; tạo bản nháp thì không phát.

#### Workflow n8n của plugin (`workflows`)

n8n chạy trong mạng lõi và giữ thông tin đăng nhập của lõi, nên một workflow có node Code hay Execute Command sẽ chạy mã của plugin ngay trong lõi. Vì vậy chỉ nhận một dạng: **hẹn giờ hoặc webhook, rồi gọi về chính app**. Mọi logic nằm trong app.

```yaml
requires: { core: ">=1.27.0" }
workflows:
  - { name: ping, file: workflows/ping.json }   # 1-5 mục; name ^[a-z][a-z0-9-]{1,30}$, không trùng; file .json trong thư mục app, tối đa 256 KB
routes:
  public: [/hooks]
```

`./dxos validate` (và bước `validate` của `install`, `upgrade`) kiểm từng tệp trước khi bất cứ thứ gì chạm tới n8n:

- Tệp là một đối tượng JSON, đúng một workflow, không có `pinData` hay `staticData` có nội dung.
- Chỉ sáu loại node của `n8n-nodes-base` (`wait` từ 1.43.0), mỗi loại với đúng `typeVersion` và đúng các tham số trong bảng dưới. Tham số hay khóa cấp node nào không có trong bảng đều bị từ chối, kèm tên node và tên khóa (danh sách cấm từng để lọt `options.proxy`, `options.pagination` và `httpRequest` bản 1, nơi cờ chuyển hướng không có tác dụng).
- Không node nào có `credentials`; không tham số nào (ở mọi độ sâu) là biểu thức n8n, tức chuỗi bắt đầu bằng `=`. Khóa cấp node chỉ gồm `parameters`, `id`, `name`, `type`, `typeVersion`, `position`, `webhookId`, `notes`, `notesInFlow`, `disabled` (không `executeOnce`, `retryOnFail`, `onError`, `continueOnFail`).
- `url` của `httpRequest` là chuỗi cố định `http://apisix:9081/apps/<id>/<đường dẫn>` (đường dẫn chỉ gồm chữ, số, `_`, `-`, `.`, `/`, không có `..`, không có `%`), và đường dẫn đó nằm dưới một tiền tố trong `routes.public` của app.
- `path` của `webhook` bắt đầu bằng `app-<id>/`.
- Id workflow `app-<id>-<name>` dài tối đa **36 ký tự**, vì n8n lưu id trong cột `varchar(36)`; dài hơn thì `validate` từ chối (ví dụ app `workshop-hygiene` với workflow `nightly-reminder` là 37).

| Node | `typeVersion` | Tham số được phép |
| --- | --- | --- |
| `httpRequest` | đúng `4.2` | `method` (`GET`, `POST`), `url`, `authentication` (chỉ `none`), `sendHeaders`, `headerParameters`, `sendQuery`, `queryParameters`, `sendBody`, `contentType` (chỉ `json`), `specifyBody` (`json`, `keypair`), `jsonBody` (chuỗi), `bodyParameters`, `options` chỉ có `timeout` (số nguyên 1000-60000) và `redirect` |
| `webhook` | đúng `2` | `path`, `httpMethod` (`GET`, `POST`), `responseMode` (`onReceived`, `responseNode`), `options` chỉ khi rỗng |
| `respondToWebhook` | số bất kỳ | `respondWith` (`noData`, `json`, `text`, `firstIncomingItem`, `allIncomingItems`; không bao giờ `redirect`), `responseBody` (chuỗi), `options` chỉ có `responseCode` (200-599) |
| `scheduleTrigger` | đúng `1.2` | `rule` |
| `noOp` | số bất kỳ | không có |
| `wait` (từ 1.43.0) | đúng `1.1` | `resume` (chỉ `timeInterval`), `amount` (số dương), `unit` (`seconds`, `minutes`, `hours`, `days`); tổng thời gian tối đa 7 ngày |

**Hẹn giờ không dày hơn một phút một lần.** `./dxos validate` không kiểm tần suất của `scheduleTrigger` ở Giai đoạn 0; workflow chạy dày hơn mỗi phút là lỗi của tác giả plugin (route công khai bị gọi dồn, và n8n lưu mỗi lần chạy).

##### Thao tác lõi cho workflow (từ v1.43.0)

Workflow có thể nhờ lõi làm một việc cố định mà không giữ bí mật nào: gọi `http://apisix:9081/workflow-core/<id-của-chính-app>/<thao-tác>`. Cổng API thêm danh tính và khoá nội bộ, nên n8n không có `credentials`.

```yaml
requires: { core: ">=1.43.0" }
workflows:
  - { name: care-idle, file: workflows/care-idle.json, on: chat.session.idle, ops: [care.nudge_staff] }
  - { name: care-daily-digest, file: workflows/care-daily-digest.json, ops: [care.daily_digest] }
```

- `on` (tuỳ chọn): chủ đề của hộp sự kiện (một chủ đề đầy đủ như `chat.session.idle`, hoặc tiền tố kết thúc bằng `.*`). `./dxos install` và `upgrade` đăng ký `app-<id>-<name>` tới `http://n8n:5678/webhook/app-<id>/<name>` bằng đúng đường của `./dxos events subscribe`; `./dxos remove` và `upgrade` (khi workflow bỏ `on`) gỡ đăng ký. Webhook của workflow phải có `path` `app-<id>/<name>`. Hỏng khi đăng ký thì lần cài hoặc nâng cấp hỏng và hoàn tác.
- `ops` (tuỳ chọn, 1 đến 5 mục): thao tác workflow này được gọi, chỉ trong danh sách cố định `care.nudge_staff`, `care.feedback_request`, `care.handoff_notify`, `care.daily_digest`, `care.demand_signals`. `validate` chỉ nhận `url` thao tác lõi khi `<id>` là id của chính app và thao tác nằm trong `ops` của workflow đó. Lõi kiểm lại khi nhận (app đã cài, thao tác được manifest khai, app bật cho HTX trong thân yêu cầu).
- Thân yêu cầu của `httpRequest` tới thao tác lõi chỉ có thể là `={{ $json.body }}` (chuyển nguyên sự kiện của hộp sự kiện, đúng từng ký tự) hoặc một đối tượng JSON cố định như `{}`. Mọi biểu thức khác vẫn bị từ chối, `credentials` vẫn bị cấm.
- Workflow `wait` chờ tối đa 7 ngày, ví dụ `care-delivered-feedback` chờ 2 ngày sau khi đơn giao.

Thân yêu cầu: `{ "id"?: <id sự kiện>, "htx_code"?: "TC", "subject"?: "<id>" }`, chính là phong bì của hộp sự kiện khi workflow chuyển nguyên `$json.body` (khoá khác bị bỏ). Ba thao tác theo sự kiện bắt buộc có `id` và lõi đối chiếu với dòng `core.outbox`: `session_id` của `care.feedback_request` lấy từ `payload` của dòng đó, nên sự kiện `app.<id>.order.delivered` của app phải mang `session_id` (không phải từ thân). Workflow hẹn giờ gửi `{}`: hai thao tác `care.daily_digest` và `care.demand_signals` khi đó chạy cho mọi HTX đã bật tư vấn khách và bật app. Trả `200 { "data": { "op", "results": [{ "htxCode", "status": "done" | "duplicate" | "skipped", "reason"? }] } }`; `403` (`EVENT_NOT_FOUND`) khi sự kiện không có trong outbox hay không khớp HTX, chủ đề, subject; `403` khi thao tác ngoài danh sách hoặc app chưa khai nó, hoặc app chưa bật cho HTX; `404` khi app chưa cài.

| Thao tác | Việc lõi làm | Bỏ qua (`skipped`) khi |
| --- | --- | --- |
| `care.nudge_staff` | Thông báo cán bộ (`officer`) và trưởng HTX (mỗi vai một thông báo, kèm đường dẫn `/<vai>/conversations/<mã phiên>`): một phiên đang chờ | không có phiên của HTX, phiên đã đóng, hoặc đã có người trả lời |
| `care.handoff_notify` | Thông báo người đã nhận phiên (đường dẫn theo vai của họ: trưởng HTX nếu họ giữ vai đó, không thì cán bộ), hoặc cán bộ nếu chưa ai nhận, kèm đường dẫn `/<vai>/conversations/<mã phiên>` | không có phiên của HTX |
| `care.feedback_request` | Một câu hỏi ý kiến cố định, lịch sự, gửi vào phiên Telegram của khách | sự kiện không có `session_id` của HTX, phiên không còn `open`, quá 30 ngày, đã được hỏi, khách đã từ chối, kênh không phải Telegram |
| `care.daily_digest` | Thông báo trưởng HTX: số phiên, phiên chờ và tối đa 5 dòng từ `summary_parts` | ngày không có phiên nào |
| `care.demand_signals` | Thông báo trưởng HTX hằng tuần: sản phẩm và nhu cầu khách hỏi nhiều (từ `intent.product` và `intent.intent` mà A13 ghi trên các tin trả lời của trợ lý, mỗi câu trả lời tính một lần) | tuần không có dữ liệu |

Thao tác theo sự kiện chạy một lần cho mỗi `(thao tác, id sự kiện)`; thao tác theo lịch chạy một lần cho mỗi `(thao tác, HTX, subject, ngày Việt Nam)` (bảng `platform.workflow_core_runs`; thao tác hằng tuần lấy thứ Hai của tuần làm ngày), nên sự kiện giao hai lần hay lịch chạy hai lần chỉ làm việc một lần. Thông báo đi qua dịch vụ thông báo của lõi (trong ứng dụng và Telegram), chung hạn mức 30 thông báo mỗi giờ cho mỗi app và HTX; chạm hạn mức thì kết quả là `skipped` với `reason: rate_limited` và lần gọi sau chạy lại được. Thao tác hỏng giữa chừng thì lượt chạy được trả lại để n8n thử lại.

**Route mà workflow gọi là route công khai.** Yêu cầu tới đó không mang danh tính người dùng hay HTX, và ai biết đường dẫn webhook của n8n cũng gọi được nó. Route này phải chạy lại nhiều lần được mà không hại, và coi mọi dữ liệu gửi tới là không tin cậy. Muốn làm việc theo HTX, app gọi API lõi ở chế độ app (xem trên).

**Nạp và tắt** (đã chạy thử trên n8n 2.47.2, bản ghim trong compose):

| Việc | Lệnh | Kết quả đo được |
| --- | --- | --- |
| Nạp | `n8n import:workflow --input=<tệp>` | Nạp theo `id`; nạp lại cùng `id` thì cập nhật, không tạo bản thứ hai, và đưa workflow về trạng thái chưa bật |
| Bật | `n8n publish:workflow --id=<id>` | n8n đang chạy nhận trong khoảng 15 giây, không cần khởi động lại |
| Tắt | `n8n unpublish:workflow --id=<id>` | Webhook trả 404 trong vòng 30 giây |
| Lưu trữ | nạp lại cùng `id` với `isArchived: true` | Workflow đã lưu trữ không bật lại được |
| Khôi phục | nạp lại với `isArchived: false`, rồi bật | Chạy lại bình thường |
| Chuyển hướng | node `httpRequest` (v4.2) với `parameters.options.redirect.redirect.followRedirects: false` | Mặc định node đi theo mã 302; khi tắt, đích của chuyển hướng không nhận yêu cầu nào. `./dxos` luôn đặt cờ này, và `validate` từ chối tệp bật nó |
| Nạp lại workflow đang bật | `n8n import:workflow` cùng `id` | Workflow về trạng thái chưa bật: webhook trả 404 sau lần nạp, nên nạp bản lưu trữ cũng tắt webhook dù `unpublish` lỗi (`./dxos` vẫn in cảnh báo) |
| Xóa | không có | CLI của n8n không có lệnh xóa; `--activeState=fromJson` không dùng được ở chế độ chạy thường |

Bước `workflows` (bước cuối của `prepare` và `upgrade-prepare`) chuẩn hóa mỗi workflow (`id` là `app-<id>-<name>`, `name` là `app:<id>:<name>`, `active: false`, `isArchived: false`, `settings` chỉ giữ `executionOrder`, mọi khóa khác bị bỏ) và đặt vào `docker/runtime/<project>/n8n/apps/<id>/`: `<name>.json` để nạp và bật, `<name>.archived.json` (cùng `id` và `name`, không node, `isArchived: true`) để tắt rồi nạp, và tệp `.imported` do `./dxos` tạo sau lần nạp đầu tiên.

- **Cài:** sau khi container khỏe và trước khi ghi nhận cài đặt, `./dxos` nạp rồi bật từng workflow. Lỗi ở đây hoàn tác cả lần cài: container bị gỡ, `abort` chạy, rồi mọi workflow đã nạp được tắt và lưu trữ.
- **Nâng cấp:** nạp lại rồi bật lại; workflow không còn trong manifest được tắt rồi lưu trữ. Nâng cấp hỏng ở bước chuẩn bị thì thư mục đặt tệp về như cũ; hỏng sau khi đã chạm tới n8n thì bộ cũ (lưu trong `previous/` của thư mục đó, tên ghi trong nhật ký) được nạp và bật lại, còn workflow do lần nâng cấp này thêm bị tắt và lưu trữ.
- **Gỡ (kể cả `--purge`):** tắt và lưu trữ workflow trước, rồi mới gỡ container và đăng ký; nếu n8n không nhận lệnh thì app được giữ nguyên để thử lại. Cài lại app thì workflow được khôi phục.
- n8n đang chạy thì `./dxos` chạy lệnh trong container đó. n8n đang tắt (nó là nhóm dịch vụ tùy chọn, `make up-workflow`) thì `./dxos` chạy bằng một container n8n tạm và in một dòng nói rõ; thay đổi có hiệu lực khi n8n được bật.
- App không khai `workflows` (và chưa từng có) thì `./dxos` không gọi n8n.

#### Bảng số liệu của plugin (`dashboards`)

Khai báo thẻ số liệu của app để màn hình Tổng quan hiển thị. `./dxos validate` kiểm khai báo, manifest đã cài lưu nó, và từ lõi 1.29.0 màn hình Tổng quan của từng vai trò gọi `path` rồi hiện thẻ (xem dưới). Cần `requires.core: ">=1.27.0"`.

```yaml
dashboards:                                  # 1-6 mục
  - id: tank-overview                        # ^[a-z][a-z0-9-]{1,30}$, không trùng
    title_vi: Tổng quan bể                   # 1-60 ký tự
    path: /dashboards/tank-overview          # GET, dưới một tiền tố trong routes.protected
    roles: [manager, officer]                # mọi vai phải được vào tiền tố dài nhất chứa path
```

Hợp đồng phản hồi (chốt ngay để plugin không phải sửa khi giao diện có): `GET /apps/<id><path>` kèm token người dùng trả `{"cards": [{"label_vi", "value", "unit", "status", "href"}]}`, tối đa 12 thẻ. `label_vi` 1–40 ký tự; `value` là số hoặc chuỗi tối đa 20 ký tự; `unit` tùy chọn, tối đa 16 ký tự; `status` là `ok`, `warn` hoặc `alert` (mặc định `ok`); `href` tùy chọn, là đường dẫn trong app.

**Nơi thẻ hiện (từ lõi 1.29.0).** Với mỗi app đã bật cho HTX và khai `dashboards` cho vai trò của người xem, trang Tổng quan gọi `GET /apps/<id><path>` bằng token của người dùng (cùng đường đi và cùng giới hạn với `feed`): chờ tối đa 1,5 giây, đọc tối đa 64 KB, nhớ kết quả tốt 15 giây và lỗi 5 giây cho mỗi (app, đường dẫn, HTX, vai trò). Lõi kiểm từng thẻ theo hợp đồng trên; thẻ sai khuôn (nhãn hay giá trị quá dài, đơn vị quá dài, `href` tuyệt đối hoặc chứa `..`) bị bỏ riêng thẻ đó, quá 12 thẻ thì bỏ phần dư, `status` lạ thành `ok`; app trả chậm, lỗi hay sai khuôn thì chỉ mất thẻ của chính nó, trang vẫn hiện. Mọi chữ hiện dạng văn bản thuần; thẻ chỉ là liên kết khi có `href`, và `href` mở trang của app trong khung (`/<vai>/apps/<id><href>`). HTX không có gói `tea-core` thấy trang Tổng quan trung tính (lời chào, tên HTX, thông báo, thời tiết, thẻ của app); HTX có `tea-core` giữ nguyên Tổng quan chè và thấy khối thẻ ở cuối khi có thẻ. Câu trả lời được nhớ 15 giây và hiện cho mọi người cùng HTX và cùng vai trò, nên thẻ không được phụ thuộc vào từng người dùng. Thẻ có `href` chỉ là liên kết khi app có mục menu cho vai trò đó; không thì thẻ hiện không có liên kết.

#### Chỉ tiêu chiến lược của plugin (`strategy`)

Khai báo để agent chiến lược (A11) lập kế hoạch quý cho cả ngành của app, không chỉ ngành chè. `./dxos validate` kiểm khai báo. Cần `requires.core: ">=1.45.0"` và app phải cung cấp một route đọc trong `reads.provide`.

```yaml
requires: { core: ">=1.45.0" }
reads:
  provide:
    - { name: quarter-figures, path: /internal/reads/quarter-figures }
strategy:
  figures_read: quarter-figures              # tên một mục trong reads.provide của chính app
  goals:                                     # 1-4 mục, key không trùng
    - { key: harvest_kg, label_vi: Sản lượng tôm thu hoạch, unit_vi: kg, direction: up, cumulative: true }
```

- `key` khớp `^[a-z][a-z0-9_]{1,39}$`; `label_vi` 1–40 ký tự; `unit_vi` 1–12 ký tự; `direction` là `up` hoặc `down`; `cumulative` là boolean (chỉ tiêu cộng dồn trong quý).
- **Đường đọc.** Lõi gọi `GET <path>?season=YYYY-Qn` của route `figures_read` (cùng đường đi với `reads`: token `dxos-apps-actor`, `X-Dxos-Htx`, chờ tối đa 5 giây, đọc tối đa 64 KB). Quý tính theo giờ +07:00, nửa mở: `[00:00 ngày đầu quý, 00:00 ngày đầu quý sau)`. Plugin trả `{"figures": {"<key>": số | null}}`, `null` khi không có dữ liệu; thiếu hoặc sai `season` trả 400.
- Khoá lạ bị bỏ; giá trị không phải số hữu hạn hoặc null thì cả plugin đó coi như không đọc được: chỉ tiêu của nó là null, A11 ghi cảnh báo và vẫn lập kế hoạch với các chỉ tiêu còn lại.
- **Cấm.** App `generated: true` không được khai `strategy`.

## 3. Đăng nhập, claim và ranh giới tin cậy

Trên route cần đăng nhập, app nhận `Authorization: Bearer <access token>` của người dùng. Token đã được APISIX kiểm chữ ký, hạn dùng, `aud` và vai trò. Phần payload (JWT, base64url) có các claim:

| Claim | Ý nghĩa |
| --- | --- |
| `sub` | id người dùng Keycloak |
| `name`, hoặc `preferred_username` khi thiếu `name` | tên hiển thị |
| `htx_code` | mã HTX của người dùng (ví dụ `TC`) |
| `realm_access.roles` | vai trò; chỉ dùng `farmer`, `officer`, `accountant`, `manager` |

**Ranh giới tin cậy:**
- App **không** kiểm chữ ký token, chỉ giải mã nó. Với request của người dùng, APISIX đã kiểm token trước khi chuyển tới app.
- **App chỉ tin request đi qua gateway (từ v1.24.0).** Mọi app đã cài vẫn dùng chung mạng `dxos-apps-net` (§7) và gọi thẳng được `app-<id>:<port>`, nên mỗi app có một bí mật riêng: `dxos-cli` tạo 32 byte ngẫu nhiên (base64url) và ghi vào tệp env của app (`docker/runtime/<project>/apps/<id>.env`, mode 0600, khoá `DXOS_APP_GATEWAY_SECRET`, có cho mọi app, không chỉ app có database). Mọi route của app trong APISIX (công khai, cần đăng nhập, agent và actor) đặt header `X-Dxos-App-Gateway` bằng bí mật đó. App trả 403 cho request thiếu hoặc sai header (so sánh thời gian không đổi); chỉ `GET /healthz` mở, cho kiểm tra sức khoẻ của Docker. Thiếu biến môi trường thì app từ chối mọi thứ trừ `/healthz` và ghi log một lần. Nhờ vậy một app khác không giả được request tới app này, kể cả với token tự tạo hay route công khai. Mini-app viết bằng appkit chỉ cần gọi `appkit.require_gateway(app)` ngay sau khi tạo `FastAPI`; app không dùng appkit (như `hello` và `hub-mobile`) tự kiểm header, xem `miniapps/hello/app.py`.
- **Còn lại:** bí mật nằm trong tệp env và trong tệp route của gateway, nên ai đọc được chúng (người có quyền trên máy chủ) vẫn giả được request. App độc hại vẫn đọc được dữ liệu mà chính nó được cấp (schema riêng, token của người dùng khi người dùng mở app đó), nên vẫn **chỉ cài app tin cậy**. `hub-mobile` (đã đóng băng) chưa có kiểm tra này.
- **Nâng cấp từ bản trước:** `make platform-up` (qua `gateway-sync`) tạo bí mật cho app đã cài, thêm header vào route, thêm `env_file` vào tệp compose của app và tạo cờ `<id>.recreate`; bước cuối của `platform-up` build lại image và tạo lại container có cờ, để app chạy mã có kiểm header và đọc bí mật mới. Chỉ tạo lại container thì app cài trước v1.24 vẫn chạy image cũ không kiểm header, tức là vẫn mở.
- Claim từ gateway là dữ liệu đã kiểm, nhưng app vẫn đọc cẩn thận: claim lạ hoặc thiếu thì coi như không có vai trò, không được làm app lỗi. Xem `read_claims` trong `miniapps/tea-tour/tea_tour/claims.py` và `claims` trong `miniapps/hello/app.py`.
- App vẫn tự kiểm vai trò cho từng trang (phòng thủ nhiều lớp). `tea-tour` trả 403 khi vai trò không khớp.
- **Mọi truy vấn lọc theo `htx_code` lấy từ token**, không bao giờ theo giá trị từ URL hay form.
- Trên route công khai, app không nhận header `Authorization` (web bỏ header của trình duyệt), nên phải tự validate mọi dữ liệu vào.

**Đọc dữ liệu lõi:** gọi `http://apisix:9081/api/data/graphql` và chuyển tiếp nguyên header `Authorization` của người dùng (xem `miniapps/tea-tour/tea_tour/core_client.py`). Hasura áp quyền theo dòng bằng `htx_code` của chính token, nên app chỉ thấy dữ liệu của HTX người dùng. App không đọc bảng lõi trực tiếp.

**Ghi vào lõi (Core Action API, từ lõi 1.21.0):** app muốn ghi một việc vào dữ liệu của lõi (không giữ bảng cô lập) gọi `POST` hoặc `GET` tới `${DXOS_CORE_INTERNAL_URL}/api/internal/apps/...` (mặc định `http://apisix:9081`, chỉ cổng nội bộ) và chuyển nguyên header `Authorization` của người dùng. Lõi kiểm lại token (client đăng nhập của web, không nhận token dịch vụ), đòi vai `manager` và lấy HTX từ claim `htx_code`, nên app không thể ghi cho HTX khác; chi tiết ở [rules-and-limits.md](./rules-and-limits.md) mục 3.29 và [api-contract.md](./api-contract.md). Hành động hiện có là bán hàng: `GET /api/internal/apps/sales/sellable-lots`, `POST /api/internal/apps/sales/retail-orders` và `POST /api/internal/apps/sales/retail-orders/<external_ref>/cancel`. App gửi `external_ref` ổn định (mã đơn của app) để gửi lại không tạo bản thứ hai, chờ tối đa 5 giây, và coi 4xx là bị lõi từ chối còn 5xx hay hết thời gian là lõi chưa trả lời. App dùng API này khai `requires.core: ">=1.21.0"` (như `tea-shop` 0.4.0).

**tea-shop 0.4.0:** sản phẩm có thêm `lot_id` (lô `QR_EXPORTED` của HTX, chọn từ `sellable-lots`) và `pack_net_g` (gam tịnh mỗi gói), cùng có hoặc cùng rỗng (`migrations/003_core_lots.sql`, kèm `orders.core_order_no`). Khi trưởng HTX xác nhận đơn, app ghi đơn lẻ vào sổ bán hàng của lõi trước rồi mới chuyển `CONFIRMED`; lô không đủ (409 `LOT_STOCK_SHORT`) hoặc lõi không trả lời thì đơn giữ nguyên trạng thái và trang báo lỗi. Huỷ đơn đã ghi gọi huỷ ở lõi trước để trả lại tồn lô. Đơn không có dòng gắn lô không gọi lõi. Cấu hình: biến `DXOS_CORE_INTERNAL_URL`. Chi tiết ở README của app.

### Nhận sự kiện liên-plugin và phục vụ đọc nội bộ (từ v1.44.0)

- **Mã sự kiện.** `id` trong thân và `X-Dxos-Event-Id` là chuỗi số thập phân (cột `core.outbox.id` là `bigint`); app đọc được cả chuỗi lẫn số.

App khai `events.receive` hoặc `reads.provide` nhận request từ **web**, không từ người dùng: token là của client `dxos-apps-actor`, kèm `X-Dxos-Htx` (HTX lấy từ header này, không từ token), và với sự kiện còn có `X-Dxos-Event-Id`. Cả hai route là loại riêng, không dùng chung với route người dùng, agent hay actor duyệt đề xuất.

**Python (appkit):** `app.post("/events/x")(appkit.receive_event(handler))` gọi `handler(request, htx_code, event_id)`; `app.get("/internal/reads/y")(appkit.serve_read(handler))` gọi `handler(request, htx_code)`. Handler đồng bộ hay `async` đều được, trả `dict`/`list` thì thành JSON. Token không phải của `dxos-apps-actor` trả 403; thiếu token, `X-Dxos-Htx` hợp lệ hay (với sự kiện) `X-Dxos-Event-Id` trả 401.

**Go (theo `miniapps/rice-coop/server.go`):** thêm hai loại route vào `routeKind` và nhánh actor của `readClaims`:

```go
const (
	eventRoute routeKind = iota + 10 // the web relaying an outbox event: actor token, X-Dxos-Htx, X-Dxos-Event-Id
	readRoute                        // the web relaying an app read: actor token, X-Dxos-Htx
)

// inside readClaims, where payload.Azp == actorClient:
if kind == eventRoute || kind == readRoute {
	htx := header.Get("X-Dxos-Htx")
	if !htxPattern.MatchString(htx) || (kind == eventRoute && (header.Get("X-Dxos-Event-Id") == "" || len(header.Get("X-Dxos-Event-Id")) > 128)) {
		return Claims{}, false
	}
	return Claims{Sub: payload.Sub, Htx: htx, Actor: true}, true
}
```

Trong `protected`, hai loại này giống `actorRoute`: token không phải của actor thì 403. `knownRoles` có thêm `accountant`. Mọi truy vấn lọc theo `claims.Htx` lấy từ header.

**Chống trùng sự kiện (giao ít nhất một lần):** mỗi app nhận sự kiện có bảng

```sql
CREATE TABLE received_events (
  event_id    text PRIMARY KEY,
  topic       text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
```

Trong **cùng giao dịch** với tác động nghiệp vụ: `INSERT INTO received_events ... ON CONFLICT (event_id) DO NOTHING`; không chèn được dòng nào (đã có) thì dừng và trả 2xx, không làm gì thêm. Lỗi giữa chừng thì giao dịch hoàn tác cả hai, nên lần gửi lại vẫn chạy đủ. Sự kiện hợp lệ nhưng app không cần xử lý cũng trả 2xx; chỉ lỗi vĩnh viễn thật mới trả 4xx (web đổi thành 422 và cảnh báo trưởng HTX).

## 4. Giao diện: HTML không script

- Trang render phía server, chỉ HTML và form, không JavaScript.
- Web gắn cho mọi phản hồi dưới `/apps/` hai header:
  - `Content-Security-Policy: default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'self'`
  - `X-Content-Type-Options: nosniff`
- Vì CSP đó:
  - không có `<style>` nội tuyến hay thuộc tính `style`; dùng stylesheet chung;
  - ảnh chỉ lấy từ cùng origin hoặc `data:`;
  - form chỉ gửi về cùng origin.
- Trang cần đăng nhập hiện trong khung ứng dụng `/<role>/apps/<id>/<path>`, bên trong `<iframe sandbox="allow-forms allow-same-origin allow-top-navigation-by-user-activation allow-downloads">`. Khung không có `allow-scripts` nên app không đọc được cookie hay DOM của ứng dụng chính. Link ra ngoài app cần `target="_top"`.
- Trang công khai mở thẳng toàn màn hình, ví dụ `/apps/tea-tour/public/TC`.
- Thoát HTML mọi dữ liệu người dùng gửi (Jinja2 bật autoescape; với thư viện chuẩn dùng `html.escape`).
- Sau một POST, chuyển hướng 303 về trang GET (mẫu POST/redirect/GET).

**Chế độ sáng/tối (`?theme=`):**
- Khung ứng dụng thêm `?theme=light` hoặc `?theme=dark` vào URL của iframe theo lựa chọn đã lưu của người dùng. Khi người dùng chọn "Theo hệ thống" thì không có tham số.
- App đặt `data-theme="light|dark"` trên `<html>` **chỉ khi** giá trị đúng là `light` hoặc `dark`.
- App giữ `theme` qua mọi link, form (trường ẩn) và chuyển hướng của nó. Xem `href()` trong `tea_tour/main.py` và `theme_input` trong `hello/app.py`.
- Không có `data-theme` thì `/dxos-app.css` theo cài đặt hệ thống (`prefers-color-scheme`).

### Stylesheet chung `/dxos-app.css`

Thêm `<link rel="stylesheet" href="/dxos-app.css">` vào mọi trang. Tệp do web phục vụ, không cần phiên đăng nhập, chạy được không cần script (nguồn: `apps/web/public/dxos-app.css`).

- **Token:** màu, cỡ chữ, bo góc, khoảng cách (`--color-*`, `--font-size-*`, `--rounded-*`, `--spacing-*`). Giá trị giống hệt `apps/web/src/styles/globals.css`, có test kiểm tra (`theme-tokens.test.ts`). Có bộ giá trị cho sáng, tối theo hệ thống, và `data-theme`. Khi tự viết CSS thì chỉ dùng token, không dùng mã màu cứng.
- **Phần tử có sẵn kiểu:** `body`, `main`, `a`, `h1`–`h3`, `p`, `table`/`th`/`td`, `form`, `label`, `input`, `select`, `textarea`, `button`, kèm trạng thái focus và chuyển động giảm.
- **Lớp:**
  - `button.secondary`: nút phụ;
  - `.notice`: thông báo thông tin;
  - `.error`: thông báo lỗi;
  - `.pill`: nhãn trạng thái nhỏ.
- **Bảng xếp chồng trên điện thoại:**
  - Dưới 640 px, mỗi dòng bảng thành một thẻ để không cột nào bị khuất sau mép cuộn (khung không script không có gợi ý cuộn).
  - Gắn `data-label="<tên cột>"` cho mỗi ô `<td>`: ô có nhãn hiện tên cột bên trái và giá trị bên phải; ô không có nhãn (ví dụ một nút) chiếm cả chiều ngang thẻ.
  - Hàng tiêu đề được ẩn bằng hình ảnh nhưng vẫn còn cho trình đọc màn hình.
  - Vì các phần của bảng chuyển sang `display: block`, một số trình đọc màn hình bỏ ngữ nghĩa bảng. Nên thêm `role="table"`, `role="rowgroup"` (cho `thead` và `tbody`), `role="row"`, `role="columnheader"` và `role="cell"`, như `tea_tour/templates/manager.html`.

## 4b. Bộ giao diện dùng chung (app kit)

Bản gốc nằm ở `platform/appkit/` (`appkit.py`, `kit.html`, `showcase.html`) và `apps/web/public/dxos-app.css`. Mỗi app tự đủ vì image dựng từ thư mục của chính nó, nên hai tệp được **chép** vào gói của app: `<gói>/appkit.py` và `<gói>/templates/kit.html`.

- `make appkit-sync` chép bản gốc vào các app có giao diện (`leaf-purchase`, `tea-shop`, `farm-supply`, `tea-tour`, `custom-books`, `htx-dashboard`; danh sách nằm trong `scripts/appkit-sync.sh`). `make lint` chạy `scripts/appkit-sync.sh --check` và báo lỗi nếu một bản chép lệch hoặc thiếu.
- Không sửa bản chép trong app: sửa bản gốc rồi chạy `make appkit-sync`. Xem mọi thành phần với dữ liệu mẫu ở `platform/appkit/showcase.html`.
- Dùng trong template: `{% import "kit.html" as kit %}`. Trong CSS và HTML không có `style=` hay `<script`; chiều dài thanh biểu đồ là thuộc tính SVG.

**Macro (`kit.<tên>`) và HTML sinh ra:**

| Macro | HTML |
|---|---|
| `app_header(title, subtitle=None)` + `{% call %}` | `<header class="app-header">` có một `<h1>`; phần thân `call` là các nút hành động |
| `tabs(items, current)` | `<nav class="tabs" aria-label="Điều hướng trong ứng dụng">`; `items` là `(khoá, nhãn, href)`, mục hiện tại có `aria-current="page"` |
| `stats(items)` | `<ul class="stats">`; mỗi mục `{label, value, hint}` (`hint` không bắt buộc) |
| `chart(title, rows, unit="")` | `<figure class="chart">`; `rows` từ `appkit.chart_rows`; mỗi dòng một `<rect width="62%">` |
| `pagination(page, prev_href, next_href)` | `<nav class="pagination" aria-label="Phân trang">` với "Trang 2/5 · 87 dòng"; không hiện gì khi `page.total == 0` |
| `empty(message, action_label=None, action_href=None)` | `<p class="empty">` |
| `field_error(errors, name)` | `<span class="field-error" role="alert">` dưới ô nhập; không có lỗi thì không sinh gì |
| `steps(labels, current)` | `<ol class="steps">`; bước hiện tại `aria-current="step"`, bước trước đó `data-state="done"` |
| `export_link(href, label="Tải CSV")` | `<a class="button secondary" href>` |
| `print_link(href, label="Bản in")` | `<a class="button secondary" href target="_top">` |
| `print_bar(back_href)` | `<p class="no-print">` có hướng dẫn Ctrl+P và liên kết "Quay lại ứng dụng" |

**Mẫu chỉ cần CSS (viết HTML trực tiếp):**

- `<form class="toolbar" method="get">`: ô tìm, bộ lọc, khoảng ngày và nút, tự xuống dòng.
- `<ul class="cards"><li class="card">…</li></ul>`: lưới thẻ cho trang công khai.
- `<details class="disclosure"><summary>Thêm …</summary>…</details>`: khối mở ra cho biểu mẫu thêm.
- `<span class="actions">` quanh các nút nhỏ trong một dòng bảng (một `<form>` bọc một nút vẫn được); `a.button` là liên kết trông như nút (thêm `secondary` cho nút phụ); `.danger` cho nút huỷ, xoá.
- `<form class="toolbar">`: ô tìm (`type="search"`) giãn được, ô chọn và ngày giữ chiều rộng tự nhiên, các nút nằm cuối hàng cuối; trên điện thoại mỗi ô một hàng.
- Nút trong ô bảng và trong `.actions` gọn hơn (cao 34 px) để một dòng bảng cao khoảng 44 px.
- `input[type=checkbox|radio]` có cỡ bình thường, cùng một dòng với nhãn: `<label><input type="checkbox"> Chữ</label>`, hoặc ô nhập rồi tới `<label for>` ngay sau nó (trong `<form>`).
- Nhãn trạng thái: `.pill` (xanh: đang dùng, xong), `.pill.neutral` (xám: ngừng, đóng, đã qua), `.pill.warn` (hổ phách: chờ, mới, chưa thanh toán), `.pill.danger` (đỏ: đã huỷ, vô hiệu).
- `stats` tự chia đều hàng cho 3, 4 hay 5 ô; trên điện thoại hai cột, ô lẻ cuối chiếm cả hàng.
- Biểu mẫu trong `.card` không có khung riêng.
- Trang in: `.signature` (ô bảng hoặc khối) chừa khoảng 4,5 rem trống để ký tay; bảng trong `.print-sheet` rộng hết khổ, viền đen mảnh.
- Trang in: `<body class="print-sheet">`, `.no-print` ẩn khi in, `.print-only` chỉ hiện khi in; `@media print` bỏ nền, màu, điều hướng và nút.

**Hàm Python (`appkit`):**

- `page_of(raw, total, size=25)` trả `Page` (`number`, `pages`, `offset`, `has_prev`, `has_next`); thiếu, sai hoặc vượt trang cuối đều ra một trang hợp lệ.
- `parse_date(raw)` (đúng `YYYY-MM-DD`), `parse_int(raw, low, high)`: trả `None` khi sai.
- `like_pattern(q)`: thoát `\ % _` rồi bọc `%…%`, dùng với `ILIKE %s ESCAPE '\'` và tham số SQL.
- `money(vnd)` ("9.000 ₫"), `number(value, digits=1)` ("12,5"), `vn_date`, `vn_datetime` (giờ Asia/Ho_Chi_Minh).
- `chart_rows(pairs, fmt=number)`: độ dài cột theo phần trăm của giá trị lớn nhất.
- `csv_filename(app_id, htx_code, name, day)` (chỉ ASCII), `csv_response(filename, header, rows)`: UTF-8 có BOM, CRLF, `content-disposition: attachment`; ô chữ bắt đầu bằng `=`, `+`, `-`, `@` được thêm `'` phía trước.
- `shell_url(role, app_id, path="/")`: địa chỉ trang khung (`/manager/apps/tea-shop/orders`) cho liên kết quay lại từ trang in.

## 5. Database: `DXOS_APP_DB_URL` và migration

Khi manifest khai `database`, `dxos install`:
1. Tạo role `app_<id>`: `LOGIN`, không superuser, không tạo database hay role, không replication, không bỏ qua RLS, `CONNECTION LIMIT 10`. Mật khẩu sinh ngẫu nhiên; server chỉ nhận SCRAM verifier, không bao giờ nhận mật khẩu dạng rõ.
2. Tạo schema `app_<id>` do role đó sở hữu. Role không có quyền trên bảng lõi; test `tea-tour` chứng minh điều này.
3. Chạy migration (bên dưới), rồi ghi tệp env `docker/runtime/<project>/apps/<id>.env` (quyền 600, git-ignored) chứa một dòng:

   ```
   DXOS_APP_DB_URL=postgresql://app_<id>:<mật khẩu>@postgres:5432/agrimarket
   ```

   Compose của app nạp tệp này, nên app đọc biến môi trường `DXOS_APP_DB_URL`.

**Khi kết nối:**
- Đặt `search_path` về schema của app, ví dụ `options="-c search_path=app_tea_tour"` với psycopg.
- Giữ số kết nối đồng thời dưới 10, vì quá giới hạn thì Postgres từ chối. `tea-tour` dùng `threading.BoundedSemaphore(8)` và trả trang 503 "Hệ thống đang bận" khi không có chỗ trong 2 giây.
- Không giữ kết nối trong lúc chờ lõi.

**Migration:**
- Là các tệp `*.sql` trong `database.migrations`, chạy **theo thứ tự tên tệp** (nên đặt tên `001_init.sql`, `002_...`).
- Chạy trên một kết nối **đăng nhập bằng chính role của app**, với `search_path` là schema của app; không chạy bằng superuser. Migration chỉ làm được những gì role app làm được: không tạo extension, không đụng schema khác. `gen_random_uuid()` có sẵn.
- Mỗi tệp chạy trong một transaction. `COMMIT` viết trong tệp sẽ phá tính "một tệp một transaction", nhưng chỉ ảnh hưởng schema của app; đừng viết.
- Tệp đã chạy được ghi vào `app_<id>.schema_migrations(file, applied_at)` **chỉ theo tên tệp, không có checksum**. Sửa một tệp đã chạy không có tác dụng với bản cài hiện có; luôn thêm tệp mới. Một bản cài dev chưa `--purge` vẫn giữ tệp cũ.
- **Mọi bảng** của schema (trừ `schema_migrations`) phải có cột `htx_code text NOT NULL`. CLI kiểm sau mỗi tệp và một lần nữa trên phiên mới khi xong; thiếu thì cài thất bại và được hoàn tác.
- Không dùng `ALTER DEFAULT PRIVILEGES` hay cấp quyền ở database khác: role còn quyền `CONNECT` vào các database khác qua `PUBLIC` (ruling R17), và quyền để lại ở đó làm `--purge` báo lỗi (tệp env được giữ, cần admin chạy `DROP OWNED BY app_<id>` ở database đó).

**Gỡ:**
- `./dxos remove <id>` giữ schema, role và tệp env, nên cài lại thì thấy lại dữ liệu cũ.
- `./dxos remove <id> --purge` xoá cả ba:
  - `DROP SCHEMA ... CASCADE`;
  - `DROP OWNED BY` rồi `DROP ROLE`;
  - xoá tệp env.
- CLI từ chối xoá schema (không xoá gì) khi có đối tượng ngoài schema phụ thuộc vào nó. Phép kiểm này chỉ xét phụ thuộc vào bảng, kiểu và hàm của schema.

### Mẫu sổ của `custom-books` (0.3.0)

`custom-books` chỉ còn các mẫu không trùng bản ghi lõi: `cashbook` (sổ thu chi), `meeting` (biên bản họp), `handover` (giao nhận vật tư), `visitors` (khách tham quan), `craftlog` (sổ sản xuất làng nghề mây tre đan, mẫu ngoài ngành chè) và `blank` (sổ trống). Bốn mẫu `picking`, `spraying`, `fertilising`, `pest` đã gỡ vì trùng nhật ký và lịch thu hái của lõi. Sổ đã tạo từ các mẫu đó vẫn chạy như sổ thường; đề xuất `book.create` còn mở với khoá đã gỡ bị từ chối khi duyệt. Ảnh cửa hàng `store/*.png` còn cho thấy mẫu đã gỡ, xem `docs/dev-setup.md`.

### App chỉ đọc không database: `htx-dashboard`

Manifest không khai `database` thì `./dxos install` không tạo role hay schema, không ghi `DXOS_APP_DB_URL` và `remove` không còn gì để xoá (`--purge` không cần). App chỉ đọc dữ liệu lõi qua gateway (`http://apisix:9081/api/data/graphql`) bằng chính token và vai của người gọi, như phần "đọc nông hộ qua Hasura" của `leaf-purchase`, nên Hasura lọc theo `htx_code` của token và app không thể đọc nhiều hơn người xem. Khuôn của `htx-dashboard`:

- Mỗi truy vấn là một hằng, biến đi riêng (không ghép chuỗi). Các khối chạy song song, mỗi khối có hạn giờ riêng và kết thúc bằng giá trị hoặc lỗi: một khối hỏng chỉ làm khối đó hiện "Chưa lấy được dữ liệu, thử tải lại".
- Truy vấn danh sách có `limit` và trang nói rõ khi danh sách có thể đã bị cắt; truy vấn chỉ cần vài cột thì chỉ xin các cột đó.
- Tên trường gốc theo quy ước mặc định của Hasura: bảng schema `public` là tên bảng, bảng của schema khác là `<schema>_<bảng>` (ví dụ `telemetry_sensor_daily`). Kiểu của biến phải đúng kiểu cột: cột Prisma là `timestamp` (UTC, không có múi giờ), cột `telemetry` là `timestamptz`, `day` là `date`.
- Bộ kiểm `make apps-smoke` có một khối cho app: mọi tab trả 200 cho trưởng HTX, không trang nào chứa chữ báo lỗi khối, các con số gieo sẵn xuất hiện, `officer` và `farmer` bị gateway từ chối, thửa của HTX khác cho trang không tìm thấy.

**View `telemetry.sensor_daily`** (`platform/postgres/init/07-telemetry-views.sql`, lõi `>=1.13.0`): số đo cảm biến có thể lên hàng chục nghìn dòng mỗi thửa trong kho nóng, nên lõi có sẵn một view tóm tắt theo (`htx_code`, `parcel_code`, `sensor`, ngày giờ Việt Nam) với `reading_count`, `min_value`, `max_value`, `avg_value`, `first_ts`, `last_ts`. View không lưu gì, được Hasura theo dõi như `telemetry_sensor_daily` với cùng bộ lọc `htx_code` của bảng gốc cho `manager` và `officer`, `farmer` không có quyền. App khác cần biểu đồ theo ngày dùng view này, không tải số đo thô.

## 6. Origin, CSRF và giới hạn tần suất công khai

- **Chống gửi form chéo trang (R18):** web gắn token của người dùng vào route cần đăng nhập, nên một request không phải `GET`/`HEAD` dưới `/apps/` bị trả **403** và không được chuyển tiếp khi:
  - header `Origin` có mặt và khác cả `<scheme>://<Host>` của request lẫn origin của `AUTH_URL` (kể cả `Origin: null`);
  - hoặc không có `Origin` nhưng trình duyệt gửi `Sec-Fetch-Site: cross-site`.

  Form của app gửi từ chính trang của app nên luôn qua được. Đặt `AUTH_URL` đúng URL công khai khi web chạy sau một reverse proxy TLS.
- **Giới hạn route công khai:** **10 request mỗi phút cho mỗi IP**, tính chung cho mọi app, quá thì trả **429** kèm thông báo tiếng Việt.
  - IP là phần tử đầu của `X-Forwarded-For`, như `/api/register`.
  - Giới hạn tính trong từng tiến trình web.
  - Bảng đếm giữ tối đa 10.000 IP; khi đầy, IP mới dùng chung một nhóm.
  - Route cần đăng nhập không bị tính.
- **Biến `DXOS_APP_PUBLIC_LIMIT`** (container `web`, đọc qua Compose interpolation, mặc định `10`) đổi giới hạn. CI nâng nó lên 1000 cho các spec trình duyệt cùng chạy từ một IP. Máy demo chạy Docker Desktop cũng nên nâng nó (ví dụ 300), vì Docker Desktop cho web thấy mọi client trong LAN là một IP, nên giới hạn thành chung cho cả phòng (README, "Chuẩn bị demo"). Production và mặc định của compose giữ `10`. Giá trị không phải số nguyên dương thì dùng `10`.

## 7. Container được khoá chặt

`dxos install` sinh `docker/runtime/<project>/apps/<id>.compose.yml` cho service `app-<id>` với các thiết lập cố định; manifest không thay đổi được chúng:

| Thiết lập | Giá trị |
| --- | --- |
| Mạng | chỉ `dxos-apps-net`: `internal: true`, nên không ra internet; ngoài các app chỉ có `apisix` và `postgres`. Mọi app đã cài dùng chung mạng này và gọi được nhau (§3). **Ngoại lệ: app do AI xây (id `gen-…`)** nằm trên mạng riêng `dxos-gen-<id>` (`internal: true`), chỉ có app đó, `apisix` và `postgres`, nên không gọi được app nào khác (xem dưới) |
| Cổng ra máy chủ | không có |
| User | `10001:10001`, bất kể `USER` của image |
| Hệ thống tệp | `read_only: true`; chỉ `/tmp` (tmpfs) ghi được |
| Quyền | `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` |
| Tài nguyên | `mem_limit: 256m`, `cpus: 0.5` |
| Khởi động lại | `unless-stopped` |
| Health check | `runtime.healthcheck` nếu manifest có; không thì `python -c "urllib.request.urlopen('http://127.0.0.1:<port><health>')"`; mỗi 10 giây |

Hệ quả cho người viết app:
- Image phải có `python` cho health check mặc định, hoặc app khai `runtime.healthcheck` bằng lệnh có sẵn trong image (như `node` ở `hello-node`); mọi tệp phải đọc được bởi uid 10001.
- Cài thư viện **lúc build**; lúc chạy không có mạng ra ngoài.
- App chỉ gọi được gateway (`apisix:9081`), Postgres (`postgres:5432`) và các app khác đã cài, không gọi được dịch vụ lõi nào khác.
- Trong lõi, chỉ gateway gửi request tới app. Các app khác cùng mạng gọi thẳng được cổng của app nhưng bị từ chối vì thiếu bí mật gateway của app đó (§3); vẫn chỉ cài app tin cậy.

**App do AI xây (M13, đặc tả §12.7).**
- `app.yaml` có `generated: true` và id `gen-<tên>` (3 đến 30 ký tự `a-z`, `0-9`, `-`; kèm tiền tố `gen-`, id vẫn phải khớp mẫu id chung, tối đa 31 ký tự). `./dxos validate` từ chối `generated: true` với id khác dạng đó, id `gen-…` thiếu `generated: true`, và khối `agent.actions` của app `generated` (H2).
- File compose của app đặt nó trên mạng `dxos-gen-<id>` thay vì `dxos-apps-net`, và thêm mạng đó vào `apisix` và `postgres`. `./dxos install`, `upgrade` và `worker` nối thêm các container đang chạy của hai dịch vụ này vào mạng (`docker network connect`); `./dxos remove` ngắt và xoá mạng.
- Hạn chế: tạo lại `apisix` hoặc `postgres` làm mất kết nối này, tới khi chạy lại `./dxos worker` (hoặc `install`/`upgrade` của app).
- Thư mục `miniapps/` không nhận app `generated: true`: `catalog-sync` bỏ qua. App chỉ vào kho qua builder (`cli builder-finish ... passed`), kèm `owner_htx` của HTX yêu cầu. Dòng kho có `owner_htx` không bị `catalog-sync` xoá hay ghi đè.
- Worker cài từ bản xuất `docker/runtime/<project>/generated/<id>/<version>/` và từ chối (`FAILED`, `Bản này chưa qua kiểm tra hoặc không thuộc HTX này`) khi HTX yêu cầu khác `owner_htx`, bản xây chưa `passed` hoặc yêu cầu chưa có đặc tả đã duyệt.

## 8. Lệnh `./dxos`

`./dxos` ở gốc repo gọi container `dxos-cli` (profile `tools`) để làm phần manifest, database, gateway, nhật ký cài và đăng ký. Script tự bật hoặc tắt container của app bằng `docker compose`. Không mount docker socket vào container nào và không mở thêm cổng. Cần stack đang chạy (ít nhất `postgres` và `apisix`).

| Lệnh | Việc làm |
| --- | --- |
| `./dxos validate <dir>...` | Chỉ kiểm tra manifest; in "hợp lệ" hoặc từng lỗi; mã thoát 1 khi có lỗi |
| `./dxos install <dir>` | Kiểm manifest, database, sinh route gateway, sinh compose, chạy `up -d --build --wait`, rồi ghi `platform.installed_apps`. Bước nào hỏng (kể cả health check, Ctrl-C hoặc TERM) thì mọi bước trước được hoàn tác. Cài lại một app đã cài chỉ bảo đảm container đang chạy. `--htx CODE[,CODE...]` bật app chỉ cho các HTX được nêu thay vì mọi HTX (`*`): mã sai dạng (cả giá trị có khoảng trắng hay xuống dòng) là lỗi cú pháp (mã thoát 2) trước khi chuẩn bị gì, mã không có trong `htx_profiles` bị từ chối (không bật HTX nào trong danh sách; không có bảng này thì bỏ qua bước kiểm và báo một dòng); app đã cài thì chỉ thêm HTX còn thiếu, đã bật cho mọi HTX thì không đổi gì và nói rõ, chạy lại cho cùng kết quả |
| `./dxos upgrade <dir>` | Nâng cấp app đã đăng ký tại chỗ: kiểm manifest, chạy migration còn thiếu (giữ nguyên role và mật khẩu), sinh lại route và compose, `up -d --build --wait`, rồi cập nhật `name`, `version`, `menu`, `manifest` trong `platform.installed_apps`. Không đụng tới enablement của HTX. Build hoặc health check hỏng thì đăng ký vẫn ở bản cũ và lệnh thoát mã 1 (route và compose file đã sinh lại; chạy `upgrade` lần nữa để sửa). App chưa cài thì dùng `install` |
| `./dxos remove <id> [--purge]` | Tắt và lưu trữ workflow n8n của app, tắt container, gỡ route, xoá đăng ký; mặc định giữ dữ liệu (§5) |
| `./dxos list` | Mỗi app đã cài một dòng: id, phiên bản, thời điểm cài, trạng thái container; hoặc "Chưa cài app nào" |
| `./dxos apps actor enable` | Tạo (nếu chưa có) client `dxos-apps-actor` trong Keycloak và ghi `DXOS_APPS_ACTOR_SECRET` vào `roles.env` của web, nơi web tự đọc lại, không cần khởi động. Chạy lại nhiều lần được; các khoá khác trong `roles.env` giữ nguyên. Không có secret này, đề xuất của app được duyệt sẽ ghi `failed` kèm câu tiếng Việt báo thiếu cấu hình |
| `./dxos worker` | Tiến trình của máy chủ làm các yêu cầu Cài và Gỡ mà trưởng HTX gửi từ Kho ứng dụng (xem dưới); chạy cho tới khi nhận TERM hoặc Ctrl-C |

**Kho ứng dụng và bật tắt theo HTX.** `./dxos install` ghi app vào `platform.installed_apps` và bật nó cho mọi HTX (`platform.app_enablements`, mã `*`). Trang `/manager/app-store` thì bật hoặc tắt riêng cho HTX của trưởng HTX: web chỉ ghi một dòng vào `platform.app_requests`, còn `./dxos worker` nhận từng yêu cầu một. `ENABLE` cài app nếu chưa cài rồi ghi enablement của HTX; `DISABLE` xoá enablement (HTX thấy app biến mất ngay) rồi gỡ container khi không còn HTX nào dùng, vẫn giữ dữ liệu. App chỉ được phục vụ và hiện trong menu của HTX đã bật nó. Catalogue của kho (`platform.app_catalog`) được `make platform-up` và worker đồng bộ từ `miniapps/*/app.yaml`, nên tên thư mục phải trùng `id` trong manifest. Worker giữ khoá `docker/runtime/<project>/worker.lock` (mỗi project một worker), đánh dấu lỗi các yêu cầu mà worker cũ bỏ dở lúc khởi động và chỉ hoàn tác lần cài dở của app chưa đăng ký. Khi `version` trong catalogue khác phiên bản đang đăng ký, thẻ và trang chi tiết hiện nhãn `Có bản mới`, kèm dòng nhắc quản trị máy chủ chạy `./dxos upgrade miniapps/<id>`. Cách chạy dưới systemd nằm trong README, mục "Kho ứng dụng và `./dxos worker`".

`<dir>` phải nằm trong repo, vì `dxos-cli` chỉ thấy repo.

**Trạng thái runtime theo từng compose project (R13):**
- Mọi tệp sinh ra nằm dưới `docker/runtime/<project>/` (git-ignored). `<project>` là biến môi trường `COMPOSE_PROJECT_NAME`, mặc định `docker`.
- Đặt project bằng biến môi trường. Cờ `-p` hay `docker/.env` không được `./dxos` và Makefile đọc.

| Tệp | Nội dung |
| --- | --- |
| `gateway/apisix.yaml` | tệp route APISIX thực sự đọc: tệp gốc `platform/gateway/apisix.yaml` ghép thêm route của các app. Không app nào thì giống hệt tệp gốc |
| `gateway/apps/<id>.yaml` | route của một app |
| `apps/<id>.compose.yml` | compose của app |
| `apps/<id>.env` | `DXOS_APP_DB_URL`, quyền 600 |
| `apps/<id>.pending.json` | nhật ký của bản cài đang dở, dùng để hoàn tác |
| `n8n/apps/<id>/` | workflow n8n đã chuẩn hóa của app, chờ `./dxos` nạp (xem "Workflow n8n của plugin") |

Tệp đang được git theo dõi không bao giờ bị sửa lúc chạy. `make platform-up` (và `make up`) chạy `gateway-sync` trước, rồi đặt `DXOS_GATEWAY_FILE` để APISIX mount tệp ghép.

**Khởi động stack:**
- Một `docker compose up` trần không đặt `DXOS_GATEWAY_FILE`, nên APISIX dùng tệp gốc và **không có route app nào** (đóng an toàn).
- Khi bật riêng `web`, dùng `make web-up` (đặt sẵn biến này) để APISIX không bị tạo lại với tệp gốc:

  ```bash
  make web-up
  ```

**Kiểm thử tích hợp:** `make apps-smoke` (sau `npm run seed` và `make platform-smoke`) cài và gỡ `hello`, `tea-tour`, ba app nghiệp vụ và các fixture của CLI, kiểm route, quyền (kể cả `/tickets/*` và `/periods/*` của `leaf-purchase`), việc đọc nông hộ qua Hasura với vai trò cán bộ và nông hộ, một thao tác ghi cho mỗi app, rollback, idempotent và `--purge`; chạy hàng đợi của kho với worker thật (bật cho một HTX, gỡ, bật lại giữ dữ liệu, cài hỏng, worker bị kill giữa chừng, nâng cấp từ stack chưa có kho); rồi chạy lại `make platform-smoke` trên stack không có app.

> **Cảnh báo:** `make apps-smoke` xoá dữ liệu của `tea-tour`, `leaf-purchase`, `tea-shop`, `farm-supply` (`--purge`), gỡ `htx-dashboard` cùng số đo cảm biến mẫu của nó và xoá dữ liệu của các fixture. Không chạy nó trên stack có dữ liệu thật; hãy dùng stack riêng như `COMPOSE_PROJECT_NAME=dxos-clean`. Script tự dừng với mã 1 khi `./dxos list` cho thấy một trong các app đó hoặc `hello` đang được cài, và tự bật `./dxos worker` của riêng nó nên không chạy được khi đã có một worker khác.

## 9. Năm phút với `dxos`

Cách nhanh nhất để có một plugin chạy được, không cần Docker hay stack. Cài `dxos-cli` một lần (xem `platform/cli/README.md`), rồi:

```bash
dxos init my-app --template python --publisher "Tên của anh"   # hoặc node, go; dựng, kiểm manifest và header
cd my-app && python -m unittest -v                              # node --test | go vet ./... && go test ./...
cd .. && dxos dev my-app                                        # mở http://127.0.0.1:8090/
```

- `dxos dev` chạy plugin ở `127.0.0.1:18080` và đứng trước nó ở `127.0.0.1:8090` như gateway: đăng nhập giả bằng token không ký (vai `--role`, mặc định `manager`; HTX `--htx`, mặc định `DEV`), thêm khoá gateway ngẫu nhiên mỗi lần chạy, cắt tiền tố `/apps/<id>`, và áp `routes.public`, `routes.protected` như gateway thật. Trang mục lục ở `/` liệt kê menu của vai đó.
- **Chỉ dùng khi phát triển.** Chỉ nghe ở `127.0.0.1`, từ chối `Host` hay `Origin` lạ. Không giả lập agent, actor, dịch vụ lõi (đường `/api/internal/apps/core/` trả 501 `CORE_NOT_SIMULATED`) hay Hasura; các phần đó thử trên stack ở dưới. Plugin có database cần `DXOS_DEV_DB_URL`; `dxos dev` không tạo schema hay chạy migration.
- Lệnh chạy plugin mặc định theo tệp: `go.mod` thì `go run .`, `app.js` thì `node app.js`, `app.py` thì `python app.py`; tuỳ ý `dxos dev my-app -- <lệnh>`.
- Mỗi lần đẩy lên repo, CI chạy đúng chuỗi `init`, `validate`, test, `dev` và kiểm sức khoẻ cho cả ba mẫu (job `sdk-quickstart`, giới hạn 300 giây cho các bước đo).
- Sau đó cài lên stack thật để thử phần dev không giả lập: `./dxos validate my-app`, `./dxos install my-app` (xem phần đọc `hello` dưới đây).

### Đọc thêm: mười phút với `hello` trên stack

`hello` là ví dụ nhỏ nhất trong repo, dùng khi đã có stack (`make platform-up`).

1. **Khởi động lõi** (một lần): `make platform-up`, rồi bật web như trên. Đăng nhập được tại http://localhost:3000.
2. **Kiểm tra manifest:**
   ```bash
   ./dxos validate miniapps/hello      # /repo/miniapps/hello: hợp lệ (đường dẫn trong dxos-cli)
   ```
3. **Cài và xem:**
   ```bash
   ./dxos install miniapps/hello       # ... Đã cài hello
   ./dxos list                         # hello  0.1.0  <thời điểm>  Up ... (healthy)
   ```
4. **Mở trong ứng dụng:**
   - Đăng nhập bằng bất kỳ vai trò nào và bấm mục **Xin chào** trong menu.
   - Trang hiện "Xin chào <tên>, HTX <mã>, vai trò <vai trò>".
   - Gửi một lời nhắn: form đi qua web, gateway, tới app, rồi app chuyển hướng 303 về trang có lời nhắn.
   - Đổi giao diện sáng/tối ở thanh trên rồi mở lại trang: khung nhận `?theme=`.
5. **Chạy test của app:** `cd miniapps/hello && python3 -m unittest`.
6. **Viết app của anh:**
   ```bash
   cp -R miniapps/hello miniapps/my-app
   ```
   - Trong `app.yaml`, đổi `id: my-app`, `name` và `label` của menu.
   - Trong `app.py`, đổi `PREFIX = "/apps/my-app"`.
   - Chạy `./dxos validate miniapps/my-app`, rồi `./dxos install miniapps/my-app`. Sửa code rồi nâng cấp tại chỗ: `./dxos upgrade miniapps/my-app` (giữ dữ liệu và việc bật theo HTX).
7. **Thêm database** (khi cần):
   - Thêm `database: { migrations: migrations/ }` và `migrations/001_init.sql`; mọi bảng có `htx_code text NOT NULL`.
   - Đọc `DXOS_APP_DB_URL` từ môi trường.
   - Lọc mọi truy vấn theo `htx_code` của token.
8. **Gỡ:**
   ```bash
   ./dxos remove hello                 # Đã gỡ hello
   ./dxos list                         # Chưa cài app nào
   ```
   Mục menu biến mất ở lần tải trang sau, và `/apps/hello/` trả 404 ngay.

Trước khi gửi PR cho một mini-app mới:
- thêm header SPDX vào mọi tệp;
- ghim chính xác phiên bản mọi thư viện;
- ghi thư viện mới và giấy phép vào `DEPENDENCIES.md`.

## 10. Viết plugin bằng ngôn ngữ bất kỳ

Lõi chỉ thấy HTTP, JSON, header, một topic MQTT và `app.yaml`. Plugin viết bằng ngôn ngữ nào cũng được (Go, Node.js, Rust, Python), không cần thư viện trợ giúp. Mục này nêu trọn hợp đồng để viết một plugin Go mà không đọc mã Python; ví dụ chạy được nằm ở [`miniapps/hello-node`](../miniapps/hello-node/README.md) (Node.js, chỉ thư viện chuẩn).

**1. Một container nghe một cổng HTTP.** Manifest khai `runtime.build` (thư mục có `Dockerfile`) hoặc `runtime.image` (ghim `@sha256:`), `runtime.port` và `runtime.health`. Container chạy bằng `10001:10001`, hệ thống tệp chỉ đọc (chỉ `/tmp` ghi được), không ra internet (chỉ `apisix:9081`, `postgres:5432` và các app khác), tối đa 256 MB và 0,5 CPU. Cài thư viện lúc build.

**2. Health check cho image không có shell.** Image tối giản (Go `FROM scratch`, distroless) không có `python`, `wget` hay `sh`, nên phép thử mặc định không chạy được. Khai `runtime.healthcheck` bằng lệnh exec-form dùng chính tệp chạy của plugin:

```yaml
runtime:
  build: .
  port: 8080
  health: /healthz
  healthcheck: ["CMD", "/app", "-healthcheck"]   # mảng chuỗi, bắt đầu bằng CMD, ít nhất hai phần tử
```

Lệnh kết thúc bằng mã 0 khi `GET http://127.0.0.1:8080/healthz` trả 2xx. Plugin trả 2xx cho `GET /healthz` **không cần header gateway**: đó là đường duy nhất mở.

**3. Request tới plugin (gateway gửi).**
- Đường dẫn đã cắt tiền tố `/apps/<id>`: `/apps/hello-node/tanks` tới plugin là `/tanks`.
- `X-Dxos-App-Gateway` bằng `DXOS_APP_GATEWAY_SECRET` (biến môi trường, do `./dxos` ghi vào tệp env của plugin). Thiếu hoặc sai: trả 403, so sánh thời gian không đổi. Biến môi trường trống: từ chối mọi thứ trừ `/healthz`.
- Route cần đăng nhập (`routes.protected`) có thêm `Authorization: Bearer <access token>`; plugin chỉ giải mã claim (`sub`, `name`, `htx_code`, `realm_access.roles`), không kiểm chữ ký. Route công khai (`routes.public`) không có `Authorization` và không có HTX: dữ liệu vào là không tin cậy.
- Header tới plugin chỉ gồm `content-type`, `accept`, `content-length`, `authorization`. Không cookie. Header phản hồi về trình duyệt chỉ giữ `content-type`, `location` (chỉ về chính app) và `content-disposition: attachment`. Không script trong trang (CSP `script-src 'none'`); form gửi POST rồi trả 303.
- Mọi link và form trong trang ghi đủ tiền tố `/apps/<id>`; giữ `?theme=light|dark` nếu có.
- `DXOS_PUBLIC_BASE_URL` (từ v1.29.0, mọi plugin): địa chỉ công khai của web (gốc `http` hoặc `https`, ví dụ `https://opentea.example.com`), để plugin dựng đường dẫn tuyệt đối, như mã QR của một trang công khai (`shrimp-farm` vẽ QR trang truy xuất lô bằng nó). `./dxos` ghi vào tệp compose của app một dòng `environment` để compose lấy giá trị từ `AUTH_URL` (mặc định `http://localhost:3000`): `./dxos` (khi cài, nâng cấp) và `make apps-recreate` lấy đúng `AUTH_URL` của container web đang chạy, nên địa chỉ công khai của bản phát hành (đặt qua `--env-file`) tới được app dù hai lệnh đó không đọc tệp env. Không có bí mật nào được chép và không có tệp env mới. Plugin phải chịu được biến rỗng hoặc sai (bỏ tính năng cần nó, không sập). App đã cài trước v1.29.0 nhận biến ở lần `make gateway-sync` hoặc `make platform-up` kế tiếp: lệnh ghi thêm `environment` vào tệp compose của app và đánh dấu tạo lại container, rồi `make apps-recreate` (có trong `make platform-up`) tạo lại; `./dxos upgrade <app>` cũng ghi lại tệp compose.

**4. Plugin gọi lõi.** `POST/GET/PUT/DELETE ${DXOS_CORE_INTERNAL_URL}/api/internal/apps/core/<đường dẫn>` (mặc định `http://apisix:9081`), JSON hai chiều, chờ tối đa 5 giây, không theo chuyển hướng. Luôn gửi `X-Dxos-App-Gateway: <DXOS_APP_GATEWAY_SECRET>`: khoá này nói cho gateway biết plugin nào đang gọi (gateway viết lại đường dẫn thành `/api/internal/app-core/<id>/...`, plugin không tự khai mình được). Chọn **đúng một** trong hai chế độ:

| Chế độ | Header thêm | Dùng khi | HTX lấy từ | `actor` ghi vào kiểm toán |
| --- | --- | --- | --- | --- |
| Người dùng | `Authorization: Bearer ...` chuyển nguyên từ request của người dùng; không gửi `X-Dxos-Htx` (nếu gửi phải trùng HTX của token) | request của người dùng đang mở trang | claim `htx_code` trong token đã kiểm chữ ký | `user:<sub>` |
| App | `X-Dxos-Htx: <htx_code>` (`^[A-Z0-9_-]{1,20}$`), không `Authorization` | việc nền: workflow, worker của agent | header, chỉ nêu được HTX đã bật plugin | `app:<id>` |

Plugin **không bao giờ** đặt `htx_code` trong thân hay tham số: lõi bỏ qua, và mọi dòng ghi mang HTX của ngữ cảnh.

| Dịch vụ | Cần khai | Lời gọi |
| --- | --- | --- |
| Kiểm toán | `requires.services: [audit]` | `POST /audit/events` `{op, subject, details}`: 201 `{event_id, event_hash, recorded_at}`. Nguồn `app:<id>`; `GET /audit/events?subject=&limit=` (1 đến 100, mặc định 20): `{data: {events, chain_intact}}`, chỉ sự kiện của chính app trong HTX của ngữ cảnh, mới nhất trước |
| Thực thể | `telemetry.asset_types` | `PUT /assets/<kind>/<code>` `{name_vi, attributes}` (201 tạo, 200 cập nhật); `GET /assets?kind=`; `DELETE /assets/<kind>/<code>` (204, chỉ ngừng); `GET /assets/<kind>/<code>/readings`; `GET /ngsi-ld/entities?type=` |
| Tệp | `requires.services: [files]` | `POST /files`, `PUT /files/content?key=`, `GET /files/status?key=`, `POST /files/download-url` |
| Thông báo | `requires.services: [notify]` | `POST /notifications` |
| Sự kiện | `requires.services: [events]`, `requires.core: ">=1.32.0"` | `POST /events` `{topic, subject?, payload?}`: 201 `{id, topic}`; chủ đề lưu là `app.<id>.<topic>`. Ví dụ đầy đủ, giới hạn và danh sách chủ đề: "Sự kiện của plugin" ở §2 (Dịch vụ lõi cho app) |

Mã lỗi (thân `{"error": {"code", "message"}}`):

| HTTP | `code` | Nghĩa |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | thân hoặc tham số sai khuôn, thông báo nêu trường |
| 400 | `HTX_REQUIRED` | chế độ app mà thiếu hoặc sai `X-Dxos-Htx` |
| 401 | `UNAUTHORIZED` | token người dùng không hợp lệ, hoặc là token dịch vụ; không bao giờ rơi về chế độ app |
| 403 | `FORBIDDEN` (`message` là `INTERNAL_GATEWAY_REQUIRED`) | lời gọi không đi qua route `core` của gateway |
| 403 | `HTX_MISMATCH` | `X-Dxos-Htx` khác HTX của token |
| 403 | `APP_NOT_ENABLED` | HTX không tồn tại hoặc plugin chưa bật cho HTX đó |
| 403 | `SERVICE_NOT_DECLARED` | chưa khai dịch vụ trong `requires.services` |
| 403 | `KIND_NOT_OWNED` | loại thực thể không phải của plugin (kể cả `plot`, `batch`) |
| 403 | `KEY_NOT_OWNED` | `key` tệp không nằm dưới `apps/<id>/<htx_code>/` |
| 404 | `NOT_FOUND` | plugin chưa cài, hoặc thực thể không có |
| 409 | `ASSET_LIMIT`, `FILE_NOT_CLEAN` | đủ 1.000 thực thể đang hoạt động; tệp chưa quét sạch |
| 429 | `RATE_LIMITED`, hoặc từ gateway | quá 30 thông báo hoặc 300 sự kiện mỗi giờ cho mỗi plugin và HTX; quá 300 lời gọi lõi mỗi phút mỗi plugin |

Giới hạn: `details` của kiểm toán 8 KB; `attributes` 4 KB; 1.000 thực thể đang hoạt động mỗi plugin và HTX; tệp tối đa 50 MB (JPEG, PNG, WebP, PDF, CSV, XLSX), `upload_url` hiệu lực 300 giây và không tự ép dung lượng hay loại; `POST /notifications` tối đa 20 người nhận, `link` chỉ trong `/<vai trò>/apps/<id>/...` không có `?` hay `#`.

**5. Số đo qua MQTT.** Plugin khai loại thực thể và cảm biến trong `telemetry.asset_types` (xem trên); `./dxos install` đăng ký loại. Thiết bị của HTX đăng nhập broker bằng tài khoản mang mã HTX và xuất bản `htx/<htx_code>/<asset_kind>/<asset_code>/<sensor>` với thân `{"value": <số>, "ts": "<ISO 8601 có múi giờ>"}`. Plugin đăng ký thực thể bằng `PUT /assets` trước. Bộ nhận kiểm theo thứ tự `bad_topic`, `bad_json`, `bad_ts`, `future_ts` (quá 5 phút), `unknown_kind`, `unknown_sensor`, `out_of_range` (ngoài `[min, max]` của cảm biến), `unknown_asset`; tin sai vào `telemetry.ingest_rejects`, tin đúng vào `telemetry.asset_readings` (trùng khoá thì bỏ qua). Danh sách loại được nhớ 30 giây: loại mới nhận số đo sau tối đa 30 giây kể từ khi cài. Các tên cảm biến `id`, `type`, `name` bị cấm (trùng khoá NGSI-LD). `plot` và `batch` là của lõi.

**6. Workflow n8n.** Chỉ dạng hẹn giờ hoặc webhook rồi gọi về chính plugin, với sáu loại node, `typeVersion` và tham số cố định ở "Workflow n8n của plugin" (§2). Webhook có `path` `app-<id>/<tên>`, `httpRequest` có `url` cố định `http://apisix:9081/apps/<id>/<đường dẫn dưới routes.public>`, không biểu thức `=`, không `credentials`, id `app-<id>-<tên>` tối đa 36 ký tự, hẹn giờ không dày hơn một phút một lần. Route công khai mà workflow gọi không có người dùng hay HTX: nó phải chạy lại nhiều lần được, và việc theo HTX làm bằng API lõi ở chế độ app.

**7. Worker và bảng số liệu.** `agent.workers` (§2, khối `agent`): agent gọi `GET /apps/<id><path>` bằng token agent của từng HTX, plugin trả `{"suggestions": [...]}`; trong lúc xử lý, plugin gọi lõi ở chế độ app với `X-Dxos-Htx` lấy từ claim `htx_code` của token agent. `dashboards`: `GET /apps/<id><path>` trả `{"cards": [...]}`.

**Cơ sở dữ liệu.** URL ở `DXOS_APP_DB_URL` (role `app_<id>`, `search_path` là schema của plugin). Dùng driver được duy trì của ngôn ngữ (`pg` cho Node.js, `pgx` cho Go) với truy vấn tham số hoá, không tự ghép SQL; `hello-node` không có dependency nên tạo schema và bảng bằng migration nhưng không truy vấn chúng.

**8. Vòng đời và dữ liệu.** `./dxos install` kiểm manifest, tạo schema `app_<id>` (mọi bảng có `htx_code text NOT NULL`), đăng ký loại thực thể, ghi route, chạy container, nạp và bật workflow. `./dxos remove` gỡ container, route và workflow nhưng **không bao giờ** xoá dòng nào của `audit.events`, `telemetry.assets` hay `telemetry.asset_readings` (cả với `--purge`, chỉ xoá schema riêng của plugin): loại thực thể chuyển sang ngừng, nên số đo mới bị từ chối `unknown_kind`; cài lại thì thực thể cũ nhận số đo lại. Khoá gateway của plugin đã gỡ không còn được lõi nhận.

**Khung Go tối thiểu:** chạy `dxos init <id> --template go` (xem mục 9). Mẫu có `main.go` (`serve` và `healthcheck`, thay cho `wget` mà image không có), `server.go` (khoá gateway, đọc claim, vai trò, `/healthz`), `templates/`, test và Dockerfile `FROM scratch`; nguồn của nó là `platform/cli/dxos_cli/sdk_data/templates/go/`.

**Gói ngành (`pack`, từ v1.29.0).** Plugin dành cho một ngành khai `pack: <mã gói>` ở cấp cao nhất của manifest (ví dụ `shrimp-farm` không khai, vì nó giới hạn bằng `./dxos install --htx ST`; các app chè khai `pack: tea-core`). Nền tảng chỉ cho HTX có gói đó thấy và dùng app; app không khai `pack` dùng được cho mọi HTX đã bật nó. Gói là phạm vi sản phẩm chứ không phải lớp bảo mật: kiểm tra `htx_code` của app vẫn giữ nguyên.

**Cài lại để có hiệu lực trên bản đã cài.** Web đọc `pack` từ manifest đã cài (`platform.installed_apps.manifest`), mà chỉ `./dxos install` và `./dxos upgrade` mới ghi lại cột đó; `make platform-up`, `make demo-up`, `make apps-recreate` và `make gateway-sync` không cài lại hay nâng cấp app. Sau khi lên v1.29.0, người vận hành chạy `./dxos upgrade miniapps/<app>` cho `leaf-purchase`, `tea-cupping`, `tea-shop`, `tea-tour`, `workshop-hygiene`, `htx-dashboard`, `ocop-dossier` (và mọi app chè khác đã cài); cho tới lúc đó các app ấy vẫn chạy như app không có gói với mọi HTX đã bật chúng, dù Kho ứng dụng đã ẩn chúng khỏi HTX không có gói. Agent theo cùng quy tắc (từ v1.30.0): `get_enabled_apps()` đọc `htx_profiles.enabled_packs` của HTX mình qua Hasura (vai `agent` chỉ đọc thêm cột này) và bỏ app có `pack` mà HTX chưa bật; thiếu hàng hồ sơ thì chỉ giữ app không có `pack`. Không có mã nào tự ghi lại manifest đã cài. `shrimp-farm` không khai `pack` và không cần bước này.

## 11. SDK ngoài repo (`dxos-cli`)

Người viết plugin ngoài repo cài gói pip `dxos-cli` (từ `platform/cli`, xem `platform/cli/README.md`) để có lệnh `dxos`:

- `dxos init <id> --template {python,node,go}` dựng một plugin chạy được (trang chào theo claim của token, `GET /healthz`, test và Dockerfile) rồi tự chạy `validate` và `reuse`. Ba mẫu là bản rút gọn của `hello`, `hello-node` và khung của `shrimp-farm`.
- `dxos validate <thư mục>...` kiểm manifest như `./dxos validate` nhưng không cần Docker.
- `dxos reuse <thư mục>...` kiểm header SPDX gần đúng; không thay `reuse lint` của repo nhận plugin.

Schema, `dxos-app.css` và phiên bản lõi được đóng gói trong `platform/cli/dxos_cli/sdk_data/`; sau mỗi lần đổi một trong ba nguồn hoặc tăng phiên bản lõi, chạy `make sdk-sync` (`make lint` kiểm). Ngoài repo `dxos` dùng bản đóng gói; trong repo nó dùng chính tệp của repo. `dxos dev <thư mục>` chạy thử plugin trên máy với gateway và đăng nhập giả (chỉ đường của người dùng); xem mục 9. Claim của token và chi tiết bảo vệ nằm trong `platform/cli/dxos_cli/devserver.py`.
