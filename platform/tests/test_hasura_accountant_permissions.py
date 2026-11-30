# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pins what an accountant reads through Hasura: coop-finance (/contracts) and coop-ledger (/postings, /settlements) list
the households of the cooperative with the user's own token and `X-Hasura-Role: accountant`. Without these rows Hasura
answers "field not found" and the plugin pages fail with 502."""
from pathlib import Path

import yaml

TABLES = Path(__file__).resolve().parents[2] / "platform/hasura/metadata/databases/default/tables"
MINIAPPS = Path(__file__).resolve().parents[2] / "miniapps"
# The house form: a token with no htx_code (the claim defaults to "") must never match a cooperative whose code is empty.
OWN_HTX = {"_and": [{"htx_code": {"_eq": "X-Hasura-Htx-Code"}}, {"htx_code": {"_neq": ""}}]}
# What the two plugins query (`households { id name keycloak_user_id }`) plus the key to the cooperative; phone and address stay hidden.
HOUSEHOLD_COLUMNS = {"id", "name", "keycloak_user_id", "htx_profile_id"}
PROFILE_COLUMNS = {"id", "name", "htx_code"}


def accountant(name):
    doc = yaml.safe_load((TABLES / f"core_{name}.yaml").read_text(encoding="utf-8"))
    perms = {p["role"]: p["permission"] for p in doc.get("select_permissions", [])}
    assert "accountant" in perms, f"core.{name} has no select permission for accountant"
    return perms["accountant"]


def test_accountant_reads_the_households_of_its_own_cooperative_only():
    perm = accountant("households")
    assert perm["filter"] == {"htx_profile": OWN_HTX}
    assert set(perm["columns"]) == HOUSEHOLD_COLUMNS  # a list, never '*'
    assert not perm.get("allow_aggregations")


def test_accountant_reads_its_own_cooperative_profile_only():
    perm = accountant("htx_profiles")
    assert perm["filter"] == OWN_HTX
    assert set(perm["columns"]) == PROFILE_COLUMNS
    assert not perm.get("allow_aggregations")


def test_the_plugins_ask_only_for_columns_the_accountant_may_read():
    for app in ("coop-finance", "coop-ledger"):
        src = (MINIAPPS / app / "core.go").read_text(encoding="utf-8")
        assert "households(order_by: { name: asc }) { id name keycloak_user_id }" in src, app
