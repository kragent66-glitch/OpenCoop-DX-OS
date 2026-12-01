# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Workflow n8n của plugin (spec §4.5): kiểm tệp, chuẩn hóa, và nơi đặt tệp cho ./dxos nạp vào n8n.

n8n chạy trong mạng lõi với thông tin đăng nhập của lõi, nên chỉ nhận một dạng workflow: hẹn giờ hoặc webhook, rồi gọi về
route công khai của chính app, hoặc về một thao tác lõi cố định mà manifest đã khai (workflows[].ops). Mọi tệp đều qua workflow_errors trước khi được chép vào thư mục staging.
"""
import json
import re
from copy import deepcopy
from pathlib import Path

from dxos_cli.manifest import ManifestError, covers

ALLOWED_NODES = frozenset({"n8n-nodes-base.scheduleTrigger", "n8n-nodes-base.webhook",
                           "n8n-nodes-base.respondToWebhook", "n8n-nodes-base.httpRequest", "n8n-nodes-base.noOp", "n8n-nodes-base.wait"})
MAX_BYTES = 256 * 1024
NAME_RE = re.compile(r"[a-z][a-z0-9-]{1,30}")  # same as "name" in manifest.schema.json
# The rest of an httpRequest url after /apps/<id>/: plain path characters (no "%", so no encoded "..") and a plain query.
_URL_REST_RE = re.compile(r"[A-Za-z0-9_./-]*(\?[A-Za-z0-9_.=&-]*)?")
_PATH_RE = re.compile(r"[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*")
CORE_PREFIX = "http://apisix:9081/workflow-core/"  # the gateway route for a fixed core operation (gateway.workflow_routes)
_OP_RE = re.compile(r"[a-z]+\.[a-z_]+")
# The fixed operations a workflow may call (the schema enum of workflows[].ops; apps/web/src/domain/workflow-core mirrors it).
CORE_OPS = ("care.nudge_staff", "care.feedback_request", "care.handoff_notify", "care.daily_digest", "care.demand_signals")
PASS_THROUGH = "={{ $json.body }}"  # the one expression allowed: the body of the webhook that started the workflow, as it came
WAIT_MAX_SECONDS = 7 * 24 * 3600
_WAIT_UNIT_SECONDS = {"seconds": 1, "minutes": 60, "hours": 3600, "days": 86400}


def workflow_id(app_id: str, name: str) -> str:
    return f"app-{app_id}-{name}"


def stage_dir(repo_root: Path, app_id: str) -> Path:
    return repo_root / "docker" / "runtime" / "n8n" / "apps" / app_id


def _expressions(value, where: str) -> list[str]:
    """Paths of the string values that start with "=" (n8n expressions), at any depth."""
    found, stack = [], [(value, where)]
    while stack:
        item, path = stack.pop()
        if isinstance(item, str):
            if item.startswith("="):
                found.append(path)
        elif isinstance(item, dict):
            stack += [(v, f"{path}.{k}") for k, v in item.items()]
        elif isinstance(item, list):
            stack += [(v, f"{path}.{n}") for n, v in enumerate(item)]
    return sorted(found)


def _core_url_errors(app_id: str, label: str, url: str, ops) -> list[str]:
    op = url[len(CORE_PREFIX):].removeprefix(f"{app_id}/")
    if not url.startswith(f"{CORE_PREFIX}{app_id}/") or not _OP_RE.fullmatch(op):
        return [f"{label}: 'url' của thao tác lõi phải là {CORE_PREFIX}{app_id}/<thao tác>, nhận '{url}'"]
    if op not in (ops or []):
        return [f"{label}: thao tác '{op}' chưa được khai trong 'ops' của workflow này"]
    return []


def _url_errors(app_id: str, label: str, url, public_prefixes) -> list[str]:
    prefix = f"http://apisix:9081/apps/{app_id}/"
    if not isinstance(url, str) or url.startswith("="):
        return [f"{label}: 'url' phải là chuỗi cố định, không phải biểu thức"]
    rest = url[len(prefix):]
    if not url.startswith(prefix) or not _URL_REST_RE.fullmatch(rest) or ".." in rest.split("?")[0].split("/"):
        return [f"{label}: 'url' phải là {prefix}<đường dẫn> (đường dẫn chỉ gồm chữ, số, _, -, ., /), nhận '{url}'"]
    path = "/" + rest.split("?")[0]
    if public_prefixes is not None and not any(covers(p, path) for p in public_prefixes):
        return [f"{label}: đường dẫn '{path}' phải nằm dưới một đường dẫn trong 'routes.public' của app"]
    return []


def _num(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _enum(*allowed):
    return lambda value: isinstance(value, str) and value in allowed


def _wait_amount(value) -> bool:
    return _num(value) and value > 0


def _int_between(low, high):
    return lambda value: isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def _options(**keys):
    return keys  # a dict of validators: the check below names the offending sub-key


_ANY = lambda value: True  # noqa: E731  (the expression ban and the url rules already looked at every string)
_BOOL = lambda value: isinstance(value, bool)  # noqa: E731
_STR = lambda value: isinstance(value, str)  # noqa: E731
_DICT = lambda value: isinstance(value, dict)  # noqa: E731

# Per node type: the typeVersion (None = any number) and the parameters a plugin may set. Everything else is refused: the
# deny list this replaced let options.proxy, options.pagination and typeVersion 1 (which ignores the redirect flag) through.
_NODE_RULES = {
    "n8n-nodes-base.httpRequest": (4.2, {
        "method": _enum("GET", "POST"), "url": _ANY, "authentication": _enum("none"), "sendHeaders": _BOOL, "headerParameters": _ANY,
        "sendQuery": _BOOL, "queryParameters": _ANY, "sendBody": _BOOL, "contentType": _enum("json"),
        "specifyBody": _enum("json", "keypair"), "jsonBody": _STR, "bodyParameters": _ANY,
        "options": _options(timeout=_int_between(1000, 60000), redirect=_DICT)}),
    "n8n-nodes-base.webhook": (2, {
        "path": _ANY, "httpMethod": _enum("GET", "POST"), "responseMode": _enum("onReceived", "responseNode"), "options": _options()}),
    "n8n-nodes-base.respondToWebhook": (None, {
        "respondWith": _enum("noData", "json", "text", "firstIncomingItem", "allIncomingItems"), "responseBody": _STR,
        "options": _options(responseCode=_int_between(200, 599))}),
    "n8n-nodes-base.scheduleTrigger": (1.2, {"rule": _ANY}),
    "n8n-nodes-base.noOp": (None, {}),
    "n8n-nodes-base.wait": (1.1, {"resume": _enum("timeInterval"), "amount": _wait_amount, "unit": _enum(*_WAIT_UNIT_SECONDS)}),
}
_NODE_KEYS = frozenset({"parameters", "id", "name", "type", "typeVersion", "position", "webhookId", "notes", "notesInFlow", "disabled"})


def _node_errors(app_id: str, n: int, node, public_prefixes, ops=None) -> list[str]:
    if not isinstance(node, dict) or not isinstance(node.get("type"), str):
        return [f"node #{n}: phải là một đối tượng có 'type'"]
    label = f"node '{node.get('name', f'#{n}')}'"
    if node["type"] not in ALLOWED_NODES:
        allowed = ", ".join(sorted(t.rsplit(".", 1)[1] for t in ALLOWED_NODES))
        return [f"{label}: loại '{node['type']}' không được phép (chỉ nhận {allowed} của n8n-nodes-base)"]
    out = []
    if "credentials" in node:
        out.append(f"{label}: không được có 'credentials'")
    out += [f"{label}: khóa '{key}' không được phép ở cấp node" for key in sorted(set(node) - _NODE_KEYS - {"credentials"})]
    version, allowed_params = _NODE_RULES[node["type"]]
    actual = node.get("typeVersion")
    if not _num(actual) or (version is not None and actual != version):
        need = f"đúng {version}" if version is not None else "là một số"
        out.append(f"{label}: 'typeVersion' của {node['type']} phải {need}, nhận {actual!r}")
    params = node.get("parameters", {})
    # A call to a core operation may pass the webhook body through, and only there: any other expression stays refused.
    url = params.get("url") if isinstance(params, dict) else None
    core_call = node["type"] == "n8n-nodes-base.httpRequest" and isinstance(url, str) and url.startswith(CORE_PREFIX)
    allowed = ["parameters.jsonBody"] if core_call and params.get("jsonBody") == PASS_THROUGH else []
    out += [f"{label}: tham số '{path}' là biểu thức n8n (chuỗi bắt đầu bằng '='), không được dùng"
            for path in _expressions(params, "parameters") if path not in allowed]
    if not isinstance(params, dict):
        return out + [f"{label}: 'parameters' phải là một đối tượng"]
    for key, value in params.items():
        rule = allowed_params.get(key)
        if rule is None:
            out.append(f"{label}: tham số '{key}' không được phép cho {node['type']}")
        elif isinstance(rule, dict):  # options: only the listed sub-keys
            if not isinstance(value, dict):
                out.append(f"{label}: tham số '{key}' phải là một đối tượng")
            for sub, sub_value in (value.items() if isinstance(value, dict) else []):
                if sub not in rule:
                    out.append(f"{label}: tham số '{key}.{sub}' không được phép cho {node['type']}")
                elif not rule[sub](sub_value):
                    out.append(f"{label}: tham số '{key}.{sub}' có giá trị không hợp lệ")
        elif not rule(value):
            out.append(f"{label}: tham số '{key}' có giá trị không hợp lệ")
    if node["type"] == "n8n-nodes-base.wait":
        amount, unit = params.get("amount"), params.get("unit")
        if _wait_amount(amount) and unit in _WAIT_UNIT_SECONDS and amount * _WAIT_UNIT_SECONDS[unit] > WAIT_MAX_SECONDS:
            out.append(f"{label}: thời gian chờ {amount} {unit} vượt quá 7 ngày")
        if params.get("amount") is None or params.get("unit") is None:
            out.append(f"{label}: 'amount' và 'unit' là bắt buộc")
    if node["type"] == "n8n-nodes-base.httpRequest":
        out += _core_url_errors(app_id, label, url, ops) if core_call else _url_errors(app_id, label, url, public_prefixes)
        redirect = (params.get("options") or {}).get("redirect") if isinstance(params.get("options"), dict) else None
        redirect = redirect.get("redirect") if isinstance(redirect, dict) else None
        if isinstance(redirect, dict) and redirect.get("followRedirects") in (True, "true"):
            out.append(f"{label}: 'followRedirects' không được bật (n8n sẽ đi theo chuyển hướng của app tới địa chỉ nội bộ)")
    if node["type"] == "n8n-nodes-base.webhook":
        path, prefix = params.get("path"), f"app-{app_id}/"
        if not (isinstance(path, str) and path.startswith(prefix) and _PATH_RE.fullmatch(path[len(prefix):])):
            out.append(f"{label}: 'path' phải bắt đầu bằng '{prefix}' và chỉ gồm chữ, số, _, -, /, nhận '{path}'")
    return out


def _wait_seconds(node) -> float:
    params = node.get("parameters") if isinstance(node, dict) and node.get("type") == "n8n-nodes-base.wait" else None
    if isinstance(params, dict) and _wait_amount(params.get("amount")) and params.get("unit") in _WAIT_UNIT_SECONDS:
        return params["amount"] * _WAIT_UNIT_SECONDS[params["unit"]]
    return 0


def _graph_errors(where: str, nodes, connections) -> list[str]:
    """No cycle (a loop through a wait would keep one run alive for ever) and no path whose waits add up to over 7 days."""
    by_name = {n["name"]: n for n in nodes if isinstance(n, dict) and isinstance(n.get("name"), str)}
    edges = {name: [] for name in by_name}
    for source, outputs in (connections.items() if isinstance(connections, dict) else []):
        for branch in (outputs.get("main") or [] if isinstance(outputs, dict) and isinstance(outputs.get("main"), list) else []):
            edges.setdefault(source, []).extend(t["node"] for t in (branch if isinstance(branch, list) else []) if isinstance(t, dict) and t.get("node") in by_name)
    longest, state = {}, {}  # state: 1 on the current path, 2 done

    def visit(name) -> bool:
        """True when a cycle is reachable from `name`; fills longest[name] = the most wait seconds on a path from it."""
        if state.get(name) == 2:
            return False
        if state.get(name) == 1:
            return True
        state[name] = 1
        below = 0
        for nxt in edges.get(name, []):
            if visit(nxt):
                return True
            below = max(below, longest[nxt])
        state[name] = 2
        longest[name] = _wait_seconds(by_name.get(name)) + below
        return False

    try:
        cyclic = any(visit(name) for name in list(edges))
    except RecursionError:  # a chain of hundreds of nodes is no workflow of ours
        return [f"{where}: 'connections' quá sâu"]
    if cyclic:
        return [f"{where}: 'connections' có vòng lặp; workflow không được lặp lại"]
    if longest and max(longest.values()) > WAIT_MAX_SECONDS:
        return [f"{where}: tổng thời gian chờ trên một đường đi vượt quá 7 ngày"]
    return []


def _no_constant(name):
    raise ValueError(f"giá trị {name} không hợp lệ trong JSON")


def parse(text: str):
    """json.loads that refuses NaN and Infinity: n8n's parser rejects them, and normalize would write them back."""
    return json.loads(text, parse_constant=_no_constant)


