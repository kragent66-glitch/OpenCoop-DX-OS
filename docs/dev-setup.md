# Hướng dẫn Cài đặt Môi trường Phát triển (Local Dev Setup)

Dự án **OpenTea DX-OS** sử dụng kiến trúc Monorepo và Docker Compose để đồng bộ môi trường phát triển cho tất cả các thành viên (xem thêm mục lục tài liệu tại [docs/README.md](./README.md) và hướng dẫn chạy stack nhẹ tại [README.md](../README.md)).

## Yêu cầu Hệ thống
- Docker & Docker Compose
- Node.js (phiên bản 20 trở lên)
- Python (phiên bản 3.11 trở lên)

## Bước 1: Khởi tạo Cấu hình

Sao chép file biến môi trường mẫu và điền các giá trị thích hợp nếu cần:
```bash
cp .env.example .env.local
cp docker/.env.local.example docker/.env.local
```

## Bước 2: Khởi chạy các Service với Docker Compose

Tại thư mục gốc của dự án, chạy lệnh:
```bash
docker compose -f docker/docker-compose.yml up -d
```
Lệnh này sẽ khởi chạy 8 services: `web`, `postgres`, `keycloak`, `n8n`, `ollama`, `piper`, `seaweedfs` (S3 tương thích, cổng 9000), `disease-api`.

Mini-app chỉ có route trên gateway khi khởi chạy bằng `make platform-up` hoặc `make up`; lệnh `docker compose` ở trên chạy lõi mà không có route app nào.

## Bước 3: Cài đặt Thủ công (Manual Setup)

### Cài đặt Ollama Model
Ollama container khởi chạy trống. Bạn cần tự pull các models theo cấu hình trong `.env`:
```bash
docker exec -it opentea-ollama ollama pull phi3:mini
```
*Lưu ý: Tên model phải khớp với biến `OLLAMA_MODEL` trong `.env.local`.*

### Lưu trữ S3 (SeaweedFS)
SeaweedFS cung cấp S3 tại `http://localhost:9000` (không có console web). Bucket `agrimarket-docs` được ứng dụng web tự tạo ở lần dùng đầu tiên, không cần khởi tạo thủ công; khoá truy cập lấy từ `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` trong `docker/.env.local`.

### Hộp sự kiện: `dxos-outbox` và `./dxos events`
`dxos-outbox` (container `opentea-outbox`, dịch vụ lõi) đẩy sự kiện của `core.outbox` tới n8n và web. Nó khởi động cùng `make platform-up` và `make up-core`; `make stop-extras` không dừng nó. Đăng ký nơi nhận:
```bash
./dxos events subscribe <tên> <chủ đề hoặc tiền tố.*> <url>   # url: http://n8n:5678/... hoặc http://web:3000/...
./dxos events list          # vị trí con trỏ (last_id), số lần thử, số sự kiện bị bỏ qua
./dxos events unsubscribe <tên>
```
`make up-workflow` đăng ký `n8n-notifications` cho `core.notification.created` (workflow `mattermost-push` đẩy thông báo ngay) nhưng chỉ khi workflow `mattermost-push` mới (có webhook) đã được nhập và bật (kiểm bằng CLI của n8n, không chạy workflow; CLI đọc workflow đã lưu chứ không đọc những gì n8n đang chạy đã đăng ký, nên sau `n8n publish:workflow --id=mattermost-push-wf` phải khởi động lại n8n, `docker compose -f docker/docker-compose.yml restart n8n`, rồi chạy lại `make up-workflow`); nếu chưa, lệnh in cách nhập và không đăng ký. Trên stack dựng bằng `make platform-up` hoặc `make demo-up`, n8n chưa được đăng ký cho tới khi chạy `make up-workflow`, nên Mattermost đẩy theo lịch, tối đa 15 phút; `make stop-extras` bỏ đăng ký đó cùng lúc dừng n8n. Sự kiện bị bỏ qua sau khi hết lượt thử nằm ở `core.outbox_failures`, kèm một dòng `platform.system_alerts` (nguồn `outbox`). Quy tắc thử lại: [rules-and-limits.md](./rules-and-limits.md), mục "Hộp sự kiện". Biến `DXOS_OUTBOX_SECRET` (`docker/.env.local`, dùng chung cho `dxos-outbox` và `web`; tạo bằng `openssl rand -hex 32`) được `dxos-outbox` gửi trong header `X-Dxos-Outbox-Secret` chỉ khi đích là máy `web`, n8n không bao giờ nhận; để trống thì không gửi gì và web từ chối giao sự kiện của plugin. Smoke trên stack thật: `bash platform/tests/smoke-outbox.sh` (sau `make web-up`).

### Import n8n Workflows
Để cài đặt các workflow cho n8n, chạy các lệnh sau để copy file JSON vào container và import:
```bash
docker cp workflows/officer-reminder.json opentea-n8n:/tmp/
docker cp workflows/mattermost-push.json opentea-n8n:/tmp/
docker exec -it opentea-n8n n8n import:workflow --input=/tmp/officer-reminder.json
docker exec -it opentea-n8n n8n import:workflow --input=/tmp/mattermost-push.json
# Every workflow sends its failures to this one (settings.errorWorkflow), which records them in platform.system_alerts.
docker cp workflows/system-error-alert.json opentea-n8n:/tmp/
docker exec -it opentea-n8n n8n import:workflow --input=/tmp/system-error-alert.json
```

### Công tắc `DXOS_LABS`

`DXOS_LABS` (trong `.env`, mẫu ở `.env.example`) mặc định trống, tức tắt. Đặt `1` hoặc `true` để mở các tính năng còn đóng băng theo ADR 0005: MCP (`/api/mcp/tools*`), tạo lô từ thửa (`POST /api/lots`, thao tác chat `lot-create`, xuất QR lô không có mẻ) và các app đã hợp nhất vào lõi trong Kho ứng dụng. Từ 1.45.0 xưởng mini-app, agent chiến lược và việc của cán bộ (A12, A11, A8) không còn sau công tắc này, và từ 1.34.0 chế độ tự vận hành cũng vậy: chúng chạy cho mọi HTX. Compose truyền biến cho `web` và `dxos-agent`, nhưng từ 1.45.0 chỉ web còn đọc nó; web đọc giá trị lúc gọi nên không cần dựng lại ảnh, chỉ cần tạo lại container `web` sau khi đổi `.env`. Khi tắt, các route đóng băng trả 404. Workflow đã xoá ở GĐ0 (`vietnam_market_sync`, `worldbank_sync`, `faostat_sync`, `nasa_power_sync`, `wto_tariffs`) không còn trong danh sách import.

### Việc còn lại đã biết

Ảnh cửa hàng của `custom-books` (`miniapps/custom-books/store/*.png`) vẫn chụp một mẫu sổ đã gỡ ở GĐ0. Cần chụp lại bằng `apps/web/tests/tools/store-screenshots.spec.ts` khi có stack đang chạy.

### Tài khoản quản trị nền tảng và TOTP (Keycloak)

Vai `platform_admin` không thuộc HTX nào và không có thuộc tính `htx_code`. Môi trường thật tạo tài khoản bằng `kcadm` (thay `<mật khẩu>`; lệnh chạy trong container Keycloak, sau khi đăng nhập `kcadm.sh config credentials`):

```bash
kcadm.sh create users -r agrimarket -s username=quantri -s enabled=true
kcadm.sh set-password -r agrimarket --username quantri --new-password '<mật khẩu>'
kcadm.sh add-roles -r agrimarket --uusername quantri --rolename platform_admin
```

TOTP là tuỳ chọn: tài khoản mới không bị ép cấu hình. Người dùng đang chạy thật còn treo yêu cầu `CONFIGURE_TOTP` thì không tự bị sửa; khi chủ dự án muốn gỡ:

```bash
kcadm.sh update users/<user-id> -r agrimarket -s 'requiredActions=[]'
```

### Tài khoản admin Keycloak cho web

Web dùng tài khoản admin Keycloak để mời thành viên và để tìm cán bộ, Trưởng HTX nhận tin khi một đề xuất "Thông báo nội bộ" được duyệt. Đặt hai biến này trong `docker/.env.local`, trùng với tài khoản admin của dịch vụ `keycloak`:

