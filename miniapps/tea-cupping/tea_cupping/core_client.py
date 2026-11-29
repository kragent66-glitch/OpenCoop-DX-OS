# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Lô hàng và tên HTX lấy từ lõi qua gateway, bằng token của chính người dùng và vai trò của họ (chỉ đọc)."""
import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

# The only core service the app's network reaches; Hasura filters lots by the token's htx_code and role
# (a farmer gets only the lots that contain their own parcels).
GRAPHQL_URL = "http://apisix:9081/api/data/graphql"
LOTS_QUERY = ("query { lots(order_by: { created_at: desc }, limit: 200) { id lot_code commodity quality_grade "
              "harvest_date total_weight_kg actual_weight_kg status created_at } }")
FARMER_LOTS_QUERY = "query { lots(order_by: { created_at: desc }, limit: 200) { id lot_code commodity harvest_date } }"
HTX_QUERY = "query { htx_profiles { name } }"
# The agent role reads only id, status and dates of a lot (no lot code): enough to see which new lots have no session.
AGENT_LOTS_QUERY = "query { lots(order_by: { created_at: desc }, limit: 50) { id status created_at } }"
VN_TZ = timezone(timedelta(hours=7))
TIMEOUT_S = 5


class CoreError(Exception):
    pass


@dataclass(frozen=True)
class Lot:
    id: str
    lot_code: str
    commodity: str
    quality_grade: str
    harvest_date: date | None
    weight_kg: Decimal | None  # the weighed amount when known, else the packed total
    status: str


def _query(authorization: str, role: str, query: str) -> dict:
    request = urllib.request.Request(
        GRAPHQL_URL, data=json.dumps({"query": query}).encode(), method="POST",
        headers={"Authorization": authorization, "Content-Type": "application/json", "x-hasura-role": role})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            body = json.loads(reply.read())
        if body.get("errors"):
            raise CoreError(str(body["errors"])[:200])
        return body["data"]
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:  # URLError and timeouts are OSError
        raise CoreError(str(exc)) from exc


def _day(value) -> date | None:
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _kg(value) -> Decimal | None:
    try:
        return Decimal(str(value)) if value is not None else None
    except InvalidOperation:
        return None


def _lots(authorization: str, role: str, query: str) -> list[Lot]:
    try:
        rows = _query(authorization, role, query)["lots"]
        return [Lot(id=str(r["id"]), lot_code=str(r["lot_code"]), commodity=str(r.get("commodity") or ""),
                    quality_grade=str(r.get("quality_grade") or ""), harvest_date=_day(r.get("harvest_date")),
                    weight_kg=_kg(r.get("actual_weight_kg") if r.get("actual_weight_kg") is not None else r.get("total_weight_kg")),
                    status=str(r.get("status") or "")) for r in rows]
    except (KeyError, TypeError, AttributeError) as exc:
        raise CoreError(str(exc)) from exc


def list_lots(authorization: str, role: str) -> list[Lot]:
    return _lots(authorization, role, LOTS_QUERY)


def farmer_lots(authorization: str) -> list[Lot]:
    return _lots(authorization, "farmer", FARMER_LOTS_QUERY)


def htx_name(authorization: str, role: str) -> str:
    try:
        return str(_query(authorization, role, HTX_QUERY)["htx_profiles"][0]["name"])
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise CoreError(str(exc)) from exc


@dataclass(frozen=True)
class AgentLot:
    id: str
    status: str
    created_on: date | None  # Vietnam date


def _vn_day(value) -> date | None:
    """A Hasura timestamp (UTC, with or without an offset) as the date in Vietnam."""
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(VN_TZ).date()


def agent_lots(authorization: str) -> list[AgentLot]:
    """The newest lots of the agent token's HTX, as the agent role sees them."""
    try:
        rows = _query(authorization, "agent", AGENT_LOTS_QUERY)["lots"]
        return [AgentLot(id=str(r["id"]), status=str(r.get("status") or ""), created_on=_vn_day(r.get("created_at")))
                for r in rows]
    except (KeyError, TypeError, AttributeError) as exc:
        raise CoreError(str(exc)) from exc
