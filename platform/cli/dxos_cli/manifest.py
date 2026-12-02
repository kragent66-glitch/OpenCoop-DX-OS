# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Manifest app.yaml: nạp, kiểm schema và các luật ngữ nghĩa (spec §4)."""
import json
import math
import os
import re
from pathlib import Path

import yaml
from jsonschema import Draft202012Validator

OSI_LICENSES = frozenset({
    "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "EPL-2.0",
    "LGPL-3.0-only", "LGPL-3.0-or-later", "GPL-2.0-only", "GPL-3.0-only", "GPL-3.0-or-later",
    "AGPL-3.0-only", "AGPL-3.0-or-later",
})

_CORE_RE = re.compile(r"^>=(\d+)\.(\d+)\.(\d+)$")
# The first core that knows the keys added for plugins; a manifest using one must require at least this core.
NEW_KEYS_CORE = (1, 27, 0)
# The core that reads `pack`: a cooperative without that industry pack does not see the app.
PACK_CORE = (1, 29, 0)
# The core that has the events service (POST /api/internal/apps/core/events).
EVENTS_CORE = (1, 32, 0)
# Plan floors of the Phase 3 keys: guardrails and the actor v2 headers (1.34), event workers and sensor alerts (1.35), intake (1.36).
GUARD_CORE = (1, 34, 0)
EVENT_KEYS_CORE = (1, 35, 0)
# The core that serves /workflow-core/<id>/<op> and subscribes workflows to the event box (workflows[].on and .ops).
WORKFLOW_CORE = (1, 43, 0)
INTAKE_CORE = (1, 36, 0)
# The core that relays events to plugin receivers (events.receive) and reads between plugins (reads).
RECEIVE_CORE = (1, 44, 0)
# The core whose strategy agent (A11) reads `strategy:` goals and the plugin's quarterly figures.
STRATEGY_CORE = (1, 45, 0)
_GOAL_KEY_RE = re.compile(r"[a-z][a-z0-9_]{1,39}")
# The schema patterns end in `$`, which also matches before a trailing newline; these are checked again with fullmatch.
_PLUGIN_NAME_RE = re.compile(r"[a-z][a-z0-9-]{1,30}")
_PLUGIN_PATH_RE = re.compile(r"/([a-z0-9_-]+(/[a-z0-9_-]+)*/?)?")
_PLUGIN_TOPIC_RE = re.compile(r"[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*){1,3}|[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*){0,2}\.\*")
PLUGIN_PATH_MAX = 120
SUBSCRIPTION_NAME_MAX = 41  # outbox.NAME_RE: the receiver's subscription is app-<id>-recv-<name>
_ACTION_KEY_FLOORS = {"editable": GUARD_CORE, "food_safety": GUARD_CORE, "origins": INTAKE_CORE, "starters": INTAKE_CORE,
                      "intake": INTAKE_CORE, "photo": INTAKE_CORE, "guardrails": GUARD_CORE}
THRESHOLD_TOPIC = "telemetry.reading.threshold_crossed"
N8N_ID_MAX = 36  # workflow_entity.id is varchar(36) in n8n
ENTITY_KEYS = ("id", "type", "name")  # a sensor of these names would overwrite the NGSI-LD entity's own key
GENERATED_ID_RE = re.compile(r"^gen-[a-z0-9-]{3,30}$")


class ManifestError(Exception):
    pass


def repo_root() -> Path:
    return Path(os.environ.get("DXOS_REPO_ROOT", os.getcwd()))


SDK_DATA = Path(__file__).resolve().parent / "sdk_data"  # copies kept equal to the repo files by scripts/sdk-sync.sh


def repo_copies_present() -> bool:
    """True when the repo's own schema and package.json may be used: DXOS_REPO_ROOT is set, or the working directory is this
    repository (a lone apps/web/package.json, as in a developer's own monorepo, does not count)."""
    root = repo_root()
    return "DXOS_REPO_ROOT" in os.environ or (
        (root / "platform" / "apps" / "manifest.schema.json").is_file() and (root / "platform" / "cli" / "dxos_cli" / "manifest.py").is_file())


def schema_name(app_id: str) -> str:
    return "app_" + app_id.replace("-", "_")


# Schemas the core owns: no app may take one as its own (app `tea` would map to app_tea, the tea plugin's schema).
RESERVED_SCHEMAS = frozenset({"core", "app_tea"})


def read_core_version(repo_root: Path) -> str:
    return json.loads((repo_root / "apps" / "web" / "package.json").read_text(encoding="utf-8"))["version"]


