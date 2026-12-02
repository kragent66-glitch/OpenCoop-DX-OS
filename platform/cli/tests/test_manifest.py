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


def test_accountant_may_approve_money_actions_only(valid):
    ok = action_with(approver_roles=["accountant", "manager"], money=True)
    assert errors(with_agent(valid, ok), core="1.8.0") == []
    bad = action_with(approver_roles=["accountant", "manager"], money=False)
    msgs = errors(with_agent(valid, bad), core="1.8.0")
    assert any("accountant" in m and "money" in m for m in msgs)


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


# ---- Manifest v2 keys (1.34.0 guardrails, 1.35.0 event keys, 1.36.0 intake) ----

GUARD_FLOOR, EVENT_FLOOR, INTAKE_FLOOR = "1.34.0", "1.35.0", "1.36.0"
FEED_ACTION = {
    "name": "record_feeding", "title_vi": "Ghi cho ăn", "risk": "medium", "approver_roles": ["manager", "officer"],
    "money": False, "path": "/agent/actions/record-feeding", "preview_vi": "Cho ăn {amount_kg} kg",
    "payload": {"type": "object", "required": ["pond_code", "amount_kg"], "additionalProperties": False,
                "properties": {"pond_code": {"type": "string", "maxLength": 40}, "amount_kg": {"type": "number", "minimum": 0},
                               "note": {"type": "string", "maxLength": 200}}},
}


def v2(valid, floor=INTAKE_FLOOR, action=None, agent=None, **changes):
    """A manifest with one action (FEED_ACTION plus `action`) and an `agent` block (plus `agent`) requiring core `floor`."""
    data = with_agent(valid, {**copy.deepcopy(FEED_ACTION), **(action or {})}, **(agent or {}))
    data["requires"] = {"core": f">={floor}"}
    data.update(changes)
    return data


FULL_ACTION = {
    "editable": ["amount_kg", "note"], "food_safety": True,
    "guardrails": {"bounds": {"amount_kg": {"max": 200, "reason_vi": "Quá 200 kg một lần."}}, "checks": ["pond_active"]},
    "origins": ["agent", "user"], "starters": ["farmer", "officer"], "photo": "optional",
    "intake": {"examples_vi": ["cho ao 3 ăn 20kg"], "fields": {"amount_kg": {"description_vi": "Khối lượng thức ăn, kg"}}},
}


def v2_full(valid, **action):
    return v2(valid, action={**FULL_ACTION, **action}, agent={"checks_path": "/agent/checks"})


def test_every_new_action_key_is_accepted_together(valid):
    assert errors(v2_full(valid), core=INTAKE_FLOOR) == []


def test_an_action_without_new_keys_is_valid_below_the_floors(valid):
    assert errors(v2(valid, floor="1.0.0"), core="1.33.0") == []


@pytest.mark.parametrize("key,value,floor", [
    ("editable", ["amount_kg"], GUARD_FLOOR),
    ("food_safety", True, GUARD_FLOOR),
    ("guardrails", {"bounds": {"amount_kg": {"max": 5, "reason_vi": "x"}}}, GUARD_FLOOR),
    ("origins", ["agent"], INTAKE_FLOOR),
    ("photo", "none", INTAKE_FLOOR),
    ("intake", {"examples_vi": ["a"]}, INTAKE_FLOOR),
])
def test_each_action_key_needs_its_floor(valid, key, value, floor):
    extra = {"starters": ["farmer"]} if key == "origins" else {}
    low = tuple(int(p) for p in floor.split("."))
    below = ".".join(map(str, (low[0], low[1] - 1, 0)))
    assert any("requires.core" in e and key in e for e in errors(v2(valid, below, {key: value, **extra}), core=floor))
    assert not any("requires.core" in e for e in errors(v2(valid, floor, {key: value, **extra}), core=floor))


def test_starters_has_the_intake_floor(valid):
    data = v2(valid, "1.35.0", {"origins": ["agent", "user"], "starters": ["farmer"]})
    assert any("requires.core" in e and "starters" in e and INTAKE_FLOOR in e for e in errors(data, core=INTAKE_FLOOR))


def test_checks_path_and_checks_have_the_guard_floor(valid):
    action = {"guardrails": {"checks": ["pond_active"]}}
    low = v2(valid, "1.33.0", action, {"checks_path": "/agent/checks"})
    errs = errors(low, core=GUARD_FLOOR)
    assert any("requires.core" in e and "agent.checks_path" in e and GUARD_FLOOR in e for e in errs)
    assert not any("requires.core" in e for e in errors(v2(valid, GUARD_FLOOR, action, {"checks_path": "/agent/checks"}), core=GUARD_FLOOR))


