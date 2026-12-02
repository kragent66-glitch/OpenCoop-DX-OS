<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v2.5 Đợt 3 — Mạch tài chính của kế toán HTX: chứng từ tự vào sổ, rủi ro vay, quyết toán duyệt một chạm

- **Trạng thái:** Thiết kế đầy đủ, 2026-12-02. Thay bản rút gọn cùng ngày (commit `ed925187`).
- **Chủ dự án chốt (2026-12-02):** làm đầy đủ, chuẩn kiến trúc, không cắt giảm, không đường tắt; trả lời nhu cầu hằng ngày của kế toán và chốt hướng cho năm điểm kỹ thuật (mục 3). Thêm `loan.hold` ("cho vào").
- **Spec cha:** `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md`, mục Đợt 3. Mục 11 dưới đây sửa câu chữ của spec cha.

## 1. Mục đích

Kế toán HTX có một mạch làm việc khép kín hằng ngày trên `/accountant/ai` và Telegram. Mục tiêu là bỏ việc nhập sổ hai lần và cộng tay Excel cuối vụ.

- **Mạch 1 — chứng từ tự vào sổ.** Mỗi chứng từ sau tự thành bút toán trong `coop-ledger`, kế toán không gõ lại:
  - phiếu cân xác nhận và phiếu cân huỷ, tạm ứng điện chong đèn của `dragon-fruit`;
  - giao vật tư trả chậm đã được xã viên xác nhận, trả nợ gốc của `coop-finance`.
- **Mạch 2 — kiểm soát rủi ro vay và tạm ứng (`notify_loan_risk`).** AI theo dõi những tín hiệu sau và đề xuất nhắc thu hồi nợ hoặc tạm dừng giao vật tư, kèm bằng chứng, để kế toán hoặc trưởng HTX duyệt:
  - hợp đồng vay sắp hạn hoặc đã quá hạn;
  - tạm ứng điện;
  - dư nợ của một hộ hoặc tỷ lệ nợ quá hạn đang tiến sát trần 5 % (NĐ 113/2024).
- **Mạch 3 — quyết toán vụ duyệt một chạm (`draft_season_settlement`, quan trọng nhất).**
  - AI tổng hợp tiền bán của hộ trong sổ, dư nợ gốc và lãi từ `coop-finance`, tạm ứng và phí dịch vụ, thành một đề xuất quyết toán kèm danh sách chứng từ.
  - Kế toán kiểm tra, có thể sửa phí dịch vụ, rồi duyệt đơn chiếc.
  - Duyệt xong là **phát hành chính thức**: hạn trả 7 ngày, ghi chuỗi kiểm toán SHA-256. Khoản nợ đã trừ trong quyết toán được ghi trả ở `coop-finance`.

## 2. Bất biến

- **Tiền:** mọi hành động `money: true` cần một người thật duyệt **đơn chiếc** (`require_human`). Hành động đó không bao giờ tự chạy (autopilot), không duyệt gộp (batch) và không nằm trong "duyệt cả chiến dịch". Người tạo không được tự duyệt ở mọi mức rủi ro. Lúc duyệt, verdict đầy đủ (luật và lý do) cùng `digest` SHA-256 được ghi vào `audit.events`.
- **Vai `accountant`:** chỉ duyệt được hành động `money: true`. `./dxos validate` và catalogue của web từ chối một hành động có `accountant` mà không có tiền.
- **Sự kiện trên `core.outbox`:** chỉ mang mã định danh, mã tham chiếu và định lượng vật lý, không mang tiền và không mang thông tin cá nhân. Số tiền chỉ đi qua route đọc nội bộ có xác thực của lõi.
- **Sổ cái chỉ ghi thêm:** không bao giờ `UPDATE` hay `DELETE` một dòng `postings`. Huỷ chứng từ là một bút toán đảo dấu tham chiếu bút toán gốc.
- **Bên nhận chống trùng:** xử lý mỗi sự kiện đúng một lần, kể cả khi outbox giao lại nhiều lần (at-least-once) hoặc giao lặp.
- **Hành động tính lại lúc chạy:** hành động không tin số tiền AI đưa. Ngoại lệ duy nhất là trường người duyệt được sửa (`editable`): đó là số do người nhập, được kiểm tra miền giá trị.
- **App do AI sinh (`generated: true`):** không được nhận sự kiện, không được cung cấp hay dùng route đọc, và không có hành động có tiền.
- **Phạm vi HTX:** mọi truy vấn và lời gọi đều theo `htx_code`. Sự kiện của HTX A không bao giờ tới phần dữ liệu của HTX B. Sự kiện không có `htx_code` không giao cho app.

