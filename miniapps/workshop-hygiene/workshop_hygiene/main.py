# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Mini-app workshop-hygiene: sổ vệ sinh xưởng theo ca, kiểm tra và hiệu chuẩn bàn cân, bảo dưỡng máy, in sổ cho đoàn kiểm tra.

The gateway strips /apps/workshop-hygiene, so routes are /, /hygiene, /equipment, /followups, /archive, /manage, /scales;
every link, form and redirect writes the prefix back. Writes are POST + 303. Core reads (htx name, lots) happen before a
database connection is taken, so a slow core never holds one of the few database slots.
"""
import hashlib
import os
import re
import threading
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urlencode
from uuid import UUID

from fastapi import Body, Depends, FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from starlette.exceptions import HTTPException

from workshop_hygiene import appkit, checklist, clock, core_client, status, store, suggestions
from workshop_hygiene.claims import Claims, read_claims
from workshop_hygiene.status import Light

PREFIX = "/apps/workshop-hygiene"
APP_ID = "workshop-hygiene"
THEMES = ("light", "dark")  # the shell passes ?theme=; without it /dxos-app.css follows the system setting
ERRORS = {401: "Cần đăng nhập để xem trang này.", 403: "Tài khoản của bạn không được vào trang này.",
          404: "Không có trang này.", 405: "Không có trang này.",
          503: "Hệ thống đang bận. Vui lòng thử lại sau ít phút."}
CORE_NOTE = "Chưa đọc được lô hàng từ lõi"
# Fixed keys only: ?notice= never carries free text into the page.
NOTICES = {"saved": "Đã ghi sổ.", "remediated": "Đã xác nhận khắc phục.", "corrected": "Đã ghi bản sửa.",
           "closed": "Đã đóng việc.", "equipment": "Đã lưu thiết bị.", "archived": "Đã ngừng dùng.",
           "area": "Đã lưu khu vực.", "settings": "Đã lưu cài đặt."}
DB_MAX_CONNECTIONS = 8  # the app role allows 10; leaves room for ./dxos install and an admin
DB_WAIT_S = 2
DB_SLOTS = threading.BoundedSemaphore(DB_MAX_CONNECTIONS)
ARCHIVE_MONTHS = (1, 6, 12, 24)
BOOKS = (("all", "Tất cả"), ("hygiene", "Vệ sinh ca"), ("check", "Kiểm tra nhanh"), ("calibration", "Hiệu chuẩn"),
         ("maintenance", "Bảo dưỡng"))

# The root path (PREFIX) is set on the server, `uvicorn --root-path /apps/workshop-hygiene`.
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
appkit.require_gateway(app)  # only requests that came through APISIX; /healthz stays open
templates = Jinja2Templates(directory=Path(__file__).parent / "templates")


def href(path: str, theme: str = "", **params) -> str:
    query = {**{k: v for k, v in params.items() if v not in (None, "")}, **({"theme": theme} if theme else {})}
    return f"{PREFIX}{path}" + (f"?{urlencode(query)}" if query else "")


def pill(level: str) -> str:
    """Class list of a status pill: green stays plain, yellow amber, red danger, no status grey."""
    return "pill" + {status.YELLOW: " warn", status.RED: " danger", status.NONE: " neutral"}.get(level, "")


def late(entry: dict) -> bool:
    return clock.vn_date_of(entry["signed_at"]) > entry["work_date"]


templates.env.globals.update(href=href, prefix=PREFIX, pill=pill, label=checklist.label, late=late, checklist=checklist,
                             maintenance_due=status.maintenance_due)
templates.env.filters["vn_date"] = appkit.vn_date
templates.env.filters["vn_time"] = appkit.vn_datetime
templates.env.filters["vn_hm"] = lambda t: t.astimezone(clock.VN_TZ).strftime("%H:%M")
templates.env.filters["g"] = lambda n: appkit.number(n, 0)
templates.env.filters["kg"] = lambda n: appkit.number(n, 2)

STAFF_TABS = (("home", "Sẵn sàng", "/"), ("hygiene", "Vệ sinh ca", "/hygiene"), ("equipment", "Khu vực và thiết bị", "/equipment"),
              ("calibration", "Hiệu chuẩn và bảo dưỡng", "/calibration"),
              ("followups", "Việc cần làm", "/followups"), ("archive", "Kho sổ", "/archive"))
MANAGER_TABS = STAFF_TABS + (("settings", "Cài đặt", "/manage/settings"),)


def page(request: Request, name: str, status_code: int = 200, claims: Claims | None = None, current: str = "",
         **context) -> HTMLResponse:
    """`claims` + `current` turn on the in-app tabs of that role (staff pages only)."""
    theme = request.query_params.get("theme", "")
    theme = theme if theme in THEMES else ""
    tabs = [(key, label, href(path, theme)) for key, label, path in
            (MANAGER_TABS if claims and "manager" in claims.roles else STAFF_TABS)] if claims else None
    context.setdefault("notice", NOTICES.get(request.query_params.get("notice", "")))
    context.setdefault("is_manager", bool(claims and "manager" in claims.roles))
    return templates.TemplateResponse(request, name, {"theme": theme, "tabs": tabs, "current": current, **context},
                                      status_code=status_code)


def message(request: Request, code: int, text: str, claims: Claims | None = None) -> HTMLResponse:
    return page(request, "message.html", code, claims, message=text)


def redirect(request: Request, path: str, **params) -> RedirectResponse:
    theme = request.query_params.get("theme", "")
    return RedirectResponse(href(path, theme if theme in THEMES else "", **params), status_code=303)


def agent_path(request: Request) -> bool:
    return "/agent/" in request.url.path


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    text = ERRORS.get(exc.status_code, "Có lỗi xảy ra.")
    if agent_path(request):  # the agent and the web's executor read JSON, not pages
        return JSONResponse({"message_vi": text}, exc.status_code)
    return message(request, exc.status_code, text)


@app.exception_handler(RequestValidationError)
async def bad_path(request: Request, exc: RequestValidationError):
    if agent_path(request):
        return JSONResponse({"message_vi": "Dữ liệu gửi lên không hợp lệ."}, 400)
    # Only path ids are typed (form fields are read as text), so a validation error is a page that does not exist.
    return message(request, 404, ERRORS[404])


@app.exception_handler(Exception)
async def server_error(request: Request, exc: Exception):
    # Starlette re-raises after this response, so uvicorn still logs the traceback; the user never sees it.
    if agent_path(request):
        return JSONResponse({"message_vi": "Có lỗi xảy ra. Vui lòng thử lại sau."}, 500)
    return message(request, 500, "Có lỗi xảy ra. Vui lòng thử lại sau.")


def signed_in(authorization: str | None = Header(None)) -> Claims:
    claims = read_claims(authorization)  # web routes never read the acting headers: only agent_caller does
    if claims is None:
        raise HTTPException(401)
    return claims


def role(*names: str):
    """The gateway already checks the role per prefix; this keeps the app safe if a route is ever widened."""
    def check(claims: Claims = Depends(signed_in)) -> Claims:
        if not any(name in claims.roles for name in names) or not claims.htx_code:
            raise HTTPException(403)
        return claims
    return check


staff = role("officer", "manager")
manager = role("manager")
anyone = role("farmer", "officer", "manager")


@contextmanager
def open_db():
    """At most DB_MAX_CONNECTIONS at once, below the role's CONNECTION LIMIT 10; a full house answers 503."""
    if not DB_SLOTS.acquire(timeout=DB_WAIT_S):
        raise HTTPException(503)
    try:
        with store.connect(os.environ["DXOS_APP_DB_URL"]) as conn:
            yield conn
    finally:
        DB_SLOTS.release()