def workflow_errors(app_id: str, name: str, text: str, public_prefixes=None, ops=None) -> list[str]:
    """Why this file may not reach n8n; empty when it may. `public_prefixes` (the app's routes.public) limits the url paths;
    `ops` (this workflow's declared core operations) are the only ones a call to /workflow-core/ may name."""
    where = f"workflow '{name}'"
    if len(text.encode("utf-8")) > MAX_BYTES:
        return [f"{where}: tệp lớn hơn {MAX_BYTES // 1024} KB"]
    try:
        data = parse(text)
    except (ValueError, RecursionError) as exc:
        return [f"{where}: không phải JSON hợp lệ: {exc}"]
    if not isinstance(data, dict):
        return [f"{where}: tệp phải chứa đúng một workflow (một đối tượng JSON)"]
    out = []
    for key in ("pinData", "staticData"):
        if data.get(key):
            out.append(f"{where}: '{key}' không được có nội dung")
    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        out.append(f"{where}: 'nodes' phải là danh sách có ít nhất một node")
    if not isinstance(data.get("connections"), dict):
        out.append(f"{where}: 'connections' phải là một đối tượng")
    for n, node in enumerate(nodes if isinstance(nodes, list) else []):
        out += [f"{where}: {e}" for e in _node_errors(app_id, n, node, public_prefixes, ops)]
    if isinstance(nodes, list) and nodes and isinstance(data.get("connections"), dict):
        out += _graph_errors(where, nodes, data["connections"])
    return out


