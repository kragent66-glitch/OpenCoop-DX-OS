# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
# Copied by make appkit-sync from platform/appkit/appkit.py. Edit the original.
"""Python helpers shared by the mini-apps: paging, safe query parameters, Vietnamese formats, CSV, chart widths."""
import base64
import csv
import hmac
import inspect
import io
import json
import logging
import os
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Iterable, Sequence
from urllib.parse import unquote
from zoneinfo import ZoneInfo

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, Response
from starlette.routing import get_route_path

PAGE_SIZE = 25
VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_INT = re.compile(r"-?[0-9]+")
ROLES = ("farmer", "officer", "accountant", "manager", "agent")
ACTOR_CLIENT = "dxos-apps-actor"  # the web's executor: only its token may carry the X-DXOS-Acting-* headers
ACTING_ROLES = ("manager", "officer")
CHECK_ROLES = ("farmer", "officer", "accountant", "manager")  # every role of the manifest; a plugin check runs as any of them
_REQUESTED_AT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z")
_ACTING_HTX = re.compile(r"[A-Za-z0-9_-]{1,20}")


GATEWAY_HEADER = b"x-dxos-app-gateway"
GATEWAY_SECRET_ENV = "DXOS_APP_GATEWAY_SECRET"
_missing_logged = False


class _GatewayGuard:
    """Refuse (403) every request that did not come through APISIX, which sets X-Dxos-App-Gateway to this app's secret.

    Only GET /healthz stays open, for the Docker healthcheck. Without the env var every other request is refused.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and not self._allowed(scope):
            return await PlainTextResponse("Forbidden", status_code=403)(scope, receive, send)
        await self.app(scope, receive, send)

    @staticmethod
    def _allowed(scope) -> bool:
        global _missing_logged
        if scope["method"] == "GET" and get_route_path(scope) == "/healthz":
            return True
        secret = os.environ.get(GATEWAY_SECRET_ENV, "")
        if not secret:
            if not _missing_logged:
                _missing_logged = True
                logging.getLogger("appkit").error("%s is not set: refusing every request except /healthz", GATEWAY_SECRET_ENV)
            return False
        given = next((v for k, v in scope["headers"] if k == GATEWAY_HEADER), b"")
        return hmac.compare_digest(given, secret.encode())


def require_gateway(app) -> None:
    """Install the guard on a FastAPI/Starlette app, before its routes are used (call it right after creating the app)."""
    app.add_middleware(_GatewayGuard)


@dataclass(frozen=True)
class Page:
    number: int
    size: int
    total: int

    @property
    def pages(self) -> int:
        return max(1, -(-self.total // self.size))

    @property
    def offset(self) -> int:
        return (self.number - 1) * self.size

    @property
    def has_prev(self) -> bool:
        return self.number > 1

    @property
    def has_next(self) -> bool:
        return self.number < self.pages


def parse_int(raw: str | None, low: int, high: int) -> int | None:
    """An integer in [low, high], or None for anything else (missing, text, out of range)."""
    if raw is None or not _INT.fullmatch(raw):
        return None
    value = int(raw)
    return value if low <= value <= high else None


def page_of(raw: str | None, total: int, size: int = PAGE_SIZE) -> Page:
    """A page that always exists: missing or invalid -> 1, beyond the end -> the last page."""
    last = max(1, -(-total // size))
    number = parse_int(raw, 1, 10**9) or 1
    return Page(min(number, last), size, total)


def parse_date(raw: str | None) -> date | None:
    """Exactly YYYY-MM-DD (ASCII digits) and a real calendar day, else None."""
    if raw is None or not _DATE.fullmatch(raw):
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def like_pattern(q: str) -> str:
    """For `ILIKE %s ESCAPE '\\'`: the text is matched literally, never as wildcards."""
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _group(digits: str) -> str:
    return f"{int(digits):,}".replace(",", ".")


def money(vnd: int) -> str:
    return f"{_group(str(abs(vnd)))} ₫" if vnd >= 0 else f"-{_group(str(-vnd))} ₫"


def number(value, digits: int = 1) -> str:
    """12.50 -> '12,5'; 8 -> '8': dot for thousands, comma for decimals, no trailing zeros."""
    exact = Decimal(value).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    whole, _, frac = f"{abs(exact):f}".partition(".")
    text = _group(whole) + ("," + frac.rstrip("0") if frac.rstrip("0") else "")
    return "-" + text if exact < 0 else text


def vn_date(value: date | datetime) -> str:
    if isinstance(value, datetime) and value.tzinfo:
        value = value.astimezone(VN_TZ)
    return value.strftime("%d/%m/%Y")


def vn_datetime(value: datetime) -> str:
    return value.astimezone(VN_TZ).strftime("%d/%m/%Y %H:%M")


@dataclass(frozen=True)
class ChartRow:
    label: str
    value: str
    percent: int


def chart_rows(pairs: Sequence[tuple[str, Decimal | int]], fmt=number) -> list[ChartRow]:
    """Bar widths as a percent of the largest value; all zero -> 0 for every row."""
    top = max((v for _, v in pairs), default=0)
    return [ChartRow(label, fmt(v), round(v * 100 / top) if top > 0 and v > 0 else 0) for label, v in pairs]


def csv_filename(app_id: str, htx_code: str, name: str, day: date) -> str:
    def slug(text: str) -> str:
        ascii_text = unicodedata.normalize("NFKD", text.replace("đ", "d").replace("Đ", "D")).encode("ascii", "ignore").decode()
        return re.sub(r"[^A-Za-z0-9]+", "-", ascii_text).strip("-") or "x"

    return f"{slug(app_id)}-{slug(htx_code)}-{slug(name)}-{day.isoformat()}.csv"


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        return str(value)
    text = str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def csv_response(filename: str, header: Sequence[str], rows: Iterable[Sequence]) -> Response:
    """UTF-8 with BOM (Excel reads Vietnamese), CRLF, a download; text cells that look like formulas get a leading '."""
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow([_cell(h) for h in header])
    for row in rows:
        writer.writerow([_cell(c) for c in row])
    return Response(
        ("﻿" + out.getvalue()).encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"content-disposition": f'attachment; filename="{filename}"'},
    )


