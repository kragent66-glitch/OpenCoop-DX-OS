# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Static checks of the gateway and compose files, for settings the smoke test only sees on a running stack."""
import os
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
GATEWAY = ROOT / "platform" / "gateway" / "apisix.yaml"
COMPOSE = ROOT / "docker" / "docker-compose.yml"
RELEASE = ROOT / "docker" / "docker-compose.release.yml"


class ComposeLoader(yaml.SafeLoader):
    """Compose override files use !reset tags, which plain YAML does not know."""


ComposeLoader.add_multi_constructor("!", lambda loader, suffix, node: None)


def load_document(path):
    return yaml.load(path.read_text(encoding="utf-8"), Loader=ComposeLoader)


def load_compose(path):
    return load_document(path)["services"]


def load_routes():
    return {route["id"]: route for route in yaml.safe_load(GATEWAY.read_text(encoding="utf-8"))["routes"]}


def test_user_routes_refuse_agent_telegram_and_staff_tokens():
    routes = load_routes()
    for route_id in ("workflow", "disease", "llm-chat"):
        schema = routes[route_id]["plugins"]["openid-connect"]["claim_schema"]
        assert schema["properties"]["realm_access"]["properties"]["roles"] == {
            "not": {"contains": {"enum": ["agent", "telegram", "zalo", "staff-sync", "web-service"]}}
        }, route_id


def test_staff_route_needs_a_staff_client_with_the_role_and_a_cooperative():
    route = load_routes()["internal-staff"]
    assert route["uri"] == "/api/internal/staff/*"
    assert route["priority"] == 10
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert "htx_code" in schema["required"]
    assert schema["properties"]["azp"]["pattern"] == "^dxos-staff-[a-z0-9_-]{1,20}$"
    assert schema["properties"]["realm_access"]["properties"]["roles"]["contains"] == {"enum": ["staff-sync"]}
    assert schema["properties"]["htx_code"]["pattern"] == "^[A-Z0-9_-]{1,20}$"
    assert route["plugins"]["limit-count"]["key"] == "$http_authorization"
    assert "X-Dxos-Gateway" in route["plugins"]["proxy-rewrite"]["headers"]["set"]


def test_agent_and_telegram_tokens_cannot_use_the_staff_route():
    routes = load_routes()
    staff = routes["internal-staff"]["plugins"]["openid-connect"]["claim_schema"]["properties"]
    agent = routes["internal-agent"]["plugins"]["openid-connect"]["claim_schema"]["properties"]
    assert staff["azp"]["pattern"] != agent["azp"]["pattern"]
    assert staff["realm_access"]["properties"]["roles"]["contains"] != agent["realm_access"]["properties"]["roles"]["contains"]


def test_telegram_route_needs_the_relay_client_and_role_on_the_internal_port():
    route = load_routes()["internal-telegram"]
    assert route["uri"] == "/api/internal/telegram/*"
    assert route["vars"] == [["server_port", "==", "9081"]]
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert schema["properties"]["azp"] == {"enum": ["dxos-telegram"]}
    assert schema["properties"]["realm_access"]["properties"]["roles"]["contains"] == {"enum": ["telegram"]}
    assert route["plugins"]["limit-count"]["key"] == "$http_authorization"
    assert "X-Dxos-Gateway" in route["plugins"]["proxy-rewrite"]["headers"]["set"]


def test_zalo_route_needs_the_relay_client_and_role_on_the_internal_port():
    route = load_routes()["internal-zalo"]
    assert route["uri"] == "/api/internal/zalo/*"
    assert route["vars"] == [["server_port", "==", "9081"]]
    assert route["upstream_id"] == "web"
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert schema["required"] == ["aud", "azp", "realm_access"]
    assert schema["properties"]["azp"] == {"enum": ["dxos-zalo"]}
    assert schema["properties"]["aud"]["anyOf"][0] == {"enum": ["dx-os-core"]}
    assert schema["properties"]["realm_access"]["properties"]["roles"]["contains"] == {"enum": ["zalo"]}
    limit = route["plugins"]["limit-count"]
    assert (limit["count"], limit["time_window"], limit["key"]) == (120, 60, "$http_authorization")
    assert "X-Dxos-Gateway" in route["plugins"]["proxy-rewrite"]["headers"]["set"]


def _plugin_names(node):
    """Every plugin named under a route's or a global rule's `plugins:` mapping."""
    return set(node.get("plugins", {}))


def test_every_plugin_the_gateway_routes_name_is_loaded_by_apisix():
    # config.yaml's `plugins:` list replaces APISIX's default list; a route naming a plugin missing from it is silently dropped.
    document = yaml.safe_load(GATEWAY.read_text(encoding="utf-8"))
    named = set()
    for node in document.get("routes", []) + document.get("global_rules", []):
        named |= _plugin_names(node)
    loaded = set(yaml.safe_load((GATEWAY.parent / "config.yaml").read_text(encoding="utf-8"))["plugins"])
    assert named, "no plugin found: the test reads the wrong shape"
    assert named <= loaded, f"not loaded by config.yaml: {sorted(named - loaded)}"
    assert "client-control" in loaded


def test_the_release_and_public_overrides_do_not_replace_the_apisix_config():
    for path in (RELEASE, ROOT / "docker" / "docker-compose.public.yml"):
        apisix = load_compose(path).get("apisix", {})
        assert not [v for v in apisix.get("volumes", []) if "config.yaml" in str(v)], path.name


