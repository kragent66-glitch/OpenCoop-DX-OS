<!--
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 OpenTea Developers
-->
# v2.5 Đợt 4 — Mở băng A8, A11, A12: việc của cán bộ, chiến lược đa ngành, xưởng app chuẩn SDK

- **Trạng thái:** Đã duyệt hướng (chủ dự án chốt (a), (1a), (2a) và 5 lưu ý ngày 2026-12-02). Đã phát hành trong 1.45.0.
- **Spec cha:** [2026-12-01-v2-5-agentic-workshop-design.md](./2026-12-01-v2-5-agentic-workshop-design.md) §Đợt 4.
- **Kế thừa:** [ADR 0005](../adr/0005-multi-tenant-tea-value-chain-dxos.md) (đóng băng), [ADR 0006](../adr/0006-opencoop-multi-coop-agentic-dxos.md), Đợt 2 ([care](./2026-12-02-v2-5-batch2-care-design.md)), Đợt 3 ([money](./2026-12-02-v2-5-batch3-money-design.md): `reads`, đường app-actor).

## 1. Mục đích

Ba tác tử A8 (giao việc), A11 (chiến lược mùa vụ) và A12 (xưởng mini-app) bị đóng băng sau đợt rà soát 2026-11-28. Lý do là chúng chỉ phục vụ HTX chè và đi kèm các app nhân viên Windows/Android mà HTX thật chưa dùng. Đợt 4 đưa cả ba ra khỏi `DXOS_LABS` để chạy cho mọi HTX:

1. **A8** tạo việc cho cán bộ từ những cuộc chat đã chuyển cho người thật, ưu tiên khiếu nại. Việc hiện ở mục **"Việc của tôi"** trên web, cạnh màn Hội thoại.
2. **A11** lập kế hoạch quý theo chỉ tiêu mà plugin của từng ngành tự khai, cộng với tín hiệu nhu cầu lấy từ các cuộc chat với khách.
3. **A12** dựng app từ khung `dxos init` (Python). App phải qua `dxos validate` và `dxos reuse` trước khi giám đốc duyệt.

Người dùng là cán bộ và giám đốc HTX ở mọi ngành. Đợt này thành công khi:
- một HTX tôm hoặc lúa không có gói `tea-core` vẫn có việc từ chat và có kế hoạch quý với chỉ tiêu của ngành mình;
- giám đốc xin được một app và cài sau khi duyệt;
- chạy `DXOS_LABS` rỗng mà không mất chức năng nào ở trên.

## 2. Bất biến (không đổi trong đợt này)

- **MCP Bridge** (`/api/mcp/tools*`) vẫn đóng băng sau `DXOS_LABS`, và `smoke-nolabs.sh` vẫn yêu cầu nó trả 404.
- **Tự chạy (autopilot)** không bao giờ được duyệt hành động `money: true`. Nhịp autopilot trong agent vẫn sau `DXOS_LABS` như hôm nay.
- **Hai app nhân viên** (`staff-desktop`, `staff-mobile`) vẫn đóng băng trong lộ trình. Hợp đồng đồng bộ của chúng giữ nguyên từng byte:
  - `GET /api/internal/staff/tasks`;
  - `POST /api/internal/staff/tasks/{proposal_id}/ack`;
  - `PUT /api/internal/staff/roster`;
  - `POST .../attendance`.
  Vì vậy `smoke-staff.sh` phải chạy được mà không sửa phần kiểm tra app nhân viên.
- **Lõi không biết thêm ngành nào.** Kiến thức chè đang có (sản lượng lá, thửa, bệnh, tea-shop) được rào sau gói `tea-core`. Các ngành khác đi qua manifest của plugin.
- **App `generated: true` chỉ viết bằng Python.** Image kiểm tra của builder vẫn là `python:3.12.15-slim-bookworm`, cài gói offline từ `/wheels` và cấm `package.json`. Không mở Node hay Go.
- **Mọi đề xuất vẫn do người duyệt** như hôm nay. `staff.task.create` giữ `risk: medium` và `approverRoles: ['manager']`. `strategy.adopt` giữ nguyên.

## 3. Quyết định của chủ dự án (2026-12-02)