def db():
    with open_db() as conn:
        yield conn


@app.get("/healthz", response_class=PlainTextResponse)
def healthz():
    return "ok"


async def posted(request: Request) -> dict[str, str]:
    """The posted form as plain text."""
    form = await request.form()
    return {k: v for k, v in form.items() if isinstance(v, str)}


# ---------- Small helpers ----------

VN_DATE = re.compile(r"([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})")


def parse_day(raw: str) -> date | None:
    """dd/mm/yyyy (what people type) or yyyy-mm-dd."""
    raw = raw.strip()
    found = VN_DATE.fullmatch(raw)
    if found:
        try:
            return date(int(found[3]), int(found[2]), int(found[1]))
        except ValueError:
            return None
    return appkit.parse_date(raw)


def signer(claims: Claims) -> tuple[str, str, datetime]:
    return claims.sub, claims.name or "Không rõ tên", clock.now()


def role_name(claims: Claims) -> str:
    return "manager" if "manager" in claims.roles else "officer"


def read_text(form: dict, key: str, low: int, high: int, errors: dict, text: str) -> str:
    value = form.get(key, "").strip()
    if not low <= len(value) <= high:
        errors[key] = text
    return value


def read_int(form: dict, key: str, low: int, high: int, errors: dict, text: str) -> int | None:
    value = appkit.parse_int(form.get(key, "").strip(), low, high)
    if value is None:
        errors[key] = text
    return value


def day_choices(today: date) -> list[tuple[str, str]]:
    names = ("Hôm nay", "Hôm qua", "Hôm kia")
    return [(d.isoformat(), f"{name} ({appkit.vn_date(d)})") for name, d in zip(names, checklist.allowed_days(today))]


def read_ledger_day(form: dict, key: str, today: date, errors: dict, keep: date | None = None) -> date | None:
    """A ledger day: today, yesterday or the day before (a correction may also keep the day it already had)."""
    day = parse_day(form.get(key, ""))
    if day is None or (day not in checklist.allowed_days(today) and day != keep):
        errors[key] = "Chỉ ghi sổ cho hôm nay, hôm qua hoặc hôm kia."
        return None
    return day


@dataclass(frozen=True)
class BoardRow:
    equipment: store.Equipment
    light: Light
    cal: Light | None = None
    check: Light | None = None


def build_board(conn, htx: str, today: date) -> tuple[list[BoardRow], store.StatusData, dict]:
    settings = store.get_settings(conn, htx)
    data = store.status_data(conn, htx)
    board = []
    for e in store.list_equipment(conn, htx):
        if e.is_scale:
            cal = status.calibration_light(data.calibrations.get(e.id), today)
            check = status.quick_check_light(data.checks.get(e.id), today, settings["quick_check_days"])
            board.append(BoardRow(e, status.worse(cal, check), cal, check))
        else:
            board.append(BoardRow(e, status.maintenance_light(data.maintenance.get(e.id), e.maintenance_days, today)))
    return board, data, settings


def hygiene_light(logs: list[dict]) -> Light:
    return status.hygiene_today((log["phase"], log["open_items"]) for log in logs)


# ---------- Overview ----------

@app.get("/")
def home(request: Request, claims: Claims = Depends(staff), authorization: str = Header()):
    today = clock.today()
    lots = core_client.read_lots_since(authorization, role_name(claims), clock.day_start_utc(today))
    with open_db() as conn:
        board, _, _ = build_board(conn, claims.htx_code, today)
        logs = store.current_logs(conn, claims.htx_code, today, today)
        remediations = store.open_remediations(conn, claims.htx_code)
        followups, _ = store.list_followups(conn, claims.htx_code, 0)
    scales = [r for r in board if r.equipment.is_scale]
    machines = [r for r in board if not r.equipment.is_scale]
    started = any(log["phase"] == "dau_ca" for log in logs)
    return page(request, "home.html", 200, claims, "home", today=today, hygiene=hygiene_light(logs),
                scale_counts={level: sum(r.light.level == level for r in scales) for level in (status.GREEN, status.YELLOW, status.RED)},
                machines_soon=sum(r.light.level == status.YELLOW for r in machines),
                machines_late=sum(r.light.level == status.RED for r in machines),
                lot_alert=[lot.lot_code for lot in lots[:5]] if lots and not started else [], lots_unread=lots is None,
                remediations=remediations[:10], remediation_total=len(remediations),
                attention=[r for r in board if r.light.level in (status.YELLOW, status.RED)], followups=followups,
                grid={(log["shift"], log["phase"]): log for log in logs})


# ---------- Hygiene logs ----------

def default_shift() -> str:
    hour = clock.now().astimezone(clock.VN_TZ).hour
    return "sang" if hour < 11 else "chieu" if hour < 17 else "toi"


def log_defaults(today: date, query, logged: set[tuple[str, str]]) -> dict:
    """The day, the shift by Vietnam hour, and the start of shift unless today's slot is already logged (then the end).
    No result is pre-selected: every item is answered on purpose."""
    day = query.get("date", "")
    work_date = day if day in [d.isoformat() for d in checklist.allowed_days(today)] else today.isoformat()
    shift = query.get("shift") if query.get("shift") in dict(checklist.SHIFTS) else default_shift()
    phase = query.get("phase")
    if phase not in dict(checklist.PHASES):
        phase = "cuoi_ca" if work_date == today.isoformat() and (shift, "dau_ca") in logged else "dau_ca"
    return {"work_date": work_date, "shift": shift, "phase": phase, "batch_code": ""}


def logged_today(conn, htx: str, today: date) -> list[dict]:
    """Today's current logs in the order of the day: Ca sáng, chiều, tối; start before end of shift."""
    order = {key: n for n, (key, _) in enumerate(checklist.SHIFTS)}, {key: n for n, (key, _) in enumerate(checklist.PHASES)}
    return sorted(store.current_logs(conn, htx, today, today), key=lambda log: (order[0][log["shift"]], order[1][log["phase"]]))


def read_log_form(form: dict, today: date, correcting: bool) -> tuple[dict, dict[str, str]]:
    errors: dict[str, str] = {}
    values: dict = {"batch_code": read_text(form, "batch_code", 0, 40, errors, "Mã mẻ tối đa 40 ký tự.")}
    if not correcting:
        values["work_date"] = read_ledger_day(form, "work_date", today, errors)
        for key, choices, text in (("shift", checklist.SHIFTS, "Hãy chọn ca."), ("phase", checklist.PHASES, "Hãy chọn đầu ca hoặc cuối ca.")):
            values[key] = form.get(key, "")
            if values[key] not in dict(choices):
                errors[key] = text
    items = {}
    for key in checklist.ITEM_KEYS:
        result, action = form.get(f"result_{key}", ""), form.get(f"action_{key}", "").strip()
        if result not in dict(checklist.RESULTS):
            errors[f"result_{key}"] = "Hãy chọn kết quả."
        elif result == "khong_dat" and not action:
            errors[f"action_{key}"] = "Mục không đạt cần ghi hành động khắc phục."
        elif len(action) > 500:
            errors[f"action_{key}"] = "Hành động khắc phục tối đa 500 ký tự."
        items[key] = (result, action if result == "khong_dat" else "")
    values["items"] = items
    if correcting:
        values["reason"] = read_text(form, "reason", 1, 300, errors, "Cần ghi lý do sửa (tối đa 300 ký tự).")
    return values, errors