def shell_url(role: str, app_id: str, path: str = "/") -> str:
    """The web page that frames the app, for a link back out of a print page: /manager/apps/tea-shop/orders."""
    return f"/{role}/apps/{app_id}{path}"


@dataclass(frozen=True)
class RequestedBy:
    """Who asked for the draft an actor token carries out: the sender, not the approver."""

    sub: str
    name: str
    role: str
    at: str


@dataclass(frozen=True)
class Claims:
    sub: str
    name: str
    htx_code: str
    roles: tuple[str, ...]
    requested_by: RequestedBy | None = None


def _requested_by(given: dict) -> RequestedBy | None:
    """The four X-DXOS-Requested-* headers (actor v2), or None unless every one is valid."""
    sub, role, at = (given.get(f"x-dxos-requested-{n}", "") for n in ("by-sub", "by-role", "at"))
    raw = given.get("x-dxos-requested-by-name", "")
    if re.search(r"%(?![0-9A-Fa-f]{2})", raw):  # a malformed escape: refuse it, as the Go helper does
        return None
    try:
        name = unquote(raw, errors="strict")
        stamp = datetime.fromisoformat(at) if _REQUESTED_AT.fullmatch(at) else None
    except ValueError:  # bad UTF-8 in the name, or a date that is not a calendar day
        return None
    if not sub or len(sub) > 128 or not name or len(name) > 200 or role not in CHECK_ROLES or stamp is None:
        return None
    return RequestedBy(sub=sub, name=name, role=role, at=at)


def read_claims(authorization: str | None, headers=None, check: bool = False) -> Claims | None:
    """The caller's claims from the bearer token, which APISIX already verified (no signature check here).

    A token of the dxos-apps-actor client carries no person: it is replaced by the approver named in the three
    X-DXOS-Acting-* headers (role manager or officer only; any role of the manifest when `check` is true, for a plugin
    check route), or refused when they are not all valid. When the four X-DXOS-Requested-* headers are all valid too,
    `requested_by` names the sender of the draft. The headers are ignored next to any other token, so a forged header
    never changes who the caller is.
    """
    if not authorization or not authorization.startswith("Bearer "):
        return None
    try:
        payload = authorization.removeprefix("Bearer ").split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("sub"), str) or not data["sub"]:
        return None
    if data.get("azp") == ACTOR_CLIENT:
        given = {k.lower(): v for k, v in (headers or {}).items()}
        sub, acting_role, htx = (given.get(f"x-dxos-acting-{n}", "") for n in ("sub", "role", "htx"))
        if not sub or len(sub) > 128 or acting_role not in (CHECK_ROLES if check else ACTING_ROLES) or not _ACTING_HTX.fullmatch(htx):
            return None
        return Claims(sub=sub, name="", htx_code=htx, roles=(acting_role,), requested_by=_requested_by(given))
    access = data.get("realm_access")
    roles = access.get("roles") if isinstance(access, dict) else None
    htx_code = data.get("htx_code")
    return Claims(
        sub=data["sub"],
        name=str(data.get("name") or data.get("preferred_username") or ""),
        htx_code=htx_code if isinstance(htx_code, str) else "",
        # An odd claim means no roles, never a crash.
        roles=tuple(r for r in ROLES if r in roles) if isinstance(roles, list) else (),
    )


def _internal_call(request: Request, needs_event_id: bool):
    """(htx_code, event_id) of a call from the web's actor client, or the 401/403 response that refuses it."""
    authorization = request.headers.get("authorization", "")
    try:
        payload = authorization.removeprefix("Bearer ").split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        data = None
    if not authorization.startswith("Bearer ") or not isinstance(data, dict) or not data.get("sub"):
        return PlainTextResponse("Unauthorized", status_code=401)
    if data.get("azp") != ACTOR_CLIENT:
        return PlainTextResponse("Forbidden", status_code=403)
    htx, event_id = request.headers.get("x-dxos-htx", ""), request.headers.get("x-dxos-event-id", "")
    if not _ACTING_HTX.fullmatch(htx) or (needs_event_id and not (event_id and len(event_id) <= 128)):
        return PlainTextResponse("Unauthorized", status_code=401)
    return htx, event_id


def _internal_endpoint(handler, needs_event_id: bool):
    async def endpoint(request: Request):
        checked = _internal_call(request, needs_event_id)
        if isinstance(checked, Response):
            return checked
        args = checked if needs_event_id else checked[:1]
        result = await handler(request, *args) if inspect.iscoroutinefunction(handler) else await run_in_threadpool(handler, request, *args)
        return result if isinstance(result, Response) else JSONResponse(result)

    return endpoint


def receive_event(handler):
    """A route endpoint for an outbox event the web relays (`events.receive`): POST only, the actor client's token,
    a valid X-Dxos-Htx and a non-empty X-Dxos-Event-Id. Calls `handler(request, htx_code, event_id)` (sync or async);
    a dict or list it returns becomes JSON. Write `received_events(event_id)` in the same transaction as the effect.
    """
    return _internal_endpoint(handler, True)


def serve_read(handler):
    """A route endpoint for an app read (`reads.provide`): the actor client's token and a valid X-Dxos-Htx.
    Calls `handler(request, htx_code)` (sync or async); answer only for that HTX.
    """
    return _internal_endpoint(handler, False)
