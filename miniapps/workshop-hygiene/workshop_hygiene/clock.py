# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Giờ Việt Nam. Mọi nơi trong app lấy giờ từ now() và today() ở đây, để test thay được bằng monkeypatch."""
import calendar
from datetime import date, datetime, timedelta, timezone

VN_TZ = timezone(timedelta(hours=7))  # Asia/Ho_Chi_Minh: UTC+7, không có giờ mùa hè, nên không cần tzdata


def now() -> datetime:
    return datetime.now(timezone.utc)


def vn_date_of(instant: datetime) -> date:
    """The Vietnamese calendar day of an instant; a naive datetime is read as UTC (the core stores UTC without a zone)."""
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=timezone.utc)
    return instant.astimezone(VN_TZ).date()


def today() -> date:
    return vn_date_of(now())


def day_start_utc(day: date) -> datetime:
    """00:00 of a Vietnamese day as a naive UTC datetime (the core's `timestamp` columns have no zone)."""
    return datetime(day.year, day.month, day.day) - timedelta(hours=7)


def add_months(day: date, months: int) -> date:
    """The same day-of-month `months` later (or earlier), clamped to the end of a shorter month."""
    index = day.year * 12 + day.month - 1 + months
    year, month = divmod(index, 12)
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))