def test_the_exact_floor_is_accepted_and_one_below_refused_for_worker_on_and_alert(valid):
    on = v2(valid, EVENT_FLOOR, agent={"workers": [{"name": "watch", "path": "/agent/w", "on": ["telemetry.reading.threshold_crossed"]}]})
    assert errors(on, core=EVENT_FLOOR) == []
    on["requires"] = {"core": ">=1.34.0"}
    assert any("requires.core" in e and "agent.workers.on" in e and EVENT_FLOOR in e for e in errors(on, core=EVENT_FLOOR))
    below = with_tank_alert(valid, ">=1.34.0")
    assert any("requires.core" in e and "alert" in e and EVENT_FLOOR in e for e in errors(below, core=EVENT_FLOOR))
    assert errors(with_tank_alert(valid, f">={EVENT_FLOOR}"), core=EVENT_FLOOR) == []


def with_tank_alert(valid, core, alert=None):
    sensor = {"name": "temp", "unit": "C", "min": 0, "max": 40, "alert": {"above": 35} if alert is None else alert}
    return mutated(valid, requires={"core": core}, telemetry={"asset_types": [{"kind": "tank", "label_vi": "Bể", "sensors": [sensor]}]})


def test_editable_intake_and_bounds_fields_must_exist_in_the_payload(valid):
    assert any("editable" in e and "ghost" in e for e in errors(v2(valid, action={"editable": ["ghost"]}), core=INTAKE_FLOOR))
    intake = {"fields": {"ghost": {"description_vi": "x"}}}
    assert any("intake.fields" in e and "ghost" in e for e in errors(v2(valid, action={"intake": intake}), core=INTAKE_FLOOR))
    bounds = {"bounds": {"ghost": {"max": 1, "reason_vi": "x"}}}
    assert any("bounds" in e and "ghost" in e for e in errors(v2(valid, action={"guardrails": bounds}), core=INTAKE_FLOOR))


def test_bounds_must_name_a_numeric_field(valid):
    bounds = {"bounds": {"note": {"max": 1, "reason_vi": "x"}}}
    assert any("bounds" in e and "note" in e and "số" in e for e in errors(v2(valid, action={"guardrails": bounds}), core=INTAKE_FLOOR))
    integer = {"payload": {**FEED_ACTION["payload"], "properties": {**FEED_ACTION["payload"]["properties"], "days": {"type": "integer"}}},
               "guardrails": {"bounds": {"days": {"max": 3, "reason_vi": "x"}}}}
    assert errors(v2(valid, action=integer), core=INTAKE_FLOOR) == []


def test_starters_are_required_exactly_when_origins_has_user(valid):
    assert any("starters" in e for e in errors(v2(valid, action={"origins": ["user"]}), core=INTAKE_FLOOR))
    assert any("starters" in e for e in errors(v2(valid, action={"origins": ["agent"], "starters": ["farmer"]}), core=INTAKE_FLOOR))
    assert any("starters" in e for e in errors(v2(valid, action={"starters": ["farmer"]}), core=INTAKE_FLOOR))
    assert errors(v2(valid, action={"origins": ["user"], "starters": ["accountant"]}), core=INTAKE_FLOOR) == []


def test_food_safety_needs_a_risk_above_low(valid):
    assert any("food_safety" in e for e in errors(v2(valid, action={"food_safety": True, "risk": "low"}), core=INTAKE_FLOOR))
    for risk in ("medium", "high"):
        assert errors(v2(valid, action={"food_safety": True, "risk": risk}), core=INTAKE_FLOOR) == []
    assert errors(v2(valid, action={"food_safety": False, "risk": "low"}), core=INTAKE_FLOOR) == []


def checks_manifest(valid, checks_path="/agent/checks", routes=None, **agent):
    data = v2(valid, GUARD_FLOOR, {"guardrails": {"checks": ["pond_active"]}}, {**({"checks_path": checks_path} if checks_path else {}), **agent})
    if routes:
        data["routes"] = routes
    return data


def test_checks_need_a_checks_path(valid):
    assert errors(checks_manifest(valid), core=GUARD_FLOOR) == []
    assert any("checks_path" in e for e in errors(checks_manifest(valid, checks_path=None), core=GUARD_FLOOR))


