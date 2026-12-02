<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Sổ ghi chú (`gen-init-notes`)

Plugin DX-OS viết bằng Python, chỉ dùng thư viện chuẩn. Trang `/` chào người đang đăng nhập bằng tên, mã HTX và vai trò lấy từ access token; `/healthz` là đường sức khoẻ mở.

## Các lệnh

- Kiểm thử: `python -m unittest -v`
- Kiểm manifest: `dxos validate .`
- Kiểm header bản quyền gần đúng: `dxos reuse .` (kết quả cuối cùng vẫn là `reuse lint` của repo nhận plugin)
- Chạy thử trên máy: `dxos dev .`

## Tệp

- `app.yaml`: manifest (id, phiên bản, giấy phép, route, menu, mô tả trong kho app). Giấy phép mẫu là MIT; muốn đổi thì sửa `license` và header của mọi tệp.
- `app.py`: máy chủ. Địa chỉ nghe đọc từ biến `DXOS_APP_LISTEN` (mặc định `:8080`).
- `test_app.py`: kiểm thử.
- `Dockerfile`: image chạy với người dùng 10001, hệ tệp gốc chỉ đọc.
