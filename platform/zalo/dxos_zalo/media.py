# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Downloads an image a Zalo user sent. The web never fetches a user-supplied URL; this relay does, under three rules:
only a host of the fixed list, at most 5 MB, only JPEG or PNG by magic bytes. A redirect is followed only inside the list."""
import urllib.error
import urllib.request
from typing import Optional
from urllib.parse import urlparse

# NOT CONFIRMED (task 6a): the hosts that serve the images of Zalo OA user messages could not be read from Zalo's official
# documentation (https://developers.zalo.me/docs/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan-hinh-anh
# renders with JavaScript and an automated fetch returns only its title). The list stays empty, so every image is refused
# with download_failed instead of trusting a guessed host. Fill it from the official page, or set ZALO_MEDIA_HOSTS.
ZALO_MEDIA_HOSTS: tuple[str, ...] = ()

MAX_BYTES = 5 * 1024 * 1024
JPEG_MAGIC = b"\xff\xd8\xff"
PNG_MAGIC = b"\x89PNG"


class MediaError(Exception):
    """`reason` is the photo_error the web understands: too_large, download_failed or bad_type."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class _HostGuard(urllib.request.HTTPRedirectHandler):
    def __init__(self, hosts: tuple[str, ...], schemes: tuple[str, ...]) -> None:
        self._hosts, self._schemes = hosts, schemes

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        try:
            _check(newurl, self._hosts, self._schemes)
        except MediaError:
            fp.close()  # urllib closes the redirect answer only after a new request is built; a refusal leaves its socket open
            raise
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _check(url: str, hosts: tuple[str, ...], schemes: tuple[str, ...]) -> None:
    parts = urlparse(url)
    if parts.scheme not in schemes or (parts.hostname or "").lower() not in {h.lower() for h in hosts}:
        raise MediaError("download_failed")


def download_image(
    url: str,
    hosts: tuple[str, ...] = ZALO_MEDIA_HOSTS,
    schemes: tuple[str, ...] = ("https",),
    timeout: float = 15.0,
    max_bytes: Optional[int] = None,
) -> tuple[str, bytes]:
    """The MIME type the bytes say and the bytes, or MediaError."""
    limit = MAX_BYTES if max_bytes is None else max_bytes
    _check(url, hosts, schemes)
    opener = urllib.request.build_opener(_HostGuard(hosts, schemes))
    try:
        with opener.open(urllib.request.Request(url), timeout=timeout) as resp:
            data = resp.read(limit + 1)
    except MediaError:
        raise
    except urllib.error.HTTPError as exc:
        exc.close()  # an error answer holds its socket until closed; left to the GC it warns during some later test
        raise MediaError("download_failed") from None
    except (urllib.error.URLError, OSError, ValueError):
        raise MediaError("download_failed") from None
    if len(data) > limit:
        raise MediaError("too_large")
    if data.startswith(JPEG_MAGIC):
        return "image/jpeg", data
    if data.startswith(PNG_MAGIC):
        return "image/png", data
    raise MediaError("bad_type")