def test_checks_path_must_sit_under_a_protected_prefix_and_not_a_public_one(valid):
    outside = checks_manifest(valid, routes={"protected": {"/agent/actions/": ["manager"]}})
    assert any("agent.checks_path" in e and "routes.protected" in e for e in errors(outside, core=GUARD_FLOOR))
    public = checks_manifest(valid, routes={"public": ["/agent/checks/"], "protected": {"/": ["manager"]}})
    assert any("agent.checks_path" in e and "công khai" in e for e in errors(public, core=GUARD_FLOOR))


def test_checks_path_may_not_equal_another_agent_path(valid):
    for taken in ("/agent/suggestions", "/agent/actions/record-feeding"):
        assert any("agent.checks_path" in e and taken in e for e in errors(checks_manifest(valid, checks_path=taken), core=GUARD_FLOOR))
    worker = {"workers": [{"name": "w", "path": "/agent/checks", "every_minutes": 30}]}
    assert any("agent.checks_path" in e for e in errors(checks_manifest(valid, **worker), core=GUARD_FLOOR))


def test_at_most_three_distinct_well_named_checks(valid):
    four = {"guardrails": {"checks": ["aa", "bb", "cc", "dd"]}}
    assert errors(v2(valid, action=four, agent={"checks_path": "/agent/checks"}), core=INTAKE_FLOOR)
    assert errors(v2(valid, action={"guardrails": {"checks": ["Bad-Name"]}}, agent={"checks_path": "/agent/checks"}), core=INTAKE_FLOOR)


def test_bound_reason_is_required_and_at_most_200_chars(valid):
    long = {"bounds": {"amount_kg": {"max": 1, "reason_vi": "x" * 201}}}
    assert errors(v2(valid, action={"guardrails": long}), core=INTAKE_FLOOR)
    assert errors(v2(valid, action={"guardrails": {"bounds": {"amount_kg": {"max": 1}}}}), core=INTAKE_FLOOR)
    fits = {"bounds": {"amount_kg": {"max": 1, "reason_vi": "x" * 200}}}
    assert errors(v2(valid, action={"guardrails": fits}), core=INTAKE_FLOOR) == []


def test_intake_limits(valid):
    for intake in ({"examples_vi": ["a"] * 6}, {"examples_vi": ["a" * 121]},
                   {"fields": {"amount_kg": {"description_vi": "d" * 121}}}, {"fields": {"amount_kg": {}}}):
        assert errors(v2(valid, action={"intake": intake}), core=INTAKE_FLOOR), intake
    ok = {"examples_vi": ["a" * 120] * 5, "fields": {"amount_kg": {"description_vi": "d" * 120}}}
    assert errors(v2(valid, action={"intake": ok}), core=INTAKE_FLOOR) == []


@pytest.mark.parametrize("key,bad", [("origins", ["user", "agent"]), ("origins", []), ("photo", "maybe"),
                                     ("starters", ["agent"]), ("editable", "amount_kg")])
def test_bad_values_of_the_new_keys_are_refused(valid, key, bad):
    extra = {"origins": ["agent", "user"], "starters": ["farmer"]} if key == "starters" else {}
    assert errors(v2(valid, action={**extra, key: bad}), core=INTAKE_FLOOR)


def event_manifest(valid, workers, floor=EVENT_FLOOR):
    return v2(valid, floor, agent={"workers": workers})


@pytest.mark.parametrize("on", [
    ["telemetry.reading.threshold_crossed"], ["app.tea-tour.*"], ["app.tea-tour.feeding"], ["app.tea-tour.feeding.recorded"],
    ["telemetry.reading.threshold_crossed", "app.tea-tour.*"],
])
def test_worker_on_accepts_the_two_forms(valid, on):
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": on}]), core=EVENT_FLOOR) == []


@pytest.mark.parametrize("on", [
    ["app.other-app.*"], ["app.tea-tour"], ["app.tea-tour.a.b.c"], ["telemetry.reading.other"], ["core.anything"], ["*"],
    ["app.tea-tourx.*"],
])
def test_worker_on_refuses_other_topics(valid, on):
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": on}]), core=EVENT_FLOOR)


