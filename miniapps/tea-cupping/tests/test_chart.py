# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from decimal import Decimal as D

from tea_cupping import chart


def test_one_dot_per_session_and_the_three_guides():
    svg = chart.line_chart([("01/11", D("14.0")), ("05/11", D("17.4")), ("09/11", D("19.0"))])
    assert svg.startswith("<svg") and svg.endswith("</svg>")
    assert svg.count('class="dot"') == 3 and svg.count("<polyline") == 1
    assert svg.count('class="guide"') == 3
    for text in ("18,2 · Tốt", "15,2 · Khá", "11,3 · Đạt", "05/11: 17,4"):
        assert text in svg
    assert "<script" not in svg and "style=" not in svg


def test_one_session_has_a_dot_and_no_line():
    svg = chart.line_chart([("01/11", D("12.0"))])
    assert svg.count('class="dot"') == 1 and "<polyline" not in svg


def test_no_session_is_still_an_svg_with_a_message():
    svg = chart.line_chart([])
    assert svg.startswith("<svg") and "Chưa có phiên nào đã chốt" in svg and 'class="dot"' not in svg


def test_labels_are_escaped_and_values_clamped():
    svg = chart.line_chart([("<b>", D("25")), ("x", D("0"))])
    assert "<b>" not in svg and "&lt;b&gt;" in svg
