# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Biểu đồ đường xu hướng điểm D vẽ ở server thành SVG thuần: không script, không thuộc tính style (CSP)."""
from decimal import Decimal
from html import escape
from typing import Sequence

from tea_cupping.appkit import number

WIDTH, HEIGHT = 640, 300
LEFT, RIGHT, TOP, BOTTOM = 44, 628, 14, 262
Y_MIN, Y_MAX = Decimal(4), Decimal(20)  # D can never be below 4,0 or above 20,0
GUIDES = ((Decimal("18.2"), "Tốt"), (Decimal("15.2"), "Khá"), (Decimal("11.3"), "Đạt"))
TITLE = "Điểm D theo các phiên gần nhất"


def _y(value: Decimal) -> Decimal:
    clamped = min(max(value, Y_MIN), Y_MAX)
    return TOP + (Y_MAX - clamped) / (Y_MAX - Y_MIN) * (BOTTOM - TOP)


def _x(index: int, count: int) -> Decimal:
    if count == 1:
        return Decimal(LEFT + RIGHT) / 2
    return LEFT + Decimal(index) * (RIGHT - LEFT) / (count - 1)


def _n(value: Decimal) -> str:
    return f"{value:.1f}"


def line_chart(points: Sequence[tuple[str, Decimal]]) -> str:
    """points: (label such as '05/11', D) oldest first. Returns one <svg> string; every label is escaped."""
    out = [f'<svg class="trend-chart" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-label="{escape(TITLE)}" focusable="false">']
    for tick in (4, 8, 12, 16, 20):
        y = _n(_y(Decimal(tick)))
        out.append(f'<line class="grid" x1="{LEFT}" x2="{RIGHT}" y1="{y}" y2="{y}" stroke="currentColor" stroke-opacity="0.15"/>')
        out.append(f'<text class="tick" x="{LEFT - 6}" y="{y}" text-anchor="end" dominant-baseline="middle" fill="currentColor">{tick}</text>')
    for level, label in GUIDES:
        y = _n(_y(level))
        out.append(f'<line class="guide" x1="{LEFT}" x2="{RIGHT}" y1="{y}" y2="{y}" stroke="currentColor" stroke-dasharray="5 4"/>')
        out.append(f'<text class="guide-label" x="{RIGHT}" y="{_n(_y(level) - 4)}" text-anchor="end" fill="currentColor">'
                   f'{number(level, 1)} · {label}</text>')
    if not points:
        out.append(f'<text class="empty-chart" x="{WIDTH // 2}" y="{HEIGHT // 2}" text-anchor="middle" fill="currentColor">Chưa có phiên nào đã chốt</text>')
        out.append("</svg>")
        return "".join(out)
    count = len(points)
    coords = [(_x(i, count), _y(d)) for i, (_, d) in enumerate(points)]
    if count > 1:
        out.append('<polyline class="series" fill="none" stroke="currentColor" stroke-width="2.5" points="'
                   + " ".join(f"{_n(x)},{_n(y)}" for x, y in coords) + '"/>')
    for (label, d), (x, y) in zip(points, coords):
        out.append(f'<circle class="dot" cx="{_n(x)}" cy="{_n(y)}" r="4.5" fill="currentColor">'
                   f'<title>{escape(label)}: {number(d, 1)}</title></circle>')
        out.append(f'<text class="tick" x="{_n(x)}" y="{HEIGHT - 8}" text-anchor="middle" fill="currentColor">{escape(label)}</text>')
    out.append("</svg>")
    return "".join(out)
