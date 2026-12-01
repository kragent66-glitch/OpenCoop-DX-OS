# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import copy
import json
import shutil
from pathlib import Path

import pytest

from dxos_cli import commands, workflows
from dxos_cli.__main__ import main
from dxos_cli.manifest import ManifestError, load_manifest, validate_manifest
from dxos_cli.steps import InstallError

FIXTURES = Path(__file__).parent / "fixtures"
HOOK = "http://apisix:9081/apps/workflow-app/hooks/ping"


@pytest.fixture
def valid():
    return json.loads((FIXTURES / "workflow-app" / "workflows" / "ping.json").read_text(encoding="utf-8"))


def errors(data, public=None):
    text = data if isinstance(data, str) else json.dumps(data)
    return workflows.workflow_errors("workflow-app", "ping", text, public)


def node(data, kind):
    return next(n for n in data["nodes"] if n["type"].endswith("." + kind))


def test_the_fixture_workflow_is_valid(valid):
    assert errors(valid) == [] and errors(valid, ["/hooks"]) == []


@pytest.mark.parametrize("kind", ["code", "executeCommand", "function", "readWriteFile"])
def test_a_node_type_outside_the_allow_list_is_rejected_by_name(valid, kind):
    valid["nodes"].append({"name": "Run", "type": f"n8n-nodes-base.{kind}", "parameters": {}})
    errs = errors(valid)
    assert len(errs) == 1 and "Run" in errs[0] and f"n8n-nodes-base.{kind}" in errs[0]


def test_the_allowed_types_are_exactly_these():
    assert workflows.ALLOWED_NODES == {"n8n-nodes-base.scheduleTrigger", "n8n-nodes-base.webhook", "n8n-nodes-base.wait",
                                       "n8n-nodes-base.respondToWebhook", "n8n-nodes-base.httpRequest", "n8n-nodes-base.noOp"}


def test_a_node_with_credentials_is_rejected(valid):
    node(valid, "httpRequest")["credentials"] = {"httpBasicAuth": {"id": "1", "name": "core"}}
    errs = errors(valid)
    assert len(errs) == 1 and "Call app" in errs[0] and "credentials" in errs[0]
    node(valid, "httpRequest")["credentials"] = {}
    assert any("credentials" in e for e in errors(valid))


@pytest.mark.parametrize("where", ["top", "nested", "in a list"])
def test_an_expression_parameter_is_rejected_at_any_depth(valid, where):
    params = node(valid, "httpRequest")["parameters"]
    if where == "top":
        params["jsonBody"] = "={{ $env.POSTGRES_PASSWORD }}"
    elif where == "nested":
        params["options"] = {"redirect": {"redirect": {"maxRedirects": "={{ 1 }}"}}}
    else:
        params["headerParameters"] = {"parameters": [{"name": "x", "value": "=abc"}]}
    errs = errors(valid)
    assert len(errs) == 1 and "Call app" in errs[0] and "=" in errs[0]


def test_a_string_that_only_contains_an_equals_sign_is_fine(valid):
    node(valid, "httpRequest")["parameters"]["jsonBody"] = "a=b"
    assert errors(valid) == []


@pytest.mark.parametrize("url", [
    "http://apisix:9081/apps/other-app/x", "http://postgres:5432", "http://apisix:9081/apps/workflow-app",
    "http://apisix:9081/apps/workflow-app/../other-app/x", "http://apisix:9081/apps/workflow-app/hooks/%2e%2e/x",
    "https://apisix:9081/apps/workflow-app/hooks/ping", "http://apisix:9081/apps/workflow-app-2/hooks/ping",
    "=http://apisix:9081/apps/workflow-app/hooks/ping", "=" + HOOK, "", 5, None])
def test_an_http_request_url_outside_the_app_is_rejected(valid, url):
    node(valid, "httpRequest")["parameters"]["url"] = url
    errs = errors(valid)
    assert errs and all("Call app" in e for e in errs)


def test_a_missing_url_is_rejected(valid):
    del node(valid, "httpRequest")["parameters"]["url"]
    assert errors(valid)


def test_the_url_path_must_be_under_a_public_prefix_of_the_app(valid):
    assert errors(valid, ["/hooks"]) == [] and errors(valid, ["/public/", "/hooks/"]) == []
    errs = errors(valid, ["/public/"])
    assert len(errs) == 1 and "/hooks/ping" in errs[0] and "routes.public" in errs[0]
    assert errors(valid, []) and errors(valid, ["/hook"])  # a prefix is whole path segments, not a string prefix


@pytest.mark.parametrize("path", ["ping", "app-other-app/ping", "app-workflow-app/", "app-workflow-app", "/app-workflow-app/ping",
                                  "app-workflow-app/../x", "app-workflow-app/a b", "=app-workflow-app/ping", "", None])
def test_a_webhook_path_must_start_with_the_app_prefix(valid, path):
    node(valid, "webhook")["parameters"]["path"] = path
    errs = errors(valid)
    assert errs and all("Webhook" in e for e in errs)


def test_a_workflow_with_pin_data_or_static_data_is_rejected(valid):
    assert errors({**valid, "pinData": {}, "staticData": None}) == []
    assert any("pinData" in e for e in errors({**valid, "pinData": {"Webhook": [{"json": {"a": 1}}]}}))
    assert any("staticData" in e for e in errors({**valid, "staticData": {"global": {"k": "v"}}}))


