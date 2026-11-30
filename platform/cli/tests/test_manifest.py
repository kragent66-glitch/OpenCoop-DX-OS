# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import copy
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from dxos_cli.manifest import RESERVED_SCHEMAS, load_manifest, read_core_version, schema_name, validate_manifest

FIXTURES = Path(__file__).parent / "fixtures"
CLI_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture
def valid():
    return load_manifest(FIXTURES / "valid")


def errors(data, core="1.7.0", installed=frozenset()):
    return validate_manifest(data, core, set(installed))


def mutated(valid, **changes):
    data = copy.deepcopy(valid)
    data.update(changes)
    return data


def test_valid_manifest_has_no_errors(valid):
    assert errors(valid, core="1.8.0") == []


def test_rejects_unknown_field(valid):
    errs = errors(mutated(valid, privileged=True), core="1.8.0")
    assert len(errs) == 1 and "privileged" in errs[0]


@pytest.mark.parametrize("bad", ["Tea", "a", "1tea", "tea_tour", "a" * 32])
def test_rejects_bad_id(valid, bad):
    errs = errors(mutated(valid, id=bad), core="1.8.0")
    assert errs and all("id" in e for e in errs)


def test_rejects_installed_id(valid):
    errs = errors(valid, core="1.8.0", installed={"tea-tour"})
    assert len(errs) == 1 and "tea-tour" in errs[0]


def test_rejects_non_osi_license(valid):
    errs = errors(mutated(valid, license="BUSL-1.1"), core="1.8.0")
    assert len(errs) == 1 and "license" in errs[0] and "BUSL-1.1" in errs[0]


def test_rejects_core_too_old(valid):
    errs = errors(mutated(valid, requires={"core": ">=9.0.0"}), core="1.8.0")
    assert len(errs) == 1 and "requires.core" in errs[0]


def test_rejects_unpinned_image(valid):
    runtime = {"image": "ghcr.io/x/y:latest", "port": 8080, "health": "/healthz"}
    errs = errors(mutated(valid, runtime=runtime), core="1.8.0")
    assert errs and any("runtime.image" in e for e in errs)


def test_accepts_digest_pinned_image(valid):
    image = "ghcr.io/x/y@sha256:" + "a" * 64
    runtime = {"image": image, "port": 8080, "health": "/healthz"}
    assert errors(mutated(valid, runtime=runtime), core="1.8.0") == []


@pytest.mark.parametrize("bad", ["/../x", "//x", "/Ab"])
def test_rejects_route_traversal(valid, bad):
    routes = {"protected": {bad: ["manager"]}}
    errs = errors(mutated(valid, routes=routes), core="1.8.0")
    assert errs and any("routes" in e for e in errs)


def test_rejects_menu_path_traversal(valid):
    menu = [{"label": "x", "path": "/../x", "roles": ["manager"]}]
    errs = errors(mutated(valid, menu=menu), core="1.8.0")
    assert errs and any("menu" in e for e in errs)


def test_rejects_unknown_role(valid):
    routes = {"protected": {"/": ["admin"]}}
    errs = errors(mutated(valid, routes=routes), core="1.8.0")
    assert errs and any("admin" in e or "routes" in e for e in errs)


def test_accepts_the_accountant_role(valid):
    menu = [{"label": "x", "path": "/", "roles": ["accountant", "manager"]}]
    assert errors(mutated(valid, routes={"protected": {"/": ["accountant"]}}, menu=menu), core="1.8.0") == []


def test_accepts_a_custom_exec_healthcheck(valid):
    runtime = {"build": ".", "port": 8080, "health": "/healthz", "healthcheck": ["CMD", "node", "-e", "process.exit(0)"]}
    assert errors(mutated(valid, runtime=runtime), core="1.8.0") == []


@pytest.mark.parametrize("bad", [[], ["CMD"], ["CMD-SHELL", "true"], ["node", "-e", "1"], "node -e 1", ["CMD", 1], ["CMD", ""]])
def test_rejects_a_bad_healthcheck(valid, bad):
    runtime = {"build": ".", "port": 8080, "health": "/healthz", "healthcheck": bad}
    errs = errors(mutated(valid, runtime=runtime), core="1.8.0")
    assert errs and any("healthcheck" in e or "runtime" in e for e in errs)