def load_manifest(app_dir: Path) -> dict:
    path = app_dir / "app.yaml"
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ManifestError(f"Không đọc được {path}: {exc.strerror}") from exc
    except yaml.YAMLError as exc:
        raise ManifestError(f"{path} không phải YAML hợp lệ: {exc}") from exc
    if not isinstance(data, dict):
        raise ManifestError(f"{path} phải là một đối tượng YAML")
    agent = data.get("agent")
    workers = agent.get("workers") if isinstance(agent, dict) and isinstance(agent.get("workers"), list) else []
    events = data.get("events")
    receivers = events.get("receive") if isinstance(events, dict) and isinstance(events.get("receive"), list) else []
    for item in workers + receivers + (data["workflows"] if isinstance(data.get("workflows"), list) else []):
        if isinstance(item, dict) and True in item and "on" not in item:
            item["on"] = item.pop(True)  # YAML 1.1 reads a bare `on:` key as the boolean True
    return data


def _schema() -> dict:
    path = repo_root() / "platform" / "apps" / "manifest.schema.json" if repo_copies_present() else SDK_DATA / "manifest.schema.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _version_tuple(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.match(r"\d+\.\d+\.\d+", text).group().split("."))


def _field(error) -> str:
    return ".".join(str(p) for p in error.absolute_path)


def _join(*parts: str) -> str:
    return ".".join(p for p in parts if p)


def _schema_message(error) -> str:
    field = _field(error)
    if error.validator == "additionalProperties":
        extra = sorted(k for k in error.instance if k not in error.schema.get("properties", {}))
        return f"Trường '{_join(field, extra[0])}' không được phép có trong manifest"
    if error.validator == "required":
        return f"Thiếu trường bắt buộc '{_join(field, error.message.split(chr(39))[1])}'"
    if error.validator == "propertyNames":
        return f"'{field}': đường dẫn '{error.instance}' không hợp lệ (chỉ gồm [a-z0-9/_-], không có '..' hay '//')"
    if error.validator == "enum":
        return f"'{field}': giá trị '{error.instance}' không hợp lệ, chỉ nhận {', '.join(map(str, error.validator_value))}"
    if error.validator == "pattern":
        if field == "runtime.image":
            return "'runtime.image': image phải ghim digest dạng <ref>@sha256:<64 ký tự hex>"
        return f"'{field}': giá trị '{error.instance}' sai định dạng (cần khớp {error.validator_value})"
    if error.validator == "anyOf" and field == "agent":
        return "'agent': phải khai 'suggestions' hoặc 'workers' (hoặc cả hai)"
    if error.validator == "anyOf" and re.fullmatch(r"agent\.workers\.\d+", field):
        return f"'{field}': worker phải khai 'every_minutes' hoặc 'on' (hoặc cả hai)"
    if error.validator == "oneOf":
        return f"'{field}': phải khai đúng một trong 'build' hoặc 'image'"
    if error.validator == "type":
        return f"'{field}': sai kiểu dữ liệu, cần {error.validator_value}"
    return f"'{field}': {error.message}"


def covers(prefix: str, path: str) -> bool:
    return (path.rstrip("/") + "/").startswith(prefix.rstrip("/") + "/")


def _field_errors(where: str, name: str, spec: dict) -> list[str]:
    """Keywords the schema allows but only for some types, and the bounds that contradict each other."""
    kind, out = spec.get("type"), []
    for keyword, types in (("minLength", ("string",)), ("maxLength", ("string",)),
                           ("minimum", ("integer", "number")), ("maximum", ("integer", "number"))):
        if keyword in spec and kind not in types:
            out.append(f"'{where}.{name}': từ khoá '{keyword}' không dùng được với kiểu '{kind}'")
    if kind == "boolean" and "enum" in spec:
        out.append(f"'{where}.{name}': từ khoá 'enum' không dùng được với kiểu 'boolean'")
    for value in spec.get("enum", []):
        ok = (isinstance(value, str) if kind == "string"
              else isinstance(value, int) and not isinstance(value, bool) if kind == "integer"
              else isinstance(value, (int, float)) and not isinstance(value, bool))
        if not ok:
            out.append(f"'{where}.{name}.enum': giá trị {value!r} không đúng kiểu '{kind}'")
    for low, high in (("minimum", "maximum"), ("minLength", "maxLength")):
        if low in spec and high in spec and spec[low] > spec[high]:
            out.append(f"'{where}.{name}': '{low}' lớn hơn '{high}'")
    return out