def test_zalo_webhook_route_is_public_post_only_rate_limited_and_size_capped():
    route = load_routes()["zalo-webhook"]
    assert route["uri"] == "/api/public/zalo/webhook"
    assert route["methods"] == ["POST"]
    assert route["upstream_id"] == "web"
    assert "openid-connect" not in route["plugins"]  # the signature is the credential, not a token
    assert "vars" not in route  # reachable on the public port, unlike the internal routes
    assert route["plugins"]["limit-count"] == {"count": 120, "time_window": 60, "key": "remote_addr", "rejected_code": 429}
    assert route["plugins"]["client-control"] == {"max_body_size": 65536}


def test_zalo_and_telegram_routes_do_not_accept_each_others_tokens():
    routes = load_routes()
    zalo = routes["internal-zalo"]["plugins"]["openid-connect"]["claim_schema"]["properties"]
    telegram = routes["internal-telegram"]["plugins"]["openid-connect"]["claim_schema"]["properties"]
    assert zalo["azp"] != telegram["azp"]
    assert zalo["realm_access"]["properties"]["roles"]["contains"] != telegram["realm_access"]["properties"]["roles"]["contains"]


def test_web_disease_route_takes_only_the_web_service_client_on_the_internal_port():
    route = load_routes()["internal-web-disease"]
    assert route["uri"] == "/api/internal/web/disease/*"
    assert route["upstream_id"] == "disease" and route["methods"] == ["POST"]
    assert route["vars"] == [["server_port", "==", "9081"]]
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert schema["required"] == ["aud", "azp", "realm_access"]
    assert schema["properties"]["azp"] == {"enum": ["dxos-web-service"]}
    assert schema["properties"]["aud"]["anyOf"][0] == {"enum": ["dx-os-core"]}
    assert schema["properties"]["realm_access"]["properties"]["roles"]["contains"] == {"enum": ["web-service"]}
    assert route["plugins"]["proxy-rewrite"]["regex_uri"] == ["^/api/internal/web/disease/(.*)", "/$1"]
    assert route["plugins"]["limit-count"]["key"] == "$http_authorization"


def test_web_disease_route_is_not_served_on_the_public_port_and_has_no_user_route_twin():
    routes = load_routes()
    assert routes["internal-web-disease"]["vars"] == [["server_port", "==", "9081"]]
    assert routes["disease"]["uri"] == "/api/ai/disease/*" and "web-service" in str(routes["disease"]["plugins"]["openid-connect"]["claim_schema"])


def test_agent_route_refuses_telegram_tokens_by_claims():
    # The agent route requires htx_code and the agent role; a relay token has neither.
    schema = load_routes()["internal-agent"]["plugins"]["openid-connect"]["claim_schema"]
    assert "htx_code" in schema["required"]


def test_llm_chat_stays_reachable_on_the_internal_port():
    # The web chatbot calls it through CORE_GATEWAY_URL (apisix:9081), so it must not be limited to 9080.
    assert "vars" not in load_routes()["llm-chat"]


def test_internal_agent_route_has_its_own_budget_per_token():
    limit = load_routes()["internal-agent"]["plugins"]["limit-count"]
    assert limit == {
        "count": 120,
        "time_window": 60,
        "key_type": "var_combination",
        "key": "$http_authorization",
        "rejected_code": 429,
    }


def run_release_wrapper(service, **secrets):
    svc = load_compose(RELEASE)[service]
    # Compose escapes $ as $$; the wrapper's exec is swapped for echo so the test can see the decision.
    script = svc["entrypoint"][2].replace("$$", "$").replace("exec ", "echo started ")
    env = {"PATH": os.environ["PATH"], "DXOS_TELEGRAM_CALLBACK_KEY": "long-random-value", **secrets}
    return subprocess.run(["/bin/sh", "-c", script, "sh", "true"], capture_output=True, text=True, env=env)


@pytest.mark.parametrize("service", ["web", "apisix"])
def test_release_refuses_empty_or_dev_gateway_secret(service):
    svc = load_compose(RELEASE)[service]
    assert svc["environment"]["DXOS_INTERNAL_GATEWAY_SECRET"].startswith("${DXOS_INTERNAL_GATEWAY_SECRET:?")
    refused = run_release_wrapper(service, DXOS_INTERNAL_GATEWAY_SECRET="dev-internal-gateway-secret")
    assert refused.returncode == 1 and "Refusing to start" in refused.stderr and "started" not in refused.stdout
    started = run_release_wrapper(service, DXOS_INTERNAL_GATEWAY_SECRET="long-random-value")
    assert started.returncode == 0 and "started" in started.stdout


@pytest.mark.parametrize("value", ["dev-telegram-callback-key", ""])
def test_release_web_refuses_the_dev_or_empty_telegram_callback_key(value):
    svc = load_compose(RELEASE)["web"]
    assert svc["environment"]["DXOS_TELEGRAM_CALLBACK_KEY"].startswith("${DXOS_TELEGRAM_CALLBACK_KEY:?")
    refused = run_release_wrapper("web", DXOS_INTERNAL_GATEWAY_SECRET="long-random-value", DXOS_TELEGRAM_CALLBACK_KEY=value)
    assert refused.returncode == 1 and "DXOS_TELEGRAM_CALLBACK_KEY" in refused.stderr and "started" not in refused.stdout


def example_client_secret():
    for line in (ROOT / "docker" / ".env.local.example").read_text(encoding="utf-8").splitlines():
        if line.startswith("KEYCLOAK_CLIENT_SECRET="):
            return line.split("=", 1)[1]
    raise AssertionError("KEYCLOAK_CLIENT_SECRET missing from docker/.env.local.example")


def run_keycloak_guard(secret, **extra):
    return run_release_wrapper("keycloak", KEYCLOAK_ADMIN_PASSWORD="a-Strong-Pass-1", KEYCLOAK_CLIENT_SECRET=secret, **extra)


