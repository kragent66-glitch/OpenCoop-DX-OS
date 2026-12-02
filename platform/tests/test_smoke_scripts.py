# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Static checks of the shell smoke scripts that need a running stack (run by CI on the real platform)."""
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
TESTS = ROOT / "platform" / "tests"
SHELL_SCRIPTS = [
    "smoke-telegram.sh", "smoke-zalo.sh", "lib-zalo.sh", "smoke-platform.sh", "smoke-agent.sh", "smoke-llm.sh", "smoke-agents.sh", "smoke-assistant.sh",
    "smoke-campaign.sh", "smoke-improvement.sh", "smoke-mcp.sh", "smoke-staff.sh", "smoke-autopilot.sh", "smoke-app-actions.sh", "smoke-builder.sh", "smoke-strategy.sh", "smoke-voice.sh", "smoke-intake.sh", "smoke-care.sh", "smoke-money.sh", "smoke-nolabs.sh", "smoke-agentic.sh", "lib.sh", "lib-telegram.sh", "tokens.sh",
]


@pytest.mark.parametrize("name", SHELL_SCRIPTS)
def test_shell_scripts_parse(name):
    run = subprocess.run(["bash", "-n", str(TESTS / name)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr


def test_platform_smoke_runs_the_telegram_smoke_after_the_agent_smoke():
    text = (TESTS / "smoke-platform.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-agent.sh") < text.index("source platform/tests/smoke-telegram.sh")


def test_telegram_smoke_uses_only_the_contract_routes_and_tables():
    text = (TESTS / "smoke-telegram.sh").read_text(encoding="utf-8") + (TESTS / "lib-telegram.sh").read_text(encoding="utf-8")
    for needle in ("/api/internal/telegram/", "platform.telegram_link_codes", "platform.telegram_links",
                   "platform.agent_proposals", "./dxos telegram enable", "./dxos telegram disable"):
        assert needle in text, needle
    assert "code_hash" in text and "sha256" in text  # the code is stored as its hash only


def test_agentic_smoke_runs_the_provider_smoke_last():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-agent.sh") < text.index("source platform/tests/smoke-telegram.sh")
    assert text.index("source platform/tests/smoke-telegram.sh") < text.index("source platform/tests/smoke-llm.sh")


def test_provider_smoke_stays_out_of_the_platform_smoke_count():
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the provider checks must not run there.
    assert "smoke-llm.sh" not in (TESTS / "smoke-platform.sh").read_text(encoding="utf-8")
    assert "smoke-llm.sh" not in (TESTS / "smoke-agent.sh").read_text(encoding="utf-8")


def test_m4_agents_smoke_runs_after_the_provider_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-llm.sh") < text.index("source platform/tests/smoke-agents.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the M4 checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh"):
        assert "smoke-agents.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_telegram_helpers_are_shared_by_the_telegram_and_m4_smokes():
    assert "source platform/tests/lib-telegram.sh" in (TESTS / "smoke-telegram.sh").read_text(encoding="utf-8")
    assert "source platform/tests/lib-telegram.sh" in (TESTS / "smoke-agents.sh").read_text(encoding="utf-8")


def test_m4_smoke_enables_no_agent_and_only_sets_the_bulletin_provider():
    # A2-A5 run for every cooperative that has credentials; the smoke must not switch their agent_settings rows.
    text = (TESTS / "smoke-agents.sh").read_text(encoding="utf-8")
    for agent in ("field-watch", "disease-watch", "harvest-ready", "bulletin"):
        assert f"'{agent}', true" not in text, agent
    assert "'bulletin'" in text and "'anthropic'" in text


def test_m4_smoke_stops_the_agent_before_the_clean_slate_and_restarts_it_after_the_link():
    # A cycle of the running agent between the clean slate and the Telegram link files the warnings with no message
    # to the manager, and the restarted agent then dedupes them (main CI 2026-11-25).
    text = (TESTS / "smoke-agents.sh").read_text(encoding="utf-8")
    assert text.index("$COMPOSE stop dxos-agent") < text.index("M4_OLD=") < text.index("telegram_link_owner") < text.index("--force-recreate dxos-agent")


def test_assistant_smoke_runs_after_the_m4_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-agents.sh") < text.index("source platform/tests/smoke-assistant.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the assistant checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh"):
        assert "smoke-assistant.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_assistant_smoke_stops_the_agent_before_seeding_and_restores_on_exit():
    text = (TESTS / "smoke-assistant.sh").read_text(encoding="utf-8")
    # A running agent between the seeds and its restart would race with them (lesson 5 of M4).
    assert text.index("$COMPOSE stop dxos-agent") < text.index("insert into journal_entries") < text.index("--force-recreate dxos-agent")
    # The EXIT trap of smoke-agents is replaced, so this one must chain it: the assistant cleanup, then the M4 and LLM ones.
    assert "trap 'assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text
    assert "update platform.agent_settings set provider='$AS_ASSISTANT_PROVIDER'" in text
    assert "delete from platform.agent_settings where htx_code='TC' and agent='assistant'" in text


def test_assistant_smoke_uses_the_callback_data_the_stub_recorded():
    # Button data comes from the stub's recorded reply_markup; the smoke never signs a callback itself.
    text = (TESTS / "smoke-assistant.sh").read_text(encoding="utf-8")
    assert "reply_markup" in text and "callback_sign" not in text and "hmac" not in text


def test_campaign_smoke_runs_after_the_assistant_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-assistant.sh") < text.index("source platform/tests/smoke-campaign.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the campaign checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-assistant.sh"):
        assert "smoke-campaign.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_campaign_smoke_stops_the_agent_before_seeding_and_restarts_it_after():
    # A running agent between the seeds and its restart would race with them (lesson 5 of M4).
    text = (TESTS / "smoke-campaign.sh").read_text(encoding="utf-8")
    assert text.index("$COMPOSE stop dxos-agent") < text.index("insert into parcels") < text.index("--force-recreate dxos-agent")


def test_campaign_smoke_restores_its_rows_on_exit_before_the_assistant_cleanup():
    text = (TESTS / "smoke-campaign.sh").read_text(encoding="utf-8")
    # The EXIT trap of smoke-assistant is replaced, so this one chains it after the campaign cleanup.
    assert "trap 'campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text
    for statement in ("delete from platform.campaigns", "delete from platform.agent_proposals",
                      "delete from parcels where id='$M7_PARCEL'"):
        assert statement in text, statement


def test_campaign_smoke_presses_the_button_the_stub_recorded_and_signs_nothing():
    text = (TESTS / "smoke-campaign.sh").read_text(encoding="utf-8")
    assert "tg_button" in text and "Duyệt cả chiến dịch" in text
    assert "callback_sign" not in text and "hmac" not in text


def test_improvement_smoke_runs_after_the_campaign_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-campaign.sh") < text.index("source platform/tests/smoke-improvement.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the improvement checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-assistant.sh", "smoke-campaign.sh"):
        assert "smoke-improvement.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_improvement_smoke_stops_the_agent_before_seeding_and_restarts_it_after():
    text = (TESTS / "smoke-improvement.sh").read_text(encoding="utf-8")
    # A running agent between the seeds and its restart would race with them (lesson 5 of M4).
    assert text.index("$COMPOSE stop dxos-agent") < text.index("insert into platform.agent_proposals") < text.index("--force-recreate dxos-agent")


def test_improvement_smoke_restores_its_rows_and_thresholds_on_exit_before_the_campaign_cleanup():
    text = (TESTS / "smoke-improvement.sh").read_text(encoding="utf-8")
    # The EXIT trap of smoke-campaign is replaced, so this one chains it after the improvement cleanup.
    assert "trap 'improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text
    for statement in ("delete from platform.improvements", "delete from platform.agent_proposals",
                      "delete from platform.agent_runs", "M8_THRESHOLDS"):
        assert statement in text, statement


def test_improvement_smoke_approves_from_the_recorded_keyboard_and_signs_nothing():
    text = (TESTS / "smoke-improvement.sh").read_text(encoding="utf-8")
    assert "approve_by_telegram" in text
    assert "callback_sign" not in text and "hmac" not in text


def test_improvement_smoke_checks_that_only_the_silent_hours_threshold_changes():
    text = (TESTS / "smoke-improvement.sh").read_text(encoding="utf-8")
    assert "reject_rate:field-watch:sensor_silent" in text
    assert "jsonb_build_object('silent_hours', 8)" in text


def test_mcp_smoke_runs_after_the_improvement_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-improvement.sh") < text.index("source platform/tests/smoke-mcp.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the MCP checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-improvement.sh"):
        assert "smoke-mcp.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_mcp_smoke_chains_every_earlier_cleanup_on_exit():
    # The EXIT trap of smoke-improvement is replaced, so this one chains it after its own cleanup.
    text = (TESTS / "smoke-mcp.sh").read_text(encoding="utf-8")
    assert "trap 'mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text


def test_mcp_smoke_restores_the_client_grant_and_removes_the_token_file():
    text = (TESTS / "smoke-mcp.sh").read_text(encoding="utf-8")
    assert "M14_DIRECT_BEFORE" in text and "mcp_restore_client" in text
    assert "rm -rf \"$M14_HOME\"" in text and "chmod 700" in text and "0o600" in text


def test_mcp_smoke_never_prints_a_token_or_turns_on_shell_tracing():
    text = (TESTS / "smoke-mcp.sh").read_text(encoding="utf-8")
    assert "set -x" not in text
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        if any(word in line for word in ("echo", "printf", "cat ")):
            assert "TOKEN" not in line.upper(), line


def test_mcp_smoke_uses_the_bridge_routes_and_the_recorded_keyboard_and_signs_nothing():
    text = (TESTS / "smoke-mcp.sh").read_text(encoding="utf-8")
    for needle in ("make mcp-client", "/api/mcp/tools", "platform/mcp/dxos_mcp.py serve", "tools/list", "tools/call",
                   "approve_by_telegram mcp", "notification.internal"):
        assert needle in text, needle
    assert "callback_sign" not in text and "hmac" not in text


def test_mcp_smoke_checks_the_lot_verification_line_and_no_name():
    text = (TESTS / "smoke-mcp.sh").read_text(encoding="utf-8")
    assert "kiểm chứng trong sổ audit" in text and "trưởng HTX" in text
    assert "/lot/" in text and "Smoke Manager" in text


def test_campaign_smoke_closes_older_open_proposals_before_seeding():
    # The earlier smokes leave many open TC proposals; with the 15-item cap the fresh notice fell out (M7 CI).
    text = (TESTS / "smoke-campaign.sh").read_text(encoding="utf-8")
    close = text.index("set status = 'expired' where htx_code = 'TC' and status = 'proposed'")
    assert text.index("$COMPOSE stop dxos-agent") < close < text.index("M7_NOTICE=$(m7_post")


def test_campaign_smoke_reads_the_approve_all_line_by_its_text():
    # Other messages to the manager (proposal syncs) arrive after the campaign edit, so the newest one is not it (M7 CI).
    text = (TESTS / "smoke-campaign.sh").read_text(encoding="utf-8")
    assert 'tg_last_with "$TG_OWNER" "Đã duyệt chiến dịch"' in text
    assert 'tg_last_text "$TG_OWNER"' not in text


def test_telegram_smoke_checks_the_mini_app_session_and_the_menu_button():
    text = (TESTS / "smoke-telegram.sh").read_text(encoding="utf-8") + (TESTS / "lib-telegram.sh").read_text(encoding="utf-8")
    for needle in ("/api/telegram/webapp/session", "setChatMenuButton", "WEBAPP_NOT_LINKED", "dxos_tg_webapp",
                   'TELEGRAM_BOT_TOKEN="$TG_TOKEN_VALUE" ./dxos telegram enable', "DXOS_WEB_PUBLIC_URL"):
        assert needle in text, needle


def test_staff_smoke_runs_after_the_mcp_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-mcp.sh") < text.index("source platform/tests/smoke-staff.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the staff checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-improvement.sh", "smoke-mcp.sh"):
        assert "smoke-staff.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_staff_smoke_chains_every_earlier_cleanup_on_exit_and_stops_the_agent_before_seeding():
    text = (TESTS / "smoke-staff.sh").read_text(encoding="utf-8")
    assert "trap 'staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text
    assert text.index("$COMPOSE stop dxos-agent") < text.index("insert into platform.agent_proposals") < text.index("--force-recreate dxos-agent")
    for needle in ("./dxos staff disable TC", "./dxos staff disable LB", "delete from platform.staff_roster"):
        assert needle in text, needle


def test_staff_smoke_covers_the_foreign_cooperative_and_signs_nothing():
    text = (TESTS / "smoke-staff.sh").read_text(encoding="utf-8")
    for needle in ("test 42", "/api/internal/staff/tasks", "/ack", "sent_to_staff_app", "telegram_approve_data_for", "Đã gửi app nhân sự"):
        assert needle in text, needle
    assert "callback_sign" not in text and "hmac" not in text and "set -x" not in text


def test_staff_smoke_never_prints_the_secret():
    text = (TESTS / "smoke-staff.sh").read_text(encoding="utf-8")
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        if any(word in line for word in ("echo", "printf", "pass ")):
            assert "$csec" not in line.replace("[ -n \"$csec\" ]", ""), line


def test_autopilot_smoke_runs_last_in_the_agentic_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-mcp.sh") < text.index("source platform/tests/smoke-staff.sh") < text.index("source platform/tests/smoke-autopilot.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the autopilot checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-mcp.sh"):
        assert "smoke-autopilot.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_autopilot_smoke_chains_every_earlier_cleanup_on_exit():
    # The EXIT trap of smoke-staff is replaced, so this one chains it after its own cleanup.
    text = (TESTS / "smoke-autopilot.sh").read_text(encoding="utf-8")
    assert "trap 'autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text


def test_autopilot_smoke_restores_the_mode_and_its_rows_on_exit():
    text = (TESTS / "smoke-autopilot.sh").read_text(encoding="utf-8")
    for needle in ("delete from platform.autopilot where htx_code='TC'", "delete from platform.agent_proposals",
                   "delete from platform.telegram_outbox", "delete from platform.telegram_conversations"):
        assert needle in text, needle


def test_autopilot_smoke_runs_low_risk_only_and_signs_nothing():
    text = (TESTS / "smoke-autopilot.sh").read_text(encoding="utf-8")
    # Phase 3: a medium proposal gets no window, so there is no Chặn button to press any more (the block route has its own unit test).
    assert "m12_block_data_for" not in text and "Sẽ tự chạy lúc" not in text
    # The block and the tick by hand: the agent is stopped, the proposal blocked through the web and then called by tick.
    for needle in ("$COMPOSE stop dxos-agent", "/block\" POST body", "m12_tick", "true:true:proposed", "up -d --no-deps dxos-agent"):
        assert needle in text, needle
    assert text.index("m12_tick() {") < text.index("m12_tick >/dev/null")  # defined above its first use
    for needle in ("/api/internal/agent/proposals", "/dung", "true:false:proposed",
                   "executed:autopilot", "test 31", "Đã dừng tự vận hành. Các việc đang chờ chuyển về chờ duyệt."):
        assert needle in text, needle
    assert "callback_sign" not in text and "hmac" not in text


def test_app_actions_smoke_runs_after_the_autopilot_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-autopilot.sh") < text.index("source platform/tests/smoke-app-actions.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the app action checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-autopilot.sh"):
        assert "smoke-app-actions.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_app_actions_smoke_chains_every_earlier_cleanup_and_reinstalls_the_app():
    text = (TESTS / "smoke-app-actions.sh").read_text(encoding="utf-8")
    assert "trap 'app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text
    for needle in ("delete from platform.agent_proposals", "delete from platform.telegram_outbox",
                   "delete from platform.telegram_conversations", "./dxos install miniapps/tea-shop"):
        assert needle in text, needle


def test_app_actions_smoke_stops_the_agent_before_seeding_and_restarts_it_after():
    text = (TESTS / "smoke-app-actions.sh").read_text(encoding="utf-8")
    # A running agent between the seeds and its restart would race with them (lesson 5 of M4).
    assert text.index("$COMPOSE stop dxos-agent") < text.index("insert into app_tea_shop.products") < text.index("--force-recreate dxos-agent")


def test_app_actions_smoke_approves_from_the_recorded_keyboard_and_signs_nothing():
    text = (TESTS / "smoke-app-actions.sh").read_text(encoding="utf-8")
    for needle in ("approve_by_telegram", "./dxos apps actor enable", "./dxos remove tea-shop", "executed:telegram",
                   "test 16", "app.tea-shop.promotion.create"):
        assert needle in text, needle
    assert "callback_sign" not in text and "hmac" not in text


def builder_smoke():
    return (TESTS / "smoke-builder.sh").read_text(encoding="utf-8")


def test_builder_smoke_is_a_job_of_its_own_and_stays_out_of_the_other_smokes():
    # The image is large, so CI runs it in a separate job (plan M13); it must not sit in the agentic or platform counts.
    for name in ("smoke-agentic.sh", "smoke-platform.sh", "smoke-agent.sh"):
        assert "smoke-builder.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_builder_smoke_uses_the_replay_tool_and_the_replay_agent_and_never_a_real_key():
    text = builder_smoke()
    assert "replay:fertiliser-stock" in text and "DXOS_AGENT_PROVIDER: replay" in text
    # No real key and no real model: the only key is the placeholder that makes the agent report a code provider.
    assert "ANTHROPIC_API_KEY" not in text
    assert [line.strip() for line in text.splitlines() if "OPENAI_API_KEY" in line] == ["OPENAI_API_KEY: smoke-replay-placeholder"]


def test_builder_smoke_covers_tests_26_to_30():
    text = builder_smoke()
    for needle in ("test 26", "test 27", "test 28", "test 29", "test 30", "with-script", "extra-dependency", "with-agent-actions",
                   "env-probe.json", "sendMediaGroup", "apisix:9081", "example.com"):
        assert needle in text, needle


def test_builder_smoke_stops_the_agent_before_seeding_and_removes_what_it_made_on_exit():
    text = builder_smoke()
    assert text.index("stop dxos-agent") < text.index("delete from platform.app_catalog where owner_htx is null")
    assert "trap builder_cleanup EXIT" in text
    for needle in ('./dxos remove "$APP_ID" --purge', 'rm -rf "generated-apps/TC"', "delete from platform.app_build_requests"):
        assert needle in text, needle


def test_builder_smoke_signs_nothing_and_presses_the_button_the_stub_recorded():
    text = builder_smoke()
    assert "telegram_approve_data_for" in text and "hmac" not in text.lower()


def test_strategy_smoke_runs_after_the_autopilot_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-autopilot.sh") < text.index("source platform/tests/smoke-strategy.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the strategy checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-campaign.sh", "smoke-autopilot.sh"):
        assert "smoke-strategy.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_strategy_smoke_chains_every_earlier_cleanup_on_exit():
    # The EXIT trap of smoke-autopilot is replaced, so this one chains it after its own cleanup.
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    assert "trap 'strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text


def test_strategy_smoke_stops_the_agent_before_seeding_and_restarts_it_after():
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    # A running agent between the seeds and its restart would race with them (lesson 5 of M4), in both of its two seedings.
    first = text.index("$COMPOSE stop dxos-agent")
    assert first < text.index("insert into lots") < text.index("--force-recreate dxos-agent")
    second = text.index("$COMPOSE stop dxos-agent", first + 1)
    assert second < text.index("insert into parcels") < text.index("--force-recreate dxos-agent", second)


def test_strategy_smoke_restores_its_rows_on_exit():
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    for needle in ("delete from platform.strategy_plans", "delete from platform.agent_proposals", "delete from platform.agent_runs",
                   "delete from platform.campaigns", "delete from lots", "delete from parcels"):
        assert needle in text, needle


def test_strategy_smoke_approves_from_the_recorded_keyboard_and_signs_nothing():
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    assert "approve_by_telegram" in text
    assert "callback_sign" not in text and "hmac" not in text


def test_strategy_smoke_checks_the_105_percent_target_and_the_warning_of_test_37():
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    for needle in ("*1.05", "yield_kg", "strategy.adopt", "/api/internal/agent/strategy/plans", "test 37", "thấp hơn cùng kỳ năm trước"):
        assert needle in text, needle


def test_voice_smoke_runs_last_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-mcp.sh") < text.index("source platform/tests/smoke-staff.sh") < text.index("source platform/tests/smoke-autopilot.sh") < text.index("source platform/tests/smoke-voice.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the voice checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-assistant.sh", "smoke-mcp.sh"):
        assert "smoke-voice.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_voice_smoke_chains_every_earlier_cleanup_on_exit():
    text = (TESTS / "smoke-voice.sh").read_text(encoding="utf-8")
    assert "trap 'voice_cleanup; strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text


def test_voice_smoke_uses_the_stt_stub_and_never_the_real_server():
    text = (TESTS / "smoke-voice.sh").read_text(encoding="utf-8")
    assert "--profile stt-test up -d --no-deps stt-test-stub" in text
    assert "dxos-stt" not in text.replace("network as dxos-stt", "") and "up-voice" not in text
    # The assertions the plan names: three buttons, Đúng starts the journal flow, test 40 (no row before Xác nhận).
    for needle in ('"Đúng" "Sửa" "Huỷ"', "Chọn thửa:", "test 40", "Tin thoại dài quá 60 giây", "Chưa nghe được tin thoại lúc này"):
        assert needle in text, needle


def test_intake_smoke_runs_last_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-app-actions.sh") < text.index("source platform/tests/smoke-voice.sh") < text.index("source platform/tests/smoke-intake.sh")
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the intake checks must not run there.
    for name in ("smoke-platform.sh", "smoke-agent.sh", "smoke-telegram.sh", "smoke-assistant.sh", "smoke-app-actions.sh", "smoke-voice.sh"):
        assert "smoke-intake.sh" not in (TESTS / name).read_text(encoding="utf-8"), name


def test_intake_smoke_chains_every_earlier_cleanup_on_exit():
    text = (TESTS / "smoke-intake.sh").read_text(encoding="utf-8")
    assert "trap 'intake_cleanup; voice_cleanup; strategy_cleanup; app_actions_cleanup; autopilot_cleanup; staff_cleanup; mcp_cleanup; improvement_cleanup; campaign_cleanup; assistant_cleanup; m4_cleanup; llm_cleanup' EXIT" in text


def test_intake_smoke_defines_every_helper_above_its_first_use():
    import re
    text = "\n".join(line for line in (TESTS / "smoke-intake.sh").read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))
    for name in re.findall(r"^(intake_[a-z_]+)\(\) \{", text, re.MULTILINE):
        defined = text.index(f"{name}() {{")
        calls = [m.start() for m in re.finditer(rf"(?<![\w]){name}(?![\w])", text)]
        assert min(calls) == defined, name


def test_intake_smoke_never_waits_for_a_photo_step():
    # photo: optional is not a step (only photo: required is), so the sentence goes straight to the card.
    text = (TESTS / "smoke-intake.sh").read_text(encoding="utf-8")
    assert "Gửi một ảnh minh chứng" not in text and '"Bỏ qua"' not in text


def test_intake_smoke_covers_the_done_when_and_the_refusals():
    text = (TESTS / "smoke-intake.sh").read_text(encoding="utf-8")
    for needle in ("ao A1 cho ăn 12 kg thức ăn số 2", "recorded_by_sub", "audit.verify_chain()", "Đã ghi:", "intake_approve",
                   "ao A1 cho ăn 250 kg thức ăn số 2", "Một lần cho ăn trên 200 kg là bất thường với một ao của HTX; kiểm lại số kg.",
                   "tg_photo_caption", "intake/ST/", "đã được gửi để duyệt trước đó"):
        assert needle in text, needle
    assert "hmac" not in text.lower() and "callback_sign" not in text  # the signed button comes from the keyboard the stub recorded


def test_builder_smoke_checks_the_owner_cooperative_through_the_web_proxy():
    """The gateway's internal port checks the role only; whether a cooperative has an app is the web proxy's rule
    (forward-to-app.ts). An LB token sent straight to apisix:9081 answers 200, so the smoke asks the web instead."""
    text = builder_smoke()
    assert 'web_status_as smoke_manager_tc TC "/apps/$APP_ID")" "200"' in text
    assert 'web_status_as smoke_manager_lb LB "/apps/$APP_ID")" "404"' in text
    assert 'Bearer $TM_LB" "$APP_GW/apps/$APP_ID/")" "404"' not in text


def test_builder_smoke_makes_its_own_token_client_and_users():
    # It runs in its own CI job (Builder Smoke), where smoke-platform.sh has not created them.
    text = (TESTS / "smoke-builder.sh").read_text(encoding="utf-8")
    client = text.index("ensure_client dxos-smoke dx-os-core,roles,profile")
    assert client < text.index("ensure_user smoke_manager_tc manager TC") < text.index("telegram_link_owner")
    assert "ensure_user smoke_manager_lb manager LB" in text


def test_builder_smoke_waits_for_a_code_provider_before_it_sends_the_request():
    # A12 offers the build path only when the web lists a code tool, which comes from the agent's heartbeat.
    text = (TESTS / "smoke-builder.sh").read_text(encoding="utf-8")
    assert "OPENAI_API_KEY: smoke-replay-placeholder" in text
    heartbeat = text.index("from platform.service_heartbeats where service='agent:TC'")
    assert text.index('$COMPOSE -f "$AGENT_OVERRIDE" up -d --no-deps --force-recreate dxos-agent') < heartbeat < text.index('tg_text "$TG_OWNER" "$REQUEST_TEXT"')


def test_assistant_smoke_checks_the_chat_media_with_stubs_and_restores_what_it_stopped():
    # Issue #80: a caption, a disease photo through the internal gateway route, and Nghe with and without a voice service.
    text = (TESTS / "smoke-assistant.sh").read_text(encoding="utf-8")
    for needle in ("tg_photo_caption", "stub_disease.py", "stub_tts.py", "--network-alias disease-api", "--network-alias piper",
                   "ban-tin.wav", "Chưa đọc được bản tin lúc này.", "Cán bộ sẽ xác nhận kết quả này."):
        assert needle in text, needle
    cleanup = text[text.index("assistant_cleanup() {"):text.index("# The EXIT trap of smoke-agents stays in place")]
    for needle in ("docker rm -f", "start disease-api", "start piper", "delete from bulletins", "delete from disease_reports"):
        assert needle in cleanup, needle
    assert (TESTS / "stub_disease.py").exists() and (TESTS / "stub_tts.py").exists()


def test_zalo_smoke_runs_after_the_telegram_smoke_and_skips_without_the_web():
    for name in ("smoke-platform.sh", "smoke-agentic.sh"):
        text = (TESTS / name).read_text(encoding="utf-8")
        assert text.index("source platform/tests/smoke-telegram.sh") < text.index("source platform/tests/smoke-zalo.sh"), name
    assert '"${WEB_UP:-0}" != "1"' in (TESTS / "smoke-zalo.sh").read_text(encoding="utf-8")


def test_zalo_smoke_uses_the_contract_routes_stub_port_and_tables():
    text = (TESTS / "smoke-zalo.sh").read_text(encoding="utf-8") + (TESTS / "lib-zalo.sh").read_text(encoding="utf-8")
    for needle in ("127.0.0.1:8084", "/api/internal/zalo/tick", "/api/internal/zalo/outbox", "platform.zalo_outbox",
                   "platform.zalo_consents", "./dxos zalo enable", "./dxos zalo disable", "--profile zalo-test", "fail-next"):
        assert needle in text, needle


def test_no_smoke_ends_on_a_watchdog_that_already_exited():
    # Under set -e, `kill "$WD"` or `pkill -P "$WD"` fails when the watchdog is already gone and ends the whole smoke
    # without a FAIL line (seen in the v1.26.0 release gate). Every such cleanup must tolerate it.
    import re
    for script in sorted((ROOT / "platform" / "tests").glob("*.sh")):
        for line in script.read_text(encoding="utf-8").splitlines():
            for call in re.findall(r'(?:pkill -P|kill) "\$WD"[^;|]*(?:\|\| true)?', line):
                assert call.endswith("|| true"), f"{script.name}: {line.strip()}"


# --- the shrimp cooperative ST: demo seed and acceptance section (spec 2026-11-30 phase 1) ---------------------------------------------

SEED_SHRIMP = ROOT / "platform" / "demo" / "seed-shrimp.sh"


def code_of(path):
    """The script without its comment lines, so a word in a comment is never taken for a command."""
    return "\n".join(line for line in path.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))