| # | Quyết định |
|---|---|
| (a) | Mục "Việc của tôi" trên web cho `officer` và `manager`, cạnh màn Hội thoại. App nhân viên vẫn đóng băng. Ghi chú mở băng chính thức A8/A11/A12 vào ADR 0005, ADR 0006 và lộ trình. MCP và autopilot cho tiền vẫn đóng băng. |
| (1a) | Bảng riêng `platform.staff_tasks` với vòng đời `open → in_progress → done`. Mỗi việc gắn nguồn (phiên chat, khiếu nại, đề xuất) và tự đóng khi phiên chat nguồn đóng. |
| (2a) | Plugin ngành tự khai mục `strategy:` trong `app.yaml`, kèm một đường đọc số liệu theo quý. Lõi chỉ giữ chỉ tiêu chung: nhật ký đúng hạn, tín hiệu nhu cầu từ chat, và doanh thu hoặc sổ cái nếu plugin tương ứng được bật. |
| L1 | Lưu `handoff_reason` trên phiên chat lúc chuyển người. A8 ưu tiên khiếu nại và các phiên đã chuyển mà chưa ai xử lý. `complaint` đã có trong `INTENTS` của A13, nên không thêm vào prompt. |
| L2 | A12 tạo khung bằng `dxos init` Python thay cho việc chép `/opt/hello`, và thêm cổng `reuse` vào `gates.py`. Bỏ chữ "chè" trong prompt của `app_builder.py` và `strategy.py`. |
| L3 | Người nhận việc là tài khoản web officer/manager đang hoạt động, hợp với các dòng `active` trong `platform.staff_roster`. Phiên đã có `assigned_to` thì gợi ý giao cho chính người đó. Hợp đồng GET tasks và ack đọc/ghi trên `platform.staff_tasks`, vẫn chuyển đề xuất sang `executed` và ghi audit như cũ. |
| L4 | `GoalKey` thôi là bốn khoá cứng mà nhận danh sách động từ manifest. Giữ tương thích với A10 (`ImprovementInputsUseCase`) và A9. Tín hiệu nhu cầu dùng lại `intent`, `productName` trong `chat_messages` và `summary_parts` trong `chat_sessions`. |
| L5 | Gỡ `labsOnly` khỏi các route web và nội bộ của A8, A11, A12. Sửa `smoke-nolabs.sh` và các test "labs-frozen": `/api/agent/app-requests` phải mở khi `DXOS_LABS` rỗng, còn `/api/mcp/tools` vẫn 404. |

## 4. Gỡ cổng `DXOS_LABS`

**Web:** gỡ `labsOnly` và `labsNotFound` ở:
- `/api/internal/staff/{tasks, tasks/[proposal_id]/ack, roster, attendance}`;
- `/api/internal/agent/strategy/{inputs, plans}`;
- `/api/internal/agent/app-builder/requests*`;
- `/api/agent/app-requests*` (root, answer, cancel, files);
- các trang `/manager/ai/apps` và `/manager/ai/apps/[id]`;
- tab "Xưởng mini-app" của `ProposalInbox`;
- các nút cho app `generated` trong cửa hàng app.

Giữ `labsOnly` ở `/api/mcp/tools*` và `/api/lots`. `lib/labs.ts` ở lại vì MCP còn dùng.

**Agent:** `_run_m4_agents` không còn hỏi `labs_enabled()` trước khi chạy A8, A11, A12.
- A8 thêm một nhịp chăm sóc mỗi 15 phút (§5.4). Nhịp hằng ngày 05:50 giữ nguyên.
- A11 chạy cho mọi HTX. HTX không có chỉ tiêu nào thì A11 không lập kế hoạch và ghi lý do vào `agent_runs`.
- A12 chạy cho mọi HTX, nhưng vẫn cần có khoá nhà cung cấp viết code. Không có khoá thì vẫn rơi về "sổ tự tạo" như hôm nay.

**Tài liệu:**
- ADR 0005 và ADR 0006: thêm mục "Ghi chú sau 1.45.0" ghi rõ A8/A11/A12 đã mở và vì sao (chạy được cho mọi ngành, không cần app nhân viên).
- Dòng "ĐÓNG BĂNG" ở `docs/product-roadmap.md` §4: bỏ A11 và A12, giữ MCP, app nhân viên, hub-mobile và autopilot cho tiền.
- `docs/rules-and-limits.md`: các ghi chú "Đóng băng (ADR 0005)" cho A8/A11/A12.
- `docs/deviation-register.md` DEV-016: thêm ghi chú phiên bản.

## 5. A8 — Việc của cán bộ

### 5.1 Bảng `platform.staff_tasks`

Bảng nằm trong `platform/postgres/init/08-agent.sql` cho database mới, kèm một migration Prisma có rào bảo vệ cho database cũ (cùng khuôn với `20261127170000_staff_sync`).