def _agent_errors(data: dict, routes: dict) -> list[str]:
    agent = data.get("agent")
    actions = agent.get("actions") if isinstance(agent, dict) else None
    if not isinstance(actions, list):
        return []
    out = []
    if data.get("generated") is True and actions:
        out.append("'generated': app do AI sinh ra không được khai 'agent.actions'")
    protected = routes.get("protected") if isinstance(routes.get("protected"), dict) else {}
    public = [p for p in routes.get("public", []) if isinstance(p, str)] if isinstance(routes.get("public"), list) else []
    workers = [w for w in agent.get("workers", []) if isinstance(w, dict)] if isinstance(agent.get("workers"), list) else []
    paths = [("agent.suggestions", agent.get("suggestions"))] + [
        (f"agent.workers.{n}.path", w.get("path")) for n, w in enumerate(workers)] + [
        (f"agent.actions.{n}.path", a.get("path")) for n, a in enumerate(actions) if isinstance(a, dict)]
    for where, path in paths:
        if not isinstance(path, str) or not path.startswith("/"):
            continue
        if not any(covers(p, path) for p in protected if isinstance(p, str)):
            out.append(f"'{where}': đường dẫn '{path}' phải nằm dưới một tiền tố cần đăng nhập trong 'routes.protected'")
        if any(covers(p, path) for p in public):
            out.append(f"'{where}': đường dẫn '{path}' không được nằm dưới một đường dẫn công khai")
    for key, label in (("name", "tên"), ("path", "đường dẫn")):
        seen = set()
        for action in (a for a in actions if isinstance(a, dict)):
            value = action.get(key)
            if value in seen:
                out.append(f"'agent.actions': {label} '{value}' bị khai hai lần")
            seen.add(value)
    # A worker is called like suggestions but is its own route, so no two may share a name or an exact uri.
    taken = {agent.get("suggestions")} | {a.get("path") for a in actions if isinstance(a, dict)}
    seen_names = set()
    for n, worker in enumerate(workers):
        if worker.get("name") in seen_names:
            out.append(f"'agent.workers': worker '{worker['name']}' bị khai hai lần")
        seen_names.add(worker.get("name"))
        if worker.get("path") in taken:
            out.append(f"'agent.workers.{n}.path': đường dẫn '{worker.get('path')}' trùng với 'suggestions', một hành động hoặc một worker khác")
        taken.add(worker.get("path"))
    for n, action in enumerate(a for a in actions if isinstance(a, dict)):
        if "accountant" in (action.get("approver_roles") if isinstance(action.get("approver_roles"), list) else []) and action.get("money") is not True:
            out.append(f"'agent.actions.{n}.approver_roles': 'accountant' chỉ được duyệt hành động có 'money: true'")
        payload = action.get("payload")
        props = payload.get("properties") if isinstance(payload, dict) else None
        if not isinstance(props, dict):
            continue
        where = f"agent.actions.{n}.payload"
        for name in (payload.get("required") if isinstance(payload.get("required"), list) else []):
            if name not in props:
                out.append(f"'{where}.required': '{name}' không có trong 'properties'")
        for name, spec in props.items():
            if isinstance(spec, dict):
                out += _field_errors(f"{where}.properties", name, spec)
    return out