def test_two_workflows_in_one_file_are_rejected(valid):
    errs = errors([valid, copy.deepcopy(valid)])
    assert len(errs) == 1 and "một workflow" in errs[0]
    assert errors([valid])  # a one-element list is not the shape the staging expects either


def test_invalid_json_is_rejected():
    errs = errors("{not json")
    assert len(errs) == 1 and "JSON" in errs[0]


def test_a_file_over_256_kb_is_rejected(valid):
    valid["notes"] = "x" * (256 * 1024)
    assert any("256 KB" in e for e in errors(valid))
    text = json.dumps(valid["nodes"])
    exactly = text + " " * (256 * 1024 - len(text.encode()))
    assert len(exactly.encode()) == 256 * 1024
    assert not any("256 KB" in e for e in errors(exactly))  # the limit is on the file, 256 KB itself is allowed
    assert any("256 KB" in e for e in errors(exactly + " "))


def test_a_workflow_needs_at_least_one_node_and_a_connections_object(valid):
    assert errors({**valid, "nodes": []}) and errors({**valid, "nodes": "x"}) and errors({**valid, "connections": []})


def test_a_node_must_be_an_object_with_a_type(valid):
    assert errors({**valid, "nodes": ["x"]}) and errors({**valid, "nodes": [{"name": "A"}]})


# --- redirects: the node follows a 302 by default, so a plugin could send n8n to an internal address -------------------

@pytest.mark.parametrize("flag", [True, "true"])
def test_an_http_request_that_follows_redirects_is_rejected_by_name(valid, flag):
    node(valid, "httpRequest")["parameters"]["options"] = {"redirect": {"redirect": {"followRedirects": flag}}}
    errs = errors(valid)
    assert len(errs) == 1 and "Call app" in errs[0] and "followRedirects" in errs[0]


def test_an_http_request_that_switches_redirects_off_is_fine(valid):
    node(valid, "httpRequest")["parameters"]["options"] = {"redirect": {"redirect": {"followRedirects": False}}}
    assert errors(valid) == []


def test_normalize_turns_redirects_off_on_every_http_request_and_replaces_any_redirect_value(valid):
    valid["nodes"].append({"name": "Second", "type": "n8n-nodes-base.httpRequest", "parameters": {
        "url": HOOK, "options": {"timeout": 5, "redirect": {"redirect": {"followRedirects": True, "maxRedirects": 9}}}}})
    valid["nodes"].append({"name": "Other", "type": "n8n-nodes-base.noOp", "parameters": {}})
    out = workflows.normalize("workflow-app", "ping", valid)
    off = {"redirect": {"followRedirects": False}}
    http = [n for n in out["nodes"] if n["type"].endswith("httpRequest")]
    assert len(http) == 2 and all(n["parameters"]["options"]["redirect"] == off for n in http)
    assert http[1]["parameters"]["options"]["timeout"] == 5
    assert "options" not in out["nodes"][-1]["parameters"]
    assert "options" not in valid["nodes"][1]["parameters"]  # the input is not changed


# --- allow-list of node parameters (a deny list let proxy, pagination and old typeVersions through) ------------------

def one_node(node_type, version, parameters, **extra):
    return {"name": "N", "type": node_type, "typeVersion": version, "position": [0, 0], "parameters": parameters, **extra}


def with_node(valid, node_dict):
    return {**valid, "nodes": [node_dict], "connections": {}}


HTTP = "n8n-nodes-base.httpRequest"
GOOD_NODES = [
    one_node(HTTP, 4.2, {"method": "POST", "url": HOOK, "authentication": "none", "sendHeaders": True,
                         "headerParameters": {"parameters": [{"name": "x", "value": "y"}]}, "sendQuery": False,
                         "queryParameters": {"parameters": []}, "sendBody": True, "contentType": "json", "specifyBody": "json",
                         "jsonBody": "{\"a\": 1}", "bodyParameters": {"parameters": []},
                         "options": {"timeout": 5000, "redirect": {"redirect": {"followRedirects": False}}}}),
    one_node("n8n-nodes-base.webhook", 2, {"path": "app-workflow-app/ping", "httpMethod": "GET", "responseMode": "responseNode", "options": {}}),
    one_node("n8n-nodes-base.respondToWebhook", 1.1, {"respondWith": "json", "responseBody": "{}", "options": {"responseCode": 200}}),
    one_node("n8n-nodes-base.scheduleTrigger", 1.2, {"rule": {"interval": [{"field": "hours"}]}}),
    one_node("n8n-nodes-base.noOp", 1, {}),
]


@pytest.mark.parametrize("good", GOOD_NODES, ids=lambda n: n["type"].split(".")[1])
def test_one_accepted_case_per_node_type(valid, good):
    assert errors(with_node(valid, good), ["/hooks"]) == []


def bad(node_dict, key=None, value=None, drop=None):
    node_dict = copy.deepcopy(node_dict)
    if key:
        node_dict["parameters"][key] = value
    if drop:
        node_dict.pop(drop)
    return node_dict


