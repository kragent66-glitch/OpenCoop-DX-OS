# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Ảnh mẫu trà và ảnh scan phiếu giấy: nhận JPEG, PNG hoặc WebP, thu về tối đa 1600 px và lưu lại dạng JPEG không metadata.

Re-encoding drops every EXIF block (GPS position of the phone included) and anything hidden in the file, and keeps
each stored photo small enough for the app's own database.
"""
import io
import threading
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_STORED_BYTES = 1_500_000
MAX_SIDE = 1600
MAX_PER_SESSION = 6
OPEN_FORMATS = ("JPEG", "PNG", "WEBP")  # the only Pillow parsers that ever run on an upload
ACCEPTED_FORMATS = OPEN_FORMATS + ("MPO",)  # the JPEG parser reports MPO for a phone JPEG with a second picture
PARALLEL = 1  # images decoded at once: the app's container has 256 MB
BUSY_WAIT_S = 5
_SLOTS = threading.BoundedSemaphore(PARALLEL)
MAX_PIXELS = 25_000_000
MAX_PIXELS_FULL = 13_000_000  # PNG and WebP decode at full size: above this the 256 MB container runs out of memory  # about a 6000 x 4000 phone photo; checked from the header, before any pixel is decoded
Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # Pillow only refuses at twice this, so process() checks the size itself

KINDS = {"canh_kho": "Cánh trà khô", "nuoc_tra": "Nước trà", "ba_tra": "Bã trà", "phieu_giay": "Ảnh scan phiếu chấm giấy"}
SAMPLE_KINDS = ("canh_kho", "nuoc_tra", "ba_tra")  # shown on the print and the public sheet; scans stay internal

TOO_LARGE = "Ảnh quá lớn, tối đa 8 MB."
NOT_AN_IMAGE = "Tệp không phải ảnh JPEG, PNG hoặc WebP."
TOO_MANY = f"Tối đa {MAX_PER_SESSION} ảnh cho một phiên."
TOO_BIG_PICTURE = "Ảnh có kích thước quá lớn (ảnh JPEG tối đa khoảng 25 triệu điểm ảnh, PNG và WebP 13 triệu)."
BUSY = "Hệ thống đang xử lý ảnh khác. Vui lòng thử lại sau ít phút."


class PhotoError(ValueError):
    """A photo the app refuses; the message is shown to the user."""


@dataclass(frozen=True)
class Processed:
    data: bytes
    width: int
    height: int


def process(raw: bytes) -> Processed:
    if len(raw) > MAX_UPLOAD_BYTES:
        raise PhotoError(TOO_LARGE)
    if not _SLOTS.acquire(timeout=BUSY_WAIT_S):
        raise PhotoError(BUSY)
    try:
        return _process(raw)
    finally:
        _SLOTS.release()


def _process(raw: bytes) -> Processed:
    if len(raw) > MAX_UPLOAD_BYTES:
        raise PhotoError(TOO_LARGE)
    if not raw:
        raise PhotoError(NOT_AN_IMAGE)
    try:
        with warnings.catch_warnings():
            # Pillow only warns between MAX_IMAGE_PIXELS and twice that; make it an error in production too.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(raw), formats=OPEN_FORMATS)
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as exc:
        raise PhotoError(TOO_BIG_PICTURE) from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise PhotoError(NOT_AN_IMAGE) from exc
    try:
        with image:
            if image.format not in ACCEPTED_FORMATS:
                raise PhotoError(NOT_AN_IMAGE)
            if image.format in ("PNG", "WEBP") and image.width * image.height > MAX_PIXELS_FULL:
                raise PhotoError(TOO_BIG_PICTURE)
            if image.width * image.height > MAX_PIXELS:  # a small file can unpack to gigabytes: refuse before load()
                raise PhotoError(TOO_BIG_PICTURE)
            if image.format in ("JPEG", "MPO"):
                image.draft("RGB", (MAX_SIDE, MAX_SIDE))  # JPEG decodes straight at a reduced scale: far less memory
            image.load()
            # One full-size copy at most: turn and shrink in place, convert only the small picture.
            ImageOps.exif_transpose(image, in_place=True)
            image.thumbnail((MAX_SIDE, MAX_SIDE))
            picture = image.convert("RGB")
    except PhotoError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise PhotoError(NOT_AN_IMAGE) from exc
    for quality in (82, 70, 55):
        out = io.BytesIO()
        picture.save(out, "JPEG", quality=quality, optimize=True)  # no exif= argument: nothing of the original is kept
        data = out.getvalue()
        if len(data) <= MAX_STORED_BYTES:
            return Processed(data, picture.width, picture.height)
    raise PhotoError(TOO_LARGE)