def test_worker_on_has_one_to_five_items_and_every_minutes_becomes_optional(valid):
    topics = ["app.tea-tour.a", "app.tea-tour.b", "app.tea-tour.c", "app.tea-tour.d", "app.tea-tour.e"]
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": topics}]), core=EVENT_FLOOR) == []
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": topics + ["app.tea-tour.f"]}]), core=EVENT_FLOOR)
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": []}]), core=EVENT_FLOOR)
    both = {"name": "watch", "path": "/agent/w", "on": ["app.tea-tour.*"], "every_minutes": 60}
    assert errors(event_manifest(valid, [both]), core=EVENT_FLOOR) == []
    assert errors(event_manifest(valid, [{"name": "watch", "path": "/agent/w"}]), core=EVENT_FLOOR)  # neither on nor every_minutes


def test_sensor_alert_must_lie_inside_min_and_max(valid):
    assert errors(with_tank_alert(valid, f">={EVENT_FLOOR}", {"below": 5, "above": 35}), core=EVENT_FLOOR) == []
    assert errors(with_tank_alert(valid, f">={EVENT_FLOOR}", {"below": 0}), core=EVENT_FLOOR) == []  # the bounds themselves
    for alert in ({"above": 41}, {"below": -1}, {"below": 5, "above": 99}):
        assert any("alert" in e for e in errors(with_tank_alert(valid, f">={EVENT_FLOOR}", alert), core=EVENT_FLOOR)), alert
    assert errors(with_tank_alert(valid, f">={EVENT_FLOOR}", {}), core=EVENT_FLOOR)  # at least one of below, above
    assert errors(with_tank_alert(valid, f">={EVENT_FLOOR}", {"inside": 3}), core=EVENT_FLOOR)


def test_a_generated_app_may_use_none_of_the_new_keys(valid):
    data = event_manifest(valid, [{"name": "watch", "path": "/agent/w", "on": ["app.gen-abc.*"]}])
    data.update(id="gen-abc", generated=True)
    assert any("generated" in e for e in errors(data, core=INTAKE_FLOOR))
    alert = with_tank_alert(valid, f">={EVENT_FLOOR}")
    alert.update(id="gen-abc", generated=True)
    assert any("generated" in e and "alert" in e for e in errors(alert, core=EVENT_FLOOR))


def test_shrimp_farm_stays_valid():
    # 0.8.0 needs core 1.45.0 (`strategy:`; 0.7.0 needed 1.38.0 for certificate upload through `PUT /files/content`, 0.3.0 needed 1.36.0 for `origins`, `starters`, `intake`, `photo`); the manifest is read
    # from the file, so a YAML 1.1 `on:` key counts too. The older core is refused, not silently accepted.
    root = Path(__file__).resolve().parents[3]
    assert errors(load_manifest(root / "miniapps" / "shrimp-farm"), core="1.45.0") == []
    assert any("1.45.0" in message for message in errors(load_manifest(root / "miniapps" / "shrimp-farm"), core="1.44.0"))


def test_an_unquoted_on_key_of_a_worker_is_read_as_on_not_as_true(tmp_path):
    # YAML 1.1 reads a bare `on:` as the boolean True; the loader gives the worker its `on` back.
    (tmp_path / "app.yaml").write_text("agent:\n  workers:\n    - { name: w, path: /agent/w, on: [telemetry.reading.threshold_crossed] }\n", encoding="utf-8")
    [worker] = load_manifest(tmp_path)["agent"]["workers"]
    assert worker == {"name": "w", "path": "/agent/w", "on": ["telemetry.reading.threshold_crossed"]}


def test_checks_path_may_not_end_with_a_slash(valid):
    errs = errors(checks_manifest(valid, checks_path="/agent/checks/"), core=GUARD_FLOOR)
    assert any("agent.checks_path" in e for e in errs)


def test_a_generated_check_uri_may_not_equal_another_agent_path(valid):
    # /agent + pond_active = /agent/pond_active, which the suggestions route already owns
    data = checks_manifest(valid, checks_path="/agent")
    data["agent"]["suggestions"] = "/agent/pond_active"
    assert any("pond_active" in e and "/agent/pond_active" in e for e in errors(data, core=GUARD_FLOOR))
    data = checks_manifest(valid, checks_path="/agent")
    data["agent"]["actions"][0]["path"] = "/agent/pond_active"
    assert any("/agent/pond_active" in e for e in errors(data, core=GUARD_FLOOR))
    data = checks_manifest(valid, checks_path="/agent", workers=[{"name": "watch", "path": "/agent/pond_active", "every_minutes": 30}])
    assert any("/agent/pond_active" in e for e in errors(data, core=GUARD_FLOOR))


