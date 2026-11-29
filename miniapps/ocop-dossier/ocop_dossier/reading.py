# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Đọc chữ trên bản scan và nhặt số giấy, ngày cấp, ngày hết hạn để điền sẵn vào form.

The text comes from Tesseract (an LSTM recogniser, Vietnamese data) or, for a PDF with a text layer, from pdftotext.
The fields are picked by fixed rules, not guessed by a language model: a field is filled only when a keyword says what
it is, and a person checks the values and saves them. Both tools run as separate processes with a time limit.
"""
import os
import io
import re
import shutil
import subprocess
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from PIL import Image

from ocop_dossier import scans

TIME_BUDGET_S = 45.0  # reading goes on after the upload answered (main.read_in_background)
SLOT_WAIT_S = 30.0
PDF_PAGES = 2
PDF_SIDE = 1800  # pages are rendered to this many pixels on the long side, whatever page size the PDF claims
OCR_SIDE = 1600  # a dense A4 page at 2000 px takes twice as long on half a CPU and reads no better
CHILD_MEMORY = 200 * 1024 * 1024  # a tool that needs more fails cleanly instead of getting the container killed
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
    if shutil.which("prlimit"):  # in the app image (util-linux); not on a developer's Mac
        args = ["prlimit", f"--as={CHILD_MEMORY}", "--", *args]
    try:
        done = subprocess.run(args, input=stdin, capture_output=True, timeout=left, check=True,
                              env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    except (OSError, subprocess.SubprocessError) as exc:
        raise ReadError(f"{args[-1] if args[0] == 'prlimit' else args[0]}: {type(exc).__name__}") from exc
    return done.stdout


def _shrunk(image: bytes) -> bytes:
    """The picture in grey with its long side at most OCR_SIDE."""
    try:
        with Image.open(io.BytesIO(image), formats=("JPEG", "PNG")) as picture:
            grey = picture.convert("L")
    except (OSError, ValueError, SyntaxError) as exc:
        raise ReadError("not a picture") from exc
    grey.thumbnail((OCR_SIDE, OCR_SIDE))
    out = io.BytesIO()
    grey.save(out, "PNG")
    return out.getvalue()


def _ocr(image: bytes, deadline: float) -> str:
    image = _shrunk(image)
    return _run(["tesseract", "stdin", "stdout", "-l", "vie", "--psm", "3"], deadline, image).decode("utf-8", "replace")


def _pdf_text(data: bytes, deadline: float) -> str:
    with tempfile.TemporaryDirectory() as folder:  # /tmp is the only writable place in the container
        source = Path(folder, "scan.pdf")
        source.write_bytes(data)
        pages = ["-f", "1", "-l", str(PDF_PAGES)]
        layer = _run(["pdftotext", *pages, "-layout", str(source), "-"], deadline).decode("utf-8", "replace")
        if len("".join(layer.split())) >= MIN_TEXT_LAYER:
            return layer
        _run(["pdftoppm", *pages, "-scale-to", str(PDF_SIDE), "-gray", "-png", str(source), str(Path(folder, "page"))], deadline)
        return "\n".join(_ocr(page.read_bytes(), deadline) for page in sorted(Path(folder).glob("page*.png")))


def text_of(file_type: str, data: bytes) -> str:
    slot = scans.HEAVY_JOB  # shared with image decoding: one heavy job at a time in a 256 MB container
    if not slot.acquire(timeout=SLOT_WAIT_S):
        raise ReadError("busy")
    deadline = time.monotonic() + TIME_BUDGET_S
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
# A cue counts only right before its date: "Thông tư … ngày", "chè đen", "Đầu tư" must not turn into one.
_BEFORE_DATE = r"\W{0,4}(?:ngay\W{0,3})?$"
EXPIRY_CUE_RE = re.compile(r"(?:het\s*han(?:\s*vao)?|hieu\s*luc\s*den(?:\s*het)?|gia\s*tri\s*den(?:\s*het)?|thoi\s*han\s*den|"
                           r"\bden(?:\s*het)?\s*ngay|expir\w*(?:\s*date|\s*on)?|valid\s*(?:until|to))" + _BEFORE_DATE)
ISSUE_CUE_RE = re.compile(r"(?:ngay\s*cap|\bcap\s*ngay|ngay\s*ban\s*hanh|ngay\s*ky|ngay\s*chung\s*nhan|(?:ke\s*)?\btu\s*ngay|"
                          r"(?:hieu\s*luc|gia\s*tri)\s*(?:ke\s*)?tu|date\s*of\s*issue|issued(?:\s*on)?)" + _BEFORE_DATE)
# Dates that belong to something else: a cited law, an identity card, a birth day, a business registration, an amendment.
CITED_RE = re.compile(r"can\s*cu|nghi\s*dinh|thong\s*tu|\bluat\b|dau\s*tu|dang\s*ky\s*(?:kinh\s*doanh|doanh\s*nghiep)|"
                      r"dieu\s*chinh|sua\s*doi|bo\s*sung")
PERSON_RE = re.compile(r"cccd|cmnd|can\s*cuoc|chung\s*minh\s*(?:nhan\s*dan|thu)|ho\s*chieu|ngay\s*sinh|sinh\s*ngay|nam\s*sinh")
YEARS_RE = re.compile(r"(?:thoi\s*han|hieu\s*luc|gia\s*tri)[^\n\d]{0,30}(\d{1,2})\s*(?:\([^)]*\)\s*)?nam\b")
ABOUT_PAPER_RE = re.compile(r"giay|chung\s*nhan|phieu|ban\s*(?:tu\s*)?cong\s*bo|hop\s*dong")
SHELF_LIFE_RE = re.compile(r"su\s*dung|bao\s*quan")
# "Số: 12/GCN-SNN", "Số giấy chứng nhận: VG-2026-0187", "Mã số: …". "Số" counts at the start of a line or after the name of
# a paper, so "Cơ sở: 15 …" and "Hồ sơ số" do not; tax and business numbers never do.
NUMBER_RE = re.compile(
    r"(?:\bma\s*so(?!\s*(?:thue|doanh\s*nghiep|vung))|"
    r"(?:^[ \t|]*|(?<=chung nhan )|(?<=quyet dinh )|(?<=phieu )|(?<=hop dong ))"
    r"so(?:\s*(?:giay(?:\s*chung\s*nhan)?|gcn|chung\s*chi|phieu|hop\s*dong|dang\s*ky))?)\s*[:.]\s*", re.M)
VALUE_RE = re.compile(r"[A-Za-zĐđƯưƠơ0-9][A-Za-zĐđƯưƠơ0-9./\-_]{0,60}(?:[ \t]?[/\-][ \t]?[A-Za-zĐđƯưƠơ0-9./\-_]{1,30})*")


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


def _foreign(folded: str, start: int, previous_end: int) -> bool:
    """Whether the date at `start` belongs to a cited law, a person's papers and the like."""
    line = folded.rfind("\n", 0, start) + 1
    line_above = folded.rfind("\n", 0, max(line - 1, 0)) + 1
    end = folded.find("\n", start)
    if PERSON_RE.search(folded[line_above:end if end >= 0 else len(folded)]):
        return True
    return bool(CITED_RE.search(folded[max(previous_end, start - 90):start]))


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
        # The words just before this date, not reaching back over the previous one ("ngay" is part of the date match).
        before = folded[max(previous_end, start - 45):start] + ("ngay " if folded.startswith("ngay", start) else "")
        foreign = _foreign(folded, start, previous_end)
        previous_end = end
        if foreign:
            continue
        if EXPIRY_CUE_RE.search(before):
            expires = expires or day
        elif ISSUE_CUE_RE.search(before):
            issued = issued or day
        elif folded.startswith("ngay", start) and "thang" in folded[start:end]:
            signed = day  # "Thái Nguyên, ngày 2 tháng 3 năm 2026" above the signature: the last such line counts
    issued = issued or signed
    if expires is None and issued is not None:
        for years in YEARS_RE.finditer(folded):
            around = folded[max(0, years.start() - 80):years.end()]
            if (1 <= int(years.group(1)) <= 20 and ABOUT_PAPER_RE.search(around)
                    and not SHELF_LIFE_RE.search(folded[max(0, years.start() - 30):years.end() + 20])):
                expires = _add_years(issued, int(years.group(1)))
                break
    if issued and expires and expires < issued:
        expires = None
    return Fields(_number(text, folded), issued, expires)


def read_fields(file_type: str, data: bytes) -> Fields:
    return extract(text_of(file_type, data))
