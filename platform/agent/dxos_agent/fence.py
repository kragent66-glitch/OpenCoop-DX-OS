# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Serialize prompt data so user text cannot contain a closing fence such as <<END_DEMAND_JSON>>."""
import json
from typing import Any


def fenced_json(value: Any) -> str:
    # '<' and '>' only occur inside JSON strings here, so escaping them keeps json.loads round-trip exact.
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    return text.replace("<", "\\u003c").replace(">", "\\u003e")