def test_an_empty_guardrails_block_still_needs_its_floor(valid):
    assert any("requires.core" in e and "guardrails" in e for e in errors(v2(valid, "1.33.0", {"guardrails": {}}), core=GUARD_FLOOR))
    assert not any("requires.core" in e for e in errors(v2(valid, GUARD_FLOOR, {"guardrails": {}}), core=GUARD_FLOOR))


# --- workflows[].on and workflows[].ops (v2.5 batch 2, spec 2.5) ----------------------------------------------------------

def with_workflow(valid, core=">=1.43.0", **item):
    data = copy.deepcopy(valid)
    data["requires"]["core"] = core
    data["workflows"] = [{"name": "care-idle", "file": "workflows/care-idle.json", **item}]
    return data


@pytest.mark.parametrize("item", [{"on": "chat.session.idle"}, {"on": "app.tea-shop.order.delivered"}, {"on": "chat.session.*"},
                                  {"ops": ["care.nudge_staff"]}, {"on": "chat.session.idle", "ops": ["care.nudge_staff", "care.daily_digest"]}, {}])
def test_a_workflow_may_declare_a_topic_and_fixed_ops(valid, item):
    assert errors(with_workflow(valid, **item), core="1.43.0") == []


@pytest.mark.parametrize("item", [{"on": "Chat.Idle"}, {"on": "idle"}, {"on": "a.b.c.d.e"}, {"on": ["chat.session.idle"]}, {"on": ""},
                                  {"ops": ["care.unknown"]}, {"ops": []}, {"ops": ["care.nudge_staff", "care.nudge_staff"]},
                                  {"ops": "care.nudge_staff"}, {"ops": ["care.nudge_staff"] * 2 + ["care.feedback_request", "care.handoff_notify", "care.daily_digest", "care.demand_signals"]}])
def test_a_workflow_with_a_bad_topic_or_an_op_outside_the_fixed_list_is_refused(valid, item):
    assert errors(with_workflow(valid, **item), core="1.43.0") != []


@pytest.mark.parametrize("item", [{"on": "chat.session.idle"}, {"ops": ["care.nudge_staff"]}])
def test_on_and_ops_need_core_1_43_0(valid, item):
    errs = errors(with_workflow(valid, core=">=1.42.0", **item), core="1.43.0")
    assert len(errs) == 1 and "requires.core" in errs[0] and "1.43.0" in errs[0]


def test_an_app_generated_by_the_ai_may_not_declare_ops(valid):
    data = with_workflow(valid, ops=["care.nudge_staff"])
    data["generated"] = True
    assert any("generated" in e for e in errors(data, core="1.43.0"))


def test_a_bare_on_key_of_a_workflow_is_read_as_on(tmp_path):
    (tmp_path / "app.yaml").write_text("workflows:\n  - { name: care-idle, file: workflows/care-idle.json, on: chat.session.idle }\n", encoding="utf-8")
    assert load_manifest(tmp_path)["workflows"] == [{"name": "care-idle", "file": "workflows/care-idle.json", "on": "chat.session.idle"}]


# --- events.receive and reads (v2.5 batch 3, spec 4 and 5) -----------------------------------------------------------------

RECV_FLOOR = "1.44.0"


def with_plugin_keys(valid, core=f">={RECV_FLOOR}", services=("events",), **keys):
    data = copy.deepcopy(valid)
    data["id"] = "coop-ledger"
    data["requires"] = {"core": core, "services": list(services)}
    data["routes"] = {"public": ["/public/"], "protected": {"/": ["manager", "accountant"]}}
    data.update(keys)
    return data


RECEIVE = {"receive": [{"name": "dragon-fruit-intake", "on": ["app.dragon-fruit.intake.confirmed", "app.dragon-fruit.intake.voided"],
                        "path": "/events/dragon-fruit-intake"}]}
READS = {"provide": [{"name": "seasons", "path": "/internal/reads/seasons"}], "use": [{"app": "dragon-fruit", "name": "ticket-amount"}]}


def test_a_correct_receiver_and_reads_are_accepted(valid):
    assert errors(with_plugin_keys(valid, events=RECEIVE, reads=READS), core=RECV_FLOOR) == []


def test_receiver_on_may_use_a_prefix_and_the_apps_own_topic(valid):
    data = with_plugin_keys(valid, events={"receive": [{"name": "own", "on": ["app.coop-ledger.*"], "path": "/events/own"}]})
    assert errors(data, core=RECV_FLOOR) == []


