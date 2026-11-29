# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Which tasks the agent proposes: the five situations of the design, the order, the cap and the duplicates."""
from datetime import date, timedelta

from workshop_hygiene.status import CalRec
from workshop_hygiene.suggestions import MachineFacts, Production, ScaleFacts, pick

TODAY = date(2030, 5, 15)


def scale(sid, days_left, result="dat", latest=True):
    due = TODAY + timedelta(days=days_left)
    return ScaleFacts(sid, f"C{sid}", f"Cân {sid}", CalRec(TODAY - timedelta(days=300), due, result) if latest else None)


def machine(mid, days_left, every=30):
    return MachineFacts(mid, f"M{mid}", f"Máy {mid}", every, TODAY + timedelta(days=days_left - every))


def subjects(found):
    return [s["subjects"][0] for s in found]


def test_scale_calibration_windows():
    found = pick(TODAY, [scale("a", 16), scale("b", 15), scale("c", 4), scale("d", 3), scale("e", 0)], [], set(), None, True)
    assert subjects(found) == [f"cal:{i}:{(TODAY + timedelta(days=n)).isoformat()}:{w}"
                               for i, n, w in (("e", 0, 3), ("d", 3, 3), ("c", 4, 15), ("b", 15, 15))]
    first = found[0]
    assert first["action"] == "followup.create"
    assert first["payload"] == {"kind": "hieu_chuan", "due_on": "2030-05-15", "title_vi": "Hiệu chuẩn Cân e (Ce)", "equipment_id": "e"}
    assert "còn 0 ngày" in first["reason_vi"]
    assert "Nên đặt lịch kiểm tra trước vụ thu mua" in found[2]["reason_vi"] and "còn 4 ngày" in found[2]["reason_vi"]


def test_overdue_missing_and_failed_calibration_are_due_today_and_come_first():
    found = pick(TODAY, [scale("a", 2), scale("b", -3), scale("c", 0, latest=False), scale("d", 200, result="khong_dat")],
                 [], set(), None, True)
    overdue = [s for s in found if s["subjects"][0].endswith("qua_han")]
    assert len(overdue) == 3 and found[:3] == overdue and all(s["payload"]["due_on"] == "2030-05-15" for s in overdue)
    reasons = {s["subjects"][0].split(":")[1]: s["reason_vi"] for s in overdue}
    assert "quá hạn hiệu chuẩn 3 ngày" in reasons["b"] and "chưa có hiệu chuẩn" in reasons["c"] and "không đạt" in reasons["d"]


def test_machines_are_suggested_three_days_before_the_due_date():
    found = pick(TODAY, [], [machine("a", 4), machine("b", 3), machine("c", -1)], set(), None, True)
    assert subjects(found) == [f"mnt:c:{(TODAY - timedelta(days=1)).isoformat()}:qua_han",
                               f"mnt:b:{(TODAY + timedelta(days=3)).isoformat()}:3"]
    assert found[0]["payload"] == {"kind": "bao_duong", "due_on": "2030-05-15", "title_vi": "Bảo dưỡng Máy c (Mc)", "equipment_id": "c"}
    assert "đến hạn bảo dưỡng ngày 14/05/2030" in found[0]["reason_vi"]
    assert pick(TODAY, [], [MachineFacts("n", "Mn", "Máy n", 30, None)], set(), None, True) == []  # never recorded: no due date


def test_hygiene_suggestion_names_only_the_groups_with_a_count():
    found = pick(TODAY, [], [], set(), Production(2, 0, 1), started_today=False)
    assert found == [{"action": "followup.create",
                      "payload": {"kind": "ve_sinh", "due_on": "2030-05-15", "title_vi": "Ghi sổ vệ sinh đầu ca ngày 15/05/2030"},
                      "labels": {"work_date": "15/05/2030"},
                      "reason_vi": "Hôm nay HTX có 2 lô mới, 1 mẻ sao nhưng chưa ghi nhật ký vệ sinh đầu ca.",
                      "subjects": ["hyg:2030-05-15"]}]
    assert pick(TODAY, [], [], set(), Production(2, 0, 1), started_today=True) == []
    assert pick(TODAY, [], [], set(), Production(0, 0, 0), started_today=False) == []
    assert pick(TODAY, [], [], set(), None, started_today=False) == []  # core unreadable: no hygiene line


def test_open_tasks_silence_their_suggestion_and_the_list_is_capped():
    open_tasks = {("hieu_chuan", "a", (TODAY + timedelta(days=3)).isoformat()), ("ve_sinh", None, TODAY.isoformat())}
    found = pick(TODAY, [scale("a", 3), scale("b", 3)], [], open_tasks, Production(1, 1, 1), False)
    assert subjects(found) == [f"cal:b:{(TODAY + timedelta(days=3)).isoformat()}:3"]
    many = pick(TODAY, [scale(str(i), -i - 1) for i in range(15)], [], set(), None, True)
    assert len(many) == 10
    assert [s["subjects"][0].split(":")[1] for s in many][:3] == ["14", "13", "12"]  # the longest overdue first


def test_payloads_hold_no_floats():
    found = pick(TODAY, [scale("a", 3)], [machine("b", 1)], set(), Production(1, 2, 3), False)
    assert found and all(isinstance(v, str) for s in found for v in s["payload"].values())