def log_form_page(request, claims, today, status_code=200, errors=None, form=None, old=None, logged=()):
    return page(request, "hygiene_form.html", status_code, claims, "hygiene", today=today, old=old, errors=errors or {},
                form=form or {}, days=day_choices(today), items=checklist.ITEMS, logged=logged)


@app.get("/hygiene")
def hygiene_day(request: Request, claims: Claims = Depends(staff), conn=Depends(db)):
    today = clock.today()
    day = min(appkit.parse_date(request.query_params.get("date")) or today, today)
    logs = store.current_logs(conn, claims.htx_code, day, day)
    grid = {(log["shift"], log["phase"]): log for log in logs}
    return page(request, "hygiene_day.html", 200, claims, "hygiene", day=day, today=today, grid=grid,
                writable=day in checklist.allowed_days(today), previous=day - timedelta(days=1),
                following=day + timedelta(days=1) if day < today else None, hygiene=hygiene_light(logs) if day == today else None)


@app.get("/hygiene/new")
def hygiene_new_form(request: Request, claims: Claims = Depends(staff), conn=Depends(db)):
    today = clock.today()
    logged = logged_today(conn, claims.htx_code, today)
    form = log_defaults(today, request.query_params, {(log["shift"], log["phase"]) for log in logged})
    return log_form_page(request, claims, today, form=form, logged=logged)


@app.post("/hygiene/new")
def hygiene_new(request: Request, claims: Claims = Depends(staff), conn=Depends(db), form: dict = Depends(posted)):
    today = clock.today()
    values, errors = read_log_form(form, today, correcting=False)
    if not errors:
        result = store.add_log(conn, claims.htx_code, values["work_date"], values["shift"], values["phase"],
                               values["batch_code"], values["items"], signer(claims))
        if isinstance(result, store.Refusal):
            errors["form"] = result.message
        else:
            return redirect(request, f"/hygiene/{result}", notice="saved")
    return log_form_page(request, claims, today, 400, errors, form, logged=logged_today(conn, claims.htx_code, today))


def get_log_or_404(conn, htx: str, log_id: UUID) -> dict:
    found = store.get_log(conn, htx, log_id)
    if found is None:
        raise HTTPException(404)
    return found


def log_detail_page(request, conn, claims, log_id, status_code=200, errors=None, form=None):
    found = get_log_or_404(conn, claims.htx_code, log_id)
    return page(request, "hygiene_detail.html", status_code, claims, "hygiene", entry=found, errors=errors or {},
                form=form or {}, items=store.log_items(conn, claims.htx_code, log_id),
                chain=store.log_chain(conn, claims.htx_code, log_id))


@app.get("/hygiene/{log_id}")
def hygiene_detail(request: Request, log_id: UUID, claims: Claims = Depends(staff), conn=Depends(db)):
    return log_detail_page(request, conn, claims, log_id)


@app.post("/hygiene/{log_id}/items/{item_key}/remediate")
def hygiene_remediate(request: Request, log_id: UUID, item_key: str, claims: Claims = Depends(staff), conn=Depends(db),
                      form: dict = Depends(posted)):
    errors: dict[str, str] = {}
    note = read_text(form, "note", 1, 300, errors, "Cần ghi nội dung đã khắc phục (tối đa 300 ký tự).")
    get_log_or_404(conn, claims.htx_code, log_id)
    if errors:
        return log_detail_page(request, conn, claims, log_id, 400, {item_key: errors["note"]}, {item_key: form.get("note", "")})
    refusal = store.remediate(conn, claims.htx_code, log_id, item_key, note, signer(claims))
    if refusal is store.Refusal.NOT_FOUND:
        raise HTTPException(404)
    if refusal is not None:
        return message(request, 409, refusal.message, claims)
    return redirect(request, f"/hygiene/{log_id}", notice="remediated")


def log_prefill(conn, claims, old: dict) -> dict:
    form = {"batch_code": old["batch_code"], "reason": ""}
    for item in store.log_items(conn, claims.htx_code, old["id"]):
        form[f"result_{item['item_key']}"] = item["result"]
        form[f"action_{item['item_key']}"] = item["corrective_action"]
    return form


@app.get("/hygiene/{log_id}/correct")
def hygiene_correct_form(request: Request, log_id: UUID, claims: Claims = Depends(staff), conn=Depends(db)):
    old = get_log_or_404(conn, claims.htx_code, log_id)
    if old["corrected_by"]:
        return message(request, 409, store.Refusal.SUPERSEDED.message, claims)
    return log_form_page(request, claims, clock.today(), form=log_prefill(conn, claims, old), old=old)


@app.post("/hygiene/{log_id}/correct")
def hygiene_correct(request: Request, log_id: UUID, claims: Claims = Depends(staff), conn=Depends(db),
                    form: dict = Depends(posted)):
    old = get_log_or_404(conn, claims.htx_code, log_id)
    if old["corrected_by"]:
        return message(request, 409, store.Refusal.SUPERSEDED.message, claims)
    values, errors = read_log_form(form, clock.today(), correcting=True)
    if not errors:
        result = store.correct_log(conn, claims.htx_code, log_id, values["batch_code"], values["items"], values["reason"],
                                   signer(claims))
        if result is store.Refusal.SUPERSEDED:
            return message(request, 409, result.message, claims)
        if isinstance(result, store.Refusal):
            raise HTTPException(404)
        return redirect(request, f"/hygiene/{result}", notice="corrected")
    return log_form_page(request, claims, clock.today(), 400, errors, form, old)


# ---------- Equipment ----------

def equipment_or_404(conn, htx: str, equipment_id: UUID, active_only: bool = True) -> store.Equipment:
    found = store.get_equipment(conn, htx, equipment_id, active_only)
    if found is None:
        raise HTTPException(404)
    return found


def equipment_page(request, conn, claims, status_code=200, errors=None, form=None):
    """Screen 2: scales, machines and areas of the workshop in one page (read-only for officers)."""
    board, data, _ = build_board(conn, claims.htx_code, clock.today())
    areas = store.list_areas(conn, claims.htx_code)
    counts = {a["id"]: sum(r.equipment.area_id == a["id"] for r in board) for a in areas}
    return page(request, "equipment_list.html", status_code, claims, "equipment", data=data, errors=errors or {}, form=form or {},
                scales=[r for r in board if r.equipment.is_scale], machines=[r for r in board if not r.equipment.is_scale],
                areas=areas, area_counts=counts, unassigned=sum(r.equipment.area_id is None for r in board),
                archived=store.list_equipment(conn, claims.htx_code, active=False))


@app.get("/equipment")
def equipment_list(request: Request, claims: Claims = Depends(staff), conn=Depends(db)):
    return equipment_page(request, conn, claims)


@app.get("/equipment/{equipment_id}")
def equipment_detail(request: Request, equipment_id: UUID, claims: Claims = Depends(staff), conn=Depends(db)):
    htx, today = claims.htx_code, clock.today()
    equipment = equipment_or_404(conn, htx, equipment_id, active_only=False)
    settings, data = store.get_settings(conn, htx), store.status_data(conn, htx)
    if equipment.is_scale:
        cal = status.calibration_light(data.calibrations.get(equipment.id), today)
        check = status.quick_check_light(data.checks.get(equipment.id), today, settings["quick_check_days"])
        light, lights = status.worse(cal, check), {"Hiệu chuẩn": cal, "Kiểm tra nhanh": check}
        history = {"check": store.list_records(conn, htx, "scale_checks", equipment_id),
                   "calibration": store.list_records(conn, htx, "calibrations", equipment_id)}
    else:
        light = status.maintenance_light(data.maintenance.get(equipment.id), equipment.maintenance_days, today)
        lights = {"Bảo dưỡng": light}
        history = {"maintenance": store.list_records(conn, htx, "maintenance", equipment_id)}
    return page(request, "equipment_detail.html", 200, claims, "equipment", equipment=equipment, light=light, lights=lights,
                history=history, due=status.maintenance_due(data.maintenance.get(equipment.id), equipment.maintenance_days))