def test_shrimp_seed_parses_is_executable_and_runs_seed_demo_as_an_exec_argv():
    assert subprocess.run(["bash", "-n", str(SEED_SHRIMP)], capture_output=True, text=True).returncode == 0
    assert SEED_SHRIMP.stat().st_mode & 0o111
    text = code_of(SEED_SHRIMP)
    assert '"app-$APP" "/$APP" seed-demo "$HTX"' in text  # the image has no shell: never through sh -c
    assert '"$DXOS" install "miniapps/$APP" --htx "$HTX"' in text
    # cooperative ST first (the shared SQL), the install second, the seed third, the readings last
    order = [text.index(step) for step in ("platform/demo/st-htx.sql", '"$DXOS" install', "seed-demo", "mosquitto_pub")]
    assert order == sorted(order)


def test_shrimp_seed_never_prints_the_broker_password_and_passes_it_to_the_container_by_environment():
    text = SEED_SHRIMP.read_text(encoding="utf-8")
    assert "set -x" not in text
    assert 'echo "$MQTT_PW' not in text and "echo $MQTT_PW" not in text
    # not in the docker compose command line (-e MQTT_PW); inside the container it is an argument of mosquitto_pub (-P), visible in the host process list, as in smoke-dataops.sh
    assert "-e MQTT_PW" in text and '-P "$MQTT_PW"' in text and "-P $MQTT" not in text
    assert "$(seq 1 12)" in text and "$(seq 1 6)" in text  # the waits are bounded
    assert "within 60 s" not in text


