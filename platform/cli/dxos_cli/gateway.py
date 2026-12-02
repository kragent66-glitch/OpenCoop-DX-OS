# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Ghép route của mini-app vào tệp gateway APISIX (spec §5, bước 3)."""
import re
import textwrap
from pathlib import Path

import yaml

from dxos_cli.appenv import ensure_gateway_secret
from dxos_cli.compose import PUBLIC_BASE_URL_ENV, env_file_ref
from dxos_cli.workflows import CORE_OPS

END = "#END\n"
# Same audience rule as &oidc_aud in platform/gateway/apisix.yaml (test_gateway checks they match).
AUD = {"anyOf": [{"enum": ["dx-os-core"]}, {"type": "array", "contains": {"enum": ["dx-os-core"]}}]}
# PyYAML cannot emit an alias, so a merge key is dumped as a string pair and turned into `<<: *oidc` textually.
_MERGE_DUMPED = re.compile(r"'<<': '\*(oidc\w*)'")
# Only the web's executor sends these, with the dxos-apps-actor token; every other request loses them at the gateway.
# The last four are the actor v2 headers (who asked for the draft), trusted by an app only next to that token.
ACTING_HEADERS = ["X-DXOS-Acting-Sub", "X-DXOS-Acting-Role", "X-DXOS-Acting-Htx", "X-DXOS-Requested-By-Sub",
                  "X-DXOS-Requested-By-Name", "X-DXOS-Requested-By-Role", "X-DXOS-Requested-At"]
# App routes match only on the internal listener web's proxy uses; 9080 is published to the host (R23).
INTERNAL_ONLY = [["server_port", "==", "9081"]]
ACTOR_CLIENT = "dxos-apps-actor"
# Every app route sets this to the app's own secret; the app refuses any request without it (appkit.require_gateway).
GATEWAY_HEADER = "X-Dxos-App-Gateway"
# The one path an app calls the core on; the gateway rewrites it to /api/internal/app-core/<id>/... (spec 4.2).
CORE_URI = "/api/internal/apps/core/*"
# Only path characters: an encoded or dotted traversal never matches, so the app id in the rewrite cannot be escaped.
CORE_REGEX = "^/api/internal/apps/core/([A-Za-z0-9_/-]+)$"
# Same value as the other internal routes of platform/gateway/apisix.yaml; APISIX fills the variable when it loads the file.
CORE_SECRET_HEADER = "${{DXOS_INTERNAL_GATEWAY_SECRET:=dev-internal-gateway-secret}}"


class GatewayError(Exception):
    pass


class _NoAliasDumper(yaml.SafeDumper):
    # Routes share dict objects; without this PyYAML emits &id001 anchors that make each route harder to read.
    def ignore_aliases(self, data):
        return True


def uses_core(manifest: dict) -> bool:
    """True when the app may call the core API: it declared services or telemetry asset types."""
    return bool(manifest.get("requires", {}).get("services")) or "asset_types" in (manifest.get("telemetry") or {})


def _core_route(app_id: str, secret: str) -> dict:
    # Matches only the app's own secret, so the app id in the rewritten path cannot be chosen by the caller.
    rewrite = {"regex_uri": [CORE_REGEX, f"/api/internal/app-core/{app_id}/$1"],
               "headers": {"set": {"X-Dxos-Gateway": CORE_SECRET_HEADER}, "remove": [GATEWAY_HEADER]}}
    return {"id": f"app-{app_id}-core-1", "uri": CORE_URI, "priority": 50, "upstream_id": "web",
            "vars": INTERNAL_ONLY + [["http_" + GATEWAY_HEADER.lower().replace("-", "_"), "==", secret]],
            "plugins": {"proxy-rewrite": rewrite,
                        "limit-count": {"count": 300, "time_window": 60, "key_type": "constant", "rejected_code": 429}}}


def workflow_ops(manifest: dict) -> list[str]:
    """The core operations the manifest's workflows declared, each once, in the order first declared."""
    items = manifest.get("workflows")
    return list(dict.fromkeys(op for w in (items if isinstance(items, list) else []) for op in w.get("ops", [])))


