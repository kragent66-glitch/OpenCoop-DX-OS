# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Đọc chữ trên bản scan và nhặt số giấy, ngày cấp, ngày hết hạn để điền sẵn vào form.

The text comes from Tesseract (an LSTM recogniser, Vietnamese data) or, for a PDF with a text layer, from pdftotext.
The fields are picked by fixed rules, not guessed by a language model: a field is filled only when a keyword says what
it is, and a person checks the values and saves them. Both tools run as separate processes with a time limit.
"""
import os
import re
import subprocess
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from ocop_dossier import scans

TIME_BUDGET_S = 7.0  # the web gives an app 10 s for the whole request, upload included
PDF_PAGES = 2
PDF_DPI = 150
MIN_TEXT_LAYER = 40  # fewer characters than this: the PDF is a picture, read it with Tesseract
MAX_TEXT = 20_000


class ReadError(Exception):
    """The scan could not be read (tool missing, too slow, busy or broken file)."""


@dataclass(frozen=True)
class Fields:
    number: str = ""
    issued_on: date | None = None
    expires_on: date | None = None

    @property
    def found(self) -> bool:
        return bool(self.number or self.issued_on or self.expires_on)


# ---------- Text ----------

def _run(args: list[str], deadline: float, stdin: bytes | None = None) -> bytes:
    left = deadline - time.monotonic()
    if left <= 0:
        raise ReadError("out of time")
    try:
        done = subprocess.run(args, input=stdin, capture_output=True, timeout=left, check=True,
                              env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    except (OSError, subprocess.SubprocessError) as exc:
        raise ReadError(f"{args[0]}: {type(exc).__name__}") from exc
    return done.stdout


def _ocr(image: bytes, deadline: float) -> str:
    return _run(["tesseract", "stdin", "stdout", "-l", "vie", "--psm", "3"], deadline, image).decode("utf-8", "replace")


def _pdf_text(data: bytes, deadline: float) -> str:
    with tempfile.TemporaryDirectory() as folder:  # /tmp is the only writable place in the container
        source = Path(folder, "scan.pdf")
        source.write_bytes(data)
        pages = ["-f", "1", "-l", str(PDF_PAGES)]
        layer = _run(["pdftotext", *pages, "-layout", str(source), "-"], deadline).decode("utf-8", "replace")
        if len("".join(layer.split())) >= MIN_TEXT_LAYER:
            return layer
        _run(["pdftoppm", *pages, "-r", str(PDF_DPI), "-gray", "-png", str(source), str(Path(folder, "page"))], deadline)
        return "\n".join(_ocr(page.read_bytes(), deadline) for page in sorted(Path(folder).glob("page*.png")))


def text_of(file_type: str, data: bytes) -> str:
    deadline = time.monotonic() + TIME_BUDGET_S
    slot = scans._SLOTS  # shared with image decoding: one heavy job at a time in a 256 MB container
    if not slot.acquire(timeout=1):
        raise ReadError("busy")
    try:
        text = _pdf_text(data, deadline) if file_type == "pdf" else _ocr(data, deadline)
    finally:
        slot.release()
    return unicodedata.normalize("NFC", text)[:MAX_TEXT]


# ---------- Fields ----------

def fold(text: str) -> str:
    """Lower case without Vietnamese marks, character for character, so a position in it is the same position in the
    original; recognition often gets a mark wrong, the base letter much less often."""
    out = []
    for char in text:
        if char in "đĐ":
            out.append("d")
        else:
            base = unicodedata.normalize("NFD", char)[0].lower()
            out.append(base[0] if base else char)
    return "".join(out)


DATE_RE = re.compile(
    r"(?:ngay\s*)?\b(\d{1,2})\s*(?:[/.\-]\s*(\d{1,2})\s*[/.\-]|thang\s*(\d{1,2})\s*nam)\s*(\d{4})\b")
EXPIRY_CUE_RE = re.compile(r"(het\s*han|co\s*hieu\s*luc\s*den|hieu\s*luc\s*den|gia\s*tri\s*den|thoi\s*han\s*den|den\s*het|"
                           r"\bden\b|expir|valid\s*(?:until|to))")
ISSUE_CUE_RE = re.compile(r"(ngay\s*cap|cap\s*ngay|ngay\s*ban\s*hanh|ngay\s*ky|ngay\s*chung\s*nhan|hieu\s*luc\s*(?:ke\s*)?tu|"
                          r"gia\s*tri\s*(?:ke\s*)?tu|\btu\b|date\s*of\s*issue|issued)")
YEARS_RE = re.compile(r"(?:thoi\s*han|hieu\s*luc|gia\s*tri)[^\n\d]{0,30}(\d{1,2})\s*(?:\([^)]*\)\s*)?nam\b")
# "Số: 12/GCN-SNN", "Số giấy chứng nhận: VG-2026-0187", "Mã số: ..." — never a phone or tax number.
NUMBER_RE = re.compile(
    r"(?<!dien thoai )(?<!tai khoan )\b(?:ma\s*so(?!\s*(?:thue|doanh\s*nghiep|vung))|"
    r"so(?:\s*(?:giay(?:\s*chung\s*nhan)?|gcn|chung\s*chi|phieu|hop\s*dong|dang\s*ky))?)\s*[:.]\s*")
VALUE_RE = re.compile(r"[A-Za-zĐđƯưƠơ0-9][A-Za-zĐđƯưƠơ0-9./\-_]{0,60}(?:\s?[/\-]\s?[A-Za-zĐđƯưƠơ0-9./\-_]{1,30})*")


def _dates(folded: str) -> list[tuple[int, int, date]]:
    out = []
    for m in DATE_RE.finditer(folded):
        day, month, year = int(m.group(1)), int(m.group(2) or m.group(3)), int(m.group(4))
        if 2000 <= year <= 2100:
            try:
                out.append((m.start(), m.end(), date(year, month, day)))
            except ValueError:
                continue
    return out


def _last_cue(pattern: re.Pattern, text: str) -> int:
    found = [m.end() for m in pattern.finditer(text)]
    return found[-1] if found else -1


def _add_years(day: date, years: int) -> date:
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # 29/02
        return day.replace(year=day.year + years, day=28)


def _number(text: str, folded: str) -> str:
    for m in NUMBER_RE.finditer(folded):
        value = VALUE_RE.match(text, m.end())
        if value:
            candidate = re.sub(r"\s", "", value.group(0)).strip("./-_")
            if any(c.isdigit() for c in candidate) and not DATE_RE.fullmatch(fold(candidate)) and len(candidate) <= 80:
                return candidate
    return ""


def extract(text: str) -> Fields:
    folded = fold(text)
    issued = expires = signed = None
    previous_end = 0
    for start, end, day in _dates(folded):
        # The words just before this date, not reaching back over the previous date.
        before = folded[max(previous_end, start - 60):start]
        expiry_at, issue_at = _last_cue(EXPIRY_CUE_RE, before), _last_cue(ISSUE_CUE_RE, before)
        if expiry_at > issue_at:
            expires = expires or day
        elif issue_at >= 0:
            issued = issued or day
        elif "ngay" in folded[start:start + 5] and "thang" in folded[start:end]:
            signed = day  # "Thái Nguyên, ngày 2 tháng 3 năm 2026" above the signature: the last such line counts
        previous_end = end
    issued = issued or signed
    if expires is None and issued is not None:
        years = YEARS_RE.search(folded)
        if years and 1 <= int(years.group(1)) <= 20:
            expires = _add_years(issued, int(years.group(1)))
    if issued and expires and expires < issued:
        expires = None
    return Fields(_number(text, folded), issued, expires)


def read_fields(file_type: str, data: bytes) -> Fields:
    return extract(text_of(file_type, data))
