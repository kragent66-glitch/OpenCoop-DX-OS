# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Số liệu của HTX lấy từ lõi qua gateway, bằng token và vai trò của chính người dùng.

Cán bộ và trưởng HTX không có quyền aggregate, nên app lấy các dòng rồi tự đếm. Ba truy vấn độc lập: một nhóm lỗi
thì nhóm đó là None và các dòng của nó hiện "Chưa đọc được từ lõi".
"""
import json
import logging
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, fields
from decimal import Decimal

GRAPHQL_URL = "http://apisix:9081/api/data/graphql"
TIMEOUT_S = 5
PROFILE_QUERY = "query { htx_profiles { name total_area_ha crop_types } }"
LAND_QUERY = "query { households { id } parcels { id area_ha } }"
LOTS_QUERY = "query { lots { id status qr_image_url lot_parcels { id } } }"
UNREAD = "Chưa đọc được từ lõi"
FIXED_LINES = (
    "Mẻ sao sấy: lõi chưa mở quyền đọc cho cán bộ và trưởng HTX (processing_batches)",
    "Điểm cảm quan (app tea-cupping): chưa cài",
    "Sổ vệ sinh xưởng và hiệu chuẩn cân (app workshop-hygiene): chưa cài",
)

log = logging.getLogger("ocop_dossier")


class CoreError(Exception):
    pass


@dataclass(frozen=True)
class CoreNumbers:
    """None means the group could not be read ("" for htx_name means read but the HTX has no profile row)."""
    htx_name: str | None = None
    households: int | None = None
    parcels: int | None = None
    area_ha: Decimal | None = None
    lots: int | None = None
    lots_with_qr: int | None = None
    lots_with_parcels: int | None = None

    @property
    def any_read(self) -> bool:
        return any(getattr(self, f.name) is not None for f in fields(self))

    def to_json(self) -> dict:
        data = {f.name: getattr(self, f.name) for f in fields(self)}
        data["area_ha"] = None if self.area_ha is None else f"{self.area_ha:.2f}"
        return data

    @classmethod
    def from_json(cls, data: dict | None) -> "CoreNumbers":
        data = data or {}
        area = data.get("area_ha")
        values = {f.name: data.get(f.name) for f in fields(cls)}
        values["area_ha"] = Decimal(area) if area is not None else None
        return cls(**values)


def _post(query: str, authorization: str, role: str) -> dict:
    request = urllib.request.Request(
        GRAPHQL_URL, data=json.dumps({"query": query}).encode(), method="POST",
        headers={"Authorization": authorization, "Content-Type": "application/json", "x-hasura-role": role})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            body = json.loads(reply.read())
        if not isinstance(body, dict) or body.get("errors") or not isinstance(body.get("data"), dict):
            raise CoreError("GraphQL error or empty data")
        return body["data"]
    except (OSError, ValueError) as exc:  # URLError, HTTPError and timeouts are OSError
        raise CoreError(str(exc)) from exc


def _profile(data: dict) -> dict:
    rows = data["htx_profiles"]
    return {"htx_name": str(rows[0]["name"]) if rows else ""}


def _land(data: dict) -> dict:
    parcels = data["parcels"]
    area = sum((Decimal(str(p["area_ha"] or 0)) for p in parcels), Decimal(0))
    return {"households": len(data["households"]), "parcels": len(parcels), "area_ha": area.quantize(Decimal("0.01"))}


def _lots(data: dict) -> dict:
    lots = data["lots"]
    return {"lots": len(lots),
            "lots_with_qr": sum(1 for lot in lots if lot.get("status") == "QR_EXPORTED" or lot.get("qr_image_url")),
            "lots_with_parcels": sum(1 for lot in lots if lot.get("lot_parcels"))}


def _group(query: str, build, authorization: str, role: str) -> dict:
    try:
        return build(_post(query, authorization, role))
    except (CoreError, KeyError, TypeError, ArithmeticError, ValueError, AttributeError, IndexError) as exc:
        log.warning("Core read failed (%s): %s", query.split("{")[1].strip().split()[0], exc)
        return {}


def read_core(authorization: str, role: str) -> CoreNumbers:
    """Three independent reads, run side by side so a slow core costs 5 s, not 15 s."""
    jobs = ((PROFILE_QUERY, _profile), (LAND_QUERY, _land), (LOTS_QUERY, _lots))
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda job: _group(job[0], job[1], authorization, role), jobs))
    merged: dict = {}
    for part in results:
        merged.update(part)
    return CoreNumbers(**merged)