@pytest.mark.parametrize("secret", ["", "EXAMPLE"])
def test_release_keycloak_refuses_an_empty_or_example_client_secret(secret):
    refused = run_keycloak_guard(example_client_secret() if secret else secret)
    assert refused.returncode == 1 and "KEYCLOAK_CLIENT_SECRET" in refused.stderr and "started" not in refused.stdout


def test_release_keycloak_starts_with_a_strong_secret_and_the_example_only_on_a_demo_stack():
    assert "started" in run_keycloak_guard("test-secret-not-real-0123456789").stdout
    assert "started" not in run_keycloak_guard(example_client_secret()).stdout
    demo = run_keycloak_guard(example_client_secret(), DXOS_DEMO_REALM="1")
    assert demo.returncode == 0 and "started" in demo.stdout


def test_release_keycloak_guard_example_matches_the_env_example():
    # The guard hard-codes the published example value; it must follow the file operators copy.
    guard = "\n".join(load_compose(RELEASE)["keycloak"]["entrypoint"])
    assert f'""|{example_client_secret()})' in guard


def test_release_keycloak_does_not_trust_forwarded_headers_by_itself():
    # Release alone publishes 8080 on every interface; only the public overlay (127.0.0.1 bind) sets it.
    assert "KC_PROXY_HEADERS" not in load_compose(RELEASE)["keycloak"]["environment"]


DEV_ZALO_TOKEN_KEY = "6465762d7a616c6f2d746f6b656e2d6b65792d6e6f742d666f722d70726f6421"


def test_zalo_token_key_has_a_dev_default_that_never_reaches_a_release():
    assert load_compose(COMPOSE)["web"]["environment"]["DXOS_ZALO_TOKEN_KEY"] == "${DXOS_ZALO_TOKEN_KEY:-" + DEV_ZALO_TOKEN_KEY + "}"
    # Zalo is optional, so a release may run without the key, but never with the public dev one.
    assert load_compose(RELEASE)["web"]["environment"]["DXOS_ZALO_TOKEN_KEY"] == "${DXOS_ZALO_TOKEN_KEY:-}"
    ok = {"DXOS_INTERNAL_GATEWAY_SECRET": "long-random-value"}
    refused = run_release_wrapper("web", **ok, DXOS_ZALO_TOKEN_KEY=DEV_ZALO_TOKEN_KEY)
    assert refused.returncode == 1 and "DXOS_ZALO_TOKEN_KEY" in refused.stderr and "started" not in refused.stdout
    for value in ("", "a" * 64):
        started = run_release_wrapper("web", **ok, DXOS_ZALO_TOKEN_KEY=value)
        assert started.returncode == 0 and "started" in started.stdout


def test_telegram_credentials_are_separate_volumes_mounted_read_only():
    doc = load_document(COMPOSE)
    services, volumes = doc["services"], doc["volumes"]
    assert "dxos-telegram-env:/run/dxos-telegram:ro" in services["dxos-telegram"]["volumes"]
    assert "dxos-web-env:/run/dxos-web:ro" in services["web"]["volumes"]
    helper = services["dxos-telegram-env"]
    assert helper["profiles"] == ["tools"] and helper["user"] == "0:0" and helper["network_mode"] == "none"
    assert helper["volumes"] == ["dxos-telegram-env:/run/dxos-telegram", "dxos-web-env:/run/dxos-web"]
    assert {"dxos-telegram-env", "dxos-web-env"} <= set(volumes)


def test_telegram_stub_is_test_only_and_loopback_published():
    stub = load_compose(COMPOSE)["dxos-telegram-stub"]
    assert stub["profiles"] == ["telegram-test"]
    assert stub["ports"] == ["127.0.0.1:8081:8081"]
    assert "dxos-telegram-stub" not in load_compose(RELEASE)


def test_relay_token_is_passed_from_the_operator_environment_only():
    env = load_compose(COMPOSE)["dxos-telegram"]["environment"]
    assert env["TELEGRAM_BOT_TOKEN"] == "${TELEGRAM_BOT_TOKEN:-}"
    assert env["DXOS_GATEWAY_URL"] == "http://apisix:9081"


@pytest.mark.parametrize("service", ["dxos-agent", "dxos-telegram"])
def test_agent_containers_are_hardened(service):
    svc = load_compose(COMPOSE)[service]
    assert svc["read_only"] is True
    assert svc["tmpfs"] == ["/tmp:size=16m,mode=1777"]
    assert svc["cap_drop"] == ["ALL"]
    assert svc["security_opt"] == ["no-new-privileges:true"]
    assert svc["pids_limit"] == 64
    assert svc["cpus"] == "0.5"
    # The healthcheck heartbeat lives in /tmp, which stays writable through the tmpfs.
    assert f"/tmp/{service}.heartbeat" in svc["healthcheck"]["test"][3]


def test_every_init_script_is_mounted_into_fresh_databases():
    # Postgres runs only what is mounted in docker-entrypoint-initdb.d; platform-init applies the whole directory.
    init = sorted(path.name for path in (ROOT / "platform" / "postgres" / "init").glob("*.sql"))
    mounts = load_compose(COMPOSE)["postgres"]["volumes"]
    for name in init:
        assert f"../platform/postgres/init/{name}:/docker-entrypoint-initdb.d/{name}" in mounts, name