def normalize(app_id: str, name: str, data: dict) -> dict:
    """What ./dxos imports: our id and name, never active or archived, and only the keys the rules above looked at."""
    order = (data.get("settings") or {}).get("executionOrder")
    nodes = deepcopy(data["nodes"])
    for node in nodes:
        if node.get("type") == "n8n-nodes-base.httpRequest":  # n8n follows a 302 by default; a plugin must not steer it
            params = node.setdefault("parameters", {})
            params["options"] = {**(params.get("options") or {}), "redirect": {"redirect": {"followRedirects": False}}}
    return {"id": workflow_id(app_id, name), "name": f"app:{app_id}:{name}", "active": False, "isArchived": False,
            "nodes": nodes, "connections": deepcopy(data["connections"]),
            "settings": {"executionOrder": order} if isinstance(order, str) else {}}


def archived_stub(app_id: str, name: str) -> dict:
    """Same id and name, no node, archived: n8n has no delete command, so this is how a workflow goes away."""
    return {"id": workflow_id(app_id, name), "name": f"app:{app_id}:{name}", "active": False, "isArchived": True,
            "nodes": [], "connections": {}}


def read_text(app_dir: Path, rel: str) -> str:
    path = (app_dir / rel).resolve()  # resolve() first, so a symlink or ../ that leaves the app is caught
    if not path.is_relative_to(app_dir.resolve()):
        raise ManifestError(f"workflow {rel} nằm ngoài thư mục app")
    if not path.is_file():
        raise ManifestError(f"workflow {rel} không tồn tại hoặc không phải tệp thường")
    if path.stat().st_size > MAX_BYTES:
        raise ManifestError(f"workflow {rel} lớn hơn {MAX_BYTES // 1024} KB")
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise ManifestError(f"workflow {rel} không đọc được: {exc}") from exc


def public_prefixes(manifest: dict) -> list[str]:
    routes = manifest.get("routes")
    public = routes.get("public") if isinstance(routes, dict) else None
    return [p for p in public if isinstance(p, str)] if isinstance(public, list) else []


def checked(app_dir: Path, manifest: dict) -> tuple[list[str], dict[str, str]]:
    """Read and check every workflow file of a manifest that already passed validate_manifest: (errors, text by name)."""
    errors, texts, items = [], {}, manifest.get("workflows")
    for item in items if isinstance(items, list) else []:
        try:
            text = read_text(app_dir, item["file"])
        except ManifestError as exc:
            errors.append(str(exc))
            continue
        found = workflow_errors(manifest["id"], item["name"], text, public_prefixes(manifest), item.get("ops"))
        errors += [f"{item['file']}: {e}" for e in found]
        texts[item["name"]] = text
    return errors, texts


def check_files(app_dir: Path, manifest: dict) -> list[str]:
    return checked(app_dir, manifest)[0]