@pytest.mark.parametrize("make", [
    lambda n: bad(n, "options", {"proxy": "http://web:3000"}),
    lambda n: bad(n, "options", {"pagination": {"pagination": {"paginationMode": "responseContainsNextURL", "nextURL": "http://web:3000"}}}),
    lambda n: bad(n, "options", {"timeout": 999}), lambda n: bad(n, "options", {"timeout": 60001}),
    lambda n: bad(n, "options", {"timeout": True}),
    lambda n: bad(n, "authentication", "genericCredentialType"), lambda n: bad(n, "method", "DELETE"),
    lambda n: bad(n, "contentType", "raw"), lambda n: bad(n, "specifyBody", "string"), lambda n: bad(n, "sendBody", "yes"),
    lambda n: bad(n, "jsonBody", 5), lambda n: bad(n, "curlImport", "x"), lambda n: bad(n, "unknownKey", 1),
    lambda n: {**n, "typeVersion": 1}, lambda n: {**n, "typeVersion": 3}, lambda n: {**n, "typeVersion": 4.1},
    lambda n: {**n, "typeVersion": "4.2"}, lambda n: bad(n, drop="typeVersion"),
])
def test_a_http_request_outside_the_allow_list_is_rejected_naming_the_node(valid, make):
    errs = errors(with_node(valid, make(GOOD_NODES[0])), ["/hooks"])
    assert errs and all("'N'" in e for e in errs)


def test_the_message_names_the_key_and_the_version(valid):
    assert any("proxy" in e for e in errors(with_node(valid, bad(GOOD_NODES[0], "options", {"proxy": "x"}))))
    assert any("typeVersion" in e and "4.2" in e for e in errors(with_node(valid, {**GOOD_NODES[0], "typeVersion": 1})))


@pytest.mark.parametrize("index, make", [
    (1, lambda n: bad(n, "httpMethod", "DELETE")), (1, lambda n: bad(n, "responseMode", "lastNode")),
    (1, lambda n: bad(n, "options", {"rawBody": True})), (1, lambda n: bad(n, "authentication", "basicAuth")),
    (1, lambda n: {**n, "typeVersion": 1}), (1, lambda n: bad(n, drop="typeVersion")),
    (2, lambda n: bad(n, "respondWith", "redirect")), (2, lambda n: bad(n, "redirectURL", "http://web:3000")),
    (2, lambda n: bad(n, "options", {"responseCode": 199})), (2, lambda n: bad(n, "options", {"responseCode": 600})),
    (2, lambda n: bad(n, "options", {"responseHeaders": {}})), (2, lambda n: bad(n, "responseBody", 5)),
    (2, lambda n: {**n, "typeVersion": "x"}), (2, lambda n: bad(n, drop="typeVersion")),
    (3, lambda n: bad(n, "other", 1)), (3, lambda n: {**n, "typeVersion": 1.1}), (3, lambda n: bad(n, drop="typeVersion")),
    (4, lambda n: bad(n, "anything", 1)), (4, lambda n: bad(n, drop="typeVersion")), (4, lambda n: {**n, "typeVersion": None}),
])
def test_the_other_node_types_reject_unknown_keys_values_and_versions(valid, index, make):
    errs = errors(with_node(valid, make(GOOD_NODES[index])), ["/hooks"])
    assert errs and all("'N'" in e for e in errs)


@pytest.mark.parametrize("key", ["executeOnce", "retryOnFail", "onError", "continueOnFail", "alwaysOutputData", "maxTries", "credentials"])
def test_an_unknown_top_level_node_key_is_rejected(valid, key):
    errs = errors(with_node(valid, {**GOOD_NODES[4], key: True}))
    assert len(errs) == 1 and key in errs[0]


def test_the_known_top_level_node_keys_are_fine(valid):
    node_dict = {**GOOD_NODES[4], "id": "x", "webhookId": "w", "notes": "n", "notesInFlow": True, "disabled": False}
    assert errors(with_node(valid, node_dict)) == []


def test_the_expression_ban_still_applies_inside_allowed_keys(valid):
    assert any("=" in e for e in errors(with_node(valid, bad(GOOD_NODES[0], "jsonBody", "={{ 1 }}")), ["/hooks"]))


# --- the id n8n stores is varchar(36) ----------------------------------------------------------------------------------

def test_a_workflow_id_over_36_characters_is_rejected_by_validate(manifest):
    long = manifest | {"id": "workshop-hygiene", "workflows": [{"name": "nightly-reminder", "file": "workflows/ping.json"}]}
    errs = manifest_errors(long)
    assert len(errs) == 1 and "36" in errs[0] and "37" in errs[0] and "app-workshop-hygiene-nightly-reminder" in errs[0]
    ok = manifest | {"id": "workshop-hygiene", "workflows": [{"name": "a" * 15, "file": "workflows/ping.json"}]}
    assert len("app-workshop-hygiene-" + "a" * 15) == 36 and manifest_errors(ok) == []


# --- normalize and the stub ---------------------------------------------------------------------------------------

