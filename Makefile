# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
COMPOSE := docker compose -f docker/docker-compose.yml
# Runtime state is per compose project (R13); "docker" is compose's default project name for docker/docker-compose.yml.
PROJECT := $(or $(COMPOSE_PROJECT_NAME),docker)
RUNTIME := docker/runtime/$(PROJECT)
# apisix reads the generated route file (base + installed apps); relative to docker/, like every compose path.
export DXOS_GATEWAY_FILE := ../$(RUNTIME)/gateway/apisix.yaml

# BuildKit adds a provenance attestation with a fresh digest to every build, so a rebuild of an unchanged image gets a
# new image ID (containerd image store) and `up --build` recreates its running containers: postgres restarted under
# keycloak on every platform-up. Without the attestation the same inputs give the same ID, so nothing is recreated.
export BUILDX_NO_DEFAULT_ATTESTATIONS := 1

.PHONY: demo-seed demo-base-seed demo-seed-shrimp demo-seed-dragon-fruit demo-up builder-image gateway-sync web-up web-stop gateway-up up-core up-docs up-sensors up-ai up-voice stt-measure up-workflow up-chat up-agent up-headless stop-extras platform-up apps-recreate platform-smoke apps-smoke platform-down up down build test lint appkit-sync mobile-client mcp-client
.PHONY: demo-seed-lychee
.PHONY: demo-seed-rice
.PHONY: demo-data

# APISIX mounts $(RUNTIME)/gateway/apisix.yaml; create it before any container starts, or Docker makes it a directory.
gateway-sync:
	mkdir -p $(RUNTIME)/gateway/apps $(RUNTIME)/apps
	$(COMPOSE) --profile tools run --rm --build --user "$$(id -u):$$(id -g)" dxos-cli gateway-sync

# What was running before a target started decides what it restarts after migrate (read before any container is touched).
# Hasura loads metadata only at start and APISIX holds the old inode of its bind-mounted route file, so a running
# stack needs a restart. A running n8n is restarted too: its connections were opened before migrate and keep the old
# search_path, so its unqualified SQL would not find a table that moved to another schema. A stopped n8n is never
# started by this, and a fresh start gets no restart: it would hide a wrong migrate order from the smoke test.
# $(1) is the compose command of the target (platform-up: $(COMPOSE), demo-up: $(RELEASE_COMPOSE)).
define snapshot_running
	@mkdir -p $(RUNTIME); { [ -z "$$($(1) ps -q --status running hasura apisix)" ] || echo edge; [ -z "$$($(1) ps -q --status running n8n)" ] || echo n8n; true; } > $(RUNTIME)/running.snapshot
endef
define restart_running
	@targets=""; grep -qx edge $(RUNTIME)/running.snapshot && targets="hasura apisix"; grep -qx n8n $(RUNTIME)/running.snapshot && targets="$$targets n8n"; \
	[ -z "$$targets" ] && exit 0; \
	$(1) restart $$targets || exit 1; \
	for _ in $$(seq 1 60); do \
		$(1) exec -T hasura sh -c 'curl -sf -o /dev/null http://localhost:8080/healthz && curl -s -o /dev/null http://apisix:9080/' 2>/dev/null && exit 0; \
		sleep 2; \
	done; echo "hasura or apisix did not come back after restart" >&2; exit 1
endef

platform-up: gateway-sync
	$(call snapshot_running,$(COMPOSE))
	$(COMPOSE) up -d --build --wait postgres
	$(COMPOSE) run --rm platform-init
	$(COMPOSE) --profile tools run --rm --build migrate
	$(COMPOSE) run --rm platform-init
	$(COMPOSE) --profile tools run --rm -T --user "$$(id -u):$$(id -g)" dxos-cli catalog-sync >/dev/null