def test_rejects_prefix_both_public_and_protected(valid):
    routes = {"public": ["/public/", "/guide"], "protected": {"/": ["manager"], "/guide": ["farmer"]}}
    errs = errors(mutated(valid, routes=routes), core="1.8.0")
    assert len(errs) == 1 and "routes" in errs[0] and "'/guide'" in errs[0]


def test_rejects_protected_prefix_under_public_prefix(valid):
    # The web proxy treats a path as public by prefix, so a protected path under a public prefix gets no token.
    routes = {"public": ["/"], "protected": {"/admin/": ["manager"]}}
    errs = errors(mutated(valid, routes=routes), core="1.8.0")
    assert len(errs) == 1 and "routes" in errs[0] and "'/admin/'" in errs[0] and "'/'" in errs[0]
    # tea-tour's shape: the protected '/' is the parent of the public prefix, not under it.
    routes = {"public": ["/public/"], "protected": {"/": ["manager"], "/guide": ["farmer"]}}
    assert errors(mutated(valid, routes=routes), core="1.8.0") == []


def test_rejects_ports_field(valid):
    errs = errors(mutated(valid, ports=["8080:8080"]), core="1.8.0")
    assert len(errs) == 1 and "ports" in errs[0]


def test_schema_name_replaces_dashes():
    assert schema_name("tea-tour") == "app_tea_tour"


def test_a_reserved_schema_is_refused(valid):
    errs = errors(mutated(valid, id="tea"), core="1.8.0")
    assert len(errs) == 1 and "app_tea" in errs[0] and "dành riêng" in errs[0]
    assert RESERVED_SCHEMAS == {"core", "app_tea"}


@pytest.mark.parametrize("app_id", ["tea-shop", "tea-tour", "tea-cupping", "core"])
def test_ids_next_to_the_reserved_schemas_stay_valid(valid, app_id):
    # "core" maps to app_core: the reserved schema is core, not app_core.
    assert schema_name(app_id) not in RESERVED_SCHEMAS
    assert errors(mutated(valid, id=app_id), core="1.8.0") == []


def test_cli_validate_refuses_the_reserved_id(tmp_path):
    shutil.copytree(FIXTURES / "valid", tmp_path / "tea")
    manifest = tmp_path / "tea" / "app.yaml"
    manifest.write_text(manifest.read_text(encoding="utf-8").replace("id: tea-tour", "id: tea"), encoding="utf-8")
    bad = run_cli("validate", str(tmp_path / "tea"))
    assert bad.returncode == 1 and "app_tea" in bad.stderr


def test_read_core_version(tmp_path):
    (tmp_path / "apps" / "web").mkdir(parents=True)
    (tmp_path / "apps" / "web" / "package.json").write_text('{"version": "1.7.0"}')
    assert read_core_version(tmp_path) == "1.7.0"


def run_cli(*args):
    return subprocess.run(
        [sys.executable, "-m", "dxos_cli", *args],
        cwd=CLI_DIR, capture_output=True, text=True,
        env={"DXOS_REPO_ROOT": str(CLI_DIR.parents[1]), "PATH": ""},
    )


def test_cli_validate_exit_codes():
    ok = run_cli("validate", str(FIXTURES / "valid"))
    assert ok.returncode == 0, ok.stderr
    bad = run_cli("validate", str(FIXTURES / "invalid"))
    assert bad.returncode == 1 and "ports" in bad.stderr
    missing = run_cli("validate", str(FIXTURES / "nope"))
    assert missing.returncode == 1


def test_cli_manifest_id_prints_only_a_valid_id():
    ok = run_cli("manifest-id", str(FIXTURES / "valid"))
    assert ok.returncode == 0, ok.stderr
    assert ok.stdout == "tea-tour\n"
    bad = run_cli("manifest-id", str(FIXTURES / "invalid"))
    assert bad.returncode == 1 and "ports" in bad.stderr and bad.stdout == ""


def test_accepts_description(valid):
    assert errors(mutated(valid, description="Ứng dụng mẫu."), core="1.8.0") == []


@pytest.mark.parametrize("bad", ["", "a" * 201])
def test_rejects_bad_description(valid, bad):
    errs = errors(mutated(valid, description=bad), core="1.8.0")
    assert errs and any("description" in e for e in errs)