def test_workflow_id_and_the_normalised_workflow(valid):
    assert workflows.workflow_id("workflow-app", "ping") == "app-workflow-app-ping"
    valid.update({"id": "hack", "name": "x", "active": True, "isArchived": True, "versionId": "v", "tags": [{"name": "t"}],
                  "shared": [{"projectId": "p"}], "projectId": "p", "meta": {"a": 1}, "pinData": {}, "staticData": None,
                  "settings": {"executionOrder": "v1", "errorWorkflow": "other", "callerPolicy": "any"}})
    out = workflows.normalize("workflow-app", "ping", valid)
    assert out["id"] == "app-workflow-app-ping" and out["name"] == "app:workflow-app:ping"
    assert out["active"] is False and out["isArchived"] is False
    assert out["settings"] == {"executionOrder": "v1"}
    assert set(out) == {"id", "name", "active", "isArchived", "nodes", "connections", "settings"}
    assert out["nodes"][0] == valid["nodes"][0] and out["connections"] == valid["connections"]
    assert valid["id"] == "hack"  # the input is not changed


def test_normalize_without_settings_adds_none(valid):
    del valid["settings"]
    assert workflows.normalize("workflow-app", "ping", valid)["settings"] == {}


def test_the_archived_stub_keeps_id_and_name_and_has_no_nodes():
    assert workflows.archived_stub("workflow-app", "ping") == {
        "id": "app-workflow-app-ping", "name": "app:workflow-app:ping", "active": False, "isArchived": True,
        "nodes": [], "connections": {}}


def test_stage_dir(tmp_path):
    assert workflows.stage_dir(tmp_path, "workflow-app") == tmp_path / "docker" / "runtime" / "n8n" / "apps" / "workflow-app"


# --- files of a manifest ------------------------------------------------------------------------------------------

@pytest.fixture
def app_dir(tmp_path):
    shutil.copytree(FIXTURES / "workflow-app", tmp_path / "workflow-app")
    return tmp_path / "workflow-app"


def test_check_files_accepts_the_fixture(app_dir):
    assert workflows.check_files(app_dir, load_manifest(app_dir)) == []
    assert workflows.check_files(app_dir, {"id": "x"}) == []


def test_check_files_reports_a_missing_file_and_names_it(app_dir):
    (app_dir / "workflows" / "ping.json").unlink()
    errs = workflows.check_files(app_dir, load_manifest(app_dir))
    assert len(errs) == 1 and "workflows/ping.json" in errs[0]


def test_check_files_never_reads_outside_the_app_directory(app_dir):
    (app_dir.parent / "x.json").write_text(json.dumps({"nodes": [], "connections": {}}), encoding="utf-8")
    (app_dir / "link.json").symlink_to(app_dir.parent / "x.json")
    for rel in ("../x.json", "link.json", "/etc/hostname"):
        manifest = load_manifest(app_dir) | {"workflows": [{"name": "ping", "file": rel}]}
        errs = workflows.check_files(app_dir, manifest)
        assert len(errs) == 1 and "ngoài thư mục app" in errs[0], rel
        with pytest.raises(ManifestError):
            workflows.read_text(app_dir, rel)


def test_check_files_applies_the_apps_public_prefixes(app_dir):
    manifest = load_manifest(app_dir)
    manifest["routes"]["public"] = ["/other"]
    assert any("routes.public" in e for e in workflows.check_files(app_dir, manifest))


def test_check_files_reports_a_directory_and_an_unreadable_file(app_dir):
    (app_dir / "workflows" / "dir.json").mkdir()
    (app_dir / "workflows" / "bin.json").write_bytes(b"\xff\xfe\x00")
    manifest = load_manifest(app_dir)
    for rel in ("workflows/dir.json", "workflows/bin.json"):
        errs = workflows.check_files(app_dir, manifest | {"workflows": [{"name": "ping", "file": rel}]})
        assert len(errs) == 1 and rel in errs[0]


# --- manifest rules (spec 4.1) ------------------------------------------------------------------------------------

@pytest.fixture
def manifest():
    return load_manifest(FIXTURES / "workflow-app")


def manifest_errors(data, core="1.27.0"):
    return validate_manifest(data, core, set())


def test_the_fixture_manifest_is_valid(manifest):
    assert manifest_errors(manifest) == []


def test_workflows_rules_in_the_manifest(manifest):
    item = {"name": "ping", "file": "workflows/ping.json"}
    ok = [dict(item, name=f"w{n}") for n in range(5)]
    assert manifest_errors(manifest | {"workflows": ok}) == []
    for bad in ([], ok + [dict(item, name="w6")], [item, item], [dict(item, name="Ping")], [dict(item, name="p")],
                [dict(item, name="a" * 32)], [dict(item, file="ping.yaml")], [dict(item, file="../x.json")],
                [dict(item, file="/etc/x.json")], [dict(item, file="a/../../x.json")], [dict(item, extra=1)], [{"name": "ping"}],
                [{"file": "workflows/ping.json"}], "x"):
        assert manifest_errors(manifest | {"workflows": bad}), bad


def test_a_duplicate_workflow_name_is_named(manifest):
    errs = manifest_errors(manifest | {"workflows": [{"name": "ping", "file": "a.json"}, {"name": "ping", "file": "b.json"}]})
    assert len(errs) == 1 and "ping" in errs[0] and "hai lần" in errs[0]