def _workflow_route(app_id: str, op: str, n: int) -> dict:
    # No app secret here: n8n holds none. The gateway sets the core secret and the app id is fixed in the rewrite (spec 2.5).
    return {"id": f"app-{app_id}-wfcore-{n}", "uri": f"/workflow-core/{app_id}/{op}", "methods": ["POST"], "priority": 50,
            "upstream_id": "web", "vars": INTERNAL_ONLY,
            "plugins": {"proxy-rewrite": {"regex_uri": [f"^/workflow-core/{app_id}/{op.replace('.', chr(92) + '.')}$", f"/api/internal/workflow-core/{app_id}/{op}"],
                                          "headers": {"set": {"X-Dxos-Gateway": CORE_SECRET_HEADER}, "remove": [GATEWAY_HEADER]}},
                        "limit-count": {"count": 120, "time_window": 60, "key_type": "constant", "rejected_code": 429}}}


def app_routes(manifest: dict, secret: str) -> list[dict]:
    app_id, routes = manifest["id"], manifest["routes"]
    common = {"vars": INTERNAL_ONLY, "upstream": {"nodes": {f"app-{app_id}:{manifest['runtime']['port']}": 1}}}
    regex_uri = [f"^/apps/{app_id}(/.*)?$", "$1"]
    gateway = {GATEWAY_HEADER: secret}
    rewrite = {"proxy-rewrite": {"regex_uri": regex_uri, "headers": {"set": gateway, "remove": ACTING_HEADERS}}}
    out = []
    for n, prefix in enumerate(routes.get("public", []), 1):
        out.append({"id": f"app-{app_id}-public-{n}", "uri": f"/apps/{app_id}{prefix}*", "priority": 20,
                    **common, "plugins": dict(rewrite)})
    for n, (prefix, roles) in enumerate(routes.get("protected", {}).items(), 1):
        oidc = {"<<": "*oidc", "claim_schema": {
            "required": ["aud", "realm_access"],
            "properties": {
                "aud": AUD,
                "realm_access": {"required": ["roles"],
                                 "properties": {"roles": {"type": "array", "contains": {"enum": list(roles)}}}},
            },
        }}
        # radixtree already picks the longest matching uri; priority only orders routes with the same uri.
        out.append({"id": f"app-{app_id}-protected-{n}", "uri": f"/apps/{app_id}{prefix}*",
                    "priority": 10 + len(prefix), **common, "plugins": {"openid-connect": oidc, **rewrite}})
    agent = manifest.get("agent")
    if agent:
        # Exact uris beat the protected prefixes above: only the agent reads suggestions and workers, only the actor runs actions.
        # The suggestions route keeps agent-1; the workers follow it (agent-1 when there are no suggestions).
        feeds = ([agent["suggestions"]] if agent.get("suggestions") else []) + [w["path"] for w in agent.get("workers", [])]
        for n, path in enumerate(feeds, 1):
            out.append({"id": f"app-{app_id}-agent-{n}", "uri": f"/apps/{app_id}{path}", "methods": ["GET"],
                        "priority": 100, **common,
                        "plugins": {"openid-connect": {"<<": "*oidc_agent"}, **rewrite}})
        actor = {"<<": "*oidc", "claim_schema": {
            "required": ["aud", "azp"], "properties": {"aud": AUD, "azp": {"enum": [ACTOR_CLIENT]}}}}
        for n, action in enumerate(agent["actions"], 1):
            out.append({"id": f"app-{app_id}-actor-{n}", "uri": f"/apps/{app_id}{action['path']}", "methods": ["POST"],
                        "priority": 100, **common,
                        "plugins": {"openid-connect": actor,
                                    "proxy-rewrite": {"regex_uri": regex_uri, "headers": {"set": gateway}}}})
        # One GET route per distinct check name, like an action route but read-only: the web asks before it proposes or decides.
        names = list(dict.fromkeys(n for a in agent["actions"] for n in (a.get("guardrails") or {}).get("checks", [])))
        for n, name in enumerate(names, 1):
            out.append({"id": f"app-{app_id}-check-{n}", "uri": f"/apps/{app_id}{agent['checks_path'].rstrip('/')}/{name}", "methods": ["GET"],
                        "priority": 100, **common,
                        "plugins": {"openid-connect": actor,
                                    "proxy-rewrite": {"regex_uri": regex_uri, "headers": {"set": gateway}}}})
    # Receivers (POST) and provided reads (GET) are exact internal routes for the actor only, like an action; the web sends the
    # event or the read, and X-Dxos-Htx and the event id travel in their own headers, so the acting headers are removed.
    actor = {"<<": "*oidc", "claim_schema": {
        "required": ["aud", "azp"], "properties": {"aud": AUD, "azp": {"enum": [ACTOR_CLIENT]}}}}
    for kind, method, paths in (("event", "POST", [r["path"] for r in (manifest.get("events") or {}).get("receive", [])]),
                                ("read", "GET", [r["path"] for r in (manifest.get("reads") or {}).get("provide", [])])):
        for n, path in enumerate(paths, 1):
            out.append({"id": f"app-{app_id}-{kind}-{n}", "uri": f"/apps/{app_id}{path}", "methods": [method], "priority": 100, **common,
                        "plugins": {"openid-connect": actor, **rewrite}})
    if uses_core(manifest):
        out.append(_core_route(app_id, secret))
    out += [_workflow_route(app_id, op, n) for n, op in enumerate(workflow_ops(manifest), 1)]
    return out