STORE_FULL = {
    "category": "tourism",
    "icon": "leaf",
    "about": "About text",
    "data": ["one"],
    "personal_data": "None",
    "core_reads": ["members"],
    "screenshots": [{"file": "shots/a.png", "caption": "A"}],
}


def with_store(valid, **changes):
    return mutated(valid, store={**STORE_FULL, **changes})


def test_store_block_is_optional(valid):
    assert "store" not in valid and errors(valid, core="1.8.0") == []


def test_store_block_accepts_every_key(valid):
    assert errors(with_store(valid), core="1.8.0") == []


@pytest.mark.parametrize(
    "changes",
    [
        {"extra": 1},
        {"category": "other"},
        {"icon": "rocket"},
        {"about": "a" * 2001},
        {"data": ["x"] * 9},
        {"screenshots": [{"file": "a.png", "caption": "c"}] * 5},
        {"screenshots": [{"file": "../x.png", "caption": "c"}]},
        {"screenshots": [{"file": "/x.png", "caption": "c"}]},
        {"screenshots": [{"file": "x.png"}]},
    ],
)
def test_store_block_refuses(valid, changes):
    assert errors(with_store(valid, **changes), core="1.8.0")


def test_accepts_feed_under_a_protected_prefix(valid):
    assert errors(mutated(valid, feed="/feed"), core="1.8.0") == []


@pytest.mark.parametrize("bad", ["feed", "/a.json", "//x", "/a/../b"])
def test_rejects_malformed_feed(valid, bad):
    errs = errors(mutated(valid, feed=bad), core="1.8.0")
    assert errs and all("feed" in e for e in errs)


def test_rejects_feed_without_a_protected_prefix(valid):
    data = mutated(valid, feed="/feed")
    data["routes"] = {"protected": {"/books/": ["manager"]}}
    errs = errors(data, core="1.8.0")
    assert len(errs) == 1 and "feed" in errs[0]


def test_accepts_feed_covered_by_a_narrow_prefix(valid):
    data = mutated(valid, feed="/books/feed")
    data["routes"] = {"protected": {"/books/": ["manager"]}}
    assert errors(data, core="1.8.0") == []


ACTION = {
    "name": "promotion.create",
    "title_vi": "Tạo khuyến mãi",
    "risk": "medium",
    "approver_roles": ["manager"],
    "money": True,
    "path": "/agent/actions/promotion-create",
    "payload": {
        "type": "object",
        "required": ["product_id", "discount_pct"],
        "additionalProperties": False,
        "properties": {
            "product_id": {"type": "string", "maxLength": 64},
            "discount_pct": {"type": "integer", "minimum": 5, "maximum": 30},
            "ratio": {"type": "number", "minimum": 0},
            "gift": {"type": "boolean"},
            "tier": {"type": "string", "enum": ["a", "b"]},
        },
    },
    "preview_vi": "Giảm {discount_pct}% cho sản phẩm {product_name}",
}


def with_agent(valid, action=None, **block):
    """A valid manifest whose protected prefix covers /agent/, with an agent block."""
    data = copy.deepcopy(valid)
    data["routes"] = {"protected": {"/": ["manager"]}}
    data["agent"] = {"suggestions": "/agent/suggestions", "actions": [action or copy.deepcopy(ACTION)], **block}
    return data


def action_with(**changes):
    return {**copy.deepcopy(ACTION), **changes}


def test_agent_block_is_optional_and_accepted(valid):
    assert "agent" not in valid
    assert errors(with_agent(valid), core="1.8.0") == []


@pytest.mark.parametrize(
    "action",
    [
        action_with(name="Bad Name"),
        action_with(name="ab"),
        action_with(title_vi=""),
        action_with(title_vi="x" * 81),
        action_with(risk="critical"),
        action_with(approver_roles=["farmer"]),
        action_with(approver_roles=[]),
        action_with(money="yes"),
        action_with(path="/Agent/x"),
        action_with(extra=1),
        {k: v for k, v in ACTION.items() if k != "payload"},
        {k: v for k, v in ACTION.items() if k != "preview_vi"},
    ],
)
def test_agent_action_refuses(valid, action):
    assert errors(with_agent(valid, action), core="1.8.0")


