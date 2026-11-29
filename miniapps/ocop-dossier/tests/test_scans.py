# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import io
from datetime import date

import pytest
from PIL import Image
from test_pages import MANAGER, OFFICER, OTHER_MANAGER, client, core, create, fixed_today  # noqa: F401  (fixtures)

from ocop_dossier import main, scans, scoring, store

PDF = b"%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"


def picture(fmt="JPEG", size=(3000, 2000), gps=False) -> bytes:
    image = Image.new("RGB", size, (240, 240, 235))
    out = io.BytesIO()
    if gps:
        exif = Image.Exif()
        exif[0x8825] = {1: "N", 2: (21.0, 35.0, 10.0), 3: "E", 4: (105.0, 50.0, 5.0)}
        image.save(out, fmt, exif=exif)
    else:
        image.save(out, fmt)
    return out.getvalue()


# ---------- Processing ----------

@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_photos_become_small_jpegs(fmt):
    done = scans.process(picture(fmt))
    assert (done.file_type, done.width, done.height) == ("jpeg", 2000, 1333)
    with Image.open(io.BytesIO(done.data)) as image:
        assert image.format == "JPEG"


def test_gps_and_every_exif_tag_are_dropped():
    raw = picture(gps=True)
    with Image.open(io.BytesIO(raw)) as original:
        assert original.getexif().get(0x8825)
    with Image.open(io.BytesIO(scans.process(raw).data)) as image:
        assert not image.getexif()


def test_pdf_is_kept_as_uploaded():
    done = scans.process(PDF)
    assert (done.file_type, done.data, done.width) == ("pdf", PDF, None)


@pytest.mark.parametrize("raw", [b"", b"<html>not a scan</html>", b"GIF89a" + b"\0" * 40])
def test_other_files_are_refused(raw):
    with pytest.raises(scans.ScanError, match="Chỉ nhận"):
        scans.process(raw)


def test_size_limits():
    with pytest.raises(scans.ScanError, match="quá lớn"):
        scans.process(b"%PDF-" + b"0" * scans.MAX_PDF_BYTES)
    with pytest.raises(scans.ScanError, match="quá lớn"):
        scans.process(b"\xff\xd8" + b"0" * scans.MAX_UPLOAD_BYTES)


@pytest.mark.filterwarnings("default")  # the refusal must not depend on pytest's -W error
@pytest.mark.parametrize("side", [6000, 8900, 12000])
def test_decompression_bombs_are_refused_before_decoding(side):
    out = io.BytesIO()
    Image.new("1", (side, side)).save(out, "PNG")
    with pytest.raises(scans.ScanError, match="kích thước quá lớn"):
        scans.process(out.getvalue())


def test_filename_is_cleaned():
    assert scans.clean_filename("C:\\Users\\a\\..\\VietGAP 2026<script>.pdf") == "VietGAP 2026script.pdf"
    assert scans.clean_filename(None) == ""


# ---------- Pages ----------

def upload(client, dossier_id, key="vietgap", data=None, name="vietgap.jpg", headers=OFFICER):
    return client.post(f"/dossiers/{dossier_id}/documents/{key}/scans", headers=headers,
                       files={"scan": (name, data if data is not None else picture(size=(400, 300)), "application/octet-stream")})


def scan_ids(db, dossier_id):
    return [r[0] for r in db.execute("SELECT id FROM scans WHERE dossier_id = %s ORDER BY id", (dossier_id,)).fetchall()]


def test_upload_image_and_pdf_then_view(client, db, core):
    dossier_id = create(client)
    response = upload(client, dossier_id)
    assert response.status_code == 303 and response.headers["location"].endswith("&doc=vietgap#doc-vietgap")
    assert upload(client, dossier_id, data=PDF, name="giay-vietgap.pdf").status_code == 303
    image_id, pdf_id = scan_ids(db, dossier_id)
    image = client.get(f"/dossiers/{dossier_id}/scans/{image_id}", headers=MANAGER)
    assert image.status_code == 200 and image.headers["content-type"] == "image/jpeg"
    pdf = client.get(f"/dossiers/{dossier_id}/scans/{pdf_id}", headers=MANAGER)
    assert pdf.status_code == 200 and pdf.content == PDF and pdf.headers["content-type"] == "application/pdf"
    assert pdf.headers["content-disposition"] == f'attachment; filename="ho-so-ocop-{dossier_id}-vietgap-{pdf_id}.pdf"'
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert f"/apps/ocop-dossier/dossiers/{dossier_id}/scans/{image_id}" in html and "Tải tệp PDF" in html
    assert "giay-vietgap.pdf" in html and "Bản scan (2/5)" in html and 'enctype="multipart/form-data"' in html


