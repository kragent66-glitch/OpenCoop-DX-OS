<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# OpenCoop DX-OS v2.5: Mở rộng Xưởng AI Agentic & Quy trình Chăm sóc Đa phiên — Thiết kế

- **Trạng thái:** Đang triển khai Đợt 1 (2026-12-01). Chủ dự án đã duyệt Phương án 1, lộ trình 4 đợt (`Đợt 1 → Đợt 4`) và chuyển nhà cung cấp LLM chính sang cổng tương thích Anthropic.
- **Kế thừa:** [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md), [product-roadmap-v2.md](../product-roadmap-v2.md), [2026-12-01-v2-phase3-agentic-workshop-design.md](./2026-12-01-v2-phase3-agentic-workshop-design.md).

## 1. Mục đích và Kiến trúc Tổng thể (Phương án 1)

Biến Xưởng AI Agentic thành hệ thống hỗ trợ tự nhiên hai chiều cho cả **xã viên sản xuất** lẫn **khách mua hàng**, giữ ranh giới bảo mật của lõi:

1. **Lõi Xưởng AI (`dxos-agent` + `apps/web`) giữ Phiên hội thoại, Tóm tắt & Kênh:**
   - Quản lý phiên tập trung tại `platform.chat_sessions` và `platform.chat_messages`, kèm cơ chế nén hội thoại cuốn chiếu (`rolling_summary` mỗi 8 lượt mới) và bản tóm tắt 4 mục (*Chủ đề chính, Yêu cầu, Trạng thái, Việc cần làm*).
   - Cổng giao tiếp chuẩn hóa bật sẵn `Telegram` và `Zalo`, chừa sẵn khe `facebook` trong schema để gắn adapter Page ở đợt sau.
   - Người dùng đã liên kết mã thành viên HTX đi vào luồng `member_intake` (nhập liệu nội bộ); người chưa liên kết trên kênh bán hàng đi vào luồng `customer_care`.
2. **`n8n` điều phối Nhịp Chăm sóc & Thời gian:**
   - Nhận sự kiện từ `core.outbox` (`chat.customer.message`, `order.delivered`, `session.idle_4h`...), chờ thời gian, gọi API nội bộ của `dxos-agent` để sinh câu trả lời ngắn tách đoạn / báo cáo tóm tắt mà không lộ API key ra ngoài file JSON.
3. **Plugin ngành & Plugin bán hàng cắm Tri thức & Workflow (`app.yaml` → `workflows:`):**
   - Cung cấp tồn kho lô thật, bảng giá, chứng nhận VietGAP/OCOP và link QR truy xuất công khai; gói sẵn 5 mẫu workflow `n8n`.

## 2. Chia 4 Đợt Triển khai

### Đợt 1 — Nhà cung cấp Chính, Phiên Hội thoại & Nhập liệu Tự nhiên Nhiều lượt
- **Nhà cung cấp tương thích Anthropic (cổng bất kỳ):**
  - Đọc `ANTHROPIC_BASE_URL` (ưu tiên trước `ANTHROPIC_API_BASE`), chuẩn hóa loại bỏ `/v1` thừa ở cuối trước khi ghép `/v1/messages`, luôn gửi `"stream": false` và header `User-Agent`, giữ tương thích cả Anthropic chuẩn lẫn cổng proxy.
  - Khi `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_BASE` trỏ về host khác `api.anthropic.com` và chưa đặt `DXOS_ANTHROPIC_MODEL`, agent ghi một lỗi rõ ràng và không dùng nhà cung cấp đó (không đoán model); trên `api.anthropic.com` model mặc định là `claude-haiku-5-5`.
  - Hỗ trợ `DXOS_AGENT_PROVIDER=anthropic|openai|ollama` làm nhà cung cấp mặc định trên cả `apps/web` và `dxos-agent` khi có API key hợp lệ; khi `monthly_limit_usd` là `null` (không đặt trần ngân sách tháng), `choose_providers` không khóa nhầm external provider.
  - Khoá thật chỉ nằm trong `docker/.env.local` (bị Git bỏ qua); tuyệt đối không đưa secret vào mã nguồn hay tài liệu.
- **Bảng phiên hội thoại & Tóm tắt cuốn chiếu:**
  - `platform.chat_sessions` (`htx_code`, `channel IN ('telegram','zalo','web')` — chừa mở rộng kênh `'facebook'` ở đợt adapter Page sau, `external_user_id`, `linked_user_id`, `workflow_kind IN ('intake','sales','cs','general')`, `status IN ('open','handed_off','closed')`, `active_flow`, `active_step`, `collected_slots`, `summary`, `summarized_turn`, `turn_count`, `last_message_at`) và `platform.chat_messages` (`session_id`, `htx_code`, `turn_index`, `role IN ('user','assistant','staff')`, `content`, `intent`).
  - Route nội bộ `GET/POST /api/internal/agent/sessions/summaries` cho `dxos_agent/agents/session_summarizer.py` nhận tối đa 5 phiên mở có `(turn_count - summarized_turn) >= 8` lượt mới để cập nhật `summary` (tóm tắt cuốn chiếu 4 ý tiếng Việt) và `summarized_turn`.
