# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Bản scan giấy tờ Khối B: ảnh chụp (JPEG, PNG, WebP) hoặc tệp PDF.

A photo is re-encoded as JPEG of at most 2000 px without metadata, which drops the phone's GPS position and anything
hidden in the file; its pixel size is checked from the header before any pixel is decoded, so a small file cannot
unpack to gigabytes. A PDF is kept as uploaded (checked by its signature only) and is only ever served as a download,
never shown inside the page.
"""
import io
import re
import threading
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_PDF_BYTES = 5 * 1024 * 1024
MAX_STORED_BYTES = 2_000_000
MAX_SIDE = 2000  # enough to read the small print of a certificate
MAX_PIXELS = 25_000_000
MAX_PIXELS_FULL = 13_000_000  # PNG and WebP decode at full size: above this the 256 MB container runs out of memory
MAX_PER_DOCUMENT = 5
OPEN_FORMATS = ("JPEG", "PNG", "WEBP")  # the only Pillow parsers that ever run on an upload
ACCEPTED_IMAGES = OPEN_FORMATS + ("MPO",)  # the JPEG parser reports MPO for a phone JPEG with a second picture (HDR, depth)
PARALLEL = 1  # images decoded at once: the app's container has 256 MB
BUSY_WAIT_S = 5
HEAVY_JOB = threading.BoundedSemaphore(PARALLEL)
Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # Pillow only refuses at twice this, so process() checks the size itself

TOO_LARGE = "Tệp quá lớn: ảnh tối đa 8 MB, PDF tối đa 5 MB."
NOT_ACCEPTED = "Chỉ nhận ảnh JPEG, PNG, WebP hoặc tệp PDF."
TOO_BIG_PICTURE = "Ảnh có kích thước quá lớn (ảnh JPEG tối đa khoảng 25 triệu điểm ảnh, PNG và WebP 13 triệu)."
TOO_MANY = f"Tối đa {MAX_PER_DOCUMENT} bản scan cho một giấy tờ."
BUSY = "Hệ thống đang xử lý ảnh khác. Vui lòng thử lại sau ít phút."
UNSAFE_NAME = re.compile(r"[^\w .()-]+")


class ScanError(ValueError):
    """A file the app refuses; the message is shown to the user."""


@dataclass(frozen=True)
class Processed:
    file_type: str  # "jpeg" or "pdf"
    data: bytes
    width: int | None
    height: int | None


def clean_filename(name: str | None) -> str:
    """The uploaded name, for display only: path parts and odd characters removed, at most 120 characters."""
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    return UNSAFE_NAME.sub("", base).strip()[:120]


def process(raw: bytes) -> Processed:
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ScanError(TOO_LARGE)
    if raw.startswith(b"%PDF-"):
        return _pdf(raw)
    if not HEAVY_JOB.acquire(timeout=BUSY_WAIT_S):
        raise ScanError(BUSY)
    try:
        return _image(raw)
    finally:
        HEAVY_JOB.release()


def _pdf(raw: bytes) -> Processed:
    if len(raw) > MAX_PDF_BYTES:
        raise ScanError(TOO_LARGE)
    return Processed("pdf", raw, None, None)


def _image(raw: bytes) -> Processed:
    if len(raw) > MAX_UPLOAD_BYTES:
        raise ScanError(TOO_LARGE)
    if not raw:
        raise ScanError(NOT_ACCEPTED)
    try:
        with warnings.catch_warnings():
            # Pillow only warns between MAX_IMAGE_PIXELS and twice that; make it a refusal in production too.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(raw), formats=OPEN_FORMATS)
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as exc:
        raise ScanError(TOO_BIG_PICTURE) from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise ScanError(NOT_ACCEPTED) from exc
    try:
        with image:
            if image.format not in ACCEPTED_IMAGES:
                raise ScanError(NOT_ACCEPTED)
            if image.format in ("PNG", "WEBP") and image.width * image.height > MAX_PIXELS_FULL:
                raise ScanError(TOO_BIG_PICTURE)
            if image.width * image.height > MAX_PIXELS:
                raise ScanError(TOO_BIG_PICTURE)
            if image.format in ("JPEG", "MPO"):
                image.draft("RGB", (MAX_SIDE, MAX_SIDE))  # decode straight at a reduced scale: far less memory
            image.load()
            # One full-size copy at most: turn and shrink in place, convert only the small picture.
            ImageOps.exif_transpose(image, in_place=True)
            image.thumbnail((MAX_SIDE, MAX_SIDE))
            picture = image.convert("RGB")
    except ScanError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise ScanError(NOT_ACCEPTED) from exc
    for quality in (85, 72, 60):
        out = io.BytesIO()
        picture.save(out, "JPEG", quality=quality, optimize=True)  # no exif= argument: nothing of the original is kept
        if len(out.getvalue()) <= MAX_STORED_BYTES:
            return Processed("jpeg", out.getvalue(), picture.width, picture.height)
    raise ScanError(TOO_LARGE)