## 3. Năm quyết định kỹ thuật của chủ dự án

1. **Mở khoá trọn vẹn vai `accountant`** ở mọi tầng:
   - enum `approver_roles` trong `manifest.schema.json` (cả bản sao trong SDK);
   - kiểu dữ liệu của web và agent;
   - `apps-actor-client` (vai đang hành động);
   - AppKit Python và helper Go `readClaims`;
   - mọi API `/api/agent/proposals*`;
   - luồng duyệt Telegram;
   - trang `/accountant/ai` và mục menu cho kế toán.

   Luật cho tiền khoá cứng như mục 2.
2. **Lõi cho plugin chính thức nhận sự kiện liên-plugin** từ `core.outbox`, không đi qua n8n. Plugin khai báo minh bạch trong manifest. Việc giao sự kiện có thứ tự, có thử lại và chống trùng. App `generated: true` bị cấm. `coop-finance` phát sự kiện giải ngân và trả nợ.
3. **Route đọc tài chính nội bộ** qua lõi, xác thực theo `htx_code`, không lộ thông tin cá nhân thừa:
   - `dragon-fruit`: đơn giá và thành tiền của một phiếu cân, chi phí điện của một lần ứng;
   - `coop-finance`: dư nợ gốc và lãi theo hộ và vụ.
4. **Huỷ phiếu theo sổ cái chỉ ghi thêm:**
   - chủ thể sự kiện tách rõ: `ticket:<id>:confirmed` và `ticket:<id>:voided`;
   - `source_ref` của bút toán tách tương ứng;
   - nhận `intake.voided` thì ghi bút toán đảo dấu tham chiếu bút toán gốc, an toàn khi gửi lặp.
5. **"Lô thu" đúng nghiệp vụ.** Công nợ phải trả từng hộ nằm ở `intake.confirmed` và `intake.voided`. `export_lots` là lô đóng gói xuất khẩu gộp nhiều phiếu, ghi tiền ở đó sẽ tính trùng doanh thu của hộ. Khuôn nhận sự kiện của sổ cái là tổng quát, để sau này ngành khác tính theo lô của hộ (ví dụ `harvest_lot.recorded` của `rice-coop`) cắm thẳng vào.

## 4. Lõi: nhận sự kiện liên-plugin (`events.receive`)

### 4.1 Hợp đồng manifest
```yaml
requires: { core: ">=1.44.0", services: [audit, events] }
events:
  receive:                       # 1-5 bên nhận; cấm khi generated: true
    - name: dragon-fruit-intake  # [a-z][a-z0-9-]{1,30}, duy nhất trong app
      on: [app.dragon-fruit.intake.confirmed, app.dragon-fruit.intake.voided]   # 1-5 chủ đề, đúng chủ đề hoặc tiền tố ".*"
      path: /events/dragon-fruit-intake   # POST, không công khai, không trùng route agent nào
```
`./dxos validate` từ chối khi:
- thiếu `events` trong `requires.services`, hoặc `requires.core` dưới `1.44.0`;
- app là `generated: true`;
- `path` nằm dưới một tiền tố công khai, hoặc trùng `suggestions`, `checks_path`, worker hay hành động;
- `name` trùng, hoặc chủ đề sai khuôn.

Một chủ đề `app.<id>.*` của chính app vẫn được nhận. Cửa hàng ứng dụng ghi rõ "Nhận sự kiện từ: …" trước khi cài; cài app là đồng ý cho luồng này.