@pytest.mark.parametrize("key", ["events", "reads"])
def test_the_new_keys_need_core_1_44_0(valid, key):
    data = with_plugin_keys(valid, core=">=1.43.0", **{key: RECEIVE if key == "events" else READS})
    errs = errors(data, core=RECV_FLOOR)
    assert len(errs) == 1 and "requires.core" in errs[0] and "1.44.0" in errs[0]


def test_a_receiver_needs_the_events_service(valid):
    errs = errors(with_plugin_keys(valid, services=("audit",), events=RECEIVE), core=RECV_FLOOR)
    assert any("events.receive" in e and "events" in e and "requires.services" in e for e in errs)


@pytest.mark.parametrize("key", ["events", "reads"])
def test_an_app_generated_by_the_ai_may_not_use_the_new_keys(valid, key):
    data = with_plugin_keys(valid, **{key: RECEIVE if key == "events" else READS})
    data["id"], data["generated"] = "gen-ledger", True
    assert any("generated" in e and key in e for e in errors(data, core=RECV_FLOOR))


def receive(**item):
    return {"receive": [{**RECEIVE["receive"][0], **item}]}


@pytest.mark.parametrize("item", [{"name": "Bad"}, {"name": "a"}, {"on": []}, {"on": "app.x.y"}, {"on": ["Bad.Topic"]}, {"on": ["a.b"] * 2},
                                  {"on": ["a.b", "a.c", "a.d", "a.e", "a.f", "a.g"]}, {"path": "events/x"}, {"path": "/Bad"}, {"extra": 1}])
def test_a_malformed_receiver_is_refused(valid, item):
    assert errors(with_plugin_keys(valid, events=receive(**item)), core=RECV_FLOOR) != []


def test_at_most_five_receivers_and_unique_names(valid):
    many = {"receive": [{"name": f"r{n}x", "on": ["a.b"], "path": f"/events/r{n}"} for n in range(6)]}
    assert errors(with_plugin_keys(valid, events=many), core=RECV_FLOOR) != []
    twice = {"receive": [RECEIVE["receive"][0], {**RECEIVE["receive"][0], "path": "/events/other"}]}
    assert any("dragon-fruit-intake" in e and "hai lần" in e for e in errors(with_plugin_keys(valid, events=twice), core=RECV_FLOOR))


def test_a_receiver_path_may_not_be_public_or_repeat_another_path(valid):
    assert any("công khai" in e for e in errors(with_plugin_keys(valid, events=receive(path="/public/x")), core=RECV_FLOOR))
    agent = {"suggestions": "/agent/suggestions", "checks_path": "/agent/checks", "workers": [{"name": "w", "path": "/agent/w", "every_minutes": 30}],
             "actions": [{**FEED_ACTION, "path": "/agent/act", "guardrails": {"checks": ["c1"]}}]}
    for path in ("/agent/suggestions", "/agent/w", "/agent/act", "/agent/checks", "/agent/checks/c1"):
        data = with_plugin_keys(valid, events=receive(path=path), agent=copy.deepcopy(agent))
        assert any(path in e and "trùng" in e for e in errors(data, core=RECV_FLOOR)), path
    twin = {"receive": [RECEIVE["receive"][0], {**RECEIVE["receive"][0], "name": "second"}]}
    assert any("trùng" in e for e in errors(with_plugin_keys(valid, events=twin), core=RECV_FLOOR))
    clash = with_plugin_keys(valid, events=receive(path="/internal/reads/seasons"), reads=READS)
    assert any("trùng" in e for e in errors(clash, core=RECV_FLOOR))


def test_a_receiver_subscription_name_must_fit_the_event_box(valid):
    long_name = "x" * 30
    data = with_plugin_keys(valid, events=receive(name=long_name))
    data["id"] = "coop-ledger-long-id"
    assert any("app-coop-ledger-long-id-recv-" in e and "41" in e for e in errors(data, core=RECV_FLOOR))


def test_the_topics_of_one_receiver_need_one_shared_first_segment(valid):
    assert any("chung" in e for e in errors(with_plugin_keys(valid, events=receive(on=["a.b", "c.d"])), core=RECV_FLOOR))
    assert errors(with_plugin_keys(valid, events=receive(on=["a.b", "a.b.c"])), core=RECV_FLOOR) == []


@pytest.mark.parametrize("on,pattern", [(["a.b.c"], "a.b.c"), (["a.b.*"], "a.b.*"), (["a.b.c", "a.b.d"], "a.b.*"),
                                        (["a.b.c", "a.d"], "a.*"), (["a.b", "a.b.c"], "a.*"), (["a.b.*", "a.b.c.d"], "a.b.*")])