def render_gateway(base_text: str, fragments: dict[str, list[dict]]) -> str:
    """Nối route app vào cuối khoá routes của tệp gốc, giữ nguyên từng byte của tệp gốc (không qua PyYAML)."""
    routes = [route for app_id in sorted(fragments) for route in fragments[app_id]]
    if not routes:
        return base_text
    if not base_text.endswith("\n" + END):
        raise GatewayError("Tệp gateway gốc phải kết thúc bằng dòng #END")
    if re.findall(r"^([A-Za-z_][\w-]*):", base_text, re.M)[-1:] != ["routes"]:
        raise GatewayError("'routes:' phải là khoá cấp cao cuối cùng của tệp gateway gốc")
    dumped = yaml.dump(routes, Dumper=_NoAliasDumper, sort_keys=False, allow_unicode=True, width=1000)
    return base_text[: -len(END)] + textwrap.indent(_MERGE_DUMPED.sub(r"<<: *\1", dumped), "  ") + END


def _grant_env_file(runtime: Path, app_id: str, secret_created: bool) -> None:
    """An app installed before the gateway secret or the public address has a compose file without env_file or environment;
    add them and flag the container.

    The flag file tells `make platform-up` to recreate the container, so it reads them (a restart would not).
    """
    compose_file = runtime.parent / "apps" / f"{app_id}.compose.yml"
    patched = False
    if compose_file.exists():
        doc = yaml.safe_load(compose_file.read_text(encoding="utf-8"))
        service = doc.get("services", {}).get(f"app-{app_id}")
        if service is not None and (not service.get("env_file") or not service.get("environment")):
            if not service.get("env_file"):
                service["env_file"] = [env_file_ref(app_id)]
            service.setdefault("environment", dict(PUBLIC_BASE_URL_ENV))
            compose_file.write_text("# Generated by dxos prepare; do not edit.\n" + yaml.safe_dump(doc, sort_keys=False),
                                    encoding="utf-8")
            patched = True
    if secret_created or patched:
        (compose_file.parent / f"{app_id}.recreate").touch()


def _check_core_route(path: Path, route: dict, app_id: str) -> None:
    """The core route is rebuilt on every sync, but a fragment that names another uri or another app is refused outright."""
    regex_uri = route.get("plugins", {}).get("proxy-rewrite", {}).get("regex_uri")
    if route.get("uri") != CORE_URI or regex_uri != [CORE_REGEX, f"/api/internal/app-core/{app_id}/$1"]:
        raise GatewayError(f"{path}: route {route['id']} phải có uri '{CORE_URI}' và viết lại về '/api/internal/app-core/{app_id}/'")


def _workflow_op_of(route: dict, app_id: str) -> str | None:
    uri = str(route.get("uri", ""))
    op = uri.removeprefix(f"/workflow-core/{app_id}/")
    return op if uri != op and op in CORE_OPS else None


