<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->

# Thiết kế chi tiết — mini-app `workshop-hygiene` v0.1.0 (Sổ vệ sinh xưởng và hiệu chuẩn cân)

- **Ngày:** 29/11/2026
- **Nguồn:** bản định hướng `docs/specs/2026-11-29-workshop-hygiene-direction.md` (PR #124). Tài liệu này chốt mọi điểm bản định hướng còn mở; chỗ nào khác nhau thì theo tài liệu này.
- **Mẫu cấu trúc:** `miniapps/leaf-purchase` (FastAPI + Jinja2, render trên máy chủ, không JavaScript) và khối `agent` của `miniapps/tea-shop`.

## 0. Những điểm đã chỉnh so với bản định hướng

| # | Bản định hướng | Bản 0.1.0 | Lý do |
|---|---|---|---|
| 1 | Chụp ảnh khi "Không đạt" và ảnh tem kiểm định | **Chưa có ảnh.** Thay bằng: hành động khắc phục bắt buộc, bước **"Xác nhận đã khắc phục"** riêng (người, giờ, ghi chú), số tem và số biên bản. | Chưa app nào trong `miniapps/` lưu tệp; thêm kho ảnh là việc riêng (bản 0.2). Bước xác nhận riêng vẫn chặn kiểu tích "Đạt" đối phó. |
| 2 | Đọc `processing_batches`, `fresh_leaf_tickets` để biết ngày có sản xuất | **Trang web** (trưởng HTX, cán bộ) chỉ đọc `lots` (hai vai này chỉ được đọc bảng đó). **Gợi ý của agent** đọc thêm `fresh_leaf_tickets.weighed_at` và `processing_batches.processed_on` bằng token `agent` (vai `agent` có quyền đọc ba bảng). | Không sửa quyền Hasura của lõi trong bản này. |
| 3 | Mốc màu Xanh > 30 ngày, Vàng ≤ 30, Đỏ quá hạn; agent nhắc trước 15 và 3 ngày | Giữ nguyên cho **hiệu chuẩn cân**. **Bảo dưỡng máy**: Vàng khi còn ≤ 7 ngày ("đến kỳ trong tuần"), agent nhắc khi còn ≤ 3 ngày hoặc quá hạn. | Chu kỳ bảo dưỡng máy ngắn (ngày/tuần), mốc 30 ngày không có nghĩa. |
| 4 | "Lưu bất biến 24 tháng" | Bản ghi sổ **không sửa, không xoá** (trigger trong CSDL chặn `UPDATE`/`DELETE`). Sửa sai = ghi **bản sửa** mới trỏ về bản cũ, bắt buộc lý do; bản in vẫn hiện bản cũ, ghi "(đã được sửa)". Thiết bị và khu vực không xoá, chỉ "ngừng dùng". | Đúng VietGAP mục #13; dữ liệu còn đến khi gỡ app bằng `--purge`. |
| 5 | Ghi sổ ngày nào cũng được | Chỉ ghi cho **hôm nay, hôm qua, hôm kia** (giờ Việt Nam). Ghi sau ngày làm việc thì bản in có nhãn **"ghi muộn"**. | Chặn làm bù hồ sơ trước hôm đoàn kiểm tra. |
| 6 | Agent "gửi gợi ý" | Gợi ý của agent là đề xuất **"Giao việc"** (`followup.create`): khi người duyệt bấm đồng ý, app tạo một **việc cần làm** trong danh sách của xưởng. Agent không bao giờ tạo bản ghi vệ sinh hay hiệu chuẩn. | Khối `agent` của lõi chỉ nhận gợi ý gắn với một hành động (`docs/miniapps.md`, khối `agent`). |
| 7 | Xuất PDF | Trang in A4 (người dùng "In → Lưu PDF" của trình duyệt), CSV, và JSON chỉ số cho `ocop-dossier`. | Như các app khác, không sinh PDF trên máy chủ. |
| 8 | Lọc theo khu vực | Nhật ký vệ sinh tính cho **toàn xưởng** theo ca. Lọc khu vực áp dụng cho bản ghi thiết bị (thiết bị gắn khu vực). | Bảng kiểm 5 mục bao trùm cả xưởng; tách theo khu sẽ làm 30 giây thành vài phút. |
| 9 | Nông dân xem "bàn cân đạt hiệu chuẩn" | Trang `/scales` cho nông dân, **mặc định tắt**; trưởng HTX bật trong Cài đặt. Chỉ hiện cân thu mua búp tươi. | Như bản định hướng; không có dữ liệu cá nhân. |

## 1. Vai trò

| Vai | Được làm |
|---|---|
| `manager` | Mọi việc của cán bộ, cộng: thêm/sửa/ngừng dùng thiết bị và khu vực, cài đặt (chu kỳ kiểm tra nhanh, bật trang cho nông dân). |
| `officer` | Xem tất cả; ghi nhật ký vệ sinh, xác nhận khắc phục, kiểm tra nhanh cân, ghi hiệu chuẩn, ghi bảo dưỡng, ghi bản sửa, đóng việc cần làm, in và tải sổ. |
| `farmer` | Chỉ trang `/scales` (khi HTX bật). |
| `agent` | Chỉ `GET /agent/suggestions`. |
| người duyệt qua `dxos-apps-actor` | `POST /agent/actions/followup-create` với vai `manager` hoặc `officer`. |

## 2. Manifest `app.yaml`

```yaml
apiVersion: dxos/v1
id: workshop-hygiene
name: Sổ vệ sinh xưởng
description: Bảng kiểm vệ sinh xưởng theo ca, kiểm tra và hiệu chuẩn bàn cân, bảo dưỡng máy sao vò, in sổ cho đoàn kiểm tra VietGAP và ATTP.
version: 0.1.0
license: MIT
publisher: OpenTea Developers
requires: { core: ">=1.21.0" }
runtime: { build: ., port: 8080, health: /healthz }
database: { migrations: migrations/ }
routes:
  protected:
    /: [officer, manager]
    /manage: [manager]
    /scales: [farmer, officer, manager]
agent:
  suggestions: /agent/suggestions
  actions:
    - name: followup.create
      title_vi: Giao việc cho xưởng
      risk: low
      approver_roles: [manager, officer]
      money: false
      path: /agent/actions/followup-create
      payload:
        type: object
        required: [kind, due_on, title_vi]
        additionalProperties: false
        properties:
          kind: { type: string, enum: [hieu_chuan, bao_duong, ve_sinh] }
          equipment_id: { type: string, maxLength: 64 }
          due_on: { type: string, minLength: 10, maxLength: 10 }
          title_vi: { type: string, minLength: 1, maxLength: 200 }
      preview_vi: "Giao việc: {title_vi} (hạn {due_on})"
menu:
  - { label: Sổ vệ sinh xưởng, path: /, roles: [officer, manager] }
  - { label: Bàn cân HTX, path: /scales, roles: [farmer] }
store:
  category: production
  icon: clipboard-check   # nếu validate không nhận thì dùng clipboard-list
  about: (3 đoạn ngắn, xem §9)
  data: [...]
  personal_data: "Lưu tên và mã tài khoản của người ký sổ (cán bộ, trưởng HTX). Không lưu dữ liệu của nông hộ."
  core_reads: ["Tên HTX để in tiêu đề sổ", "Lô hàng tạo trong ngày (mã lô, giờ tạo) để nhắc ghi sổ vệ sinh", "Agent: số phiếu cân búp tươi và số mẻ sao trong ngày (chỉ đếm)"]
```
Không có `screenshots`. Phải qua `./dxos validate`.

## 3. Cơ sở dữ liệu (`migrations/001_init.sql`, chạy với role và `search_path` của app như leaf-purchase)

Mọi khoá chính là `uuid DEFAULT gen_random_uuid()`, mọi bảng có `htx_code text NOT NULL`, mọi truy vấn lọc theo `htx_code` của token; khoá ngoại dùng cặp `(id, htx_code)` như leaf-purchase để một HTX không trỏ được sang dòng của HTX khác.

```sql
CREATE TABLE settings (
  htx_code text PRIMARY KEY,
  quick_check_days int NOT NULL DEFAULT 7 CHECK (quick_check_days IN (1, 7)),
  farmer_scale_view boolean NOT NULL DEFAULT false,
  updated_by text, updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), htx_code text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sort int NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true,
  UNIQUE (htx_code, name), UNIQUE (id, htx_code));

CREATE TABLE equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), htx_code text NOT NULL,
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 30),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('can_thu_mua','can_dong_goi','may_sao','may_vo','may_say','may_dong_tui','khac')),
  area_id uuid,
  scale_type text CHECK (scale_type IN ('co','dien_tu')),
  max_kg numeric(8,2) CHECK (max_kg > 0),
  tolerance_g int CHECK (tolerance_g BETWEEN 1 AND 10000),
  calibration_months int CHECK (calibration_months BETWEEN 1 AND 36),
  maintenance_days int CHECK (maintenance_days BETWEEN 1 AND 365),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (htx_code, code), UNIQUE (id, htx_code),
  FOREIGN KEY (area_id, htx_code) REFERENCES areas (id, htx_code),
  -- cân: bắt buộc loại cân, tải tối đa, sai số cho phép, chu kỳ hiệu chuẩn; máy: bắt buộc chu kỳ bảo dưỡng
  CHECK ((kind IN ('can_thu_mua','can_dong_goi')) =
         (scale_type IS NOT NULL AND max_kg IS NOT NULL AND tolerance_g IS NOT NULL AND calibration_months IS NOT NULL)),
  CHECK (kind IN ('can_thu_mua','can_dong_goi','khac') OR maintenance_days IS NOT NULL));
```

Bốn bảng **sổ** (chỉ thêm, không sửa, không xoá). Mỗi bảng có `corrects_id uuid` (bản ghi bị sửa, cùng bảng, cùng HTX), `correction_reason text NOT NULL DEFAULT '' CHECK (char_length <= 300)`, `CHECK (corrects_id IS NULL OR correction_reason <> '')`, `UNIQUE (corrects_id)` (mỗi bản chỉ được sửa một lần, sửa tiếp thì sửa bản mới nhất), người ký `signed_by text NOT NULL` (sub), `signed_name text NOT NULL`, `signed_at timestamptz NOT NULL DEFAULT now()`.

```sql
CREATE TABLE hygiene_logs (
  id, htx_code, work_date date NOT NULL,
  shift text NOT NULL CHECK (shift IN ('sang','chieu','toi')),
  phase text NOT NULL CHECK (phase IN ('dau_ca','cuoi_ca')),
  batch_code text NOT NULL DEFAULT '' CHECK (char_length(batch_code) <= 40),
  checklist_version text NOT NULL DEFAULT 'v1',
  corrects_id, correction_reason, signed_by, signed_name, signed_at, UNIQUE (id, htx_code), ...);
-- một bản gốc cho mỗi ngày + ca + đầu/cuối ca
CREATE UNIQUE INDEX hygiene_logs_one_original ON hygiene_logs (htx_code, work_date, shift, phase) WHERE corrects_id IS NULL;

CREATE TABLE hygiene_items (
  htx_code text NOT NULL, log_id uuid NOT NULL, item_key text NOT NULL,
  result text NOT NULL CHECK (result IN ('dat','khong_dat','khong_ap_dung')),
  corrective_action text NOT NULL DEFAULT '' CHECK (char_length(corrective_action) <= 500),
  PRIMARY KEY (log_id, item_key),
  FOREIGN KEY (log_id, htx_code) REFERENCES hygiene_logs (id, htx_code),
  CHECK (result <> 'khong_dat' OR corrective_action <> ''));

CREATE TABLE remediations (
  id, htx_code, log_id uuid NOT NULL, item_key text NOT NULL,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  signed_by, signed_name, signed_at,
  UNIQUE (log_id, item_key),
  FOREIGN KEY (log_id, item_key) REFERENCES hygiene_items (log_id, item_key));

CREATE TABLE scale_checks (
  id, htx_code, equipment_id uuid NOT NULL, checked_on date NOT NULL,
  reference_g int NOT NULL CHECK (reference_g BETWEEN 1 AND 1000000),
  reading_g int NOT NULL CHECK (reading_g BETWEEN 0 AND 2000000),
  tolerance_g int NOT NULL,                -- chép từ thiết bị lúc ghi
  within_tolerance boolean NOT NULL,       -- abs(reading_g - reference_g) <= tolerance_g
  action_note text NOT NULL DEFAULT '' CHECK (char_length(action_note) <= 300),
  CHECK (within_tolerance OR action_note <> ''),
  corrects_id, correction_reason, signed_*, FK (equipment_id, htx_code) -> equipment);

CREATE TABLE calibrations (
  id, htx_code, equipment_id, done_on date NOT NULL, next_due date NOT NULL CHECK (next_due > done_on),
  method text NOT NULL CHECK (method IN ('kiem_dinh_ngoai','noi_bo')),
  provider text NOT NULL DEFAULT '' CHECK (char_length(provider) <= 120),
  certificate_no text NOT NULL DEFAULT '' CHECK (char_length(certificate_no) <= 60),
  stamp_no text NOT NULL DEFAULT '' CHECK (char_length(stamp_no) <= 60),
  result text NOT NULL CHECK (result IN ('dat','khong_dat')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  CHECK (method <> 'kiem_dinh_ngoai' OR provider <> ''),
  corrects_id, correction_reason, signed_*, FK equipment);

CREATE TABLE maintenance (
  id, htx_code, equipment_id, done_on date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ve_sinh_sau','bao_duong','sua_chua')),
  cleaned boolean NOT NULL, belts_bearings_ok boolean NOT NULL, guards_ok boolean NOT NULL, food_grade_lube boolean NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  corrects_id, correction_reason, signed_*, FK equipment);

CREATE TABLE followups (           -- việc cần làm do người duyệt đề xuất của agent; KHÔNG phải sổ, được cập nhật khi đóng
  id, htx_code, kind text NOT NULL CHECK (kind IN ('hieu_chuan','bao_duong','ve_sinh')),
  equipment_id uuid, due_on date NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  approved_by text NOT NULL, approved_role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz, closed_by text, closed_name text,
  close_note text NOT NULL DEFAULT '' CHECK (char_length(close_note) <= 300),
  CHECK (closed_at IS NULL OR close_note <> ''), FK (equipment_id, htx_code) -> equipment);
CREATE UNIQUE INDEX followups_open_once ON followups (htx_code, kind, coalesce(equipment_id::text, ''), due_on) WHERE closed_at IS NULL;
```

- Trigger `forbid_change()` (plpgsql, `RAISE EXCEPTION 'append-only'`) `BEFORE UPDATE OR DELETE` trên `hygiene_logs`, `hygiene_items`, `remediations`, `scale_checks`, `calibrations`, `maintenance`.
- Chỉ mục: `(htx_code, work_date)` cho `hygiene_logs`; `(htx_code, equipment_id, <ngày>)` cho ba bảng thiết bị.
- **Bản hiện hành** của một bản ghi = bản không bị bản nào khác trỏ `corrects_id` tới. Mọi phép tính trạng thái, chỉ số, gợi ý chỉ dùng bản hiện hành. Bản sửa chép `work_date/shift/phase` (hoặc `equipment_id`) từ bản cũ; app kiểm, người dùng không đổi được các ô này.

## 4. Dữ liệu cố định (`checklist.py`)

Bảng kiểm `v1` (thứ tự cố định, khoá → câu hiển thị):
1. `san_khu_heo` — Sàn, tường, khu héo chè sạch, khô, không đọng nước; chè tươi và chè khô để tách riêng.
2. `dung_cu_may` — Máng sao, thùng vò, sọt, bao bì đựng chè đã vệ sinh trước và sau ca.
3. `ban_can` — Bề mặt bàn cân thu mua sạch, cân đặt trên nền phẳng, vững.
4. `con_trung` — Không có dấu hiệu côn trùng, chuột, vật nuôi trong khu chế biến và kho chè.
5. `bao_ho_hoa_chat` — Công nhân đủ bao tay, tạp dề, khẩu trang; hoá chất, nhiên liệu để khu riêng.

Nhãn: ca `sang` Ca sáng, `chieu` Ca chiều, `toi` Ca tối; `dau_ca` Đầu ca, `cuoi_ca` Cuối ca; kết quả Đạt / Không đạt / Không áp dụng. Loại thiết bị: Cân thu mua búp tươi, Cân đóng gói, Máy sao, Máy vò, Máy sấy, Máy đóng túi, Khác. Loại cân: Cân cơ / Cân điện tử. Cách hiệu chuẩn: Kiểm định bởi đơn vị bên ngoài / Kiểm tra nội bộ bằng quả cân chuẩn. Loại bảo dưỡng: Vệ sinh sâu / Bảo dưỡng định kỳ / Sửa chữa. Bốn ô bảo dưỡng: Đã vệ sinh lồng sao, khoang máy; Bạc đạn, dây curoa ổn; Che chắn ổ trục, không rơi tạp chất vào chè; Dùng dầu mỡ bôi trơn loại dùng cho thực phẩm.

Khu vực mặc định (tạo khi HTX mở app lần đầu, `INSERT ... ON CONFLICT DO NOTHING`): Khu tiếp nhận và cân búp tươi; Sân, máng làm héo; Khu sao, vò, sấy; Kho bảo quản thành phẩm; Khu đóng gói, dán tem; Khu chứa vật tư, bao bì (tách hoá chất).

## 5. Quy tắc trạng thái (`status.py`, hàm thuần, có test đầy đủ)

"Hôm nay" = ngày theo giờ Việt Nam (UTC+7), lấy qua một hàm `today()` để test thay được.

**Cân — hiệu chuẩn** (bản hiện hành mới nhất theo `done_on`, rồi `signed_at`):
- không có → **Đỏ** "Chưa có hiệu chuẩn"; kết quả `khong_dat` → **Đỏ** "Lần hiệu chuẩn gần nhất không đạt";
- `d = next_due − hôm nay`: `d < 0` → **Đỏ** "Quá hạn N ngày"; `d ≤ 30` → **Vàng** "Còn N ngày (hạn dd/mm/yyyy)"; còn lại **Xanh** "Còn hạn đến dd/mm/yyyy".

**Cân — kiểm tra nhanh** (bản hiện hành mới nhất theo `checked_on`): không có hoặc `hôm nay − checked_on ≥ quick_check_days` → **Vàng** "Chưa kiểm tra nhanh"; kết quả mới nhất lệch → **Đỏ** "Lệch ±X g (cho phép Y g)"; còn lại **Xanh**. Trạng thái của cân = mức xấu hơn trong hai.

**Máy — bảo dưỡng:** không có lần nào → **Vàng** "Chưa ghi lần bảo dưỡng nào"; hạn = `done_on` mới nhất + `maintenance_days`; quá hạn → **Đỏ**; còn ≤ 7 ngày → **Vàng**; còn lại **Xanh**. Thiết bị `khac` không có `maintenance_days` → "—".

**Vệ sinh hôm nay:** "Chưa thực hiện" khi chưa có nhật ký **đầu ca** nào hôm nay; "Có mục không đạt cần khắc phục" khi một nhật ký hôm nay có mục `khong_dat` chưa xác nhận khắc phục; còn lại "Đạt". Hiện thêm lưới 3 ca × đầu/cuối ca (đã ghi / chưa ghi).

**Việc khắc phục còn mở:** mọi mục `khong_dat` của bản hiện hành, mọi ngày, chưa có `remediations`.

**Chỉ số cho `ocop-dossier`** (cửa sổ 365 ngày đến hôm nay):
- *ngày sản xuất* = hợp của ngày có nhật ký vệ sinh bất kỳ và ngày tạo lô (`lots.created_at`, giờ VN; nếu không đọc được lõi thì chỉ dùng ngày có nhật ký và ghi chú "Chưa đọc được lô hàng từ lõi");
- *ngày đủ sổ* = ngày có cả một nhật ký đầu ca và một nhật ký cuối ca, không còn mục không đạt chưa khắc phục;
- `hygiene_ratio = ngày đủ sổ / ngày sản xuất` (0 ngày sản xuất → `null`);
- `scales_in_date = số cân đang dùng có hiệu chuẩn Xanh hoặc Vàng / số cân đang dùng` (0 cân → `null`).

## 6. Đọc lõi (`core_client.py`, urllib như leaf-purchase, timeout 5 s, lỗi nào cũng thành `None`, không bao giờ làm trang lỗi)

- `read_htx_name(authorization, role)`: `query { htx_profiles { name } }`.
- `read_lots_since(authorization, role, since_utc)`: `query($since: timestamptz!) { lots(where: {created_at: {_gte: $since}}, order_by: {created_at: desc}) { lot_code created_at } }` (trưởng HTX, cán bộ).
- `read_production_today(authorization, start_utc)` với `x-hasura-role: agent`: ba truy vấn trong một request
  `lots(where:{created_at:{_gte:$s}}){ id }`, `fresh_leaf_tickets(where:{weighed_at:{_gte:$s}}){ id }`, `processing_batches(where:{processed_on:{_eq:$d}}){ id }` → `(lots, tickets, batches)` đếm trong Python.
- **Kiểu cột:** bảng lõi do Prisma tạo; `DateTime` không có `@db.*` là `timestamp(3)` **không múi giờ**, lưu giờ UTC, nên biến GraphQL là `timestamp` (không phải `timestamptz`) và truyền mốc đầu ngày VN đổi sang UTC dạng `YYYY-MM-DDTHH:MM:SS` không hậu tố. `processing_batches.processed_on` là `date` (`@db.Date`): so `_eq` với ngày VN. Đổi `created_at` lõi trả về (UTC, không múi giờ) sang ngày VN trước khi so. Kiểm lại trong `apps/web/prisma/migrations` trước khi viết.
- Đọc lõi xong rồi mới mở kết nối CSDL (luật của leaf-purchase).

## 7. Trang và route (gốc `/apps/workshop-hygiene`)

Mọi thao tác ghi là form POST → 303 về một trang của app; lỗi nhập hiện ngay dưới ô và giữ giá trị đã gõ (trang 400). Ngày `dd/mm/yyyy`. Tham số `?theme=` giữ trên mọi liên kết, form, chuyển hướng. Tên người ký lấy từ claim `name` (thiếu thì `preferred_username`).

| Route | Ai | Nội dung |
|---|---|---|
| `GET /healthz` | — | 200 |
| `GET /` | officer, manager | **Sẵn sàng kiểm tra.** Ba đèn: Vệ sinh ca hôm nay; Bàn cân (số Xanh/Vàng/Đỏ); Máy sao vò sấy (số đến kỳ trong tuần / quá hạn). Cảnh báo nổi bật khi hôm nay có lô mới (từ lõi) mà chưa có nhật ký đầu ca: liệt kê tối đa 5 mã lô. Danh sách: việc khắc phục còn mở, thiết bị Đỏ/Vàng (liên kết tới thiết bị), việc cần làm đang mở. Nút lớn "Ghi sổ vệ sinh ca". |
| `GET /hygiene?date=` | o, m | Nhật ký của một ngày (mặc định hôm nay), nút ngày trước/sau, lưới ca. |
| `GET/POST /hygiene/new` | o, m | Form: ngày (chọn hôm nay/hôm qua/hôm kia), ca, đầu/cuối ca, mã mẻ (tuỳ chọn), 5 mục mỗi mục 3 nút chọn + ô "Hành động khắc phục" (bắt buộc khi Không đạt). Trùng ngày + ca + đầu/cuối ca → 400 "Ca này đã có nhật ký, hãy mở nhật ký đó để ghi bản sửa." Ngày ngoài 3 ngày → 400. |
| `GET /hygiene/{id}` | o, m | Chi tiết, chuỗi bản sửa, nhãn "ghi muộn" khi ngày ghi (VN) > ngày làm việc. Mỗi mục không đạt chưa khắc phục có form "Xác nhận đã khắc phục" (ghi chú bắt buộc) → `POST /hygiene/{id}/items/{key}/remediate`. Nút "Ghi bản sửa" khi là bản hiện hành. |
| `GET/POST /hygiene/{id}/correct` | o, m | Form như ghi mới, điền sẵn, ngày/ca/đầu-cuối ca chỉ hiện chữ; lý do bắt buộc. Bản không còn hiện hành → 409 "Bản ghi này đã được sửa, hãy sửa bản mới nhất." |
| `POST /hygiene/{id}/items/{key}/remediate` | o, m | Chỉ cho mục `khong_dat` của bản hiện hành, chưa xác nhận; sai → 404/409. |
| `GET /equipment` | o, m | Danh sách thiết bị đang dùng theo khu vực, kèm trạng thái màu; mục "Đã ngừng dùng" thu gọn. Trưởng HTX thấy nút thêm/sửa. |
| `GET /equipment/{id}` | o, m | Trạng thái, thông số, lịch sử (kiểm tra nhanh, hiệu chuẩn, bảo dưỡng; mỗi dòng có "Ghi bản sửa"), nút ghi mới theo loại. |
| `GET/POST /equipment/{id}/check` | o, m | Chỉ cân. Ngày (3 ngày như trên), khối lượng quả cân chuẩn (g), số cân đọc được (g); lệch quá sai số → bắt buộc ghi xử lý. |
| `GET/POST /equipment/{id}/calibration` | o, m | Chỉ cân. Ngày thực hiện (≤ hôm nay, không giới hạn lùi vì có biên bản), hạn kế tiếp (mặc định ngày thực hiện + `calibration_months`, sửa được, phải sau ngày thực hiện), cách, đơn vị (bắt buộc với kiểm định ngoài), số biên bản, số tem, kết quả, ghi chú. |
| `GET/POST /equipment/{id}/maintenance` | o, m | Chỉ máy (không phải cân). Ngày (3 ngày), loại, 4 ô có/không, ghi chú. |
| `GET/POST /records/{table}/{id}/correct` | o, m | `table` ∈ `check`, `calibration`, `maintenance`; như sửa nhật ký vệ sinh. |
| `GET /followups` | o, m | Việc đang mở (hạn tăng dần) và 30 việc đã đóng gần nhất. `POST /followups/{id}/close` (ghi chú bắt buộc). |
| `GET /archive?months=1\|6\|12\|24&equipment=&area=` | o, m | Kho sổ: bảng gộp theo thời gian, phân trang `appkit.page_of`; liên kết In sổ (`target="_top"`), Tải CSV, Chỉ số OCOP (JSON). |
| `GET /archive/print?...` | o, m | Trang A4 độc lập (`@page { size: A4 }`, không khung app): tên HTX (lõi, không đọc được thì mã HTX), khoảng thời gian, ngày in; bảng nhật ký vệ sinh (ngày, ca, đầu/cuối, 5 kết quả, khắc phục + người/giờ xác nhận, người ký, giờ ghi, "ghi muộn", "(đã được sửa)" cho bản cũ kèm lý do của bản sửa); bảng kiểm tra nhanh cân; bảng hiệu chuẩn; bảng bảo dưỡng; danh sách thiết bị và trạng thái hôm nay; chỉ số OCOP; dòng ký "Quản đốc xưởng" / "Chủ nhiệm HTX". |
| `GET /archive/export.csv?...` | o, m | `appkit.csv_response` (UTF-8 BOM); một tệp, cột đầu là loại sổ; tên tệp qua `appkit.csv_filename`. |
| `GET /archive/metrics.json` | o, m | `{htx_code, window_days, production_days, full_days, hygiene_ratio, scales_active, scales_in_date, scales_in_date_ratio, lots_source: "core"\|"unavailable", generated_at}`; tải về (`content-disposition: attachment`). |
| `GET /manage/equipment/new`, `GET/POST /manage/equipment/{id}/edit`, `POST /manage/equipment/{id}/archive` | manager | Form thiết bị: ô cân chỉ bắt buộc khi loại là cân (không JS: hiện tất cả, kiểm phía máy chủ, ô thừa bị bỏ). Mã trùng → 400. Ngừng dùng: không còn trong trạng thái, gợi ý, form ghi mới (404); lịch sử còn trong kho sổ. Đổi `tolerance_g` không đổi các lần kiểm tra cũ. |
| `POST /manage/areas`, `POST /manage/areas/{id}/archive` | manager | Thêm, ngừng dùng khu vực. |
| `GET/POST /manage/settings` | manager | Chu kỳ kiểm tra nhanh (Hằng ngày / Hằng tuần), bật trang bàn cân cho nông dân. |
| `GET /scales` | farmer, officer, manager | Khi tắt: "HTX chưa công khai trạng thái bàn cân." (200). Khi bật: các cân thu mua đang dùng: tên, mã, lần hiệu chuẩn gần nhất, hạn, màu trạng thái, lần kiểm tra nhanh gần nhất và Đạt/Lệch. |
| `GET /agent/suggestions` | agent | §8. |
| `POST /agent/actions/followup-create` | actor (manager/officer) | §8. Trả JSON. |

Kiểm vai trong mã cho mọi route (như `role(...)` của custom-books), ngoài lớp gateway: route `/manage/*` từ chối officer bằng 403, `/scales` là trang duy nhất nông dân vào được. Nông dân gọi route khác → 403.

**Trạng thái HTTP:** id không thuộc HTX → 404; bản ghi đã bị sửa, đã khắc phục, việc đã đóng → 409 (trang thông báo, có liên kết về); CSDL đầy → 503 "Hệ thống đang bận" như leaf-purchase.

## 8. Agent

**`GET /agent/suggestions`** (chỉ token vai `agent` có `htx_code`; vai khác 403). Tối đa 10 gợi ý, thứ tự: quá hạn trước, rồi theo hạn gần nhất. Mỗi gợi ý `{"action": "followup.create", "payload", "labels", "reason_vi", "subjects"}`:

| Tình huống | `payload` | `reason_vi` (ví dụ) | `subjects` |
|---|---|---|---|
| Cân còn 4–15 ngày tới hạn hiệu chuẩn | `{kind: hieu_chuan, equipment_id, due_on: next_due, title_vi: "Hiệu chuẩn <tên> (<mã>)"}` | "Bàn cân <tên> hết hạn hiệu chuẩn ngày dd/mm/yyyy (còn N ngày). Nên đặt lịch kiểm tra trước vụ thu mua." | `["cal:<id>:<next_due>:15"]` |
| Cân còn 0–3 ngày | như trên | "... còn N ngày." | `["cal:<id>:<next_due>:3"]` |
| Cân quá hạn hoặc chưa có hiệu chuẩn hoặc lần gần nhất không đạt | `due_on` = hôm nay | "Bàn cân <tên> đã quá hạn hiệu chuẩn N ngày." / "... chưa có hiệu chuẩn." / "... lần hiệu chuẩn gần nhất không đạt." | `["cal:<id>:<next_due hoặc none>:qua_han"]` |
| Máy còn ≤ 3 ngày hoặc quá hạn bảo dưỡng | `{kind: bao_duong, equipment_id, due_on, title_vi: "Bảo dưỡng <tên> (<mã>)"}` | "Máy <tên> đến hạn bảo dưỡng ngày dd/mm/yyyy." | `["mnt:<id>:<due>:3"]` hoặc `":qua_han"` |
| Hôm nay lõi có lô mới, phiếu cân hoặc mẻ sao mà chưa có nhật ký đầu ca | `{kind: ve_sinh, due_on: hôm nay, title_vi: "Ghi sổ vệ sinh đầu ca ngày dd/mm/yyyy"}` (không có `equipment_id`) | "Hôm nay HTX có 2 lô mới, 15 phiếu cân búp tươi, 1 mẻ sao nhưng chưa ghi nhật ký vệ sinh đầu ca." (chỉ nêu nhóm có số > 0) | `["hyg:<yyyy-mm-dd>"]` |

- Bỏ qua gợi ý khi đã có việc **đang mở** cùng `kind` + `equipment_id` + `due_on`.
- Đọc lõi bằng token của agent lỗi → bỏ dòng "vệ sinh" của lần chạy đó, các dòng khác vẫn trả.
- Không có số thực trong `payload` (agent bỏ gợi ý có số thực).
- Lõi không lặp đề xuất cùng loại + cùng đối tượng trong 24 giờ, nên quá hạn sẽ được nhắc lại mỗi ngày.

**`POST /agent/actions/followup-create`**: người gọi đọc bằng `appkit.read_claims(authorization, request.headers)` và phải có vai `manager` hoặc `officer` (token `agent` gọi → 403). App kiểm lại như người bấm: đúng bộ khoá (thừa/thiếu → 400 `{"message_vi"}`), `kind` hợp lệ, `due_on` là ngày `YYYY-MM-DD`, `title_vi` 1–200 ký tự; `equipment_id` bắt buộc với `hieu_chuan`/`bao_duong` và phải là thiết bị đang dùng của HTX, đúng loại (cân cho hiệu chuẩn, máy cho bảo dưỡng) → sai thì 404 `{"message_vi": "Không tìm thấy thiết bị."}`; với `ve_sinh` không được có `equipment_id`. Đã có việc đang mở trùng → 409 "Việc này đã được giao." Thành công → 200 `{"followup_id", "due_on"}`. Lỗi của route `/agent/` luôn là JSON `{"message_vi": ...}` (như custom-books).

## 9. Nội dung cửa hàng (`store.about`, 3 đoạn)

1. Ứng dụng thay sổ giấy ở xưởng: bảng kiểm vệ sinh 5 mục mỗi đầu ca và cuối ca, kiểm tra nhanh bàn cân bằng quả cân chuẩn, lịch hiệu chuẩn cân và bảo dưỡng máy sao, vò, sấy, có màu Xanh, Vàng, Đỏ theo hạn.
2. Cán bộ ghi sổ trên điện thoại; trưởng HTX khai báo thiết bị, chu kỳ và cài đặt. Bản ghi đã ký không sửa, không xoá; sửa sai thì ghi bản sửa có lý do, nên sổ in ra cho đoàn kiểm tra VietGAP, ATTP thấy đủ lịch sử. Trợ lý nhắc trước hạn hiệu chuẩn, bảo dưỡng và khi có lô, phiếu cân mà chưa ghi sổ vệ sinh; trợ lý chỉ giao việc, không ghi sổ thay người.
3. Bản này chưa đính kèm ảnh. Gỡ ứng dụng kèm xoá dữ liệu sẽ mất sổ, hãy in hoặc tải CSV trước.

## 10. Kiểm thử (pytest `-W error`, Postgres thật như leaf-purchase; đọc lõi được thay bằng monkeypatch)

1. `checklist`/`status`: mọi mốc màu (hiệu chuẩn: không có, không đạt, d = −1, 0, 30, 31; kiểm tra nhanh: 1 ngày và 7 ngày, lệch; bảo dưỡng: không có, quá hạn, 7, 8 ngày); vệ sinh hôm nay (chưa ghi, có mục chưa khắc phục, đạt); chỉ số OCOP (có/không có lõi, 0 ngày, 0 cân); hôm nay theo giờ VN quanh 17:00 UTC.
2. CSDL: `UPDATE`/`DELETE` trên bốn bảng sổ bị trigger chặn; `UNIQUE (corrects_id)`; chỉ một bản gốc mỗi ngày + ca + đầu/cuối ca; CHECK thiết bị cân/máy.
3. Trang: ghi nhật ký đạt → 303 và hiện trong ngày; Không đạt thiếu khắc phục → 400 giữ giá trị; ngày ngoài 3 ngày → 400; trùng ca → 400; xác nhận khắc phục → trạng thái hôm nay thành Đạt; ghi bản sửa → bản cũ "(đã được sửa)", sửa bản cũ lần nữa → 409; nhãn "ghi muộn"; kiểm tra nhanh lệch thiếu xử lý → 400; hiệu chuẩn mặc định hạn = ngày + chu kỳ, hạn ≤ ngày → 400; bảo dưỡng trên cân → 404; tổng quan khi lõi lỗi vẫn 200 và có câu "Chưa đọc được lô hàng từ lõi"; cảnh báo lô mới hiện mã lô khi chưa có nhật ký đầu ca và biến mất khi đã có.
4. Quyền: officer vào `/manage/*` → 403; farmer vào `/` → 403; `/scales` tắt/bật; thiết bị ngừng dùng → form ghi 404.
5. Cách ly HTX: HTX B không thấy, không ghi, không sửa được bản ghi, thiết bị, việc của HTX A (404); kho sổ và chỉ số chỉ có dữ liệu của mình.
6. Agent: `/agent/suggestions` cần vai agent (401/403), trả đúng các tình huống ở §8 với ngày cố định, ≤ 10, bỏ khi đã có việc mở, lõi lỗi chỉ mất dòng vệ sinh, không có số thực; action: token agent → 403, khoá thừa → 400, thiết bị của HTX khác → 404, trùng → 409, thành công → việc hiện ở `/followups` và tổng quan; đóng việc thiếu ghi chú → 400.
7. Xuất: CSV có BOM và `attachment`; JSON chỉ số đọc được, đúng số; trang in có tên HTX, dòng ký, "(đã được sửa)".
8. Gateway guard và kit pages như leaf-purchase.

## 11. Ngoài phạm vi bản 0.1.0

Ảnh hiện trường và ảnh tem; chặn thu mua/đóng lô khi cân quá hạn; điều khiển PLC máy sao; nhật ký ngoài đồng (thuộc lõi); `ocop-dossier` tự đọc chỉ số (hiện tải JSON thủ công); mở quyền Hasura `processing_batches` cho manager/officer.