### 4.2 Đường giao (vì sao đi qua web)
- `dxos-outbox` chỉ gửi tới máy trong danh sách cho phép (`n8n`, `web`). Nó không nằm trong mạng của các app và không có bí mật của từng app. Vì vậy **web là cửa nhận**:
  - **Đăng ký:** khi cài, nâng cấp hay gỡ app, `_sync_subscriptions` ghi mỗi bên nhận thành một dòng `core.outbox_subscriptions`. Tên dòng là `app-<id>-recv-<name>`, đích là `http://web:3000/api/internal/app-events/<id>/<name>`. Lần ghi đầu bắt đầu sau sự kiện mới nhất, không phát lại lịch sử. Gỡ app thì xoá đăng ký và con trỏ, giữ lại các lỗi đã ghi.
  - **Xác thực outbox → web:** `dxos-outbox` gửi thêm header `X-Dxos-Outbox-Secret: <DXOS_OUTBOX_SECRET>`, **chỉ** tới máy `web` (n8n không bao giờ nhận bí mật). Web so sánh hằng thời gian.
  - **Web không tin thân yêu cầu:** web đọc lại đúng dòng `core.outbox` theo `id`, rồi kiểm tra:
    - chủ đề của dòng khớp `on` đã khai;
    - dòng có `htx_code`;
    - app nhận đã cài và đang bật cho HTX đó.
    
    Không đạt thì trả 2xx kèm `skipped` (không phải lỗi, outbox đi tiếp) và ghi log.
  - **Web → app:** web gọi `CORE_GATEWAY_URL/apps/<id>/<path>` qua cổng `:9081` bằng token client-credentials `dxos-apps-actor`, kèm:
    - `X-Dxos-Event-Id`, `X-Dxos-Htx`;
    - `X-DXOS-Acting-Role: system`.
    
    Thân là dòng outbox chuẩn `{id, occurred_at, htx_code, topic, subject, payload}`. Gateway sinh route loại `event` (POST, chỉ `:9081`, azp `dxos-apps-actor`, rewrite tới `path`, gắn bí mật của app nhận, xoá các header `X-DXOS-Acting-*` từ ngoài).
  - **Mã trả về:** web trả cho outbox đúng loại lỗi để outbox tự thử lại.
    - App trả 2xx thì web trả 2xx.
    - App trả 5xx, 408, 429 hoặc mất kết nối thì web trả 503 (lỗi tạm, outbox lùi dần rồi thử lại).
    - App trả 4xx khác thì web trả 422 (lỗi vĩnh viễn, outbox ghi `outbox_failures` và cảnh báo trưởng HTX).
- **Thứ tự:** mỗi bên nhận là một đăng ký riêng. Outbox giao lần lượt theo `(txid, id)` và chờ kết quả, nên thứ tự được giữ trong từng bên nhận. Các chủ đề cần đúng thứ tự (xác nhận rồi huỷ) phải nằm trong cùng một bên nhận.
- **Chống trùng ở app:** app ghi `received_events(event_id PRIMARY KEY, topic, received_at)` trong cùng giao dịch với tác động nghiệp vụ. Gặp `event_id` đã có thì trả 2xx và không làm gì.
- **Helper:** Go `readClaims` thêm loại `eventRoute`, AppKit Python thêm `receive_event`. Cả hai kiểm `azp == dxos-apps-actor`, header của cổng, `X-Dxos-Event-Id` và `X-Dxos-Htx`.

## 5. Lõi: route đọc nội bộ giữa các app (`reads`)

```yaml
reads:
  provide:                      # app cung cấp; cấm khi generated: true
    - name: ticket-amount       # [a-z][a-z0-9-]{1,30}
      path: /internal/reads/ticket-amount   # GET; tham số qua query; không công khai
  use:                          # app dùng
    - { app: dragon-fruit, name: ticket-amount }
```
- App dùng gọi lõi qua route `app-core` hiện có: `GET /core/reads/<provider>/<name>?…`. Route này xác thực bằng `X-Dxos-App-Gateway` của app gọi; app id lấy từ đường dẫn đã rewrite; HTX lấy từ `X-Dxos-Htx` ở chế độ app.
- Web kiểm tra:
  - app gọi đã khai `use` đúng cặp đó;
  - app cung cấp đã khai `provide`;
  - cả hai đã cài và đang bật cho HTX đó.
  
  Rồi web gọi app cung cấp qua route loại `read` (GET, `:9081`, azp `dxos-apps-actor`, `X-Dxos-Htx`). Giới hạn: thời gian chờ 5 giây, câu trả lời tối đa 64 KB, 600 lần mỗi phút cho mỗi cặp app và HTX. Web trả nguyên JSON, hoặc `{error}` với mã 4xx/5xx tương ứng.
