<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `hello-node`: mini-app không dùng Python

Cùng việc với [`hello`](../hello/README.md), viết bằng Node.js, chỉ dùng thư viện chuẩn (không có `package.json`, không có gói npm). Trang chào người dùng bằng tên, mã HTX và vai trò (`farmer`, `officer`, `accountant`, `manager`) lấy từ access token.

```
miniapps/hello-node/
├── app.yaml     # manifest: có runtime.healthcheck và vai accountant
├── Dockerfile   # node:22.22-alpine3.24, chạy bằng uid 10001
├── app.js       # máy chủ HTTP
└── app.test.js  # kiểm thử: node --test (trong thư mục này)
```

- **Health check.** Image không có Python, nên `app.yaml` khai `runtime.healthcheck` bằng lệnh `node -e` gọi `/healthz`. Trường này cần lõi từ 1.26.0.
- **Chỉ tin gateway.** Chỉ `GET /healthz` mở. Mọi request khác phải mang `X-Dxos-App-Gateway` bằng `DXOS_APP_GATEWAY_SECRET` (so bằng `crypto.timingSafeEqual`); thiếu biến môi trường thì app trả 403 cho mọi thứ trừ `/healthz`.
- **Container.** `dxos` chạy app bằng `10001:10001` với hệ thống tệp chỉ đọc; app không ghi tệp nào.
- **Chạy thử:** `./dxos validate miniapps/hello-node`, `./dxos install miniapps/hello-node`, `./dxos remove hello-node`.