```
id               uuid PK default gen_random_uuid()
htx_code         text NOT NULL
title_vi         text NOT NULL (1..120)
note_vi          text NULL (..500)
due_date         date NOT NULL
assignee_kind    text NOT NULL CHECK IN ('user','roster')
assignee_ref     text NOT NULL            -- user: Keycloak user id; roster: staff_ref
assignee_name    text NOT NULL            -- tên hiển thị lúc giao
status           text NOT NULL DEFAULT 'open' CHECK IN ('open','in_progress','done')
source_kind      text NOT NULL            -- 'care.complaint' | 'care.handoff' | kind của đề xuất nguồn (harvest.approve, ...)
source_session_id uuid NULL               -- phiên chat nguồn
source_proposal_id uuid NULL              -- đề xuất nguồn (harvest.approve, ...)
proposal_id      uuid NOT NULL UNIQUE      -- đề xuất staff.task.create sinh ra việc này
external_ref     text NULL                -- id việc trong app nhân viên sau ack
closed_reason    text NULL CHECK IN ('done','source_closed','handed_to_staff_app')  -- chỉ khi status='done'
created_at, started_at, done_at, updated_at timestamptz
INDEX (htx_code, status, assignee_kind, assignee_ref)
INDEX (source_session_id) WHERE status <> 'done'
```

Bảng gắn trigger audit `audit.capture_row()` như `staff_roster`.

**Quy tắc chuyển trạng thái** (SQL kiểm, sai thì trả 409):
- `open → in_progress` khi người nhận bấm "Bắt đầu", hoặc khi app nhân viên ack việc giao cho dòng roster.
- `open|in_progress → done` khi người nhận hoặc giám đốc bấm "Xong" (`closed_reason='done'`), hoặc khi phiên chat nguồn đóng (`closed_reason='source_closed'`).
- Không có đường đi ngược. Giám đốc có thể giao lại việc chưa xong cho người khác. Mỗi thao tác ghi một sự kiện audit `staff.task.<started|done|reassigned>`.

### 5.2 Lý do chuyển người: `chat_sessions.handoff_reason`

Thêm cột `handoff_reason text NULL CHECK IN ('complaint','health','needs_human','timeout','guard_refused','send_failed','staff_takeover')`. Cột được ghi cùng câu `UPDATE` với `status='handed_off'` và bị xoá về NULL khi `release()`.

Ở `CareService`, mỗi nhánh truyền lý do của mình:

| Nhánh | Lý do |
|---|---|
| Câu hỏi sức khoẻ (`isHealthQuestion`) | `health` |
| `result.intent === 'complaint'` | `complaint` |
| `result.needs_human` | `needs_human` |
| Kết quả không đọc được, hoặc bộ chặn từ chối câu trả lời | `guard_refused` |
| Gửi trả lời lỗi | `send_failed` |
| Yêu cầu hết hạn (`expire`) | `timeout` |
| Cán bộ bấm "Tiếp nhận tư vấn" | `staff_takeover` |

Khi lý do là khiếu nại thì cả kết quả có `needs_human` lẫn `intent === 'complaint'` đều ghi `complaint`. Phần ghi chú chuyển người gửi cho khách mang `intent: 'complaint'` khi lý do là `complaint`, các lý do khác vẫn mang `'other'`. Nhờ vậy `care.demand_signals` và A11 đếm được khiếu nại.

`handOffAutomatically(htxCode, sessionId, reason)` và `takeOver` nhận thêm lý do. Sự kiện `chat.session.handed_off` mang thêm `reason`, không thêm dữ liệu cá nhân.

### 5.3 Đầu vào của A8

`GET /api/internal/agent/staff/inputs` giữ các khoá cũ (`proposals`, `roster`, `attendance`) và thêm:

```jsonc
"care": [   // tối đa 20, khiếu nại trước, rồi theo handed_off_at tăng dần
  { "session_id": "uuid", "reason": "complaint", "channel": "zalo",
    "assigned_to": "kc-user-id|null", "handed_off_at": "ISO",
    "staff_replied": false,               // có lượt 'staff' sau handed_off_at chưa
    "topic_vi": "≤80 ký tự, mục 'Chủ đề chính' của summary_parts, hoặc ''" }
],
"assignees": [   // hợp nhất, người đang hoạt động
  { "kind": "user", "ref": "kc-id", "name": "...", "role": "officer|manager", "open_tasks": 2 },
  { "kind": "roster", "ref": "s-01", "name": "...", "department": "Kỹ thuật", "open_tasks": 0 }
]
```

Một phiên chỉ vào `care` khi đủ cả bốn điều kiện:
- `status='handed_off'`;
- `workflow_kind IN ('sales','cs')`;
- chưa có việc nào chưa xong với `source_session_id` này;
- chưa có đề xuất `staff.task.create` nào đang mở cho phiên này. Đề xuất đang mở là `proposed`, hoặc `approved` mà chưa chạy.

`assignees` gồm:
- người dùng web có vai `officer` hoặc `manager` của HTX, lấy qua `listUsersByRole` (Keycloak, có bộ nhớ đệm 5 phút);
- các dòng `staff_roster.active`.