def test_the_subscription_pattern_covers_every_topic_of_the_receiver(on, pattern):
    from dxos_cli.manifest import receiver_pattern
    assert receiver_pattern(on) == pattern


@pytest.mark.parametrize("item", [{"name": "Bad", "path": "/internal/x"}, {"name": "ab", "path": "internal/x"}, {"name": "ab"}, {"name": "ab", "path": "/x", "x": 1}])
def test_a_malformed_provided_read_is_refused(valid, item):
    assert errors(with_plugin_keys(valid, reads={"provide": [item]}), core=RECV_FLOOR) != []


@pytest.mark.parametrize("item", [{"app": "Bad", "name": "ab"}, {"app": "dragon-fruit"}, {"name": "ab"}, {"app": "dragon-fruit", "name": "ab", "x": 1}])
def test_a_malformed_used_read_is_refused(valid, item):
    assert errors(with_plugin_keys(valid, reads={"use": [item]}), core=RECV_FLOOR) != []


def test_a_provided_read_is_not_public_and_not_repeated(valid):
    assert any("công khai" in e for e in errors(with_plugin_keys(valid, reads={"provide": [{"name": "ab", "path": "/public/x"}]}), core=RECV_FLOOR))
    twice = {"provide": [{"name": "ab", "path": "/r/a"}, {"name": "ab", "path": "/r/b"}]}
    assert any("ab" in e and "hai lần" in e for e in errors(with_plugin_keys(valid, reads=twice), core=RECV_FLOOR))
    same_path = {"provide": [{"name": "ab", "path": "/r/a"}, {"name": "cd", "path": "/r/a"}]}
    assert any("trùng" in e for e in errors(with_plugin_keys(valid, reads=same_path), core=RECV_FLOOR))
    uses = {"use": [{"app": "dragon-fruit", "name": "ab"}, {"app": "dragon-fruit", "name": "ab"}]}
    assert any("hai lần" in e for e in errors(with_plugin_keys(valid, reads=uses), core=RECV_FLOOR))


def test_a_bare_on_key_of_a_receiver_is_read_as_on(tmp_path):
    (tmp_path / "app.yaml").write_text("events:\n  receive:\n    - name: ab\n      on: [a.b]\n      path: /events/ab\n", encoding="utf-8")
    assert load_manifest(tmp_path)["events"]["receive"][0]["on"] == ["a.b"]


# --- review fixes: strict patterns, name collisions, app.* ---------------------------------------------------------------------

@pytest.mark.parametrize("path", ["/events/x\n", "/a//b", "/a/../b", "/a?x", "/a.b", "/a b", "/" + "a" * 120])
def test_a_receiver_or_read_path_must_fully_match_the_route_pattern(valid, path):
    assert errors(with_plugin_keys(valid, events=receive(path=path)), core=RECV_FLOOR) != []
    assert errors(with_plugin_keys(valid, reads={"provide": [{"name": "ab", "path": path}]}), core=RECV_FLOOR) != []


@pytest.mark.parametrize("bad", ["ab\n", "a b"])
def test_names_and_topics_with_whitespace_are_refused(valid, bad):
    assert errors(with_plugin_keys(valid, events=receive(name=bad)), core=RECV_FLOOR) != []
    assert errors(with_plugin_keys(valid, events=receive(on=["a.b\n"])), core=RECV_FLOOR) != []
    assert errors(with_plugin_keys(valid, reads={"use": [{"app": "dragon-fruit\n", "name": "ab"}]}), core=RECV_FLOOR) != []
    assert errors(with_plugin_keys(valid, reads={"use": [{"app": "dragon-fruit", "name": "ab\n"}]}), core=RECV_FLOOR) != []


def test_a_receiver_may_not_share_its_subscription_name_with_a_workflow(valid):
    data = with_plugin_keys(valid, events=receive(name="pay"))
    data["workflows"] = [{"name": "recv-pay", "file": "workflows/x.json", "on": "a.b.c"}]
    assert any("app-coop-ledger-recv-pay" in e and "trùng" in e for e in errors(data, core=RECV_FLOOR))
    data["workflows"] = [{"name": "recv-pay", "file": "workflows/x.json"}]  # no `on`, no subscription: no clash
    assert not any("app-coop-ledger-recv-pay" in e for e in errors(data, core=RECV_FLOOR))


