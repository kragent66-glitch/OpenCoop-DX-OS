# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import copy
import os
import shutil
import stat
from pathlib import Path

import pytest
import yaml

from dxos_cli import gateway
from dxos_cli.gateway import AUD, GatewayError, app_routes, render_gateway, sync_gateway
from dxos_cli.manifest import load_manifest, repo_root

FIXTURES = Path(__file__).parent / "fixtures"
BASE_PATH = repo_root() / "platform" / "gateway" / "apisix.yaml"


ACTING = ["X-DXOS-Acting-Sub", "X-DXOS-Acting-Role", "X-DXOS-Acting-Htx", "X-DXOS-Requested-By-Sub", "X-DXOS-Requested-By-Name",
          "X-DXOS-Requested-By-Role", "X-DXOS-Requested-At"]
SECRET = "test-gateway-secret"
GATEWAY = {"X-Dxos-App-Gateway": SECRET}


@pytest.fixture
def agent_manifest(manifest):
    manifest["agent"] = {"suggestions": "/agent/suggestions", "actions": [
        {"name": "promotion.create", "path": "/agent/actions/promotion-create"},
        {"name": "promotion.end", "path": "/agent/actions/promotion-end"}]}
    return manifest


@pytest.fixture
def manifest():
    data = load_manifest(FIXTURES / "valid")
    data["routes"]["protected"] = {"/": ["manager"], "/guide": ["farmer"]}
    return data


@pytest.fixture
def base_text():
    return BASE_PATH.read_text(encoding="utf-8")


def by_id(routes):
    return {route["id"]: route for route in routes}


def merged_routes(base_text, fragments):
    return by_id(yaml.safe_load(render_gateway(base_text, fragments))["routes"])


def test_every_plugin_of_the_generated_routes_is_loaded_by_apisix(agent_manifest):
    # What gateway-sync writes must also use only plugins that platform/gateway/config.yaml loads, or APISIX drops the route.
    agent_manifest["requires"]["services"] = ["audit"]
    agent_manifest["agent"]["actions"][0]["guardrails"] = {"checks": ["pond_active"]}
    agent_manifest["agent"]["checks_path"] = "/agent/checks"
    named = set()
    for route in app_routes(agent_manifest, SECRET):
        named |= set(route["plugins"])
    loaded = set(yaml.safe_load((BASE_PATH.parent / "config.yaml").read_text(encoding="utf-8"))["plugins"])
    assert {"proxy-rewrite", "openid-connect", "limit-count"} <= named
    assert named <= loaded, sorted(named - loaded)


def test_public_route_has_no_auth(manifest):
    route = by_id(app_routes(manifest, SECRET))["app-tea-tour-public-1"]
    assert route["uri"] == "/apps/tea-tour/public/*"
    assert route["priority"] == 20
    assert route["upstream"] == {"nodes": {"app-tea-tour:8080": 1}}
    assert route["plugins"] == {"proxy-rewrite": {"regex_uri": ["^/apps/tea-tour(/.*)?$", "$1"], "headers": {"set": GATEWAY, "remove": ACTING}}}


def test_protected_route_requires_roles_and_audience(manifest, base_text):
    routes = merged_routes(base_text, {"tea-tour": app_routes(manifest, SECRET)})
    guide = routes["app-tea-tour-protected-2"]
    assert guide["uri"] == "/apps/tea-tour/guide*"
    assert guide["upstream"] == {"nodes": {"app-tea-tour:8080": 1}}
    assert guide["plugins"]["proxy-rewrite"] == {
        "regex_uri": ["^/apps/tea-tour(/.*)?$", "$1"], "headers": {"set": GATEWAY, "remove": ACTING}}
    oidc = guide["plugins"]["openid-connect"]
    # The merge key resolved to the base &oidc settings, so the secret stays in one place.
    assert oidc["client_id"] == "dxos-gateway"
    assert oidc["bearer_only"] is True
    schema = oidc["claim_schema"]
    assert schema["required"] == ["aud", "realm_access"]
    base_aud = routes["workflow"]["plugins"]["openid-connect"]["claim_schema"]["properties"]["aud"]
    assert schema["properties"]["aud"] == base_aud
    assert schema["properties"]["realm_access"] == {
        "required": ["roles"],
        "properties": {"roles": {"type": "array", "contains": {"enum": ["farmer"]}}},
    }
    assert render_gateway(base_text, {"tea-tour": app_routes(manifest, SECRET)}).count("client_secret") == 1


def test_every_app_route_matches_only_the_internal_listener(manifest):
    # 9080 is published to the host; only web's proxy (on 9081) may reach an app (R23).
    routes = app_routes(manifest, SECRET)
    assert len(routes) == 3
    assert all(route["vars"] == [["server_port", "==", "9081"]] for route in routes)


def test_longer_prefix_has_higher_priority(manifest):
    routes = by_id(app_routes(manifest, SECRET))
    assert routes["app-tea-tour-protected-1"]["uri"] == "/apps/tea-tour/*"
    assert routes["app-tea-tour-protected-2"]["priority"] > routes["app-tea-tour-protected-1"]["priority"]
    assert routes["app-tea-tour-protected-1"]["priority"] == 11