def test_upload_refusals(client, db, core):
    dossier_id = create(client)
    bad = upload(client, dossier_id, data=b"plain text")
    assert bad.status_code == 400 and scans.NOT_ACCEPTED in bad.text
    assert upload(client, dossier_id, key="khong_co").status_code == 404
    for _ in range(scans.MAX_PER_DOCUMENT):
        assert upload(client, dossier_id).status_code == 303
    sixth = upload(client, dossier_id)
    assert sixth.status_code == 400 and scans.TOO_MANY in sixth.text
    assert upload(client, dossier_id, key="attp").status_code == 303  # the limit is per document
    too_big = client.post(f"/dossiers/{dossier_id}/documents/vietgap/scans",
                          headers={**OFFICER, "content-length": str(main.UPLOAD_BODY_LIMIT + 1)}, content=b"x")
    assert too_big.status_code == 413


def test_other_htx_and_finalised(client, db, core):
    dossier_id = create(client)
    upload(client, dossier_id)
    [scan_id] = scan_ids(db, dossier_id)
    assert client.get(f"/dossiers/{dossier_id}/scans/{scan_id}", headers=OTHER_MANAGER).status_code == 404
    assert upload(client, dossier_id, headers=OTHER_MANAGER).status_code == 404
    assert client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/delete", headers=OTHER_MANAGER).status_code == 404
    assert scan_ids(db, dossier_id) == [scan_id]
    db.execute("UPDATE dossiers SET score_locked_at = now(), finalised_at = now()")
    assert upload(client, dossier_id).status_code == 409
    assert client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/delete", headers=MANAGER).status_code == 409
    html = client.get(f"/dossiers/{dossier_id}/evidence", headers=OFFICER).text
    assert "Tải bản scan lên" not in html and f"/scans/{scan_id}" in html  # still visible, read only


def test_delete(client, db, core):
    dossier_id = create(client)
    upload(client, dossier_id)
    [scan_id] = scan_ids(db, dossier_id)
    response = client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/delete", headers=OFFICER)
    assert response.status_code == 303 and "notice=scan_deleted" in response.headers["location"]
    assert scan_ids(db, dossier_id) == []
    assert client.post(f"/dossiers/{dossier_id}/scans/{scan_id}/delete", headers=OFFICER).status_code == 404


def test_print_counts_scans_and_gaps_ask_for_missing_ones(client, db, core):
    dossier_id = create(client)
    client.post(f"/dossiers/{dossier_id}/documents/vietgap", headers=OFFICER, data={"has_doc": "1", "number": "VG-1"})
    client.post(f"/dossiers/{dossier_id}/documents/attp", headers=OFFICER, data={"has_doc": "1", "number": "AT-1"})
    upload(client, dossier_id, key="attp")
    gaps = client.get(f"/dossiers/{dossier_id}/gaps", headers=OFFICER).text
    assert "VietGAP (TCVN 11892-1:2026): đã đánh dấu có nhưng chưa tải bản scan" in gaps
    assert "ATTP: đã đánh dấu có nhưng chưa tải bản scan" not in gaps
    printed = client.get(f"/dossiers/{dossier_id}/print", headers=OFFICER).text
    assert "1 tệp" in printed and "Bản scan" in printed


def test_gaps_rule_skips_the_scan_check_without_scan_data():
    doc = scoring.Document("vietgap", has_doc=True, number="1")
    kwargs = dict(docs={"vietgap": doc}, story="x", has_snapshot=True, points={}, locked=True,
                  deadline=date(2030, 10, 30), today=date(2030, 1, 1))
    assert not any("bản scan" in t for _, t in scoring.gaps(**kwargs))
    assert any("bản scan" in t for _, t in scoring.gaps(**kwargs, scanned=set()))
    assert not any("bản scan" in t for _, t in scoring.gaps(**kwargs, scanned={"vietgap"}))