def test_the_st_profile_sql_equals_the_row_of_the_seed():
    """seed-shrimp.sh and the smoke load platform/demo/st-htx.sql; the base seed reads demo-cooperatives.ts: they must describe the same ST."""
    import re

    sql = (ROOT / "platform" / "demo" / "st-htx.sql").read_text(encoding="utf-8")
    ts = (ROOT / "apps" / "web" / "prisma" / "demo-cooperatives.ts").read_text(encoding="utf-8")
    st = ts[ts.index("id: 'htx_st'"):]
    sql_values = re.search(r"values \('(\w+)', '(\w+)', '([^']+)', '([^']+)', '(\d+)', ARRAY\['([^']+)'\], '(\{\})'", sql)
    assert sql_values, sql
    id_, code, name, address, phone, crop, packs = sql_values.groups()
    field = lambda key: re.search(rf"{key}: '([^']+)'", st).group(1)  # noqa: E731
    assert (id_, code, name, address, phone) == (field("id"), field("code"), field("name"), field("address"), field("phone"))
    assert f"cropTypes: ['{crop}']" in st
    assert packs == "{}" and "enabledPacks: []" in st


def run_seed_shrimp(tmp_path, env_text, docker_refuses=True, password="s3cret-demo", agent_on=False, web_up=True):
    """Runs the real seed-shrimp.sh with a fake docker and a fake ./dxos; returns (process, recorded dxos argv)."""
    import os

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    refuse = "exit 1" if docker_refuses else "exit 0"
    (bin_dir / "docker").write_text(
        "#!/bin/sh\n"
        'case "$*" in\n'
        + ('' if web_up else '  *"ps -q --status running web"*) ;;\n')
        + '  *"ps -q --status running"*) echo cid ;;\n'
        f'  *agent_settings*) echo {1 if agent_on else 0} ;;\n'
        f'  *"-e MQTT_PW"*) cat >/dev/null; {refuse} ;;\n'
        '  *seed-demo*) echo "seed-demo ST: ponds=3" ;;\n'
        "  *psql*) cat >/dev/null ;;\n"
        "esac\n"
    )
    (tmp_path / "dxos").write_text(f'#!/bin/sh\necho "$@" >>{tmp_path}/dxos.calls\n')
    env_file = tmp_path / "env.local"
    env_file.write_text(env_text)
    for exe in (bin_dir / "docker", tmp_path / "dxos"):
        exe.chmod(0o755)
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "SEED_SHRIMP_DXOS": str(tmp_path / "dxos"),
           "SEED_SHRIMP_ENV_FILE": str(env_file), "DEMO_PASSWORD": password}
    run = subprocess.run(["bash", str(SEED_SHRIMP)], capture_output=True, text=True, env=env)
    calls = tmp_path / "dxos.calls"
    return run, calls.read_text().splitlines() if calls.exists() else []