def test_render_without_apps_equals_base(base_text):
    assert render_gateway(base_text, {}) == base_text
    assert render_gateway(base_text, {"empty": []}) == base_text


def test_render_keeps_end_marker(manifest, base_text):
    out = render_gateway(base_text, {"tea-tour": app_routes(manifest, SECRET)})
    assert out.endswith("\n#END\n") and out.count("#END") == 1
    assert out.startswith(base_text[: -len("#END\n")])
    assert "&id" not in out


def make_repo(tmp_path):
    (tmp_path / "platform" / "gateway").mkdir(parents=True)
    shutil.copy(BASE_PATH, tmp_path / "platform" / "gateway" / "apisix.yaml")
    return tmp_path


def write_fragment(repo, app_id, routes):
    apps = repo / "docker" / "runtime" / "gateway" / "apps"
    apps.mkdir(parents=True, exist_ok=True)
    (apps / f"{app_id}.yaml").write_text(yaml.safe_dump(routes, sort_keys=False), encoding="utf-8")


def test_sync_writes_in_place(tmp_path, manifest, base_text):
    repo = make_repo(tmp_path)
    target = repo / "docker" / "runtime" / "gateway" / "apisix.yaml"
    sync_gateway(repo)
    assert target.read_text(encoding="utf-8") == base_text
    inode = os.stat(target).st_ino
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    sync_gateway(repo)
    assert os.stat(target).st_ino == inode
    assert "app-tea-tour-public-1" in target.read_text(encoding="utf-8")


def test_sync_rebuilds_from_fragments(tmp_path, manifest):
    repo = make_repo(tmp_path)
    other = copy.deepcopy(manifest)
    other["id"] = "hello"
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    write_fragment(repo, "hello", app_routes(other, SECRET))
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    ids = [route["id"] for route in yaml.safe_load(text)["routes"]]
    assert ids[-6:] == [
        "app-hello-public-1", "app-hello-protected-1", "app-hello-protected-2",
        "app-tea-tour-public-1", "app-tea-tour-protected-1", "app-tea-tour-protected-2",
    ]