def test_deleting_a_dossier_removes_its_scans(client, db, core):
    dossier_id = create(client)
    upload(client, dossier_id)
    db.execute("DELETE FROM dossiers WHERE id = %s", (dossier_id,))
    assert db.execute("SELECT count(*) FROM scans").fetchone()[0] == 0
    assert store.list_scans(db, "TC", dossier_id) == {}


# ---------- Review fixes ----------

def chunked_multipart(size: int):
    """A multipart body sent in chunks without a content-length, like `curl -T - -H 'Transfer-Encoding: chunked'`."""
    boundary = "xBOUNDARYx"
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"scan\"; filename=\"to.png\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n").encode()

    def body():
        yield head
        sent = 0
        while sent < size:
            yield b"0" * 65536
            sent += 65536
        yield f"\r\n--{boundary}--\r\n".encode()
    return body(), {"content-type": f"multipart/form-data; boundary={boundary}"}


def test_a_chunked_body_without_length_is_cut_at_the_limit(client, db, core):
    dossier_id = create(client)
    body, headers = chunked_multipart(20 * 1024 * 1024)
    response = client.post(f"/dossiers/{dossier_id}/documents/vietgap/scans", headers={**OFFICER, **headers}, content=body)
    assert response.status_code == 413 and "Tệp quá lớn" in response.text
    assert scan_ids(db, dossier_id) == []


def test_the_body_limit_covers_every_post(client, db, core):
    dossier_id = create(client)
    big = {**OFFICER, "content-length": str(main.UPLOAD_BODY_LIMIT + 1)}
    assert client.post(f"/dossiers/{dossier_id}/story", headers=big, content=b"x").status_code == 413


def test_a_phone_mpo_jpeg_is_accepted():
    out = io.BytesIO()
    first, second = Image.new("RGB", (800, 600), (200, 200, 190)), Image.new("RGB", (800, 600), (10, 10, 10))
    first.save(out, "MPO", save_all=True, append_images=[second])
    with Image.open(io.BytesIO(out.getvalue())) as check:
        assert check.format == "MPO"
    assert scans.process(out.getvalue()).file_type == "jpeg"


def test_exif_orientation_is_applied():
    image = Image.new("RGB", (600, 300), (240, 240, 235))
    exif = Image.Exif()
    exif[0x0112] = 6  # the phone was held upright: turn 90 degrees
    out = io.BytesIO()
    image.save(out, "JPEG", exif=exif)
    done = scans.process(out.getvalue())
    assert (done.width, done.height) == (300, 600)


def test_a_refused_scan_opens_its_document_row(client, db, core):
    dossier_id = create(client)
    html = upload(client, dossier_id, key="attp", data=b"plain text").text
    assert '<details class="disclosure" id="doc-attp" open>' in html


def test_a_scan_id_under_another_dossier_is_a_404(client, db, core):
    first, second = create(client), create(client, name="Trà Tôm Nõn")
    upload(client, first)
    [scan_id] = scan_ids(db, first)
    assert client.get(f"/dossiers/{second}/scans/{scan_id}", headers=OFFICER).status_code == 404
    assert client.post(f"/dossiers/{second}/scans/{scan_id}/delete", headers=OFFICER).status_code == 404
    assert scan_ids(db, first) == [scan_id]


def test_a_missing_document_row_is_created_not_a_500(client, db, core):
    dossier_id = create(client)
    db.execute("DELETE FROM documents WHERE dossier_id = %s AND doc_key = 'attp'", (dossier_id,))
    assert upload(client, dossier_id, key="attp").status_code == 303


def test_image_decoding_is_limited_when_busy(monkeypatch):
    import threading
    monkeypatch.setattr(scans, "HEAVY_JOB", threading.BoundedSemaphore(1))
    monkeypatch.setattr(scans, "BUSY_WAIT_S", 0.05)
    scans.HEAVY_JOB.acquire()
    try:
        with pytest.raises(scans.ScanError, match="đang xử lý"):
            scans.process(picture(size=(100, 100)))
        assert scans.process(PDF).file_type == "pdf"  # a PDF is never decoded, so it does not wait
    finally:
        scans.HEAVY_JOB.release()
