# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The image download of the relay: fixed host list, 5 MB cap, magic bytes, no redirect to another host."""
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from dxos_zalo.media import MAX_BYTES, ZALO_MEDIA_HOSTS, MediaError, download_image

PNG = b"\x89PNG" + b"\x00" * 16
JPEG = b"\xff\xd8\xff" + b"\x00" * 16


class Origin(BaseHTTPRequestHandler):
    routes: dict = {}

    def log_message(self, *a):
        return

    def do_GET(self):
        status, headers, body = self.routes.get(self.path, (404, {}, b""))
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture
def origin():
    handler = type("H", (Origin,), {"routes": {}})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=lambda: server.serve_forever(poll_interval=0.05), daemon=True).start()
    yield handler.routes, f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def fetch(url, **kw):
    return download_image(url, hosts=("127.0.0.1",), schemes=("http",), **kw)


def reason(url, **kw):
    with pytest.raises(MediaError) as exc:
        fetch(url, **kw)
    return exc.value.reason


def test_the_relay_has_no_environment_setting_that_widens_the_host_list():
    import dataclasses

    from dxos_zalo.config import Config
    assert not [f.name for f in dataclasses.fields(Config) if f.name.startswith("media_")]


def test_the_official_host_list_is_empty_until_it_is_confirmed():
    # Not confirmed from developers.zalo.me (see docs/api-contract.md): every image is refused until it is filled.
    assert ZALO_MEDIA_HOSTS == ()
    with pytest.raises(MediaError) as exc:
        download_image("https://example.invalid/a.png")
    assert exc.value.reason == "download_failed"


def test_png_and_jpeg_are_returned_with_the_type_the_bytes_say(origin):
    routes, base = origin
    routes["/a"] = (200, {"Content-Type": "image/jpeg"}, PNG)
    routes["/b"] = (200, {}, JPEG)
    assert fetch(base + "/a") == ("image/png", PNG)
    assert fetch(base + "/b") == ("image/jpeg", JPEG)


def test_a_host_outside_the_list_is_refused_before_any_request(origin):
    _routes, base = origin
    assert reason(base.replace("127.0.0.1", "localhost") + "/a") == "download_failed"
    assert reason("https://evil.example/a.png") == "download_failed"
    assert reason("ftp://127.0.0.1/a") == "download_failed"


def test_five_megabytes_plus_one_byte_is_too_large_and_exactly_five_is_fine(origin):
    routes, base = origin
    routes["/ok"] = (200, {}, JPEG + b"\x00" * (MAX_BYTES - len(JPEG)))
    routes["/big"] = (200, {}, JPEG + b"\x00" * (MAX_BYTES - len(JPEG) + 1))
    assert len(fetch(base + "/ok")[1]) == MAX_BYTES
    assert reason(base + "/big") == "too_large"


def test_a_gif_is_refused_as_bad_type(origin):
    routes, base = origin
    routes["/g"] = (200, {"Content-Type": "image/jpeg"}, b"GIF89a" + b"\x00" * 16)
    assert reason(base + "/g") == "bad_type"


def test_a_redirect_to_another_host_is_refused_but_one_inside_the_list_is_followed(origin):
    routes, base = origin
    routes["/to-other"] = (302, {"Location": "http://localhost:1/x.png"}, b"")
    routes["/to-same"] = (302, {"Location": base + "/real"}, b"")
    routes["/real"] = (200, {}, PNG)
    assert reason(base + "/to-other") == "download_failed"
    assert fetch(base + "/to-same")[0] == "image/png"


def test_an_error_status_or_an_unreachable_host_is_a_failed_download(origin):
    _routes, base = origin
    assert reason(base + "/missing") == "download_failed"
    assert reason("http://127.0.0.1:1/x") == "download_failed"


def test_an_error_answer_is_closed_not_left_to_the_garbage_collector(monkeypatch):
    import io
    import urllib.error
    import urllib.request

    body = io.BytesIO(b"nope")
    error = urllib.error.HTTPError("https://cdn.example/x.jpg", 404, "Not Found", {}, body)  # type: ignore[arg-type]

    def fail(self, *args, **kwargs):
        raise error

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", fail)
    with pytest.raises(MediaError) as raised:
        download_image("https://cdn.example/x.jpg", ("cdn.example",))
    assert raised.value.reason == "download_failed"
    assert body.closed


def test_a_refused_redirect_and_an_error_status_leave_no_socket_for_the_garbage_collector(origin):
    import gc
    import warnings

    routes, base = origin
    routes["/to-other"] = (302, {"Location": "http://localhost:1/x.png"}, b"")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert reason(base + "/to-other") == "download_failed"
        assert reason(base + "/missing") == "download_failed"
        gc.collect()
    assert [str(w.message) for w in caught if issubclass(w.category, ResourceWarning)] == []
