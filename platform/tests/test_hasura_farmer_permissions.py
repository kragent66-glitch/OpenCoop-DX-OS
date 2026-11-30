# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pins what each web role reads through Hasura on memberships, notifications and bulletins (spec 4.5): a farmer sees only its own membership row, and its own notifications or its cooperative's broadcasts."""
from pathlib import Path

import yaml

TABLES = Path(__file__).resolve().parents[2] / "platform/hasura/metadata/databases/default/tables"
# The house form: a token with no htx_code (the claim defaults to "") must never match a cooperative whose code is empty.
HTX = {"htx_profile": {"_and": [{"htx_code": {"_eq": "X-Hasura-Htx-Code"}}, {"htx_code": {"_neq": ""}}]}}
OWN_USER = {"keycloak_user_id": {"_eq": "X-Hasura-User-Id"}}
NOTIFICATION_FILTER = {
    "_or": [
        {"recipient_id": {"_eq": "X-Hasura-User-Id"}},
        {"_and": [{"recipient_id": {"_is_null": True}}, HTX]},
    ]
}
MEMBERSHIP_COLUMNS = {"id", "keycloak_user_id", "htx_profile_id", "roles"}
# What the bell shows plus the mobile query (household_id); recipient_id is kept because the unread count filters on it
# (Hasura lets a query filter only on selectable columns). sender_id, tts_text, htx_profile_id and pushed_to_mattermost stay hidden.
NOTIFICATION_COLUMNS = {"id", "type", "title", "body", "recipient_id", "household_id", "is_read", "deep_link_url", "created_at"}


def table(name):
    return yaml.safe_load((TABLES / f"core_{name}.yaml").read_text(encoding="utf-8"))


def permissions(doc):
    return {p["role"]: p["permission"] for p in doc.get("select_permissions", [])}


def test_memberships_are_tracked_with_a_relationship_to_the_cooperative():
    doc = table("htx_memberships")
    assert doc["table"] == {"name": "htx_memberships", "schema": "core"}
    assert doc["configuration"] == {"custom_name": "htx_memberships"}
    assert doc["object_relationships"] == [{"name": "htx_profile", "using": {"foreign_key_constraint_on": "htx_profile_id"}}]
    assert "core_htx_memberships.yaml" in (TABLES / "tables.yaml").read_text(encoding="utf-8")


def test_manager_and_officer_see_the_memberships_of_their_cooperative_and_a_farmer_only_its_own_row():
    perms = permissions(table("htx_memberships"))
    assert set(perms) == {"manager", "officer", "farmer"}, "the agent and every other role read nothing"
    assert perms["manager"]["filter"] == HTX
    assert perms["officer"]["filter"] == HTX
    assert perms["farmer"]["filter"] == {"_and": [HTX, OWN_USER]}
    for role, perm in perms.items():
        assert set(perm["columns"]) == MEMBERSHIP_COLUMNS, role  # a list, never '*'
        assert not perm.get("allow_aggregations"), role


def test_notifications_are_own_rows_or_broadcasts_of_the_own_cooperative():
    doc = table("notifications")
    assert {"name": "htx_profile", "using": {"foreign_key_constraint_on": "htx_profile_id"}} in doc["object_relationships"]
    perms = permissions(doc)
    assert set(perms) == {"farmer", "officer", "manager"}
    for role, perm in perms.items():
        assert perm["filter"] == NOTIFICATION_FILTER, role
        assert set(perm["columns"]) == NOTIFICATION_COLUMNS, role
    assert perms["farmer"]["allow_aggregations"] is True, "the unread badge counts rows"


# The same house guard as HTX: a token with no htx_code must not match a bulletin whose htx_code is empty.
def test_bulletins_stay_published_rows_of_the_cooperative_or_shared():
    perms = permissions(table("bulletins"))
    assert set(perms) == {"farmer", "manager", "officer"}
    for role, perm in perms.items():
        assert perm["filter"] == {
            "_and": [
                {"status": {"_eq": "published"}},
                {"_or": [{"htx_code": {"_is_null": True}}, {"_and": [{"htx_code": {"_eq": "X-Hasura-Htx-Code"}}, {"htx_code": {"_neq": ""}}]}]},
            ]
        }, role