```
KEYCLOAK_ADMIN=admin
KEYCLOAK_ADMIN_PASSWORD=<mật khẩu admin Keycloak>
```

Thiếu hai biến thì đề xuất vẫn được duyệt, nhưng bước thực hiện báo "Không thể thực hiện đề xuất". Log của web khi đó ghi `Keycloak admin credentials are not configured`. Đặt xong, chạy `make web-up` để web nhận cấu hình mới.

### Chưa kiểm với API Zalo thật

Phần Zalo hai chiều (1.37.0) đã có test và một stub, nhưng ba điều sau chưa đối chiếu được với tài liệu chính thức của Zalo (các trang của `developers.zalo.me` dựng bằng JavaScript nên không đọc tự động được; công thức của bên thứ ba cố ý không dùng). Mỗi điều nằm sau một chỗ nối và một cờ, nên khi chưa xác nhận thì hệ thống từ chối hoặc không làm gì chứ không đoán:

| Điều chưa kiểm | Chỗ nối | Cờ | Khi cờ còn tắt |
| --- | --- | --- | --- |
| Công thức và header chữ ký webhook, dạng JSON của sự kiện, máy chủ ảnh | `verifyAndParseZaloEvent` (`apps/web/src/domain/zalo/webhook-signature.ts`), `ZALO_MEDIA_HOSTS` (relay `platform/zalo/dxos_zalo`) | `ZALO_INBOUND_VERIFIED = false` | `POST /api/public/zalo/webhook` trả 503 `ZALO_INBOUND_NOT_VERIFIED`; thẻ "Kết nối Zalo" ẩn; `POST /api/zalo/link` trả 409 `ZALO_INBOUND_UNAVAILABLE`; không tải ảnh nào |
| API tin tư vấn (CS): địa chỉ, thân, trường trả về, mã lỗi "ngoài khung tương tác" và các mã lỗi vĩnh viễn | `send_cs_message` (`platform/zalo/dxos_zalo/cs_api.py`) | `CS_API_VERIFIED = False` | Relay không gọi mạng và không thuê hàng đợi; các hàng `zalo_cs_outbox` nằm ở `pending`, không tốn lượt thử, không bị đánh `failed` |
| Luồng tôm đầu cuối trên Zalo | smoke `smoke-zalo.sh` chưa có bước này | cần một sự kiện có chữ ký | Chỉ có test đơn vị và tích hợp; chưa có smoke trên stack |

Để bật toàn bộ: (1) điền `verifyAndParseZaloEvent` và đặt `ZALO_INBOUND_VERIFIED = true`; (2) điền `ZALO_MEDIA_HOSTS`; (3) xác nhận API CS rồi đặt `CS_ENDPOINT`, thân, `CS_OUT_OF_WINDOW_CODES`, các mã lỗi vĩnh viễn (hiện chưa có mã nào được coi là vĩnh viễn, nên người không theo dõi OA bị thử lại 6 lần) và `CS_API_VERIFIED = True`; (4) viết bước smoke: liên kết `farmer_st`, gửi câu về tôm, trả lời các bước đánh số và "Gửi", duyệt trên Telegram, kiểm dòng `feedings` và tin "Đã ghi: …" ở stub, cùng hướng dẫn liên kết cho người gửi chưa liên kết; (5) quản trị nền tảng đặt `app_id` và khoá webhook bằng `/platform/zalo` rồi chuyển một địa chỉ HTTPS công khai tới cổng APISIX 9080 (`/api/public/zalo/webhook`; dùng chuyển tiếp TCP hoặc bật `real-ip`, vì sau một reverse proxy mọi người gọi dùng chung một xô 120 yêu cầu mỗi 60 giây). Chi tiết từng điểm nằm ở "Upgrade notes" của 1.37.0 trong [CHANGELOG.md](../CHANGELOG.md).

### Telegram

1. Tạo bot với @BotFather (`/newbot`). BotFather trả về một token và username của bot.
2. Đặt hai biến vào **hai tệp khác nhau**:
   - `TELEGRAM_BOT_TOKEN=<token>` vào `docker/.env`. Đây là tệp compose đọc để điền biến cho `dxos-telegram`. Relay không nạp `docker/.env.local`, nên đặt token ở đó thì relay vẫn báo `TELEGRAM_BOT_TOKEN is not set`.
   - `TELEGRAM_BOT_USERNAME=<username, không có @>` vào `docker/.env.local`. Web nạp tệp này để dựng nút "Kết nối Telegram" ở trang Hồ sơ. Thiếu biến này thì trang Hồ sơ ghi "Telegram chưa được cấu hình".

   `./dxos` đọc token ở `docker/.env.local` để làm khoá cho Mini App, nên khi cần Mini App thì đặt token ở cả hai tệp.
3. `./dxos telegram enable` tạo các client dịch vụ trong Keycloak. Sau đó `make up-agent` (tạo lại `dxos-telegram`) và `make web-up` (tạo lại web). Lệnh `enable` chỉ khởi động lại relay, nên relay chưa nhận biến mới cho tới bước này.
4. Đăng nhập web, vào **Hồ sơ → Kết nối Telegram**, bấm nút để mở bot rồi bấm Start. Mở bot thẳng trong Telegram thì bot trả lời "Vui lòng mở liên kết từ trang Hồ sơ…", vì `/start` không kèm mã liên kết.
5. Không có HTTPS thì relay ghi "Mini App needs an HTTPS web address" và bỏ qua nút Mini App. Chat với bot vẫn chạy đủ.

## Bước 4: Kiểm tra Sức khỏe Hệ thống (Smoke Test)

Chạy script kiểm thử tự động để đảm bảo môi trường đã sẵn sàng:
```bash
bash scripts/smoke-test.sh
```
Script sẽ kiểm tra biến môi trường, cấu trúc thư mục, và ping tới các health endpoint của các services.

### Kiểm thử tích hợp cơ sở dữ liệu (từ v1.30.0)

Các bộ `apps/web/src/__tests__/db/*-postgres.integration.test.ts` chỉ chạy khi có một Postgres thật, nên bình thường chúng bị bỏ qua. Một lệnh dựng Postgres tạm, áp mọi tệp khởi tạo, migration và seed theo đúng thứ tự của `make platform-up`, chạy các bộ ấy, rồi xoá container:

```bash
bash scripts/db-integration.sh                      # tất cả
bash scripts/db-integration.sh ledger-postgres      # chỉ một tệp (đối số có đường dẫn thì thay cho thư mục `db`; các đối số khác là của jest)
```

Cần docker và `apps/web/node_modules` (đã `npm install` và `npx prisma generate`). Lần đầu build image `platform/postgres` (có PostGIS và pgvector), các lần sau dùng bộ nhớ đệm. Container nghe ở `127.0.0.1` trên một cổng trống, mật khẩu là chuỗi ngẫu nhiên sinh riêng cho mỗi lần chạy, và bị xoá ở mọi đường thoát. Không đụng tới stack đang chạy. Bộ nào bị bỏ qua (thiếu hoặc sai tên biến `*_TEST_DATABASE_URL`) làm lần chạy thất bại, trừ khi dùng `-t`. Bộ `database-layout` kiểm bảng nằm đúng schema, trigger kiểm toán, view `telemetry.registered_assets` và việc `schema.prisma` không lệch so với cơ sở dữ liệu. CI chạy lệnh này ở job "Database Integration Tests" (cùng điều kiện với các smoke của stack).

Một lần chạy đầy đủ (không có mẫu đường dẫn) còn thử đường lùi của hai lần dời bảng (schema `core` từ v1.30.0, schema `app_tea` từ v1.31.0): thêm một dòng vào mỗi bảng còn trống trong tám bảng lõi và hai mươi tám bảng chè, chụp số dòng và md5 từng bảng, kiểm script lõi từ chối khi `app_tea` còn bảng, áp `scripts/schema-move-rollback-tea.sql`, so lại, áp `scripts/schema-move-rollback-core.sql`, so lại, chạy `prisma migrate deploy` lần nữa, so lại, rồi mới chạy jest. Khác một chữ là script thất bại và nêu tên bảng.