def check_values(form: dict, equipment: store.Equipment | None, today: date, errors: dict, keep: date | None = None):
    day = read_ledger_day(form, "checked_on", today, errors, keep)
    reference = read_int(form, "reference_g", 1, 1_000_000, errors, "Khối lượng quả cân chuẩn từ 1 đến 1.000.000 g.")
    reading = read_int(form, "reading_g", 0, 2_000_000, errors, "Số cân đọc được từ 0 đến 2.000.000 g.")
    note = read_text(form, "action_note", 0, 300, errors, "Cách xử lý tối đa 300 ký tự.")
    tolerance = equipment.tolerance_g if equipment else None
    if tolerance is not None and reference is not None and reading is not None and abs(reading - reference) > tolerance and not note:
        errors["action_note"] = f"Cân lệch quá sai số cho phép ({tolerance} g), hãy ghi cách xử lý."
    return {"checked_on": day, "reference_g": reference, "reading_g": reading, "action_note": note}


def calibration_values(form: dict, equipment: store.Equipment | None, today: date, errors: dict, keep: date | None = None):
    done = parse_day(form.get("done_on", ""))
    if done is None or done > today:
        errors["done_on"] = "Ngày thực hiện phải là ngày đã qua hoặc hôm nay (dd/mm/yyyy)."
        done = None
    raw_due = form.get("next_due", "").strip()
    if raw_due:
        due = parse_day(raw_due)
    else:  # the default: the date done plus the equipment's calibration cycle
        due = clock.add_months(done, equipment.calibration_months) if done and equipment and equipment.calibration_months else None
    if due is None:
        if raw_due or done:
            errors["next_due"] = "Hạn kế tiếp không hợp lệ (dd/mm/yyyy)."
    elif done is not None and due <= done:
        errors["next_due"] = "Hạn kế tiếp phải sau ngày thực hiện."
    method = form.get("method", "")
    if method not in dict(checklist.METHODS):
        errors["method"] = "Hãy chọn cách hiệu chuẩn."
    provider = read_text(form, "provider", 0, 120, errors, "Đơn vị tối đa 120 ký tự.")
    if method == "kiem_dinh_ngoai" and not provider and "provider" not in errors:
        errors["provider"] = "Kiểm định bên ngoài cần ghi tên đơn vị."
    result = form.get("result", "")
    if result not in dict(checklist.CAL_RESULTS):
        errors["result"] = "Hãy chọn kết quả."
    return {"done_on": done, "next_due": due, "method": method, "provider": provider, "result": result,
            "certificate_no": read_text(form, "certificate_no", 0, 60, errors, "Số biên bản tối đa 60 ký tự."),
            "stamp_no": read_text(form, "stamp_no", 0, 60, errors, "Số tem tối đa 60 ký tự."),
            "note": read_text(form, "note", 0, 300, errors, "Ghi chú tối đa 300 ký tự.")}


def maintenance_values(form: dict, equipment: store.Equipment | None, today: date, errors: dict, keep: date | None = None):
    day = read_ledger_day(form, "done_on", today, errors, keep)
    kind = form.get("kind", "")
    if kind not in dict(checklist.MAINTENANCE_KINDS):
        errors["kind"] = "Hãy chọn loại bảo dưỡng."
    return {"done_on": day, "kind": kind, **{key: bool(form.get(key)) for key, _ in checklist.MAINTENANCE_BOXES},
            "note": read_text(form, "note", 0, 300, errors, "Ghi chú tối đa 300 ký tự.")}


@dataclass(frozen=True)
class RecordKind:
    key: str
    table: str
    template: str
    read: object
    add: object
    title: str
    scale: bool  # True: scales only; False: not scales


RECORDS = {r.key: r for r in (
    RecordKind("check", "scale_checks", "check_form.html", check_values, store.add_check, "Kiểm tra nhanh bàn cân", True),
    RecordKind("calibration", "calibrations", "calibration_form.html", calibration_values, store.add_calibration, "Hiệu chuẩn bàn cân", True),
    RecordKind("maintenance", "maintenance", "maintenance_form.html", maintenance_values, store.add_maintenance, "Bảo dưỡng máy", False))}


BACKS = {"calibration": "/calibration"}  # where a form may return to; anything else means the equipment page


def back_of(request: Request) -> str:
    value = request.query_params.get("back", "")
    return value if value in BACKS else ""


def record_page(request, claims, kind: RecordKind, equipment, today, status_code=200, errors=None, form=None, old=None):
    base = f"/records/{kind.key}/{old['id']}/correct" if old else f"/equipment/{equipment.id}/{kind.key}"
    back = back_of(request)
    return page(request, kind.template, status_code, claims, "calibration" if back else "equipment", kind=kind,
                equipment=equipment, today=today, errors=errors or {}, form=form or {}, old=old, days=day_choices(today),
                methods=checklist.METHODS, action=base, back=back)


def record_defaults(kind: RecordKind, equipment, today: date) -> dict:
    if kind.key == "calibration":
        return {"done_on": appkit.vn_date(today), "next_due": appkit.vn_date(clock.add_months(today, equipment.calibration_months)),
                "method": "kiem_dinh_ngoai", "result": "dat"}
    return {"checked_on" if kind.key == "check" else "done_on": today.isoformat(), "kind": "bao_duong"}


def record_prefill(kind: RecordKind, old: dict) -> dict:
    form = {k: str(v) for k, v in old.items() if type(v) in (str, int)}
    for key in ("checked_on", "done_on", "next_due"):
        if key in old:
            form[key] = old[key].isoformat() if kind.key != "calibration" else appkit.vn_date(old[key])
    form.update({k: "1" for k, _ in checklist.MAINTENANCE_BOXES if old.get(k)})
    return form | {"reason": ""}


def record_target(conn, claims, equipment_id: UUID, kind_key: str) -> tuple[RecordKind, store.Equipment]:
    """The kind of entry and the equipment it is for; a check or calibration on a machine (or maintenance on a scale) is a 404."""
    kind = RECORDS.get(kind_key)
    equipment = equipment_or_404(conn, claims.htx_code, equipment_id) if kind else None
    if equipment is None or equipment.is_scale != kind.scale:
        raise HTTPException(404)
    return kind, equipment


@app.get("/equipment/{equipment_id}/{kind_key}")
def record_form(request: Request, equipment_id: UUID, kind_key: str, claims: Claims = Depends(staff), conn=Depends(db)):
    kind, equipment = record_target(conn, claims, equipment_id, kind_key)
    today = clock.today()
    return record_page(request, claims, kind, equipment, today, form=record_defaults(kind, equipment, today))


