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


def _table_value(params):
    table = params.get("table")
    return table.get("value") if isinstance(table, dict) else table


def problems(file, node):
    """Why a Postgres node pins a schema or targets a moved table in a way that breaks when it moves (empty when fine)."""
    params, found = node.get("parameters", {}), []
    moved = moved_tables()
    if "schema" in params:
        found.append("sets a schema")
    # A table operation (insert, update, upsert, deleteTable, select) addresses schema.table through the node: on a moved table
    # it targets public when the schema is omitted, so only executeQuery with unqualified SQL may touch these tables.
    if params.get("operation", "executeQuery") != "executeQuery" and _table_value(params) in moved:
        found.append(f"table operation {params.get('operation')} on a moved table")
    pattern = r'"?\b(public|core|app_tea)"?\s*\.\s*"?(' + "|".join(moved) + r')\b'
    if re.search(pattern, params.get("query", "")):
        found.append("query names a schema before a moved table")
    return [f"{file}: {node.get('name')}: {m}" for m in found]


def test_no_postgres_node_pins_a_schema_or_uses_a_table_operation_on_a_moved_table():
    assert [m for f, n in postgres_nodes() for m in problems(f, n)] == []


def _node(**params):
    return {"name": "fixture", "type": "n8n-nodes-base.postgres", "parameters": params}


def test_a_table_operation_on_a_moved_table_without_schema_is_caught():
    node = _node(operation="insert", table={"__rl": True, "mode": "list", "value": "weather_cache"})
    assert problems("x.json", node)
    assert not problems("x.json", _node(operation="insert", table={"value": "some_plugin_table"}))


def test_a_quoted_schema_in_query_text_is_caught():
    for query in ('SELECT * FROM "public"."weather_cache"', 'SELECT 1 FROM "app_tea".lots', "SELECT 1 FROM core.households h", "select 1 from public . parcels"):
        assert problems("x.json", _node(operation="executeQuery", query=query)), query
    assert not problems("x.json", _node(operation="executeQuery", query="SELECT 1 FROM weather_cache"))