def test_agent_block_refuses_unknown_key_and_too_many_actions(valid):
    assert errors(with_agent(valid, extra=1), core="1.8.0")
    many = [action_with(name=f"act.n{n}", path=f"/agent/actions/a{n}") for n in range(11)]
    data = with_agent(valid)
    data["agent"]["actions"] = many
    assert errors(data, core="1.8.0")
    data["agent"]["actions"] = many[:10]
    assert errors(data, core="1.8.0") == []


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "array"},
        {"type": "object", "properties": {}},  # additionalProperties false is required
        {"type": "object", "additionalProperties": True, "properties": {}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "object"}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "pattern": "^x$"}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "format": "uri"}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "$ref": "#/x"}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "minimum": 1}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "integer", "maxLength": 3}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "integer", "minimum": 5, "maximum": 1}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "minLength": 5, "maxLength": 1}}},
        {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string", "enum": [1]}}},
        {"type": "object", "additionalProperties": False, "required": ["b"], "properties": {"a": {"type": "string"}}},
        {"type": "object", "additionalProperties": False, "properties": {"_labels": {"type": "string"}}},
        {"type": "object", "additionalProperties": False, "properties": {"A-b": {"type": "string"}}},
        {"type": "object", "additionalProperties": False, "oneOf": [], "properties": {}},
    ],
)
def test_agent_payload_schema_is_a_strict_subset(valid, payload):
    assert errors(with_agent(valid, action_with(payload=payload)), core="1.8.0")


def test_agent_paths_must_be_under_a_protected_prefix(valid):
    data = with_agent(valid)
    data["routes"] = {"protected": {"/admin/": ["manager"]}}
    errs = errors(data, core="1.8.0")
    assert len(errs) == 2 and any("agent.suggestions" in e for e in errs) and any("promotion-create" in e for e in errs)


def test_agent_paths_must_not_be_under_a_public_prefix(valid):
    data = with_agent(valid)
    data["routes"] = {"public": ["/agent/"], "protected": {"/": ["manager"]}}
    errs = errors(data, core="1.8.0")
    assert errs and all("public" in e or "công khai" in e for e in errs)


def test_agent_action_names_and_paths_are_unique(valid):
    data = with_agent(valid)
    data["agent"]["actions"].append(copy.deepcopy(ACTION))
    errs = errors(data, core="1.8.0")
    assert any("promotion.create" in e for e in errs) and any("promotion-create" in e for e in errs)


def test_generated_app_may_not_declare_agent_actions(valid):
    # H2, test 29: an app a person did not write may not act for the cooperative.
    data = with_agent(valid)
    assert errors({**data, "generated": False}, core="1.8.0") == []
    errs = errors({**data, "id": "gen-tea-log", "generated": True}, core="1.8.0")
    assert len(errs) == 1 and "generated" in errs[0] and "agent.actions" in errs[0]
    assert errors({**valid, "id": "gen-tea-log", "generated": True}, core="1.8.0") == []


def test_generated_flag_and_gen_prefix_go_together(valid):
    # M13: only a builder-made app may take a gen- id, and it must say so; the id picks its private network.
    errs = errors({**valid, "generated": True}, core="1.8.0")
    assert len(errs) == 1 and "gen-" in errs[0]
    errs = errors({**valid, "id": "gen-tea-log"}, core="1.8.0")
    assert len(errs) == 1 and "generated" in errs[0]
    assert errors({**valid, "id": "gen-tea-log", "generated": False}, core="1.8.0") != []
    assert errors({**valid, "id": "gen-ab", "generated": True}, core="1.8.0") != []  # too short after the prefix


def test_services_accepts_the_three_names(valid):
    requires = {"core": ">=1.27.0", "services": ["audit", "files", "notify"]}
    assert errors(mutated(valid, requires=requires), core="1.27.0") == []


def test_services_rejects_unknown_and_duplicate(valid):
    for services in (["audit", "audit"], ["zalo"]):
        requires = {"core": ">=1.27.0", "services": services}
        assert any("services" in e for e in errors(mutated(valid, requires=requires), core="1.27.0"))