`open_tasks` đếm từ `platform.staff_tasks`. Lỗi khi gọi Keycloak không làm hỏng cả route: phần `user` khi đó rỗng và có một cảnh báo trong log.

Bỏ `roster` khỏi đầu vào của A8 là thay đổi phá hợp đồng, nên giữ khoá `roster` cho tương thích. A8 mới đọc `assignees`.

### 5.4 Quy tắc của A8 (không gọi LLM)

**Nhịp chăm sóc mỗi 15 phút**, cùng nhịp với quét phiên rảnh. Với mỗi mục trong `care`:
- `reason='complaint'`: đề xuất ngay. Tiêu đề "Xử lý khiếu nại của khách (Zalo)", hạn hôm nay.
- Lý do khác, `staff_replied=false` và đã chuyển người từ 30 phút trở lên: đề xuất "Trả lời khách đang chờ (Telegram)", hạn hôm nay.
- Phiên đã có `staff_replied=true` thì bỏ qua, vì đã có người xử lý.

Ghi chú `note_vi` là `topic_vi` nếu có. Không chép lời khách vào đó.

**Người nhận** được chọn theo thứ tự:
1. `assigned_to` của phiên, nếu người đó có trong `assignees`.
2. Nếu không, người dùng `officer` có ít việc mở nhất.
3. Nếu không có officer, người dùng `manager` có ít việc mở nhất.
4. Nếu không có cả hai, dòng roster có ít việc mở nhất.

Không có ai thì bỏ qua phiên và ghi vào run. `assignee_ref` có dạng `user:<id>` hoặc là `staff_ref` trần (giữ như cũ, smoke kiểm `like 'smoke-s%'`).

**Nhịp hằng ngày 05:50** giữ nguyên ba nguồn của chè (`harvest.approve`, `disease.inspection`, `notification.households`). Các nguồn này chỉ xuất hiện ở HTX có gói `tea-core`, vì đề xuất nguồn là hành động của chè. Tiêu đề cũ giữ nguyên, nên `smoke-staff.sh:130-131` không đổi. Người nhận chọn từ `assignees`: bước kiểm tra bệnh vẫn ưu tiên phòng "Kỹ thuật" như trước, rồi đến dòng roster, rồi người dùng web.

**Giới hạn:** tối đa 10 đề xuất mỗi nhịp mỗi HTX (`MAX_TASKS`). Đề xuất `staff.task.create` được gộp trùng theo `subjects`:
- `session:<id>` cho nguồn chat;
- `proposal_id` cho nguồn đề xuất.

`repeatAfterHours: 24`.

### 5.5 Hành động `staff.task.create`

**Payload:**
- `source` thành `{ kind, proposal_id?, session_id? }`, chỉ được có đúng một trong hai id.
- `kind` nhận các kind cũ cộng thêm `care.complaint` và `care.handoff`.
- `assignee_ref` nhận dạng `user:<id>` hoặc `staff_ref`.
- `assignee_name` (1..80) được thêm vào để hiện trên web. Trường này tuỳ chọn khi đọc payload cũ.
- `editableFields` giữ nguyên.

`execute` chạy trong một transaction:
1. Kiểm người nhận:
   - `user:` phải là officer/manager đang hoạt động của HTX;
   - roster phải còn `active`;
   - sai thì giữ thông báo lỗi cũ, kèm biến thể cho người dùng web.
2. Phiên nguồn (nếu có) phải còn `handed_off`. Phiên đã đóng thì trả lỗi "Phiên khách đã đóng, không cần giao việc nữa."
3. Chèn một dòng vào `staff_tasks` với `status='open'`.
4. Người nhận kiểu `roster` trả `{ state: WAITING_FOR_STAFF_APP }` như hôm nay. Đề xuất ở `sent_to_staff_app` cho tới khi app nhân viên ack.
5. Người nhận kiểu `user` trả kết quả thường, đề xuất thành `executed`. Người nhận được báo trong app và qua Telegram nếu đã liên kết: "Anh/chị có việc mới: <tiêu đề>".

### 5.6 Hợp đồng app nhân viên (giữ nguyên)

- `pendingTasks` đọc `staff_tasks` với `assignee_kind='roster' AND status='open' AND external_ref IS NULL`, join đề xuất để lấy `payload`, `decided_by_name` và `decided_at`. JSON trả về giữ đúng các khoá cũ (`proposal_id`, ...). Điều kiện "đề xuất chưa hết hạn" của hôm nay chuyển thành: đề xuất ở `sent_to_staff_app` và chưa hết hạn, để hành vi hết hạn không đổi.
- `acknowledge` giữ nguyên các bước cũ (đề xuất sang `executed`, `external_ref`, `audit.record_event('agent.proposal.executed')`). Trong cùng transaction, việc chuyển sang `in_progress` và nhận `external_ref`.

