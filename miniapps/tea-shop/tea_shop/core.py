# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The core's internal API for mini-apps (S8). The user's own bearer token is forwarded as it came in; the core
verifies it again. Standard library only. Errors: CoreRefused for a 4xx the core answered, CoreUnavailable otherwise."""
import json
import os
import re
import time
from collections import OrderedDict
import urllib.error
import urllib.request

CORE_URL = os.environ.get("DXOS_CORE_INTERNAL_URL", "http://apisix:9081")
TIMEOUT_S = 5
BASE = "/api/internal/apps/sales"
SERVICES = "/api/internal/apps/core"  # the core services a plugin declares in requires.services
CARE_LINK_TTL_S = 60
CARE_LINKS_MAX = 256
HTX_CODE = re.compile(r"[A-Z0-9_-]{1,20}")  # what the core accepts; a scanner's made-up code never reaches the cache
# htx -> (expires at, link), least recently used first: a public page never waits on the core twice a minute
CARE_LINKS: OrderedDict[str, tuple[float, str | None]] = OrderedDict()


class CoreRefused(Exception):
    def __init__(self, code: str, body: dict):
        super().__init__(code)
        self.code, self.body = code, body


class CoreUnavailable(Exception):
    pass


def _call(authorization: str | None, method: str, path: str, payload: dict | None = None, headers: dict | None = None,
          timeout: int = TIMEOUT_S):
    request = urllib.request.Request(
        CORE_URL + path, method=method, data=None if payload is None else json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", **({} if authorization is None else {"Authorization": authorization}),
                 **(headers or {})})  # no Authorization at all is the core's app mode
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        with err:  # closes the response body
            if err.code >= 500:
                raise CoreUnavailable(str(err.code)) from err
            try:
                body = json.load(err)
            except ValueError:
                body = None
        body = body if isinstance(body, dict) else {}
        error = body.get("error")
        raise CoreRefused(error.get("code", str(err.code)) if isinstance(error, dict) else str(err.code), body) from err
    except (OSError, ValueError) as err:  # URLError, timeouts, a body that is not JSON
        raise CoreUnavailable(str(err)) from err


def sellable_lots(authorization: str | None) -> list[dict]:
    lots = _call(authorization, "GET", f"{BASE}/sellable-lots")
    if not isinstance(lots, list):
        raise CoreUnavailable("unexpected answer")
    return lots


def confirm_retail(authorization: str | None, external_ref: str, lines: list[dict], customer_name: str | None) -> dict:
    """Write a retail order into the core's sales book; sending the same external_ref again answers the same order."""
    order = _call(authorization, "POST", f"{BASE}/retail-orders",
                  {"external_ref": external_ref, "customer_name": customer_name, "lines": lines})
    if not isinstance(order, dict) or not order.get("order_no"):
        raise CoreUnavailable("unexpected answer")
    return order


def cancel_retail(authorization: str | None, external_ref: str) -> None:
    """Give the lot stock back. An order the core does not know has drawn nothing, so a 404 counts as done."""
    try:
        _call(authorization, "POST", f"{BASE}/retail-orders/{external_ref}/cancel", {})
    except CoreRefused as err:
        if err.code not in ("NOT_FOUND", "404"):
            raise


def _gateway() -> dict:
    return {"X-Dxos-App-Gateway": os.environ.get("DXOS_APP_GATEWAY_SECRET", "")}  # tells the gateway which app this is


def emit_event(htx_code: str, topic: str, subject: str, payload: dict) -> None:
    """Put an event in the outbox of `htx_code` (the core stores it as app.tea-shop.<topic>). Always app mode: the app's
    gateway key and X-Dxos-Htx, never a user token, which the core accepts only from the web client."""
    _call(None, "POST", f"{SERVICES}/events", {"topic": topic, "subject": subject, "payload": payload},
          {"X-Dxos-Htx": htx_code, **_gateway()})


def care_link(htx_code: str) -> str | None:
    """The cooperative's "Hỏi HTX qua Telegram" link, or None when care is off. Never raises: the page shows without it."""
    if not HTX_CODE.fullmatch(htx_code):
        return None
    cached = CARE_LINKS.get(htx_code)
    if cached and cached[0] > time.monotonic():
        CARE_LINKS.move_to_end(htx_code)
        return cached[1]
    try:
        url = _call(None, "GET", f"{SERVICES}/care-link", None, {"X-Dxos-Htx": htx_code, **_gateway()}, 2).get("url")
        link = url if isinstance(url, str) and url.startswith("https://t.me/") else None
    except (CoreRefused, CoreUnavailable, AttributeError):
        link = None
    CARE_LINKS[htx_code] = (time.monotonic() + CARE_LINK_TTL_S, link)
    CARE_LINKS.move_to_end(htx_code)
    while len(CARE_LINKS) > CARE_LINKS_MAX:
        CARE_LINKS.popitem(last=False)
    return link