- **Nhập liệu Tự nhiên Nhiều lượt (`Conversational Intake v2`):**
  - Mở rộng `platform.assistant_requests` với `session_id`, `session_context`; mở rộng `ASSISTANT_SCHEMA` thêm các khóa tùy chọn `reply_vi` và `reset`.
  - Giữ nguyên tốc độ xử lý tức thì cho lệnh `/...`, nút bấm, số đơn thuần, chỉ số lựa chọn và `Gửi`/`Huỷ`. Khi thành viên có luồng plugin đang mở nhưng nhắn câu tự nhiên (kèm đơn vị như `"12 ký"`, đổi ý `"à nhầm đổi sang ao A2"`, hoặc huỷ bằng lời `"thôi huỷ"`), `ChatEngine` (Telegram) và `ZaloIntakeEngine` (Zalo) gửi kèm ngữ cảnh phiên lên A7 để gộp vào nháp hiện tại, vẫn ép kiểm `guardrails.bounds` (hiển thị `reasonVi` khi vượt ngưỡng) và giữ thẻ xác nhận trước khi tạo đề xuất.

### Đợt 2 — Workflow AI Tư vấn Bán hàng & CSKH Đa phiên (`n8n` + Plugin + Handoff)
- Bổ sung API nội bộ `customer_care` đọc sản phẩm/tồn kho lô/chứng nhận/QR thật từ Plugin bán hàng; trả về đoạn chat ngắn + ảnh minh hoạ và 5 gợi ý trả lời nhanh cho cán bộ.
- Màn hình `/manager/conversations` & `/officer/conversations`: xem danh sách phiên khách, tóm tắt 4 mục, và nút **"Tiếp nhận tư vấn"** (`handed_off`) để người thật tiếp quản thay AI.
- Đóng gói 5 workflow `n8n` mẫu qua `workflows:` trong `app.yaml` (`tea-shop` / `coop-sales`).

### Đợt 3 — Đề xuất AI cho `coop-finance` & `coop-ledger` (`money: true` + `accountant`)
- Mở rộng Policy Layer cho phép vai `accountant` cùng `manager` trong quy trình duyệt hành động `money: true`, giữ bất biến: mọi hành động tiền luôn duyệt đơn chiếc (`HITL`), không tự chạy, không gộp lô, không tự tạo–tự duyệt.
- Nối sự kiện phiếu cân / lô thu / tạm ứng điện từ `core.outbox` vào `coop-finance` (`notify_loan_risk`) và `coop-ledger` (`draft_season_settlement`).
- **Ghi chú sau triển khai (1.44.0):** nối `intake.confirmed`, `intake.voided`, `lighting.advanced` của `dragon-fruit` và sự kiện giải ngân, trả nợ của `coop-finance` vào `coop-ledger` qua một khuôn nhận sự kiện tổng quát (`events.receive`, `reads`); `export_lots` không mang tiền (tránh tính trùng doanh thu của hộ). Chi tiết: `docs/specs/2026-12-02-v2-5-batch3-money-design.md`.

### Đợt 4 — Mở khóa Chính thức 3 Tác tử Nâng cao (`DXOS_LABS` → Core)
- `staff-tasks` (A8): mở rộng đa ngành và tạo việc cho cán bộ từ phiên `handed_off` / khiếu nại khách hàng.
- `strategy` (A11): chuẩn hóa đa ngành và đọc tín hiệu nhu cầu từ các bản tóm tắt phiên chat.
- `app-builder` (A12): sinh khung mini-app chuẩn `dxos-sdk` (`v1.40.0`) và chạy qua `dxos validate` + `dxos reuse` trước khi trình Giám đốc duyệt.
- **Ghi chú sau triển khai (1.45.0):** Đợt 4 mở băng A8, A11 và A12 khỏi `DXOS_LABS`, chạy cho mọi HTX: "Việc của tôi" cho cán bộ (bảng `platform.staff_tasks`, `handoff_reason`), chỉ tiêu động do plugin khai (`strategy:`) kèm tín hiệu nhu cầu từ chat, và xưởng app dựng từ khung `dxos init` qua cổng `reuse`. MCP và tự chạy cho tiền vẫn đóng băng. Chi tiết: `docs/specs/2026-12-02-v2-5-batch4-graduate-design.md`.