def test_workflows_need_core_1_27_and_no_generated_app(manifest):
    old = manifest | {"requires": {"core": ">=1.26.0"}}
    assert any("workflows" in e and "1.27.0" in e for e in manifest_errors(old, core="1.27.0"))
    gen = manifest | {"id": "gen-abc", "generated": True}
    assert any("generated" in e and "workflows" in e for e in manifest_errors(gen))


# --- the step (spec 4.8): staging for ./dxos ----------------------------------------------------------------------

@pytest.fixture
def repo(tmp_path):
    shutil.copytree(FIXTURES / "workflow-app", tmp_path / "miniapps" / "workflow-app")
    return tmp_path


def staged(repo):
    stage = workflows.stage_dir(repo, "workflow-app")
    return {p.name: p.read_text(encoding="utf-8") for p in sorted(stage.glob("*")) if p.is_file()} if stage.exists() else {}


def make_step(repo, manifest=None, cls=commands.WorkflowStep):
    manifest = manifest or load_manifest(repo / "miniapps" / "workflow-app")
    return cls(repo, "workflow-app", manifest, Path("miniapps/workflow-app"))


def add_workflow(repo, name):
    app = repo / "miniapps" / "workflow-app"
    text = (app / "workflows" / "ping.json").read_text(encoding="utf-8").replace("app-workflow-app/ping", f"app-workflow-app/{name}")
    (app / "workflows" / f"{name}.json").write_text(text, encoding="utf-8")


def with_workflows(repo, *names):
    return load_manifest(repo / "miniapps" / "workflow-app") | {"workflows": [{"name": n, "file": f"workflows/{n}.json"} for n in names]}


def test_apply_stages_one_normalised_file_per_workflow(repo):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping", "pong")).apply()
    files = staged(repo)
    assert sorted(files) == ["ping.json", "pong.json"]
    ping = json.loads(files["ping.json"])
    assert ping["id"] == "app-workflow-app-ping" and ping["name"] == "app:workflow-app:ping"
    assert ping["active"] is False and ping["isArchived"] is False and ping["settings"] == {"executionOrder": "v1"}
    assert json.loads(files["pong.json"])["id"] == "app-workflow-app-pong"


def test_apply_refuses_a_workflow_that_fails_the_rules_and_stages_nothing(repo):
    path = repo / "miniapps" / "workflow-app" / "workflows" / "ping.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["nodes"].append({"name": "Run", "type": "n8n-nodes-base.code", "parameters": {}})
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(InstallError, match="Run"):
        make_step(repo).apply()
    assert staged(repo) == {}


def test_an_app_without_workflows_stages_nothing_and_creates_no_directory(repo):
    manifest = load_manifest(repo / "miniapps" / "workflow-app")
    del manifest["workflows"]
    make_step(repo, manifest).apply()
    assert not workflows.stage_dir(repo, "workflow-app").exists()
    make_step(repo, manifest).undo()
    assert not workflows.stage_dir(repo, "workflow-app").exists()


def test_a_workflow_no_longer_in_the_manifest_becomes_an_archived_stub(repo):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping", "pong")).apply()
    make_step(repo, with_workflows(repo, "pong")).apply()
    files = staged(repo)
    assert sorted(files) == ["ping.archived.json", "pong.json"]
    assert json.loads(files["ping.archived.json"]) == workflows.archived_stub("workflow-app", "ping")


def test_an_upgrade_that_drops_every_workflow_archives_them_all(repo):
    make_step(repo).apply()
    manifest = load_manifest(repo / "miniapps" / "workflow-app")
    del manifest["workflows"]
    make_step(repo, manifest).apply()
    assert sorted(staged(repo)) == ["ping.archived.json"]


def test_a_workflow_that_comes_back_replaces_its_stub(repo):
    make_step(repo).apply()
    make_step(repo, with_workflows(repo)).apply()  # shape of a manifest that lost the key
    assert sorted(staged(repo)) == ["ping.archived.json"]
    make_step(repo).apply()
    assert sorted(staged(repo)) == ["ping.json"]


def test_undo_turns_every_staged_workflow_into_a_stub_and_is_safe_twice_without_a_manifest(repo):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping", "pong")).apply()
    (workflows.stage_dir(repo, "workflow-app") / ".imported").touch()
    for _ in range(2):
        commands.WorkflowStep(repo, "workflow-app").undo()
        files = staged(repo)
        assert sorted(files) == [".imported", "ping.archived.json", "pong.archived.json"]
        assert json.loads(files["pong.archived.json"]) == workflows.archived_stub("workflow-app", "pong")
    assert (workflows.stage_dir(repo, "workflow-app") / ".imported").exists()  # the shell's marker is not ours to remove


def test_undo_with_no_stage_directory_does_nothing(repo):
    commands.WorkflowStep(repo, "workflow-app").undo()
    assert staged(repo) == {}


def test_stray_files_in_the_stage_directory_are_left_alone_and_never_named_as_workflows(repo):
    stage = workflows.stage_dir(repo, "workflow-app")
    stage.mkdir(parents=True)
    for stray in ("Bad Name.json", "x.txt", "-.json"):
        (stage / stray).write_text("{}", encoding="utf-8")
    make_step(repo).apply()
    commands.WorkflowStep(repo, "workflow-app").undo()
    assert sorted(staged(repo)) == ["-.json", "Bad Name.json", "ping.archived.json", "x.txt"]