def test_sync_never_leaves_old_end_marker_after_partial_write(tmp_path, manifest, monkeypatch):
    repo = make_repo(tmp_path)
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    sync_gateway(repo)
    target = repo / "docker" / "runtime" / "gateway" / "apisix.yaml"
    (repo / "docker" / "runtime" / "gateway" / "apps" / "tea-tour.yaml").unlink()
    real_open = open

    class HalfWrite:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.fh.close()

        def truncate(self, *args):
            return self.fh.truncate(*args)

        def write(self, text):
            self.fh.write(text[: len(text) // 2])
            self.fh.flush()
            raise OSError("disk full")

    monkeypatch.setattr(gateway, "open", lambda *a, **k: HalfWrite(real_open(*a, **k)), raising=False)
    with pytest.raises(OSError):
        sync_gateway(repo)
    # APISIX only loads a file ending in #END; a torn write must never end in the previous file's marker.
    assert not target.read_text(encoding="utf-8").endswith("#END\n")


@pytest.mark.parametrize("field,value", [("uri", "/api/data/graphql"), ("uri", "/apps/hello/x*"),
                                         ("id", "data-graphql"), ("id", "app-hello-public-1"),
                                         ("id", "app-tea-tour-x-public-1"), ("vars", None),
                                         ("vars", [["server_port", "==", "9080"]]),
                                         ("vars", [["server_port", "==", "9081"], ["arg_x", "==", "1"]])])
def test_sync_rejects_foreign_fragment_route(tmp_path, manifest, field, value):
    repo = make_repo(tmp_path)
    sync_gateway(repo)
    target = repo / "docker" / "runtime" / "gateway" / "apisix.yaml"
    before = target.read_bytes()
    routes = app_routes(manifest, SECRET)
    if value is None:
        routes[0].pop(field, None)
    else:
        routes[0][field] = value
    write_fragment(repo, "tea-tour", routes)
    with pytest.raises(GatewayError, match="tea-tour"):
        sync_gateway(repo)
    assert target.read_bytes() == before


def test_every_route_but_the_actor_and_check_routes_strips_the_acting_headers(agent_manifest):
    routes = by_id(app_routes(agent_manifest, SECRET))
    assert {i for i in routes if "-actor-" in i} == {"app-tea-tour-actor-1", "app-tea-tour-actor-2"}
    for route_id, route in routes.items():
        headers = route["plugins"]["proxy-rewrite"]["headers"]
        removed = headers.get("remove")
        assert headers["set"] == GATEWAY, route_id  # public, protected, agent and actor routes alike
        assert (removed is None) == ("-actor-" in route_id), route_id
        assert removed in (None, ACTING)


@pytest.fixture
def check_manifest(manifest):
    manifest["id"] = "shrimp-farm"
    manifest["agent"] = {"suggestions": "/agent/suggestions", "checks_path": "/agent/checks", "actions": [
        {"name": "a", "path": "/agent/actions/a", "guardrails": {"checks": ["pond_active", "pond_empty"]}},
        {"name": "b", "path": "/agent/actions/b", "guardrails": {"checks": ["pond_active"]}},
        {"name": "c", "path": "/agent/actions/c"}]}
    return manifest


def test_each_distinct_check_name_gets_one_internal_get_route(check_manifest, base_text):
    routes = merged_routes(base_text, {"shrimp-farm": app_routes(check_manifest, SECRET)})
    assert sorted(i for i in routes if "-check-" in i) == ["app-shrimp-farm-check-1", "app-shrimp-farm-check-2"]
    route = routes["app-shrimp-farm-check-1"]
    assert route["uri"] == "/apps/shrimp-farm/agent/checks/pond_active"
    assert routes["app-shrimp-farm-check-2"]["uri"] == "/apps/shrimp-farm/agent/checks/pond_empty"
    assert route["methods"] == ["GET"] and route["priority"] == 100
    assert route["vars"] == [["server_port", "==", "9081"]]
    oidc = route["plugins"]["openid-connect"]
    assert oidc["claim_schema"]["required"] == ["aud", "azp"]
    assert oidc["claim_schema"]["properties"]["azp"] == {"enum": ["dxos-apps-actor"]}
    assert oidc["claim_schema"]["properties"]["aud"] == AUD
    assert "realm_access" not in oidc["claim_schema"]["properties"]
    assert route["plugins"]["proxy-rewrite"]["headers"] == {"set": GATEWAY}  # the Acting and Requested-By headers reach the app


def test_requested_by_headers_are_removed_everywhere_but_actor_and_check_routes(check_manifest):
    routes = by_id(app_routes(check_manifest, SECRET))
    requested = ["X-DXOS-Requested-By-Sub", "X-DXOS-Requested-By-Name", "X-DXOS-Requested-By-Role", "X-DXOS-Requested-At"]
    assert any("-protected-" in i for i in routes) and any("-public-" in i for i in routes) and any("-agent-" in i for i in routes)
    for route_id, route in routes.items():
        removed = route["plugins"]["proxy-rewrite"]["headers"].get("remove")
        if "-actor-" in route_id or "-check-" in route_id:
            assert removed is None, route_id
        elif "-core-" not in route_id:
            assert all(h in removed for h in requested), route_id


def test_no_checks_means_no_check_route(agent_manifest, manifest):
    assert not [i for i in by_id(app_routes(agent_manifest, SECRET)) if "-check-" in i]
    assert not [i for i in by_id(app_routes(manifest, SECRET)) if "-check-" in i]


def test_actor_route_is_exact_internal_and_needs_the_actor_client(agent_manifest, base_text):
    route = merged_routes(base_text, {"tea-tour": app_routes(agent_manifest, SECRET)})["app-tea-tour-actor-2"]
    assert route["uri"] == "/apps/tea-tour/agent/actions/promotion-end"
    assert route["methods"] == ["POST"] and route["priority"] == 100
    assert route["vars"] == [["server_port", "==", "9081"]]
    oidc = route["plugins"]["openid-connect"]
    assert oidc["client_id"] == "dxos-gateway" and oidc["bearer_only"] is True
    assert oidc["claim_schema"]["required"] == ["aud", "azp"]
    assert oidc["claim_schema"]["properties"]["azp"] == {"enum": ["dxos-apps-actor"]}
    assert oidc["claim_schema"]["properties"]["aud"] == AUD
    assert "realm_access" not in oidc["claim_schema"]["properties"]


def test_suggestions_route_takes_only_the_agent_token(agent_manifest, base_text):
    routes = merged_routes(base_text, {"tea-tour": app_routes(agent_manifest, SECRET)})
    route = routes["app-tea-tour-agent-1"]
    assert route["uri"] == "/apps/tea-tour/agent/suggestions" and route["methods"] == ["GET"]
    # The merge key resolves to the base &oidc_agent: azp dxos-agent-<htx>, role agent, htx_code.
    assert route["plugins"]["openid-connect"] == routes["internal-agent"]["plugins"]["openid-connect"]
    assert route["plugins"]["proxy-rewrite"]["headers"] == {"set": GATEWAY, "remove": ACTING}


def test_manifest_without_agent_block_has_no_actor_or_agent_route(manifest):
    assert not [i for i in by_id(app_routes(manifest, SECRET)) if "-actor-" in i or "-agent-" in i]


def test_sync_strips_the_acting_headers_from_an_old_fragment(tmp_path, manifest):
    repo = make_repo(tmp_path)
    routes = app_routes(manifest, SECRET)
    for route in routes:
        route["plugins"]["proxy-rewrite"].pop("headers", None)  # a fragment written before the acting headers existed
    write_fragment(repo, "tea-tour", routes)
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    merged = by_id(yaml.safe_load(text)["routes"])
    # The secret is the app's own (made on this sync), not whatever the old fragment held.
    secret = (repo / "docker" / "runtime" / "apps" / "tea-tour.env").read_text(encoding="utf-8").split("=", 1)[1].strip()
    assert all(merged[r["id"]]["plugins"]["proxy-rewrite"]["headers"] == {"set": {"X-Dxos-App-Gateway": secret}, "remove": ACTING}
               for r in routes)


def test_sync_accepts_agent_and_actor_routes(tmp_path, agent_manifest):
    repo = make_repo(tmp_path)
    write_fragment(repo, "tea-tour", app_routes(agent_manifest, SECRET))
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    assert "app-tea-tour-actor-1" in text and "<<: *oidc_agent" in text and "&id" not in text


def test_sync_back_fills_secret_env_and_recreate_flag_for_an_install_made_before_the_secret(tmp_path, manifest, monkeypatch):
    """The upgrade path: an old install (routes without the header, compose file without env_file) after one sync."""
    monkeypatch.delenv("DXOS_RUNTIME_SUBDIR", raising=False)
    repo = make_repo(tmp_path)
    apps = repo / "docker" / "runtime" / "apps"
    apps.mkdir(parents=True)
    old = app_routes(manifest, SECRET)
    for route in old:
        route["plugins"]["proxy-rewrite"].pop("headers", None)
    write_fragment(repo, "tea-tour", old)
    old_compose = {"services": {"app-tea-tour": {"build": {"context": "../miniapps/tea-tour"}, "user": "10001:10001"}}}
    (apps / "tea-tour.compose.yml").write_text(yaml.safe_dump(old_compose), encoding="utf-8")
    sync_gateway(repo)
    env = apps / "tea-tour.env"
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    key, secret = env.read_text(encoding="utf-8").strip().split("=", 1)
    assert key == "DXOS_APP_GATEWAY_SECRET" and len(secret) >= 43  # 32 bytes, base64url
    routes = yaml.safe_load((repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8"))["routes"]
    mine = [r for r in routes if r["id"].startswith("app-tea-tour-")]
    assert mine and all(r["plugins"]["proxy-rewrite"]["headers"]["set"] == {"X-Dxos-App-Gateway": secret} for r in mine)
    compose = yaml.safe_load((apps / "tea-tour.compose.yml").read_text(encoding="utf-8"))
    assert compose["services"]["app-tea-tour"]["env_file"] == ["runtime/docker/apps/tea-tour.env"]
    assert (apps / "tea-tour.recreate").exists()  # make platform-up recreates the container so it reads the env file
    # A second sync changes nothing: the secret stays, and a flag that was handled stays handled.
    (apps / "tea-tour.recreate").unlink()
    sync_gateway(repo)
    assert env.read_text(encoding="utf-8").strip() == f"{key}={secret}"
    assert not (apps / "tea-tour.recreate").exists()


def test_sync_back_fills_the_public_address_and_flags_the_container_for_an_install_made_before_it(tmp_path, manifest, monkeypatch):
    """An app installed before DXOS_PUBLIC_BASE_URL has an env_file but no environment: one sync adds it and flags a recreate."""
    monkeypatch.delenv("DXOS_RUNTIME_SUBDIR", raising=False)
    repo = make_repo(tmp_path)
    apps = repo / "docker" / "runtime" / "apps"
    apps.mkdir(parents=True)
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    (apps / "tea-tour.env").write_text("DXOS_APP_GATEWAY_SECRET=" + SECRET + "\n")
    old_compose = {"services": {"app-tea-tour": {"user": "10001:10001", "env_file": ["runtime/docker/apps/tea-tour.env"]}}}
    (apps / "tea-tour.compose.yml").write_text(yaml.safe_dump(old_compose), encoding="utf-8")
    sync_gateway(repo)
    service = yaml.safe_load((apps / "tea-tour.compose.yml").read_text(encoding="utf-8"))["services"]["app-tea-tour"]
    assert service["environment"] == {"DXOS_PUBLIC_BASE_URL": "${AUTH_URL:-http://localhost:3000}"}
    assert service["env_file"] == ["runtime/docker/apps/tea-tour.env"] and service["user"] == "10001:10001"
    assert (apps / "tea-tour.recreate").exists()
    (apps / "tea-tour.recreate").unlink()
    sync_gateway(repo)  # handled once, not again
    assert not (apps / "tea-tour.recreate").exists()


def test_sync_keeps_the_database_url_next_to_the_new_secret(tmp_path, manifest):
    repo = make_repo(tmp_path)
    apps = repo / "docker" / "runtime" / "apps"
    apps.mkdir(parents=True)
    (apps / "tea-tour.env").write_text("DXOS_APP_DB_URL=postgresql://app_tea_tour:pw@postgres:5432/agrimarket\n")
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    sync_gateway(repo)
    lines = (apps / "tea-tour.env").read_text(encoding="utf-8").splitlines()
    assert lines[0] == "DXOS_APP_DB_URL=postgresql://app_tea_tour:pw@postgres:5432/agrimarket"
    assert lines[1].startswith("DXOS_APP_GATEWAY_SECRET=")
    assert (apps / "tea-tour.recreate").exists()


def test_each_app_gets_its_own_secret(tmp_path, manifest):
    repo = make_repo(tmp_path)
    other = copy.deepcopy(manifest)
    other["id"] = "hello"
    write_fragment(repo, "tea-tour", app_routes(manifest, SECRET))
    write_fragment(repo, "hello", app_routes(other, SECRET))
    sync_gateway(repo)
    apps = repo / "docker" / "runtime" / "apps"
    assert (apps / "tea-tour.env").read_text() != (apps / "hello.env").read_text()


CORE_ID = "app-tea-tour-core-1"
CORE_GATEWAY = "${{DXOS_INTERNAL_GATEWAY_SECRET:=dev-internal-gateway-secret}}"


@pytest.fixture
def core_manifest(manifest):
    manifest["requires"]["services"] = ["audit"]
    return manifest


def test_core_route_is_added_only_for_apps_that_use_the_core(manifest):
    assert not [r for r in app_routes(manifest, SECRET) if r["id"].endswith("-core-1")]
    manifest["requires"]["services"] = ["audit"]
    core = by_id(app_routes(manifest, SECRET))[CORE_ID]
    assert core["uri"] == "/api/internal/apps/core/*"
    assert core["vars"] == [["server_port", "==", "9081"], ["http_x_dxos_app_gateway", "==", SECRET]]
    assert core["upstream_id"] == "web" and "upstream" not in core
    assert core["priority"] == 50
    rewrite = core["plugins"]["proxy-rewrite"]
    assert rewrite["regex_uri"] == ["^/api/internal/apps/core/([A-Za-z0-9_/-]+)$", "/api/internal/app-core/tea-tour/$1"]
    assert rewrite["headers"]["remove"] == ["X-Dxos-App-Gateway"]
    assert rewrite["headers"]["set"] == {"X-Dxos-Gateway": CORE_GATEWAY}
    assert "X-Dxos-App-Gateway" not in rewrite["headers"]["set"]
    limit = core["plugins"]["limit-count"]
    assert (limit["count"], limit["time_window"], limit["key_type"], limit["rejected_code"]) == (300, 60, "constant", 429)


def test_telemetry_asset_types_also_get_the_core_route(manifest):
    manifest["telemetry"] = {"asset_types": [{"kind": "sample_tank"}]}
    assert CORE_ID in by_id(app_routes(manifest, SECRET))


def test_core_route_keeps_the_app_routes_untouched(core_manifest):
    plain = copy.deepcopy(core_manifest)
    del plain["requires"]["services"]
    ids = [r["id"] for r in app_routes(plain, SECRET)]
    assert [r["id"] for r in app_routes(core_manifest, SECRET)] == ids + [CORE_ID]


def test_sync_restamps_the_core_route(tmp_path, core_manifest):
    repo = make_repo(tmp_path)
    write_fragment(repo, "tea-tour", app_routes(core_manifest, "stale-secret"))
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    secret = (repo / "docker" / "runtime" / "apps" / "tea-tour.env").read_text(encoding="utf-8").split("=", 1)[1].strip()
    core = by_id(yaml.safe_load(text)["routes"])[CORE_ID]
    assert core["vars"] == [["server_port", "==", "9081"], ["http_x_dxos_app_gateway", "==", secret]]
    assert core["plugins"]["proxy-rewrite"]["regex_uri"] == ["^/api/internal/apps/core/([A-Za-z0-9_/-]+)$", "/api/internal/app-core/tea-tour/$1"]
    # The core route never carries the app secret as a header value: it removes it instead.
    headers = core["plugins"]["proxy-rewrite"]["headers"]
    assert headers["set"] == {"X-Dxos-Gateway": CORE_GATEWAY} and headers["remove"] == ["X-Dxos-App-Gateway"]
    assert secret not in yaml.safe_dump(headers)


def test_sync_rebuilds_the_vars_of_a_core_route(tmp_path, core_manifest):
    # A fragment whose core route dropped the secret match would let any caller of 9081 through; sync puts it back.
    repo = make_repo(tmp_path)
    routes = app_routes(core_manifest, SECRET)
    by_id(routes)[CORE_ID]["vars"] = [["server_port", "==", "9081"]]
    write_fragment(repo, "tea-tour", routes)
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    secret = (repo / "docker" / "runtime" / "apps" / "tea-tour.env").read_text(encoding="utf-8").split("=", 1)[1].strip()
    assert by_id(yaml.safe_load(text)["routes"])[CORE_ID]["vars"][1] == ["http_x_dxos_app_gateway", "==", secret]


@pytest.mark.parametrize("field,value", [("uri", "/api/internal/app-core/hello/*"), ("uri", "/api/internal/apps/core/audit"),
                                         ("uri", "/apps/tea-tour/x*"), ("id", "app-hello-core-1"), ("id", "app-tea-tour-core-2")])
def test_sync_refuses_a_forged_core_route(tmp_path, core_manifest, field, value):
    forge_core_route(tmp_path, core_manifest, field, value)


def test_sync_refuses_a_core_route_that_rewrites_to_another_app(tmp_path, core_manifest):
    rewrite = ["^/api/internal/apps/core/([A-Za-z0-9_/-]+)$", "/api/internal/app-core/hello/$1"]
    forge_core_route(tmp_path, core_manifest, "plugins", {"proxy-rewrite": {"regex_uri": rewrite}})


def forge_core_route(tmp_path, core_manifest, field, value):
    repo = make_repo(tmp_path)
    sync_gateway(repo)
    target = repo / "docker" / "runtime" / "gateway" / "apisix.yaml"
    before = target.read_bytes()
    routes = app_routes(core_manifest, SECRET)
    by_id(routes)[CORE_ID][field] = value
    write_fragment(repo, "tea-tour", routes)
    with pytest.raises(GatewayError, match="tea-tour"):
        sync_gateway(repo)
    assert target.read_bytes() == before


def test_sync_keeps_the_acting_headers_off_the_core_route_logic(tmp_path, core_manifest):
    # The other routes of the same fragment still get the app secret and the acting-header removal.
    repo = make_repo(tmp_path)
    write_fragment(repo, "tea-tour", app_routes(core_manifest, SECRET))
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    secret = (repo / "docker" / "runtime" / "apps" / "tea-tour.env").read_text(encoding="utf-8").split("=", 1)[1].strip()
    public = by_id(yaml.safe_load(text)["routes"])["app-tea-tour-public-1"]
    assert public["plugins"]["proxy-rewrite"]["headers"] == {"set": {"X-Dxos-App-Gateway": secret}, "remove": ACTING}


WORKERS = [{"name": "tank-watch", "path": "/agent/tank-watch", "every_minutes": 30},
           {"name": "pump-watch", "path": "/agent/pump-watch", "every_minutes": 60}]


def test_each_worker_gets_an_agent_only_route_after_the_suggestions_route(agent_manifest, base_text):
    agent_manifest["agent"]["workers"] = WORKERS
    routes = merged_routes(base_text, {"tea-tour": app_routes(agent_manifest, SECRET)})
    assert routes["app-tea-tour-agent-1"]["uri"] == "/apps/tea-tour/agent/suggestions"
    for n, worker in ((2, WORKERS[0]), (3, WORKERS[1])):
        route = routes[f"app-tea-tour-agent-{n}"]
        assert route["uri"] == f"/apps/tea-tour{worker['path']}" and route["methods"] == ["GET"] and route["priority"] == 100
        assert route["plugins"]["openid-connect"] == routes["internal-agent"]["plugins"]["openid-connect"]
        assert route["plugins"]["proxy-rewrite"]["headers"]["set"] == GATEWAY


def test_workers_without_suggestions_start_at_agent_1(agent_manifest, base_text):
    del agent_manifest["agent"]["suggestions"]
    agent_manifest["agent"]["workers"] = WORKERS
    ids = by_id(app_routes(agent_manifest, SECRET))
    assert [i for i in ids if "-agent-" in i] == ["app-tea-tour-agent-1", "app-tea-tour-agent-2"]
    assert ids["app-tea-tour-agent-1"]["uri"] == "/apps/tea-tour/agent/tank-watch"


def test_an_app_without_workers_keeps_exactly_its_old_agent_routes(agent_manifest):
    assert [i for i in by_id(app_routes(agent_manifest, SECRET)) if "-agent-" in i] == ["app-tea-tour-agent-1"]


def test_sync_accepts_worker_routes(tmp_path, agent_manifest):
    agent_manifest["agent"]["workers"] = WORKERS
    repo = make_repo(tmp_path)
    write_fragment(repo, "tea-tour", app_routes(agent_manifest, SECRET))
    sync_gateway(repo)


def test_sync_accepts_check_routes_and_keeps_their_headers(tmp_path, check_manifest):
    repo = make_repo(tmp_path)
    write_fragment(repo, "shrimp-farm", app_routes(check_manifest, SECRET))
    sync_gateway(repo)
    merged = by_id(yaml.safe_load((repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8"))["routes"])
    assert "remove" not in merged["app-shrimp-farm-check-1"]["plugins"]["proxy-rewrite"]["headers"]
    assert merged["app-shrimp-farm-protected-1"]["plugins"]["proxy-rewrite"]["headers"]["remove"] == ACTING


def test_sync_adds_the_requested_by_headers_to_an_old_fragment(tmp_path, manifest):
    repo = make_repo(tmp_path)
    routes = app_routes(manifest, SECRET)
    for route in routes:
        route["plugins"]["proxy-rewrite"]["headers"]["remove"] = ACTING[:3]  # written before actor v2
    write_fragment(repo, "tea-tour", routes)
    sync_gateway(repo)
    merged = by_id(yaml.safe_load((repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8"))["routes"])
    assert all(merged[r["id"]]["plugins"]["proxy-rewrite"]["headers"]["remove"] == ACTING for r in routes)


def test_a_trailing_slash_on_checks_path_does_not_double_the_slash(check_manifest):
    check_manifest["agent"]["checks_path"] = "/agent/checks/"
    routes = by_id(app_routes(check_manifest, SECRET))
    assert routes["app-shrimp-farm-check-1"]["uri"] == "/apps/shrimp-farm/agent/checks/pond_active"


def test_sync_adds_requested_by_headers_on_routes_of_an_app_whose_id_contains_check(tmp_path, manifest):
    manifest["id"] = "quality-check-log"
    repo = make_repo(tmp_path)
    routes = app_routes(manifest, SECRET)
    for route in routes:
        route["plugins"]["proxy-rewrite"]["headers"]["remove"] = ACTING[:3]
    write_fragment(repo, "quality-check-log", routes)
    sync_gateway(repo)
    merged = by_id(yaml.safe_load((repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8"))["routes"])
    assert all(merged[r["id"]]["plugins"]["proxy-rewrite"]["headers"]["remove"] == ACTING for r in routes)


# --- /workflow-core/<appId>/<op> (v2.5 batch 2, spec 2.5) ---------------------------------------------------------------

@pytest.fixture
def care_manifest(manifest):
    manifest["workflows"] = [{"name": "care-idle", "file": "workflows/care-idle.json", "ops": ["care.nudge_staff"]},
                             {"name": "care-digest", "file": "workflows/care-digest.json", "ops": ["care.daily_digest", "care.nudge_staff"]}]
    return manifest


def wf_routes(routes):
    return [r for r in routes if "-wfcore-" in r["id"]]


def test_an_app_without_declared_ops_gets_no_workflow_core_route(manifest):
    assert wf_routes(app_routes(manifest, SECRET)) == []
    manifest["workflows"] = [{"name": "ping", "file": "workflows/ping.json"}]
    assert wf_routes(app_routes(manifest, SECRET)) == []


def test_each_declared_op_gets_one_internal_post_route_to_the_web(care_manifest):
    routes = wf_routes(app_routes(care_manifest, SECRET))
    assert [r["id"] for r in routes] == ["app-tea-tour-wfcore-1", "app-tea-tour-wfcore-2"]
    assert [r["uri"] for r in routes] == ["/workflow-core/tea-tour/care.nudge_staff", "/workflow-core/tea-tour/care.daily_digest"]
    for route in routes:
        assert route["methods"] == ["POST"] and route["upstream_id"] == "web" and "upstream" not in route
        assert route["vars"] == [["server_port", "==", "9081"]]  # n8n holds no secret: nothing else to match
        assert "openid-connect" not in route["plugins"]
        assert route["plugins"]["limit-count"]["rejected_code"] == 429
    first = routes[0]["plugins"]["proxy-rewrite"]
    assert first["regex_uri"] == [r"^/workflow-core/tea-tour/care\.nudge_staff$", "/api/internal/workflow-core/tea-tour/care.nudge_staff"]
    # The identity is the gateway's: the core secret is set, whatever the caller sent is removed.
    assert first["headers"]["set"] == {"X-Dxos-Gateway": CORE_GATEWAY}
    assert "X-Dxos-App-Gateway" in first["headers"]["remove"]


def test_the_workflow_core_routes_leave_the_other_routes_alone(care_manifest):
    plain_manifest = copy.deepcopy(care_manifest)
    del plain_manifest["workflows"]
    plain = [r["id"] for r in app_routes(plain_manifest, SECRET)]
    assert [r["id"] for r in app_routes(care_manifest, SECRET) if "-wfcore-" not in r["id"]] == plain


def test_sync_accepts_and_restamps_workflow_core_routes(tmp_path, care_manifest):
    repo = make_repo(tmp_path)
    routes = app_routes(care_manifest, SECRET)
    wf_routes(routes)[0]["plugins"]["proxy-rewrite"]["headers"]["set"] = {"X-Dxos-Gateway": "stale"}
    wf_routes(routes)[0]["vars"] = [["server_port", "==", "9080"]]  # rebuilt: only the internal listener may reach it
    write_fragment(repo, "tea-tour", routes)
    sync_gateway(repo)
    merged = by_id(yaml.safe_load((repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8"))["routes"])
    assert merged["app-tea-tour-wfcore-1"]["plugins"]["proxy-rewrite"]["headers"]["set"] == {"X-Dxos-Gateway": CORE_GATEWAY}
    assert merged["app-tea-tour-wfcore-1"]["vars"] == [["server_port", "==", "9081"]]
    assert merged["app-tea-tour-wfcore-2"]["uri"] == "/workflow-core/tea-tour/care.daily_digest"


@pytest.mark.parametrize("field,value", [("uri", "/workflow-core/hello/care.nudge_staff"), ("uri", "/workflow-core/tea-tour/care.other"),
                                         ("uri", "/workflow-core/tea-tour/*"), ("uri", "/api/internal/app-core/tea-tour/*")])
def test_sync_refuses_a_forged_workflow_core_route(tmp_path, care_manifest, field, value):
    repo = make_repo(tmp_path)
    sync_gateway(repo)
    target = repo / "docker" / "runtime" / "gateway" / "apisix.yaml"
    before = target.read_bytes()
    routes = app_routes(care_manifest, SECRET)
    wf_routes(routes)[0][field] = value
    write_fragment(repo, "tea-tour", routes)
    with pytest.raises(GatewayError, match="tea-tour"):
        sync_gateway(repo)
    assert target.read_bytes() == before


def test_sync_refuses_a_workflow_core_route_that_rewrites_to_another_app(tmp_path, care_manifest):
    repo = make_repo(tmp_path)
    routes = app_routes(care_manifest, SECRET)
    wf_routes(routes)[0]["plugins"]["proxy-rewrite"]["regex_uri"] = [r"^/workflow-core/tea-tour/care\.nudge_staff$", "/api/internal/workflow-core/hello/care.nudge_staff"]
    write_fragment(repo, "tea-tour", routes)
    with pytest.raises(GatewayError, match="tea-tour"):
        sync_gateway(repo)


# --- event and read routes (v2.5 batch 3, spec 4.2 and 5) -------------------------------------------------------------------

@pytest.fixture
def plugin_manifest(manifest):
    manifest["id"] = "coop-ledger"
    manifest["requires"] = {"core": ">=1.44.0", "services": ["events"]}
    manifest["events"] = {"receive": [{"name": "intake", "on": ["a.b.c"], "path": "/events/intake"},
                                      {"name": "lighting", "on": ["a.b.d"], "path": "/events/lighting"}]}
    manifest["reads"] = {"provide": [{"name": "seasons", "path": "/internal/reads/seasons"}]}
    return manifest


def test_each_receiver_gets_an_internal_post_route_for_the_actor_only(plugin_manifest, base_text):
    routes = merged_routes(base_text, {"coop-ledger": app_routes(plugin_manifest, SECRET)})
    assert sorted(i for i in routes if "-event-" in i) == ["app-coop-ledger-event-1", "app-coop-ledger-event-2"]
    route = routes["app-coop-ledger-event-2"]
    assert route["uri"] == "/apps/coop-ledger/events/lighting"
    assert route["methods"] == ["POST"] and route["priority"] == 100 and route["vars"] == [["server_port", "==", "9081"]]
    oidc = route["plugins"]["openid-connect"]
    assert oidc["claim_schema"]["required"] == ["aud", "azp"]
    assert oidc["claim_schema"]["properties"]["azp"] == {"enum": ["dxos-apps-actor"]} and oidc["claim_schema"]["properties"]["aud"] == AUD
    assert "realm_access" not in oidc["claim_schema"]["properties"]
    assert route["plugins"]["proxy-rewrite"]["regex_uri"] == ["^/apps/coop-ledger(/.*)?$", "$1"]


def test_each_provided_read_gets_an_internal_get_route_for_the_actor_only(plugin_manifest, base_text):
    route = merged_routes(base_text, {"coop-ledger": app_routes(plugin_manifest, SECRET)})["app-coop-ledger-read-1"]
    assert route["uri"] == "/apps/coop-ledger/internal/reads/seasons"
    assert route["methods"] == ["GET"] and route["priority"] == 100 and route["vars"] == [["server_port", "==", "9081"]]
    assert route["plugins"]["openid-connect"]["claim_schema"]["properties"]["azp"] == {"enum": ["dxos-apps-actor"]}


def test_event_and_read_routes_set_the_app_secret_and_strip_the_acting_headers(plugin_manifest):
    routes = by_id(app_routes(plugin_manifest, SECRET))
    for route_id in ("app-coop-ledger-event-1", "app-coop-ledger-event-2", "app-coop-ledger-read-1"):
        assert routes[route_id]["plugins"]["proxy-rewrite"]["headers"] == {"set": GATEWAY, "remove": ACTING}, route_id


def test_no_receiver_and_no_read_means_no_such_route(manifest):
    assert not [i for i in by_id(app_routes(manifest, SECRET)) if "-event-" in i or "-read-" in i]


def test_sync_accepts_event_and_read_routes_and_strips_an_old_fragment(tmp_path, plugin_manifest):
    repo = make_repo(tmp_path)
    routes = app_routes(plugin_manifest, SECRET)
    for route in routes:
        route["plugins"]["proxy-rewrite"].pop("headers", None)
    write_fragment(repo, "coop-ledger", routes)
    sync_gateway(repo)
    text = (repo / "docker" / "runtime" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    merged = by_id(yaml.safe_load(text)["routes"])
    for route_id in ("app-coop-ledger-event-1", "app-coop-ledger-read-1"):
        headers = merged[route_id]["plugins"]["proxy-rewrite"]["headers"]
        assert headers["remove"] == ACTING and GATEWAY_HEADER_NAME in headers["set"]


GATEWAY_HEADER_NAME = "X-Dxos-App-Gateway"


@pytest.mark.parametrize("field,value", [("uri", "/apps/tea-tour/events/x"), ("uri", "/api/data/graphql"), ("id", "app-tea-tour-event-1"),
                                         ("vars", [["server_port", "==", "9080"]])])
@pytest.mark.parametrize("kind", ["event", "read"])
def test_sync_rejects_an_event_or_read_route_naming_another_app(tmp_path, plugin_manifest, kind, field, value):
    repo = make_repo(tmp_path)
    routes = [r for r in app_routes(plugin_manifest, SECRET) if f"-{kind}-" in r["id"]]
    routes[0][field] = value
    write_fragment(repo, "coop-ledger", routes)
    with pytest.raises(GatewayError, match="coop-ledger"):
        sync_gateway(repo)