def test_agent_credentials_live_in_a_named_volume_written_by_a_root_helper():
    doc = load_document(COMPOSE)
    assert "dxos-agent-env:/run/dxos-agent:ro" in doc["services"]["dxos-agent"]["volumes"]
    helper = doc["services"]["dxos-agent-env"]
    assert helper["profiles"] == ["tools"] and helper["user"] == "0:0" and helper["network_mode"] == "none"
    assert helper["volumes"] == ["dxos-agent-env:/run/dxos-agent"]
    assert "dxos-agent-env" in doc["volumes"]


def test_release_pulls_the_telegram_helper_from_the_registry():
    helper = load_compose(RELEASE)["dxos-telegram-env"]
    assert helper["image"].startswith("${OPENTEA_IMAGE_PREFIX:-ghcr.io/maiychrus25/opentea-dx-os}-telegram:")
    assert helper["build"] is None


def test_release_pulls_the_agent_helper_from_the_registry():
    helper = load_compose(RELEASE)["dxos-agent-env"]
    assert helper["image"].startswith("${OPENTEA_IMAGE_PREFIX:-ghcr.io/maiychrus25/opentea-dx-os}-agent:")
    assert helper["build"] is None


def test_llm_stub_is_test_only_loopback_published_and_hardened():
    stub = load_compose(COMPOSE)["llm-test-stub"]
    assert stub["profiles"] == ["llm-test"]
    assert stub["ports"] == ["127.0.0.1:8082:8082"]
    assert stub["read_only"] is True and stub["cap_drop"] == ["ALL"]
    assert stub["volumes"] == ["../platform/tests/stub_llm.py:/app/stub_llm.py:ro"]
    assert "llm-test-stub" not in load_compose(RELEASE)


PROVIDER_KEYS = ("ANTHROPIC_API_KEY", "OPENAI_API_KEY")


def environment_of(svc):
    env = svc.get("environment") or {}
    if isinstance(env, list):
        return dict(item.split("=", 1) if "=" in item else (item, None) for item in env)
    return env


def test_provider_keys_reach_only_the_agent_container():
    services = load_compose(COMPOSE)
    agent_env = environment_of(services["dxos-agent"])
    assert agent_env["ANTHROPIC_API_KEY"] == "${ANTHROPIC_API_KEY:-}"
    assert agent_env["OPENAI_API_KEY"] == "${OPENAI_API_KEY:-}"
    for name, svc in services.items():
        if name == "dxos-agent":
            continue
        env = environment_of(svc)
        for key in PROVIDER_KEYS:
            assert env.get(key) in (None, ""), (name, key)  # no service gets a real key from its environment
        if svc.get("env_file"):  # env_file loads .env.local, which may hold the keys: blank them here
            for key in PROVIDER_KEYS:
                assert key in env, (name, key)


def test_env_example_lists_the_provider_keys_empty():
    lines = (ROOT / "docker" / ".env.local.example").read_text(encoding="utf-8").splitlines()
    assert "ANTHROPIC_API_KEY=" in lines and "OPENAI_API_KEY=" in lines


def test_campaign_items_follow_their_proposal_on_delete():
    # The earlier smokes delete their proposals at cleanup; A9 may have put them in a campaign by then (M7 CI).
    import re
    sources = [
        ROOT / "platform/postgres/init/08-agent.sql",
        ROOT / "apps/web/prisma/migrations/20261126180000_daily_campaigns/migration.sql",
    ]
    for path in sources:
        text = path.read_text(encoding="utf-8")
        assert re.search(r"proposal_id\s+uuid\s+NOT NULL REFERENCES platform\.agent_proposals\(id\) ON DELETE CASCADE", text), path


def test_mcp_route_takes_only_the_bridge_client_and_no_service_role():
    route = load_routes()["mcp"]
    assert route["uri"] == "/api/mcp/*"
    assert route["upstream_id"] == "web"
    assert route["methods"] == ["GET", "POST"]
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert schema["properties"]["azp"] == {"enum": ["dxos-mcp"]}
    assert schema["properties"]["aud"]["anyOf"][0] == {"enum": ["dx-os-core"]}
    assert schema["properties"]["realm_access"]["properties"]["roles"] == {
        "not": {"contains": {"enum": ["agent", "telegram", "zalo", "staff-sync", "web-service"]}}
    }


def test_mcp_route_is_on_the_public_port():
    # Like the other user routes it has no server_port filter, so the browser-facing port serves it.
    assert "vars" not in load_routes()["mcp"]


def test_mcp_client_target_creates_the_device_grant_client_idempotently():
    text = (ROOT / "Makefile").read_text(encoding="utf-8")
    target = text[text.index("\nmcp-client:") :]
    assert "clientId=dxos-mcp" in target and "clients -r agrimarket" in target
    assert 'oauth2.device.authorization.grant.enabled\\"=true' in target
    assert "dxos-mcp updated" in target and "dxos-mcp created" in target


def test_mini_app_settings_reach_the_web_and_the_relay_but_the_token_never_reaches_the_web():
    services = load_compose(COMPOSE)
    assert "DXOS_TELEGRAM_WEBAPP_KEY" in services["web"]["environment"]
    assert "TELEGRAM_BOT_TOKEN" not in services["web"]["environment"]
    assert "DXOS_WEB_PUBLIC_URL" in services["dxos-telegram"]["environment"]


def test_stt_service_is_pinned_private_and_in_the_voice_group():
    services = load_compose(COMPOSE)
    stt = services["dxos-stt"]
    assert stt["image"].startswith("ghcr.io/ggml-org/whisper.cpp:main-") and len(stt["image"].rsplit("main-", 1)[1]) == 40
    assert "ports" not in stt and stt["networks"] == ["agrimarket-net"]
    assert stt["mem_limit"] == "2g" and stt["read_only"] is True and stt["cap_drop"] == ["ALL"]
    assert "/models/ggml-${DXOS_STT_MODEL:-small}.bin -l vi --convert" in stt["command"][0]
    assert stt["volumes"] == ["stt_models:/models:ro"]
    assert "stt_models" in load_document(COMPOSE)["volumes"]
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "EXTRAS_VOICE := piper dxos-stt" in makefile