### 5.7 Tự đóng việc khi phiên đóng

`closeCareSession` và `closeStaleHandedOff` đóng các việc chưa xong có `source_session_id` trùng, ngay trong cùng câu lệnh hoặc transaction: `status='done'`, `closed_reason='source_closed'`, `done_at=now()`. Đề xuất `staff.task.create` còn `proposed` của phiên đó sẽ thành `stale` nhờ `isStale`: phiên không còn `handed_off`.

### 5.8 Trang "Việc của tôi"

**Đường dẫn:** `/officer/tasks` và `/manager/tasks`. Mục menu "Việc của tôi" nằm ngay sau "Hội thoại khách" ở cả hai vai. Thẻ đếm hiện số việc `open` của chính người xem.

**API:**
- `GET /api/staff-tasks?scope=mine|all&status=open,in_progress|done`. `all` chỉ dành cho manager, tối đa 200 dòng.
- `POST /api/staff-tasks/{id}/start`.
- `POST /api/staff-tasks/{id}/done`.
- `POST /api/staff-tasks/{id}/reassign {assignee_ref}`, chỉ manager. Người nhận mới phải có trong danh sách người nhận hợp lệ.

Mọi API lọc theo `htx_code` của token. Officer chỉ thao tác trên việc của mình (403 với việc của người khác). Việc giao cho dòng roster thì chỉ manager đánh dấu xong.

**Giao diện:** danh sách theo hạn. Mỗi dòng có tiêu đề, nguồn (nhãn "Khiếu nại", "Khách chờ", "Thu hoạch"...), hạn, trạng thái, và liên kết tới hội thoại nguồn (`/<vai>/conversations/<session_id>`) nếu có. Các nút "Bắt đầu" và "Xong", manager có thêm "Giao lại". Trang có:
- các trạng thái rỗng, đang tải và lỗi;
- giao diện sáng và tối;
- không cuộn ngang ở 360 px.

Giao diện theo DESIGN.md và dùng các thành phần đang có ở màn Hội thoại.

## 6. A11 — Chiến lược theo chỉ tiêu do plugin khai

### 6.1 Ba nguồn chỉ tiêu

| Nguồn | Khoá | Khi nào có |
|---|---|---|
| Lõi chung | `journal_on_time_rate` | Luôn có. Giá trị là null khi HTX không có nhật ký. |
| Gói `tea-core` (dựng sẵn trong lõi) | `yield_kg`, `diseased_parcel_rate`, `shop_revenue_vnd` | Chỉ khi HTX bật `tea-core`. Giữ nguyên khoá và định nghĩa, nên kế hoạch đã duyệt và A9/A10 không đổi. |
| Plugin khai `strategy:` | `<app_id>.<key>`, ví dụ `shrimp-farm.harvest_kg` | Khi plugin được bật cho HTX. |

Khoá của plugin luôn có tiền tố `<app_id>.` nên không bao giờ trùng khoá của lõi hay của plugin khác.

`GoalKey` thành `string` khớp `^[a-z_]{2,40}$|^[a-z0-9-]{2,40}\.[a-z0-9_]{2,40}$`. `GOAL_DEFS` thành một hàm `goalDefs(htxCode)` trả định nghĩa (`labelVi`, `unitVi`, `direction`, `cumulative`) của các chỉ tiêu đang có. `CUMULATIVE` lấy từ định nghĩa. `CAMPAIGN_GOAL_OF_SEASON_GOAL` giữ ba khoá của chè, plugin không có chỉ tiêu chiến dịch. `Figures` thành `Record<string, number | null>`.

Kế hoạch đã lưu mang sẵn `label_vi`, `unit_vi` và `direction` của từng mục tiêu, nên khi plugin bị tắt thì kế hoạch cũ vẫn đọc được. Lúc đó con số hiện tại là null.

### 6.2 Mục `strategy:` trong `app.yaml` (lõi ≥ 1.45.0)

```yaml
reads:
  provide:
    - { name: quarter-figures, path: /internal/reads/quarter-figures }
strategy:
  figures_read: quarter-figures        # tên một mục trong reads.provide của chính app
  goals:                               # 1–4 mục
    - { key: harvest_kg, label_vi: Sản lượng tôm thu hoạch, unit_vi: kg, direction: up, cumulative: true }
```