def _guardrail_errors(data: dict, routes: dict) -> list[str]:
    """What the schema cannot say about the keys of manifest v2: names that exist, types, pairings and paths."""
    agent = data.get("agent")
    if not isinstance(agent, dict):
        return []
    out = []
    actions = [a for a in agent.get("actions", []) if isinstance(a, dict)] if isinstance(agent.get("actions"), list) else []
    workers = [w for w in agent.get("workers", []) if isinstance(w, dict)] if isinstance(agent.get("workers"), list) else []
    for n, action in enumerate(actions):
        where = f"agent.actions.{n}"
        payload = action.get("payload")
        props = payload.get("properties") if isinstance(payload, dict) and isinstance(payload.get("properties"), dict) else {}
        guard = action.get("guardrails") if isinstance(action.get("guardrails"), dict) else {}
        intake = action.get("intake") if isinstance(action.get("intake"), dict) else {}
        bounds = guard.get("bounds") if isinstance(guard.get("bounds"), dict) else {}
        fields = intake.get("fields") if isinstance(intake.get("fields"), dict) else {}
        named = [(f"{where}.editable", name) for name in (action.get("editable") if isinstance(action.get("editable"), list) else [])]
        named += [(f"{where}.guardrails.bounds", name) for name in bounds] + [(f"{where}.intake.fields", name) for name in fields]
        for label, name in named:
            if name not in props:
                out.append(f"'{label}': trường '{name}' không có trong 'payload.properties'")
        for name in bounds:
            spec = props.get(name)
            if isinstance(spec, dict) and spec.get("type") not in ("integer", "number"):
                out.append(f"'{where}.guardrails.bounds': trường '{name}' phải là kiểu số (integer hoặc number)")
        origins = action.get("origins")
        user = isinstance(origins, list) and "user" in origins
        if user and "starters" not in action:
            out.append(f"'{where}.starters': bắt buộc khi 'origins' có 'user'")
        if "starters" in action and not user:
            out.append(f"'{where}.starters': chỉ dùng khi 'origins' có 'user'")
        if action.get("food_safety") is True and action.get("risk") == "low":
            out.append(f"'{where}.food_safety': việc an toàn thực phẩm phải có 'risk' là medium hoặc high")
    protected = routes.get("protected") if isinstance(routes.get("protected"), dict) else {}
    public = [p for p in routes.get("public", []) if isinstance(p, str)] if isinstance(routes.get("public"), list) else []
    checks_path = agent.get("checks_path")
    if any(isinstance(a.get("guardrails"), dict) and a["guardrails"].get("checks") for a in actions) and checks_path is None:
        out.append("'agent.checks_path': bắt buộc khi có 'guardrails.checks'")
    if isinstance(checks_path, str) and checks_path.startswith("/"):
        if not any(covers(p, checks_path) for p in protected if isinstance(p, str)):
            out.append(f"'agent.checks_path': đường dẫn '{checks_path}' phải nằm dưới một tiền tố cần đăng nhập trong 'routes.protected'")
        if any(covers(p, checks_path) for p in public):
            out.append(f"'agent.checks_path': đường dẫn '{checks_path}' không được nằm dưới một đường dẫn công khai")
        if checks_path.endswith("/"):
            out.append(f"'agent.checks_path': đường dẫn '{checks_path}' không được kết thúc bằng '/'")
        others = [agent.get("suggestions")] + [w.get("path") for w in workers] + [a.get("path") for a in actions]
        if checks_path in others:
            out.append(f"'agent.checks_path': đường dẫn '{checks_path}' trùng với một đường dẫn agent khác")
        names = [n for a in actions if isinstance(a.get("guardrails"), dict) for n in (a["guardrails"].get("checks") or []) if isinstance(n, str)]
        for name in dict.fromkeys(names):  # each check is its own route: /<checks_path>/<name>
            uri = f"{checks_path.rstrip('/')}/{name}"
            if uri in others:
                out.append(f"'agent.checks_path': route kiểm '{name}' có đường dẫn '{uri}' trùng với một đường dẫn agent khác")
    app_id = data.get("id")
    own = re.compile(rf"^app\.{re.escape(app_id)}\.(\*|[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?)$") if isinstance(app_id, str) else None
    for n, worker in enumerate(workers):
        for topic in worker.get("on") if isinstance(worker.get("on"), list) else []:
            if topic != THRESHOLD_TOPIC and not (own and isinstance(topic, str) and own.fullmatch(topic)):
                out.append(f"'agent.workers.{n}.on': chủ đề '{topic}' không hợp lệ, chỉ nhận '{THRESHOLD_TOPIC}', "
                           f"'app.{app_id}.*' hoặc 'app.{app_id}.<tên>' (tối đa hai đoạn)")
    return out