- App cung cấp chỉ trả dữ liệu của HTX trong `X-Dxos-Htx`, chỉ các trường đã khai trong README, và không có thông tin cá nhân. `household_id` là mã của lõi, không phải tên.

## 6. `dragon-fruit`

- **Chủ thể sự kiện:**
  - `intake.confirmed`: `ticket:<id>:confirmed`;
  - `intake.voided`: `ticket:<id>:voided`;
  - `lighting.advanced`: `lighting:<id>:advanced`.
  
  `pending_events UNIQUE(htx_code, topic, subject)` giữ nguyên, nên mỗi chứng từ phát đúng một lần cho mỗi loại.
- **`reads.provide`:**
  - `ticket-amount?ticket_id=`: trả `{ticket_id, household_id, status (CONFIRMED|VOID), harvested_on, weight_kg, unit_price_vnd, amount_vnd, market_code, grade_code}`. Đơn giá lấy từ bảng giá của app theo thị trường, hạng và ngày.
  - `lighting-cost?lighting_id=`: trả `{lighting_id, household_id, started_on, kwh_consumed, cost_vnd}`.
- `requires.core: ">=1.44.0"`. README mô tả sự kiện, route đọc và cách bên nhận dùng `subject` làm `source_ref`.

## 7. `coop-finance` 0.2.0

- **Phát sự kiện:** copy cơ chế `pending_events` cùng giao dịch và flush của `dragon-fruit`, `requires.services` thêm `events`.
  - `loan.disbursed`: chủ thể `delivery:<id>:confirmed`, payload `{delivery_id, contract_id, household_id, season_code, quantity}`, phát khi xã viên xác nhận nhận vật tư.
  - `loan.repaid`: chủ thể `repayment:<id>`, payload `{repayment_id, contract_id, household_id, season_code}`.
- **`events.receive`:**
  - `dragon-fruit-lighting` (`app.dragon-fruit.lighting.advanced`): đọc `lighting-cost`, ghi `advances` (khoản ứng của hộ) để tính dư nợ và rủi ro.
  - `ledger-settlement` (`app.coop-ledger.settlement.issued`): đọc `settlement-offset` của sổ cái, rồi ghi một khoản trả nợ loại `SETTLEMENT_OFFSET` cho hợp đồng của hộ trong vụ. Chống trùng qua `source_ref`. Đây là bước khép vòng: nợ đã trừ trong quyết toán không bị thu hai lần.
- **`reads.provide`:**
  - `loan-balance?household_id=&season_code=&as_of=`: trả `{contract_id, principal_outstanding_vnd, interest_due_vnd, advances_outstanding_vnd, as_of}`. Lãi tính theo `interest_bp_per_year` và số ngày dư nợ thực, công thức ghi trong README.
  - `disbursement?delivery_id=`: trả `{delivery_id, contract_id, household_id, season_code, amount_vnd}`.
  - `repayment?repayment_id=`: trả `{repayment_id, contract_id, household_id, season_code, amount_vnd, kind}`.
- **`reads.use`:** `dragon-fruit/lighting-cost`, `coop-ledger/settlement-offset`, `coop-ledger/seasons` (danh sách vụ cho biểu mẫu hợp đồng).
- **Gợi ý (`agent.suggestions`, mỗi 30 phút):** tối đa 10, xếp theo mức nghiêm trọng, mỗi gợi ý có `subjects` và bằng chứng (số liệu cùng mã chứng từ). Có bốn loại tín hiệu:
  - hợp đồng còn nợ đã quá hạn, hoặc tới hạn trong 14 ngày;
  - dư nợ cộng giao vật tư chờ xác nhận cộng tạm ứng của một hộ đạt từ 80 % trần thành viên (`max_member_bp` của vốn cho vay);
  - tỷ lệ nợ quá hạn của cả quỹ đạt từ 80 % trần `max_overdue_bp`;
  - tạm ứng điện chưa hoàn của một hộ.
- **Hành động (`money: true`, `approver_roles: [accountant, manager]`):**
  - `loan.remind` ("Nhắc thu hồi nợ", rủi ro `low`, payload `{contract_id}`): kiểm tra lại còn nợ, rồi gửi thông báo qua dịch vụ `notify` của lõi. Người nhận là tài khoản xã viên đã gắn với hợp đồng nếu có (cột `member_user_id`, nhập khi lập hợp đồng), luôn kèm vai `officer` để cán bộ đi thu. Hành động ghi `LOAN_REMINDED` vào chuỗi kiểm toán.
  - `loan.hold` ("Tạm dừng giao vật tư trả chậm", rủi ro `medium`, payload `{contract_id}`): đã làm ở commit `8d09bf95`; chỉnh theo bất biến của mục 2. Kế toán bỏ tạm dừng bằng tay.