**Kiểm tra** (cả trong `manifest.schema.json` lẫn `dxos validate`):
- `key` khớp `^[a-z][a-z0-9_]{1,39}$` và không trùng trong app;
- `label_vi` dài 1..40 ký tự, `unit_vi` dài 1..12;
- `direction` là `up` hoặc `down`, `cumulative` là boolean;
- `figures_read` phải là một mục có trong `reads.provide` của chính app;
- `requires.core` phải từ `>=1.45.0`;
- app `generated: true` không được khai mục này.

Bản sao `sdk_data` được đồng bộ qua `make sdk-sync`.

**Đường đọc:** lõi gọi `GET <path>?season=YYYY-Qn` của plugin bằng chính hàm `read` mà relay của Đợt 3 dùng: token `dxos-apps-actor`, header `X-Dxos-Htx`, chờ tối đa 5 giây, đọc tối đa 64 KB. Plugin trả `{"figures": {"harvest_kg": 1234.5}}`:
- khoá lạ bị bỏ;
- giá trị phải là số hữu hạn hoặc null;
- plugin lỗi, quá giờ hoặc trả sai khuôn thì mọi chỉ tiêu của plugin đó là null, và inputs có thêm cảnh báo `"<app_id>: không đọc được số liệu"`. A11 vẫn lập kế hoạch với các chỉ tiêu còn lại.

**Năm plugin khai `strategy:` trong đợt này**, mỗi plugin lên một bản minor:

| Plugin | Chỉ tiêu | Nguồn số liệu |
|---|---|---|
| `shrimp-farm` | `harvest_kg` (up, cộng dồn) | Thu hoạch trong quý |
| `dragon-fruit` | `intake_kg` (up, cộng dồn) | Phiếu cân đã xác nhận trong quý |
| `lychee-orchard` | `harvest_kg` (up, cộng dồn) | Lô thu hoạch trong quý |
| `rice-coop` | `harvest_kg` (up, cộng dồn) | Lô thu hoạch trong quý |
| `coop-ledger` | `member_purchases_vnd` (up, cộng dồn) | Tổng các bút toán thu mua nội bộ đã xác nhận trong quý, đã trừ bút toán đảo |

Đây là chỉ tiêu "doanh thu/sổ cái nếu bật" của quyết định (2a).

### 6.3 Tín hiệu nhu cầu từ chat

`StrategyInputsUseCase` thêm khoá `demand` cho quý đang lập. Dữ liệu chỉ lấy từ các phiên `sales` và `cs` của HTX:

```jsonc
"demand": {
  "sessions": 37, "complaints": 3,
  "top_products": [{ "name": "Chè Shan tuyết 200g", "count": 9 }],   // ≤5, từ intent.productName các lượt assistant
  "top_intents":  [{ "intent": "price", "count": 14 }],              // ≤5
  "requests_vi":  ["Hỏi giá sỉ cho quán", "..."]                     // ≤12, mục 'Yêu cầu' của summary_parts, mỗi dòng ≤120 ký tự
}
```

- `complaints` đếm các phiên có `handoff_reason='complaint'`.
- `requests_vi` được làm sạch trước khi gửi đi: dãy từ 6 chữ số trở lên thành `***`, địa chỉ email thành `***`, và không bao giờ kèm tên khách hay mã kênh.
- Phần đếm dùng chung hàm với `care.demand_signals`. Truy vấn của `PostgresWorkflowCoreStore` được tách ra thành hàm nhận khoảng thời gian, để không có hai cách đếm.

Prompt của A11:
- bỏ chữ "chè", thay bằng "HTX" và danh sách ngành suy ra từ chỉ tiêu;
- thêm mục "Nhu cầu khách" kèm `demand`;
- chỉ tiêu (baseline, target) vẫn do luật tính như hôm nay;
- LLM chỉ viết ưu tiên và sáng kiến;
- `PROMPT_VERSION` lên `b4-a11-v1`.

`demand.sessions = 0` thì không có mục "Nhu cầu khách".

### 6.4 Tương thích A9 và A10

- `ImprovementInputsUseCase` và `seasonProgress` nhận `Figures` động.
- Mục tiêu nào không có số hiện tại thì `current=null`, như hôm nay.
- A9 vẫn chỉ ánh xạ ba khoá của chè.

## 7. A12 — Xưởng app chuẩn `dxos-sdk`

