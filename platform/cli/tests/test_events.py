# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import os
import re
import subprocess
from pathlib import Path

import psycopg
import pytest

from dxos_cli import outbox
from dxos_cli.__main__ import main

from conftest import INIT_DIR

DXOS = Path(__file__).resolve().parents[3] / "dxos"
URL = "http://n8n:5678/webhook/outbox-notification"


@pytest.fixture
def conn(pg_url, monkeypatch):
    """The event box tables (made by 15-core-outbox.sql once Prisma has migrated) and no subscription."""
    monkeypatch.setenv("DXOS_DB_URL", pg_url)
    monkeypatch.delenv("DXOS_OUTBOX_ALLOWED_HOSTS", raising=False)
    with psycopg.connect(pg_url, autocommit=True) as c:
        # The script runs only after Prisma migrated (psql meta-commands); psycopg cannot run those, so apply the part they guard.
        script = (INIT_DIR / "15-core-outbox.sql").read_text(encoding="utf-8")
        c.execute(script.split("\\if :migrated\n", 1)[1].rsplit("\\endif", 1)[0])
        c.execute("DELETE FROM core.outbox_subscriptions")
        c.execute("DELETE FROM core.outbox_cursors")
        c.execute("DELETE FROM core.outbox_failures")
        yield c


@pytest.mark.parametrize("name", ["n8n-notifications", "ab", "a" + "b" * 40])
def test_valid_names(name):
    outbox.check_name(name)


@pytest.mark.parametrize("name", ["", "a", "A-b", "1abc", "-abc", "ab_c", "ab c", "a" * 42, "ab;drop"])
def test_invalid_names(name):
    with pytest.raises(outbox.OutboxError):
        outbox.check_name(name)


@pytest.mark.parametrize("pattern", ["core.notification.created", "tea.leaf_ticket.created", "core.*", "app.shrimp-farm.*", "app.shrimp.pond.*"])
def test_valid_patterns(pattern):
    outbox.check_pattern(pattern)


@pytest.mark.parametrize("pattern", ["", "*", "core*", "core.", ".core", "Core.x", "core.*.created", "core.x.y.z.w", "core.%", "core.x*", "core x"])
def test_invalid_patterns(pattern):
    with pytest.raises(outbox.OutboxError):
        outbox.check_pattern(pattern)


@pytest.mark.parametrize("url", [URL, "http://web:3000/api/x", "http://web/y", "http://N8N:5678/x", "http://Web/y"])
def test_allowed_targets(url):
    outbox.check_target(url)


@pytest.mark.parametrize("url", [
    "https://n8n:5678/x", "http://example.com/x", "http://169.254.169.254/latest", "http://localhost:3000/x",
    "http://n8n.evil.com/x", "http://user:pw@n8n:5678/x", "http://n8n@evil.com/x", "http://evil.com#@n8n/x",
    "http:///x", "", "n8n:5678/x", "ftp://n8n/x", "http://n8n:notaport/x", "http://n8n:5678/x y",
])
def test_refused_targets(url):
    with pytest.raises(outbox.OutboxError):
        outbox.check_target(url)


def test_the_operator_can_widen_the_list_with_the_environment(monkeypatch):
    monkeypatch.setenv("DXOS_OUTBOX_ALLOWED_HOSTS", "n8n, web,Stub-1")
    outbox.check_target("http://stub-1:8080/x")
    outbox.check_target("http://STUB-1:8080/x")
    with pytest.raises(outbox.OutboxError):
        outbox.check_target("http://stub-2:8080/x")


def test_subscribe_writes_the_subscription_and_a_cursor_after_the_newest_event(conn):
    conn.execute("INSERT INTO core.outbox (topic) VALUES ('core.old.event')")
    newest = conn.execute("SELECT max(id) FROM core.outbox").fetchone()[0]
    outbox.subscribe(conn, "n8n-notifications", "core.notification.created", URL)
    assert conn.execute("SELECT name, topic_pattern, target_url, enabled FROM core.outbox_subscriptions").fetchall() == [
        ("n8n-notifications", "core.notification.created", URL, True)]
    # The history is not replayed to a new subscriber.
    assert conn.execute("SELECT last_id, attempts FROM core.outbox_cursors WHERE consumer = 'n8n-notifications'").fetchone() == (newest, 0)
    # The position is the pair (txid, id) of that newest settled event.
    assert conn.execute("SELECT c.last_txid = o.txid FROM core.outbox_cursors c JOIN core.outbox o ON o.id = c.last_id"
                        " WHERE c.consumer = 'n8n-notifications'").fetchone() == (True,)