**Schema `core` và `DATABASE_URL`.** Tám bảng `htx_profiles`, `htx_memberships`, `households`, `notifications`, `bulletins`, `chat_history`, `fx_rates`, `market_data` nằm ở schema `core`; migration đặt `search_path = "$user", public, core, app_tea` cho role chủ trong cơ sở dữ liệu này nên SQL không ghi schema (n8n, script, smoke, `./dxos`) vẫn chạy. Kết nối đang mở giữ đường dẫn cũ tới khi nối lại, nên sau `migrate` phải khởi động lại các dịch vụ (`make platform-up` khởi động lại `hasura`, `apisix` và `n8n` đang chạy; `make web-stop` dừng web trước khi migrate trên cài đặt đang chạy). `DATABASE_URL` không được có `?schema=`: Prisma ghim `search_path` về một schema và SQL thô không thấy bảng đã dời (web bỏ tham số này và cảnh báo một lần; bộ lọc không bắt khoá mã hoá phần trăm như `sch%65ma=` và `options=-c search_path=...`, hai dạng này vẫn ghim đường dẫn). SQL mới ghi `core.<bảng>` khi cần chắc chắn, không ghi `public.<bảng lõi>`. Từ v1.31.0 hai mươi tám bảng chè (`parcels`, `lots`, `member_ledger_entries`, ...; danh sách trong `scripts/schema-move-rollback-tea.sql`) nằm ở schema `app_tea` theo đúng cách đó: SQL mới ghi `app_tea.<bảng>`, không ghi `public.<bảng chè>`.

### Nâng cấp từ 1.29.0 lên 1.46.0

Một cài đặt đi thẳng từ 1.29.x lên 1.46.0 áp mọi thay đổi dưới đây trong một lần (một lần `migrate` chạy cả hai migration). Lệnh từng bước cho ba loại cài đặt nằm ở README, mục "Nâng cấp một cài đặt đang chạy" (và "Lùi về bản trước"); ghi chú đầy đủ của từng bản nằm ở "Upgrade notes" của [CHANGELOG.md](../CHANGELOG.md). Web cũ không được chạy trong lúc `migrate` (hai migration đổi schema của bảng), và sao lưu cơ sở dữ liệu trước.

