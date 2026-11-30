# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import os
import subprocess
from pathlib import Path

import pytest

DXOS = Path(__file__).resolve().parents[3] / "dxos"


def run_progress(tmp_path, job):
    """Source the real progress() with a stub cli that logs its arguments and fails."""
    body = subprocess.run(["sed", "-n", "/^progress()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\ncli() {{ echo \"$@\" >>{tmp_path}/calls; return 1; }}\n{body}\n"
               f"DXOS_JOB='{job}'\nprogress build\necho still-running\n")
    return subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)


def test_progress_failure_does_not_stop_install(tmp_path):
    run = run_progress(tmp_path, "job-1")
    assert run.returncode == 0 and "still-running" in run.stdout
    assert (tmp_path / "calls").read_text() == "worker-progress job-1 build\n"


def test_progress_without_job_calls_nothing(tmp_path):
    assert run_progress(tmp_path, "").returncode == 0
    assert not (tmp_path / "calls").exists()


def test_install_and_worker_report_their_phases():
    text = DXOS.read_text()
    for phase in ("prepare", "build", "register"):
        assert f"progress {phase}" in text
    assert 'DXOS_JOB="$job"' in text


def run_guard(container, source, runtime="docker/runtime/docker", docker_rc=0):
    """Source the real gateway_guard() with stub compose and docker functions."""
    body = subprocess.run(["sed", "-n", "/^gateway_guard()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nRUNTIME='{runtime}'\ncompose() {{ echo '{container}'; }}\n"
               f"docker() {{ echo '{source}'; return {docker_rc}; }}\n{body}\n"
               "gateway_guard\necho still-running\n")
    return subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)


def test_guard_passes_without_a_gateway_container():
    run = run_guard("", "/x/platform/gateway/apisix.yaml")
    assert run.returncode == 0 and run.stderr == ""


def test_guard_passes_on_the_runtime_route_file():
    run = run_guard("abc123", "/x/docker/runtime/docker/gateway/apisix.yaml")
    assert run.returncode == 0 and "still-running" in run.stdout


def test_guard_refuses_the_base_route_file():
    run = run_guard("abc123", "/x/platform/gateway/apisix.yaml")
    assert run.returncode == 1 and "still-running" not in run.stdout
    assert "make gateway-up" in run.stderr and "docker/runtime/docker/gateway/apisix.yaml" in run.stderr


def test_guard_never_blocks_on_its_own_failure():
    assert run_guard("abc123", "", docker_rc=1).returncode == 0
    assert run_guard("abc123", "").returncode == 0


def test_install_and_worker_call_the_guard():
    text = DXOS.read_text()
    for name in ("install", "worker"):
        body = subprocess.run(["sed", "-n", f"/^{name}()/,/^}}/p", str(DXOS)], capture_output=True, text=True).stdout
        assert "gateway_guard" in body