@app.post("/equipment/{equipment_id}/{kind_key}")
def record_save(request: Request, equipment_id: UUID, kind_key: str, claims: Claims = Depends(staff), conn=Depends(db),
                form: dict = Depends(posted)):
    kind, equipment = record_target(conn, claims, equipment_id, kind_key)
    today, errors = clock.today(), {}
    values = kind.read(form, equipment, today, errors)
    if not errors:
        done = write_record(conn, claims, kind, equipment.id, values)
        if not isinstance(done, store.Refusal):
            return redirect(request, BACKS.get(back_of(request), f"/equipment/{equipment_id}"), notice="saved")
        errors["form"] = done.message
    return record_page(request, claims, kind, equipment, today, 400, errors, form)


def write_record(conn, claims, kind: RecordKind, equipment_id, values, corrects=None, reason="", old=None):
    htx, sign = claims.htx_code, signer(claims)
    if kind.key == "check":
        return store.add_check(conn, htx, equipment_id, values["checked_on"], values["reference_g"], values["reading_g"],
                               values["action_note"], sign, tolerance_g=old["tolerance_g"] if old else None,
                               corrects=corrects, reason=reason)
    return kind.add(conn, htx, equipment_id, values, sign, corrects=corrects, reason=reason)


def record_for_correction(conn, claims, table_key: str, record_id: UUID) -> tuple[RecordKind, dict]:
    kind = RECORDS.get(table_key)
    old = store.get_record(conn, claims.htx_code, kind.table, record_id) if kind else None
    if old is None:
        raise HTTPException(404)
    return kind, old


@app.get("/records/{table_key}/{record_id}/correct")
def record_correct_form(request: Request, table_key: str, record_id: UUID, claims: Claims = Depends(staff), conn=Depends(db)):
    kind, old = record_for_correction(conn, claims, table_key, record_id)
    if old["corrected_by"]:
        return message(request, 409, store.Refusal.SUPERSEDED.message, claims)
    equipment = equipment_or_404(conn, claims.htx_code, old["equipment_id"], active_only=False)
    return record_page(request, claims, kind, equipment, clock.today(), form=record_prefill(kind, old), old=old)


@app.post("/records/{table_key}/{record_id}/correct")
def record_correct(request: Request, table_key: str, record_id: UUID, claims: Claims = Depends(staff), conn=Depends(db),
                   form: dict = Depends(posted)):
    kind, old = record_for_correction(conn, claims, table_key, record_id)
    if old["corrected_by"]:
        return message(request, 409, store.Refusal.SUPERSEDED.message, claims)
    equipment = equipment_or_404(conn, claims.htx_code, old["equipment_id"], active_only=False)
    today, errors = clock.today(), {}
    # A correction keeps the old tolerance, so it is judged against the tolerance the check was written with.
    judged = replace(equipment, tolerance_g=old.get("tolerance_g", equipment.tolerance_g))
    values = kind.read(form, judged, today, errors, old.get("checked_on") or old.get("done_on"))
    reason = read_text(form, "reason", 1, 300, errors, "Cần ghi lý do sửa (tối đa 300 ký tự).")
    if not errors:
        done = write_record(conn, claims, kind, old["equipment_id"], values, corrects=record_id, reason=reason, old=old)
        if done is store.Refusal.SUPERSEDED:
            return message(request, 409, done.message, claims)
        return redirect(request, f"/equipment/{old['equipment_id']}", notice="corrected")
    return record_page(request, claims, kind, equipment, today, 400, errors, form, old)


# ---------- Calibration and maintenance book ----------

def reminder_rows(board: list[BoardRow], data: store.StatusData, today: date) -> list[dict]:
    """Every scale (its calibration) and machine (its maintenance) with the next due date, Đỏ first then by due date."""
    out = []
    for row in board:
        e = row.equipment
        if e.is_scale:
            cal = data.calibrations.get(e.id)
            light, last, due = status.calibration_light(cal, today), cal.done_on if cal else None, cal.next_due if cal else None
            task, action = "Hiệu chuẩn", "calibration"
        else:
            last = data.maintenance.get(e.id)
            light, due = status.maintenance_light(last, e.maintenance_days, today), status.maintenance_due(last, e.maintenance_days)
            task, action = "Bảo dưỡng", "maintenance"
        out.append({"equipment": e, "task": task, "action": action, "light": light, "last": last, "due": due,
                    "left": (due - today).days if due else None})
    out.sort(key=lambda r: (r["light"].level != status.RED, r["due"] or date.max))
    return out


def quick_check_rows(board: list[BoardRow], data: store.StatusData, today: date, every_days: int) -> list[dict]:
    out = []
    for row in board:
        if row.equipment.is_scale:
            check = data.checks.get(row.equipment.id)
            off = check is not None and not check.within
            due_now = off or check is None or (today - check.checked_on).days >= every_days
            text = "Cần kiểm tra lại" if off else ("Cần kiểm tra hôm nay" if every_days == 1 else "Cần kiểm tra tuần này")
            out.append({"equipment": row.equipment, "check": check, "due_now": due_now, "due_text": text if due_now else "Chưa đến kỳ"})
    return out


@app.get("/calibration")
def calibration_page(request: Request, claims: Claims = Depends(staff), conn=Depends(db)):
    today = clock.today()
    board, data, settings = build_board(conn, claims.htx_code, today)
    recent = archive_rows(store.recent_records(conn, claims.htx_code, 20))[:20]
    return page(request, "calibration.html", 200, claims, "calibration", reminders=reminder_rows(board, data, today),
                checks=quick_check_rows(board, data, today, settings["quick_check_days"]), recent=recent)


# ---------- Follow-ups ----------

def followups_page(request, conn, claims, status_code=200, errors=None, form=None):
    open_items, closed = store.list_followups(conn, claims.htx_code)
    return page(request, "followups.html", status_code, claims, "followups", open_items=open_items, closed=closed,
                errors=errors or {}, form=form or {}, today=clock.today())


@app.get("/followups")
def followups(request: Request, claims: Claims = Depends(staff), conn=Depends(db)):
    return followups_page(request, conn, claims)


@app.post("/followups/{followup_id}/close")
def followup_close(request: Request, followup_id: UUID, claims: Claims = Depends(staff), conn=Depends(db),
                   form: dict = Depends(posted)):
    errors: dict[str, str] = {}
    note = read_text(form, "note", 1, 300, errors, "Cần ghi kết quả khi đóng việc (tối đa 300 ký tự).")
    if errors:
        return followups_page(request, conn, claims, 400, {str(followup_id): errors["note"]}, {str(followup_id): form.get("note", "")})
    by, name, at = signer(claims)
    refusal = store.close_followup(conn, claims.htx_code, followup_id, note, by, name, at)
    if refusal is store.Refusal.NOT_FOUND:
        raise HTTPException(404)
    if refusal is not None:
        return message(request, 409, refusal.message, claims)
    return redirect(request, "/followups", notice="closed")


# ---------- Archive, print, CSV, metrics ----------

@dataclass(frozen=True)
class ArchiveFilter:
    months: int
    equipment_id: UUID | None
    area_id: UUID | None
    book: str = "all"

    @property
    def start(self) -> date:
        return clock.add_months(clock.today(), -self.months)

    def params(self) -> dict:
        return {"months": self.months, "equipment": self.equipment_id, "area": self.area_id,
                "book": "" if self.book == "all" else self.book}


def uuid_or_none(raw: str | None) -> UUID | None:
    try:
        return UUID(raw or "")
    except ValueError:
        return None


def archive_filter(request: Request) -> ArchiveFilter:
    """Every query parameter is optional and a bad one is ignored, never an error."""
    q = request.query_params
    months = appkit.parse_int(q.get("months"), 1, 24)
    book = q.get("book", "")
    return ArchiveFilter(months if months in ARCHIVE_MONTHS else 6, uuid_or_none(q.get("equipment")), uuid_or_none(q.get("area")),
                         book if book in dict(BOOKS) else "all")


