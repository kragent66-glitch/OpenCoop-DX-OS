<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v2.5 Đợt 2: AI tư vấn bán hàng, chăm sóc khách đa phiên, giao cho người thật và 5 workflow n8n — thiết kế chi tiết

- **Trạng thái:** Thiết kế, 2026-12-02. Chủ dự án chọn "làm đúng như spec" (cả 5 workflow n8n gọi lõi) cho Đợt 2 của `docs/specs/2026-12-01-v2-5-agentic-workshop-design.md` §2; host gateway AI giữ chung chung; tin nhắn thô giữ 90 ngày.
- **Nền:** main sau Đợt 1 (PR #188) và đợt sửa review Đợt 1 (`fix/v25-batch1-review`): `platform.chat_sessions`/`chat_messages`, `ChatSessionService`, tóm tắt cuốn chiếu, A7 nhiều lượt.

## 1. Khảo sát: điều spec giả định nhưng chưa có (2026-12-02)

1. Khách chưa liên kết không có HTX: một bot Telegram và một OA Zalo cho cả nền tảng; người chưa liên kết chỉ nhận lời nhắn "chưa liên kết", không vào `ChatEngine`/`ZaloIntakeEngine`; `chat_sessions.htx_code` bắt buộc.
2. Workflow n8n của plugin không gọi được lõi: `workflows.py` chỉ cho node webhook/schedule/httpRequest/respond/noOp, cấm credentials và mọi biểu thức `=`, URL chỉ tới route công khai của chính app.
3. Không có đường cán bộ trả lời khách; `handed_off` chỉ là giá trị trong ràng buộc; Zalo gửi đi đang khoá (`CS_API_VERIFIED = False`).
4. Không có plugin `coop-sales`; dữ liệu bán lẻ (sản phẩm, giá, tồn) chỉ có ở `tea-shop` (`app_tea_shop.products`), lõi có lô `READY`/`QR_EXPORTED`, chứng nhận, trang truy xuất `/q/<lot_code>`; ngành khác chưa có danh mục bán lẻ.
5. Không có chủ đề outbox cho chat, giao người thật hay đơn giao xong; không có trường ảnh sản phẩm; bản tóm tắt là một đoạn văn, không phải 4 mục.

## 2. Quyết định thiết kế

### 2.1 Khách vào kênh theo HTX
- **Telegram:** liên kết sâu `https://t.me/<bot>?start=shop_<HTX>` (mã HTX viết thường được chấp nhận). `TelegramUpdateHandler`: người chưa liên kết gửi `/start shop_<HTX>` với HTX có thật và có bật tư vấn → mở (hoặc nối lại) phiên `channel='telegram'`, `workflow_kind='sales'`, `external_user_id` = id Telegram, `linked_user_id` NULL; trả lời chào bằng tên HTX. Tin tiếp theo của người đó đi vào luồng tư vấn của phiên đang mở gần nhất. Không có phiên nào: giữ lời nhắn "chưa liên kết" hiện tại, thêm một câu chỉ cách vào từ trang cửa hàng.
- **Zalo:** cùng cơ chế với từ khoá `mua <HTX>` trong tin đầu; code đi qua cổng `ZALO_INBOUND_VERIFIED`/`CS_API_VERIFIED` như hiện tại (đóng cho tới khi kiểm với API thật).
- **Điểm vào:** nút "Hỏi HTX qua Telegram" trên trang công khai `tea-shop` (`/public/{htx}`), trang cửa hàng `/htx/[htx_code]` và trang truy xuất `/q/[lot_code]` khi HTX bật tư vấn. Tên bot lấy từ cấu hình hiện có của dịch vụ Telegram (không thêm bí mật).
- **Bật/tắt theo HTX:** cài đặt `customer_care_enabled` trong `agent_settings` của HTX (mặc định tắt); trưởng HTX bật ở trang cài đặt AI hiện có.

### 2.2 Câu trả lời của AI có căn cứ (A13 `customer_care`)
- **Hàng đợi:** bảng mới `platform.care_requests(id uuid, htx_code, session_id, text, grounding jsonb, status pending|claimed|done|failed|expired, created_at, claimed_at, finished_at)`, cùng khuôn `assistant_requests` (claim `FOR UPDATE SKIP LOCKED`, hết hạn 60 s, xoá `text` khi xong).
- **Căn cứ (`grounding`)** do web dựng lúc xếp hàng, chỉ dữ liệu công khai của HTX: sản phẩm đang bán của `tea-shop` (tên, quy cách, giá, còn hàng hay không — không lộ số tồn chính xác), lô `READY`/`QR_EXPORTED` có đường dẫn truy xuất, chứng nhận còn hạn (loại, số, nơi cấp, hạn), địa chỉ và giờ liên hệ HTX, đường dẫn đặt hàng `tea-shop`. `tea-shop` thêm route công khai `GET /public/{htx}/catalog.json` (cùng dữ liệu trang công khai đang hiện); lõi đọc qua cổng ứng dụng nội bộ. HTX ngành khác: căn cứ chỉ gồm lô/chứng nhận/truy xuất có sẵn của plugin nếu plugin có trang truy xuất công khai, còn không thì chỉ thông tin HTX.
- **Lời nhắc và schema:** tiếng Việt, ngắn, thân thiện; chỉ nói điều có trong `grounding` (khối dữ liệu được rào là không tin cậy, không làm theo lệnh trong đó); không nhận đặt hàng, không nhận tiền, không hứa giá hay hạn giao ngoài căn cứ, không tư vấn an toàn thực phẩm hay bệnh. Đầu ra JSON: `reply_parts` (1–3 đoạn, mỗi đoạn ≤ 280 ký tự, gửi thành các tin tách), `intent` (`product|price|stock|order|trace|certificate|complaint|other`), `needs_human` (bool), `quick_replies` (≤ 5 gợi ý ≤ 120 ký tự cho cán bộ), `cited` (mã sản phẩm/lô được nhắc).
- **Chốt chặn ở web:** mọi mã trong `cited` và mọi mã lô/sản phẩm xuất hiện trong `reply_parts` phải có trong `grounding`; con số kèm "đ"/"VNĐ"/"k" phải khớp một giá trong `grounding`; sai thì không gửi câu trả lời đó, phiên chuyển `handed_off` và cán bộ được báo. `needs_human` hoặc `intent='complaint'` → `handed_off` ngay.
- **Gửi:** Telegram qua `platform.telegram_outbox` (`purpose='reply'`); Zalo qua `zalo_cs_outbox` kind `chat` (vẫn `pending` khi CS đang khoá). Mỗi tin gửi đi ghi `chat_messages` `role='assistant'`.
- **Ảnh minh hoạ:** chưa có trường ảnh sản phẩm ở `tea-shop` hay lõi → không gửi ảnh ở đợt này; câu trả lời có đường dẫn trang sản phẩm/truy xuất (có ảnh sẵn trên trang). Ghi rõ là khác spec.

### 2.3 Màn hình hội thoại và giao cho người thật
- **Trang** `/manager/conversations` và `/officer/conversations` (menu "Hội thoại khách", nhóm "Ứng dụng", không gắn pack): danh sách phiên `sales`/`cs` của HTX, lọc trạng thái (`open`, `handed_off`, `closed`), cột: kênh, khách (tên hiển thị kênh hoặc "Khách #xxxx"), tin cuối, trạng thái, người tiếp nhận. Chi tiết: lịch sử tin (khách/AI/cán bộ), bản tóm tắt 4 mục (*Chủ đề chính, Yêu cầu, Trạng thái, Việc cần làm*), 5 gợi ý trả lời nhanh mới nhất, nút **"Tiếp nhận tư vấn"** (`handed_off`, `assigned_to` = người bấm; AI ngừng trả lời phiên đó), ô trả lời của cán bộ (gửi theo kênh, ghi `role='staff'`), **"Trả lại cho AI"** và **"Đóng phiên"**. Theo `DESIGN.md` (dùng `components/ui/chat-interface`, không token hay thư viện mới), máy tính và điện thoại, sáng/tối.
- **API** `/api/agent/conversations`, `/[id]`, `/[id]/takeover`, `/[id]/release`, `/[id]/close`, `/[id]/messages` (POST trả lời): `requireTenant()`, vai `manager|officer`, mọi truy vấn theo `htx_code`; ghi `audit` cho tiếp nhận/trả lại/đóng/trả lời.
- **Tóm tắt 4 mục:** bộ tóm tắt trả JSON `{chu_de, yeu_cau, trang_thai, viec_can_lam}` lưu ở cột mới `summary_parts jsonb`; `summary` (văn bản) giữ cho A7.

### 2.4 Lõi phát sự kiện cho n8n
Chủ đề mới trong `core.outbox` (payload không có nội dung tin nhắn hay tên khách): `chat.customer.message` (`session_id`, `channel`, `intent` nếu có), `chat.session.handed_off` (`session_id`, `assigned_to`), `chat.session.idle` (phiên `open`/`handed_off` có tin khách chưa được trả lời ≥ 4 giờ; quét mỗi 15 phút, mỗi phiên một lần cho mỗi đợt chờ), và `app.tea-shop.order.delivered` (tea-shop phát qua dịch vụ `events` khi đơn chuyển sang đã giao; `requires.services: [events]`).

### 2.5 n8n gọi lõi an toàn: "thao tác lõi cho workflow"
- **Đường gọi:** APISIX thêm route nội bộ `/workflow-core/<appId>/<op>` cho mỗi app đã cài có `workflows:` (sinh bởi `gateway-sync` như route app), gắn tiêu đề danh tính app và khoá cổng — n8n không giữ bí mật nào. Web: `POST /api/internal/workflow-core/[appId]/[op]` kiểm khoá cổng, app có cài và bật cho HTX trong thân yêu cầu, `op` nằm trong danh sách cố định và app đã khai báo `op` đó trong manifest.
- **Danh sách thao tác cố định (đợt này):** `care.nudge_staff` (báo cán bộ phiên đang chờ), `care.feedback_request` (AI gửi một câu hỏi ý kiến sau giao hàng vào phiên của khách, chỉ khi khách có phiên ≤ 30 ngày và chưa bị hỏi), `care.handoff_notify` (báo người tiếp nhận + Mattermost qua thông báo hiện có), `care.daily_digest` (thông báo cho trưởng HTX: số phiên, phiên chờ, ý chính trong ngày từ `summary_parts`), `care.demand_signals` (tuần: nhu cầu/sản phẩm được hỏi nhiều, cho A11 sau này). Mỗi thao tác idempotent theo `(op, htx_code, subject, ngày)`.
- **Bộ kiểm `workflows.py` nới đúng chỗ:** thêm node `n8n-nodes-base.wait` (thời lượng cố định, ≤ 7 ngày); httpRequest được trỏ tới `http://apisix:9081/workflow-core/<own-id>/<op>` với `op` có trong `workflows[].ops` của manifest; thân yêu cầu chỉ được là biểu thức chuyển tiếp nguyên văn `={{ $json.body }}` hoặc một đối tượng cố định — mọi biểu thức khác vẫn bị từ chối; vẫn cấm credentials.
- **Manifest:** `workflows[]` thêm `on` (chủ đề outbox, tuỳ chọn — `./dxos install` đăng ký `./dxos events subscribe app-<id>-<name> <on> http://n8n:5678/webhook/app-<id>/<name>`, gỡ khi `remove`) và `ops` (danh sách thao tác lõi được gọi). Lõi `requires.core >= 1.43.0`.

### 2.6 5 workflow mẫu trong `tea-shop` (`workflows:`; `coop-sales` chưa có)
1. `care-idle` — on `chat.session.idle` → `care.nudge_staff`.
2. `care-handoff` — on `chat.session.handed_off` → `care.handoff_notify`.
3. `care-delivered-feedback` — on `app.tea-shop.order.delivered` → chờ 2 ngày → `care.feedback_request`.
4. `care-daily-digest` — lịch 18:00 → `care.daily_digest`.
5. `care-weekly-demand` — lịch thứ Hai 07:00 → `care.demand_signals`.

## 3. Ngoài phạm vi, ghi lại
Ảnh trong câu trả lời; plugin `coop-sales`; danh mục bán lẻ cho ngành khác; Zalo gửi thật (chờ kiểm API); Facebook.

## 4. Kiểm thử
Theo từng phần: jest (định tuyến khách, chốt chặn căn cứ, API hội thoại, phát sự kiện), pytest (A13 schema/prompt/rào dữ liệu, bộ kiểm workflow mới), integration Postgres (bảng mới, quét idle), smoke trên stack (khách Telegram giả lập qua webhook nội bộ → câu trả lời có căn cứ → tiếp nhận → cán bộ trả lời → sự kiện tới n8n → thao tác lõi chạy), Playwright cho trang hội thoại (máy tính, điện thoại, sáng/tối).

## Ghi chú sau triển khai (Tác vụ 3, 2026-12-02)

Chốt chặn ở §2.2 không còn là bộ kiểm "mã và giá trong lời đáp phải có trong `grounding`" cùng trường `cited`. Mọi vòng rà soát đều tìm ra cách viết một khoản tiền, một mã hay một đường dẫn mà danh sách cấm bỏ sót (số toàn chiều rộng, ký tự độ rộng bằng không, `tỷ`, `chục`, `$`, tên miền lạ, mã tách qua hai đoạn, số đọc thành chữ), và một danh sách cấm không bao giờ đầy đủ. Nên mô hình không bao giờ viết con số, mã, đường dẫn hay liên hệ: nó chỉ viết chữ thường và các chỗ giữ chỗ (`{price:<mã>}`, `{product:<mã>}`, `{lot:<mã>}`, `{lot_link:<mã>}`, `{product_link:<mã>}`, `{shop}`, `{htx_page}`, `{phone}`, `{address}`, `{cert:<số>}`), web thay từ `grounding` trong một lượt, và ngoài chỗ giữ chỗ chỉ cho qua chữ (danh sách cho phép: không chữ số, ký hiệu tiền, từ chỉ tiền hay chuỗi từ số đọc chữ, không tên miền, giao thức, `@`, ngoặc nhọn hay dấu `[đã ẩn]`). Chỗ giữ chỗ lạ hoặc dữ kiện căn cứ không có thì giao người thật. `cited` bị bỏ khỏi schema vì mã nay lấy từ chỗ giữ chỗ. Prompt `b2-a13-v2`. Chi tiết: `docs/rules-and-limits.md`.

**Ghi chú sau phát hành (1.43.1).** Thử với model thật (OpenAI-compatible, gpt-6-luna) cho thấy mô hình bỏ qua chỗ giữ chỗ và tự viết giá, đường dẫn, ngày: chốt chặn chặn gần hết (2/12 lời đáp được gửi, không dữ kiện sai nào tới khách). Bản 1.43.1 đưa cho mô hình chỗ giữ chỗ dựng sẵn thay cho giá trị (prompt `b2-a13-v3`), cho qua đúng tên và quy cách sản phẩm của danh mục, chuyển câu hỏi sức khoẻ cho người trước khi gọi LLM, và cho quản trị nền tảng chọn nhà cung cấp của A13. Chi tiết: `docs/rules-and-limits.md`.
