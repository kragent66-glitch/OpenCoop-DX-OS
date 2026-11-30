# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Đăng ký nơi nhận sự kiện của hộp sự kiện (core.outbox_subscriptions), cho ./dxos events.

One row per call, so there is no journal: the subscription and its cursor are written in one transaction. The target
allow-list is the same one dxos-outbox applies again before every send (DXOS_OUTBOX_ALLOWED_HOSTS, operator-only, default
n8n and web). Every value goes to the database as a parameter.
"""
import os
import re
from urllib.parse import urlsplit

import psycopg

NAME_RE = re.compile(r"[a-z][a-z0-9-]{1,40}")
_SEGMENT = r"[a-z][a-z0-9_-]*"
# An exact topic (core.emit_event's shape: two to four segments) or a prefix of one or more segments ending in '.*'.
TOPIC_RE = re.compile(rf"{_SEGMENT}(\.{_SEGMENT}){{1,3}}")
PREFIX_RE = re.compile(rf"{_SEGMENT}(\.{_SEGMENT}){{0,2}}\.\*")
DEFAULT_ALLOWED_HOSTS = ("n8n", "web")


class OutboxError(ValueError):
    pass


def allowed_hosts() -> set[str]:
    hosts = {h.strip().lower() for h in os.environ.get("DXOS_OUTBOX_ALLOWED_HOSTS", "").split(",") if h.strip()}
    return hosts or set(DEFAULT_ALLOWED_HOSTS)


def check_name(name: str) -> None:
    if not NAME_RE.fullmatch(name):
        raise OutboxError(f"Tên đăng ký '{name}' không hợp lệ: chữ thường, số và dấu gạch ngang, bắt đầu bằng chữ, 2 đến 41 ký tự")


def check_pattern(pattern: str) -> None:
    if not (TOPIC_RE.fullmatch(pattern) or PREFIX_RE.fullmatch(pattern)):
        raise OutboxError(f"Mẫu chủ đề '{pattern}' không hợp lệ: một chủ đề đầy đủ (core.notification.created) hoặc tiền tố kết thúc bằng .* (core.*)")


def check_target(url: str) -> None:
    allowed = allowed_hosts()
    try:
        parts = urlsplit(url)
        port = parts.port  # raises ValueError on a bad port
        host = parts.hostname
    except ValueError as exc:
        raise OutboxError(f"Địa chỉ đích không hợp lệ: {exc}") from exc
    if (parts.scheme != "http" or parts.username is not None or parts.password is not None or not host
            or any(c.isspace() or ord(c) < 32 for c in url)):
        raise OutboxError("Địa chỉ đích phải có dạng http://<máy>[:cổng]/<đường dẫn>, không có tài khoản, trong mạng nội bộ")
    if host not in allowed:
        raise OutboxError(f"Máy '{host}' không nằm trong danh sách cho phép ({', '.join(sorted(allowed))})")
    del port


def subscribe(conn: psycopg.Connection, name: str, pattern: str, url: str) -> None:
    """Add or update a subscription. A new one starts after the newest event (no history replay); an existing cursor is kept."""
    check_name(name)
    check_pattern(pattern)
    check_target(url)
    with conn.transaction():
        conn.execute(
            """INSERT INTO core.outbox_subscriptions (name, topic_pattern, target_url) VALUES (%s, %s, %s)
               ON CONFLICT (name) DO UPDATE SET topic_pattern = EXCLUDED.topic_pattern, target_url = EXCLUDED.target_url, enabled = true""",
            (name, pattern, url))
        # After the newest settled event (below the oldest running transaction): nothing still in flight is passed.
        conn.execute(
            """INSERT INTO core.outbox_cursors (consumer, last_txid, last_id)
               SELECT %s, coalesce(n.txid, '0'::xid8), coalesce(n.id, 0) FROM (SELECT 1) one
               LEFT JOIN LATERAL (SELECT txid, id FROM core.outbox WHERE txid < pg_snapshot_xmin(pg_current_snapshot())
                                  ORDER BY txid DESC, id DESC LIMIT 1) n ON true
               ON CONFLICT (consumer) DO NOTHING""", (name,))


def unsubscribe(conn: psycopg.Connection, name: str) -> None:
    """Remove the subscription and its cursor; the failures it recorded stay."""
    check_name(name)
    with conn.transaction():
        removed = conn.execute("DELETE FROM core.outbox_subscriptions WHERE name = %s", (name,)).rowcount
        conn.execute("DELETE FROM core.outbox_cursors WHERE consumer = %s", (name,))
    if not removed:
        raise OutboxError(f"Không có đăng ký '{name}'")


def list_lines(conn: psycopg.Connection) -> list[str]:
    rows = conn.execute(
        """SELECT s.name, s.topic_pattern, s.target_url, s.enabled, coalesce(c.last_id, 0), coalesce(c.attempts, 0),
                  (SELECT count(*) FROM core.outbox_failures f WHERE f.consumer = s.name), coalesce(c.last_error, '')
           FROM core.outbox_subscriptions s LEFT JOIN core.outbox_cursors c ON c.consumer = s.name ORDER BY s.name""").fetchall()
    return [f"{n}\t{p}\t{u}\t{'on' if e else 'off'}\tlast_id={i}\tattempts={a}\tfailures={f}\t{err}".rstrip("\t") for n, p, u, e, i, a, f, err in rows]