def result_text(result: str) -> str:
    return checklist.label(result)


def log_entry_text(entry: dict) -> tuple[str, str]:
    """(items summary, corrective actions and their confirmations) of an archive log."""
    summary, actions = [], []
    for item in entry["items"]:
        short = checklist.ITEM_SHORT[item["item_key"]]
        summary.append(f"{short}: {result_text(item['result'])}")
        if item["result"] == "khong_dat":
            done = (f"đã khắc phục: {item['remedy_note']} ({item['remedy_name']}, {appkit.vn_datetime(item['remedy_at'])})"
                    if item["remedy_at"] else "chưa khắc phục")
            actions.append(f"{short}: {item['corrective_action']} → {done}")
    return "; ".join(summary), "; ".join(actions)


def archive_rows(data: dict) -> list[dict]:
    """One row per ledger entry (every version), newest day first, for the archive page and the CSV."""
    rows = []

    def add(kind, day, subject, detail, result, note, entry, late_flag=False, short=""):
        version = "Đã được sửa" if entry["corrected_by"] else "Bản sửa" if entry["corrects_id"] else "Bản gốc"
        rows.append({"kind": kind, "day": day, "subject": subject, "detail": detail, "result": result, "note": note,
                     "signed_name": entry["signed_name"], "signed_at": entry["signed_at"], "late": late_flag,
                     "version": version, "reason": entry["corrected_reason"] if entry["corrected_by"] else entry["correction_reason"],
                     "short": short or result, "equipment_id": entry.get("equipment_id"), "id": entry["id"]})

    for e in data["logs"]:
        summary, actions = log_entry_text(e)
        failed = any(i["result"] == "khong_dat" for i in e["items"])
        add("Vệ sinh ca", e["work_date"], f"{checklist.label(e['shift'])} · {checklist.label(e['phase'])}", summary,
            "Có mục không đạt" if failed else "Đạt", actions, e, late(e))
    for e in data["checks"]:
        add("Kiểm tra nhanh cân", e["checked_on"], f"{e['equipment_name']} ({e['equipment_code']})",
            f"Quả cân {e['reference_g']} g, cân đọc {e['reading_g']} g, cho phép {e['tolerance_g']} g",
            "Đạt" if e["within_tolerance"] else f"Lệch {abs(e['reading_g'] - e['reference_g'])} g", e["action_note"], e,
            short="Đạt" if e["within_tolerance"] else f"Lệch ±{abs(e['reading_g'] - e['reference_g'])} g (cho phép {e['tolerance_g']} g)")
    for e in data["calibrations"]:
        add("Hiệu chuẩn cân", e["done_on"], f"{e['equipment_name']} ({e['equipment_code']})",
            f"{checklist.label(e['method'])}; đơn vị: {e['provider'] or '—'}; biên bản: {e['certificate_no'] or '—'}; "
            f"tem: {e['stamp_no'] or '—'}; hạn kế tiếp {appkit.vn_date(e['next_due'])}", result_text(e["result"]), e["note"], e,
            short=" · ".join([result_text(e["result"])] + [f"{name} {e[key]}" for name, key in (("tem", "stamp_no"), ("biên bản", "certificate_no")) if e[key]]))
    for e in data["maintenance"]:
        boxes = "; ".join(f"{text}: {'có' if e[key] else 'không'}" for key, text in checklist.MAINTENANCE_BOXES)
        add("Bảo dưỡng máy", e["done_on"], f"{e['equipment_name']} ({e['equipment_code']})",
            f"{checklist.label(e['kind'])}; {boxes}",
            f"{checklist.label(e['kind'])} · {sum(e[key] for key, _ in checklist.MAINTENANCE_BOXES)}/4 mục", e["note"], e,
            short=f"{checklist.label(e['kind'])} · {sum(e[key] for key, _ in checklist.MAINTENANCE_BOXES)}/4 mục")
    rows.sort(key=lambda r: (r["day"], r["signed_at"]), reverse=True)
    return rows


def csv_name(claims: Claims, name: str) -> str:
    return appkit.csv_filename(APP_ID, claims.htx_code, name, clock.today())


@app.get("/archive")
def archive_page(request: Request, claims: Claims = Depends(staff), authorization: str = Header()):
    theme = request.query_params.get("theme", "")
    theme = theme if theme in THEMES else ""
    f, today = archive_filter(request), clock.today()
    lots = core_client.read_lots_since(authorization, role_name(claims), window_start(today))  # the core first, then the database
    with open_db() as conn:
        rows = archive_rows(store.archive(conn, claims.htx_code, f.start, today, f.equipment_id, f.area_id, f.book))
        board, _, _ = build_board(conn, claims.htx_code, today)
        metrics = metrics_of(conn, claims.htx_code, today, lots, board)
        equipment = store.list_equipment(conn, claims.htx_code, active=True) + store.list_equipment(conn, claims.htx_code, active=False)
        areas = store.list_areas(conn, claims.htx_code, active_only=False)
    pg = appkit.page_of(request.query_params.get("page"), len(rows))

    def link(number: int | None):
        return href("/archive", theme, **f.params(), **({"page": number} if number and number > 1 else {})) if number else None

    return page(request, "archive.html", 200, claims, "archive", f=f, rows=rows[pg.offset:pg.offset + pg.size], page_info=pg,
                prev_href=link(pg.number - 1) if pg.has_prev else None, next_href=link(pg.number + 1) if pg.has_next else None,
                months=ARCHIVE_MONTHS, equipment=equipment, areas=areas, books=BOOKS, metrics=metrics, query=f.params(),
                export_href=href("/archive/export.csv", "", **f.params()), metrics_href=href("/archive/metrics.json", "", **f.params()),
                print_href=href("/archive/print", theme, **f.params()))


@app.get("/archive/export.csv")
def archive_export(claims: Claims = Depends(staff), conn=Depends(db), f: ArchiveFilter = Depends(archive_filter)):
    rows = archive_rows(store.archive(conn, claims.htx_code, f.start, clock.today(), f.equipment_id, f.area_id, f.book))
    return appkit.csv_response(
        csv_name(claims, "so"),
        ("Loại sổ", "Ngày", "Ca hoặc thiết bị", "Nội dung", "Kết quả", "Xử lý, ghi chú", "Người ký", "Giờ ký", "Ghi muộn",
         "Bản", "Lý do sửa"),
        ((r["kind"], appkit.vn_date(r["day"]), r["subject"], r["detail"], r["result"], r["note"], r["signed_name"],
          appkit.vn_datetime(r["signed_at"]), "Có" if r["late"] else "", r["version"], r["reason"]) for r in rows))


def metrics_of(conn, htx: str, today: date, lots: list[core_client.Lot] | None, board: list[BoardRow]) -> dict:
    """The OCOP numbers: lots (None = core unreadable) only add production days."""
    start = today - timedelta(days=status.WINDOW_DAYS - 1)
    entries = [(log["work_date"], log["phase"], log["open_items"]) for log in store.current_logs(conn, htx, start, today)]
    lot_days = {clock.vn_date_of(lot.created_at) for lot in lots} if lots is not None else None
    levels = [row.cal.level for row in board if row.equipment.is_scale]
    return status.ocop_metrics(entries, lot_days, levels)


def window_start(today: date) -> datetime:
    return clock.day_start_utc(today - timedelta(days=status.WINDOW_DAYS - 1))


