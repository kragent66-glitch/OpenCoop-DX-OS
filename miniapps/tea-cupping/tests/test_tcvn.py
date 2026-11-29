# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from decimal import Decimal as D

import pytest

from tea_cupping import tcvn


def cards(*rows):
    """Half-point cards from (appearance, liquor, aroma, taste) in points."""
    return [dict(zip(tcvn.KEYS, (int(D(str(v)) * 2) for v in row))) for row in rows]


def test_weights_and_maximum():
    assert [c.k for c in tcvn.CRITERIA] == [D("1.0"), D("0.6"), D("1.2"), D("1.2")]
    assert sum(c.k for c in tcvn.CRITERIA) == D("4.0")
    assert [c.max_weighted for c in tcvn.CRITERIA] == [D("5.0"), D("3.0"), D("6.0"), D("6.0")]
    assert tcvn.total({k: D(5) for k in tcvn.KEYS}) == D("20.0") == tcvn.TOTAL_MAX
    assert tcvn.total({k: D(1) for k in tcvn.KEYS}) == D("4.0")


@pytest.mark.parametrize("d, key", [("20.0", "tot"), ("18.2", "tot"), ("18.1", "kha"), ("15.2", "kha"),
                                    ("15.1", "dat"), ("11.3", "dat"), ("11.2", "kem"), ("7.3", "kem"),
                                    ("7.2", "hong"), ("4.0", "hong")])
def test_grade_boundaries(d, key):
    assert tcvn.grade(D(d)).key == key


def test_all_ones_is_hong():
    assert tcvn.grade(tcvn.total({k: D(1) for k in tcvn.KEYS})).label == "Hỏng"


def test_grade_rounds_half_up_before_grading():
    assert tcvn.grade(D("18.15")).key == "tot" and tcvn.half_up(D("18.15")) == D("18.2")
    assert tcvn.grade(D("18.14")).key == "kha" and tcvn.half_up(D("18.14")) == D("18.1")
    assert tcvn.half_up(D("2.5")) == D("2.5") and tcvn.half_up(D("0.05")) == D("0.1")


def test_grade_labels_notes_and_warning():
    by = tcvn.GRADE_BY_KEY
    assert [by[k].label for k in ("tot", "kha", "dat", "kem", "hong")] == ["Tốt", "Khá", "Đạt", "Kém", "Hỏng"]
    assert by["kha"].note == "Hàng thương phẩm chủ lực"
    assert [g.warn for g in tcvn.GRADES] == [False, False, False, True, True]
    assert tcvn.PASSING == ("tot", "kha", "dat")


def test_panel_mean_spread_and_flag():
    p = tcvn.panel(cards((4, 4, 4, 4), (4, 4.5, 3, 4.5), (5, 4, 4, 4)))
    assert p.count == 3
    assert p.means["appearance"] == D("13") / 3
    assert p.spreads["appearance"] == D("1.0") and "appearance" not in p.flags  # exactly 1,0: no flag
    assert p.spreads["aroma"] == D("1.0") and p.spreads["taste"] == D("0.5")
    q = tcvn.panel(cards((4, 4, 4, 4), (4, 4, 5, 4), (4, 4, 3.5, 4)))
    assert q.spreads["aroma"] == D("1.5") and q.flags == ("aroma",)


def test_panel_with_one_card_has_no_spread():
    p = tcvn.panel(cards((3.5, 4, 4.5, 5)))
    assert all(s == 0 for s in p.spreads.values()) and p.flags == ()
    assert p.total == D("3.5") + D("2.4") + D("5.4") + D("6.0")
    assert tcvn.panel([]) is None


def test_panel_total_uses_means_exactly():
    p = tcvn.panel(cards((5, 5, 5, 5), (4, 4, 4, 4)))
    assert p.means == {k: D("4.5") for k in tcvn.KEYS}
    assert p.total == D("18.0") and p.grade.key == "kha"
    assert p.weighted_means["liquor"] == D("2.70")


def test_tag_keys_unique_and_complete():
    keys = [key for c in tcvn.CRITERIA for key, _ in c.tags]
    assert len(keys) == len(set(keys)) == 22
    assert tcvn.valid_tags(["xoan_chat", "lo"]) and not tcvn.valid_tags(["bad"])
    assert not tcvn.valid_tags(keys[:13])
    assert tcvn.TAG_CRITERION["com_non"] == "aroma"


def test_tag_summary_orders_by_count():
    out = tcvn.tag_summary([["com_non", "chat_diu"], ["thom_thanh", "chat_diu"], ["thom_thanh", "chat_diu"], []])
    assert [(c.key, items) for c, items in out] == [
        ("aroma", [("Thơm thanh", 2), ("Hương cốm non", 1)]), ("taste", [("Chát dịu", 3)])]


def test_parse_score_takes_the_stored_half_points():
    assert [tcvn.parse_score(str(h)) for h in range(2, 11)] == list(range(2, 11))
    for bad in ("", "0", "1", "11", "3.5", "3,5", "abc", "-2", "٣", "007", "100"):
        assert tcvn.parse_score(bad) is None, bad
    assert tcvn.parse_score(" 7 ") == 7


def means(aroma, taste):
    return {"appearance": D(4), "liquor": D(4), "aroma": D(aroma), "taste": D(taste)}


def test_drop_alert_rules():
    three = [means(4, 4)] * 3
    assert tcvn.drop_alert(means(4, 4), [means(4, 4)] * 2) is None  # fewer than three
    alert = tcvn.drop_alert(means(3, 4), three)
    assert alert.startswith("Điểm Mùi thấp hơn trung bình 3 phiên trước 1 điểm.")
    assert "nhiệt độ sao sấy hoặc độ ẩm bảo quản" in alert and "Vị" not in alert.split("Nên")[0]
    assert tcvn.drop_alert(means("3.5", 4), three) is None  # drop of 0,5
    both = tcvn.drop_alert(means(2, "2.5"), three)
    assert "Mùi" in both and "Vị" in both and "1,5 điểm" in both


def test_status_and_labels():
    assert [tcvn.status(0, False), tcvn.status(2, False), tcvn.status(2, True)] == ["cho", "dang", "chot"]
    assert tcvn.CHECK_TYPES["dau_me"] == "Kiểm tra đầu mẻ sao"
    assert tcvn.score_text(7) == "3,5" and tcvn.score_text(10) == "5"


def test_every_criterion_has_five_level_texts():
    for c in tcvn.CRITERIA:
        assert len(c.levels) == 5 and all(text.strip() for text in c.levels), c.key
        assert len(set(c.levels)) == 5, c.key


@pytest.mark.parametrize("score, level", [("1.0", 1), ("1.4", 1), ("1.5", 2), ("2.5", 3), ("3.49", 3), ("3.5", 4),
                                          ("4.75", 5), ("5.0", 5)])
def test_remark_level_rounds_half_up(score, level):
    assert tcvn.remark_level(D(score)) == level


def test_remark_returns_the_level_text():
    assert tcvn.remark("aroma", D("4.0")) == "Thơm rõ, dễ chịu"
    assert tcvn.remark("taste", D("2.5")) == "Chát vừa, hậu ngắn"
    assert tcvn.remark("liquor", D("1.0")) == "Đỏ sẫm, đục, có cặn"
    assert tcvn.remark("appearance", D("5.0")).startswith("Cánh xoăn chặt, đều")
    for c in tcvn.CRITERIA:
        assert [tcvn.remark(c.key, D(n)) for n in range(1, 6)] == list(c.levels)