def _asset_type_errors(data: dict) -> list[str]:
    """What the schema cannot say: unique kinds and sensors, finite bounds with min < max."""
    telemetry = data.get("telemetry")
    types = telemetry.get("asset_types") if isinstance(telemetry, dict) else None
    out, kinds, ngsi_types = [], set(), {}
    for n, item in enumerate(types if isinstance(types, list) else []):
        if not isinstance(item, dict):
            continue
        where = f"telemetry.asset_types.{n}"
        if item.get("kind") in kinds:
            out.append(f"'{where}.kind': loại '{item['kind']}' bị khai hai lần")
        kinds.add(item.get("kind"))
        if isinstance(item.get("kind"), str) and item["kind"]:
            # The entity id is urn:ngsi-ld:<type>:<htx>:<code>, so two kinds of one type could collide on a code.
            effective = item.get("ngsi_type") or item["kind"][0].upper() + item["kind"][1:]
            if effective in ngsi_types:
                out.append(f"'{where}.ngsi_type': loại NGSI-LD '{effective}' trùng với loại thực thể '{ngsi_types[effective]}'")
            ngsi_types.setdefault(effective, item["kind"])
        names = set()
        for m, spec in enumerate(item.get("sensors") if isinstance(item.get("sensors"), list) else []):
            if not isinstance(spec, dict):
                continue
            if spec.get("name") in names:
                out.append(f"'{where}.sensors.{m}.name': cảm biến '{spec['name']}' bị khai hai lần")
            names.add(spec.get("name"))
            if spec.get("name") in ENTITY_KEYS:
                out.append(f"'{where}.sensors.{m}.name': cảm biến không được đặt tên '{spec['name']}' (trùng khoá của thực thể NGSI-LD)")
            low, high = spec.get("min"), spec.get("max")
            alert = spec.get("alert") if isinstance(spec.get("alert"), dict) else {}
            for side, value in alert.items():
                if isinstance(value, (int, float)) and not isinstance(value, bool) and all(
                        isinstance(v, (int, float)) and not isinstance(v, bool) for v in (low, high)) and not low <= value <= high:
                    out.append(f"'{where}.sensors.{m}.alert.{side}': {value} nằm ngoài khoảng [{low}, {high}] của cảm biến")
            if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (low, high)):
                if not (math.isfinite(low) and math.isfinite(high)):
                    out.append(f"'{where}.sensors.{m}': 'min' và 'max' phải là số hữu hạn")
                elif low >= high:
                    out.append(f"'{where}.sensors.{m}': 'min' phải nhỏ hơn 'max'")
    return out


def _workflow_errors(data: dict) -> list[str]:
    """What the schema cannot say: each workflow name once."""
    items = data.get("workflows")
    out, seen = [], set()
    for item in items if isinstance(items, list) else []:
        name = item.get("name") if isinstance(item, dict) else None
        if name in seen:
            out.append(f"'workflows': workflow '{name}' bị khai hai lần")
        seen.add(name)
        # n8n keeps the workflow id in a varchar(36); the import would fail after the container is already up.
        wid = f"app-{data.get('id')}-{name}"
        if isinstance(data.get("id"), str) and isinstance(name, str) and len(wid) > N8N_ID_MAX:
            out.append(f"'workflows': id n8n '{wid}' dài {len(wid)} ký tự, giới hạn là {N8N_ID_MAX}; rút ngắn id của app hoặc tên workflow")
    return out


def receiver_pattern(on: list[str]) -> str:
    """The one topic pattern of a receiver's subscription: the topic itself, or the longest shared prefix of all its topics.

    The event box matches one pattern per subscription, and one receiver is one cursor so its topics stay in order; the web
    checks each event against the exact `on` list. '' when the topics share no first segment (the validator refuses that).
    """
    parts = [t.removesuffix(".*").split(".") for t in on]
    if len(on) == 1:
        return "" if on[0] == "app.*" else on[0]
    shared = 0
    while all(len(p) > shared for p in parts) and len({p[shared] for p in parts}) == 1:
        shared += 1
    # An exact topic that is itself the shared prefix would not match `<prefix>.*`, so stop one segment earlier.
    shared = min([shared] + [len(p) - 1 for p, t in zip(parts, on) if not t.endswith(".*")])
    pattern = ".".join(parts[0][:shared]) + ".*" if shared > 0 else ""
    return "" if pattern == "app.*" else pattern  # never every app's topics: `app.` needs one app id after it