# gateway-sync writes the runtime route file in place (same inode), so later app routes reach APISIX without a restart.
	$(COMPOSE) up -d --build --wait postgres keycloak seaweedfs n8n hasura apisix clamav dxos-scanner mosquitto dxos-ingest dxos-lifecycle dxos-outbox ollama dxos-agent dxos-telegram dxos-zalo
	$(call restart_running,$(COMPOSE))
	$(COMPOSE) --profile tools run --rm ollama-init
	$(MAKE) apps-recreate

# gateway-sync flags an installed app (<id>.recreate) when it just made the app's gateway secret or added env_file to its
# compose file; a restart would not re-read the env file, so the container is recreated, then the flag is cleared. The image is built
# again too: an app installed before v1.24 runs an image whose code ignores the secret. The app's DXOS_PUBLIC_BASE_URL is the AUTH_URL the
# running web has (as ./dxos does), so a release stack's public address reaches the app although this command has no env file.
apps-recreate:
	@for flag in $(RUNTIME)/apps/*.recreate; do \
		[ -e "$$flag" ] || continue; id="$$(basename "$$flag" .recreate)"; \
		AUTH_URL="$${AUTH_URL:-$$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$$($(COMPOSE) ps -aq web | head -n 1)" 2>/dev/null | sed -n 's/^AUTH_URL=//p' | head -n 1)}" \
		$(COMPOSE) -f $(RUNTIME)/apps/$$id.compose.yml up -d --build --force-recreate --no-deps --wait app-$$id && rm -f "$$flag" || exit 1; \
	done

# Closed stage-demo data for TC, on top of `seed` (docs/dev-setup.md, "Demo sân khấu 10 phút"). Runs in the migrate tools image, so no host
# Node is needed. The web sources are copied from a read-only mount, so npm ci never touches the host's node_modules.
# Needs network for npm ci, and postgres and seaweedfs up (`make platform-up`).
DEMO_SEED_SCRIPT = set -e; export DATABASE_URL="$$(node /app/database-url.js)"; mkdir /tmp/web; \
	tar -C /web --exclude=node_modules --exclude=.next -cf - . | tar -C /tmp/web -xf -; cd /tmp/web; \
	npm ci --no-audit --no-fund --loglevel=error && npx prisma generate >/dev/null && npm run demo-seed
demo-seed:
	$(COMPOSE) --profile tools run --rm --build -v "$(CURDIR)/apps/web:/web:ro" --entrypoint sh migrate -c '$(DEMO_SEED_SCRIPT)'

# The base sample data of seed.ts (HTX, households, parcels, grades), for a fresh database only: seed.ts clears the journal
# entries and lots of its own parcels, so demo-up runs this only when HTX TC does not exist yet.
demo-base-seed:
	$(COMPOSE) --profile tools run --rm --build -v "$(CURDIR)/apps/web:/web:ro" --entrypoint sh migrate -c '$(subst npm run demo-seed,npm run seed,$(DEMO_SEED_SCRIPT))'

# The shrimp cooperative ST: installs shrimp-farm for ST only, seeds ponds, feedings and two lots, and publishes 24 hours of readings over
# MQTT (platform/demo/seed-shrimp.sh). Creates ST when the database has none (the base seed makes it too), needs mosquitto and dxos-ingest up, and an ST device
# in DXOS_MQTT_DEVICES. Safe to repeat.
demo-seed-shrimp: gateway-sync
	bash platform/demo/seed-shrimp.sh

# The dragon fruit cooperative BT: installs dragon-fruit for BT only, seeds the orchards, cycles, codes, prices and a sprayed fungicide of
# spec section 5, and publishes 24 hours of cold room readings over MQTT (platform/demo/seed-dragon-fruit.sh). Creates BT when the database
# has none, needs mosquitto and dxos-ingest up, and a BT device in DXOS_MQTT_DEVICES. Safe to repeat.
demo-seed-dragon-fruit: gateway-sync
	bash platform/demo/seed-dragon-fruit.sh

# The lychee cooperative LN: adds LN and its three households when the database has none, installs lychee-orchard for LN only and seeds the
# blocks, sprays, lots and an open US export batch (platform/demo/seed-lychee.sh). No sensors, so no MQTT. Safe to repeat.
demo-seed-lychee: gateway-sync
	bash platform/demo/seed-lychee.sh

# The rice cooperative MX: adds MX and its three households when the database has none, installs rice-coop for MX only and seeds plots,
# seasons, AWD readings, inputs and a harvest lot (platform/demo/seed-rice.sh). No sensors, so no MQTT. Safe to repeat.
demo-seed-rice: gateway-sync
	bash platform/demo/seed-rice.sh

# A year of realistic history for the demo cooperatives (TC and LB tea, ST shrimp, BT dragon fruit, LN lychee, MX rice): households, parcels,
# weighing, settlement, batches, lots, sales, weather. Dev and CI only, never the demo VPS. Safe to repeat (a cooperative that has it is skipped; refuses unless the caller sets DXOS_ALLOW_DEMO_DATA=1, as this target does);
# `make demo-data DEMO_DATA_ARGS=--reset` removes what it made. Run after the demo seeds (the cooperatives and their plugins must exist).
DEMO_DATA_ARGS ?=
demo-data:
	DXOS_ALLOW_DEMO_DATA=1 ./dxos demo data $(DEMO_DATA_ARGS)

# One command for a stage demo from the published images: the model files (checked by SHA-256), the release stack in the
# README order ("Bản phát hành"), the five TC demo accounts (./dxos demo accounts), the TC demo story, the LN lychee demo, the MX rice demo, the ST shrimp demo and the BT dragon fruit demo. Prebuilt images only (the shrimp-farm and dragon-fruit apps are built from
# their source on this machine, like every app ./dxos installs).
#   make demo-up OPENTEA_VERSION=1.46.0 [DEMO_PASSWORD=...]   (this checkout pulls dxos-outbox, so it needs 1.32.0 or later: an older release is started from its own checkout)
# docker/.env.local must hold the production secrets first (README). Without DEMO_PASSWORD the accounts keep their passwords.
RELEASE_COMPOSE = OPENTEA_VERSION=$(OPENTEA_VERSION) docker compose --env-file docker/.env.local -f docker/docker-compose.yml -f docker/docker-compose.release.yml -f docker/docker-compose.demo.yml
RELEASE_IMAGES := web disease-api postgres migrate dxos-scanner dxos-ingest dxos-lifecycle dxos-outbox dxos-agent dxos-telegram dxos-zalo
demo-up: gateway-sync
	@[ -n "$(OPENTEA_VERSION)" ] || { echo "Đặt OPENTEA_VERSION=X.Y.Z (một bản trên GitHub Releases), ví dụ: make demo-up OPENTEA_VERSION=1.46.0 (bản cũ hơn 1.32.0 phải chạy từ chính bản clone của nó: bản clone này kéo cả image dxos-outbox, không có ở bản cũ)" >&2; exit 1; }
	@[ -f docker/.env.local ] || { echo "Thiếu docker/.env.local: cp docker/.env.local.example docker/.env.local rồi điền secret (README, mục Bản phát hành)" >&2; exit 1; }
	bash download-model.sh
	$(RELEASE_COMPOSE) pull $(RELEASE_IMAGES)
	$(call snapshot_running,$(RELEASE_COMPOSE))
	$(RELEASE_COMPOSE) up -d --wait postgres
	$(RELEASE_COMPOSE) run --rm platform-init
	$(RELEASE_COMPOSE) --profile tools run --rm migrate
	$(RELEASE_COMPOSE) run --rm platform-init
	$(RELEASE_COMPOSE) up -d --no-build
	$(call restart_running,$(RELEASE_COMPOSE))
	$(RELEASE_COMPOSE) --profile tools run --rm ollama-init
	@if [ "$$($(RELEASE_COMPOSE) exec -T postgres psql -U agrimarket -d agrimarket -tAc "select count(*) from htx_profiles where htx_code='TC'")" = 0 ]; then $(MAKE) demo-base-seed; fi
	./dxos demo accounts $(if $(DEMO_PASSWORD),--password '$(DEMO_PASSWORD)')
	$(MAKE) demo-seed
	$(MAKE) demo-seed-lychee
	$(MAKE) demo-seed-rice
	$(MAKE) demo-seed-shrimp
	$(MAKE) demo-seed-dragon-fruit

# Rebuild or start web (and the disease service) on the generated route file, so apisix is not recreated on the base one.
web-up: gateway-sync
	$(COMPOSE) up -d --build --wait web disease-api

# Stop the web before `make platform-up` on a running install that upgrades across a schema move (CHANGELOG 1.30.0).
web-stop:
	$(COMPOSE) stop web

# Put the gateway back on the generated route file after a hand-typed compose command recreated it on the base one.
gateway-up: gateway-sync
	$(COMPOSE) up -d --no-deps apisix

# Tier 1 only: no web and no UI. The database is initialised and migrated like platform-up (init, migrate, init), then
# the platform services start; a first start has nothing to restart, so there is no restart step.
HEADLESS := keycloak seaweedfs hasura apisix mosquitto dxos-ingest dxos-lifecycle
up-headless: gateway-sync
	$(COMPOSE) up -d --build --wait postgres
	$(COMPOSE) run --rm platform-init
	$(COMPOSE) --profile tools run --rm --build migrate
	$(COMPOSE) run --rm platform-init
	$(COMPOSE) up -d --build --wait $(HEADLESS)

# A smaller stack. up-core: sign-in, dashboards, App Store and installed mini-apps (run `make platform-up` once first: it
# initialises and migrates the database). --no-deps with the services in start order: none of them depends on an optional one.
up-core: gateway-sync
	$(COMPOSE) up -d --no-deps --wait postgres keycloak hasura apisix web dxos-outbox

# One target per optional group; each starts only its own services (--no-deps: core is already up, and the
# dependencies inside a group are listed in start order). stop-extras stops exactly the union of these groups.
EXTRAS_DOCS := seaweedfs clamav dxos-scanner dxos-lifecycle
EXTRAS_SENSORS := mosquitto dxos-ingest
EXTRAS_AI := disease-api ollama
EXTRAS_VOICE := piper dxos-stt
EXTRAS_WORKFLOW := n8n
EXTRAS_CHAT := mattermost
EXTRAS_AGENT := dxos-agent dxos-telegram dxos-zalo

up-docs: gateway-sync
	$(COMPOSE) up -d --no-deps $(EXTRAS_DOCS)

up-sensors: gateway-sync
	$(COMPOSE) up -d --no-deps $(EXTRAS_SENSORS)

up-ai: gateway-sync
	$(COMPOSE) up -d --no-deps $(EXTRAS_AI)

# stt-init downloads the speech-to-text model into its volume when the file is missing or wrong, and does nothing otherwise.
up-voice: gateway-sync
	$(COMPOSE) --profile tools run --rm stt-init
	$(COMPOSE) up -d --no-deps $(EXTRAS_VOICE)

# Word error rate and time per file of each Whisper model on the cooperative's own recordings: make stt-measure DIR=<folder
# of .ogg files, each with a .txt transcript>. It restarts dxos-stt on each model and ends on the default one.
STT_MODELS := base small medium
stt-measure:
	@test -n "$(DIR)" -a -d "$(DIR)" || { echo "usage: make stt-measure DIR=<folder of .ogg files with .txt transcripts>" >&2; exit 1; }
	@for model in $(STT_MODELS); do \
		DXOS_STT_MODEL=$$model $(COMPOSE) --profile tools run --rm stt-init && \
		DXOS_STT_MODEL=$$model $(COMPOSE) up -d --no-deps --force-recreate --wait dxos-stt && \
		DXOS_STT_MODEL=$$model $(COMPOSE) run --rm -T --no-deps -e DXOS_STT_MODEL=$$model -v "$$(cd "$(DIR)" && pwd):/recordings:ro" --entrypoint python dxos-telegram -m dxos_telegram.stt_measure /recordings || exit 1; \
	done; $(COMPOSE) up -d --no-deps --force-recreate dxos-stt

# Also subscribes n8n to the notification event (idempotent), but only once the new mattermost-push is imported and published:
# before that n8n gives 404 for the webhook and every notification would end as a failure and an alert. The check asks the n8n CLI
# (it runs nothing): the workflow is active and the stored copy has the webhook path outbox-notification (an old copy has none).
# It reads what is stored, not what the running n8n registered: after publishing from the CLI, n8n must be restarted before the
# webhook exists, which is why the hint says to restart it and then run this target again.
# Without it the subscription is skipped, the schedule (every 15 minutes) still pushes, and the way to import it is printed.
up-workflow: gateway-sync
	$(COMPOSE) up -d --no-deps $(EXTRAS_WORKFLOW)
	@i=0; until $(COMPOSE) exec -T n8n sh -c 'n8n list:workflow --active=true --onlyId | grep -qx mattermost-push-wf && n8n export:workflow --id=mattermost-push-wf | grep -q outbox-notification'; do \
		i=$$((i+1)); \
		if [ $$i -ge 10 ]; then \
			echo "Workflow mattermost-push mới (có webhook outbox-notification) chưa được nhập và bật trong n8n nên chưa đăng ký n8n nhận sự kiện (Mattermost vẫn được đẩy theo lịch 15 phút). Nhập và bật: docker cp workflows/mattermost-push.json opentea-n8n:/tmp/ && docker exec opentea-n8n n8n import:workflow --input=/tmp/mattermost-push.json && docker exec opentea-n8n n8n publish:workflow --id=mattermost-push-wf. Sau khi bật bằng CLI phải khởi động lại n8n (docker compose -f docker/docker-compose.yml restart n8n) thì webhook mới được đăng ký; rồi chạy lại make up-workflow." >&2; \
			exit 0; \
		fi; \
		sleep 3; \
	done; \
	./dxos events subscribe n8n-notifications core.notification.created http://n8n:5678/webhook/outbox-notification

up-chat: gateway-sync
	@# postgres-init.sql creates the database only on a fresh volume, so an older stack gets it here (idempotent).
	@$(COMPOSE) exec -T postgres psql -U agrimarket -d agrimarket -tAc "select 1 from pg_database where datname='mattermost'" | grep -q 1 \
		|| $(COMPOSE) exec -T postgres psql -U agrimarket -d agrimarket -c "create database mattermost"
	$(COMPOSE) up -d --no-deps $(EXTRAS_CHAT)

up-agent: gateway-sync
	$(COMPOSE) up -d --no-deps $(EXTRAS_AGENT)

# Stop, never down: containers, volumes and data stay; the matching up-<group> starts them again.
# dxos-outbox is core and keeps running; n8n is stopped, so its subscription goes too (otherwise every notification would
# retry against a stopped n8n and end as an alert). The leading '-' keeps a missing database from failing the stop.
stop-extras:
	-./dxos events unsubscribe n8n-notifications
	$(COMPOSE) stop $(EXTRAS_DOCS) $(EXTRAS_SENSORS) $(EXTRAS_AI) $(EXTRAS_VOICE) $(EXTRAS_WORKFLOW) $(EXTRAS_CHAT) $(EXTRAS_AGENT)

platform-smoke:
	bash platform/tests/smoke-platform.sh

# Needs a seeded stack after platform-smoke (its fixture household hh_tc_1 guides the tea-tour); installs and removes
# tea-tour and the CLI fixtures, installs hello, re-runs platform-up, removes it, then runs platform-smoke.
apps-smoke:
	bash platform/tests/smoke-apps.sh

platform-down:
	$(COMPOSE) down

up: gateway-sync
	$(COMPOSE) up -d

down:
	$(COMPOSE) down

build:
	$(COMPOSE) build

test:
	cd apps/web && npm test -- --ci

lint:
	cd apps/web && npm run lint
	actionlint
	bash scripts/appkit-sync.sh --check
	bash scripts/sdk-sync.sh --check
	python3 scripts/realm-production.py --check

# Runs every agent scenario suite with one provider and appends the table to docs/benchmark.md (how to run it is there).
.PHONY: benchmark
benchmark:
	uv run --no-project --python 3.12 platform/agent/benchmark.py --provider $(or $(PROVIDER),replay) $(if $(MODEL),--model $(MODEL))

# The mini-app factory's build image (plan M13). DXOS_BUILDER_TOOLS = codex-cli (default), claude-code or both.
builder-image:
	bash platform/builder/build-image.sh

# Copy platform/appkit/appkit.py and kit.html into every app that uses the kit.
appkit-sync:
	bash scripts/appkit-sync.sh

# Copy the manifest schema, dxos-app.css and the core version into the dxos-cli package data (run after a core version bump).
.PHONY: sdk-sync
sdk-sync:
	bash scripts/sdk-sync.sh

# Adds the public PKCE client of the Android app to a running realm (a new machine gets it from the realm file).
# Runs kcadm inside the keycloak container with the container's own admin variables; creates the client only when it is missing.
mobile-client:
	$(COMPOSE) exec -T keycloak sh -c ' \
	  set -e; K=/opt/keycloak/bin/kcadm.sh; \
	  $$K config credentials --server http://localhost:8080 --realm master --user "$$KEYCLOAK_ADMIN" --password "$$KEYCLOAK_ADMIN_PASSWORD" >/dev/null; \
	  if [ -n "$$($$K get clients -r agrimarket -q clientId=dxos-mobile --fields id --format csv --noquotes)" ]; then echo "dxos-mobile already exists"; exit 0; fi; \
	  $$K create clients -r agrimarket -s clientId=dxos-mobile -s enabled=true -s publicClient=true -s protocol=openid-connect \
	    -s standardFlowEnabled=true -s implicitFlowEnabled=false -s directAccessGrantsEnabled=false -s serviceAccountsEnabled=false \
	    -s "redirectUris=[\"vn.opentea.dxos.tour:/oauth2redirect\",\"vn.opentea.hubmobile:/oauth2redirect\"]" \
	    -s "defaultClientScopes=[\"web-origins\",\"acr\",\"profile\",\"roles\",\"email\",\"dx-os-core\"]" \
	    -s "optionalClientScopes=[]" \
	    -s "attributes.\"pkce.code.challenge.method\"=S256"; \
	  echo "dxos-mobile created"'

# Adds the public device-grant client of the MCP bridge to a running realm (a new machine gets it from the realm file).
# Creates the client when it is missing; when it exists, makes sure the device grant is switched on.
mcp-client:
	$(COMPOSE) exec -T keycloak sh -c ' \
	  set -e; K=/opt/keycloak/bin/kcadm.sh; \
	  $$K config credentials --server http://localhost:8080 --realm master --user "$$KEYCLOAK_ADMIN" --password "$$KEYCLOAK_ADMIN_PASSWORD" >/dev/null; \
	  ID=$$($$K get clients -r agrimarket -q clientId=dxos-mcp --fields id --format csv --noquotes); \
	  if [ -n "$$ID" ]; then $$K update clients/$$ID -r agrimarket -s "attributes.\"oauth2.device.authorization.grant.enabled\"=true"; echo "dxos-mcp updated"; exit 0; fi; \
	  $$K create clients -r agrimarket -s clientId=dxos-mcp -s enabled=true -s publicClient=true -s protocol=openid-connect \
	    -s standardFlowEnabled=false -s implicitFlowEnabled=false -s directAccessGrantsEnabled=false -s serviceAccountsEnabled=false \
	    -s "defaultClientScopes=[\"web-origins\",\"acr\",\"profile\",\"roles\",\"email\",\"dx-os-core\"]" \
	    -s "optionalClientScopes=[]" \
	    -s "attributes.\"oauth2.device.authorization.grant.enabled\"=true"; \
	  echo "dxos-mcp created"'