def test_upgrade_undo_puts_the_previous_stage_back(repo):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping")).apply()
    (workflows.stage_dir(repo, "workflow-app") / ".imported").touch()
    before = staged(repo)
    step = make_step(repo, with_workflows(repo, "pong"), commands.UpgradeWorkflowStep)
    step.apply()
    assert sorted(staged(repo)) == [".imported", "ping.archived.json", "pong.json"]
    step.undo()
    step.undo()
    assert staged(repo) == before and (workflows.stage_dir(repo, "workflow-app") / ".imported").exists()


def test_upgrade_undo_of_a_first_upgrade_with_no_stage_removes_what_apply_made(repo):
    step = make_step(repo, cls=commands.UpgradeWorkflowStep)
    step.apply()
    assert staged(repo)
    step.undo()
    assert staged(repo) == {}


def test_validate_command_checks_the_workflow_files(repo, capsys):
    app = str(repo / "miniapps" / "workflow-app")
    assert main(["validate", app]) == 0
    path = repo / "miniapps" / "workflow-app" / "workflows" / "ping.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["nodes"][1]["parameters"]["url"] = "http://postgres:5432"
    path.write_text(json.dumps(data), encoding="utf-8")
    assert main(["validate", app]) == 1
    err = capsys.readouterr().err
    assert "Call app" in err and "workflows/ping.json" in err


def test_workflows_archive_stubs_the_staged_workflows(repo, capsys, monkeypatch):
    monkeypatch.setenv("DXOS_REPO_ROOT", str(repo))
    make_step(repo).apply()
    assert main(["workflows-archive", "workflow-app"]) == 0
    assert sorted(staged(repo)) == ["ping.archived.json"]
    assert main(["workflows-archive", "workflow-app"]) == 0
    assert main(["workflows-archive", "../x"]) == 1
    assert "workflow-app" in capsys.readouterr().out


# --- a failed upgrade: the previous staged set is kept in previous/ and put back --------------------------------------

def test_upgrade_keeps_the_previous_set_in_previous_and_commit_forgets_it(repo, monkeypatch):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping")).apply()
    before = staged(repo)
    make_step(repo, with_workflows(repo, "pong"), commands.UpgradeWorkflowStep).apply()
    stage = workflows.stage_dir(repo, "workflow-app")
    assert sorted(p.name for p in (stage / "previous").iterdir()) == ["ping.json"]
    assert (stage / "previous" / "ping.json").read_text(encoding="utf-8") == before["ping.json"]
    commands.WorkflowStep(repo, "workflow-app").forget_previous()
    assert not (stage / "previous").exists()


def test_upgrade_undo_removes_previous(repo):
    make_step(repo).apply()
    step = make_step(repo, cls=commands.UpgradeWorkflowStep)
    step.apply()
    step.undo()
    assert not (workflows.stage_dir(repo, "workflow-app") / "previous").exists()


def test_rollback_restores_the_previous_set_and_archives_what_the_upgrade_added(repo):
    add_workflow(repo, "pong")
    make_step(repo, with_workflows(repo, "ping")).apply()
    before = staged(repo)
    make_step(repo, with_workflows(repo, "pong"), commands.UpgradeWorkflowStep).apply()
    for _ in range(2):  # safe twice
        commands.WorkflowStep(repo, "workflow-app").rollback(["ping"])
        files = staged(repo)
        assert files.pop("ping.json") == before["ping.json"]
        assert sorted(files) == ["pong.archived.json"]
        assert json.loads(files["pong.archived.json"]) == workflows.archived_stub("workflow-app", "pong")
    assert not (workflows.stage_dir(repo, "workflow-app") / "previous").exists()


def test_rollback_to_an_empty_previous_set_archives_everything(repo):
    commands.WorkflowStep(repo, "workflow-app").rollback([])
    assert staged(repo) == {}
    make_step(repo).apply()
    commands.WorkflowStep(repo, "workflow-app").rollback([])
    assert sorted(staged(repo)) == ["ping.archived.json"]


def test_read_text_refuses_a_file_over_256_kb_without_reading_it(app_dir):
    big = app_dir / "workflows" / "big.json"
    big.write_text(" " * (256 * 1024 + 1), encoding="utf-8")
    with pytest.raises(ManifestError, match="256 KB"):
        workflows.read_text(app_dir, "workflows/big.json")
    errs = workflows.check_files(app_dir, load_manifest(app_dir) | {"workflows": [{"name": "ping", "file": "workflows/big.json"}]})
    assert len(errs) == 1 and "256 KB" in errs[0]
    big.write_text(" " * (256 * 1024), encoding="utf-8")
    assert len(workflows.read_text(app_dir, "workflows/big.json")) == 256 * 1024


@pytest.mark.parametrize("constant", ["NaN", "Infinity", "-Infinity"])
def test_nan_and_infinity_are_invalid_json_anywhere_in_the_file(valid, constant):
    text = json.dumps(with_node(valid, GOOD_NODES[4]))
    in_version = text.replace('"typeVersion": 1', f'"typeVersion": {constant}')
    assert in_version != text
    errs = errors(in_version)
    assert len(errs) == 1 and "JSON" in errs[0] and constant in errs[0]
    in_parameter = json.dumps(with_node(valid, GOOD_NODES[0])).replace('"timeout": 5000', f'"timeout": {constant}')
    assert any("JSON" in e for e in errors(in_parameter, ["/hooks"]))


