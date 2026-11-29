# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
import io

import pytest
from conftest import add_card, add_session, bearer
from PIL import Image
from test_pages import MANAGER, OFFICER, OFFICER2, OTHER_MANAGER, client, core  # noqa: F401  (fixtures)

from tea_cupping import photos, store


def picture(fmt="JPEG", size=(2400, 1200), gps=False) -> bytes:
    image = Image.new("RGB", size, (120, 160, 60))
    out = io.BytesIO()
    if gps:
        exif = Image.Exif()
        exif[0x8825] = {1: "N", 2: (21.0, 35.0, 10.0), 3: "E", 4: (105.0, 50.0, 5.0)}  # GPSInfo
        exif[0x010F] = "PhoneMaker"
        image.save(out, fmt, exif=exif)
    else:
        image.save(out, fmt)
    return out.getvalue()


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_photos_are_shrunk_and_re_encoded_as_jpeg(fmt):
    done = photos.process(picture(fmt))
    with Image.open(io.BytesIO(done.data)) as image:
        assert image.format == "JPEG" and image.size == (1600, 800) == (done.width, done.height)


def test_re_encoding_drops_the_gps_position_and_every_exif_tag():
    raw = picture(gps=True)
    with Image.open(io.BytesIO(raw)) as original:
        assert original.getexif().get(0x8825)  # the test picture really has a GPS block
    with Image.open(io.BytesIO(photos.process(raw).data)) as image:
        assert not image.getexif() and "exif" not in image.info


@pytest.mark.parametrize("raw", [b"", b"just text, named photo.jpg", b"GIF89a" + b"\0" * 40])
def test_anything_but_jpeg_png_webp_is_refused(raw):
    with pytest.raises(photos.PhotoError, match="không phải ảnh"):
        photos.process(raw)


def test_a_gif_is_refused_even_though_pillow_reads_it():
    out = io.BytesIO()
    Image.new("RGB", (10, 10)).save(out, "GIF")
    with pytest.raises(photos.PhotoError):
        photos.process(out.getvalue())


def test_more_than_eight_megabytes_is_refused():
    with pytest.raises(photos.PhotoError, match="8 MB"):
        photos.process(b"\xff\xd8" + b"0" * photos.MAX_UPLOAD_BYTES)


def upload(client, sid, headers=OFFICER, kind="canh_kho", data=None, caption="Mẫu sáng"):
    return client.post(f"/sessions/{sid}/photos", headers=headers, data={"kind": kind, "caption": caption},
                       files={"photo": ("anh.jpg", data if data is not None else picture(size=(300, 200)), "image/jpeg")})


def photo_ids(db, sid):
    return [r[0] for r in db.execute("SELECT id FROM photos WHERE session_id = %s ORDER BY id", (sid,)).fetchall()]


def test_upload_view_and_list_on_the_session_page(client, db, core):
    sid = add_session(db)
    response = upload(client, sid)
    assert response.status_code == 303 and "notice=photo" in response.headers["location"]
    [pid] = photo_ids(db, sid)
    image = client.get(f"/sessions/{sid}/photos/{pid}", headers=OFFICER2)
    assert image.status_code == 200 and image.headers["content-type"] == "image/jpeg" and image.content[:2] == b"\xff\xd8"
    html = client.get(f"/sessions/{sid}", headers=OFFICER).text
    assert f"/apps/tea-cupping/sessions/{sid}/photos/{pid}" in html and "Cánh trà khô" in html and "Mẫu sáng" in html
    assert 'enctype="multipart/form-data"' in html


def test_upload_refusals_keep_the_page(client, db, core):
    sid = add_session(db)
    bad = upload(client, sid, data=b"not a picture")
    assert bad.status_code == 400 and "Tệp không phải ảnh JPEG, PNG hoặc WebP." in bad.text
    assert upload(client, sid, kind="selfie").status_code == 400
    for _ in range(photos.MAX_PER_SESSION):
        assert upload(client, sid).status_code == 303
    seventh = upload(client, sid)
    assert seventh.status_code == 400 and "Tối đa 6 ảnh cho một phiên." in seventh.text
    assert len(photo_ids(db, sid)) == photos.MAX_PER_SESSION


