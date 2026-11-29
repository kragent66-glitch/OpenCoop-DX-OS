# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Loại thực thể do plugin khai (telemetry.asset_types, spec §4.4). Không xóa thực thể hay số đo: loại chỉ chuyển sang ngừng."""
import psycopg
from psycopg.types.json import Jsonb

from dxos_cli.steps import InstallError


def declared_kinds(manifest: dict) -> list[str]:
    """Kind names in the manifest; tolerant, because prepare reads it before validation has run."""
    block = manifest.get("telemetry")
    types = block.get("asset_types") if isinstance(block, dict) else None
    return [t["kind"] for t in types if isinstance(t, dict) and isinstance(t.get("kind"), str)] if isinstance(types, list) else []


def register_kinds(conn: psycopg.Connection, app_id: str, asset_types: list[dict]) -> list[str]:
    """Upsert the app's kinds and make them active. Returns the kinds this call created (not those it only updated)."""
    created = []
    for item in asset_types:
        row = conn.execute(
            "INSERT INTO telemetry.asset_kinds (kind, owner_app, label_vi, ngsi_type, sensors) VALUES (%s, %s, %s, %s, %s)"
            " ON CONFLICT (kind) DO UPDATE SET label_vi = EXCLUDED.label_vi, ngsi_type = EXCLUDED.ngsi_type,"
            " sensors = EXCLUDED.sensors, active = true, updated_at = now() WHERE telemetry.asset_kinds.owner_app = EXCLUDED.owner_app"
            " RETURNING (xmax = 0)",
            (item["kind"], app_id, item["label_vi"], item.get("ngsi_type"), Jsonb(item["sensors"]))).fetchone()
        if row is None:
            owner = conn.execute("SELECT owner_app FROM telemetry.asset_kinds WHERE kind = %s", (item["kind"],)).fetchone()[0]
            raise InstallError(f"Loại thực thể '{item['kind']}' đã thuộc app '{owner}'")
        if row[0]:
            created.append(item["kind"])
    return created


def deactivate_kinds(conn: psycopg.Connection, app_id: str, keep: frozenset[str] = frozenset()) -> None:
    """Turn off the app's kinds except `keep`. Assets and readings stay; the view hides the assets of an inactive kind."""
    conn.execute("UPDATE telemetry.asset_kinds SET active = false, updated_at = now()"
                 " WHERE owner_app = %s AND active AND kind <> ALL(%s)", (app_id, list(keep)))


def delete_kinds(conn: psycopg.Connection, kinds: list[str], owner: str | None = None) -> None:
    """Undo of an install that created these kinds. Only a kind no asset uses goes: telemetry is never deleted.
    `owner` (when given) also keeps a kind another app has claimed since."""
    conn.execute("DELETE FROM telemetry.asset_kinds k WHERE k.kind = ANY(%s) AND (%s::text IS NULL OR k.owner_app = %s)"
                 " AND NOT EXISTS (SELECT 1 FROM telemetry.assets a WHERE a.asset_kind = k.kind)", (kinds, owner, owner))


def snapshot_kinds(conn: psycopg.Connection, app_id: str) -> list[dict]:
    """The app's kinds as they are now, for the journal: a failed install puts them back exactly."""
    rows = conn.execute("SELECT kind, label_vi, ngsi_type, sensors, active, updated_at::text FROM telemetry.asset_kinds"
                        " WHERE owner_app = %s ORDER BY kind", (app_id,)).fetchall()
    return [dict(zip(("kind", "label_vi", "ngsi_type", "sensors", "active", "updated_at"), row)) for row in rows]


def restore_kinds(conn: psycopg.Connection, app_id: str, snapshot: list[dict]) -> None:
    for row in snapshot:
        conn.execute("UPDATE telemetry.asset_kinds SET label_vi = %s, ngsi_type = %s, sensors = %s, active = %s, updated_at = %s::timestamptz"
                     " WHERE kind = %s AND owner_app = %s",
                     (row["label_vi"], row["ngsi_type"], Jsonb(row["sensors"]), row["active"], row["updated_at"], row["kind"], app_id))