| Bản | Cơ sở dữ liệu và dịch vụ | Việc làm tay |
| --- | --- | --- |
| 1.30.0 | Migration `20261130110000_core_schema`: tám bảng lõi sang schema `core`; role chủ có `search_path = "$user", public, core, app_tea`; metadata Hasura đổi `schema` nhưng giữ tên trường | Khởi động lại mọi dịch vụ giữ kết nối cũ (`make platform-up` khởi động lại `hasura`, `apisix`, `n8n` đang chạy); credential Postgres của n8n phải đăng nhập bằng role chủ; bỏ `?schema=` khỏi `DATABASE_URL` |
| 1.31.0 | Migration `20261130120000_app_tea_schema`: hai mươi tám bảng chè sang `app_tea` | Nhập lại workflow `weather-sync` vào n8n (bản cũ còn ghi `public` và hỏng sau migrate); nhớ kiểm nó còn bật |
| 1.32.0 | `15-core-outbox.sql` (bốn bảng `core.outbox*` và `core.emit_event`, chỉ chạy sau migration đầu tiên, nên cần `platform-init` lần hai); dịch vụ lõi `dxos-outbox` (image mới); ràng buộc `source` của `platform.system_alerts` thêm `outbox` | Nhập lại workflow `mattermost-push` (có webhook mới) rồi `make up-workflow` để đăng ký n8n nhận `core.notification.created` (gói phát hành không có `make`: dùng lệnh `$COMPOSE --profile tools run --rm -T dxos-cli events subscribe n8n-notifications core.notification.created http://n8n:5678/webhook/outbox-notification` ở README, mục "Lùi về bản trước"); chỉ build lại web mà không chạy `make platform-up` thì mọi ghi sự kiện trả 500 |
| 1.33.0 | Không có migration, không bảng mới. Chỉ metadata Hasura: `htx_memberships` được theo dõi, quyền đọc của `farmer`, `manager`, `officer` trên `htx_memberships` và `notifications` (gồm thông báo chung của HTX), bộ lọc `bulletins` có thêm chốt `htx_code <> ''` | Hasura phải chạy (trang thông báo, bản tin, hồ sơ HTX đọc qua cổng) và nạp metadata mới: `make platform-up` hoặc `make demo-up` khởi động lại nó nếu đang chạy, gói phát hành thì `restart hasura apisix` |
| 1.34.0 | `08-agent.sql` thêm năm cột nullable và chỉ mục duy nhất `agent_proposals_source_ref` vào `platform.agent_proposals` (idempotent; đề xuất cũ có `policy` NULL, đọc như không có verdict). Không migration, không dịch vụ mới | Không có: lượt `platform-init` của `make platform-up` / `make demo-up` thêm cột |
| 1.35.0 | `13-registered-assets.sql` thêm bảng `telemetry.alert_state` (chống dội sự kiện ngưỡng 15 phút; idempotent, không kiểm toán). Không migration, không dịch vụ mới. App `shrimp-farm` 0.2.0 cần lõi từ 1.35.0 | Không có cho lõi: lượt `platform-init` của `make platform-up` / `make demo-up` thêm bảng (bộ nhận MQTT mới ghi vào nó, nên phải chạy lượt init trước khi khởi động bộ nhận mới). App `shrimp-farm` đã cài: `./dxos upgrade miniapps/shrimp-farm` sau khi web đã lên 1.35.0 |
| 1.36.0 | `09-telegram.sql` thêm cột nullable `platform.assistant_requests.message_id` (từ phần nạp bằng câu nói) và `photo_key` (ảnh gửi kèm câu), và cho vai `accountant` hỏi trợ lý. Ảnh của bản nháp nằm ở `intake/<HTX>/` trong bucket `agrimarket-private`. Không migration, không dịch vụ mới. App `shrimp-farm` 0.3.0 cần lõi từ 1.36.0 | Lượt `platform-init` phải chạy trước khi web mới khởi động (web chọn các cột mới; chưa có cột thì mọi yêu cầu của trợ lý Telegram lỗi). `./dxos apps actor enable` nếu chưa bật (web cần nó để chạy hành động và kiểm của app), rồi `./dxos upgrade miniapps/shrimp-farm` (dựng lại container và ghi route kiểm `pond_active`; nếu cổng đang tắt lúc đó thì `make gateway-sync` rồi `make apps-recreate`) |
| 1.37.0 | `09-telegram.sql` thêm `platform.assistant_requests.channel` và `zalo_user_id` (`telegram_user_id`, `chat_id` thành nullable dưới một CHECK mà dòng cũ thoả); `10-zalo.sql` thêm bảng `zalo_links` (có kiểm toán), `zalo_link_codes`, `zalo_inbound`, `zalo_conversations`, `zalo_cs_outbox` và hai cột `app_id`, `webhook_secret_enc` của `zalo_credentials`. Route công khai `zalo-webhook` và plugin `client-control` ở cổng. Không migration, không dịch vụ mới | Lượt `platform-init` phải chạy trước khi web mới khởi động (web chọn các cột mới của `zalo_credentials`); rồi `make gateway-sync` và khởi động lại `apisix`. Nhận tin từ Zalo vẫn đóng (503 `ZALO_INBOUND_NOT_VERIFIED`) cho tới khi hàm kiểm chữ ký được điền từ tài liệu chính thức; xem "Upgrade notes" của 1.37.0 trong CHANGELOG |
| 1.38.0 | Không migration, không bảng hay cột mới của lõi, không dịch vụ mới. Giao diện Trung tâm duyệt v2 (hai làn, duyệt lô, chip luật, ảnh bằng chứng); route mới của lõi cho app `PUT /files/content` (dịch vụ `files`); metadata Hasura: vai `accountant` đọc `households` và `htx_profiles` của HTX mình. Ba app mới hoặc nâng cấp trong repo: `shrimp-farm` 0.7.0 (migration `002` đến `005` của chính app), `coop-finance` 0.1.0, `coop-ledger` 0.1.0 | Khởi động lại Hasura để nạp metadata (`make platform-up` / `make demo-up` làm; gói phát hành thì `restart hasura apisix`). App `shrimp-farm` đã cài: `./dxos upgrade miniapps/shrimp-farm` sau khi web đã lên 1.38.0 (manifest đòi lõi từ 1.38.0 vì tải tệp chứng nhận cần route mới). Không bước nào khác cho Trung tâm duyệt |
| 1.39.0 | Không migration, không bảng hay cột mới, không dịch vụ mới, không đổi metadata Hasura. Chỉ mã web: trang Nông hộ (`/manager/households`, `/officer/households`) và API `/api/farm/households` thành lõi cho mọi HTX (HTX không có `tea-core` chỉ thấy hội viên và liên hệ, danh sách hội viên bỏ cột thửa và diện tích); `manager` tạo được hộ (cả Telegram `household.add` cho `officer` và `manager`); `accountant` không còn `PUT` hộ (403); đổi số điện thoại của hộ đã liên kết tài khoản trả 409 `HOUSEHOLD_PHONE_LOCKED` | Dựng hoặc kéo lại image web (`make web-up` / `make demo-up`; gói phát hành thì `pull web` rồi `up -d`). Không bước nào khác; không cần khởi động lại Hasura |
| 1.40.0 | Không migration, không bảng hay cột mới, không dịch vụ mới, không đổi metadata Hasura. Chỉ thêm gói pip `dxos-cli` (`platform/cli`, lệnh `dxos init`, `validate`, `reuse`, `dev`) cho người viết plugin ngoài repo; `psycopg` chuyển sang extra `operator` của gói (image CLI vận hành vẫn cài nó từ `requirements.txt`); bash `./dxos` không đổi | Không có. Người viết plugin cài gói theo `platform/cli/README.md` (thẻ `v1.40.0`) |
| 1.41.0 | Không migration của lõi, không bảng hay cột mới của lõi, không dịch vụ mới, không đổi tệp init hay metadata Hasura. Thêm plugin `lychee-orchard` 0.1.0 (schema `app_lychee_orchard` do migration `001_init.sql` của chính nó tạo khi cài; không cài mặc định), HTX mẫu `LN` (`platform/demo/ln-htx.sql`), job CI `sector-acceptance`, và `db-integration` chạy thêm test Postgres của vải | Không có. Muốn có demo: `make demo-seed-lychee` (đã nằm trong `make demo-up`); trên realm Keycloak đang chạy ba tài khoản `manager_ln`, `officer_ln`, `farmer_ln` do `./dxos demo accounts` tạo, không phải nhập lại realm |
| 1.42.0 | Không migration của lõi, không bảng hay cột mới của lõi, không dịch vụ mới, không đổi tệp init hay metadata Hasura (so với 1.41.0, `docker/` chỉ đổi `docker/keycloak/realm-agrimarket.json`, ba tài khoản demo; `apps/web/prisma/` không đổi). Thêm plugin `rice-coop` 0.1.0 (schema `app_rice_coop` do migration `001_init.sql` và `002_stage_reminders.sql` của chính nó tạo khi cài; không cài mặc định; cần lõi từ 1.38.0 vì ảnh số đo dùng `PUT /files/content`), HTX mẫu `MX` (`platform/demo/mx-htx.sql`), phần lúa của job `sector-acceptance` (đã đo: 15,3 phút, `timeout-minutes: 25`), và `db-integration` chạy thêm test Postgres của lúa | Không có. Muốn có demo: `make demo-seed-rice` (đã nằm trong `make demo-up`); trên realm Keycloak đang chạy ba tài khoản `manager_mx`, `officer_mx`, `farmer_mx` do `./dxos demo accounts` tạo, không phải nhập lại realm. Cài cho HTX khác: `./dxos install miniapps/rice-coop --htx <MÃ>` |
| 1.43.0 (v2.5 Đợt 1 và Đợt 2) | `08-agent.sql` thêm hai bảng `platform.chat_sessions` và `platform.chat_messages` (cột `summary_claimed_at` và chỉ mục xoá theo tuổi), cột `session_id`, `session_context` của `platform.assistant_requests`, và của Đợt 2: bảng `platform.care_requests` (hàng đợi tư vấn), bảng `platform.workflow_core_runs` (một lần cho mỗi thao tác, chủ thể và ngày), các cột `assigned_to`, `handed_off_at`, `summary_parts`, `last_customer_at`, `idle_notified_at`, `care_opt_out` và `entered_at` của `platform.chat_sessions`, các chỉ mục của chúng và chỉ mục duy nhất một phiên tư vấn đang mở cho mỗi khách (lượt init dọn các phiên đang mở trùng trước khi tạo chỉ mục); tất cả idempotent, không kiểm toán. Không migration, không dịch vụ mới. Agent mới gọi thêm `POST /api/internal/agent/sessions/retention`. Plugin `tea-shop` 0.5.0 (danh mục công khai, liên kết tư vấn, sự kiện `order.delivered`, 5 workflow) cần lõi từ 1.43.0 | Lượt `platform-init` của `make platform-up` phải chạy **trước khi web mới khởi động** (web chọn các cột mới; chưa có cột thì mọi yêu cầu của trợ lý và mọi lần nhận tin của khách lỗi). Web mới phải lên trước hoặc cùng agent mới (route retention). Tư vấn khách hàng tắt cho tới khi trưởng HTX bật ở trang cài đặt AI; đặt `TELEGRAM_BOT_USERNAME` (bắt buộc để hiện nút vào tư vấn). n8n có thêm `GENERIC_TIMEZONE` và `TZ` = `Asia/Ho_Chi_Minh` (lịch 18:00 của bản tóm tắt chạy theo giờ HTX): phải tạo lại n8n bằng `make up-workflow`. Agent A13 chạy cùng `dxos-agent`. `tea-shop` đã cài: `./dxos upgrade miniapps/tea-shop` (cần n8n cho 5 workflow: `make up-workflow`) |
| 1.43.1 | Không đổi cơ sở dữ liệu, không dịch vụ mới. | Quản trị nền tảng chọn nhà cung cấp cho "Tư vấn khách hàng (A13)" ở trang AI của từng HTX đã bật tư vấn (dòng do công tắc tạo bắt đầu ở Ollama). |
| 1.44.0 (v2.5 Đợt 3) | Không đổi lược đồ của lõi. `dxos-outbox` và web cần `DXOS_OUTBOX_SECRET`. Ba app `dragon-fruit`, `coop-finance`, `coop-ledger` lên 0.2.0 với migration riêng; lõi sinh thêm route `event`/`read` ở cổng `:9081` và đăng ký nhận sự kiện khi cài hay nâng cấp app. | Đặt `DXOS_OUTBOX_SECRET` trong `docker/.env.local`; `./dxos upgrade` ba app; khai báo lịch vụ trong Sổ cái. |
| 1.45.0 (v2.5 Đợt 4) | Thêm bảng `platform.staff_tasks` (trigger chặn đi lùi, trigger kiểm toán, đổ sẵn các đề xuất `staff.task.create` đã gửi cho app nhân viên) và cột `platform.chat_sessions.handoff_reason`, do `08-agent.sql` cho cơ sở dữ liệu mới và migration `20261202150000_staff_tasks` (có rào bảo vệ) cho cơ sở dữ liệu cũ; không dịch vụ mới. Năm plugin `dragon-fruit` 0.3.0, `shrimp-farm` 0.8.0, `lychee-orchard` 0.2.0, `rice-coop` 0.2.0, `coop-ledger` 0.3.0 khai `strategy:` và đòi lõi `>=1.45.0`. | `make platform-up` trước `make web-up`; `./dxos upgrade` năm plugin nếu đã cài. `DXOS_LABS` không còn cần cho việc của cán bộ (A8), agent chiến lược (A11) và xưởng mini-app (A12): bỏ biến này nếu bạn chỉ đặt nó vì ba tính năng đó (MCP và tạo lô từ thửa vẫn cần). |
| 1.46.0 (bảo mật Wave 1) | Không đổi lược đồ, không dịch vụ mới. Hàm `audit.capture_row()` trong `03-audit-triggers.sql` ghi `<redacted>` thay cho `phone`, `address` và ba cột ngân hàng của `households` (hàng cũ giữ nguyên); `platform-init` (chạy hai lần theo README) áp hàm mới. Keycloak của bản release chạy `start` với realm sản xuất không có người dùng demo (chỉ khi Keycloak khởi động lần đầu; `make demo-up` thêm `docker-compose.demo.yml` để giữ realm demo). | Đặt `KEYCLOAK_CLIENT_SECRET` (giá trị dài, ngẫu nhiên, khác giá trị mẫu) và `AUTH_URL` trong `docker/.env.local` trước khi kéo bản mới. Trên cài đặt có sẵn, tự làm trong trang quản trị Keycloak: đổi secret của client `nextjs-web` (cùng giá trị với `KEYCLOAK_CLIENT_SECRET`), xoá hoặc vô hiệu hoá người dùng demo ở stack không phải demo, bật chống dò mật khẩu, chính sách mật khẩu và ghi sự kiện (giá trị trong CHANGELOG `[1.46.0]`). Mô hình ngoài không có giá trong `PRICES_PER_MTOK` chỉ chạy cho HTX không đặt ngân sách tháng. |