def _plugin_path_errors(data: dict, routes: dict) -> list[str]:
    """events.receive and reads.provide: what the schema cannot say (unique names and paths, nothing public, one covering pattern)."""
    events, reads = data.get("events"), data.get("reads")
    receivers = [r for r in events.get("receive", []) if isinstance(r, dict)] if isinstance(events, dict) and isinstance(events.get("receive"), list) else []
    provided = [r for r in reads.get("provide", []) if isinstance(r, dict)] if isinstance(reads, dict) and isinstance(reads.get("provide"), list) else []
    used = [r for r in reads.get("use", []) if isinstance(r, dict)] if isinstance(reads, dict) and isinstance(reads.get("use"), list) else []
    out = []
    requires = data.get("requires") if isinstance(data.get("requires"), dict) else {}
    if receivers and "events" not in (requires.get("services") if isinstance(requires.get("services"), list) else []):
        out.append("'events.receive': app nhận sự kiện phải khai 'events' trong 'requires.services'")
    public = [p for p in routes.get("public", []) if isinstance(p, str)] if isinstance(routes.get("public"), list) else []
    agent = data.get("agent") if isinstance(data.get("agent"), dict) else {}
    taken = {agent.get("suggestions")} | {w.get("path") for w in agent.get("workers", []) if isinstance(w, dict)} if isinstance(agent.get("workers"), list) else {agent.get("suggestions")}
    taken |= {a.get("path") for a in agent.get("actions", []) if isinstance(a, dict)} if isinstance(agent.get("actions"), list) else set()
    checks = agent.get("checks_path") if isinstance(agent.get("checks_path"), str) else None
    entries = [(f"events.receive.{n}.path", r.get("path")) for n, r in enumerate(receivers)] + [
        (f"reads.provide.{n}.path", r.get("path")) for n, r in enumerate(provided)]
    for where, path in entries:
        if not isinstance(path, str) or not path.startswith("/"):
            continue
        if any(covers(p, path) for p in public):
            out.append(f"'{where}': đường dẫn '{path}' không được nằm dưới một đường dẫn công khai")
        # The check routes are `<checks_path>/<name>`, so anything at or under checks_path may collide with one.
        if path in taken or (checks and covers(checks.rstrip("/") + "/", path.rstrip("/") + "/")):
            out.append(f"'{where}': đường dẫn '{path}' trùng với 'suggestions', một hành động, một worker hoặc một đường kiểm tra của agent")
        taken.add(path)
    for key, items, label in (("events.receive", receivers, "bên nhận"), ("reads.provide", provided, "route đọc"), ("reads.use", used, "route dùng")):
        seen = set()
        for item in items:
            ident = (item.get("app"), item.get("name")) if key == "reads.use" else item.get("name")
            if ident in seen:
                out.append(f"'{key}': {label} '{ident if isinstance(ident, str) else '/'.join(map(str, ident))}' bị khai hai lần")
            seen.add(ident)
    for where, value, pattern in (
            [(f"events.receive.{n}.name", r.get("name"), _PLUGIN_NAME_RE) for n, r in enumerate(receivers)]
            + [(f"events.receive.{n}.on", t, _PLUGIN_TOPIC_RE) for n, r in enumerate(receivers) for t in (r.get("on") if isinstance(r.get("on"), list) else [])]
            + [(f"reads.provide.{n}.name", r.get("name"), _PLUGIN_NAME_RE) for n, r in enumerate(provided)]
            + [(f"reads.use.{n}.{k}", r.get(k), _PLUGIN_NAME_RE) for n, r in enumerate(used) for k in ("app", "name")]
            + [(entry_where, path, _PLUGIN_PATH_RE) for entry_where, path in entries]):
        if isinstance(value, str) and (not pattern.fullmatch(value) or (pattern is _PLUGIN_PATH_RE and len(value) > PLUGIN_PATH_MAX)):
            out.append(f"'{where}': giá trị {value!r} sai khuôn (chỉ chữ thường, số, '-', '_' và không có khoảng trắng hay xuống dòng; đường dẫn tối đa {PLUGIN_PATH_MAX} ký tự)")
    # A workflow with `on` is subscribed as app-<id>-<workflow>; a receiver's app-<id>-recv-<name> must not be that name.
    workflow_subs = {f"app-{data.get('id')}-{w.get('name')}" for w in data.get("workflows", []) if isinstance(w, dict) and w.get("on")} if isinstance(data.get("workflows"), list) else set()
    for n, receiver in enumerate(receivers):
        name, on = receiver.get("name"), receiver.get("on")
        if f"app-{data.get('id')}-recv-{name}" in workflow_subs:
            out.append(f"'events.receive.{n}.name': tên đăng ký 'app-{data.get('id')}-recv-{name}' trùng với đăng ký của một workflow có 'on'")
        sub = f"app-{data.get('id')}-recv-{name}"
        if isinstance(data.get("id"), str) and isinstance(name, str) and len(sub) > SUBSCRIPTION_NAME_MAX:
            out.append(f"'events.receive.{n}.name': tên đăng ký '{sub}' dài {len(sub)} ký tự, giới hạn là {SUBSCRIPTION_NAME_MAX}; rút ngắn id của app hoặc tên bên nhận")
        if isinstance(on, list) and on and all(isinstance(t, str) for t in on) and not receiver_pattern(on):
            out.append(f"'events.receive.{n}.on': các chủ đề của một bên nhận phải có chung ít nhất một đoạn (với 'app.' thì chung cả 'app.<id app>.'; một đăng ký chỉ có một mẫu và không bao giờ là 'app.*'), tách thành các bên nhận riêng")
    return out