def test_the_subscription_name_may_be_41_characters_and_not_42(valid):
    assert len("app-coop-ledger-recv-" + "x" * 20) == 41
    assert errors(with_plugin_keys(valid, events=receive(name="x" * 20)), core=RECV_FLOOR) == []
    assert any("42" in e for e in errors(with_plugin_keys(valid, events=receive(name="x" * 21)), core=RECV_FLOOR))


def test_a_receiver_never_subscribes_to_all_apps(valid):
    from dxos_cli.manifest import receiver_pattern
    assert receiver_pattern(["app.x.a", "app.y.a"]) == ""
    assert receiver_pattern(["app.*"]) == ""
    assert receiver_pattern(["app.x.a", "app.x.b"]) == "app.x.*"
    for on in (["app.x.a", "app.y.a"], ["app.*"]):
        assert any("app." in e for e in errors(with_plugin_keys(valid, events=receive(on=on)), core=RECV_FLOOR))
    assert errors(with_plugin_keys(valid, events=receive(on=["app.x.a", "app.x.b"])), core=RECV_FLOOR) == []


# --- strategy (v2.5 batch 4, spec 6.2) --------------------------------------------------------------------------------------

STRATEGY_FLOOR = "1.45.0"
STRATEGY_READS = {"provide": [{"name": "quarter-figures", "path": "/internal/reads/quarter-figures"}]}
GOAL = {"key": "harvest_kg", "label_vi": "Sản lượng tôm thu hoạch", "unit_vi": "kg", "direction": "up", "cumulative": True}


def strategy(**changes):
    return {"figures_read": "quarter-figures", "goals": [dict(GOAL)], **changes}


def strategic(valid, block, core=f">={STRATEGY_FLOOR}", **extra):
    return with_plugin_keys(valid, core=core, reads=STRATEGY_READS, strategy=block, **extra)


def test_a_correct_strategy_block_is_accepted(valid):
    assert errors(strategic(valid, strategy()), core=STRATEGY_FLOOR) == []


def test_figures_read_must_be_one_of_the_apps_reads_provide(valid):
    errs = errors(strategic(valid, strategy(figures_read="other-read")), core=STRATEGY_FLOOR)
    assert any("strategy.figures_read" in e for e in errs)
    data = with_plugin_keys(valid, core=f">={STRATEGY_FLOOR}", strategy=strategy())
    assert any("strategy.figures_read" in e for e in errors(data, core=STRATEGY_FLOOR))


def test_more_than_four_goals_are_refused(valid):
    goals = [{**GOAL, "key": f"goal_{n}"} for n in range(5)]
    assert errors(strategic(valid, strategy(goals=goals)), core=STRATEGY_FLOOR) != []
    assert errors(strategic(valid, strategy(goals=[])), core=STRATEGY_FLOOR) != []


@pytest.mark.parametrize("change", [
    {"key": "Harvest"}, {"key": "h"}, {"key": "1abc"}, {"key": "a" * 41}, {"key": "harvest_kg\n"},
    {"label_vi": ""}, {"label_vi": "x" * 41}, {"unit_vi": "x" * 13}, {"direction": "sideways"}, {"cumulative": "yes"}])
def test_a_bad_goal_is_refused(valid, change):
    assert errors(strategic(valid, strategy(goals=[{**GOAL, **change}])), core=STRATEGY_FLOOR) != []


def test_a_duplicate_goal_key_is_refused(valid):
    errs = errors(strategic(valid, strategy(goals=[dict(GOAL), dict(GOAL)])), core=STRATEGY_FLOOR)
    assert any("hai lần" in e and "harvest_kg" in e for e in errs)


def test_a_label_of_exactly_forty_characters_is_accepted(valid):
    assert errors(strategic(valid, strategy(goals=[{**GOAL, "label_vi": "x" * 40}])), core=STRATEGY_FLOOR) == []


def test_strategy_needs_core_1_45_0(valid):
    errs = errors(strategic(valid, strategy(), core=">=1.44.0"), core=STRATEGY_FLOOR)
    assert len(errs) == 1 and "requires.core" in errs[0] and "1.45.0" in errs[0]


def test_an_app_generated_by_the_ai_may_not_declare_strategy(valid):
    data = strategic(valid, strategy())
    data["id"], data["generated"] = "gen-ledger", True
    assert any("generated" in e and "strategy" in e for e in errors(data, core=STRATEGY_FLOOR))