def test_shrimp_seed_skips_the_readings_and_exits_zero_when_the_broker_has_no_st_account(tmp_path):
    run, calls = run_seed_shrimp(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa,LB:bbb\n")
    assert run.returncode == 0, run.stderr
    assert "Bỏ qua số đo MQTT của ST" in run.stdout and "ST:<mật khẩu>" in run.stdout and "make up-sensors" in run.stdout
    assert "docker compose" not in run.stdout  # the Make target, not a raw compose command
    assert any(c.startswith("install miniapps/shrimp-farm --htx ST") for c in calls)  # the install and the seed were done before


def test_shrimp_seed_skips_the_readings_and_exits_zero_when_the_broker_refuses_the_account(tmp_path):
    run, _ = run_seed_shrimp(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa,ST:topsecret-broker\n")
    assert run.returncode == 0, run.stderr
    assert "Bỏ qua số đo MQTT của ST" in run.stdout and "broker từ chối" in run.stdout
    assert "topsecret-broker" not in run.stdout + run.stderr  # the broker password is never printed


def test_shrimp_seed_passes_the_demo_password_to_the_accounts_and_never_prints_it(tmp_path):
    run, calls = run_seed_shrimp(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa\n")
    assert calls[0] == "demo accounts --password s3cret-demo manager_st officer_st farmer_st"
    assert "s3cret-demo" not in run.stdout + run.stderr
    (tmp_path / "x").mkdir()
    _, calls = run_seed_shrimp(tmp_path / "x", "DXOS_MQTT_DEVICES=TC:aaa\n", password="")
    assert calls[0] == "demo accounts manager_st officer_st farmer_st"


def test_makefile_runs_the_shrimp_seed_after_the_tea_demo_in_demo_up():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "demo-seed-shrimp" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]
    assert "\ndemo-seed-shrimp: gateway-sync\n\tbash platform/demo/seed-shrimp.sh\n" in makefile
    recipe = makefile.split("\ndemo-up:", 1)[1].split("\n\n", 1)[0]
    assert recipe.index("$(MAKE) demo-seed\n") < recipe.index("$(MAKE) demo-seed-shrimp")


def test_apps_smoke_defines_each_shrimp_helper_above_its_first_use_and_cleans_up_on_exit():
    text = code_of(TESTS / "smoke-apps.sh")
    for helper in ("sf_pub", "sf_reading_rows", "sf_publish_until", "sf_page", "sf_outside", "sf_audit_rows"):
        definition = text.index(f"{helper}() ")
        assert all(i >= definition for i in [m for m in range(len(text)) if text.startswith(helper, m)]), helper
    trap = next(line for line in text.splitlines() if line.startswith("trap 'rc=$?"))
    assert "./dxos remove shrimp-farm --purge" in trap
    assert "./dxos install miniapps/shrimp-farm --htx ST" in text
    assert text.count("./dxos remove shrimp-farm --purge") >= 3  # the trap, the start of the section, its end
    # the section does not depend on the demo seed, and checks the pack switch, the public address and the files outside the app
    assert text.index("platform/demo/st-htx.sql") < text.index('./dxos install miniapps/shrimp-farm --htx ST')
    assert "PUT /api/platform/htx/LB/packs" in text and "PACK_NOT_ENABLED" in text
    assert "DXOS_PUBLIC_BASE_URL of the app equals AUTH_URL of the web" in text
    assert "item 7" in text and "outside miniapps/shrimp-farm/" in text


def test_app_actions_smoke_drives_the_shrimp_chain_and_cleans_it_up():
    text = code_of(TESTS / "smoke-app-actions.sh")
    steps = ["app.shrimp-farm.notify_low_oxygen", "--force-recreate dxos-agent", "wait_psql", '"decision":"approve"', "executed", "Ao B1 thiếu oxy"]
    positions = [text.index(step, text.index("[app actions: shrimp-farm]")) for step in steps]
    assert positions == sorted(positions)
    cleanup = text[text.index("app_actions_cleanup() {"):text.index("trap 'app_actions_cleanup")]
    assert "./dxos remove shrimp-farm --purge" in cleanup and "./dxos agent disable ST" in cleanup
    assert "M9S_WAS_INSTALLED" in cleanup and "M9S_AGENT_WAS" in cleanup and "created_at >= '$M9_T0'" in cleanup  # restores only what it changed


def test_app_actions_smoke_waits_for_a_proposal_of_an_event_run_for_a_pond_that_was_never_scheduled():
    text = code_of(TESTS / "smoke-app-actions.sh")
    event = text[text.index("htx/ST/pond/A1/dissolved_oxygen"):]
    assert text.rindex("Ao B1 thiếu oxy") < text.index("htx/ST/pond/A1/dissolved_oxygen")  # after the B1 checks: no proposal of another pond is asserted there
    assert ":3.2}" in event
    assert "r.trigger = 'event'" in event and "p.payload->>'pond_code'='A1'" in event and '"1" 45' in event  # 45 tries of 2 s: 90 s
    assert "delete from telemetry.alert_state where htx_code='ST'" in text
    assert "outbox rows" in event and "alert_state" in event and "agent_runs" in event  # a timeout prints its diagnosis  # a rerun within 15 minutes is not debounced


def test_shrimp_seed_counts_only_the_hour_grid_when_it_decides_to_publish():
    text = code_of(SEED_SHRIMP)
    stored = text[text.index("stored() {"):text.index("stored_now() {")]
    assert "extract(epoch from ts)::bigint % 3600 = 0" in stored  # earlier runs' "now" points must not hide a missing hourly point


def test_shrimp_seed_skip_message_names_a_dev_and_a_release_stack_and_every_up_sensors_advice_names_the_dev_stack_or_denies_it():
    text = SEED_SHRIMP.read_text(encoding="utf-8")
    assert "stack phát triển: chạy 'make up-sensors'" in text
    assert "stack bản phát hành (make demo-up): chạy lại 'make demo-up OPENTEA_VERSION=" in text
    for line in code_of(SEED_SHRIMP).splitlines():
        if "make up-sensors" in line:
            assert "stack phát triển" in line or "không dùng" in line, line  # never advice for the release stack


def test_shrimp_seed_does_not_run_the_env_file_as_shell_and_reads_the_last_quoted_devices_line(tmp_path):
    text = code_of(SEED_SHRIMP)
    assert "source " not in text and '. "$ENV_FILE"' not in text and 'eval ' not in text
    marker = tmp_path / "ran"
    env = f'DXOS_MQTT_DEVICES=TC:old\nX=$(touch {marker})\nDXOS_MQTT_DEVICES="TC:aaa,ST:topsecret-broker"\n'
    run, _ = run_seed_shrimp(tmp_path, env)
    assert not marker.exists()  # a value that is shell code was not run
    assert "broker từ chối" in run.stdout  # the quoted ST entry of the last line was found, so the (fake) broker was asked and refused it
    assert "topsecret-broker" not in run.stdout + run.stderr


def test_shrimp_seed_needs_the_web_and_says_how_to_start_it(tmp_path):
    run, calls = run_seed_shrimp(tmp_path, "DXOS_MQTT_DEVICES=ST:pw\n", web_up=False)
    assert run.returncode != 0 and "make web-up" in run.stderr
    assert not any(c.startswith("install") for c in calls)


def test_shrimp_seed_says_how_to_turn_the_agent_on_only_when_it_is_off_and_never_does_it(tmp_path):
    run, calls = run_seed_shrimp(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa\n")  # no ST device: the skip path also prints the note
    assert "./dxos agent enable ST" in run.stdout and "./dxos apps actor enable" in run.stdout
    assert not any(c.startswith(("agent", "apps")) for c in calls)  # the script never enables anything itself
    (tmp_path / "on").mkdir()
    run, _ = run_seed_shrimp(tmp_path / "on", "DXOS_MQTT_DEVICES=TC:aaa\n", agent_on=True)
    assert "agent enable" not in run.stdout


# --- the dragon fruit cooperative BT: demo seed (spec docs/specs/2026-11-30-dragon-fruit-plugin-design.md, section 5) ----------------

SEED_DRAGON = ROOT / "platform" / "demo" / "seed-dragon-fruit.sh"


def test_dragon_seed_parses_is_executable_and_runs_seed_demo_as_an_exec_argv():
    assert subprocess.run(["bash", "-n", str(SEED_DRAGON)], capture_output=True, text=True).returncode == 0
    assert SEED_DRAGON.stat().st_mode & 0o111
    text = code_of(SEED_DRAGON)
    assert '"app-$APP" "/$APP" seed-demo "$HTX"' in text  # the image has no shell: never through sh -c
    assert '"$DXOS" install "miniapps/$APP" --htx "$HTX"' in text and "APP=dragon-fruit" in text and "HTX=BT" in text
    order = [text.index(step) for step in ("platform/demo/bt-htx.sql", '"$DXOS" install', "seed-demo", "mosquitto_pub")]
    assert order == sorted(order)
    assert "htx/$HTX/cold_room/$ROOM/$sensor" in text


def test_dragon_seed_never_prints_the_broker_password_and_passes_it_to_the_container_by_environment():
    text = SEED_DRAGON.read_text(encoding="utf-8")
    assert "set -x" not in text
    assert 'echo "$MQTT_PW' not in text and "echo $MQTT_PW" not in text
    assert "-e MQTT_PW" in text and '-P "$MQTT_PW"' in text and "-P $MQTT" not in text
    assert "$(seq 1 12)" in text and "$(seq 1 6)" in text  # the waits are bounded


def test_the_bt_profile_sql_equals_the_row_of_the_seed():
    """seed-dragon-fruit.sh loads platform/demo/bt-htx.sql; the base seed reads demo-cooperatives.ts: they must describe the same BT."""
    import re

    sql = (ROOT / "platform" / "demo" / "bt-htx.sql").read_text(encoding="utf-8")
    ts = (ROOT / "apps" / "web" / "prisma" / "demo-cooperatives.ts").read_text(encoding="utf-8")
    bt = ts[ts.index("id: 'htx_bt'"):]
    sql_values = re.search(r"values \('(\w+)', '(\w+)', '([^']+)', '([^']+)', '(\d+)', ARRAY\['([^']+)'\], '(\{\})'", sql)
    assert sql_values, sql
    id_, code, name, address, phone, crop, packs = sql_values.groups()
    field = lambda key: re.search(rf"{key}: '([^']+)'", bt).group(1)  # noqa: E731
    assert (id_, code, name, address, phone) == (field("id"), field("code"), field("name"), field("address"), field("phone"))
    assert f"cropTypes: ['{crop}']" in bt
    assert packs == "{}" and "enabledPacks: []" in bt


def run_seed_dragon(tmp_path, env_text, docker_refuses=True, password="s3cret-demo", web_up=True):
    """Runs the real seed-dragon-fruit.sh with a fake docker and a fake ./dxos; returns (process, recorded dxos argv)."""
    import os

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    refuse = "exit 1" if docker_refuses else "exit 0"
    (bin_dir / "docker").write_text(
        "#!/bin/sh\n"
        'case "$*" in\n'
        + ('' if web_up else '  *"ps -q --status running web"*) ;;\n')
        + '  *"ps -q --status running"*) echo cid ;;\n'
        f'  *"-e MQTT_PW"*) cat >/dev/null; {refuse} ;;\n'
        '  *seed-demo*) echo "seed-demo BT: orchards=4" ;;\n'
        "  *psql*) cat >/dev/null ;;\n"
        "esac\n"
    )
    (tmp_path / "dxos").write_text(f'#!/bin/sh\necho "$@" >>{tmp_path}/dxos.calls\n')
    env_file = tmp_path / "env.local"
    env_file.write_text(env_text)
    for exe in (bin_dir / "docker", tmp_path / "dxos"):
        exe.chmod(0o755)
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "SEED_DRAGON_DXOS": str(tmp_path / "dxos"),
           "SEED_DRAGON_ENV_FILE": str(env_file), "DEMO_PASSWORD": password}
    run = subprocess.run(["bash", str(SEED_DRAGON)], capture_output=True, text=True, env=env)
    calls = tmp_path / "dxos.calls"
    return run, calls.read_text().splitlines() if calls.exists() else []


def test_dragon_seed_skips_the_readings_and_exits_zero_without_a_bt_device(tmp_path):
    run, calls = run_seed_dragon(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa,ST:bbb\n")
    assert run.returncode == 0, run.stderr
    assert "Bỏ qua số đo MQTT của BT" in run.stdout and "BT:<mật khẩu>" in run.stdout
    assert calls[0] == "demo accounts --password s3cret-demo manager_bt officer_bt farmer_bt"
    assert any(c.startswith("install miniapps/dragon-fruit --htx BT") for c in calls)
    assert "s3cret-demo" not in run.stdout + run.stderr


def test_dragon_seed_skips_the_readings_when_the_broker_refuses_and_never_prints_the_password(tmp_path):
    run, _ = run_seed_dragon(tmp_path, "DXOS_MQTT_DEVICES=TC:aaa,BT:topsecret-broker\n")
    assert run.returncode == 0, run.stderr
    assert "broker từ chối" in run.stdout
    assert "topsecret-broker" not in run.stdout + run.stderr


def test_dragon_seed_stops_when_the_web_is_down(tmp_path):
    run, calls = run_seed_dragon(tmp_path, "DXOS_MQTT_DEVICES=BT:pw\n", web_up=False)
    assert run.returncode == 1 and "web chưa chạy" in run.stderr
    assert calls == []


def test_makefile_runs_the_dragon_seed_after_the_shrimp_seed_in_demo_up():
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "demo-seed-dragon-fruit" in makefile.split("\n.PHONY:", 1)[1].split("\n", 1)[0]
    assert "\ndemo-seed-dragon-fruit: gateway-sync\n\tbash platform/demo/seed-dragon-fruit.sh\n" in makefile
    recipe = makefile.split("\ndemo-up:", 1)[1].split("\n\n", 1)[0]
    assert recipe.index("$(MAKE) demo-seed-shrimp") < recipe.index("$(MAKE) demo-seed-dragon-fruit")


# --- the no-labs smoke (v2 phase 3, task 3) -----------------------------------------------------------------------------------------


def test_nolabs_smoke_is_the_last_step_of_the_platform_smoke_job_and_restores_the_web():
    script = TESTS / "smoke-nolabs.sh"
    assert script.stat().st_mode & 0o111
    text = script.read_text(encoding="utf-8")
    for needle in ('restart_web ""', "/api/agent/autopilot", "/api/agent/app-requests", "/api/mcp/tools", "trap restore_web EXIT", "LABS_BEFORE", "web_status_as", "chưa mở"):
        assert needle in text, needle
    # The user API is asked of the web with a session cookie: the gateway has no route for it and a bearer token is not read.
    assert "$GATEWAY" not in text and "Authorization: Bearer" not in text
    assert text.index('LABS_BEFORE="${DXOS_LABS-}"') < text.index("source docker/.env.local")  # read before the env file can change it
    # The web has no healthcheck: both restarts wait for /api/health (up to 60 s) before anything asks it.
    assert text.index("wait_web() {") < text.index("restart_web() {") and 'curl -sf -o /dev/null "${WEB:-http://localhost:3000}/api/health"' in text
    assert "seq 1 30" in text and "  wait_web\n}" in text and 'restart_web "" || fail' in text
    assert "smoke-nolabs.sh" not in (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    job = ci.split("\n  platform-smoke:", 1)[1].split("\n  browser-core:", 1)[0]
    steps = [line.split("run: ", 1)[1] for line in job.splitlines() if "run: " in line and "smoke" in line]
    assert steps[-1] == "bash platform/tests/smoke-nolabs.sh"
    assert job.index("smoke-outbox.sh") < job.index("smoke-nolabs.sh") < job.index("Docker Logs on Failure")


# --- A8, A11 and A12 left DXOS_LABS (v2.5 Batch 4, task 11) ----------------------------------------------------------------------------


def test_nolabs_smoke_keeps_the_mcp_route_frozen_and_opens_the_app_requests():
    text = (TESTS / "smoke-nolabs.sh").read_text(encoding="utf-8")
    assert 'assert_frozen /api/mcp/tools GET' in text
    assert 'assert_frozen /api/agent/app-requests' not in text
    assert "/api/agent/app-requests POST body" in text and "is open without labs" in text
    assert "/api/internal/staff/tasks" in text and "/api/internal/agent/strategy/inputs?season=" in text


def test_staff_smoke_has_a_care_part_that_cleans_its_task_rows():
    text = (TESTS / "smoke-staff.sh").read_text(encoding="utf-8")
    assert "Hái chè thửa P-TC-910" in text  # the staff-app part stays as it was
    for needle in ("platform.staff_tasks", "care.complaint", "/api/staff-tasks?scope=mine", "/done", "approve_by_telegram"):
        assert needle in text, needle
    cleanup = text.split("staff_cleanup() {", 1)[1].split("\n}\n", 1)[0]
    assert "delete from platform.staff_tasks" in cleanup
    assert cleanup.index("delete from platform.staff_tasks") < cleanup.index("delete from platform.agent_proposals")


def test_strategy_smoke_plans_for_a_cooperative_without_tea():
    text = (TESTS / "smoke-strategy.sh").read_text(encoding="utf-8")
    assert "shrimp-farm.harvest_kg" in text and "client_token ST" in text
    assert "app_shrimp_farm.harvests" in text and "NO_USABLE_GOALS" not in text
    assert "htx_code='ST'" in text.split("strategy_cleanup() {", 1)[1].split("\n}\n", 1)[0]


def test_builder_smoke_asserts_the_reuse_gate_and_ci_drops_labs_from_the_builder_job():
    assert "g->>'name' = 'reuse'" in (TESTS / "smoke-builder.sh").read_text(encoding="utf-8")
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    job = ci.split("builder-smoke:", 1)[1].split("steps:", 1)[0]
    assert "DXOS_LABS" not in job
    assert "DXOS_LABS: '1'" in ci.split("\n  platform-smoke:", 1)[1].split("\n  browser-core:", 1)[0]  # MCP is still exercised there


# --- the event box smoke (v2 phase 2, task 5) ----------------------------------------------------------------------------------------

SMOKE_OUTBOX = ROOT / "platform" / "tests" / "smoke-outbox.sh"


def test_outbox_smoke_parses_is_executable_and_covers_the_brief():
    assert subprocess.run(["bash", "-n", str(SMOKE_OUTBOX)], capture_output=True, text=True).returncode == 0
    assert SMOKE_OUTBOX.stat().st_mode & 0o111
    text = code_of(SMOKE_OUTBOX)
    for needle in ("./dxos events subscribe", "./dxos events list", "tea.leaf_ticket.created", "core.outbox_failures",
                   "platform.system_alerts", "/api/internal/agent/events", "/api/internal/agent/events/ack",
                   "DXOS_OUTBOX_ALLOWED_HOSTS", "--no-deps --force-recreate dxos-outbox", "docker rm -f -v", "docker stop", "docker start",
                   "'$EVIL'", "reject_status\": 422", "attempts = 3", "stub_outbox.py", "AGENT_WAS_ENABLED_TC", "SAVED_CURSORS", "AGENTS_TOUCHED"):
        assert needle in text, needle
    assert "trap cleanup EXIT" in text and 'DXOS_OUTBOX_ALLOWED_HOSTS="" ' in text  # the default list comes back on every exit path
    # The state to restore is saved before anything can fail (before the trap, the stub and the first call), not at step 8.
    assert text.index("SAVED_CURSORS=") < text.index("trap cleanup EXIT") < text.index("kc_wait")
    assert text.index("SAVED_CURSORS=") < text.index("AGENTS_TOUCHED=1")
    assert "set -x" not in text


def test_outbox_smoke_households_have_distinct_phones_that_no_other_script_uses():
    """households.phone is unique across cooperatives: the TC and the LB household of the smoke must not share one (CI failed on that)."""
    import re

    text = code_of(SMOKE_OUTBOX)
    phones = re.findall(r"\[(?:tc|lb)\]=(0\d{9})", text)
    assert len(phones) == 2 and len(set(phones)) == 2, phones
    assert "'${PHONE[$low]}'" in text and "0900000098" not in text  # the insert uses the table, no literal left over
    others = "".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "platform").rglob("*")) if p.suffix in {".sh", ".sql", ".py"} and p != SMOKE_OUTBOX and p.name != "test_smoke_scripts.py")
    others += (ROOT / "apps" / "web" / "prisma" / "seed.ts").read_text(encoding="utf-8")
    for phone in phones:
        assert phone not in others, phone


def test_outbox_smoke_runs_in_the_platform_smoke_job_after_the_web_starts_and_is_not_part_of_the_agentic_smoke():
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    job = ci.split("\n  platform-smoke:", 1)[1].split("\n  browser-core:", 1)[0]
    assert job.index("run: make web-up") < job.index("run: bash platform/tests/smoke-outbox.sh")
    assert "smoke-outbox.sh" not in (ROOT / "platform" / "tests" / "smoke-agentic.sh").read_text(encoding="utf-8")
    units = ci.split("\n  platform-units:", 1)[1].split("\n  platform-smoke:", 1)[0]
    assert "cd platform/outbox && go vet ./... && go test ./..." in units and "platform/outbox/go.sum" in units


def test_care_smoke_runs_last_in_the_agentic_smoke_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-intake.sh") < text.index("source platform/tests/smoke-care.sh") < text.index('echo "agentic smoke passed"')
    # smoke-apps.sh counts the PASS lines of make platform-smoke, so the care checks must not run there.
    assert "smoke-care.sh" not in (TESTS / "smoke-platform.sh").read_text(encoding="utf-8")


def test_care_smoke_defines_each_helper_before_its_first_use():
    import re
    text = "\n".join(line for line in (TESTS / "smoke-care.sh").read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))
    names = re.findall(r"^(care_\w+)\(\) \{", text, re.M)
    assert "care_web" in names and "care_cleanup" in names
    for name in names:
        assert text.index(name) == text.index(f"{name}() {{"), name


