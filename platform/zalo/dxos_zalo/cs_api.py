# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The OA consultation (CS) message: the one place that knows how a free-text reply reaches a Zalo user.

NOT CONFIRMED (task 6b): the official page "Gửi tin Tư vấn dạng văn bản" (consultation text message) of Zalo For Developers,
https://developers.zalo.me/docs/official-account/tin-nhan/tin-tu-van/gui-tin-tu-van-dang-van-ban
renders with JavaScript; an automated fetch returned only its title. So the endpoint, the body, the error codes and the
"outside the interaction window" code below are NOT read from the official documentation. They are the shape this code
expects, written so that the day someone reads the page, the fix is in this file only. Until then `CS_API_VERIFIED` is
False: `send_cs_message` refuses without any network call and the relay does not even lease the rows, so they stay queued
(never failed, no attempt spent).

To turn it on: read the page, set CS_ENDPOINT, the body in `send_cs_message`, CS_OUT_OF_WINDOW_CODES, the response
field of the message id and the error codes that are permanent (none sets `permanent` today: a user who does not follow
the OA would be retried 6 times), then set CS_API_VERIFIED = True (and see the checklist in docs/api-contract.md)."""
import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional

from .zns_api import ERROR_CODES

# Same meaning as ZALO_INBOUND_VERIFIED in apps/web/src/domain/zalo/webhook-signature.ts: true only once the contract below
# was read from the official documentation.
CS_API_VERIFIED = False
# Host and path the stub serves too. UNCONFIRMED (see the module docstring).
CS_API_BASE = "https://openapi.zalo.me"
CS_ENDPOINT = "/v3.0/oa/message/cs"
# The error codes that mean "outside the interaction window". UNCONFIRMED: empty until read from the official page.
CS_OUT_OF_WINDOW_CODES: frozenset[int] = frozenset()


@dataclass(frozen=True)
class SendResult:
    ok: bool = False
    zalo_msg_id: Optional[str] = None
    error: str = ""
    out_of_window: bool = False
    permanent: bool = False
    token_expired: bool = False
    retry_after: Optional[int] = None
    # True when the call was not made at all (not verified): the row stays queued, nothing is reported.
    refused: bool = False


def send_cs_message(
    token: str,
    zalo_user_id: str,
    text: str,
    *,
    verified: Optional[bool] = None,
    api_base: str = CS_API_BASE,
    out_of_window_codes: Iterable[int] = CS_OUT_OF_WINDOW_CODES,
    urlopen_fn: Callable[..., Any] = urllib.request.urlopen,
    timeout_seconds: float = 15.0,
) -> SendResult:
    """Send one consultation text message. Never raises; the token never appears in an error text."""
    if not (CS_API_VERIFIED if verified is None else verified):
        return SendResult(refused=True, error="CS_API_NOT_VERIFIED")
    body = {"recipient": {"user_id": zalo_user_id}, "message": {"text": text}}
    req = urllib.request.Request(
        f"{api_base.rstrip('/')}{CS_ENDPOINT}",
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "access_token": token},
    )
    try:
        with urlopen_fn(req, timeout=timeout_seconds) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        retry_after = exc.headers.get("Retry-After") if exc.headers else None
        code = exc.code
        exc.close()
        return SendResult(error=f"HTTP {code}", retry_after=int(retry_after) if retry_after and retry_after.isdigit() else None)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        return SendResult(error=f"network error: {type(exc).__name__}")
    if not isinstance(payload, dict):
        return SendResult(error="Zalo trả về dữ liệu không đúng dạng")
    error = payload.get("error", 0)
    if error in (0, None, "0"):
        data = payload.get("data")
        msg_id = data.get("message_id") if isinstance(data, dict) else None
        return SendResult(ok=True, zalo_msg_id=str(msg_id)) if msg_id else SendResult(error="Zalo không trả mã tin")
    code = error if isinstance(error, int) else 0
    message = str(payload.get("message") or f"Zalo error {error}")
    if code in set(out_of_window_codes):
        return SendResult(error=f"{code} {message}", out_of_window=True)
    known = ERROR_CODES.get(code)
    if known is not None and known.token_expired:
        return SendResult(error=f"{code} {known.description}", token_expired=True)
    return SendResult(error=f"{code} {message}" if code else message)