Lùi về bản trước: về 1.42.x, 1.41.x, 1.40.x, 1.39.x, 1.38.x, 1.37.x, 1.36.x, 1.35.x, 1.34.x, 1.33.x và 1.32.x không cần SQL (1.43.0 chỉ thêm bảng, cột và chỉ mục mà bản cũ bỏ qua; 1.42.0, 1.41.0, 1.40.0, 1.39.0 và 1.38.0 không đổi cơ sở dữ liệu của lõi; 1.37.0 chỉ thêm bảng và cột mà bản cũ bỏ qua; 1.36.0 chỉ thêm hai cột nullable mà bản cũ bỏ qua; 1.35.0 chỉ thêm một bảng mà bản cũ không đọc; 1.34.0 chỉ thêm cột nullable mà web cũ bỏ qua; 1.33.0 không đổi cơ sở dữ liệu); về 1.30.x chạy script lùi của chè; về 1.29.x chạy script chè rồi script lõi. Lệnh nằm ở README, mục "Lùi về bản trước". Mọi lần lùi về bản trước một plugin phải gỡ plugin đó trước nếu đã cài: `rice-coop` trước 1.42.0 (về 1.41.x), `lychee-orchard` trước 1.41.0 (về 1.40.x), nên về 1.40.x trở xuống gỡ cả hai.


**Từ 1.38.x lên 1.42.0 (Giai đoạn 4).** Bốn bản liền nhau, không bản nào đổi cơ sở dữ liệu của lõi hay thêm dịch vụ; lệnh từng bước ở README, không lặp lại ở đây.

- **1.39.0:** chỉ mã web (trang Nông hộ dùng chung). Dựng hoặc kéo lại image web. Việc làm tay: không.
- **1.40.0:** gói pip `dxos-cli` cho người viết plugin ngoài repo; stack không đổi. Việc làm tay: không.
- **1.41.0:** plugin `lychee-orchard` (không cài mặc định) và HTX mẫu `LN`. Việc làm tay: không; muốn có plugin thì `./dxos install miniapps/lychee-orchard --htx <MÃ>`.
- **1.42.0:** plugin `rice-coop` (không cài mặc định) và HTX mẫu `MX`. Việc làm tay: không; muốn có plugin thì `./dxos install miniapps/rice-coop --htx <MÃ>`.

Lùi từ 1.43.0 về 1.42.x không cần script: các bảng, cột và chỉ mục mới nằm yên và không ai đọc. Nếu đã nâng `tea-shop` lên 0.5.0, đưa nó về 0.4.1 để gỡ 5 workflow chăm sóc: chạy `./dxos upgrade miniapps/tea-shop` từ bản clone hoặc gói 1.42.0 (migration của app không tự đảo).

Lùi từ 1.42.0 về 1.41.x không cần script. Nếu đã cài `rice-coop`, gỡ nó trước từ bản clone 1.42.0: `./dxos remove rice-coop` giữ schema `app_rice_coop`, `./dxos remove rice-coop --purge` xoá schema và giữ lịch sử kiểm toán và `core.outbox`.

Lùi từ 1.41.0 về 1.40.x không cần script. Nếu đã cài `lychee-orchard`, gỡ nó trước từ bản clone 1.41.0: `./dxos remove lychee-orchard` giữ schema `app_lychee_orchard`, `./dxos remove lychee-orchard --purge` xoá schema và giữ lịch sử kiểm toán và `core.outbox`. Từ 1.42.0 thẳng về 1.40.x hoặc cũ hơn thì gỡ cả `rice-coop` và `lychee-orchard`.

**Chưa kiểm ở Giai đoạn 4:** khoá cách ly của vải dưới tải song song thật ngoài test Postgres của CI (`TestPGConcurrentSprayAndLotNeverEscapeTheFlag`); các hệ số mốc sinh trưởng của lúa (`S+20`, `S+N−50`, `S+N−30`, `S+N−15`), là giả định nông học chưa có chuyên gia xác nhận; giới hạn liều chiếu xạ (plugin chỉ kiểm có đủ hồ sơ, không so liều với giới hạn của thị trường); và `make demo-up` trên một stack sạch với chín tài khoản `_st`, `_ln`, `_mx` (xem "Ghi chú sau triển khai" của spec Giai đoạn 4).

## Demo sân khấu 10 phút

Bộ dữ liệu kín cho buổi trình diễn, chỉ của HTX Tân Cương (TC). Chạy sau khi stack lên (`make platform-up`) và đã có dữ liệu nền `npm run seed` (trong `apps/web`).

```bash
make demo-seed                 # dữ liệu demo: giá lá hôm nay, phiếu cân 10 ngày, mẻ sao, lô có đủ bốn lớp, chứng nhận, một kỳ quyết toán
./dxos demo accounts           # đưa năm tài khoản demo của TC về dạng dùng được (xem dưới)
./dxos agent enable TC         # một lần, nếu chưa bật lớp AI
```

`make demo-seed` chạy trong ảnh `migrate` (không cần Node trên máy; cần mạng cho `npm ci`) và có thể chạy lại: mọi dòng có khoá tự nhiên cố định nên lần sau không thêm gì, kỳ quyết toán đã có thì để nguyên (sổ cái chỉ ghi thêm). Ngày tính tương đối theo lần chạy đầu. Không chạy lại `npm run seed` sau `demo-seed` trên cùng cơ sở dữ liệu: `seed` xoá và dựng lại lô A3 nên sẽ vướng mẻ sao và chứng nhận đã nối; muốn dựng lại từ đầu thì làm lại cơ sở dữ liệu.

### Tài khoản demo

`./dxos demo accounts [--reset-otp] [--password <mật khẩu>] [tên...]` chỉ tác động lên `platform_admin`, `manager_tc`, `accountant_tc`, `officer_tc`, `farmer_tc` và, khi gọi đích danh (từ v1.29.0), `manager_st`, `officer_st`, `farmer_st` của HTX tôm mẫu ST (tên khác bị từ chối; danh sách mặc định vẫn là năm tài khoản của TC, `make demo-seed-shrimp` gọi đích danh ba tài khoản ST và chuyển `DEMO_PASSWORD` nếu có). Với từng tài khoản lệnh tạo nếu thiếu, đảm bảo vai realm và `htx_code` (TC hoặc ST), xoá `requiredActions` đang treo (ví dụ `CONFIGURE_TOTP`) và in từng thay đổi. Mật khẩu chỉ đổi khi có `--password`; thiết bị OTP chỉ bị gỡ khi có `--reset-otp`. Lệnh không tự chạy; anh chạy khi cần. Từ giai đoạn 4 (v2) gọi đích danh được thêm `manager_ln`, `officer_ln`, `farmer_ln` của HTX vải thiều mẫu LN (HTX `LN`; `farmer_ln` có id cố định `6f2c9a10-1b3d-4e5f-8a01-0000000000c1`, nối với hộ `hh_ln_1`). Cũng từ giai đoạn 4, gọi đích danh được thêm `manager_mx`, `officer_mx`, `farmer_mx` của HTX lúa mẫu MX (`farmer_mx` có id cố định `6f2c9a10-1b3d-4e5f-8a01-0000000000d1`, nối với hộ `hh_mx_1`); tính cả `_st`, `_ln`, `_mx` là chín tài khoản gọi đích danh. Mật khẩu mặc định của realm là `Test1234!`.

### HTX tôm mẫu ST (từ v1.29.0)