# --- workflow core operations and the wait node (v2.5 batch 2, spec 2.5) -------------------------------------------------

CORE_URL = "http://apisix:9081/workflow-core/workflow-app/care.nudge_staff"
PASS = "={{ $json.body }}"


def core_call(url=CORE_URL, body=PASS, **extra):
    params = {"method": "POST", "url": url, "sendBody": True, "contentType": "json", "specifyBody": "json", "jsonBody": body}
    return one_node(HTTP, 4.2, params, **extra)


def core_errors(valid, node_dict, ops=("care.nudge_staff",), public=None):
    text = json.dumps(with_node(valid, node_dict))
    return workflows.workflow_errors("workflow-app", "ping", text, public, ops)


def wait_node(amount, unit, **params):
    return one_node("n8n-nodes-base.wait", 1.1, {"resume": "timeInterval", "amount": amount, "unit": unit, **params})


@pytest.mark.parametrize("body", [PASS, '{"htx_code": "TC"}', '{}'])
def test_a_workflow_core_call_with_a_declared_op_and_a_safe_body_is_accepted(valid, body):
    assert core_errors(valid, core_call(body=body)) == []
    assert core_errors(valid, core_call(body=body), public=["/hooks"]) == []  # not limited by routes.public


@pytest.mark.parametrize("ops", [None, [], ["care.daily_digest"]])
def test_an_op_that_the_workflow_did_not_declare_is_refused(valid, ops):
    errs = core_errors(valid, core_call(), ops=ops)
    assert errs and "care.nudge_staff" in " ".join(errs)


@pytest.mark.parametrize("url", [
    "http://apisix:9081/workflow-core/other-app/care.nudge_staff",  # a foreign app id
    "http://apisix:9081/workflow-core/workflow-app/care.nudge_staff/x", "http://apisix:9081/workflow-core/workflow-app/",
    "http://apisix:9081/workflow-core/workflow-app/care.nudge_staff?x=1", "http://apisix:9081/workflow-core/workflow-app/..%2Fx",
    "http://apisix:9081/workflow-core/workflow-app/../apps/workflow-app/hooks/ping",
    "http://apisix:9080/workflow-core/workflow-app/care.nudge_staff", "http://web:3000/api/internal/workflow-core/workflow-app/care.nudge_staff",
    "={{ 'http://apisix:9081/workflow-core/workflow-app/care.nudge_staff' }}"])
def test_a_workflow_core_url_other_than_own_id_and_declared_op_is_refused(valid, url):
    assert core_errors(valid, core_call(url=url)) != []


@pytest.mark.parametrize("body", ["={{ $json.body.htx_code }}", "={{ $json }}", "= {{ $json.body }}", "={{ $json.body }} ", "={{$json.body}}",
                                  "={{ $json.body }}{{ $json.x }}", '={"a": "{{ $json.body }}"}'])
def test_every_body_expression_but_the_exact_pass_through_is_refused(valid, body):
    assert core_errors(valid, core_call(body=body)) != []


def test_the_pass_through_body_is_refused_on_a_call_to_the_app_itself(valid):
    node_dict = one_node(HTTP, 4.2, {"method": "POST", "url": HOOK, "sendBody": True, "contentType": "json", "specifyBody": "json", "jsonBody": PASS})
    assert errors(with_node(valid, node_dict)) != []


def test_the_pass_through_is_accepted_only_in_json_body(valid):
    node_dict = core_call()
    node_dict["parameters"]["bodyParameters"] = {"parameters": [{"name": "a", "value": PASS}]}
    assert core_errors(valid, node_dict) != []


def test_a_workflow_core_call_still_refuses_credentials(valid):
    assert any("credentials" in e for e in core_errors(valid, core_call(credentials={"httpBasicAuth": {"id": "1", "name": "x"}})))


@pytest.mark.parametrize("amount,unit", [(2, "days"), (7, "days"), (168, "hours"), (10080, "minutes"), (604800, "seconds"), (0.5, "days")])
def test_a_wait_of_at_most_seven_days_is_accepted(valid, amount, unit):
    assert errors(with_node(valid, wait_node(amount, unit))) == []


@pytest.mark.parametrize("amount,unit", [(8, "days"), (7.01, "days"), (169, "hours"), (10081, "minutes"), (604801, "seconds"), (0, "days"), (-1, "days")])
def test_a_wait_over_seven_days_or_not_positive_is_refused(valid, amount, unit):
    assert errors(with_node(valid, wait_node(amount, unit))) != []


@pytest.mark.parametrize("params", [{"resume": "webhook"}, {"resume": "specificTime", "dateTime": "2030-01-01"}, {"unit": "weeks"},
                                    {"amount": "2"}, {"amount": True}, {"amount": "={{ 2 }}"}, {"limitWaitTime": True}, {"webhookSuffix": "x"}])
def test_a_wait_with_any_other_resume_unit_or_option_is_refused(valid, params):
    node_dict = wait_node(2, "days")
    node_dict["parameters"].update(params)
    assert errors(with_node(valid, node_dict)) != []


