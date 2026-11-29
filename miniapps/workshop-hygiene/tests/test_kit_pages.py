# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""The app-kit conventions: no script, no style attribute, ?theme= everywhere, tabs by role, the error pages."""
import re
import threading
from datetime import date

from conftest import add_calibration, add_equipment, add_log, add_maintenance, all_ok, bearer
from test_pages import FARMER, MANAGER, OFFICER, TODAY, client, fixed_world, log_form  # noqa: F401  (fixtures)

from workshop_hygiene import main, store


def seed(db):
    scale = add_equipment(db)
    machine = add_equipment(db, code="SAO-1", name="Máy sao 1", kind="may_sao", maintenance_days=30)
    add_calibration(db, scale)
    add_maintenance(db, machine)
    log_id = add_log(db, TODAY, items=all_ok(ban_can=("khong_dat", "Lau")))
    store.create_followup(db, "TC", "hieu_chuan", scale, date(2030, 5, 20), "Hiệu chuẩn", "kc", "manager")
    return {"scale": scale, "machine": machine, "log": log_id}


def pages(ids):
    return ["/", "/hygiene", f"/hygiene?date={TODAY}", "/hygiene/new", f"/hygiene/{ids['log']}", f"/hygiene/{ids['log']}/correct",
            "/equipment", "/calibration", f"/equipment/{ids['scale']}", f"/equipment/{ids['machine']}", f"/equipment/{ids['scale']}/check",
            f"/equipment/{ids['scale']}/calibration", f"/equipment/{ids['machine']}/maintenance", "/followups", "/archive",
            "/archive/print", "/manage/settings", "/manage/equipment/new", f"/manage/equipment/{ids['scale']}/edit", "/scales"]


def test_pages_have_no_script_and_no_style_attribute(client, db):
    ids = seed(db)
    for url in pages(ids):
        response = client.get(url, headers=MANAGER)
        assert response.status_code == 200, url
        html = response.text
        assert "<script" not in html.lower() and not re.search(r"\sstyle\s*=", html), url
        assert '<link rel="stylesheet" href="/dxos-app.css">' in html and '<html lang="vi"' in html, url


def test_the_theme_rides_on_every_link_form_and_redirect(client, db):
    ids = seed(db)
    for url in pages(ids):
        if url == "/archive/print":
            continue  # its way back to the shell is a shell URL
        html = client.get(url + ("&" if "?" in url else "?") + "theme=dark", headers=MANAGER).text
        assert 'data-theme="dark"' in html, url
        targets = re.findall(r'(?:href|action)="(/apps/workshop-hygiene[^"]*)"', html.replace("&amp;", "&"))
        assert targets or url == "/scales", url
        downloads = ("/archive/export.csv", "/archive/metrics.json")  # files, not pages: no theme needed
        for target in targets:
            if "/apps/workshop-hygiene" + downloads[0] in target or "/apps/workshop-hygiene" + downloads[1] in target:
                continue
            if target == "/apps/workshop-hygiene/archive":  # the GET filter form carries the theme as a hidden field
                assert '<input type="hidden" name="theme" value="dark">' in html
                continue
            assert "theme=dark" in target, (url, target)
    assert 'data-theme' not in client.get("/?theme=neon", headers=MANAGER).text  # an unknown theme is dropped
    redirect = client.post("/hygiene/new?theme=dark", headers=OFFICER, data=log_form(work_date="2030-05-14"))
    assert redirect.status_code == 303 and "theme=dark" in redirect.headers["location"]
    clean = client.post("/hygiene/new?theme=neon", headers=OFFICER, data=log_form(work_date="2030-05-13"))
    assert "theme" not in clean.headers["location"]


def test_tabs_follow_the_role_and_mark_the_current_page(client, db):
    seed(db)
    officer = client.get("/hygiene", headers=OFFICER).text
    assert 'aria-current="page">Vệ sinh ca' in officer
    for tab in ("Sẵn sàng", "Khu vực và thiết bị", "Việc cần làm", "Kho sổ"):
        assert tab in officer
    assert ">Cài đặt<" not in officer and "Thêm thiết bị" not in client.get("/equipment", headers=OFFICER).text
    manager = client.get("/manage/settings", headers=MANAGER).text
    assert 'aria-current="page">Cài đặt' in manager and "Thêm thiết bị" in client.get("/equipment", headers=MANAGER).text
    assert 'class="tabs"' not in client.get("/scales", headers=FARMER).text


def test_error_pages_are_pages_in_vietnamese(client, db):
    assert "Cần đăng nhập" in client.get("/").text
    assert "không được vào trang này" in client.get("/", headers=FARMER).text
    nothing = client.get("/khong-co", headers=OFFICER)
    assert nothing.status_code == 404 and "Không có trang này." in nothing.text
    assert client.get("/hygiene/khong-phai-uuid", headers=OFFICER).status_code == 404
    assert client.post("/", headers=OFFICER).status_code == 405
    assert client.get("/healthz").text == "ok"


def test_a_failure_shows_no_traceback(client, db, monkeypatch):
    def boom(*args):
        raise RuntimeError("secret detail")
    monkeypatch.setattr(store, "current_logs", boom)
    response = client.get("/hygiene", headers=OFFICER)
    assert response.status_code == 500 and "Có lỗi xảy ra" in response.text and "secret detail" not in response.text


def test_a_full_house_answers_503(client, db, monkeypatch):
    monkeypatch.setattr(main, "DB_SLOTS", threading.BoundedSemaphore(0))
    monkeypatch.setattr(main, "DB_WAIT_S", 0.01)
    response = client.get("/hygiene", headers=OFFICER)
    assert response.status_code == 503 and "Hệ thống đang bận" in response.text
    assert client.get("/agent/suggestions", headers=bearer(roles=("agent",))).json() == {"message_vi": "Hệ thống đang bận. Vui lòng thử lại sau ít phút."}


def test_every_page_is_written_in_vietnamese_with_diacritics(client, db):
    ids = seed(db)
    for url in pages(ids):
        html = client.get(url, headers=MANAGER).text
        assert re.search(r"[ạảãàáâậầấẩẫăắằẵặẳèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]", html), url
