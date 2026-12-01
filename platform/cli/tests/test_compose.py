# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from pathlib import Path

import pytest

from dxos_cli.compose import render_app_compose
from dxos_cli.manifest import load_manifest

FIXTURES = Path(__file__).parent / "fixtures"
IMAGE = "ghcr.io/opentea/tea-tour@sha256:" + "a" * 64


@pytest.fixture
def manifest():
    return load_manifest(FIXTURES / "valid")


def service(manifest, app_dir="miniapps/tea-tour"):
    return render_app_compose(manifest, Path(app_dir))["services"]["app-tea-tour"]


def test_compose_has_every_hardening_option(manifest):
    svc = service(manifest)
    assert svc["read_only"] is True
    assert svc["tmpfs"] == ["/tmp:mode=1777"]  # kept writable for the non-root user after a restart
    assert svc["cap_drop"] == ["ALL"]
    assert svc["security_opt"] == ["no-new-privileges:true"]
    assert svc["mem_limit"] == "256m"
    assert svc["cpus"] == 0.5
    assert svc["user"] == "10001:10001"
    test = svc["healthcheck"]["test"]
    assert test[:3] == ["CMD", "python", "-c"]
    assert "http://127.0.0.1:8080/healthz" in test[3]


def test_compose_has_no_ports_and_only_apps_network(manifest):
    doc = render_app_compose(manifest, Path("miniapps/tea-tour"))
    # An override file: the network is the main file's dxos-apps-net key, never redeclared here.
    assert list(doc) == ["services"]
    assert list(doc["services"]) == ["app-tea-tour"]
    svc = doc["services"]["app-tea-tour"]
    assert "ports" not in svc
    assert svc["networks"] == ["dxos-apps-net"]


def test_compose_paths_resolve_from_docker_dir(manifest, monkeypatch):
    # compose resolves relative paths against docker/, the directory of the first -f file.
    monkeypatch.delenv("DXOS_RUNTIME_SUBDIR", raising=False)
    svc = service(manifest)
    assert svc["build"] == {"context": "../miniapps/tea-tour"}
    assert svc["env_file"] == ["runtime/docker/apps/tea-tour.env"]  # compose's default project for docker/
    manifest["runtime"]["build"] = "app/"
    assert service(manifest)["build"] == {"context": "../miniapps/tea-tour/app"}


def test_env_file_lives_in_the_compose_project_runtime_dir(manifest, monkeypatch):
    # Each compose project keeps its own docker/runtime/<project>/, so a clean round never touches the owner's apps.
    monkeypatch.setenv("DXOS_RUNTIME_SUBDIR", "dxos-clean")
    assert service(manifest)["env_file"] == ["runtime/dxos-clean/apps/tea-tour.env"]


def test_compose_uses_image_and_still_passes_the_env_file_without_database(manifest):
    del manifest["runtime"]["build"], manifest["database"]
    manifest["runtime"]["image"] = IMAGE
    svc = service(manifest)
    assert svc["image"] == IMAGE
    assert "build" not in svc
    assert svc["env_file"] == ["runtime/docker/apps/tea-tour.env"]  # the gateway secret lives there


def generated(manifest, app_dir="docker/runtime/generated/gen-tea-log/0.1.0"):
    manifest = {**manifest, "id": "gen-tea-log", "generated": True}
    return render_app_compose(manifest, Path(app_dir))


def test_generated_app_gets_a_private_network_shared_only_with_apisix_and_postgres(manifest):
    # Test 27: no dxos-apps-net, so app-tea-shop is unreachable; the same file adds the network to apisix and postgres.
    doc = generated(manifest)
    assert doc["services"]["app-gen-tea-log"]["networks"] == ["dxos-gen-gen-tea-log"]
    assert doc["networks"] == {"dxos-gen-gen-tea-log": {"internal": True}}
    assert doc["services"]["apisix"] == {"networks": ["dxos-gen-gen-tea-log"]}
    assert doc["services"]["postgres"] == {"networks": ["dxos-gen-gen-tea-log"]}


def test_generated_build_context_names_the_project_runtime_folder_on_the_host(manifest, monkeypatch):
    monkeypatch.setenv("DXOS_RUNTIME_SUBDIR", "dxos-clean")
    svc = generated(manifest)["services"]["app-gen-tea-log"]
    assert svc["build"] == {"context": "../docker/runtime/dxos-clean/generated/gen-tea-log/0.1.0"}
    assert svc["env_file"] == ["runtime/dxos-clean/apps/gen-tea-log.env"]


def test_a_store_app_keeps_the_shared_network_and_declares_no_network(manifest):
    doc = render_app_compose(manifest, Path("miniapps/tea-tour"))
    assert "networks" not in doc and set(doc["services"]) == {"app-tea-tour"}


def test_a_manifest_healthcheck_replaces_the_python_probe(manifest):
    command = ["CMD", "node", "-e", "process.exit(0)"]
    manifest["runtime"]["healthcheck"] = command
    health = service(manifest)["healthcheck"]
    assert health["test"] == command
    assert health["interval"] == "10s" and health["retries"] == 5  # only the command changes


def test_every_app_gets_the_public_address_of_the_web_with_a_local_default(manifest):
    # Compose interpolates it from the web's own AUTH_URL; nothing secret is copied into the file.
    assert service(manifest)["environment"] == {"DXOS_PUBLIC_BASE_URL": "${AUTH_URL:-http://localhost:3000}"}
    assert generated(manifest)["services"]["app-gen-tea-log"]["environment"] == {"DXOS_PUBLIC_BASE_URL": "${AUTH_URL:-http://localhost:3000}"}
