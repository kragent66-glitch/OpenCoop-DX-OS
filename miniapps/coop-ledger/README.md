<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# Mini-app `coop-ledger`: sổ cái, quyết toán vụ và phân phối thu nhập, viết bằng Go

Plugin bổ trợ ngang (spec `docs/specs/2026-11-30-shrimp-farm-v1-and-coop-plugins-design.md`, mục 3.3, PR 6, quy trình Q8 và Q9): mọi HTX cài được, không khai `pack`. Cùng khuôn với `coop-finance`.

```
miniapps/coop-ledger/
├── app.yaml, Dockerfile, main.go, server.go, core.go, money.go
├── store.go       # giao diện Store và bản pgx
├── ledger.go      # thực lĩnh, phần đem chia, chia theo mức sử dụng (hàm thuần)
├── pages.go       # các trang
├── templates/*.html
├── migrations/001_init.sql
└── *_test.go
```

## Chức năng

| Route (sau `/apps/coop-ledger`) | Vai | Việc |
| --- | --- | --- |
| `/postings` | trưởng HTX, kế toán | Sổ cái theo năm: ngày, **nội bộ** (với thành viên, bắt buộc gắn thành viên) hay **bên ngoài**, loại (bán, mua, phí dịch vụ, lãi, thu khác, chi khác), số tiền (khoản chi lưu số âm), giá trị sử dụng dịch vụ của thành viên (chỉ ở giao dịch nội bộ), số chứng từ (không ghi trùng). Bút toán không sửa; ghi nhầm thì ghi bút toán đảo. Tổng kết quả nội bộ và bên ngoài của năm |
| `/settlements` | trưởng HTX, kế toán | Quyết toán vụ của một thành viên: tiền bán qua HTX, nợ vay nội bộ đã xác nhận, lãi, phí dịch vụ; **thực lĩnh = bán − nợ − lãi − phí** (CSDL cũng kiểm công thức). Nháp → phát hành (hạn trả đúng 7 ngày sau, ghi chuỗi kiểm toán `SETTLEMENT_ISSUED` trong cùng giao dịch: lõi không nhận sự kiện thì không phát hành, trang báo 502) → đã trả. Quá 7 ngày chưa trả thì hiện "Quá 7 ngày". Thực lĩnh âm (mất vụ) là phần thành viên còn nợ: bảng giữ ở trạng thái đã phát hành, không có nút "Đã trả" và CSDL cũng không cho đánh dấu đã trả (`net_vnd >= 0`); ứng dụng **không xoá nợ**, xử lý theo quy chế Đại hội. Mỗi thành viên một bảng mỗi vụ |
| `/supervisors` | trưởng HTX | Chỉ định thành viên Ban kiểm soát (phải có tài khoản; trưởng HTX không tự chỉ định mình) |
| `/distributions`, `/distributions/<id>` | trưởng HTX, kế toán; thành viên Ban kiểm soát | Phân phối thu nhập năm: kết quả nội bộ, kết quả bên ngoài, % trích quỹ; phần đem chia = kết quả nội bộ × (1 − % quỹ), làm tròn xuống; lỗ không chia. Chia cho thành viên theo giá trị sử dụng dịch vụ trong năm, phương pháp phần dư lớn nhất: **tổng các phần đúng bằng phần đem chia, đến từng đồng**. Ba bước: nháp (huỷ được để tính lại) → **Ban kiểm soát kiểm tra** (người được chỉ định, không phải người lập, không phải trưởng HTX; CSDL cũng chặn người lập) → **trưởng HTX ghi Đại hội duyệt** (số biên bản và ngày; ghi chuỗi kiểm toán `DISTRIBUTION_APPROVED` trong cùng giao dịch: lõi không nhận sự kiện thì không ghi duyệt, trang báo 502). Sau khi duyệt không đổi được gì |
| `/mine` | nông hộ | Bảng quyết toán đã phát hành và phiếu lợi ích đã được Đại hội duyệt của hộ mình; thành viên Ban kiểm soát có đường vào bảng phân phối |

## Còn tạm thời

- **Nhập tay thay cho `core.outbox`.** Lô bán chung (`shrimp-farm`), khoản giải ngân và trả nợ (`coop-finance`) chưa tự vào sổ; kế toán chép số. Khi lõi có `core.outbox` (Phase 2, v1.32.0), `source_app` và `source_ref` đã sẵn để mỗi sự kiện vào sổ đúng một lần.
- **Ban kiểm soát chỉ định trong app**, vì lõi chưa có vai `supervisor`. Khi có, kiểm tra bằng vai đó.
- **Căn cứ pháp lý chưa xác nhận:** chỉ chia kết quả nội bộ, kết quả bên ngoài không chia, trích quỹ trước khi chia, lỗ không chia, hạn quyết toán 7 ngày. Cần người am hiểu Luật HTX 2023 (Điều 86) duyệt.
- Lãi chưa tự tính từ hợp đồng vay; kế toán nhập.

## Cấu hình

`DXOS_APP_GATEWAY_SECRET`, `DXOS_APP_DB_URL` (role `app_coop_ledger`), `DXOS_CORE_INTERNAL_URL` như mọi plugin.