def test_locked_sessions_and_other_htx(client, db, core):
    sid = add_session(db)
    assert upload(client, sid).status_code == 303
    [pid] = photo_ids(db, sid)
    assert client.get(f"/sessions/{sid}/photos/{pid}", headers=OTHER_MANAGER).status_code == 404
    assert upload(client, sid, headers=OTHER_MANAGER).status_code == 404
    assert client.post(f"/sessions/{sid}/photos/{pid}/delete", headers=OTHER_MANAGER).status_code == 404
    add_card(db, sid)
    store.lock(db, "TC", sid, "kc-manager-tc", "")
    assert upload(client, sid).status_code == 409
    assert client.post(f"/sessions/{sid}/photos/{pid}/delete", headers=OFFICER).status_code == 409


def test_only_the_uploader_or_a_manager_deletes(client, db, core):
    sid = add_session(db)
    upload(client, sid)
    upload(client, sid)
    first, second = photo_ids(db, sid)
    assert client.post(f"/sessions/{sid}/photos/{first}/delete", headers=OFFICER2).status_code == 403
    assert client.post(f"/sessions/{sid}/photos/{first}/delete", headers=OFFICER).status_code == 303
    assert client.post(f"/sessions/{sid}/photos/{second}/delete", headers=MANAGER).status_code == 303
    assert photo_ids(db, sid) == []


def published_with_photos(client, db):
    sid = add_session(db)
    upload(client, sid, kind="nuoc_tra", caption="Nước xanh")
    upload(client, sid, kind="phieu_giay", caption="Phiếu giấy bí mật")
    sample, scan = photo_ids(db, sid)
    add_card(db, sid)
    store.lock(db, "TC", sid, "kc-manager-tc", "")
    return sid, sample, scan


def test_print_and_public_sheet_show_sample_photos_never_scans(client, db, core):
    sid, sample, scan = published_with_photos(client, db)
    printed = client.get(f"/sessions/{sid}/print", headers=MANAGER).text
    assert f"/photos/{sample}" in printed and f"/photos/{scan}" not in printed and "Phiếu giấy bí mật" not in printed
    panel = client.get(f"/sessions/{sid}/panel", headers=MANAGER).text
    assert f"/photos/{scan}" in panel  # scans stay visible inside the HTX
    code_before = f"/public/TC/phieu/XXXXXXXXXX/anh/{sample}"
    assert client.get(code_before).status_code == 404
    store.publish(db, "TC", sid, "kc-manager-tc")
    code = store.get_session(db, "TC", sid).public_code
    page = client.get(f"/public/TC/phieu/{code}").text
    assert f"/apps/tea-cupping/public/TC/phieu/{code}/anh/{sample}" in page and "Phiếu giấy bí mật" not in page
    image = client.get(f"/public/TC/phieu/{code}/anh/{sample}")
    assert image.status_code == 200 and image.headers["cache-control"] == "no-store"
    assert client.get(f"/public/TC/phieu/{code}/anh/{scan}").status_code == 404
    assert client.get(f"/public/LB/phieu/{code}/anh/{sample}").status_code == 404
    other = add_session(db, lot_id="lot-2")
    upload(client, other)
    [foreign] = photo_ids(db, other)
    assert client.get(f"/public/TC/phieu/{code}/anh/{foreign}").status_code == 404
    store.unpublish(db, "TC", sid)
    assert client.get(f"/public/TC/phieu/{code}/anh/{sample}").status_code == 404


def test_farmer_cannot_open_photos(client, db, core):
    sid = add_session(db)
    upload(client, sid)
    [pid] = photo_ids(db, sid)
    farmer = bearer(sub="kc-farmer-1", roles=("farmer",))
    assert client.get(f"/sessions/{sid}/photos/{pid}", headers=farmer).status_code == 403