@app.get("/archive/metrics.json")
def archive_metrics(claims: Claims = Depends(staff), authorization: str = Header()):
    today = clock.today()
    lots = core_client.read_lots_since(authorization, role_name(claims), window_start(today))
    with open_db() as conn:
        board, _, _ = build_board(conn, claims.htx_code, today)
        metrics = metrics_of(conn, claims.htx_code, today, lots, board)
    body = {"htx_code": claims.htx_code, **{k: metrics[k] for k in ("window_days", "production_days", "full_days", "hygiene_ratio")},
            **{k: metrics[k] for k in ("scales_active", "scales_in_date", "scales_in_date_ratio", "lots_source")},
            "generated_at": clock.now().astimezone(clock.VN_TZ).isoformat(timespec="seconds")}
    return JSONResponse(body, headers={"content-disposition": f'attachment; filename="{csv_name(claims, "chi-so").removesuffix(".csv")}.json"'})


@app.get("/archive/print")
def archive_print(request: Request, claims: Claims = Depends(staff), authorization: str = Header()):
    today, f = clock.today(), archive_filter(request)
    name = core_client.read_htx_name(authorization, role_name(claims))
    lots = core_client.read_lots_since(authorization, role_name(claims), window_start(today))
    with open_db() as conn:
        data = store.archive(conn, claims.htx_code, f.start, today, f.equipment_id, f.area_id, f.book)
        board, _, _ = build_board(conn, claims.htx_code, today)
        metrics = metrics_of(conn, claims.htx_code, today, lots, board)
    return page(request, "print.html", htx_name=name or claims.htx_code, htx_code=claims.htx_code, start=f.start, today=today,
                data=data, rows=archive_rows(data), board=board, metrics=metrics, items=checklist.ITEMS, book=f.book,
                back=appkit.shell_url(role_name(claims), APP_ID, "/archive"))


PRINT_CSS = (Path(__file__).parent / "static" / "print.css").read_bytes()
PRINT_CSS_NAME = f"print.{hashlib.sha256(PRINT_CSS).hexdigest()[:10]}.css"  # the hash in the name lets it be cached for good
templates.env.globals["print_css"] = PRINT_CSS_NAME


@app.get("/assets/{name}")
def asset(name: str, claims: Claims = Depends(staff)) -> Response:
    """The print stylesheet. The page CSP is style-src 'self', so it cannot be an inline <style>."""
    if name != PRINT_CSS_NAME:
        raise HTTPException(404)
    return Response(PRINT_CSS, media_type="text/css; charset=utf-8", headers={"cache-control": "public, max-age=31536000, immutable"})


# ---------- Manager: equipment, areas, settings ----------

def decimal_or_none(raw: str, low: Decimal, high: Decimal) -> Decimal | None:
    try:
        value = Decimal(raw.strip().replace(",", "."))
    except InvalidOperation:
        return None
    return value if value.is_finite() and low < value <= high and value == value.quantize(Decimal("0.01")) else None


def read_equipment_form(form: dict) -> tuple[dict, dict[str, str]]:
    """Every field is on the page (no script): only the ones the kind needs are required, the others are dropped."""
    errors: dict[str, str] = {}
    kind = form.get("kind", "")
    if kind not in dict(checklist.KINDS):
        errors["kind"] = "Hãy chọn loại thiết bị."
    scale, machine = kind in checklist.SCALE_KINDS, kind in checklist.MACHINE_KINDS
    values = {"code": read_text(form, "code", 1, 30, errors, "Mã thiết bị từ 1 đến 30 ký tự."),
              "name": read_text(form, "name", 1, 80, errors, "Tên thiết bị từ 1 đến 80 ký tự."), "kind": kind,
              "note": read_text(form, "note", 0, 300, errors, "Ghi chú tối đa 300 ký tự."), "area_id": None,
              "scale_type": None, "max_kg": None, "tolerance_g": None, "calibration_months": None, "maintenance_days": None}
    if form.get("area_id", "").strip():
        values["area_id"] = uuid_or_none(form["area_id"])
        if values["area_id"] is None:
            errors["area_id"] = "Khu vực không hợp lệ."
    if scale:
        values["scale_type"] = form.get("scale_type", "")
        if values["scale_type"] not in dict(checklist.SCALE_TYPES):
            errors["scale_type"] = "Hãy chọn loại cân."
        values["max_kg"] = decimal_or_none(form.get("max_kg", ""), Decimal(0), Decimal("999999.99"))
        if values["max_kg"] is None:
            errors["max_kg"] = "Tải tối đa là số lớn hơn 0 (kg), tối đa hai chữ số lẻ."
        values["tolerance_g"] = read_int(form, "tolerance_g", 1, 10000, errors, "Sai số cho phép từ 1 đến 10.000 g.")
        values["calibration_months"] = read_int(form, "calibration_months", 1, 36, errors, "Chu kỳ hiệu chuẩn từ 1 đến 36 tháng.")
    elif machine or form.get("maintenance_days", "").strip():
        values["maintenance_days"] = read_int(form, "maintenance_days", 1, 365, errors, "Chu kỳ bảo dưỡng từ 1 đến 365 ngày.")
    return values, errors


def equipment_form_page(request, conn, claims, status_code=200, errors=None, form=None, equipment=None):
    return page(request, "equipment_form.html", status_code, claims, "equipment", errors=errors or {}, form=form or {},
                equipment=equipment, areas=store.list_areas(conn, claims.htx_code), kinds=checklist.KINDS,
                scale_types=checklist.SCALE_TYPES)


def equipment_prefill(e: store.Equipment) -> dict:
    return {"code": e.code, "name": e.name, "kind": e.kind, "area_id": str(e.area_id or ""), "scale_type": e.scale_type or "",
            "max_kg": "" if e.max_kg is None else f"{e.max_kg:.2f}".replace(".", ","), "tolerance_g": str(e.tolerance_g or ""),
            "calibration_months": str(e.calibration_months or ""), "maintenance_days": str(e.maintenance_days or ""), "note": e.note}


@app.get("/manage/equipment/new")
def equipment_new_form(request: Request, claims: Claims = Depends(manager), conn=Depends(db)):
    return equipment_form_page(request, conn, claims, form={"kind": "can_thu_mua", "scale_type": "dien_tu"})


@app.post("/manage/equipment/new")
def equipment_new(request: Request, claims: Claims = Depends(manager), conn=Depends(db), form: dict = Depends(posted)):
    values, errors = read_equipment_form(form)
    if not errors:
        result = store.add_equipment(conn, claims.htx_code, values, claims.sub)
        if not isinstance(result, store.Refusal):
            return redirect(request, f"/equipment/{result}", notice="equipment")
        errors["code" if result is store.Refusal.DUPLICATE_CODE else "area_id"] = result.message
    return equipment_form_page(request, conn, claims, 400, errors, form)


@app.get("/manage/equipment/{equipment_id}/edit")
def equipment_edit_form(request: Request, equipment_id: UUID, claims: Claims = Depends(manager), conn=Depends(db)):
    equipment = equipment_or_404(conn, claims.htx_code, equipment_id)
    return equipment_form_page(request, conn, claims, form=equipment_prefill(equipment), equipment=equipment)