def test_money_smoke_runs_after_care_and_stays_out_of_the_platform_count():
    text = (TESTS / "smoke-agentic.sh").read_text(encoding="utf-8")
    assert text.index("source platform/tests/smoke-care.sh") < text.index("source platform/tests/smoke-money.sh") < text.index('echo "agentic smoke passed"')
    assert "smoke-money.sh" not in (TESTS / "smoke-platform.sh").read_text(encoding="utf-8")


def test_money_smoke_defines_each_helper_before_its_first_use_and_chains_the_care_cleanup():
    import re
    raw = (TESTS / "smoke-money.sh").read_text(encoding="utf-8")
    text = "\n".join(line for line in raw.splitlines() if not line.lstrip().startswith("#"))
    names = re.findall(r"^(mm_\w+|money_cleanup)\(\) \{", text, re.M)
    assert {"mm_app", "mm_deliver", "mm_read", "mm_web_token", "mm_direct_grant", "money_cleanup"} <= set(names)
    for name in names:
        assert text.index(name) == text.index(f"{name}() {{"), name
    # The trap of smoke-care is replaced, so its cleanup must follow the smoke's own.
    assert "trap 'money_cleanup; care_cleanup; intake_cleanup;" in text


def test_money_smoke_covers_the_seven_steps_of_the_spec():
    text = (TESTS / "smoke-money.sh").read_text(encoding="utf-8")
    for needle in ("ticket:$MM_T1:confirmed", "ticket:$MM_T1:voided", "LOAN_DISBURSEMENT", "app.coop-finance.loan.remind",
                   "app.coop-ledger.settlement.issue", "edited_payload", "SETTLEMENT_OFFSET", "loan-balance", "audit.verify_chain()",
                   "batch-decision", "not_eligible", "X-Dxos-Outbox-Secret"):
        assert needle in text, needle
    # Every step has an assertion of its own.
    for step in ("(1)", "(2)", "(3)", "(4)", "(5)", "(6)", "(7)"):
        assert step in text, step


