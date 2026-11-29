# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Đọc lõi qua gateway, bằng token và vai trò của người gọi. Lỗi nào cũng thành None: lõi hỏng không làm hỏng trang.

Cột của lõi do Prisma tạo: DateTime không có @db.* là timestamp(3) không múi giờ, lưu giờ UTC (lots.created_at,
fresh_leaf_tickets.weighed_at), nên biến GraphQL là `timestamp`; processing_batches.processed_on là `date`.
"""
import json
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime

GRAPHQL_URL = "http://apisix:9081/api/data/graphql"
TIMEOUT_S = 5
LOT_LIMIT = 10000


@dataclass(frozen=True)
class Lot:
    lot_code: str
    created_at: datetime  # UTC, naive


def _post(authorization: str, role: str, query: str, variables: dict | None = None) -> dict | None:
    request = urllib.request.Request(
        GRAPHQL_URL, data=json.dumps({"query": query, "variables": variables or {}}).encode(), method="POST",
        headers={"Authorization": authorization, "Content-Type": "application/json", "x-hasura-role": role})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            data = json.loads(reply.read())["data"]
        return data if isinstance(data, dict) else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):  # URLError and timeouts are OSError
        return None


def _stamp(since_utc: datetime) -> str:
    return since_utc.strftime("%Y-%m-%dT%H:%M:%S")  # no suffix: the column has no zone


def read_htx_name(authorization: str, role: str) -> str | None:
    data = _post(authorization, role, "query { htx_profiles { name } }")
    try:
        name = data["htx_profiles"][0]["name"] if data else None
    except (KeyError, IndexError, TypeError):
        return None
    return name if isinstance(name, str) and name else None


def read_lots_since(authorization: str, role: str, since_utc: datetime) -> list[Lot] | None:
    query = ("query($since: timestamp!) { lots(where: {created_at: {_gte: $since}}, order_by: {created_at: desc}, "
             f"limit: {LOT_LIMIT}) {{ lot_code created_at }} }}")
    data = _post(authorization, role, query, {"since": _stamp(since_utc)})
    try:
        return [Lot(str(row["lot_code"]), datetime.fromisoformat(row["created_at"]).replace(tzinfo=None))
                for row in data["lots"]] if data else None
    except (KeyError, TypeError, ValueError):
        return None


def read_production_today(authorization: str, start_utc: datetime, day: date) -> tuple[int, int, int] | None:
    """(lots, weighing tickets, processing batches) of one Vietnamese day, with the agent's own token."""
    query = ("query($s: timestamp!, $d: date!) { lots(where: {created_at: {_gte: $s}}) { id } "
             "fresh_leaf_tickets(where: {weighed_at: {_gte: $s}}) { id } "
             "processing_batches(where: {processed_on: {_eq: $d}}) { id } }")
    data = _post(authorization, "agent", query, {"s": _stamp(start_utc), "d": day.isoformat()})
    try:
        return (len(data["lots"]), len(data["fresh_leaf_tickets"]), len(data["processing_batches"])) if data else None
    except (KeyError, TypeError):
        return None