def test_new_key_needs_core_1_27(valid):
    requires = {"core": ">=1.26.0", "services": ["audit"]}
    assert any("1.27.0" in e for e in errors(mutated(valid, requires=requires), core="1.27.0"))


def test_events_service_with_core_1_32_is_valid(valid):
    requires = {"core": ">=1.32.0", "services": ["audit", "events"]}
    assert errors(mutated(valid, requires=requires), core="1.32.0") == []


def test_events_service_needs_core_1_32(valid):
    requires = {"core": ">=1.31.0", "services": ["events"]}
    errs = errors(mutated(valid, requires=requires), core="1.32.0")
    assert any("events" in e and "1.32.0" in e for e in errs)


def test_other_services_keep_the_old_floor(valid):
    requires = {"core": ">=1.27.0", "services": ["audit", "files", "notify"]}
    assert errors(mutated(valid, requires=requires), core="1.32.0") == []


def test_generated_app_cannot_declare_services(valid):
    requires = {"core": ">=1.27.0", "services": ["audit"]}
    errs = errors(mutated(valid, id="gen-abc", generated=True, requires=requires), core="1.27.0")
    assert any("requires.services" in e and "generated" in e for e in errs)


def with_pack(valid, pack, core=">=1.29.0", **extra):
    return mutated(valid, pack=pack, requires={"core": core}, **extra)


def test_pack_with_core_1_29_is_valid(valid):
    assert errors(with_pack(valid, "tea-core"), core="1.29.0") == []


def test_pack_needs_core_1_29(valid):
    errs = errors(with_pack(valid, "tea-core", core=">=1.28.0"), core="1.29.0")
    assert any("pack" in e and "1.29.0" in e for e in errs)


@pytest.mark.parametrize("bad", ["Tea", "", "t", "tea_core", "a" * 32])
def test_pack_name_is_checked(valid, bad):
    errs = errors(with_pack(valid, bad), core="1.29.0")
    assert errs and all("pack" in e for e in errs)


def test_generated_app_cannot_declare_pack(valid):
    errs = errors(with_pack(valid, "tea-core", id="gen-abc", generated=True), core="1.29.0")
    assert any("pack" in e and "generated" in e for e in errs)


def test_manifest_without_pack_keeps_the_old_floor(valid):
    requires = {"core": ">=1.27.0", "services": ["audit"]}
    assert errors(mutated(valid, requires=requires), core="1.29.0") == []


TANK = {"kind": "sample_tank", "label_vi": "Bể mẫu", "ngsi_type": "Tank",
        "sensors": [{"name": "level", "unit": "cm", "min": 0, "max": 300},
                    {"name": "water_temp", "unit": "°C", "min": 0, "max": 50}]}


def with_types(valid, types, core=">=1.27.0", **extra):
    return mutated(valid, requires={"core": core}, telemetry={"asset_types": types}, **extra)


def test_asset_types_accepts_the_sample_tank(valid):
    assert errors(with_types(valid, [TANK]), core="1.27.0") == []


def tank(**changes):
    return {**TANK, **changes}


def sensor(**changes):
    return {"name": "level", "unit": "cm", "min": 0, "max": 300, **changes}


@pytest.mark.parametrize("bad", [
    tank(kind="plot"), tank(kind="batch"), tank(kind="Tank"), tank(kind="a"), tank(label_vi=""), tank(label_vi="x" * 61),
    tank(ngsi_type="tank"), tank(sensors=[]), tank(sensors=[sensor(name=f"s_{n:02d}") for n in range(13)]),
    tank(sensors=[sensor(min=5, max=5)]), tank(sensors=[sensor(min=300, max=0)]), tank(sensors=[sensor(min=float("nan"))]),
    tank(sensors=[sensor(max=float("inf"))]), tank(sensors=[sensor(), sensor()]), tank(sensors=[sensor(unit="")]),
    tank(sensors=[sensor(name="Level")]),
], ids=lambda t: str(t)[:60])
def test_asset_types_rejects_a_bad_type(valid, bad):
    assert any("telemetry" in e for e in errors(with_types(valid, [bad]), core="1.27.0"))


def test_asset_types_rejects_six_kinds(valid):
    types = [tank(kind=f"kind_{n}") for n in range(6)]
    assert any("telemetry" in e for e in errors(with_types(valid, types), core="1.27.0"))


