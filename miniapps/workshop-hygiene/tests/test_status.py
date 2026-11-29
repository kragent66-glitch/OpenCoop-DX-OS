# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Pure rules: colours of calibration, quick check and maintenance, today's hygiene, OCOP numbers, Vietnam time."""
from datetime import date, datetime, timedelta, timezone

import pytest

from workshop_hygiene import checklist, clock, status
from workshop_hygiene.status import GREEN, NONE, RED, YELLOW, CalRec, CheckRec

TODAY = date(2030, 5, 15)


def cal(days_left, result="dat"):
    return CalRec(TODAY - timedelta(days=300), TODAY + timedelta(days=days_left), result)


def check(days_ago=0, within=True, reference=5000, reading=5010, tolerance=20):
    return CheckRec(TODAY - timedelta(days=days_ago), within, reference, reading, tolerance)


def test_checklist_has_the_five_items_in_order():
    assert checklist.ITEM_KEYS == ("san_khu_heo", "dung_cu_may", "ban_can", "con_trung", "bao_ho_hoa_chat")
    assert set(checklist.ITEM_SHORT) == set(checklist.ITEM_KEYS) and len(checklist.DEFAULT_AREAS) == 6
    assert checklist.allowed_days(TODAY) == [TODAY, date(2030, 5, 14), date(2030, 5, 13)]


@pytest.mark.parametrize("latest, level, text", [
    (None, RED, "Chưa có hiệu chuẩn"),
    (cal(100, "khong_dat"), RED, "Lần hiệu chuẩn gần nhất không đạt"),
    (cal(-1), RED, "Quá hạn 1 ngày"),
    (cal(0), YELLOW, "Còn 0 ngày (hạn 15/05/2030)"),
    (cal(30), YELLOW, "Còn 30 ngày (hạn 14/06/2030)"),
    (cal(31), GREEN, "Còn hạn đến 15/06/2030"),
])
def test_calibration_colours(latest, level, text):
    light = status.calibration_light(latest, TODAY)
    assert (light.level, light.text) == (level, text)


@pytest.mark.parametrize("latest, days, level, text", [
    (None, 7, YELLOW, "Chưa kiểm tra nhanh"),
    (check(0), 1, GREEN, "Kiểm tra nhanh ngày 15/05/2030 đạt"),
    (check(1), 1, YELLOW, "Chưa kiểm tra nhanh"),
    (check(6), 7, GREEN, "Kiểm tra nhanh ngày 09/05/2030 đạt"),
    (check(7), 7, YELLOW, "Chưa kiểm tra nhanh"),
    (check(0, within=False, reading=5030), 7, RED, "Lệch 30 g (cho phép 20 g)"),
])
def test_quick_check_colours(latest, days, level, text):
    light = status.quick_check_light(latest, TODAY, days)
    assert (light.level, light.text) == (level, text)


def test_a_scale_takes_the_worse_of_its_two_lights():
    assert status.scale_light(cal(100), check(0), TODAY, 7).level == GREEN
    assert status.scale_light(cal(100), None, TODAY, 7).level == YELLOW
    assert status.scale_light(cal(10), check(0), TODAY, 7).level == YELLOW
    assert status.scale_light(cal(-5), check(0), TODAY, 7).level == RED
    assert status.scale_light(cal(100), check(0, within=False, reading=9000), TODAY, 7).level == RED


@pytest.mark.parametrize("last_done_days_ago, every, level, text", [
    (None, 30, YELLOW, "Chưa ghi lần bảo dưỡng nào"),
    (31, 30, RED, "Quá hạn 1 ngày"),
    (23, 30, YELLOW, "Đến kỳ trong tuần (hạn 22/05/2030)"),   # 7 days left
    (22, 30, GREEN, "Còn hạn đến 23/05/2030"),                  # 8 days left
    (30, 30, YELLOW, "Đến kỳ trong tuần (hạn 15/05/2030)"),
    (5, None, NONE, "—"),
])
def test_maintenance_colours(last_done_days_ago, every, level, text):
    last = TODAY - timedelta(days=last_done_days_ago) if last_done_days_ago is not None else None
    light = status.maintenance_light(last, every, TODAY)
    assert (light.level, light.text) == (level, text)


def test_hygiene_today():
    assert status.hygiene_today([]).text == "Chưa thực hiện"
    assert status.hygiene_today([("cuoi_ca", 0)]).text == "Chưa thực hiện"  # no start-of-shift log yet
    assert status.hygiene_today([("dau_ca", 1)]).text == "Có mục không đạt cần khắc phục"
    assert status.hygiene_today([("dau_ca", 0), ("cuoi_ca", 2)]).level == RED
    assert (status.hygiene_today([("dau_ca", 0)]).level, status.hygiene_today([("dau_ca", 0)]).text) == (GREEN, "Đạt")


def day(n):
    return date(2030, 5, n)


def test_ocop_metrics_with_and_without_the_core():
    entries = [(day(1), "dau_ca", 0), (day(1), "cuoi_ca", 0),   # full day
               (day(2), "dau_ca", 0),                             # no end-of-shift log
               (day(3), "dau_ca", 0), (day(3), "cuoi_ca", 1)]     # a failed item not remediated
    levels = [GREEN, YELLOW, RED, GREEN]
    with_core = status.ocop_metrics(entries, {day(2), day(9)}, levels)
    assert (with_core["production_days"], with_core["full_days"], with_core["hygiene_ratio"]) == (4, 1, 0.25)
    assert (with_core["scales_active"], with_core["scales_in_date"], with_core["scales_in_date_ratio"]) == (4, 3, 0.75)
    assert with_core["lots_source"] == "core" and with_core["window_days"] == 365
    without = status.ocop_metrics(entries, None, levels)
    assert (without["production_days"], without["hygiene_ratio"], without["lots_source"]) == (3, round(1 / 3, 4), "unavailable")


def test_ocop_metrics_with_nothing_to_divide():
    empty = status.ocop_metrics([], set(), [])
    assert empty["hygiene_ratio"] is None and empty["scales_in_date_ratio"] is None
    assert (empty["production_days"], empty["scales_active"]) == (0, 0)


def test_vietnam_day_changes_at_17_utc():
    assert clock.vn_date_of(datetime(2030, 5, 15, 16, 59, tzinfo=timezone.utc)) == date(2030, 5, 15)
    assert clock.vn_date_of(datetime(2030, 5, 15, 17, 0, tzinfo=timezone.utc)) == date(2030, 5, 16)
    assert clock.vn_date_of(datetime(2030, 5, 15, 17, 0)) == date(2030, 5, 16)  # naive = UTC, as the core stores it
    assert clock.day_start_utc(date(2030, 5, 16)) == datetime(2030, 5, 15, 17, 0)


def test_today_follows_now(monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: datetime(2030, 5, 15, 18, 30, tzinfo=timezone.utc))
    assert clock.today() == date(2030, 5, 16)


def test_add_months_clamps_to_the_end_of_a_short_month():
    assert clock.add_months(date(2030, 1, 31), 1) == date(2030, 2, 28)
    assert clock.add_months(date(2030, 5, 15), 12) == date(2031, 5, 15)
    assert clock.add_months(date(2030, 1, 15), -2) == date(2029, 11, 15)
