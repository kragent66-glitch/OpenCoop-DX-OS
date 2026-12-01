<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# dxos-cli

Gói pip để viết plugin DX-OS ngoài repo. Lệnh `dxos` của gói này chỉ có các lệnh SDK; `./dxos` (bash ở gốc repo) vẫn là CLI vận hành.

## Cài

```
pipx install "dxos-cli @ git+https://github.com/maiychrus25/OpenCoop-DX-OS@vX.Y.Z#subdirectory=platform/cli"
```

Thay `vX.Y.Z` bằng thẻ phát hành (cùng số với `dxos_cli/sdk_data/core-version.txt`). Repo công khai, nặng khoảng 118 MB nên lần cài đầu phải clone cả repo. Trong repo: `pip install -e platform/cli`. Cần Python 3.11 trở lên. Chưa đăng PyPI.

## Lệnh

| Lệnh | Việc |
|---|---|
| `dxos init <id> --template {python,node,go} [--dir <thư mục>] [--name <tên>] [--publisher <tên>]` | Dựng plugin từ mẫu rồi tự chạy `validate` và `reuse`. `--publisher` mặc định là `git config user.name`. |
| `dxos validate <thư mục>...` | Kiểm `app.yaml` bằng schema và các luật của CLI vận hành, kiểm tệp kho app và workflow; không cần Docker. |
| `dxos reuse <thư mục>...` | Kiểm header SPDX gần đúng từng tệp. Không thay `reuse lint`: kết quả cuối cùng vẫn là `reuse lint` của repo nhận plugin. |
| `dxos dev <thư mục> [--port 8090] [--app-port 18080] [--role {farmer,officer,accountant,manager}] [--htx DEV] [--wait 90] [-- <lệnh>]` | Chạy plugin và đứng trước nó như gateway ở `127.0.0.1:<port>` với đăng nhập giả bằng token không ký. Chỉ dùng khi phát triển; chỉ nghe ở `127.0.0.1`. Chỉ giả lập đường của người dùng: không giả lập agent, actor, dịch vụ lõi (trả 501) hay Hasura, các phần đó thử trên stack bằng `./dxos install`. |

Mã thoát: 0 đạt, 1 kiểm không đạt hoặc lỗi, 2 sai cú pháp.

## Dữ liệu đóng gói

`dxos_cli/sdk_data/` giữ bản chép của schema manifest, `dxos-app.css` và phiên bản lõi, cùng ba mẫu. Trong repo này `make sdk-sync` chép lại sau khi một trong ba nguồn đổi, và `make lint` kiểm bản chép. Ngoài repo, lệnh dùng bản đóng gói; trong repo (hoặc khi đặt `DXOS_REPO_ROOT`), lệnh dùng chính tệp của repo.
