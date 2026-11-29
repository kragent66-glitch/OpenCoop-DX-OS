# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import io
import json
import urllib.error
from decimal import Decimal

from ocop_dossier import core_client

DATA = {
    core_client.PROFILE_QUERY: {"htx_profiles": [{"name": "HTX Tân Cương", "total_area_ha": 9, "crop_types": ["tea"]}]},
    core_client.LAND_QUERY: {"households": [{"id": "h1"}, {"id": "h2"}],
                             "parcels": [{"id": "p1", "area_ha": 1.256}, {"id": "p2", "area_ha": "2.5"}, {"id": "p3", "area_ha": None}]},
    core_client.LOTS_QUERY: {"lots": [{"id": "l1", "status": "QR_EXPORTED", "qr_image_url": None, "lot_parcels": [{"id": 1}]},
                                      {"id": "l2", "status": "OPEN", "qr_image_url": "http://x/qr.png", "lot_parcels": []},
                                      {"id": "l3", "status": "OPEN", "qr_image_url": None, "lot_parcels": []}]},
}


class Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def fake_urlopen(broken=(), body=None):
    seen = []

    def urlopen(request, timeout):
        query = json.loads(request.data)["query"]
        seen.append((request.full_url, request.get_header("Authorization"), request.get_header("X-hasura-role"), timeout))
        if query in broken:
            raise urllib.error.URLError("down")
        return Reply(json.dumps(body(query) if body else {"data": DATA[query]}).encode())

    return urlopen, seen


def test_numbers_are_counted_from_the_rows(monkeypatch):
    urlopen, seen = fake_urlopen()
    monkeypatch.setattr(core_client.urllib.request, "urlopen", urlopen)
    numbers = core_client.read_core("Bearer t", "manager")
    assert numbers == core_client.CoreNumbers("HTX Tân Cương", 2, 3, Decimal("3.76"), 3, 2, 1)
    assert len(seen) == 3 and {s[0] for s in seen} == {core_client.GRAPHQL_URL}
    assert {s[1:] for s in seen} == {("Bearer t", "manager", 5)}


def test_each_group_fails_alone(monkeypatch):
    urlopen, _ = fake_urlopen(broken=(core_client.LAND_QUERY,))
    monkeypatch.setattr(core_client.urllib.request, "urlopen", urlopen)
    numbers = core_client.read_core("Bearer t", "officer")
    assert (numbers.households, numbers.parcels, numbers.area_ha) == (None, None, None)
    assert numbers.htx_name == "HTX Tân Cương" and numbers.lots == 3 and numbers.any_read


def test_graphql_errors_and_missing_data_count_as_failures(monkeypatch):
    for body in (lambda q: {"errors": [{"message": "no"}]}, lambda q: {"data": None}, lambda q: {"data": {"x": 1}},
                 lambda q: ["not", "a", "dict"]):
        urlopen, _ = fake_urlopen(body=body)
        monkeypatch.setattr(core_client.urllib.request, "urlopen", urlopen)
        assert not core_client.read_core("Bearer t", "officer").any_read


def test_snapshot_round_trip():
    numbers = core_client.CoreNumbers("HTX", 2, 3, Decimal("3.76"), 3, 2, 1)
    assert core_client.CoreNumbers.from_json(json.loads(json.dumps(numbers.to_json()))) == numbers
    assert core_client.CoreNumbers.from_json(None) == core_client.CoreNumbers()