## 8. `coop-ledger` 0.2.0

- **Lịch vụ:** bảng `seasons(htx_code, code, name, starts_on, ends_on)`, kế toán quản lý; khoảng ngày của các vụ không chồng nhau. `reads.provide` `seasons`. Bút toán từ sự kiện được gán vụ theo ngày chứng từ. Ngày không thuộc vụ nào thì bút toán vẫn ghi với `season_code = ''`, và trang sổ cái nhắc kế toán thêm vụ.
- **`events.receive`:**
  - `dragon-fruit-intake`: `intake.confirmed` và `intake.voided`, cùng một bên nhận để giữ thứ tự;
  - `dragon-fruit-lighting`: `lighting.advanced`;
  - `finance-loans`: `app.coop-finance.loan.*`.
- **Khuôn ghi sổ tổng quát:** một bảng luật trong mã. Mỗi luật gồm chủ đề, route đọc, cách lấy số tiền, ngày, hộ và loại bút toán, dấu, và luật đảo của nó. Thêm một ngành mới chỉ cần thêm một luật và một dòng `reads.use`.

| Chủ đề | Đọc | Bút toán (INTERNAL, có hộ) | `source_ref` |
|---|---|---|---|
| `app.dragon-fruit.intake.confirmed` | `ticket-amount` | `SALE` +thành tiền | `ticket:<id>:confirmed` |
| `app.dragon-fruit.intake.voided` | `ticket-amount` (phải là VOID) | đảo bút toán gốc: `SALE` −thành tiền, `reverses_posting_id` = gốc | `ticket:<id>:voided` |
| `app.dragon-fruit.lighting.advanced` | `lighting-cost` | `ADVANCE` +chi phí | `lighting:<id>:advanced` |
| `app.coop-finance.loan.disbursed` | `disbursement` | `LOAN_DISBURSEMENT` +số tiền | `delivery:<id>:confirmed` |
| `app.coop-finance.loan.repaid` | `repayment` | `LOAN_REPAYMENT` +số tiền | `repayment:<id>` |

- **Huỷ:** tìm bút toán gốc theo `(source_app, source_ref gốc)`.
  - Có thì ghi bút toán đảo đúng dấu ngược.
  - Chưa có (ví dụ phiếu xác nhận trước khi cài) thì không ghi gì, nhưng ghi nhận sự kiện.
  - Gửi lặp bị chặn bởi `received_events` và bởi chỉ mục duy nhất `postings_source`.
  - Một bút toán chỉ đảo được một lần (chỉ mục duy nhất trên `reverses_posting_id`).
- **Migration:**
  - `postings.kind` thêm `ADVANCE`, `LOAN_DISBURSEMENT`, `LOAN_REPAYMENT`, `SETTLEMENT_OFFSET`;
  - thêm cột `reverses_posting_id`, có chỉ mục duy nhất;
  - thêm bảng `seasons`, `received_events`;
  - `postings.season_code` (đã có ở commit `5867ecdc`).
- **Gợi ý `draft_season_settlement`:** cặp (hộ, vụ) đã kết thúc, có bút toán và chưa có quyết toán. Số liệu:
  - **Tiền bán:** tổng `SALE` của hộ trong vụ, đã tính cả bút toán đảo.
  - **Nợ gốc:** `principal_outstanding_vnd` cộng `advances_outstanding_vnd`, đọc từ `coop-finance/loan-balance` tại ngày đề xuất.
  - **Lãi:** `interest_due_vnd`, cùng nguồn.
  - **Phí:** tổng `SERVICE_FEE` của hộ trong vụ.
  - **Bằng chứng:** danh sách mã bút toán và mã chứng từ nguồn.
  - **`basis_digest`:** SHA-256 của tập bút toán đã dùng cùng số liệu đọc được.
  
  Không có `coop-finance` thì nợ gốc và lãi bằng 0, và lời đề xuất nói rõ điều đó.