HTX thứ hai của bộ dữ liệu mẫu là `ST` ("HTX Nuôi Tôm Sóc Trăng"): không có gói ngành nào, nên không thấy trang và app của gói chè; ngoài phần lõi và `shrimp-farm`, HTX này còn thấy các app không khai gói ngành mà đã bật cho mọi HTX (ví dụ `custom-books`, `hub-mobile`, `hello`, `farm-supply`). `npm run seed` tạo hồ sơ `ST` (cùng `TC` và `LB`, bảng dữ liệu hồ sơ ở `apps/web/prisma/demo-cooperatives.ts`); dữ liệu tôm đến từ lệnh riêng, chạy sau `make platform-up` (đã khởi động broker và `dxos-ingest`) và `make web-up` (lệnh đăng ký ao qua lõi, tức là web; thiếu web thì lệnh dừng và nhắc `make web-up`):

```bash
make demo-seed-shrimp          # cài shrimp-farm cho ST, 3 ao, nhật ký cho ăn 14 ngày, 2 lô, số đo 24 giờ qua MQTT
```

Lệnh (`platform/demo/seed-shrimp.sh`) làm theo thứ tự: thêm hồ sơ ST bằng `platform/demo/st-htx.sql` nếu cơ sở dữ liệu chưa có (một cơ sở dữ liệu cũ hơn ST không được chạy lại `npm run seed`), tạo ba tài khoản `_st` nếu thiếu (có mật khẩu khi chạy qua `make demo-up DEMO_PASSWORD=...`), `./dxos install miniapps/shrimp-farm --htx ST`, `shrimp-farm seed-demo ST` trong container của app, rồi xuất bản số đo: 24 điểm theo giờ cho từng cảm biến của từng ao với dấu thời gian trong quá khứ, cộng một điểm "bây giờ" cho mỗi cảm biến. Ao `B1` có oxy hòa tan dưới 4 mg/L ở ba số đo cuối (3,6; 3,2; 3,4) nên worker `pond-watch` có việc; worker và trang ao chỉ xét 60 phút gần nhất, nên tình huống này kéo dài khoảng một giờ sau lần chạy: chạy lệnh ngay trước buổi trình diễn (chạy lại trong cùng giờ chỉ thêm một điểm "bây giờ" mỗi cảm biến, các điểm theo giờ nằm trên lưới nên không thêm). `make demo-up` gọi nó sau `make demo-seed`.

Broker cần tài khoản thiết bị của ST: thêm `ST:<mật khẩu>` vào `DXOS_MQTT_DEVICES` trong `docker/.env.local` (tệp mẫu đã có, cách nhau bằng dấu phẩy với TC và LB) rồi tạo lại broker: trên stack phát triển chạy `make up-sensors`; trên stack bản phát hành chạy lại `make demo-up OPENTEA_VERSION=<cùng phiên bản>` (đừng dùng `make up-sensors` ở đó: nó dùng tệp compose phát triển, không có tệp env và bản phát hành). Tài khoản thiết bị mang đúng mã HTX nên chỉ ghi được dưới `htx/ST/`. Nếu thiếu tài khoản này (hoặc broker từ chối mật khẩu), lệnh vẫn cài app và nạp dữ liệu ao, bỏ qua số đo, in cách thêm bằng tiếng Việt và thoát với mã 0, nên `make demo-up` không dừng giữa chừng. Mật khẩu `manager_st`, `officer_st`, `farmer_st` là `Test1234!` khi realm vừa được nhập, hoặc `DEMO_PASSWORD` / mật khẩu bạn đặt bằng `./dxos demo accounts --password`.

Lớp AI không tự bật cho ST (là lựa chọn của chủ hệ thống cho từng HTX). Muốn worker `pond-watch` đề xuất báo oxy thấp cho ao `B1` và để quản lý duyệt được, chạy một lần: `./dxos agent enable ST` rồi `./dxos apps actor enable` (trên stack nhỏ, chạy `make up-agent` trước). Lệnh `make demo-seed-shrimp` chỉ in nhắc nhở này khi `platform.agent_settings` chưa có dòng bật cho ST. Worker chạy mỗi 30 phút, nên đề xuất đầu tiên có thể đến chậm hơn lúc chạy lệnh.

Kịch bản: đăng nhập `manager_st`; thanh bên không có chữ "chè", Tổng quan hiện thẻ "Ao đang nuôi", "Ao cần chú ý", "Thu hoạch tháng này", "Lô tháng này"; mở Ao nuôi, thêm ao, ghi nhật ký cho ăn, tạo lô, mở "Trang công khai" của lô để thấy "Chuỗi kiểm toán còn nguyên". Mở thẳng `/manager/leaf-tickets` thì được đưa về Tổng quan. Kiểm chứng tự động: phần `[shrimp-farm acceptance]` của `make apps-smoke` và `apps/web/tests/e2e/story/shrimp-farm.spec.ts`.

Ghi nhật ký cho ăn bằng một câu nhắn (từ v1.36.0, `shrimp-farm` 0.3.0; cần `./dxos agent enable ST`, `./dxos apps actor enable`, bot Telegram đã bật và hai tài khoản đã liên kết với Telegram): `farmer_st` nhắn "ao A1 cho ăn 12 kg thức ăn số 2" cho bot (hoặc gửi ảnh kèm chú thích đó); trợ lý tách ao, loại thức ăn và số kg, hiện thẻ Xác nhận (ảnh kèm chú thích được giữ làm bằng chứng; `optional` không bao giờ bị hỏi). `manager_st` nhận thẻ duyệt một chạm; sau khi duyệt, dòng nhật ký xuất hiện ở Nhật ký cho ăn với người ghi là `farmer_st`, và `farmer_st` nhận "Đã ghi: …". Số kg trên 200 bị chặn ngay trong chat kèm lý do. Kiểm chứng tự động: `platform/tests/smoke-intake.sh` (chạy trong `smoke-agentic.sh`).

### HTX vải thiều mẫu LN (từ giai đoạn 4 của v2)

HTX thứ tư của bộ dữ liệu mẫu là `LN` ("HTX Vải thiều Lục Ngạn", Xã Phượng Sơn, Huyện Lục Ngạn, Tỉnh Bắc Giang): không có gói ngành nào. LN không nằm trong dữ liệu gốc (`npm run seed`), nên hồ sơ HTX và ba hộ `hh_ln_1`, `hh_ln_2`, `hh_ln_3` (điện thoại `0900500001` đến `0900500003`; hộ 1 nối với `farmer_ln`) do `platform/demo/ln-htx.sql` thêm, chạy lại an toàn.

```bash
make demo-seed-lychee          # thêm LN, ba tài khoản _ln, cài lychee-orchard cho LN, 4 khối, 4 lần phun, 2 lô thu, 1 lô xuất khẩu US
```

Lệnh (`platform/demo/seed-lychee.sh`) làm theo thứ tự: kiểm `postgres` và `web` đang chạy, nạp `ln-htx.sql`, `./dxos demo accounts manager_ln officer_ln farmer_ln` (có mật khẩu khi chạy qua `make demo-up DEMO_PASSWORD=...`), `./dxos install miniapps/lychee-orchard --htx LN`, `lychee-orchard seed-demo LN` trong container, rồi một dòng về lớp AI nếu nó chưa bật cho LN (là lựa chọn của chủ hệ thống). Không có cảm biến nên không có bước MQTT. Ngày của dữ liệu tính từ ngày chạy: khối `B2` (phun Azoxystrobin 3 ngày trước, cách ly 14 ngày) đang trong thời gian cách ly nên không ghi được lô; khối `B4` hết cách ly vào ngày mai (ca nhắc của worker `phi-watch`); lô xuất khẩu `US` đang mở chưa có hồ sơ chiếu xạ nên chưa đóng được. `make demo-up` gọi nó trước bước ST. Mật khẩu ba tài khoản là `Test1234!` khi realm vừa được nhập.

Kịch bản: đăng nhập `manager_ln`; thanh bên không có chữ "chè", Tổng quan hiện thẻ "Khối đang hoạt động"; Khối vườn hiện `B2` còn cách ly; ghi lô cho `B2` bị từ chối kèm lý do, ghi lô cho `B1` hôm nay được; đóng lô xuất khẩu `US` bị nhắc hồ sơ chiếu xạ, ghi hồ sơ rồi đóng được. Kiểm chứng tự động: phần `[lychee-orchard acceptance]` của `platform/tests/smoke-sectors.sh` và `apps/web/tests/e2e/story/lychee-orchard.spec.ts`, cả hai trong job CI `sector-acceptance`.