- **Khung app:** `entrypoint.scaffold` gọi `dxos_cli.scaffold.init(app_id, 'python', work, name, publisher, year)` (cùng mã với `dxos init`) để tạo khung app ở vòng 1, rồi chép bộ kit (`/opt/hello-kit`) vào `_kit/` như hôm nay. Image builder thôi chép `hello`. `enforce_manifest` vẫn quyết `id`, `version` và `generated: true`.
- **Bản ghi phát lại:** các bản ghi trong `builder/replay` dựa trên hello. Thêm một bản ghi mới dựa trên khung `dxos init`, và giữ `smoke-builder.sh` xanh.
- **Cổng kiểm `reuse`:** cổng `reuse` nằm ngay sau `manifest` và chạy `python -m dxos_cli reuse <dir>` (cùng `reuse_check` với lệnh CLI). Lỗi thì trả tên các file thiếu đầu SPDX. Phần kiểm SPDX riêng trong `gate_files` được bỏ để không có hai bộ kiểm khác nhau. `gate_files` giữ các kiểm khác của nó. Thứ tự các cổng: manifest, reuse, markup, kit, tests, deps, files, run.
- **Trước khi trình duyệt:** báo cáo của builder có thêm dòng kết quả `validate` và `reuse`. Trang `/manager/ai/apps/[id]` hiện hai dòng đó trong khối "Đã kiểm".
- **Prompt:** `app_builder.py` và `strategy.py` bỏ "hợp tác xã chè". Prompt nhận tên các gói hoặc plugin ngành đang bật để gợi ý sát ngành. `PROMPT_VERSION` của A12 lên `b4-a12-v1`.

## 8. Kiểm thử và nghiệm thu

- **Đơn vị:** test cho từng quy tắc ở §5.4, §5.5, §5.7, §6.1–§6.3 và §7, kể cả các nhánh lỗi:
  - Keycloak lỗi;
  - plugin trả sai khuôn;
  - phiên đóng trước khi duyệt;
  - officer thao tác việc của người khác;
  - `dxos validate` từ chối `strategy:` sai.
- **Postgres tích hợp:** chuyển trạng thái `staff_tasks`, tự đóng theo phiên, `handoff_reason`, và đếm `demand`.
- **Smoke:**
  - `smoke-staff.sh` giữ phần app nhân viên. Thêm phần chăm sóc: khách khiếu nại → phiên `handed_off` với `complaint` → A8 đề xuất → giám đốc duyệt → việc hiện ở `/api/staff-tasks?scope=mine` của người nhận → "Xong" → đóng phiên → không còn việc mở.
  - `smoke-strategy.sh` thêm một HTX không có chè, bật `shrimp-farm`: kế hoạch có `shrimp-farm.harvest_kg`.
  - `smoke-builder.sh` thêm cổng `reuse`.
  - `smoke-nolabs.sh`: `/api/agent/app-requests` không còn 404, `/api/mcp/tools` vẫn 404.
  - Các job CI không còn cần `DXOS_LABS: '1'` cho A8/A11/A12. Giữ biến này ở job nào còn chạy MCP.
- **Giao diện:** chụp màn hình desktop và mobile, sáng và tối, cho "Việc của tôi", ở hai vòng kiểm.

## 9. Phát hành

Lõi lên 1.45.0. Cần cập nhật:
- `CHANGELOG`;
- `docs/miniapps.md` (mục `strategy:`, các chỉ tiêu);
- `docs/api-contract.md` (`/api/staff-tasks*`, đầu vào của A8 và A11);
- `docs/rules-and-limits.md`;
- ADR 0005, ADR 0006 và lộ trình (§4).

Các plugin lên bản minor: shrimp-farm, dragon-fruit, lychee-orchard, rice-coop, coop-ledger.

## 10. Phương án đã cân nhắc

- **Chỗ lưu việc.** (1a), bảng riêng, được chọn. (1b) dùng chính đề xuất làm việc: đề xuất hết hạn sau 24 giờ, không có "đang làm", và trộn quyết định với công việc.
- **Chỉ tiêu theo ngành.** (2a), plugin tự khai, được chọn. (2b) ghi cứng năm ngành trong lõi: đi ngược hướng "lõi không biết ngành".
- **Đường lõi đọc số liệu plugin.** Chọn dùng lại hàm `read` của relay Đợt 3 (token app-actor) thay vì gọi bằng token người dùng như `dashboards`. Lý do là A11 chạy nền, không có người dùng.
- **Việc theo sau hành động của plugin** (plugin khai "sau khi duyệt X thì tạo việc Y"): không làm trong đợt này. Các nguồn từ chat đã chạy cho mọi ngành; phần này để khi có HTX thật cần.

## 11. Để người triển khai tự quyết

- Bố cục chi tiết của "Việc của tôi", miễn theo DESIGN.md và các thành phần của màn Hội thoại.
- Tên hàm và tệp, miễn theo cấu trúc đang có (`application/agent/staff`, `infrastructure/db/agent`).
- Cách lưu đệm `listUsersByRole`, miễn không quá 5 phút và không lẫn giữa các HTX.

## 12. Quyết định chi tiết sau khi người đọc thử soát (2026-12-02)