@app.post("/manage/equipment/{equipment_id}/edit")
def equipment_edit(request: Request, equipment_id: UUID, claims: Claims = Depends(manager), conn=Depends(db),
                   form: dict = Depends(posted)):
    equipment = equipment_or_404(conn, claims.htx_code, equipment_id)
    values, errors = read_equipment_form(form)
    if not errors and (values["kind"] in checklist.SCALE_KINDS) != equipment.is_scale:
        errors["kind"] = "Không đổi được giữa cân và máy; hãy thêm thiết bị mới."
    if not errors:
        refusal = store.update_equipment(conn, claims.htx_code, equipment_id, values)
        if refusal is None:
            return redirect(request, f"/equipment/{equipment_id}", notice="equipment")
        errors["code" if refusal is store.Refusal.DUPLICATE_CODE else "area_id"] = refusal.message
    return equipment_form_page(request, conn, claims, 400, errors, form, equipment)


@app.post("/manage/equipment/{equipment_id}/archive")
def equipment_archive(request: Request, equipment_id: UUID, claims: Claims = Depends(manager), conn=Depends(db)):
    if not store.archive_equipment(conn, claims.htx_code, equipment_id):
        raise HTTPException(404)
    return redirect(request, "/equipment", notice="archived")


def settings_page(request, conn, claims, status_code=200, errors=None):
    return page(request, "settings.html", status_code, claims, "settings", settings=store.get_settings(conn, claims.htx_code),
                errors=errors or {}, choices=checklist.QUICK_CHECK_CHOICES)


@app.get("/manage/settings")
def settings(request: Request, claims: Claims = Depends(manager), conn=Depends(db)):
    return settings_page(request, conn, claims)


@app.post("/manage/settings")
def settings_save(request: Request, claims: Claims = Depends(manager), conn=Depends(db), form: dict = Depends(posted)):
    days = appkit.parse_int(form.get("quick_check_days", ""), 1, 7)
    if days not in (1, 7):
        return settings_page(request, conn, claims, 400, {"quick_check_days": "Hãy chọn hằng ngày hoặc hằng tuần."})
    store.update_settings(conn, claims.htx_code, days, bool(form.get("farmer_scale_view")), claims.sub)
    return redirect(request, "/manage/settings", notice="settings")


@app.post("/manage/areas")
def area_add(request: Request, claims: Claims = Depends(manager), conn=Depends(db), form: dict = Depends(posted)):
    errors: dict[str, str] = {}
    name = read_text(form, "name", 1, 80, errors, "Tên khu vực từ 1 đến 80 ký tự.")
    if not errors and not store.add_area(conn, claims.htx_code, name):
        errors["name"] = "HTX đã có khu vực tên này."
    if errors:
        return equipment_page(request, conn, claims, 400, errors, {"name": form.get("name", "")})
    return redirect(request, "/equipment", notice="area")


@app.post("/manage/areas/{area_id}/archive")
def area_archive(request: Request, area_id: UUID, claims: Claims = Depends(manager), conn=Depends(db)):
    if not store.archive_area(conn, claims.htx_code, area_id):
        raise HTTPException(404)
    return redirect(request, "/equipment", notice="area")


# ---------- Scales for farmers ----------

@app.get("/scales")
def scales(request: Request, claims: Claims = Depends(anyone), conn=Depends(db)):
    today = clock.today()
    if not store.get_settings(conn, claims.htx_code)["farmer_scale_view"]:
        return page(request, "scales.html", rows=None, today=today)
    data = store.status_data(conn, claims.htx_code)
    rows = [{"equipment": e, "cal": data.calibrations.get(e.id), "check": data.checks.get(e.id),
             "light": status.calibration_light(data.calibrations.get(e.id), today)}
            for e in store.list_equipment(conn, claims.htx_code) if e.kind == "can_thu_mua"]
    return page(request, "scales.html", rows=rows, today=today)


# ---------- Agent (called by dxos-agent with its token, and by the web's executor for the approver) ----------

def agent_caller(*names: str):
    """The caller of an agent route: the web's executor for the approver, or the cooperative's agent token."""
    def check(request: Request, authorization: str | None = Header(None)) -> Claims:
        claims = read_claims(authorization, request.headers)
        if claims is None:
            raise HTTPException(401)
        if not any(name in claims.roles for name in names) or not claims.htx_code:
            raise HTTPException(403)
        return claims
    return check


@app.get("/agent/suggestions")
def agent_suggestions(claims: Claims = Depends(agent_caller("agent")), authorization: str = Header()):
    today = clock.today()
    production = core_client.read_production_today(authorization, clock.day_start_utc(today), today)
    with open_db() as conn:
        board, data, _ = build_board(conn, claims.htx_code, today)
        started = any(log["phase"] == "dau_ca" for log in store.current_logs(conn, claims.htx_code, today, today))
        open_keys = store.open_followup_keys(conn, claims.htx_code)
    scales_facts = [suggestions.ScaleFacts(str(r.equipment.id), r.equipment.code, r.equipment.name, data.calibrations.get(r.equipment.id))
                    for r in board if r.equipment.is_scale]
    machines = [suggestions.MachineFacts(str(r.equipment.id), r.equipment.code, r.equipment.name, r.equipment.maintenance_days,
                                         data.maintenance.get(r.equipment.id))
                for r in board if r.equipment.is_machine and r.equipment.maintenance_days]
    return {"suggestions": suggestions.pick(today, scales_facts, machines, open_keys,
                                            suggestions.Production(*production) if production else None, started)}


def bad_request(text: str) -> JSONResponse:
    return JSONResponse({"message_vi": text}, 400)


FOLLOWUP_KEYS = {"kind", "due_on", "title_vi"}


@app.post("/agent/actions/followup-create")
def agent_followup_create(body: dict | None = Body(None), claims: Claims = Depends(agent_caller("manager", "officer")),
                          conn=Depends(db)):
    """The app re-checks like a click in its own UI: the keys, the day, the equipment and any identical open task."""
    body = body if isinstance(body, dict) else {}
    if not FOLLOWUP_KEYS <= set(body) <= FOLLOWUP_KEYS | {"equipment_id"} or not all(isinstance(v, str) for v in body.values()):
        return bad_request("Thiếu hoặc thừa thông tin việc cần giao.")
    kind, due_on, title = body["kind"], appkit.parse_date(body["due_on"]), body["title_vi"].strip()
    if kind not in dict(checklist.FOLLOWUP_KINDS):
        return bad_request("Loại việc không hợp lệ.")
    if due_on is None:
        return bad_request("Hạn phải là ngày dạng YYYY-MM-DD.")
    if not 1 <= len(title) <= 200:
        return bad_request("Nội dung việc từ 1 đến 200 ký tự.")
    equipment_id = None
    if kind == "ve_sinh":
        if "equipment_id" in body:
            return bad_request("Việc vệ sinh không gắn với thiết bị.")
    else:
        if "equipment_id" not in body:
            return bad_request("Thiếu thiết bị.")
        equipment_id = uuid_or_none(body["equipment_id"])
        equipment = store.get_equipment(conn, claims.htx_code, equipment_id, active_only=True) if equipment_id else None
        if equipment is None or not (equipment.is_scale if kind == "hieu_chuan" else equipment.is_machine):
            return JSONResponse({"message_vi": store.Refusal.EQUIPMENT_MISSING.message}, 404)
        if store.has_open_followup(conn, claims.htx_code, kind, equipment_id, clock.today()):  # an overdue task is still open
            return JSONResponse({"message_vi": store.Refusal.FOLLOWUP_DUPLICATE.message}, 409)
    made = store.create_followup(conn, claims.htx_code, kind, equipment_id, due_on, title, claims.sub, role_name(claims))
    if isinstance(made, store.Refusal):
        return JSONResponse({"message_vi": made.message}, 409)
    return {"followup_id": str(made), "due_on": due_on.isoformat()}