def test_ci_gives_the_platform_smoke_an_outbox_secret_and_the_go_tests_a_postgres():
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    smoke = ci.split("\n  platform-smoke:", 1)[1].split("\n  browser-core:", 1)[0]
    assert "DXOS_OUTBOX_SECRET:" in smoke
    units = ci.split("\n  platform-units:", 1)[1].split("\n  platform-smoke:", 1)[0]
    assert "postgres:16-alpine" in units
    for name in ("DRAGON_TEST_DB_URL", "FINANCE_TEST_DB_URL", "LEDGER_TEST_DB_URL"):
        assert name in units, name


def test_money_smoke_uses_the_web_client_token_for_user_mode_core_calls_and_restores_the_grant():
    text = (TESTS / "smoke-money.sh").read_text(encoding="utf-8")
    # The member's confirm audits through the core with the forwarded token, which must come from nextjs-web.
    assert 'MM_AS_WEB=1 mm_app smoke_farmer_tc POST "/apps/coop-finance/deliveries/$MM_DELIVERY/confirm"' in text
    assert "client_id=nextjs-web" in text and "KEYCLOAK_CLIENT_SECRET" in text
    assert text.index("mm_direct_grant true") < text.index("MM_AS_WEB=1 mm_app")
    cleanup = text.split("money_cleanup() {", 1)[1].split("\n}\n", 1)[0]
    assert "mm_direct_grant false" in cleanup