def blank_png(width, height) -> bytes:
    out = io.BytesIO()
    Image.new("1", (width, height)).save(out, "PNG")  # one bit per pixel: a few hundred KB that unpack to far more
    return out.getvalue()


@pytest.mark.filterwarnings("default")  # the refusal must not depend on pytest's -W error
@pytest.mark.parametrize("size", [(6000, 6000), (8900, 8900), (12000, 12000)])
def test_decompression_bombs_are_refused_before_decoding(size):
    raw = blank_png(*size)
    assert len(raw) < photos.MAX_UPLOAD_BYTES
    with pytest.raises(photos.PhotoError, match="kích thước quá lớn"):
        photos.process(raw)


def test_a_large_body_is_refused_from_its_content_length(client, db, core):
    sid = add_session(db)
    response = client.post(f"/sessions/{sid}/photos", headers={**OFFICER, "content-length": str(main_limit() + 1)},
                           content=b"x")
    assert response.status_code == 413 and "8 MB" in response.text


def main_limit():
    from tea_cupping import main
    return main.UPLOAD_BODY_LIMIT


def test_blind_session_hides_other_judges_scans_until_the_lock(client, db, core):
    sid = add_session(db, blind=True)
    upload(client, sid, headers=OFFICER, kind="phieu_giay", caption="Phiếu của Một")
    upload(client, sid, headers=OFFICER, kind="nuoc_tra", caption="Nước của Một")
    scan, sample = photo_ids(db, sid)
    other = client.get(f"/sessions/{sid}", headers=OFFICER2).text
    assert "Phiếu của Một" not in other and "Nước của Một" in other
    assert "Phiếu của Một" not in client.get(f"/sessions/{sid}/panel", headers=OFFICER2).text
    assert client.get(f"/sessions/{sid}/photos/{scan}", headers=OFFICER2).status_code == 404
    assert client.get(f"/sessions/{sid}/photos/{sample}", headers=OFFICER2).status_code == 200
    assert client.get(f"/sessions/{sid}/photos/{scan}", headers=OFFICER).status_code == 200  # the uploader
    assert client.get(f"/sessions/{sid}/photos/{scan}", headers=MANAGER).status_code == 200
    add_card(db, sid)
    store.lock(db, "TC", sid, "kc-manager-tc", "")
    assert client.get(f"/sessions/{sid}/photos/{scan}", headers=OFFICER2).status_code == 200
    assert "Phiếu của Một" in client.get(f"/sessions/{sid}", headers=OFFICER2).text


def test_a_chunked_body_without_length_is_cut_at_the_limit(client, db, core):
    sid = add_session(db)
    boundary = "xBOUNDARYx"

    def body():
        yield (f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"a.png\"\r\n"
               "Content-Type: application/octet-stream\r\n\r\n").encode()
        for _ in range(320):  # 20 MB
            yield b"0" * 65536
        yield f"\r\n--{boundary}--\r\n".encode()

    response = client.post(f"/sessions/{sid}/photos", content=body(),
                           headers={**OFFICER, "content-type": f"multipart/form-data; boundary={boundary}"})
    assert response.status_code == 413 and photo_ids(db, sid) == []


def test_a_phone_mpo_jpeg_is_accepted_and_exif_turns_it():
    out = io.BytesIO()
    first = Image.new("RGB", (600, 300), (200, 200, 190))
    exif = Image.Exif()
    exif[0x0112] = 6
    first.save(out, "MPO", save_all=True, append_images=[Image.new("RGB", (600, 300))], exif=exif)
    done = photos.process(out.getvalue())
    assert (done.width, done.height) == (300, 600)


def test_photo_decoding_is_limited_when_busy(monkeypatch):
    import threading
    monkeypatch.setattr(photos, "_SLOTS", threading.BoundedSemaphore(1))
    monkeypatch.setattr(photos, "BUSY_WAIT_S", 0.05)
    photos._SLOTS.acquire()
    try:
        with pytest.raises(photos.PhotoError, match="đang xử lý"):
            photos.process(picture(size=(100, 100)))
    finally:
        photos._SLOTS.release()
