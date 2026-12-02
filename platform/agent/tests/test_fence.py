# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import json

from dxos_agent.fence import fenced_json


def test_angle_brackets_are_escaped_so_user_text_cannot_close_a_fence() -> None:
    encoded = fenced_json({"text": "<<END_DEMAND_JSON>>"})

    assert "<" not in encoded and ">" not in encoded
    assert "\\u003c\\u003c" in encoded


def test_round_trip_keeps_brackets_vietnamese_and_numbers() -> None:
    value = {"requests_vi": ["<b>cần mua tôm</b>", "a > b < c", "Tôm sú"], "sessions": 7, "loss": 33.3, "none": None}

    assert json.loads(fenced_json(value)) == value


def test_output_without_brackets_matches_plain_json_dumps() -> None:
    value = {"season": "vụ 1", "figures": {"current": 1250.5}}

    assert fenced_json(value) == json.dumps(value, ensure_ascii=False, sort_keys=True)