def _dashboard_errors(data: dict, routes: dict) -> list[str]:
    """What the schema cannot say: each id once, and every role of a dashboard may enter the prefix its path falls under."""
    items = data.get("dashboards")
    protected = routes.get("protected") if isinstance(routes.get("protected"), dict) else {}
    out, seen = [], set()
    for n, item in enumerate(items if isinstance(items, list) else []):
        if not isinstance(item, dict):
            continue
        if item.get("id") in seen:
            out.append(f"'dashboards': bảng '{item.get('id')}' bị khai hai lần")
        seen.add(item.get("id"))
        path, roles = item.get("path"), item.get("roles")
        if not (isinstance(path, str) and path.startswith("/") and isinstance(roles, list)):
            continue
        covering = [p for p in protected if isinstance(p, str) and covers(p, path)]
        if not covering:
            out.append(f"'dashboards.{n}.path': đường dẫn '{path}' phải nằm dưới một tiền tố cần đăng nhập trong 'routes.protected'")
            continue
        prefix = max(covering, key=len)  # the gateway takes the longest prefix, so its roles decide
        allowed = protected[prefix] if isinstance(protected[prefix], list) else []
        out += [f"'dashboards.{n}.roles': vai '{role}' không được vào '{prefix}' (cho phép: {', '.join(map(str, allowed))})"
                for role in roles if role not in allowed]
    return out


def _strategy_errors(data: dict) -> list[str]:
    """strategy: what the schema cannot say (figures_read is one of this app's reads.provide, goal keys unique and fully matched)."""
    strategy, reads = data.get("strategy"), data.get("reads")
    if not isinstance(strategy, dict):
        return []
    provided = {r.get("name") for r in reads.get("provide", []) if isinstance(r, dict)} if isinstance(reads, dict) and isinstance(reads.get("provide"), list) else set()
    out = []
    name = strategy.get("figures_read")
    if isinstance(name, str) and name not in provided:
        out.append(f"'strategy.figures_read': '{name}' không có trong 'reads.provide' của chính app")
    seen = set()
    for n, goal in enumerate(strategy.get("goals") if isinstance(strategy.get("goals"), list) else []):
        key = goal.get("key") if isinstance(goal, dict) else None
        if not isinstance(key, str):
            continue
        if not _GOAL_KEY_RE.fullmatch(key):
            out.append(f"'strategy.goals.{n}.key': giá trị {key!r} sai khuôn (chữ thường, số, '_', không có xuống dòng)")
        if key in seen:
            out.append(f"'strategy.goals': chỉ tiêu '{key}' bị khai hai lần")
        seen.add(key)
    return out


def _new_key_errors(data: dict) -> list[str]:
    """Rules for the keys added in 1.27.0 (requires.services, ...), 1.29.0 (pack) and 1.32.0 (the events service): each needs its core, and no generated app may use them."""
    requires = data.get("requires") if isinstance(data.get("requires"), dict) else {}
    agent = data.get("agent") if isinstance(data.get("agent"), dict) else {}
    actions = [a for a in agent.get("actions", []) if isinstance(a, dict)] if isinstance(agent.get("actions"), list) else []
    workers = [w for w in agent.get("workers", []) if isinstance(w, dict)] if isinstance(agent.get("workers"), list) else []
    telemetry = data.get("telemetry") if isinstance(data.get("telemetry"), dict) else {}
    kinds = [t for t in telemetry.get("asset_types", []) if isinstance(t, dict)] if isinstance(telemetry.get("asset_types"), list) else []
    sensors = [s for t in kinds for s in (t.get("sensors") if isinstance(t.get("sensors"), list) else []) if isinstance(s, dict)]
    guards = [a["guardrails"] for a in actions if isinstance(a.get("guardrails"), dict)]
    v2_keys = [(f"agent.actions.{key}", floor) for key, floor in _ACTION_KEY_FLOORS.items() if any(key in a for a in actions)]
    workflow_items = [w for w in data.get("workflows", []) if isinstance(w, dict)] if isinstance(data.get("workflows"), list) else []
    v2_keys += [(f"workflows.{key}", WORKFLOW_CORE) for key in ("on", "ops") if any(key in w for w in workflow_items)]
    v2_keys += [(key, floor) for key, present, floor in (
        ("agent.checks_path", "checks_path" in agent, GUARD_CORE), ("agent.workers.on", any("on" in w for w in workers), EVENT_KEYS_CORE),
        ("telemetry.asset_types.sensors.alert", any("alert" in s for s in sensors), EVENT_KEYS_CORE)) if present]
    v2_keys += [(key, RECEIVE_CORE) for key in ("events", "reads") if key in data]
    v2_keys += [("strategy", STRATEGY_CORE)] if "strategy" in data else []
    used = [(key, floor) for key, present, floor in (
        ("requires.services", "services" in requires, NEW_KEYS_CORE), ("telemetry", "telemetry" in data, NEW_KEYS_CORE),
        ("workflows", "workflows" in data, NEW_KEYS_CORE), ("agent.workers", "workers" in agent, NEW_KEYS_CORE),
        ("dashboards", "dashboards" in data, NEW_KEYS_CORE), ("pack", "pack" in data, PACK_CORE),
        ("requires.services events", "events" in (requires.get("services") if isinstance(requires.get("services"), list) else []), EVENTS_CORE)) if present] + v2_keys
    if not used:
        return []
    core = requires.get("core")
    match = _CORE_RE.match(core) if isinstance(core, str) else None
    out = []
    if match:
        declared = tuple(int(g) for g in match.groups())
        for floor in sorted({floor for _, floor in used}):
            keys = [key for key, f in used if f == floor and declared < floor]
            if keys:
                out.append(f"'requires.core': khoá {', '.join(keys)} cần 'requires.core' từ >={'.'.join(map(str, floor))} trở lên, manifest khai {core}")
    if data.get("generated") is True:
        out += [f"'generated': app do AI sinh ra không được khai '{key}'" for key, _ in used if key != "dashboards"]
    return out