- **Hành động `settlement.issue` ("Phát hành quyết toán vụ"):**
  - Khai báo: `money: true`, rủi ro `high`, `approver_roles: [accountant, manager]`. Payload `{household_id, season_code, service_fee_vnd, basis_digest}`, `editable: [service_fee_vnd]` (số nguyên từ 0 đến 10¹⁰).
  - Lúc chạy: tính lại mọi số liệu và `basis_digest`. Lệch thì từ chối với lý do "Số liệu đã thay đổi, AI sẽ soạn lại", và gợi ý mới sẽ xuất hiện ở lượt sau.
  - Khớp thì tạo bảng quyết toán ở trạng thái `ISSUED` trong một giao dịch: hạn trả bằng ngày phát hành cộng 7, ghi `SETTLEMENT_ISSUED` vào chuỗi kiểm toán. Lõi không nhận sự kiện kiểm toán thì không phát hành (giữ hành vi hiện có), rồi phát `settlement.issued`.
  - Thực lĩnh âm được phép, theo luật hiện có (phần thành viên còn nợ).
  - Bảng đã có ở bất kỳ trạng thái nào thì trả về bảng đó, không tạo thêm.
- **`reads.provide`:**
  - `settlement-offset?settlement_id=`: trả `{settlement_id, household_id, season_code, principal_vnd, interest_vnd, advances_vnd}`, để `coop-finance` ghi trả nợ bù trừ.
  - `seasons`.
- **Phát sự kiện:** `settlement.issued`, chủ thể `settlement:<id>:issued`, payload `{settlement_id, household_id, season_code}`.
- Luồng tay hiện có (nhập bút toán, nháp, phát hành, đã trả, phân phối) giữ nguyên.

## 9. Lõi: chính sách tiền, kế toán và Telegram

- **Thứ tự kiểm khi duyệt:** `DecideProposalUseCase` kiểm tra quyền xem trước, rồi mới kiểm vai:
  - đề xuất không có `accountant` trong `approver_roles` thì kế toán nhận 404, giống các route chi tiết;
  - vai không có trong `approver_roles` thì nhận 403 như hiện nay.
- **Danh sách đề xuất của kế toán:** lọc loại đề xuất ngay trong SQL (`kind = ANY(<các loại có accountant>)`), không quét 500 dòng mới nhất rồi mới lọc.
- **Tự duyệt:**
  - với hành động `money: true`, người đã tạo, đã sửa hoặc đã gửi đề xuất không được duyệt, ở mọi mức rủi ro (đã đúng với `origin: user`; thêm test);
  - người đã sửa trường `editable` vẫn là người duyệt; việc sửa được ghi vào kiểm toán.
- **Kiểm toán khi duyệt hành động có tiền:** `agent.proposal.approved` mang đầy đủ verdict (luật, kết quả, lý do), `digest`, `evidence_sha256`, các trường đã sửa (trước và sau) và vai người duyệt.
- **MCP:** kế toán không tạo đề xuất qua MCP; tạo vẫn chỉ dành cho `manager` và `officer`.
- **Telegram:**
  - thẻ duyệt của hành động có `accountant` được gửi tới tài khoản kế toán đã liên kết;
  - lúc bấm, `approverAccess` kiểm tra lại vai hiện tại;
  - các hành động có tiền có rủi ro `high` cần hai bước như luật hiện có cho `harvest.approve`;
  - kế toán không dùng được lệnh chiến dịch hay tự lái;
  - thẻ hiện bằng chứng rút gọn và nút "Mở trên web" tới `/accountant/ai`.
- **Hộp đề xuất `/accountant/ai`** (đã làm ở commit `e3d96503`):
  - hiện danh sách chứng từ của bằng chứng;
  - ô sửa phí dịch vụ;
  - đề xuất `settlement.issue` hiện rõ bốn khoản và thực lĩnh trước khi duyệt;
  - kế toán không có duyệt gộp.

## 10. Kiểm thử và nghiệm thu

- **Unit:**
  - web: lọc theo vai, 404 và 403, tự duyệt, kiểm toán, Telegram, route nhận sự kiện (bí mật, đọc lại theo `id`, bỏ qua khi app chưa bật, ánh xạ mã trả về), route đọc (khai báo, HTX, giới hạn);
  - CLI: luật validate và đồng bộ đăng ký;
  - outbox Go: chỉ gửi bí mật tới `web`;
  - Go của ba app: luật ghi sổ, đảo, chống trùng, gợi ý, hành động, `basis_digest`.