### HTX lúa mẫu MX (từ giai đoạn 4 của v2)

HTX thứ năm của bộ dữ liệu mẫu là `MX` ("HTX Lúa Tôm Mỹ Xuyên", Xã Tham Đôn, Huyện Mỹ Xuyên, Tỉnh Sóc Trăng, vùng lúa ST25): không có gói ngành nào. Như `LN`, MX không nằm trong dữ liệu gốc: hồ sơ HTX và ba hộ `hh_mx_1`, `hh_mx_2`, `hh_mx_3` (điện thoại `0900600001` đến `0900600003`; hộ 1 nối với `farmer_mx`) do `platform/demo/mx-htx.sql` thêm, chạy lại an toàn.

```bash
make demo-seed-rice            # thêm MX, ba tài khoản _mx, cài rice-coop cho MX, 4 thửa, 2 vụ, 4 gieo sạ, 20 số đo AWD, 4 dòng vật tư, 1 lô thu
```

Lệnh (`platform/demo/seed-rice.sh`) làm theo thứ tự như `seed-lychee.sh`: kiểm `postgres` và `web`, nạp `mx-htx.sql`, `./dxos demo accounts manager_mx officer_mx farmer_mx`, `./dxos install miniapps/rice-coop --htx MX`, `rice-coop seed-demo MX` trong container, rồi một dòng về lớp AI nếu nó chưa bật cho MX. Ngày của dữ liệu tính từ ngày chạy: mốc đẻ nhánh của thửa `R2` (vụ `DX2627`) đến hạn vào ngày mai và không có số đo nào cho hôm nay (để ghi thử một số đo cho `R1`). `make demo-up` gọi nó sau bước LN và trước bước ST.

Kịch bản: đăng nhập `manager_mx`; thanh bên không có chữ "chè"; Thửa ruộng hiện `R3` "Luân canh với ao A1"; lịch vụ `DX2627` của `R2` hiện mốc Đẻ nhánh vào ngày mai; ghi số đo AWD cho `R1` hôm nay được, ghi lần hai cùng ngày bị từ chối. Kiểm chứng tự động: phần `[rice-coop acceptance]` của `platform/tests/smoke-sectors.sh` (cài, seed, cô lập HTX, số đo trùng 409, nông hộ ghi thửa hộ khác 403, lô mới có dòng kiểm toán `RICE_LOT_RECORDED` và sự kiện `app.rice-coop.harvest_lot.recorded`, gỡ `--purge`) và `apps/web/tests/e2e/story/rice-coop.spec.ts`, cả hai trong job `sector-acceptance`; bước cuối "Four Sector Check" của job kiểm `shrimp-farm` chỉ ở `ST`, `lychee-orchard` chỉ ở `LN`, `rice-coop` chỉ ở `MX`, và `TC`, `LB` vẫn có `tea-core`.

#### Job CI `sector-acceptance`

