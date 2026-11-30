# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""n8n workflows must not pin a schema: a Postgres node that names `public` (or any schema) breaks the day a table moves.

The role of the n8n credential carries the search_path bridge, so a statement that names a table bare works before a move,
after it and after a rollback. The moved tables are read from schema.prisma (@@schema core or app_tea), not copied.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = (ROOT / "apps" / "web" / "prisma" / "schema.prisma").read_text(encoding="utf-8")


def moved_tables():
    names = []
    for body in re.findall(r"^model \w+ \{(.*?)^\}", SCHEMA, re.S | re.M):
        schema = re.search(r'@@schema\("(\w+)"\)', body)
        table = re.search(r'@@map\("(\w+)"\)', body)
        if schema and table and schema.group(1) in {"core", "app_tea"}:
            names.append(table.group(1))
    return names


def postgres_nodes():
    for path in sorted((ROOT / "workflows").glob("*.json")):
        for node in json.loads(path.read_text(encoding="utf-8")).get("nodes", []):
            if node.get("type") == "n8n-nodes-base.postgres":
                yield path.name, node


def test_the_list_of_moved_tables_is_read_from_the_schema_file():
    assert len(moved_tables()) == 36


def test_no_postgres_node_sets_a_schema():
    bad = [f"{f}: {n['name']}" for f, n in postgres_nodes() if "schema" in n.get("parameters", {})]
    assert bad == []


def test_no_postgres_query_names_a_schema_before_a_moved_table():
    pattern = re.compile(r'\b(public|core|app_tea)\s*\.\s*"?(' + "|".join(moved_tables()) + r')\b')
    bad = [f"{f}: {n['name']}" for f, n in postgres_nodes() if pattern.search(n.get("parameters", {}).get("query", ""))]
    assert bad == []