- **Tích hợp Postgres** (container Postgres tạm, chạy trong CI và ở máy): truy vấn thật của ba app (gợi ý, tổng tiền, đảo, chỉ mục duy nhất, quyết toán `ISSUED`), luồng đăng ký và giao của outbox, web với `core.outbox`.
- **Nghiệm thu đầu-cuối** (`platform/tests/smoke-money.sh`, trong CI):
  1. Tạo phiếu cân `dragon-fruit` → bút toán `SALE` trong sổ cái.
  2. Huỷ phiếu → bút toán đảo; gửi lặp không đổi gì.
  3. Giao vật tư được xác nhận → `LOAN_DISBURSEMENT`.
  4. Hợp đồng quá hạn → đề xuất `loan.remind`; kế toán duyệt → thông báo tới cán bộ.
  5. Vụ kết thúc → đề xuất `settlement.issue`; kế toán sửa phí rồi duyệt → bảng `ISSUED` hạn 7 ngày, chuỗi kiểm toán còn nguyên, `coop-finance` ghi `SETTLEMENT_OFFSET`, `loan-balance` về 0.
  6. Kế toán không thấy đề xuất của trưởng HTX về nhật ký.
  7. Duyệt gộp từ chối mọi hành động có tiền.
- **Giao diện:** `/accountant/ai` trên máy tính và điện thoại, nền sáng và tối, không tràn ngang.

## 11. Sửa câu chữ của spec cha

Mục Đợt 3 của spec cha đọc là: "nối `intake.confirmed`, `intake.voided`, `lighting.advanced` của `dragon-fruit` và sự kiện giải ngân, trả nợ của `coop-finance` vào `coop-ledger` qua một khuôn nhận sự kiện tổng quát; `export_lots` không mang tiền (tránh tính trùng doanh thu của hộ)". Spec cha được sửa trong cùng nhánh.

## 12. Phát hành

- Lõi 1.44.0 (thêm khoá manifest `events.receive` và `reads`, vai `accountant`, `DXOS_OUTBOX_SECRET`).
- Ba app: `coop-finance` 0.2.0, `coop-ledger` 0.2.0, `dragon-fruit` bản vá, cùng `requires.core: ">=1.44.0"`.
- CHANGELOG có ghi chú nâng cấp:
  - đặt `DXOS_OUTBOX_SECRET` trong `docker/.env.local`;
  - `make platform-up`;
  - `./dxos upgrade` ba app;
  - khai báo lịch vụ trong sổ cái;
  - nhập `member_user_id` cho hợp đồng nếu muốn nhắc nợ tới xã viên.

## 13. Phương án đã cân nhắc cho đường giao sự kiện

1. **Qua web, đọc lại theo `id`** (chọn). Dùng đúng outbox và danh sách cho phép đang chạy, có bí mật riêng cho outbox → web. Web không tin thân yêu cầu, nên sự kiện giả không có tác dụng. Web là nơi đã giữ danh sách app đã cài và đã bật.
2. **Outbox gọi thẳng cổng `:9081`.** Phải thêm `apisix` vào danh sách cho phép và đưa bí mật của từng app cho outbox. Outbox sẽ phải biết app nào đang bật cho HTX nào, việc vốn là của web.
3. **Qua n8n.** Chủ dự án loại; n8n cũng không được giữ bí mật.

## 14. Quyết định chi tiết sau khi người lập plan đọc

- **Lãi (chủ dự án chọn, 2026-12-02):**
  - **Công thức:** lãi đơn theo ngày, lãi = dư nợ × `interest_bp_per_year` / 10000 × số ngày thực / 365, làm tròn xuống đồng ở mỗi khoản.
  - **Mốc thời gian:** lãi của một khoản giao vật tư chạy từ `confirmed_at` (ngày xã viên xác nhận) tới ngày trả hoặc ngày `as_of`.
  - **Trả nợ:** khoản trả nợ tay trừ vào gốc theo thứ tự giao sớm trước.
  - **Tạm ứng điện:** không tính lãi.
  - **Bù trừ khi quyết toán:** trừ lãi trước, rồi gốc, rồi tạm ứng.