def test_a_new_subscription_on_an_empty_box_starts_at_the_beginning(conn):
    # No event yet: position (0, 0), so the first event ever written is delivered.
    conn.execute("ALTER TABLE core.outbox DISABLE TRIGGER core_outbox_append_only")
    try:
        conn.execute("DELETE FROM core.outbox")
    finally:
        conn.execute("ALTER TABLE core.outbox ENABLE TRIGGER core_outbox_append_only")
    outbox.subscribe(conn, "hook-empty", "core.*", URL)
    assert conn.execute("SELECT last_id, last_txid::text FROM core.outbox_cursors WHERE consumer = 'hook-empty'").fetchone() == (0, "0")


def test_subscribe_again_updates_the_row_and_keeps_the_cursor(conn):
    outbox.subscribe(conn, "hook-a", "core.*", URL)
    conn.execute("UPDATE core.outbox_cursors SET last_id = 41 WHERE consumer = 'hook-a'")
    outbox.subscribe(conn, "hook-a", "core.*", URL)  # make up-workflow runs it every time: no change, no error
    outbox.subscribe(conn, "hook-a", "tea.*", "http://web:3000/x")
    assert conn.execute("SELECT topic_pattern, target_url FROM core.outbox_subscriptions").fetchall() == [("tea.*", "http://web:3000/x")]
    assert conn.execute("SELECT last_id FROM core.outbox_cursors WHERE consumer = 'hook-a'").fetchone() == (41,)


def test_a_refused_subscription_writes_nothing(conn):
    for args in [("Bad Name", "core.*", URL), ("hook-a", "core*", URL), ("hook-a", "core.*", "http://example.com/x")]:
        with pytest.raises(outbox.OutboxError):
            outbox.subscribe(conn, *args)
    assert conn.execute("SELECT count(*) FROM core.outbox_subscriptions").fetchone() == (0,)
    assert conn.execute("SELECT count(*) FROM core.outbox_cursors").fetchone() == (0,)


def test_unsubscribe_removes_the_subscription_and_its_cursor_but_not_other_consumers(conn):
    outbox.subscribe(conn, "hook-a", "core.*", URL)
    outbox.subscribe(conn, "hook-b", "core.*", URL)
    conn.execute("INSERT INTO core.outbox_cursors (consumer, last_id) VALUES ('agent:TC', 5)")
    outbox.unsubscribe(conn, "hook-a")
    assert conn.execute("SELECT name FROM core.outbox_subscriptions").fetchall() == [("hook-b",)]
    assert {r[0] for r in conn.execute("SELECT consumer FROM core.outbox_cursors")} == {"hook-b", "agent:TC"}
    with pytest.raises(outbox.OutboxError):
        outbox.unsubscribe(conn, "hook-a")


def test_list_shows_position_retry_state_and_failures(conn):
    assert outbox.list_lines(conn) == []
    outbox.subscribe(conn, "hook-a", "core.*", URL)
    conn.execute("UPDATE core.outbox_cursors SET last_id = 12, attempts = 2, last_error = 'HTTP 503' WHERE consumer = 'hook-a'")
    conn.execute("INSERT INTO core.outbox_failures (consumer, outbox_id, attempts, error_class, status_code) VALUES ('hook-a', 9, 3, 'permanent', 422)")
    assert outbox.list_lines(conn) == [f"hook-a\tcore.*\t{URL}\ton\tlast_id=12\tattempts=2\tfailures=1\tHTTP 503"]


def test_main_events_commands(conn, capsys):
    assert main(["events", "subscribe", "hook-a", "core.*", URL]) == 0
    assert main(["events", "list"]) == 0
    assert "hook-a\tcore.*" in capsys.readouterr().out
    assert main(["events", "subscribe", "hook-a", "core.*", "http://example.com/x"]) == 1
    assert "danh sách cho phép" in capsys.readouterr().err
    assert main(["events", "unsubscribe", "hook-a"]) == 0
    assert main(["events", "unsubscribe", "hook-a"]) == 1


def test_dxos_script_dispatches_events_with_the_right_argument_counts():
    text = DXOS.read_text()
    assert "events <subscribe|unsubscribe|list>" in text
    body = re.search(r"^  events\)\n(.*?cli events \"\$subcmd\" \"\$@\") ;;", text, re.S | re.M).group(1)
    assert "subscribe) [ $# -eq 3 ] || usage" in body and "unsubscribe) [ $# -eq 1 ] || usage" in body and "list) [ $# -eq 0 ] || usage" in body
    assert 'cli events "$subcmd" "$@"' in body