def test_whisper_services_ask_for_the_only_platform_the_image_has():
    # The whisper.cpp image is linux/amd64 only; without this, `make up-voice` stops on an Apple Silicon host before piper starts.
    services = load_compose(COMPOSE)
    assert services["dxos-stt"]["platform"] == "linux/amd64" and services["stt-init"]["platform"] == "linux/amd64"
    assert "platform" not in services["piper"]


def test_stt_init_checks_the_model_digest_in_the_tools_profile():
    init = load_compose(COMPOSE)["stt-init"]
    assert init["profiles"] == ["tools"] and init["image"] == load_compose(COMPOSE)["dxos-stt"]["image"]
    script = init["entrypoint"][-1]
    for model in ("base", "small", "medium"):
        assert f"{model}) sha=" in script
    assert "sha256sum -c" in script and "huggingface.co/ggerganov/whisper.cpp/resolve/" in script and "/resolve/main/" not in script


def test_relay_gets_the_stt_url_with_the_internal_default():
    assert load_compose(COMPOSE)["dxos-telegram"]["environment"]["DXOS_STT_URL"] == "${DXOS_STT_URL:-http://dxos-stt:8080}"
    assert "DXOS_STT_URL" not in load_compose(COMPOSE)["web"]["environment"]


def test_stt_stub_is_test_only_loopback_published_and_takes_the_stt_alias():
    stub = load_compose(COMPOSE)["stt-test-stub"]
    # The relay posts to the port of its default DXOS_STT_URL; the stub takes the dxos-stt name, so it must listen there.
    relay_default = load_compose(COMPOSE)["dxos-telegram"]["environment"]["DXOS_STT_URL"]
    port = relay_default.rsplit(":", 1)[1].rstrip("}")
    assert port == "8080"
    assert stub["profiles"] == ["stt-test"] and stub["ports"] == [f"127.0.0.1:8083:{port}"]
    assert stub["environment"]["DXOS_STT_STUB_PORT"] == port
    assert stub["read_only"] is True and stub["cap_drop"] == ["ALL"] and stub["user"] == "65534:65534"
    assert stub["networks"] == {"agrimarket-net": {"aliases": ["dxos-stt"]}}
    assert "stt-test-stub" not in load_compose(RELEASE)


def test_only_the_staff_route_is_internal_and_served_on_the_public_port():
    # The staff app runs outside the compose network (D14); the agent and relay routes stay on 9081 only.
    routes = load_routes()
    assert "vars" not in routes["internal-staff"]
    for route_id in ("internal-agent", "internal-agent-llm", "internal-telegram", "internal-web-disease", "internal-apps"):
        assert routes[route_id]["vars"] == [["server_port", "==", "9081"]], route_id


def test_apps_route_takes_a_user_token_on_the_internal_port_and_refuses_service_tokens():
    route = load_routes()["internal-apps"]
    assert route["uri"] == "/api/internal/apps/*"
    assert route["vars"] == [["server_port", "==", "9081"]]
    schema = route["plugins"]["openid-connect"]["claim_schema"]
    assert schema == load_routes()["workflow"]["plugins"]["openid-connect"]["claim_schema"]
    assert schema["properties"]["realm_access"]["properties"]["roles"]["not"]["contains"]["enum"] == ["agent", "telegram", "zalo", "staff-sync", "web-service"]
    assert route["plugins"]["limit-count"]["count"] == 120 and route["plugins"]["limit-count"]["key"] == "$http_authorization"
    assert "X-Dxos-Gateway" in route["plugins"]["proxy-rewrite"]["headers"]["set"]


def test_zalo_credentials_live_in_their_own_volume_written_by_a_root_helper():
    doc = load_document(COMPOSE)
    assert doc["services"]["dxos-zalo"]["volumes"] == ["dxos-zalo-env:/run/dxos-zalo:ro"]
    helper = doc["services"]["dxos-zalo-env"]
    assert helper["profiles"] == ["tools"] and helper["user"] == "0:0" and helper["network_mode"] == "none"
    assert helper["volumes"] == ["dxos-zalo-env:/run/dxos-zalo"]
    assert "dxos-zalo-env" in doc["volumes"]


def test_zalo_stub_is_test_only_and_loopback_published_on_8084():
    stub = load_compose(COMPOSE)["dxos-zalo-stub"]
    assert stub["profiles"] == ["zalo-test"]
    assert stub["ports"] == ["127.0.0.1:8084:8084"]
    assert "dxos-zalo-stub" not in load_compose(RELEASE)


def test_zalo_relay_reaches_the_web_on_the_internal_port_and_takes_app_keys_from_the_operator():
    env = load_compose(COMPOSE)["dxos-zalo"]["environment"]
    assert env["DXOS_GATEWAY_URL"] == "http://apisix:9081"
    assert env["ZALO_API_BASE"].startswith("${ZALO_API_BASE:-")
    assert env["ZALO_APP_ID"] == "${ZALO_APP_ID:-}" and env["ZALO_APP_SECRET"] == "${ZALO_APP_SECRET:-}"
    assert "ZALO_APP_SECRET" not in load_compose(COMPOSE)["web"]["environment"]