- **`as_of` cố định:**
  - `as_of` là ngày đề xuất, nằm trong payload, không sửa được.
  - `basis_digest` gồm `as_of`, nên lãi tính lại lúc phát hành vẫn đúng bằng con số kế toán đã xem.
  - Đề xuất quá 3 ngày thì hành động từ chối vì cũ, và AI soạn lại.
- **Tạm ứng điện:**
  - Chỉ lần chong đèn có `advanced_by_htx = true` mới phát `lighting.advanced`.
  - Hộ lấy theo chủ vườn (`orchards.household_id`).
  - `coop-finance` ghi khoản ứng vào bảng `advances`.
  - Khoản ứng được hoàn bằng một lần trả nợ loại `ADVANCE` (tay) hoặc bằng bù trừ khi quyết toán.
- **Chứng từ không có hộ** (phiếu cân hay vườn chưa gán hộ): không ghi bút toán INTERNAL. Sổ cái lưu chứng từ đó trong `unassigned_documents` và hiện cho kế toán ("Chứng từ chưa gán hộ"). Khi kế toán gán hộ, sổ cái ghi bút toán với cùng `source_ref`.
- **Loại bút toán mới** (`ADVANCE`, `LOAN_DISBURSEMENT`, `LOAN_REPAYMENT`, `SETTLEMENT_OFFSET`): là công nợ nội bộ, không phải doanh thu hay chi phí. Chúng không tính vào kết quả, phân phối thu nhập hay giá trị sử dụng dịch vụ. Trang sổ cái hiện chúng ở nhóm "Công nợ nội bộ" riêng. Các số của phân phối hiện có không đổi (có test giữ).
- **Quyết toán đã có:**
  - Gợi ý bỏ qua cặp đã có bảng ở bất kỳ trạng thái nào.
  - Nếu kế toán vừa tạo bảng nháp tay trước lúc duyệt, hành động từ chối và chỉ về bảng đó, không phát hành.
  - Chứng từ đổi sau khi đã phát hành (ví dụ huỷ phiếu muộn) thì bút toán đảo vẫn ghi, và bảng quyết toán được đánh dấu "Có chứng từ thay đổi sau phát hành" để kế toán xử lý bằng các bước tay hiện có.
- **Cột tạm ứng trong quyết toán:** bảng `settlements` thêm `advances_vnd`, với ràng buộc `0 ≤ advances_vnd ≤ principal_vnd`. Tạm ứng nằm trong nợ gốc, nên công thức thực lĩnh giữ nguyên. `settlement-offset` trả nợ gốc vay (`principal_vnd − advances_vnd`), lãi và tạm ứng riêng.
- **Bù trừ không phát `loan.repaid`:**
  - `coop-finance` ghi `SETTLEMENT_OFFSET` mà không phát sự kiện, nên sổ cái không ghi trùng.
  - Sổ cái tự ghi bút toán `SETTLEMENT_OFFSET` lúc phát hành, cùng giao dịch, âm theo từng khoản gốc, lãi và tạm ứng.
  - Bảng `repayments` của `coop-finance` thêm `kind` (`PRINCIPAL`, `ADVANCE`, `SETTLEMENT_OFFSET`) và cột chia khoản.
- **Ngày và vụ của chứng từ:**
  - phiếu cân: `harvested_on`;
  - tạm ứng: `started_on`;
  - giải ngân: `confirmed_at`;
  - trả nợ: `paid_on`.
  
  Sự kiện của `coop-finance` mang `season_code` của hợp đồng; sổ cái dùng mã đó thay cho tra theo ngày.
- **Giá phiếu cân:** route đọc trả đúng đơn giá và thành tiền đã lưu trên phiếu lúc cân. Không tra lại bảng giá ngày.
- **Vai kế toán:** đã có trong realm Keycloak (`docker/keycloak/realm-agrimarket.json`) và được phép liên kết Telegram (CHECK của `platform.telegram_links`). Không cần thêm vai mới.
- **`loan.remind`:** gửi hai lần qua `notify`:
  - một lần tới `users: [member_user_id]` nếu hợp đồng có;
  - một lần tới `roles: [officer]`.
  
  Mỗi lần có khoá chống lặp theo đề xuất. Chuỗi kiểm toán ghi cả hai.