Job riêng ở cuối `.github/workflows/ci.yml` (không sửa `apps-smoke`, `browser-store`): dựng stack như `browser-store`, rồi `bash platform/tests/smoke-sectors.sh` (mục `[households: every cooperative]` cần trang Nông hộ dùng chung của 1.39.0, mục `[lychee-orchard acceptance]`, mục `[rice-coop acceptance]`), `seed-shrimp.sh`, `seed-lychee.sh`, `seed-rice.sh`, hai truyện trình duyệt (vải, lúa) và bước "Four Sector Check". Smoke chạy trước vì nó cài rồi gỡ (`--purge`) plugin; phần còn lại để app ở trạng thái đã cài. `timeout-minutes: 25`. Số đo của lần chạy xanh 46634870798 (đầu cuối của PR #186, việc 142599230759): 15 phút 15 giây; `timeout-minutes` = 15,3 × 1,5 làm tròn lên bội số của 5. Tổng dưới 35 phút nên job không tách. Một lần chạy đầy đủ trước đó, chỉ hỏng ở bước SQL cuối, mất 13,2 phút.

| Phần | Đo được (phút:giây) |
|---|---|
| Dựng stack: checkout, Node, `npm install`, tải model, giải phóng đĩa (2:01), `make platform-up` (3:53), seed nền (0:10), `make web-up` (3:58), Chromium (0:28) | 10:30 |
| `smoke-sectors.sh` (households, vải, lúa; một bước) | 2:13 |
| Seed ST (1:08), LN (0:27), MX (0:26) | 2:01 |
| Hai truyện trình duyệt (vải 0:16, lúa 0:14) | 0:30 |
| Kiểm cuối bốn ngành và các bước dọn | dưới 0:02 |
| Tổng | 15:15 |

Số đo là của một lần chạy; thời gian dựng stack phụ thuộc cache lớp và tốc độ tải của runner nên có thể dao động vài phút.

### Dữ liệu dev thật (`make demo-data`)

Các seed demo chỉ cho mỗi HTX vài dòng. `make demo-data` (hay `./dxos demo data [HTX...] [--reset] [--seed N] [--anchor YYYY-MM-DD]`) dựng thêm **một năm lịch sử** (365 ngày trước ngày neo, mặc định hôm nay theo giờ Việt Nam) cho các HTX mẫu, để tổng quan, biểu đồ, quyết toán, truy xuất và trợ lý AI có dữ liệu như một HTX thật. Có đủ sáu HTX: chè `TC` (60 hộ mới) và `LB` (45), tôm `ST` (24), thanh long `BT` (35), vải thiều `LN` (40) và lúa `MX` (30). **Chỉ chạy ở dev và CI, không chạy trên VPS demo**: lệnh từ chối nếu người gọi không chủ ý đặt `DXOS_ALLOW_DEMO_DATA=1` trên dòng lệnh (`make demo-data` tự đặt; gọi thẳng thì `DXOS_ALLOW_DEMO_DATA=1 ./dxos demo data …`; compose mặc định `0`), từ chối nếu `core.htx_profiles` có HTX ngoài sáu HTX mẫu (trừ khi thêm `--allow-other-htx`), từ chối ngày neo ở tương lai, và dừng nếu tài khoản không phải superuser. Trước khi ghi nó in tên cơ sở dữ liệu và máy chủ; hai lần chạy cùng lúc cho một HTX được xếp hàng bằng khoá tư vấn.

```bash
make demo-seed && ./dxos demo accounts   # HTX và tài khoản phải có trước (lệnh seed demo)
make demo-data                           # cả sáu HTX có trong cơ sở dữ liệu; HTX chưa có hoặc chưa có bộ sinh thì bị bỏ qua và nói lý do
./dxos demo data TC --seed 7 --anchor 2026-12-01   # một HTX, hạt giống và ngày neo tự chọn
make demo-data DEMO_DATA_ARGS="TC LB --reset"      # xoá đúng những dòng bộ sinh đã ghi (quy tắc từng bảng ở dưới)
```

Chạy ở container `dxos-cli`, ghi thẳng SQL trong **một giao dịch cho mỗi HTX** (không đi qua API vì API chỉ cho ghi lùi 3-7 ngày). Chạy lại là an toàn: HTX đã có hộ `rd_<HTX>_households_*` thì bị bỏ qua ("đã có, không thêm gì"). Cùng mã nguồn, hạt giống và ngày neo cho cùng dữ liệu. Với chè, mỗi HTX có hộ và thửa (người hư cấu ghép từ danh sách họ, tên đệm, tên; số điện thoại `0900<mã HTX><số>`), 8 lứa hái từ tháng 3 đến tháng 10, giá lá tươi theo hạng cho từng ngày, phiếu cân (khoảng 2.500-3.000 phiếu mỗi HTX), nhật ký canh tác có phun thuốc và thời gian cách ly, ứng vật tư, quyết toán theo tháng kèm sổ cái, mẻ sao theo tỉ lệ tươi/khô, lô có truy xuất và chứng nhận, đơn bán và thanh toán, thời tiết từng ngày.

Cần biết:

- **Lịch sử không có dòng `audit.events`**: bộ sinh tắt trigger trong giao dịch của nó (`session_replication_role = replica`, cần tài khoản `agrimarket` là superuser như trong compose dev) nên không có nhật ký kiểm toán, không có sự kiện hộp thư đi và không bị chặn bởi trigger chỉ-ghi-thêm khi `--reset`. Nhật ký kiểm toán chỉ có thao tác từ lúc chạy trở đi. Vì khoá ngoại không được kiểm trong lúc ghi, bộ sinh tự kiểm chúng trên bản kế hoạch trước khi ghi.
- Một lỗi ở một HTX (ví dụ bảng chưa có vì plugin cũ) được báo riêng cho HTX đó, các HTX khác vẫn chạy, và lệnh trả mã 1 ở cuối.
- Tệp chứng nhận là dòng ghi chú, không có tệp thật trong kho đối tượng (bấm tải sẽ không có gì); chứng nhận ghi rõ "dữ liệu dev, không phải chứng nhận thật".
- **Số đo thật trên máy dev (Apple Silicon, cả sáu HTX, một lần sinh):** khoảng 167 nghìn dòng trong khoảng 5 giây. Theo HTX: TC khoảng 32 nghìn dòng, LB 28 nghìn, ST 83 nghìn (hơn 14 nghìn dòng cho ăn và hơn 60 nghìn số đo cảm biến), BT khoảng 16,6 nghìn, MX khoảng 4,3 nghìn, LN khoảng 1 nghìn. Số dòng của ST, BT, LN, MX đổi theo ngày chạy vì mùa vụ (vụ tôm, mùa vải 5-7, vụ lúa); chạy lại cùng ngày neo thì cùng kết quả.
- **`shrimp-farm` phải từ 0.7.0 trở lên** (`./dxos upgrade miniapps/shrimp-farm`): bản cũ (0.1.0) thiếu các bảng kênh, lịch thả, lô giống và bán chung, bộ sinh sẽ báo lỗi bảng không có.
- Khi ngày neo là hôm nay (mặc định), số đo ao tôm và kho lạnh thanh long chạy tới giờ hiện tại của lần chạy, để trang không báo "Số đo cũ"; ngày neo cố định trong quá khứ thì không đọc đồng hồ. Bước CI "Demo Data Smoke" (`platform/tests/smoke-demo-data.sh`) kiểm số dòng, các bất biến, khoá ngoại, chạy lại và `--reset` MX.
- Nguồn của mọi con số: `platform/demo/reference/<ngành>/SOURCES.md` (và `reference.json`); giá trị nguồn không có nằm trong `defaults.json` kèm lý do và độ tin cậy. Thời tiết là Open-Meteo (CC BY 4.0).
- **`--reset` chỉ xoá đúng những dòng bộ sinh đã ghi**, và chỉ khi HTX đã có hộ `rd_<HTX>_households_*` (chưa có thì nói và không xoá gì; `--force-reset` để xoá theo khoá dù vậy). Mỗi bảng có một quy tắc, không bao giờ xoá theo danh sách mã:
  - bảng có cột khoá: dòng có khoá `rd_<HTX>_` (hộ, ao, vườn, khối, thửa, phiếu cân chè, nhật ký, lô vải, lô lúa...);
  - bảng của plugin khoá bằng uuid: **uuid đánh dấu đủ dạng** `d5d5<chỉ số HTX><số bảng>-0000-4000-8000-0000<8 chữ số hex>` (uuid ngẫu nhiên không bao giờ có dạng này); bảng con theo cột của dòng cha;
  - số đo cảm biến (ao tôm, kho lạnh): chỉ dòng có `ingested_at` = `2000-01-01` (hệ thống thật ghi `now()`), nên số đo thật không bị xoá; giá thanh long: chỉ dòng có `updated_at` = `2000-01-01`, giá một người đã sửa được giữ;
  - **dòng danh mục được thêm nếu chưa có và không bao giờ bị xoá** (kênh, trại giống, thuốc thú y của tôm, thị trường và hạng quả của thanh long, kho lạnh và tài sản cảm biến, thuốc BVTV của vải, mùa vụ của lúa): người dùng hoặc seed demo cũng có thể sở hữu chúng và không có cột nào để đánh dấu. Số đếm bộ đếm lô của thanh long không được ghi: lô sinh ra mang số từ 501 trong ngày (lô tôm cũng từ 501), nên lô thật không đụng số;
  - giao dịch xoá (và giao dịch ghi) chạy với trigger tắt, nên trước khi chốt nó đếm dòng mồ côi của mọi khoá ngoại ở các schema bộ sinh và **huỷ giao dịch nếu có thêm dòng mồ côi**;
  - plugin đã gỡ: vẫn xoá hộ và các dòng lõi của HTX, nói rõ bảng plugin nào bị bỏ qua.
### Kịch bản theo vai

- **Quản lý (`manager_tc`)**: Tổng quan, mục giá lá (`/manager/leaf-prices`) thấy giá hôm nay của ba hạng; Mẻ sao (`/manager/processing`) mở mẻ đã xong, tỉ lệ 4,75 trong dải 4,5 đến 5,0; Lô (`/manager/lots`) mở `TC-CHE-A3-001`; Chứng nhận (`/manager/certificates`) thấy VietGAP mẫu còn hạn; Quyết toán (`/manager/settlements`) mở kỳ đã chốt, xem phiếu của hộ Hoàng Văn Tâm có mã VietQR và khoản ứng phân NPK đã trừ.
- **Kế toán (`accountant_tc`)**: Cân lá (`/accountant/weighing`) cân thử một phiếu mới trên TC-A1, rồi cân trên TC-A3 để thấy khối đỏ vì đang trong thời gian cách ly (phun 3 ngày trước, cách ly 7 ngày); Vật tư (`/accountant/inputs`) thấy hai khoản ứng; Quyết toán (`/accountant/settlements`) mở lại kỳ đã chốt; tạo kỳ mới cho các phiếu sau ngày chốt.
- **Cán bộ (`officer_tc`)**: Nhật ký chờ duyệt (`/officer/journal`); Mẻ sao (`/officer/processing`); Lô (`/officer/lots`), mở `TC-CHE-A3-001`; mở trang công khai `/q/TC-CHE-A3-001` (không cần đăng nhập) để thấy bốn lớp: vùng trồng, an toàn cách ly, mẻ sao, chứng nhận (bấm xem tệp PDF mẫu).
- **Nông dân (`farmer_tc`, hộ Hoàng Văn Tâm)**: Phiếu cân (`/farmer/leaf-tickets`), Sổ tài khoản (`/farmer/ledger`) có số dư sau quyết toán; phiếu quyết toán có mã VietQR (số tài khoản demo, tên có chữ DEMO).
- **Quản trị nền tảng (`platform_admin`)**: `/platform` để xem các HTX và lớp AI.
- **Cảnh báo A13 (lớp AI kiểm tra chéo)**: dữ liệu demo có sẵn hai tình huống, hộ Đỗ Thị Hạnh nhận thuốc BVTV 15 ngày trước mà không có nhật ký phun (R1), và thửa TC-B2 (0,27 ha, định mức 656 kg một lứa) đã cân hơn 700 kg (R2). Chạy ngay thay vì chờ 05:45 mỗi ngày:

  ```bash
  docker compose -f docker/docker-compose.yml exec dxos-agent python -m dxos_agent --once cross-check --htx TC
  ```

  Lệnh dùng đúng hàm mà lịch hằng ngày gọi (cùng ngưỡng cài đặt của HTX), không kiểm tra lịch. Mỗi khoản ứng và mỗi bậc vượt định mức chỉ được báo một lần, nên chạy lại không tạo thêm đề xuất. Xem đề xuất ở `/manager/ai` hoặc `/officer/ai`.

## Phát hành

Danh sách kiểm sau khi gắn thẻ `vX.Y.Z` (gói pip `dxos-cli` được cài từ thẻ, không đăng PyPI; số phiên bản của gói là `platform/cli/dxos_cli/sdk_data/core-version.txt`, đồng bộ bằng `make sdk-sync` mỗi lần tăng phiên bản lõi). Chạy trong một venv sạch, ngoài repo:

```bash
python3 -m venv /tmp/dxos-check && . /tmp/dxos-check/bin/activate
pip install "dxos-cli @ git+https://github.com/maiychrus25/OpenCoop-DX-OS@vX.Y.Z#subdirectory=platform/cli"
dxos --version                                   # dxos-cli X.Y.Z
cd "$(mktemp -d)" && dxos init demo --template python --publisher x
dxos validate demo
```

Bước này không nằm trong CI vì thẻ chưa có khi CI chạy.