def test_asset_types_rejects_a_duplicate_kind(valid):
    assert any("sample_tank" in e for e in errors(with_types(valid, [TANK, TANK]), core="1.27.0"))


def test_asset_types_need_core_1_27(valid):
    assert any("1.27.0" in e for e in errors(with_types(valid, [TANK], core=">=1.26.0"), core="1.27.0"))


def test_generated_app_cannot_declare_telemetry(valid):
    errs = errors(with_types(valid, [TANK], id="gen-abc", generated=True), core="1.27.0")
    assert any("telemetry" in e and "generated" in e for e in errs)


def test_two_kinds_may_not_share_an_ngsi_type(valid):
    errs = errors(with_types(valid, [TANK, tank(kind="sample_tank_b")]), core="1.27.0")
    assert any("Tank" in e and "ngsi_type" in e for e in errs)


def test_the_default_ngsi_type_counts_too(valid):
    # kind "tank" without ngsi_type is effectively "Tank", like the declared type of sample_tank
    plain = {k: v for k, v in TANK.items() if k != "ngsi_type"}
    errs = errors(with_types(valid, [TANK, {**plain, "kind": "tank"}]), core="1.27.0")
    assert any("Tank" in e and "ngsi_type" in e for e in errs)
    assert errors(with_types(valid, [TANK, {**plain, "kind": "sample_pump"}]), core="1.27.0") == []


WORKER = {"name": "tank-watch", "path": "/agent/tank-watch", "every_minutes": 30}
DASHBOARD = {"id": "tank-overview", "title_vi": "Tổng quan bể", "path": "/dashboards/tank-overview", "roles": ["manager", "officer"]}


def with_workers(valid, workers=None, suggestions=False, core=">=1.27.0", **extra):
    data = with_agent(valid)
    data["requires"] = {"core": core}
    if not suggestions:
        del data["agent"]["suggestions"]
    data["agent"]["workers"] = [copy.deepcopy(WORKER)] if workers is None else workers
    data.update(extra)
    return data


def with_dashboards(valid, dashboards=None, protected=None, core=">=1.27.0", **extra):
    data = mutated(valid, requires={"core": core}, dashboards=[copy.deepcopy(DASHBOARD)] if dashboards is None else dashboards, **extra)
    data["routes"] = {"protected": protected or {"/": ["manager", "officer"]}}
    return data


def test_workers_without_suggestions_are_accepted(valid):
    assert errors(with_workers(valid), core="1.27.0") == []


def test_workers_beside_suggestions_are_accepted(valid):
    assert errors(with_workers(valid, suggestions=True), core="1.27.0") == []


def test_actions_alone_are_refused(valid):
    data = with_workers(valid)
    del data["agent"]["workers"]
    assert any("agent" in e for e in errors(data, core="1.27.0"))


@pytest.mark.parametrize("minutes", [29, 1441, 30.5, "30"])
def test_worker_interval_is_between_30_and_1440(valid, minutes):
    assert any("every_minutes" in e for e in errors(with_workers(valid, [{**WORKER, "every_minutes": minutes}]), core="1.27.0"))


@pytest.mark.parametrize("minutes", [30, 1440])
def test_worker_interval_bounds_are_accepted(valid, minutes):
    assert errors(with_workers(valid, [{**WORKER, "every_minutes": minutes}]), core="1.27.0") == []


def test_worker_path_must_be_under_a_protected_prefix(valid):
    data = with_workers(valid)
    data["routes"] = {"protected": {"/x/": ["manager"]}}
    assert any("agent.workers.0.path" in e for e in errors(data, core="1.27.0"))


def test_worker_path_may_not_be_public(valid):
    data = with_workers(valid)
    data["routes"] = {"public": ["/agent/"], "protected": {"/": ["manager"]}}
    assert any("agent.workers.0.path" in e and "công khai" in e for e in errors(data, core="1.27.0"))


def test_worker_path_may_not_equal_suggestions_or_an_action_path(valid):
    same_suggestions = with_workers(valid, [{**WORKER, "path": "/agent/suggestions"}], suggestions=True)
    assert any("agent.workers.0.path" in e for e in errors(same_suggestions, core="1.27.0"))
    same_action = with_workers(valid, [{**WORKER, "path": ACTION["path"]}])
    assert any("agent.workers.0.path" in e for e in errors(same_action, core="1.27.0"))