def test_zalo_container_is_hardened_and_started_with_the_agent_extras():
    svc = load_compose(COMPOSE)["dxos-zalo"]
    assert svc["mem_limit"] == "128m" and svc["read_only"] is True and svc["cap_drop"] == ["ALL"]
    assert svc["tmpfs"] == ["/tmp:size=16m,mode=1777"] and svc["pids_limit"] == 64 and svc["cpus"] == "0.5"
    assert "/tmp/dxos-zalo.heartbeat" in svc["healthcheck"]["test"][3]
    makefile = (ROOT / "Makefile").read_text()
    assert "EXTRAS_AGENT := dxos-agent dxos-telegram dxos-zalo" in makefile


def test_release_pulls_the_zalo_service_and_helper_from_the_registry():
    release = load_compose(RELEASE)
    for name in ("dxos-zalo", "dxos-zalo-env"):
        assert release[name]["image"].startswith("${OPENTEA_IMAGE_PREFIX:-ghcr.io/maiychrus25/opentea-dx-os}-zalo:")
        assert release[name]["build"] is None


def test_zalo_image_is_built_and_released_like_telegram():
    for name in ("docker-publish.yml", "release.yml"):
        text = (ROOT / ".github" / "workflows" / name).read_text()
        assert "- service: zalo\n            context: ./platform/zalo" in text, name
    assert "cd platform/zalo && python -m pip install -r requirements-dev.txt" in (ROOT / ".github" / "workflows" / "ci.yml").read_text()


def test_platform_up_recreates_the_apps_gateway_sync_flagged():
    # gateway-sync gives an app installed before the gateway secret its env file; only a recreate makes the container read it.
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    recipe = makefile.split("\nplatform-up:", 1)[1].split("\n\n", 1)[0]
    assert "$(MAKE) apps-recreate" in recipe
    target = makefile.split("\napps-recreate:", 1)[1].split("\n\n", 1)[0]
    assert "$(RUNTIME)/apps/*.recreate" in target and "--force-recreate --no-deps --wait" in target
    # The image is built again: an app installed before v1.24 runs code that ignores the secret, so recreating it would leave it open.
    assert "up -d --build --force-recreate" in target
    assert ".PHONY" in makefile and "apps-recreate" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]


def test_up_headless_starts_tier_one_without_the_web():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "up-headless" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]
    assert "up-headless: gateway-sync" in makefile
    recipe = makefile.split("\nup-headless:", 1)[1].split("\n\n", 1)[0]
    # Same database order as platform-up: init before and after the migrations.
    steps = ["up -d --build --wait postgres", "run --rm platform-init", "run --rm --build migrate", "run --rm platform-init", "$(HEADLESS)"]
    at = 0
    for step in steps:
        found = recipe.find(step, at)
        assert found >= 0, f"up-headless: '{step}' missing or out of order"
        at = found + len(step)
    services = makefile.split("\nHEADLESS :=", 1)[1].split("\n", 1)[0].split()
    assert services == ["keycloak", "seaweedfs", "hasura", "apisix", "mosquitto", "dxos-ingest", "dxos-lifecycle"]
    compose = load_compose(COMPOSE)
    needed, todo = set(), ["postgres", *services]
    while todo:  # a service the target starts must not pull the web in through depends_on
        name = todo.pop()
        if name not in needed:
            needed.add(name)
            todo += list(compose[name].get("depends_on", {}))
    assert "web" not in needed and "web" not in recipe


def test_the_registered_assets_view_is_made_before_and_after_the_tea_tables():
    sql = (ROOT / "platform" / "postgres" / "init" / "13-registered-assets.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS telemetry.assets" in sql and "PRIMARY KEY (tenant_code, asset_kind, asset_code)" in sql
    head = sql.split("DO $$", 1)[1]
    # The tea part is added only when all four tables resolve (in core, app_tea or public, in that order), so the first
    # platform-init run (before the migrations) works and so does every run after the tables move.
    assert "ARRAY['core', 'app_tea', 'public']" in head and "to_regclass(format('%I.%I', s, t))" in head
    assert "resolved ?& ARRAY['parcels', 'processing_batches', 'households', 'htx_profiles']" in head
    assert "CREATE OR REPLACE VIEW telemetry.registered_assets" in head
    # The view still has the three columns the ingest worker reads, and now hides inactive assets and kinds (spec 4.4).
    assert "SELECT a.tenant_code, a.asset_kind, a.asset_code FROM telemetry.assets a" in head
    assert "a.active AND (a.asset_kind IN (''plot'', ''batch'')" in head and "FROM telemetry.asset_kinds k WHERE k.kind = a.asset_kind AND k.active" in head
    for table in ("telemetry.asset_kinds", "telemetry.asset_readings"):
        assert f"CREATE TABLE IF NOT EXISTS {table}" in sql
    assert "PRIMARY KEY (htx_code, asset_kind, asset_code, sensor, ts)" in sql
    assert "DELETE FROM" not in sql.upper() and "DROP TABLE" not in sql.upper() and "TRUNCATE" not in sql.upper()


def test_the_debounce_table_of_threshold_events_is_in_the_init_script_without_an_audit_trigger():
    sql = (ROOT / "platform/postgres/init/13-registered-assets.sql").read_text(encoding="utf-8")
    table = sql[sql.index("CREATE TABLE IF NOT EXISTS telemetry.alert_state"):]
    assert "direction       text        NOT NULL CHECK (direction IN ('below', 'above'))" in table
    assert "PRIMARY KEY (htx_code, asset_type, asset_code, sensor, direction)" in table
    assert "last_emitted_at timestamptz NOT NULL" in table and "TRIGGER" not in table.upper()


def test_demo_up_starts_a_release_in_the_readme_order_then_the_demo():
    # One command for a stage demo from the published images (README "Bản phát hành"), never from a source build.
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "demo-up" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]
    recipe = makefile.split("\ndemo-up:", 1)[1].split("\n\n", 1)[0]
    steps = ["OPENTEA_VERSION", "docker/.env.local", "bash download-model.sh", "pull", "up -d --wait postgres", "run --rm platform-init",
             "run --rm migrate", "run --rm platform-init", "up -d --no-build", "ollama-init", "htx_code='TC'", "./dxos demo accounts",
             "$(MAKE) demo-seed"]
    at = 0
    for step in steps:
        found = recipe.find(step, at)
        assert found >= 0, f"demo-up: '{step}' missing or out of order"
        at = found + len(step)
    assert "docker-compose.release.yml" in makefile.split("\nRELEASE_COMPOSE", 1)[1].split("\n", 1)[0]
    assert "--build" not in recipe  # the release runs prebuilt images only
    assert "olp2026" not in makefile  # the demo password comes from DEMO_PASSWORD, never from the repository


