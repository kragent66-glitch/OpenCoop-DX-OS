# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
from ocop_dossier import criteria


def test_part_sums():
    sums = {part: sum(c.max for c in criteria.in_part(part)) for part in "ABC"}
    assert sums == {"A": 40, "B": 25, "C": 35}
    assert {code: top for code, _, top in criteria.PARTS} == sums


def test_levels_run_from_zero_to_the_max():
    for c in criteria.CRITERIA:
        assert c.levels[0] == 0 and c.levels[-1] == c.max, c.code
        assert list(c.levels) == sorted(set(c.levels)), c.code


def test_codes_are_unique_and_docs_exist():
    codes = [c.code for c in criteria.CRITERIA]
    assert len(codes) == len(set(codes)) == 17
    keys = [d.key for d in criteria.DOCUMENTS]
    assert len(keys) == len(set(keys)) == 9
    for c in criteria.CRITERIA:
        assert c.code.startswith(c.part)
        assert all(key in criteria.DOC_BY_KEY for key in c.docs), c.code


def test_required_documents():
    assert [d.key for d in criteria.DOCUMENTS if d.required] == [
        "vietgap", "attp", "kiem_nghiem", "tu_cong_bo", "dang_ky_htx", "hop_dong_lien_ket", "anh_bao_bi"]
    assert [d.key for d in criteria.DOCUMENTS if d.has_expiry] == ["vietgap", "attp", "kiem_nghiem", "nhan_hieu"]