def validate_manifest(data: dict, core_version: str, installed_ids: set[str]) -> list[str]:
    errors = [_schema_message(e) for e in sorted(
        Draft202012Validator(_schema()).iter_errors(data), key=lambda e: [str(p) for p in e.absolute_path])]

    app_id = data.get("id")
    if isinstance(app_id, str) and app_id in installed_ids:
        errors.append(f"'id': app '{app_id}' đã được cài")
    if isinstance(app_id, str) and schema_name(app_id) in RESERVED_SCHEMAS:
        errors.append(f"'id': app '{app_id}' dùng schema '{schema_name(app_id)}' dành riêng cho lõi, hãy đặt id khác")
    lic = data.get("license")
    if isinstance(lic, str) and lic not in OSI_LICENSES:
        errors.append(f"'license': giấy phép '{lic}' không thuộc danh sách OSI được chấp nhận")
    routes = data.get("routes")
    if isinstance(routes, dict) and isinstance(routes.get("public"), list) and isinstance(routes.get("protected"), dict):
        public = {p for p in routes["public"] if isinstance(p, str)}
        for prefix in sorted(public & set(routes["protected"])):
            errors.append(f"'routes': đường dẫn '{prefix}' không được vừa công khai vừa cần đăng nhập")
        # The web proxy calls a path public when it starts with a public prefix, so it would never send a token here.
        for prefix, parent in sorted((p, q) for p in routes["protected"] for q in public if p != q and p.startswith(q)):
            errors.append(f"'routes': đường dẫn cần đăng nhập '{prefix}' nằm dưới đường dẫn công khai '{parent}', "
                          "web sẽ không gửi token nên không vào được")
    feed = data.get("feed")
    if isinstance(feed, str) and feed.startswith("/"):
        protected = routes.get("protected") if isinstance(routes, dict) else None
        covered = feed.rstrip("/") + "/"
        if not isinstance(protected, dict) or not any(
                isinstance(p, str) and covered.startswith(p.rstrip("/") + "/") for p in protected):
            errors.append(f"'feed': đường dẫn '{feed}' phải nằm dưới một tiền tố cần đăng nhập trong 'routes.protected'")
    if isinstance(routes, dict):
        errors += _agent_errors(data, routes) + _guardrail_errors(data, routes) + _dashboard_errors(data, routes) + _plugin_path_errors(data, routes)
    # The id decides the app's private network, so the flag and the prefix must agree (M13).
    is_gen_id = isinstance(app_id, str) and app_id.startswith("gen-")
    if data.get("generated") is True and not (isinstance(app_id, str) and GENERATED_ID_RE.match(app_id)):
        errors.append("'generated': app do AI xây phải có id dạng gen-<tên> (gen-, rồi 3 đến 30 ký tự a-z, 0-9, -)")
    elif is_gen_id and data.get("generated") is not True:
        errors.append("'id': id bắt đầu bằng gen- chỉ dành cho app do AI xây, cần 'generated: true'")
    errors += _asset_type_errors(data) + _workflow_errors(data) + _strategy_errors(data) + _new_key_errors(data)
    requires = data.get("requires")
    core = requires.get("core") if isinstance(requires, dict) else None
    match = _CORE_RE.match(core) if isinstance(core, str) else None
    if match and _version_tuple(core_version) < tuple(int(g) for g in match.groups()):
        errors.append(f"'requires.core': app cần lõi {core} nhưng lõi hiện tại là {core_version}")
    return errors