class _OverrideLoader(yaml.SafeLoader):
    """Like ComposeLoader, but a tagged node keeps its value (!override [..] is the list that replaces the base one)."""


def _tagged(loader, suffix, node):
    if isinstance(node, yaml.SequenceNode):
        return loader.construct_sequence(node)
    if isinstance(node, yaml.MappingNode):
        return loader.construct_mapping(node)
    return loader.construct_scalar(node)


_OverrideLoader.add_multi_constructor("!", _tagged)


def test_the_public_override_keeps_every_published_port_on_localhost():
    # Behind a reverse proxy on a shared host, Docker's published ports bypass the host firewall: none may listen publicly.
    base = yaml.safe_load((ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8"))["services"]
    text = (ROOT / "docker" / "docker-compose.public.yml").read_text(encoding="utf-8")
    public = yaml.load(text, Loader=_OverrideLoader)["services"]
    published = {name for name, svc in base.items()
                 if any(not str(p).startswith("127.0.0.1:") for p in svc.get("ports", []))}
    assert published, "the base file publishes ports; this test must see them"
    for name in published:
        ports = public.get(name, {}).get("ports")
        assert ports, f"{name}: published in docker-compose.yml but not pinned to 127.0.0.1 in docker-compose.public.yml"
        assert all(str(p).startswith("127.0.0.1:") for p in ports), f"{name}: {ports}"
    assert "ports: !override" in text
    env = public["keycloak"]["environment"]
    assert env["KC_HOSTNAME_URL"].startswith("${KC_PUBLIC_URL:?") and env["KC_PROXY_HEADERS"] == "xforwarded"


def test_every_container_is_named_opentea():
    # The stack runs beside other projects on shared hosts: its containers carry the product name, never the old one.
    services = yaml.safe_load((ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8"))["services"]
    names = {svc["container_name"] for svc in services.values() if "container_name" in svc}
    assert names and all(n.startswith("opentea-") for n in names), sorted(n for n in names if not n.startswith("opentea-"))


def test_web_keeps_idle_connections_longer_than_a_browser_does():
    # Node closes an idle keep-alive connection after 5 s by default. A browser that reuses the connection at that moment,
    # through Docker's port proxy, gets no answer and no reset: three requests of one page hung in two release runs.
    # Chrome drops an idle connection after 300 s, so the server must wait longer than that.
    web = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]["web"]
    assert int(web["environment"]["KEEP_ALIVE_TIMEOUT"]) > 300_000



def test_platform_up_and_demo_up_restart_what_was_running_and_web_stop_exists():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    # One shared block per step: the state is read before anything is touched, and only a running n8n, hasura or apisix
    # is restarted afterwards (a stopped n8n is never started by it).
    snapshot = makefile.split("define snapshot_running\n", 1)[1].split("endef", 1)[0]
    assert "--status running hasura apisix" in snapshot and "--status running n8n" in snapshot
    restart = makefile.split("define restart_running\n", 1)[1].split("endef", 1)[0]
    assert 'targets="hasura apisix"' in restart and 'targets="$$targets n8n"' in restart and "restart $$targets" in restart
    assert "http://localhost:8080/healthz" in restart and "did not come back" in restart
    for target, compose, last_up in (
        ("platform-up", "$(COMPOSE)", "dxos-agent dxos-telegram dxos-zalo\n"),
        ("demo-up", "$(RELEASE_COMPOSE)", "up -d --no-build\n"),
    ):
        recipe = makefile.split(f"\n{target}:", 1)[1].split("\n\n", 1)[0]
        first_step = "up -d --build --wait postgres\n" if target == "platform-up" else "up -d --wait postgres\n"
        assert recipe.index(f"$(call snapshot_running,{compose})") < recipe.index(first_step), target
        assert recipe.index(last_up) < recipe.index(f"$(call restart_running,{compose})"), target
    assert "web-stop" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]
    assert "\nweb-stop:\n\t$(COMPOSE) stop web\n" in makefile


def test_release_bundle_ships_the_core_schema_rollback_script():
    script = (ROOT / "scripts" / "package-release.sh").read_text(encoding="utf-8")
    assert "  scripts/schema-move-rollback-core.sql\n" in script.split("BUNDLE_PATHS=(", 1)[1].split(")", 1)[0]


def test_outbox_container_is_a_small_hardened_service_that_waits_for_postgres():
    svc = load_compose(COMPOSE)["dxos-outbox"]
    assert svc["container_name"] == "opentea-outbox" and svc["build"] == "../platform/outbox"
    assert svc["mem_limit"] == "64m" and svc["restart"] == "always"
    assert svc["read_only"] is True and svc["cap_drop"] == ["ALL"] and svc["security_opt"] == ["no-new-privileges:true"]
    assert svc["healthcheck"]["test"] == ["CMD", "/dxos-outbox", "healthcheck"]  # the scratch image has no shell
    assert svc["depends_on"] == {"postgres": {"condition": "service_healthy"}}
    # The allow-list is the spec's (n8n and web) unless the operator widens it in the environment.
    assert svc["environment"]["DXOS_OUTBOX_ALLOWED_HOSTS"] == "${DXOS_OUTBOX_ALLOWED_HOSTS:-n8n,web}"
    assert svc["environment"]["DXOS_DB_URL"].endswith("@postgres:5432/agrimarket")
    assert "ports" not in svc
    # ./dxos events subscribe checks a target against the same list.
    assert load_compose(COMPOSE)["dxos-cli"]["environment"]["DXOS_OUTBOX_ALLOWED_HOSTS"] == "${DXOS_OUTBOX_ALLOWED_HOSTS:-n8n,web}"


def test_outbox_is_a_core_service_started_by_platform_up_and_up_core_and_left_running_by_stop_extras():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    platform_up = makefile.split("\nplatform-up:", 1)[1].split("\n\n", 1)[0]
    assert " dxos-lifecycle dxos-outbox ollama " in platform_up
    assert "up -d --no-deps --wait postgres keycloak hasura apisix web dxos-outbox\n" in makefile.split("\nup-core:", 1)[1]
    extras = [line for line in makefile.splitlines() if line.startswith("EXTRAS_")]
    assert extras and not any("dxos-outbox" in line for line in extras)
    stop = makefile.split("\nstop-extras:", 1)[1].split("\n\n", 1)[0]
    assert "dxos-outbox" not in stop.replace("-./dxos events unsubscribe n8n-notifications", "")
    assert "RELEASE_IMAGES := " in makefile and " dxos-outbox " in makefile.split("RELEASE_IMAGES := ", 1)[1].split("\n", 1)[0]


def test_up_workflow_subscribes_n8n_and_stop_extras_removes_the_subscription():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    subscribe = "./dxos events subscribe n8n-notifications core.notification.created http://n8n:5678/webhook/outbox-notification"
    recipe = makefile.split("\nup-workflow:", 1)[1].split("\n\n", 1)[0]
    assert subscribe in recipe
    # Only once the new mattermost-push is imported and published: n8n says 404 for the webhook until then.
    assert recipe.index("list:workflow --active=true --onlyId") < recipe.index(subscribe)
    assert "export:workflow --id=mattermost-push-wf | grep -q outbox-notification" in recipe  # an old active copy has no webhook
    assert "--post-data" not in recipe  # the check never calls the webhook, so it never runs the workflow
    assert "mattermost-push.json" in recipe and "exit 0" in recipe  # skipped with instructions, never an error
    assert "\t-./dxos events unsubscribe n8n-notifications\n" in makefile.split("\nstop-extras:", 1)[1].split("\n\n", 1)[0]


def test_release_pulls_the_outbox_image_and_the_image_is_built_and_published():
    release = load_compose(RELEASE)["dxos-outbox"]
    assert release["image"].startswith("${OPENTEA_IMAGE_PREFIX:-ghcr.io/maiychrus25/opentea-dx-os}-outbox:") and release["build"] is None
    for name in ("docker-publish.yml", "release.yml"):
        text = (ROOT / ".github" / "workflows" / name).read_text()
        assert "- service: outbox\n            context: ./platform/outbox" in text, name
    assert "- \\`${prefix}-outbox:${VERSION}\\`" in (ROOT / ".github" / "workflows" / "release.yml").read_text()
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert readme.count("dxos-lifecycle dxos-outbox dxos-agent dxos-telegram dxos-zalo") == 2  # first start and upgrade pull lists


def test_every_tmp_tmpfs_keeps_its_mode_after_a_restart():
    # A tmpfs on a mount point the image lacks (FROM scratch) comes back 0755 root after `docker restart`, so a non-root process can no
    # longer write its heartbeat and the container stays unhealthy; an explicit mode=1777 survives the restart.
    for name, svc in load_compose(COMPOSE).items():
        for entry in svc.get("tmpfs", []):
            if entry.split(":")[0] == "/tmp":
                assert "mode=1777" in entry, f"{name}: {entry}"


def test_mattermost_has_its_database_and_runs_on_arm64_hosts():
    # Mattermost publishes amd64 images only, so an Apple Silicon host runs it under emulation; its database is created on a fresh
    # volume by postgres-init.sql and on an existing one by make up-chat (initdb scripts never run again).
    svc = load_compose(COMPOSE)["mattermost"]
    assert svc["platform"] == "linux/amd64"
    assert "/mattermost?" in svc["environment"][[e.split("=")[0] for e in svc["environment"]].index("MM_SQLSETTINGS_DATASOURCE")]
    assert "CREATE DATABASE mattermost;" in (ROOT / "docker" / "postgres-init.sql").read_text()
    up_chat = (ROOT / "Makefile").read_text().split("\nup-chat:")[1].split("\n\n")[0]
    assert "datname='mattermost'" in up_chat and "create database mattermost" in up_chat


def test_n8n_runs_in_vietnam_time_so_scheduled_workflows_fire_on_the_local_clock():
    env = load_compose(COMPOSE)["n8n"]["environment"]
    assert "GENERIC_TIMEZONE=Asia/Ho_Chi_Minh" in env and "TZ=Asia/Ho_Chi_Minh" in env
    # The release file only resets the ports of n8n, so it inherits the environment.
    assert "environment" not in (load_compose(RELEASE).get("n8n") or {})