def test_a_wait_with_the_wrong_version_is_refused(valid):
    assert errors(with_node(valid, {**wait_node(2, "days"), "typeVersion": 2})) != []


def test_checked_passes_the_ops_of_each_workflow_item(tmp_path, valid):
    (tmp_path / "workflows").mkdir()
    (tmp_path / "workflows" / "ping.json").write_text(json.dumps(with_node(valid, core_call())), encoding="utf-8")
    manifest = {"id": "workflow-app", "workflows": [{"name": "ping", "file": "workflows/ping.json"}]}
    assert workflows.check_files(tmp_path, manifest) != []
    manifest["workflows"][0]["ops"] = ["care.nudge_staff"]
    assert workflows.check_files(tmp_path, manifest) == []


def test_the_core_ops_are_the_schema_enum():
    schema = json.loads((Path(__file__).resolve().parents[2] / "apps" / "manifest.schema.json").read_text(encoding="utf-8"))
    assert list(workflows.CORE_OPS) == schema["properties"]["workflows"]["items"]["properties"]["ops"]["items"]["enum"]


# --- the five tea-shop care workflows (spec 2.6) ----------------------------------------------------------------------------

TEA_SHOP = Path(__file__).resolve().parents[3] / "miniapps" / "tea-shop"
CARE_WORKFLOWS = {
    "care-idle": ("chat.session.idle", "care.nudge_staff"), "care-handoff": ("chat.session.handed_off", "care.handoff_notify"),
    "care-delivered-feedback": ("app.tea-shop.order.delivered", "care.feedback_request"),
    "care-daily-digest": (None, "care.daily_digest"), "care-weekly-demand": (None, "care.demand_signals"),
}


def test_tea_shop_declares_the_five_care_workflows_with_topics_and_ops():
    manifest = load_manifest(TEA_SHOP)
    declared = {w["name"]: (w.get("on"), w.get("ops")) for w in manifest["workflows"]}
    assert declared == {name: (topic, [op]) for name, (topic, op) in CARE_WORKFLOWS.items()}


def test_the_tea_shop_manifest_and_all_five_workflow_files_pass_the_validator():
    manifest = load_manifest(TEA_SHOP)
    assert validate_manifest(manifest, "1.43.0", set()) == []
    assert workflows.check_files(TEA_SHOP, manifest) == []
    assert manifest["requires"]["core"] == ">=1.43.0"


@pytest.mark.parametrize("name", sorted(CARE_WORKFLOWS))
def test_each_care_workflow_calls_only_its_own_op_and_the_scheduled_ones_have_no_webhook(name):
    data = json.loads((TEA_SHOP / "workflows" / f"{name}.json").read_text(encoding="utf-8"))
    calls = [n["parameters"]["url"] for n in data["nodes"] if n["type"].endswith("httpRequest")]
    assert calls == [f"http://apisix:9081/workflow-core/tea-shop/{CARE_WORKFLOWS[name][1]}"]
    kinds = {n["type"].split(".")[1] for n in data["nodes"]}
    assert ("webhook" in kinds) == (CARE_WORKFLOWS[name][0] is not None) and ("scheduleTrigger" in kinds) == (CARE_WORKFLOWS[name][0] is None)
    assert ("wait" in kinds) == (name == "care-delivered-feedback")


# --- graph rules: no cycle, and the waits along any path add up to 7 days at most ---------------------------------------------

def graph(valid, nodes, edges):
    named = [{**n, "name": n["name"]} for n in nodes]
    connections = {}
    for a, b in edges:
        connections.setdefault(a, {"main": [[]]})["main"][0].append({"node": b, "type": "main", "index": 0})
    return {**valid, "nodes": named, "connections": connections}


def w(name, amount, unit="days"):
    return {**wait_node(amount, unit), "name": name}


def call_node(name):
    return {**core_call(), "name": name}


def test_a_chain_of_waits_over_seven_days_in_total_is_refused(valid):
    data = graph(valid, [w("A", 4), w("B", 4), call_node("C")], [("A", "B"), ("B", "C")])
    errs = core_errors_data(data)
    assert any("7 ngày" in e for e in errs)


def test_a_chain_of_waits_within_seven_days_in_total_is_accepted(valid):
    assert core_errors_data(graph(valid, [w("A", 3), w("B", 4), call_node("C")], [("A", "B"), ("B", "C")])) == []


def test_only_the_longest_path_counts_not_the_sum_of_branches(valid):
    data = graph(valid, [w("A", 4), w("B", 4), call_node("C")], [("A", "C"), ("B", "C")])
    assert core_errors_data(data) == []


@pytest.mark.parametrize("edges", [[("A", "B"), ("B", "A")], [("A", "A")], [("A", "B"), ("B", "C"), ("C", "B")]])
def test_a_workflow_with_a_cycle_is_refused(valid, edges):
    data = graph(valid, [w("A", 1), w("B", 1), call_node("C")], edges)
    assert any("vòng" in e for e in core_errors_data(data))


def core_errors_data(data):
    return workflows.workflow_errors("workflow-app", "ping", json.dumps(data), None, ("care.nudge_staff",))