def test_upgrade_runs_the_guard_then_the_three_steps_in_order(tmp_path):
    body = subprocess.run(["sed", "-n", "/^upgrade()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nlog() {{ echo \"$@\" >>{tmp_path}/calls; }}\n"
               "gateway_guard() { log guard; }\n"
               "cli() { log \"cli $*\"; case \"$1\" in manifest-id) echo tea-tour;; list) printf 'tea-tour\\t0.1.0\\tx\\n';; esac; }\n"
               "app() { log \"app $*\"; }\n"
               "n8n_apply() { log \"n8n_apply $*\"; }\n"
               f"{body}\nupgrade /repo/miniapps/tea-tour\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    calls = (tmp_path / "calls").read_text().splitlines()
    assert calls == ["guard", "cli manifest-id /repo/miniapps/tea-tour", "cli list",
                     "cli upgrade-prepare /repo/miniapps/tea-tour", "app tea-tour up -d --build --wait app-tea-tour",
                     "n8n_apply tea-tour", "cli upgrade-commit tea-tour", "cli list"]
    assert run.stdout.strip() == "Đã nâng cấp tea-tour lên 0.1.0"  # the stub's list reports 0.1.0 both times


def test_upgrade_failure_keeps_the_old_version_and_says_so(tmp_path):
    body = subprocess.run(["sed", "-n", "/^upgrade()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = ("gateway_guard() { :; }\n"
               "cli() { case \"$1\" in manifest-id) echo tea-tour;; list) printf 'tea-tour\\t0.1.0\\tx\\n';; esac; }\n"
               "app() { return 1; }\n"
               f"{body}\nupgrade /repo/miniapps/tea-tour\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 1
    assert "Nâng cấp tea-tour hỏng; bản đang đăng ký vẫn là 0.1.0" in run.stderr


def test_usage_lists_upgrade():
    assert "upgrade <dir>" in DXOS.read_text()


def test_agent_enable_refuses_an_unknown_cooperative_before_keycloak(tmp_path):
    """Source the real agent_enable() with stubs: no cooperative row means no Keycloak call."""
    body = subprocess.run(["sed", "-n", "/^agent_enable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nRUNTIME='docker/runtime/docker'\nHTX_RE='^[A-Z0-9_-]{{1,20}}$'\n"
               f"compose() {{ echo \"$@\" >>{tmp_path}/calls; }}\n"
               f"kc_exec() {{ echo keycloak >>{tmp_path}/calls; echo secret; }}\n"
               f"{body}\nagent_enable TC\necho still-running\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 1 and "still-running" not in run.stdout
    assert "htx_profiles" in run.stderr
    calls = (tmp_path / "calls").read_text()
    assert "psql" in calls and "keycloak" not in calls


def test_agent_credentials_reach_the_helper_on_stdin_only(tmp_path):
    """The secret must never appear in the helper's argv, so `ps` cannot show it."""
    body = subprocess.run(["sed", "-n", "/^agent_env_write()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    stub = f"compose() {{ echo \"$@\" >{tmp_path}/args; cat >{tmp_path}/stdin; }}"
    snippet = (f"set -e\n{stub}\n{body}\n"
               "printf 'DXOS_AGENT_CLIENT_SECRET=s3cret\\n' | agent_env_write TC.env\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    args = (tmp_path / "args").read_text()
    assert "s3cret" not in args and "TC.env" in args
    assert (tmp_path / "stdin").read_text() == "DXOS_AGENT_CLIENT_SECRET=s3cret\n"


def test_telegram_credentials_reach_the_helper_on_stdin_only(tmp_path):
    """The relay and roles secrets must never appear in the helper's argv."""
    body = subprocess.run(["sed", "-n", "/^telegram_env_write()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    stub = f"compose() {{ echo \"$@\" >{tmp_path}/args; cat >{tmp_path}/stdin; }}"
    snippet = (f"set -e\n{stub}\n{body}\n"
               "printf 'DXOS_TELEGRAM_CLIENT_SECRET=s3cret\\n' | telegram_env_write /run/dxos-telegram telegram.env\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    args = (tmp_path / "args").read_text()
    assert "s3cret" not in args and "telegram.env" in args and "dxos-telegram-env" in args
    assert (tmp_path / "stdin").read_text() == "DXOS_TELEGRAM_CLIENT_SECRET=s3cret\n"


def test_telegram_disable_removes_its_credentials_and_clients(tmp_path):
    body = subprocess.run(["sed", "-n", "/^telegram_disable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nkc_exec() {{ echo kc >>{tmp_path}/calls; }}\n"
               f"telegram_env_remove() {{ echo \"rm $1/$2\" >>{tmp_path}/calls; }}\n"
               f"roles_env_update() {{ echo \"drop $*\" >>{tmp_path}/calls; }}\n"
               "telegram_restart() { echo restart >>" f"{tmp_path}/calls; }}\n"
               f"{body}\ntelegram_disable\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert (tmp_path / "calls").read_text().splitlines() == [
        "kc", "rm /run/dxos-telegram/telegram.env",
        "drop DXOS_ROLES_CLIENT_ID DXOS_ROLES_CLIENT_SECRET DXOS_TELEGRAM_WEBAPP_KEY DXOS_WEB_SERVICE_SECRET", "restart",
    ]


def test_telegram_enable_and_disable_handle_the_web_service_client():
    enable = subprocess.run(["sed", "-n", "/^telegram_enable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert 'ensure_client dxos-web-service "$WS_SCOPES"' in enable and "--rolename web-service" in enable
    assert "service-account-dxos-web-service" in enable
    assert "echo" not in enable.split("DXOS_WEB_SERVICE_SECRET")[1].split("\n")[0]  # the secret is piped to the helper, never echoed
    disable = subprocess.run(["sed", "-n", "/^telegram_disable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "dxos-telegram dxos-web-roles dxos-web-service" in disable


def test_telegram_is_in_usage_and_takes_one_action():
    text = DXOS.read_text()
    assert "telegram <enable|disable>" in text
    assert "telegram)" in text and "[ $# -eq 1 ] || usage" in text


def run_roles_env_update(tmp_path, existing, keys, new):
    """Source the real roles_env_update() with stubs for the helper container; returns (written file or None, removed?)."""
    body = subprocess.run(["sed", "-n", "/^roles_env_update()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    (tmp_path / "existing").write_text(existing)
    snippet = (f"set -euo pipefail\nroles_env_read() {{ cat {tmp_path}/existing; }}\n"
               f"telegram_env_write() {{ echo \"$1 $2\" >{tmp_path}/target; cat >{tmp_path}/written; }}\n"
               f"telegram_env_remove() {{ echo \"$1 $2\" >{tmp_path}/removed; }}\n{body}\n"
               f"printf '%s' '{new}' | roles_env_update {keys}\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    written = (tmp_path / "written").read_text() if (tmp_path / "written").exists() else None
    return written, (tmp_path / "removed").exists()


def test_roles_env_update_replaces_its_keys_and_keeps_the_others(tmp_path):
    existing = "DXOS_ROLES_CLIENT_ID=dxos-web-roles\nDXOS_ROLES_CLIENT_SECRET=old\nDXOS_APPS_ACTOR_SECRET=keep\n"
    written, removed = run_roles_env_update(
        tmp_path, existing, "DXOS_ROLES_CLIENT_ID DXOS_ROLES_CLIENT_SECRET",
        "DXOS_ROLES_CLIENT_ID=dxos-web-roles\nDXOS_ROLES_CLIENT_SECRET=new\n")
    assert sorted(written.splitlines()) == [
        "DXOS_APPS_ACTOR_SECRET=keep", "DXOS_ROLES_CLIENT_ID=dxos-web-roles", "DXOS_ROLES_CLIENT_SECRET=new"]
    assert not removed
    assert (tmp_path / "target").read_text() == "/run/dxos-web roles.env\n"


def test_roles_env_update_on_a_missing_file_writes_only_the_new_lines(tmp_path):
    written, _ = run_roles_env_update(tmp_path, "", "DXOS_APPS_ACTOR_SECRET", "DXOS_APPS_ACTOR_SECRET=s3\n")
    assert written == "DXOS_APPS_ACTOR_SECRET=s3\n"


def test_roles_env_update_with_nothing_left_removes_the_file(tmp_path):
    written, removed = run_roles_env_update(
        tmp_path, "DXOS_ROLES_CLIENT_ID=x\nDXOS_ROLES_CLIENT_SECRET=y\n", "DXOS_ROLES_CLIENT_ID DXOS_ROLES_CLIENT_SECRET", "")
    assert written is None and removed


def test_apps_actor_enable_is_wired_and_never_prints_the_secret():
    text = DXOS.read_text()
    assert "apps actor <enable>" in text or "apps actor enable" in text
    body = subprocess.run(["sed", "-n", "/^apps_actor_enable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "dxos-apps-actor" in body and "roles_env_update DXOS_APPS_ACTOR_SECRET" in body
    assert body.count("$secret") == 2  # the emptiness check and the one pipe into the helper; never an echo
    assert "echo" not in body.split("printf 'DXOS_APPS_ACTOR_SECRET")[1].split("\n")[0]


def run_function(name, snippet_after, tmp_path):
    body = subprocess.run(["sed", "-n", f"/^{name}()/,/^}}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert body, name
    script = (f"set -e\nPROJECT=proj\ncompose() {{ echo \"cid-${{@: -1}}\"; }}\n"
              f"docker() {{ echo \"docker $*\" >>{tmp_path}/calls; }}\n{body}\n{snippet_after}\n")
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True)


def test_gen_network_connect_joins_apisix_and_postgres_under_their_service_names(tmp_path):
    """A plain `docker network connect` gives only the container name on the new network; the app's database URL says
    `postgres`, so without the alias the app cannot resolve its database (the generated app answered 500 in CI)."""
    run = run_function("gen_network_connect", "gen_network_connect gen-tea-log", tmp_path)
    assert run.returncode == 0, run.stderr
    assert (tmp_path / "calls").read_text().splitlines() == [
        "docker network connect --alias apisix proj_dxos-gen-gen-tea-log cid-apisix",
        "docker network connect --alias postgres proj_dxos-gen-gen-tea-log cid-postgres"]


def test_gen_network_connect_ignores_a_store_app(tmp_path):
    assert run_function("gen_network_connect", "gen_network_connect tea-shop", tmp_path).returncode == 0
    assert not (tmp_path / "calls").exists()


def test_gen_network_drop_disconnects_then_removes_the_network(tmp_path):
    assert run_function("gen_network_drop", "gen_network_drop gen-tea-log", tmp_path).returncode == 0
    assert (tmp_path / "calls").read_text().splitlines() == [
        "docker network disconnect proj_dxos-gen-gen-tea-log cid-apisix", "docker network disconnect proj_dxos-gen-gen-tea-log cid-postgres",
        "docker network rm proj_dxos-gen-gen-tea-log"]


def test_worker_installs_a_generated_app_from_its_runtime_export():
    text = DXOS.read_text()
    assert "read -r job action app htx installed version" in text
    assert '/repo/docker/runtime/generated/$app/$version' in text
    assert text.count("gen_network_connect") >= 4  # defined, install, upgrade, worker start


def _staff_snippet(tmp_path, function, htx_row="1", secret="s3cret"):
    body = subprocess.run(["sed", "-n", f"/^{function}()/,/^}}/p", str(DXOS)], capture_output=True, text=True).stdout
    return (f"set -e\nHTX_RE='^[A-Z0-9_-]{{1,20}}$'\n"
            f"compose() {{ echo \"compose $*\" >>{tmp_path}/calls; cat >/dev/null; echo '{htx_row}'; }}\n"
            f"kc_exec() {{ echo \"keycloak ${{@: -1}}\" >>{tmp_path}/calls; echo '{secret}'; }}\n"
            f"{body}\n")


def test_staff_enable_refuses_an_unknown_cooperative_before_keycloak(tmp_path):
    snippet = _staff_snippet(tmp_path, "staff_enable", htx_row="") + "staff_enable TC\necho still-running\n"
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 1 and "still-running" not in run.stdout
    assert "htx_profiles" in run.stderr
    assert "keycloak" not in (tmp_path / "calls").read_text()


def test_staff_enable_prints_the_client_id_and_the_secret_once_and_keeps_the_secret_out_of_argv(tmp_path):
    snippet = _staff_snippet(tmp_path, "staff_enable") + "staff_enable TC\n"
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert run.stdout.count("dxos-staff-tc") == 1 and run.stdout.count("s3cret") == 1
    assert "/realms/agrimarket/protocol/openid-connect/token" in run.stdout and ":9080" in run.stdout and ":8080" in run.stdout
    assert "s3cret" not in run.stderr and "s3cret" not in (tmp_path / "calls").read_text()
    assert "dxos-staff-tc" in (tmp_path / "calls").read_text()


def test_staff_enable_script_grants_only_the_staff_sync_role():
    body = subprocess.run(["sed", "-n", "/^staff_enable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "--rolename staff-sync" in body and "--rolename agent" not in body
    assert "attributes.htx_code" in body and "serviceAccountsEnabled=true" in body


def test_staff_disable_deletes_the_client_and_nothing_else(tmp_path):
    snippet = _staff_snippet(tmp_path, "staff_disable") + "staff_disable TC\n"
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    calls = (tmp_path / "calls").read_text().splitlines()
    assert len(calls) == 1 and calls[0].startswith("keycloak") and calls[0].endswith("dxos-staff-tc")
    body = subprocess.run(["sed", "-n", "/^staff_disable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "clients/$CID" in body and "delete" in body


def test_staff_rejects_an_invalid_cooperative_code(tmp_path):
    for function in ("staff_enable", "staff_disable"):
        snippet = _staff_snippet(tmp_path, function) + f"{function} 'tc x'\n"
        run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
        assert run.returncode == 1 and "không hợp lệ" in run.stderr


def test_staff_is_in_usage_and_takes_an_action_and_a_cooperative():
    text = DXOS.read_text()
    assert "staff <enable|disable> <HTX>" in text
    assert "staff)" in text


def test_zalo_credentials_reach_the_helper_on_stdin_only(tmp_path):
    body = subprocess.run(["sed", "-n", "/^zalo_env_write()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    stub = f"compose() {{ echo \"$@\" >{tmp_path}/args; cat >{tmp_path}/stdin; }}"
    snippet = (f"set -e\n{stub}\n{body}\n"
               "printf 'DXOS_ZALO_CLIENT_SECRET=s3cret\\n' | zalo_env_write /run/dxos-zalo zalo.env\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    args = (tmp_path / "args").read_text()
    assert "s3cret" not in args and "zalo.env" in args and "dxos-zalo-env" in args
    assert (tmp_path / "stdin").read_text() == "DXOS_ZALO_CLIENT_SECRET=s3cret\n"


def test_zalo_disable_removes_its_credentials_and_client(tmp_path):
    body = subprocess.run(["sed", "-n", "/^zalo_disable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nkc_exec() {{ echo kc >>{tmp_path}/calls; }}\n"
               f"zalo_env_remove() {{ echo \"rm $1/$2\" >>{tmp_path}/calls; }}\n"
               "zalo_restart() { echo restart >>" f"{tmp_path}/calls; }}\n"
               f"{body}\nzalo_disable\n")
    run = subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert (tmp_path / "calls").read_text().splitlines() == ["kc", "rm /run/dxos-zalo/zalo.env", "restart"]


def test_zalo_enable_makes_the_client_with_its_role_and_pipes_the_secret():
    enable = subprocess.run(["sed", "-n", "/^zalo_enable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "clientId=dxos-zalo" in enable and "service-account-dxos-zalo" in enable and "--rolename zalo" in enable
    assert "| zalo_env_write /run/dxos-zalo zalo.env" in enable
    assert "echo \"$secret\"" not in enable  # the secret is piped to the helper, never echoed
    disable = subprocess.run(["sed", "-n", "/^zalo_disable()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    assert "clientId=dxos-zalo" in disable


def test_zalo_is_in_usage_and_takes_one_action():
    text = DXOS.read_text()
    assert "zalo <enable|disable>" in text and "  zalo)\n    [ $# -eq 1 ] || usage" in text


def run_seed(*args, env=None):
    import os
    return subprocess.run([str(DXOS), "para", "seed", *args], capture_output=True, text=True, env={**os.environ, **(env or {})})


def test_para_seed_dry_run_lists_every_template_file_without_a_session():
    run = run_seed("TC", "--dry-run", env={"DXOS_WEB_COOKIE": ""})
    assert run.returncode == 0, run.stderr
    lines = run.stdout.splitlines()
    assert "sẽ chép para/TC/Resources/tea-pests-and-diseases/officer-pesticide-reference.md" in lines
    assert "sẽ chép para/TC/Areas/cooperative-law-and-governance/management-handbook/01-charter.md" in lines
    assert lines[-1].startswith("Kế hoạch: ") and len(lines) > 60


def test_para_seed_refuses_a_bad_code_and_a_missing_cookie():
    assert run_seed("tc", "--dry-run").returncode == 1
    run = run_seed("TC", env={"DXOS_WEB_COOKIE": ""})
    assert run.returncode == 1 and "DXOS_WEB_COOKIE" in run.stderr
    assert run_seed("TC", "--bogus").returncode == 2


def test_para_seed_uploads_only_missing_files_and_never_overwrites():
    import json, threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    puts, posts = [], []

    class Api(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, payload):
            body = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            # the officer reference is already stored, nothing else is
            names = [{"name": "officer-pesticide-reference.md"}] if "tea-pests-and-diseases" in self.path else []
            self.reply({"data": {"documents": names, "count": len(names)}})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            posts.append(body)
            self.reply({"data": {"uploadUrl": f"http://127.0.0.1:{self.server.server_port}/put/{body['fileName']}", "key": body["pathPrefix"] + body["fileName"]}})

        def do_PUT(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            puts.append(self.path)
            self.reply({})

    server = HTTPServer(("127.0.0.1", 0), Api)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        run = run_seed("TC", env={"DXOS_WEB_COOKIE": "session=x", "DXOS_WEB_URL": f"http://127.0.0.1:{server.server_port}"})
    finally:
        server.shutdown()
        server.server_close()
    assert run.returncode == 0, run.stderr
    assert not any(p["fileName"] == "officer-pesticide-reference.md" for p in posts)
    assert len(posts) == len(puts) > 60 and "bỏ qua 1 tệp đã có" in run.stdout


def run_demo_accounts(tmp_path, *args):
    """Source the real demo_accounts() with a kc_exec stub that records its argv and stdin; no Keycloak is reached."""
    body = subprocess.run(["sed", "-n", "/^DEMO_USERS=/p;/^demo_spec()/,/^}/p;/^demo_accounts()/,/^}/p", str(DXOS)], capture_output=True, text=True).stdout
    snippet = (f"set -e\nusage() {{ echo usage >&2; exit 2; }}\n"
               f"kc_exec() {{ shift; printf '%s|' \"$@\" >>{tmp_path}/calls; echo >>{tmp_path}/calls; cat >>{tmp_path}/stdin; }}\n"
               f"{body}\ndemo_accounts {' '.join(args)}\necho finished\n")
    return subprocess.run(["bash", "-c", snippet], capture_output=True, text=True)


def test_demo_accounts_refuses_any_other_username_before_keycloak(tmp_path):
    run = run_demo_accounts(tmp_path, "manager_tc", "anh_review")
    assert run.returncode == 1 and "finished" not in run.stdout
    assert "anh_review" in run.stderr
    assert not (tmp_path / "calls").exists()  # even the valid name before it was not touched


def test_demo_accounts_refuses_unknown_options(tmp_path):
    run = run_demo_accounts(tmp_path, "--delete")
    assert run.returncode == 2 and not (tmp_path / "calls").exists()


def test_demo_accounts_defaults_to_the_five_demo_users_and_keeps_the_password_out_of_argv(tmp_path):
    run = run_demo_accounts(tmp_path, "--reset-otp", "--password", "s3cret-pw")
    assert run.returncode == 0, run.stderr
    calls = (tmp_path / "calls").read_text().splitlines()
    fields = [c.split("|") for c in calls]  # username, role, htx_code, fixed id, first name, last name, reset flag
    assert [f[0] for f in fields] == ["platform_admin", "manager_tc", "accountant_tc", "officer_tc", "farmer_tc"]
    assert [f[1] for f in fields] == ["platform_admin", "manager", "accountant", "officer", "farmer"]
    assert [f[2] for f in fields] == ["", "TC", "TC", "TC", "TC"]
    assert all(f[6] == "1" for f in fields)  # --reset-otp reaches the script
    assert "s3cret-pw" not in "".join(calls)
    assert (tmp_path / "stdin").read_text() == "s3cret-pw\n" * 5


def test_demo_accounts_accepts_the_shrimp_names_but_leaves_them_out_of_the_default_list(tmp_path):
    run = run_demo_accounts(tmp_path, "manager_st")
    assert run.returncode == 0, run.stderr
    call = (tmp_path / "calls").read_text().strip().split("|")
    assert call[:6] == ["manager_st", "manager", "ST", "", "Quản lý", "HTX Sóc Trăng"]
    (tmp_path / "default").mkdir()
    assert run_demo_accounts(tmp_path / "default").returncode == 0
    names = [line.split("|")[0] for line in (tmp_path / "default" / "calls").read_text().splitlines()]
    assert names == ["platform_admin", "manager_tc", "accountant_tc", "officer_tc", "farmer_tc"]


def run_web_auth_url(tmp_path, fake_docker):
    """The real web_auth_url() of ./dxos with a fake `docker` first on PATH."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "docker").write_text(fake_docker)
    (bin_dir / "docker").chmod(0o755)
    snippet = f"{shell_function('web_auth_url')}\nweb_auth_url\n"
    return subprocess.run(["bash", "-c", snippet], capture_output=True, text=True, env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"})


FAKE_DOCKER = """#!/bin/sh
case "$*" in
  *"ps -aq web"*) echo WEBID ;;
  *inspect*) printf 'PATH=/bin\\nAUTH_URL=https://opentea.example.com\\nOTHER=1\\n' ;;
esac
"""


def test_app_containers_are_created_with_the_web_containers_auth_url(tmp_path):
    run = run_web_auth_url(tmp_path, FAKE_DOCKER)
    assert run.stdout.strip() == "https://opentea.example.com" and run.returncode == 0
    assert 'AUTH_URL="${AUTH_URL:-$(web_auth_url)}" compose -f "$RUNTIME/apps/$id.compose.yml"' in DXOS.read_text()  # app() uses it
    assert "--env-file" not in DXOS.read_text()  # no env file is read or passed (nothing else compose resolves changes)


def test_web_auth_url_also_finds_a_stopped_web_container():
    # `make web-stop` stops the web before a migration; `ps -q` lists running containers only, so an app recreated then would get the default address.
    assert "ps -aq web" in DXOS.read_text() and "ps -q web" not in DXOS.read_text()
    makefile = (DXOS.parent / "Makefile").read_text(encoding="utf-8")
    assert "$(COMPOSE) ps -aq web" in makefile and "$(COMPOSE) ps -q web" not in makefile


def test_web_auth_url_is_empty_when_the_web_is_not_running(tmp_path):
    run = run_web_auth_url(tmp_path, "#!/bin/sh\nexit 0\n")
    assert run.returncode == 0 and run.stdout.strip() == ""


def test_demo_accounts_without_password_sends_an_empty_line_and_without_reset_leaves_otp(tmp_path):
    run = run_demo_accounts(tmp_path, "farmer_tc")
    assert run.returncode == 0, run.stderr
    call = (tmp_path / "calls").read_text().strip().split("|")
    assert call[6] == "0" and (tmp_path / "stdin").read_text() == "\n"
    assert call[3] == "6f2c9a10-1b3d-4e5f-8a01-0000000000a1"


def test_demo_accounts_is_wired_into_usage_and_the_dispatcher():
    text = DXOS.read_text()
    assert "demo accounts" in text and "demo_accounts \"$@\"" in text


# --- n8n workflows (spec 4.5): ./dxos feeds the files `cli prepare` staged to the n8n CLI -----------------------------

FUNCTIONS = ("compose", "app", "app_containers", "remove_container", "undo_install", "n8n_cli", "n8n_import", "n8n_apply",
             "n8n_archive", "n8n_rollback", "check_htx_list", "install", "upgrade", "remove")


def shell_function(name):
    """The real function from ./dxos, one line or several."""
    lines = DXOS.read_text().splitlines()
    start = next(n for n, line in enumerate(lines) if line.startswith(f"{name}()"))
    end = start if lines[start].rstrip().endswith("}") and lines[start].count("{") == lines[start].count("}") else \
        next(n for n in range(start + 1, len(lines)) if lines[n] == "}")
    return "\n".join(lines[start:end + 1])


PING = '{"id": "app-workflow-app-ping", "name": "app:workflow-app:ping", "active": false, "isArchived": false, "nodes": [], "connections": {}}'


class N8nShell:
    """Runs real functions of ./dxos against a fake `docker` that records every call; `cli` is a stub that does what
    the Python side does to the staging directory (prepare stages, abort and workflows-archive turn files into stubs)."""

    def __init__(self, tmp_path, n8n="running", fail=None, staged=("ping",), imported=False, fail_cli=(), previous=(), added=(), listed=False):
        self.listed = listed
        self.tmp_path, self.calls = tmp_path, tmp_path / "calls"
        self.stage = tmp_path / "runtime" / "n8n" / "apps" / "workflow-app"
        self.n8n, self.fail, self.staged, self.imported, self.fail_cli = n8n, fail, staged, imported, fail_cli
        self.previous, self.added = previous, added

    def run(self, command):
        stage, calls = self.stage, self.calls
        stage_files = " ".join(f"echo '{PING}' >\"$STAGE/{name}.json\";" for name in self.staged)
        previous_files = " ".join(f"echo '{PING}' >\"$STAGE/{name}.json\";" for name in self.previous)
        added_files = " ".join(f"echo '{PING}' >\"$STAGE/{name}.archived.json\";" for name in self.added)
        archive = ('for f in "$STAGE"/*.json; do [ -e "$f" ] || continue; case "$f" in *.archived.json) ;; *) '
                   'mv "$f" "${f%.json}.archived.json";; esac; done')
        script = f"""set -euo pipefail
RUNTIME={self.tmp_path}/runtime; PROJECT=proj; ID_RE='^[a-z][a-z0-9-]{{1,30}}$'; HTX_RE='^[A-Z0-9_-]{{1,20}}$'; STAGE={stage}
CALLS={calls}; N8N={self.n8n}; FAIL='{self.fail or ''}'; FAIL_CLI='{' '.join(self.fail_cli)}'
{next(line for line in DXOS.read_text().splitlines() if line.startswith("N8N_STAGE="))}
mkdir -p "$STAGE"
{"touch $STAGE/.imported;" + stage_files if self.imported else ""}
{"" if self.staged or self.imported else "rmdir $STAGE"}
docker() {{
  echo "docker $*" >>"$CALLS"
  [ -t 0 ] || cat >>"$CALLS.stdin"
  case "$*" in
    *"ps -q --status running n8n"*) [ "$N8N" = running ] && echo n8ncid || true; return 0 ;;
    *"ps -a"*) echo appcid; return 0 ;;
  esac
  if [ -n "$FAIL" ]; then case "$*" in *"$FAIL"*) return 1 ;; esac; fi
  return 0
}}
cli() {{
  echo "cli $*" >>"$CALLS"
  case " $FAIL_CLI " in *" $1 "*) return 1 ;; esac
  case "$1" in
    manifest-id) echo workflow-app ;;
    list) {"printf 'workflow-app\\t0.1.0\\tx\\n'" if self.listed else ":"} ;;
    prepare|upgrade-prepare) mkdir -p "$STAGE"; {stage_files} : ;;
    abort|workflows-archive) {archive} ;;
    workflows-rollback) rm -f "$STAGE"/*.json; {previous_files} {added_files} : ;;
  esac
}}
gateway_guard() {{ :; }}; progress() {{ :; }}; gen_network_connect() {{ :; }}; gen_network_drop() {{ :; }}
{chr(10).join(shell_function(name) for name in FUNCTIONS)}
{command}
"""
        return subprocess.run(["bash", "-c", script], capture_output=True, text=True, stdin=subprocess.DEVNULL)

    def lines(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def n8n_calls(self):
        return [line for line in self.lines() if "n8n" in line.replace("docker/runtime", "") or "workflows-archive" in line]

    def sent(self):
        path = self.tmp_path / "calls.stdin"
        return path.read_text() if path.exists() else ""


def kinds(shell):
    """The calls that matter to the order, in short form."""
    out = []
    for line in shell.lines():
        if "up -d" in line:
            out.append("app up")
        elif "unpublish:workflow" in line:
            out.append("unpublish")
        elif "publish:workflow" in line:
            out.append("publish")
        elif "import:workflow" in line:
            out.append("import")
        elif line.startswith("cli ") and line.split()[1] in ("commit", "abort", "workflows-archive", "workflows-rollback", "remove", "upgrade-commit"):
            out.append(line)
        elif line.startswith("docker stop"):
            out.append("container stop")
    return out


def test_install_imports_then_publishes_after_the_app_is_healthy(tmp_path):
    shell = N8nShell(tmp_path)
    run = shell.run("install /repo/miniapps/workflow-app")
    assert run.returncode == 0, run.stderr
    assert kinds(shell) == ["app up", "import", "publish", "cli commit workflow-app"]
    publish = next(line for line in shell.lines() if "publish:workflow" in line)
    assert "--id=app-workflow-app-ping" in publish and "exec -T n8n" in publish
    assert '"id": "app-workflow-app-ping"' in shell.sent()  # the staged file went in on stdin
    assert (shell.stage / ".imported").exists()


def test_a_failed_publish_undoes_the_install(tmp_path):
    shell = N8nShell(tmp_path, fail="n8n publish:workflow")
    run = shell.run("install /repo/miniapps/workflow-app")
    assert run.returncode == 1
    assert kinds(shell) == ["app up", "import", "publish", "container stop", "cli abort workflow-app", "cli workflows-archive workflow-app",
                            "unpublish", "import"]
    assert not shell.stage.exists()  # the stubs are applied, so the staging is forgotten


def test_a_failed_import_undoes_the_install_and_touches_no_marker(tmp_path):
    shell = N8nShell(tmp_path, fail="n8n import:workflow")
    assert shell.run("install /repo/miniapps/workflow-app").returncode == 1
    assert kinds(shell) == ["app up", "import", "container stop", "cli abort workflow-app"]
    assert not shell.stage.exists()


def test_remove_unpublishes_and_archives_before_unregistering(tmp_path):
    shell = N8nShell(tmp_path, imported=True)
    run = shell.run("remove workflow-app --purge")
    assert run.returncode == 0, run.stderr
    assert kinds(shell) == ["cli workflows-archive workflow-app", "unpublish", "import", "container stop", "cli remove workflow-app --purge"]
    unpublish = next(line for line in shell.lines() if "unpublish:workflow" in line)
    assert "--id=app-workflow-app-ping" in unpublish
    assert '"id": "app-workflow-app-ping"' in shell.sent()  # the stub (the stub cli moved the staged file) went in on stdin
    assert not shell.stage.exists()


def test_a_remove_that_cannot_archive_keeps_the_app(tmp_path):
    shell = N8nShell(tmp_path, imported=True, fail="n8n import:workflow")
    run = shell.run("remove workflow-app")
    assert run.returncode == 1 and "workflow" in run.stderr
    assert "cli remove workflow-app" not in kinds(shell) and "container stop" not in kinds(shell)
    assert shell.stage.exists()  # a retry has the stubs


def test_remove_with_n8n_stopped_uses_a_one_off_container(tmp_path):
    shell = N8nShell(tmp_path, n8n="stopped", imported=True)
    run = shell.run("remove workflow-app")
    assert run.returncode == 0, run.stderr
    n8n = [line for line in shell.lines() if "unpublish:workflow" in line or "import:workflow" in line]
    assert len(n8n) == 2 and all("run --rm --no-deps -T" in line and "exec" not in line for line in n8n)
    assert all("--entrypoint sh n8n -c" in line for line in n8n)  # the image entrypoint would prepend `n8n` to a shell
    assert "n8n đang tắt" in run.stderr and run.stderr.count("n8n đang tắt") == 1  # one line, however many commands


def test_n8n_running_never_prints_the_one_off_notice(tmp_path):
    run = N8nShell(tmp_path, imported=True).run("remove workflow-app")
    assert run.returncode == 0 and "n8n đang tắt" not in run.stderr


def test_undo_of_an_install_that_imported_nothing_does_not_touch_n8n(tmp_path):
    shell = N8nShell(tmp_path, fail="up -d")
    run = shell.run("install /repo/miniapps/workflow-app")
    assert run.returncode == 1
    assert kinds(shell) == ["app up", "container stop", "cli abort workflow-app"]
    assert not any("n8n" in line.split("docker/runtime")[-1] for line in shell.lines() if line.startswith("docker"))
    assert not shell.stage.exists()  # no marker: nothing to tell n8n, the staging is just forgotten


def test_an_app_without_workflows_never_calls_n8n(tmp_path):
    shell = N8nShell(tmp_path, staged=())
    assert shell.run("install /repo/miniapps/workflow-app; remove workflow-app").returncode == 0
    assert shell.n8n_calls() == []
    failed = N8nShell(tmp_path / "second", staged=(), fail="up -d")
    (tmp_path / "second").mkdir()
    assert failed.run("install /repo/miniapps/workflow-app").returncode == 1
    assert failed.n8n_calls() == []


def test_upgrade_applies_the_staged_workflows_before_the_commit(tmp_path):
    shell = N8nShell(tmp_path, imported=True)
    run = shell.run("upgrade /repo/miniapps/workflow-app")
    assert run.returncode == 0, run.stderr
    assert kinds(shell) == ["app up", "import", "publish", "cli upgrade-commit workflow-app"]


def test_upgrade_archives_a_dropped_workflow_and_forgets_its_stub(tmp_path):
    shell = N8nShell(tmp_path, imported=True, staged=())
    (shell.stage).mkdir(parents=True, exist_ok=True)
    (shell.stage / "old.archived.json").write_text(PING.replace("ping", "old"), encoding="utf-8")
    run = shell.run("upgrade /repo/miniapps/workflow-app")
    assert run.returncode == 0, run.stderr
    assert kinds(shell) == ["app up", "unpublish", "import", "cli upgrade-commit workflow-app"]
    assert "--id=app-workflow-app-old" in next(line for line in shell.lines() if "unpublish:workflow" in line)
    assert not (shell.stage / "old.archived.json").exists()


def test_a_failed_upgrade_publish_does_not_commit(tmp_path):
    shell = N8nShell(tmp_path, imported=True, fail="n8n publish:workflow")
    run = shell.run("upgrade /repo/miniapps/workflow-app")
    assert run.returncode == 1 and "Nâng cấp" in run.stderr
    assert "cli upgrade-commit workflow-app" not in kinds(shell)


def test_a_stray_file_in_the_staging_directory_never_reaches_n8n(tmp_path):
    shell = N8nShell(tmp_path)
    shell.stage.mkdir(parents=True, exist_ok=True)
    for stray in ("Bad Name.json", "-x.json", "a b.archived.json"):
        (shell.stage / stray).write_text("{}", encoding="utf-8")
    assert shell.run("n8n_apply workflow-app").returncode == 0
    assert shell.lines() == []  # only strays were there: no n8n call at all


def test_the_worker_undoes_the_workflows_of_a_half_install():
    text = DXOS.read_text()
    recovery = text.split('cli abort "$id" >/dev/null 2>&1 || true')[1].split("worker_log")[0]
    assert 'n8n_archive "$id"' in recovery


def test_a_failed_upgrade_puts_the_previous_set_back_in_n8n(tmp_path):
    shell = N8nShell(tmp_path, imported=True, staged=("alpha", "beta"), fail="n8n publish:workflow --id=app-workflow-app-beta",
                     previous=("alpha",), added=("beta",))
    run = shell.run("upgrade /repo/miniapps/workflow-app")
    assert run.returncode == 1 and "Nâng cấp" in run.stderr
    after = kinds(shell)
    assert after[:5] == ["app up", "import", "publish", "import", "publish"]  # alpha, then beta whose publish fails
    assert after[5:] == ["cli workflows-rollback workflow-app", "unpublish", "import", "import", "publish"] \
        or after[5:] == ["cli workflows-rollback workflow-app", "import", "publish", "unpublish", "import"]
    publishes = [line for line in shell.lines() if "publish:workflow" in line and "unpublish" not in line]
    assert "--id=app-workflow-app-alpha" in publishes[-1]  # the previous set is published again
    unpublished = [line for line in shell.lines() if "unpublish:workflow" in line]
    assert len(unpublished) == 1 and "--id=app-workflow-app-beta" in unpublished[0]  # what the upgrade added goes
    assert "cli upgrade-commit workflow-app" not in kinds(shell)


def test_a_failed_upgrade_before_n8n_was_touched_does_not_roll_back(tmp_path):
    shell = N8nShell(tmp_path, imported=True, fail="up -d")
    assert shell.run("upgrade /repo/miniapps/workflow-app").returncode == 1
    assert shell.n8n_calls() == []


def test_a_failed_upgrade_of_an_app_without_workflows_calls_nothing(tmp_path):
    shell = N8nShell(tmp_path, staged=(), fail="up -d")
    assert shell.run("n8n_rollback workflow-app").returncode == 0 and shell.lines() == []


def test_stubs_are_applied_before_any_import_so_a_renamed_workflow_keeps_its_webhook_path(tmp_path):
    shell = N8nShell(tmp_path, staged=("alpha",))
    shell.stage.mkdir(parents=True, exist_ok=True)
    (shell.stage / "zeta.archived.json").write_text(PING, encoding="utf-8")
    run = shell.run("n8n_apply workflow-app")
    assert run.returncode == 0, run.stderr
    assert kinds(shell) == ["unpublish", "import"]  # alpha is staged by prepare only; add it by hand next
    (shell.stage / "alpha.json").write_text(PING, encoding="utf-8")
    (shell.stage / "zeta.archived.json").write_text(PING, encoding="utf-8")
    shell.calls.unlink()
    assert shell.run("n8n_apply workflow-app").returncode == 0
    assert kinds(shell) == ["unpublish", "import", "import", "publish"]
    assert "app-workflow-app-zeta" in next(line for line in shell.lines() if "unpublish:workflow" in line)
    assert "app-workflow-app-alpha" in next(line for line in shell.lines() if line.rstrip().endswith("publish:workflow --id=app-workflow-app-alpha"))


def test_every_import_uses_its_own_temporary_file_that_is_removed_even_on_failure(tmp_path):
    shell = N8nShell(tmp_path)
    assert shell.run("install /repo/miniapps/workflow-app").returncode == 0
    line = next(line for line in shell.lines() if "import:workflow" in line)
    assert "mktemp" in line and "rm -f" in line and "/tmp/dxos-workflow.json" not in line
    assert "exit $rc" in line  # the import's own status, after the cleanup


def test_install_for_named_cooperatives_commits_with_enable_for(tmp_path):
    for codes in ("ST", "ST,TC"):
        shell = N8nShell(tmp_path / codes.replace(",", "-"))
        (tmp_path / codes.replace(",", "-")).mkdir()
        run = shell.run(f"install /repo/miniapps/workflow-app all {codes}")
        assert run.returncode == 0, run.stderr
        assert f"cli commit workflow-app --enable-for {codes}" in shell.lines()


def test_install_without_a_list_commits_as_before(tmp_path):
    for mode, expected in (("", "cli commit workflow-app"), (" htx", "cli commit workflow-app --no-enable-all")):
        shell = N8nShell(tmp_path / f"m{len(mode)}")
        (tmp_path / f"m{len(mode)}").mkdir()
        assert shell.run(f"install /repo/miniapps/workflow-app{mode}").returncode == 0
        assert expected in shell.lines()


def test_install_of_an_installed_app_for_named_cooperatives_enables_them_and_prepares_nothing(tmp_path):
    shell = N8nShell(tmp_path, listed=True)
    run = shell.run("install /repo/miniapps/workflow-app all ST")
    assert run.returncode == 0, run.stderr
    calls = shell.lines()
    assert "cli enable workflow-app ST" in calls
    assert not any(line.startswith(("cli prepare", "cli commit", "cli abort")) for line in calls)
    assert "đã được cài" in run.stdout


def test_install_of_an_installed_app_without_a_list_enables_nothing(tmp_path):
    shell = N8nShell(tmp_path, listed=True)
    assert shell.run("install /repo/miniapps/workflow-app").returncode == 0
    assert not any(line.startswith("cli enable") for line in shell.lines())


def run_dxos(tmp_path, *args, cwd=None):
    """The real ./dxos with a docker that records any call: a refused command must not reach it."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    fake = bin_dir / "docker"
    fake.write_text(f'#!/bin/sh\necho "$@" >>{tmp_path}/docker-calls\n')
    fake.chmod(0o755)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "HOME": str(tmp_path)}
    return subprocess.run(["bash", str(DXOS), *args], capture_output=True, text=True, env=env, cwd=cwd or tmp_path)


@pytest.mark.parametrize("args", [
    ("install", "miniapps/x", "--htx", "st"),
    ("install", "miniapps/x", "--htx", "ST,"),
    ("install", "miniapps/x", "--htx", ",ST"),
    ("install", "miniapps/x", "--htx", "ST,,TC"),
    ("install", "miniapps/x", "--htx", "S T"),
    ("install", "miniapps/x", "--htx", "ST;rm"),
    ("install", "miniapps/x", "--htx", "A" * 21),
    ("install", "miniapps/x", "--htx", ""),
    ("install", "miniapps/x", "--htx"),
    ("install", "miniapps/x", "--other", "ST"),
    ("install", "miniapps/x", "ST"),
])
def test_install_with_a_bad_htx_list_is_a_usage_error_and_touches_nothing(tmp_path, args):
    run = run_dxos(tmp_path, *args)
    assert run.returncode == 2, run.stderr
    assert "Dùng: ./dxos install" in run.stderr
    assert not (tmp_path / "docker-calls").exists()
    assert not (tmp_path / "docker").exists()


def test_a_bad_code_is_named_in_vietnamese(tmp_path):
    run = run_dxos(tmp_path, "install", "miniapps/x", "--htx", "ST,tc")
    assert run.returncode == 2 and "Mã HTX 'tc' không hợp lệ" in run.stderr


def test_a_glob_in_the_list_is_not_expanded_into_a_valid_code(tmp_path):
    (tmp_path / "ST").write_text("")
    run = run_dxos(tmp_path, "install", "miniapps/x", "--htx", "S*")
    assert run.returncode == 2 and "Mã HTX 'S*' không hợp lệ" in run.stderr
    assert not (tmp_path / "docker-calls").exists()


def test_usage_lists_the_htx_option():
    assert "install <dir> [--htx HTX[,HTX...]]" in DXOS.read_text()


def test_a_value_with_a_newline_is_a_usage_error_before_prepare(tmp_path):
    run = run_dxos(tmp_path, "install", "miniapps/hello", "--htx", "ST\nTC", cwd=DXOS.parent)
    assert run.returncode == 2 and "Dùng: ./dxos install" in run.stderr
    assert not (tmp_path / "docker-calls").exists()
    shell = N8nShell(tmp_path / "nl")
    (tmp_path / "nl").mkdir()
    check = shell.run("check_htx_list $'ST\\nTC' && echo passed; install /repo/miniapps/workflow-app all $'ST\\nTC' || true")
    assert "passed" not in check.stdout


def test_the_dispatcher_passes_a_valid_list_through_to_commit(tmp_path):
    """The real ./dxos install ... --htx ST,TC with fake docker: it reaches `dxos-cli commit` with --enable-for as one argument."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (tmp_path / "miniapps" / "x").mkdir(parents=True)  # ROOT of the copied script
    fake = bin_dir / "docker"
    fake.write_text(f"""#!/bin/bash
printf '%s\\n' "$*" >>{tmp_path}/docker-calls
case "$*" in
  *"dxos-cli manifest-id"*) echo workflow-app ;;
esac
exit 0
""")
    fake.chmod(0o755)
    script = tmp_path / "dxos"
    script.write_text(DXOS.read_text())  # ROOT is the script's folder: a copy keeps the run inside tmp_path
    (tmp_path / "docker" / "runtime").mkdir(parents=True)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "HOME": str(tmp_path)}
    run = subprocess.run(["bash", str(script), "install", "miniapps/x", "--htx", "ST,TC"], capture_output=True, text=True,
                         env=env, cwd=tmp_path)
    calls = (tmp_path / "docker-calls").read_text().splitlines()
    commits = [line for line in calls if "dxos-cli commit" in line]
    assert commits, (run.stdout, run.stderr, calls)
    assert commits[0].endswith("dxos-cli commit workflow-app --enable-for ST,TC")
    assert not any("--no-enable-all" in line for line in calls)