1. **Dữ liệu cũ.** Migration chèn một dòng `staff_tasks` cho mỗi đề xuất `staff.task.create` đang `sent_to_staff_app` và chưa hết hạn:
   - các trường `title_vi`, `note_vi`, `due_date`, `assignee_ref` lấy từ `payload || edited_payload`;
   - `assignee_kind='roster'`, `assignee_name` lấy theo roster (không có thì dùng `assignee_ref`);
   - `source_kind` lấy từ `payload.source.kind`, `status='open'`.

   Lệnh chèn chạy được nhiều lần (`ON CONFLICT (proposal_id) DO NOTHING`). Nhờ vậy app nhân viên đang chạy không mất việc nào.
2. **App nhân viên ack một việc đã bị §5.7 đóng.** Ack vẫn trả 200 như cũ: đề xuất chuyển sang `executed`, nhận `external_ref` và có audit. Riêng dòng việc giữ `done`. `pendingTasks` không còn trả việc `done`, nên trường hợp này chỉ xảy ra khi app nhân viên đã kéo việc về trước khi phiên đóng.
3. **`assignee_ref`.** Trong cột, id người dùng web lưu trần, kèm `assignee_kind='user'`. Payload, API (kể cả `reassign`) và đầu vào A8 luôn dùng dạng `user:<id>`, còn `staff_ref` của roster để trần. Một hàm phân tích dùng chung đổi qua lại giữa hai dạng. `staff_ref` của roster không được bắt đầu bằng `user:`: `PUT roster` từ chối mã như vậy với 422.
4. **"Việc của tôi" và việc của roster.** `scope=mine` chỉ gồm việc giao cho chính người xem (`user`). Tab "Tất cả việc" của giám đốc gồm cả việc roster, có nút "Xong" và "Giao lại". Việc roster không ai làm vẫn có giám đốc đóng.
5. **Ai tính chỉ tiêu.** Web tính hết: chọn nguồn chỉ tiêu theo gói và plugin đang bật, gọi plugin, kiểm khuôn. `GET /api/internal/agent/strategy/inputs` thêm `goals: [{key, label_vi, unit_vi, direction, cumulative}]`. `current`, `last_year` và `previous` dùng các khoá đó. A11 (Python) bỏ bảng bốn khoá cứng và làm việc theo `goals` nhận về. `POST plans` kiểm mỗi mục tiêu có `key` nằm trong `goals` hiện tại và lưu ảnh chụp `label_vi`, `unit_vi`, `direction` và `cumulative`. `PlanGoal` thêm `cumulative?`: kế hoạch cũ không có trường này thì lấy theo định nghĩa của chè.
6. **Lý do khi cán bộ tiếp nhận, và khi nào A8 bỏ qua.**
   - `takeOver` một phiên đang `open` ghi `staff_takeover`. `takeOver` một phiên đã `handed_off` thì giữ lý do cũ, nên `complaint` không mất.
   - A8 luôn tạo việc cho phiên `complaint`. Người nhận là `assigned_to` nếu có.
   - Các lý do khác bị bỏ qua khi phiên đã có `assigned_to`, khi `staff_replied=true`, hoặc khi lý do là `staff_takeover`.
   - Phiên đã chuyển người mà sau đó khách mới khiếu nại thì không gắn lại nhãn, vì phiên đó đã có người xử lý.
7. **Đường đọc số liệu plugin.** `AppsActorClient.read` gọi thẳng `CORE_GATEWAY_URL/apps/<id><path>` bằng token `dxos-apps-actor` (`X-DXOS-Acting-Role: system`). Gateway không kiểm `reads.use`, nên không cần sửa gateway. Plugin bảo vệ đường đọc bằng kiểu route `readRoute` của Đợt 3 (azp `dxos-apps-actor`, có `X-Dxos-Htx`). `dragon-fruit` và `coop-ledger` đã có kiểu này. `shrimp-farm`, `lychee-orchard` và `rice-coop` thêm theo cùng khuôn với `coop-finance/server.go`.

### Ghi chú sau phát hành (người điều phối, 2026-12-02)

- **Khoảng của `demand`.** A11 chạy vào ngày đầu quý nên quý đang lập gần như chưa có phiên. `demand` của `GET /api/internal/agent/strategy/inputs` đọc quý đầy đủ gần nhất trước mùa đang lập (mùa `2027-Q1` đọc `2026-Q4`); phần thân §6.3 giữ nguyên. `care.demand_signals` và các nơi gọi khác không đổi.
- **A11 bỏ qua vì chưa có chỉ tiêu** ghi một dòng `agent_runs` trạng thái `skipped` với lý do `chưa có chỉ tiêu` (§4), không gọi LLM.