def _check_workflow_route(path: Path, route: dict, app_id: str) -> None:
    """Rebuilt on every sync like the core route; a fragment naming another uri, op or app is refused outright."""
    op = _workflow_op_of(route, app_id)
    expected = _workflow_route(app_id, op, 0)["plugins"]["proxy-rewrite"]["regex_uri"] if op else None
    if expected is None or route.get("plugins", {}).get("proxy-rewrite", {}).get("regex_uri") != expected:
        raise GatewayError(f"{path}: route {route['id']} phải có uri '/workflow-core/{app_id}/<thao tác cố định>' và viết lại về "
                           f"'/api/internal/workflow-core/{app_id}/<thao tác>'")


def sync_gateway(repo_root: Path) -> None:
    base_text = (repo_root / "platform" / "gateway" / "apisix.yaml").read_text(encoding="utf-8")
    runtime = repo_root / "docker" / "runtime" / "gateway"
    fragments = {}
    for path in sorted((runtime / "apps").glob("*.yaml")):
        routes = yaml.safe_load(path.read_text(encoding="utf-8"))
        if not isinstance(routes, list):
            raise GatewayError(f"{path} phải là danh sách route")
        app_id = path.stem
        # A fragment may only route its own app's paths; it must never shadow a core route or another app.
        for route in routes:
            if isinstance(route, dict) and route.get("id") == f"app-{app_id}-core-1":
                _check_core_route(path, route, app_id)
                continue
            if isinstance(route, dict) and re.fullmatch(rf"app-{re.escape(app_id)}-wfcore-\d+", str(route.get("id", ""))):
                _check_workflow_route(path, route, app_id)
                continue
            if not (isinstance(route, dict)
                    and re.fullmatch(rf"app-{re.escape(app_id)}-(public|protected|agent|actor|check|event|read)-\d+", str(route.get("id", "")))
                    and str(route.get("uri", "")).startswith(f"/apps/{app_id}/")):
                raise GatewayError(f"{path}: route {route.get('id') if isinstance(route, dict) else route!r} "
                                   f"phải có id 'app-{app_id}-<public|protected|agent|actor|check|event|read>-<n>' và uri dưới '/apps/{app_id}/'")
            if route.get("vars") != INTERNAL_ONLY:
                raise GatewayError(f"{path}: route {route['id']} phải có đúng vars {INTERNAL_ONLY}, "
                                   "để app chỉ nhận request qua cổng nội bộ 9081 của gateway")
        # Only a fragment that passed the checks above may create files.
        secret, created = ensure_gateway_secret(runtime.parent / "apps" / f"{app_id}.env")
        _grant_env_file(runtime, app_id, created)
        for n, route in enumerate(routes):
            if route["id"].endswith("-core-1"):
                routes[n] = _core_route(app_id, secret)  # rebuilt whole: id, uri and the app id in the rewrite are the CLI's
                continue
            if "-wfcore-" in route["id"]:
                routes[n] = _workflow_route(app_id, _workflow_op_of(route, app_id), int(route["id"].rsplit("-", 1)[1]))
                continue
            rewrite = route.setdefault("plugins", {}).setdefault("proxy-rewrite", {})
            headers = rewrite.setdefault("headers", {})
            headers.setdefault("set", {})[GATEWAY_HEADER] = secret  # a fragment older than the secret gets it too
            if not re.fullmatch(rf"app-{re.escape(app_id)}-(actor|check)-\d+", route["id"]):  # a fragment written before the acting headers existed gets them removed too
                removed = headers.setdefault("remove", [])
                removed += [h for h in ACTING_HEADERS if h not in removed]
        fragments[app_id] = routes
    text = render_gateway(base_text, fragments)
    target = runtime / "apisix.yaml"
    runtime.mkdir(parents=True, exist_ok=True)
    # Write in place, never rename: APISIX keeps the inode of its bind-mounted file and would miss a new one.
    # Truncate first so a torn write never ends in the old #END (APISIX ignores a file without it).
    with open(target, "r+" if target.exists() else "w", encoding="utf-8") as fh:
        fh.truncate(0)
        fh.write(text)
