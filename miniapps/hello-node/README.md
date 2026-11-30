<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `hello-node`: plugin mẫu không dùng Python

Viết bằng Node.js, chỉ dùng thư viện chuẩn (không có `package.json`, không có gói npm). Từ 0.2.0 nó cũng là bài nghiệm thu của giao thức plugin (Giai đoạn 0, [đặc tả](../../docs/specs/2026-11-30-v2-phase0-plugin-protocol-design.md) §7): mọi thứ nó cần nằm trong thư mục này, không sửa lõi.

```
miniapps/hello-node/
├── app.yaml                  # manifest: dịch vụ audit, loại thực thể sample_tank, workflow ping, route /hooks và /tanks
├── Dockerfile                # node:22.22-alpine3.24, chạy bằng uid 10001
├── app.js                    # các route
├── core.js                   # client gọi lõi: callCore({ method, path, body, authorization, htxCode })
├── migrations/001_init.sql   # bảng hook_calls của app (mẫu để tạo schema)
├── workflows/ping.json       # webhook n8n gọi lại /hooks/ping
└── *.test.js                 # kiểm thử: node --test (trong thư mục này)
```

- **Trang chào** (`/`, mọi vai): tên, mã HTX, vai trò lấy từ access token.
- **Bể mẫu** (`/tanks`, vai `manager`): danh sách bể lấy từ `GET /assets?kind=sample_tank` của lõi và một biểu mẫu. `POST /tanks` gọi lõi **ở chế độ người dùng** (chuyển nguyên `Authorization`, không gửi `X-Dxos-Htx`): `PUT /assets/sample_tank/<mã>` rồi `POST /audit/events` (`TANK_REGISTERED`). HTX lấy từ token, không từ biểu mẫu. `callCore` cũng làm **chế độ app** (`htxCode`, không `Authorization`) cho việc chạy nền.
- **Số đo.** Bể đã đăng ký nhận số đo qua MQTT: `htx/<mã HTX>/sample_tank/<mã bể>/level`, thân `{"value": 120, "ts": "<ISO 8601 có múi giờ>"}`, trong khoảng 0 đến 300 cm.
- **Webhook.** `POST http://n8n:5678/webhook/app-hello-node/ping` chạy workflow `ping`, workflow gọi route công khai `/hooks/ping`; route này đếm lời gọi **trong bộ nhớ** và `GET /hooks/count` đọc số đếm (container khởi động lại thì về 0). Route công khai không mang danh tính người dùng, nên nó chỉ đếm.
- **Health check.** Image không có Python, nên `app.yaml` khai `runtime.healthcheck` bằng lệnh `node -e` gọi `/healthz`.
- **Chỉ tin gateway.** Chỉ `GET /healthz` mở. Mọi request khác phải mang `X-Dxos-App-Gateway` bằng `DXOS_APP_GATEWAY_SECRET` (so bằng `crypto.timingSafeEqual`); thiếu biến môi trường thì app trả 403 cho mọi thứ trừ `/healthz`. App không ghi khóa này vào log hay vào trang.
- **Container.** `dxos` chạy app bằng `10001:10001` với hệ thống tệp chỉ đọc; app không ghi tệp nào.
- **Cơ sở dữ liệu.** Mẫu này không có dependency nào, nên nó tạo schema `app_hello_node` và bảng `hook_calls` (có cột `htx_code`) nhưng không truy vấn chúng. Plugin thật dùng driver được duy trì (với Node.js là `pg`) với truy vấn tham số hoá, đọc URL ở `DXOS_APP_DB_URL`.
- **Chạy thử:** `./dxos validate miniapps/hello-node`, `./dxos install miniapps/hello-node`, `./dxos remove hello-node`. Kịch bản nghiệm thu đầy đủ nằm trong `platform/tests/smoke-apps.sh` (mục `[hello-node acceptance]`) và `apps/web/tests/e2e/story/hello-node.spec.ts`.