def test_worker_names_and_paths_are_unique(valid):
    twin = {**WORKER, "path": "/agent/other"}
    assert any("tank-watch" in e for e in errors(with_workers(valid, [WORKER, twin]), core="1.27.0"))
    assert any("/agent/tank-watch" in e for e in errors(with_workers(valid, [WORKER, {**WORKER, "name": "other"}]), core="1.27.0"))


def test_six_workers_are_refused_and_five_accepted(valid):
    many = [{**WORKER, "name": f"watch-{n}", "path": f"/agent/watch-{n}"} for n in range(6)]
    assert any("workers" in e for e in errors(with_workers(valid, many), core="1.27.0"))
    assert errors(with_workers(valid, many[:5]), core="1.27.0") == []


@pytest.mark.parametrize("bad", [{**WORKER, "name": "Tank"}, {**WORKER, "name": "a"}, {**WORKER, "extra": 1}])
def test_a_bad_worker_is_refused(valid, bad):
    assert any("workers" in e for e in errors(with_workers(valid, [bad]), core="1.27.0"))


def test_workers_need_core_1_27(valid):
    assert any("1.27.0" in e and "agent.workers" in e for e in errors(with_workers(valid, core=">=1.26.0"), core="1.27.0"))


def test_a_generated_app_cannot_declare_workers(valid):
    data = with_workers(valid, id="gen-abc", generated=True)
    assert any("agent.workers" in e and "generated" in e for e in errors(data, core="1.27.0"))


def test_suggestions_and_actions_still_validate_without_the_new_core(valid):
    assert errors(with_agent(valid), core="1.8.0") == []


def test_dashboards_are_accepted(valid):
    assert errors(with_dashboards(valid), core="1.27.0") == []


def test_a_dashboard_may_not_list_a_role_its_prefix_does_not_allow(valid):
    data = with_dashboards(valid, protected={"/": ["manager"]})
    assert any("dashboards.0.roles" in e and "officer" in e for e in errors(data, core="1.27.0"))


def test_a_dashboard_path_must_be_under_a_protected_prefix(valid):
    data = with_dashboards(valid, protected={"/x/": ["manager", "officer"]})
    assert any("dashboards.0.path" in e for e in errors(data, core="1.27.0"))


def test_dashboard_ids_are_unique(valid):
    assert any("tank-overview" in e for e in errors(with_dashboards(valid, [DASHBOARD, DASHBOARD]), core="1.27.0"))


def test_seven_dashboards_are_refused_and_six_accepted(valid):
    many = [{**DASHBOARD, "id": f"board-{n}"} for n in range(7)]
    assert any("dashboards" in e for e in errors(with_dashboards(valid, many), core="1.27.0"))
    assert errors(with_dashboards(valid, many[:6]), core="1.27.0") == []


@pytest.mark.parametrize("bad", [{**DASHBOARD, "id": "Tank"}, {**DASHBOARD, "title_vi": ""}, {**DASHBOARD, "title_vi": "x" * 61},
                                 {**DASHBOARD, "roles": []}, {**DASHBOARD, "roles": ["boss"]}, {**DASHBOARD, "path": "../x"}])
def test_a_bad_dashboard_is_refused(valid, bad):
    assert any("dashboards" in e for e in errors(with_dashboards(valid, [bad]), core="1.27.0"))


def test_dashboards_need_core_1_27(valid):
    assert any("1.27.0" in e and "dashboards" in e for e in errors(with_dashboards(valid, core=">=1.26.0"), core="1.27.0"))


def test_a_generated_app_may_declare_dashboards(valid):
    assert errors(with_dashboards(valid, id="gen-abc", generated=True), core="1.27.0") == []


@pytest.mark.parametrize("name", ["id", "type", "name"])
def test_a_sensor_may_not_overwrite_an_entity_key(valid, name):
    errs = errors(with_types(valid, [tank(sensors=[sensor(name=name)])]), core="1.27.0")
    assert any("sensors.0.name" in e and name in e for e in errs)
