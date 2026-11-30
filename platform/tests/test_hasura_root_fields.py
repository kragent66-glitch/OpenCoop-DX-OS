# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pins the GraphQL names of every tracked table, so moving a table to another schema cannot rename a root field (R7)."""
from pathlib import Path

import yaml

TABLES = Path(__file__).resolve().parents[2] / "platform/hasura/metadata/databases/default/tables"
# Schemas whose tables Hasura always exposed with a prefix (platform_agent_proposals); their names are not pinned here.
PREFIXED_SCHEMAS = {"platform", "telemetry", "audit"}
# The bare names web, agent and mini-apps query today: `htx_profiles`, `htx_profiles_by_pk`, `htx_profiles_aggregate`, ...
TODAY = {
    "htx_profiles", "households", "parcels", "parcel_crop_cycles", "journal_entries", "journal_activities",
    "disease_reports", "weather_cache", "lots", "lot_parcels", "input_advances", "input_items",
    "fresh_leaf_tickets", "processing_batches", "processing_batch_outputs", "notifications", "chat_history",
    "market_data", "bulletins", "fx_rates", "htx_memberships",
}


def tracked():
    docs = []
    for path in sorted(TABLES.glob("*.yaml")):
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
        if isinstance(doc, dict):  # tables.yaml is the include list
            docs.append(doc)
    return docs


def key(table):
    return f"{table['schema']}.{table['name']}"


def graphql_name(doc):
    table = doc["table"]
    custom = (doc.get("configuration") or {}).get("custom_name")
    if custom:
        return custom
    return table["name"] if table["schema"] == "public" else f"{table['schema']}_{table['name']}"


def test_every_tracked_table_keeps_its_bare_graphql_name():
    names = {graphql_name(d) for d in tracked() if d["table"]["schema"] not in PREFIXED_SCHEMAS}
    assert names == TODAY
    for doc in tracked():
        if doc["table"]["schema"] not in PREFIXED_SCHEMAS:
            assert graphql_name(doc) == doc["table"]["name"], key(doc["table"])


def test_no_other_setting_renames_a_root_field_or_column():
    for doc in tracked():
        config = doc.get("configuration") or {}
        assert not {"custom_root_fields", "custom_column_names"} & set(config), key(doc["table"])


def test_a_table_outside_public_names_itself_explicitly():
    for doc in tracked():
        if doc["table"]["schema"] in {"core", "app_tea"}:
            assert (doc.get("configuration") or {}).get("custom_name") == doc["table"]["name"], key(doc["table"])


def test_every_relationship_points_at_a_tracked_table():
    docs = tracked()
    known = {key(d["table"]) for d in docs}
    for doc in docs:
        for rel in [*doc.get("object_relationships", []), *doc.get("array_relationships", [])]:
            using = rel["using"]
            remote = using.get("manual_configuration", {}).get("remote_table")
            if remote is None and isinstance(using.get("foreign_key_constraint_on"), dict):
                remote = using["foreign_key_constraint_on"]["table"]
            if remote is None:  # object relationship by a column of this table: Hasura finds the foreign key itself
                continue
            assert key(remote) in known, f"{key(doc['table'])}.{rel['name']} -> {key(remote)} is not tracked"


def test_the_include_list_names_every_table_file_once():
    listed = [line.split('"!include ')[1].rstrip('"') for line in (TABLES / "tables.yaml").read_text().splitlines() if "!include" in line]
    assert sorted(listed) == sorted(p.name for p in TABLES.glob("*.yaml") if p.name != "tables.yaml")
