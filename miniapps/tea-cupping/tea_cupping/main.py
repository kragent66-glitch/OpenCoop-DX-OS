# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Mini-app tea-cupping: cán bộ và trưởng HTX chấm cảm quan trà theo TCVN 3218, trưởng HTX chốt phiên và phát hành phiếu.

The gateway strips /apps/tea-cupping, so routes are /, /sessions/..., /trend, /mine and /public/...; every link, form and
redirect writes the prefix back, because the browser goes through the web proxy and the gateway. Writes are POST + 303.
"""
import hashlib
import logging
import os
import re
import threading
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from urllib.parse import urlencode

import segno
from fastapi import Depends, FastAPI, Form, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from starlette.exceptions import HTTPException

from tea_cupping import appkit, chart, core_client, store, tcvn
from tea_cupping.claims import Claims, read_claims

PREFIX = "/apps/tea-cupping"
THEMES = ("light", "dark")  # the shell passes ?theme=; without it /dxos-app.css follows the system setting
VN_TZ = timezone(timedelta(hours=7))  # Asia/Ho_Chi_Minh: UTC+7 with no DST since 1975, so no tzdata is needed
ERRORS = {401: "Cần đăng nhập để xem trang này.", 403: "Tài khoản của bạn không được vào trang này.",
          404: "Không có trang này.", 405: "Không có trang này.",
          503: "Hệ thống đang bận. Vui lòng thử lại sau ít phút."}
CORE_DOWN = "Chưa đọc được danh sách lô từ lõi."
LOT_REFUSED = "Lô không thuộc HTX hoặc không đọc được."
LOCKED_TEXT = "Phiên đã chốt, không sửa phiếu được."
NOT_LOCKED_TEXT = "Phiếu kết quả có sau khi chốt phiên."
# Fixed keys only: ?notice= never carries free text into the page.
NOTICES = {"created": "Đã tạo phiên thử nếm.", "saved": "Đã lưu phiếu chấm.", "deleted": "Đã xoá phiếu chấm của bạn.",
           "locked": "Đã chốt phiên.", "unlocked": "Đã mở lại phiên.", "published": "Đã phát hành phiếu cho khách mua.",
           "unpublished": "Đã thu hồi phiếu.", "shared": "Đã lưu thiết lập chia sẻ với xã viên."}
DB_MAX_CONNECTIONS = 8  # the app role allows 10; leaves room for ./dxos install and an admin
DB_WAIT_S = 2
DB_SLOTS = threading.BoundedSemaphore(DB_MAX_CONNECTIONS)
HTX_RE = re.compile(r"[A-Za-z0-9_-]{1,32}")
CODE_RE = re.compile(r"[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}")
GRAM_RE = re.compile(r"[0-9]{1,2}(?:[.,][0-9])?")
MINUTE_RE = re.compile(r"[0-9]{1,2}(?:[.,][0-9]{1,2})?")
INT_RE = re.compile(r"[0-9]{1,4}")
LOT_LIST_MAX = 20
FARMER_ADVICE = "Lưu ý hái đúng chuẩn 1 tôm 2 lá và giao búp trong ngày."

log = logging.getLogger("tea_cupping")
# The root path (PREFIX) is set on the server, `uvicorn --root-path /apps/tea-cupping`: FastAPI deprecated its own.
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
appkit.require_gateway(app)  # only requests that came through APISIX; /healthz stays open
templates = Jinja2Templates(directory=Path(__file__).parent / "templates")
CSS = (Path(__file__).parent / "static" / "cupping.css").read_bytes()
CSS_NAME = f"cupping.{hashlib.sha256(CSS).hexdigest()[:10]}.css"  # the hash in the name lets the file be cached for good


def href(path: str, theme: str = "", **params) -> str:
    query = {**{k: v for k, v in params.items() if v not in (None, "")}, **({"theme": theme} if theme else {})}
    return f"{PREFIX}{path}" + (f"?{urlencode(query)}" if query else "")


def grade_pill(key: str) -> str:
    """Tốt and Khá are green, Đạt grey, Kém amber, Hỏng red."""
    return "pill" + {"dat": " neutral", "kem": " warn", "hong": " danger"}.get(key, "")


def status_pill(key: str) -> str:
    return "pill" + {"cho": " neutral", "dang": " warn"}.get(key, "")


def steep_text(seconds: int) -> str:
    minutes, rest = divmod(seconds, 60)
    if not minutes:
        return f"{rest} giây"
    return f"{minutes} phút" + (f" {rest} giây" if rest else "")


def conditions(s: store.Session) -> str:
    text = f"{appkit.number(s.tea_grams, 1)} g / {s.water_ml} ml, {s.water_temp_c} °C, hãm {steep_text(s.steep_seconds)}"
    return text + (f", nước {s.water_source}" if s.water_source else "")


templates.env.globals.update(href=href, prefix=PREFIX, grade_pill=grade_pill, status_pill=status_pill, tcvn=tcvn, remark=tcvn.remark,
                             conditions=conditions, css_name=CSS_NAME, TREND_N=10, mau_note=tcvn.MAU_NOTE, warning_note=tcvn.WARNING_NOTE)
templates.env.filters["num"] = appkit.number
templates.env.filters["vn_date"] = appkit.vn_date
templates.env.filters["vn_dt"] = appkit.vn_datetime
templates.env.filters["score"] = tcvn.score_text


# Pages for judges link /assets/cupping.<hash>.css; the farmer and public pages use /dxos-app.css alone (the
# asset route is protected, and the public route limit would count the extra request).
STAFF_PAGES = {"home.html", "session_new.html", "session.html", "panel.html", "sheet.html", "sheet_print.html", "trend.html"}


def theme_of(request: Request) -> str:
    theme = request.query_params.get("theme", "")
    return theme if theme in THEMES else ""


def page(request: Request, name: str, status: int = 200, tabs_for: str = "", **context) -> HTMLResponse:
    """`tabs_for` (the current key) turns on the two in-app tabs of the staff pages."""
    theme = theme_of(request)
    tabs = [(key, label, href(path, theme)) for key, label, path in
            (("sessions", "Phiên thử nếm", "/"), ("trend", "Xu hướng chất lượng", "/trend"))] if tabs_for else None
    return templates.TemplateResponse(request, name, {"theme": theme, "tabs": tabs, "current": tabs_for, "with_css": name in STAFF_PAGES,
                                                      "notice": NOTICES.get(request.query_params.get("notice", "")),
                                                      **context}, status_code=status)


def message(request: Request, status: int, text: str) -> HTMLResponse:
    return page(request, "message.html", status, message=text)


def redirect(request: Request, path: str, **params) -> RedirectResponse:
    return RedirectResponse(href(path, theme_of(request), **params), status_code=303)


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    return message(request, exc.status_code, ERRORS.get(exc.status_code, "Có lỗi xảy ra."))


@app.exception_handler(RequestValidationError)
async def bad_path(request: Request, exc: RequestValidationError):
    # Only path ids are typed (form fields are read as text), so a validation error is a page that does not exist.
    return message(request, 404, ERRORS[404])


@app.exception_handler(Exception)
async def server_error(request: Request, exc: Exception):
    # Starlette re-raises after this response, so uvicorn still logs the traceback; the user never sees it.
    return message(request, 500, "Có lỗi xảy ra. Vui lòng thử lại sau.")


def signed_in(authorization: str | None = Header(None)) -> Claims:
    claims = read_claims(authorization)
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


staff = role("officer", "manager")  # both are judges
manager_only = role("manager")
farmer_only = role("farmer")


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


@app.get("/assets/{name}")
def asset(name: str, claims: Claims = Depends(staff)) -> Response:
    if name != CSS_NAME:
        raise HTTPException(404)
    return Response(CSS, media_type="text/css; charset=utf-8", headers={"cache-control": "public, max-age=31536000, immutable"})


def today() -> date:
    return datetime.now(VN_TZ).date()


def core_role(claims: Claims) -> str:
    return "manager" if "manager" in claims.roles else "officer"


def lots_or_error(authorization: str, claims: Claims) -> tuple[list[core_client.Lot], str | None]:
    # Hasura applies the role to the lot list, so the caller's own role is the one to ask with.
    try:
        return core_client.list_lots(authorization, core_role(claims)), None
    except core_client.CoreError as exc:
        log.warning("Lots unavailable: %s", exc)
        return [], CORE_DOWN


def judge_name(claims: Claims) -> str:
    return (claims.name.strip() or "Người chấm")[:120]


# ---------- Home: lots waiting for a session, and the sessions ----------

STATUS_FILTERS = tcvn.STATUS
GRADE_FILTERS = {g.key: g.label for g in tcvn.GRADES}


def home_filter(request: Request) -> store.Filter:
    """Every query parameter is optional and a bad one is ignored, never an error."""
    q = request.query_params
    status, grade = q.get("status", ""), q.get("grade", "")
    return store.Filter(status if status in STATUS_FILTERS else "", grade if grade in GRADE_FILTERS else "",
                        q.get("product", "").strip()[:120], appkit.parse_date(q.get("from")), appkit.parse_date(q.get("to")))


def filter_params(f: store.Filter) -> dict[str, str]:
    return {"status": f.status, "grade": f.grade, "product": f.product,
            "from": f.date_from.isoformat() if f.date_from else "", "to": f.date_to.isoformat() if f.date_to else ""}


@app.get("/")
def home(request: Request, claims: Claims = Depends(staff), authorization: str = Header()):
    f = home_filter(request)
    lots, core_error = lots_or_error(authorization, claims)  # before the connection: a slow core never holds a slot
    with open_db() as conn:
        used = store.lot_ids_with_session(conn, claims.htx_code)
        rows = store.list_rows(conn, claims.htx_code, f)
        product_options = store.products(conn, claims.htx_code)
    waiting = [lot for lot in lots if lot.id not in used][:LOT_LIST_MAX]
    return page(request, "home.html", tabs_for="sessions", waiting=waiting, core_error=core_error, rows=rows, f=f,
                products=product_options, filtered=any(filter_params(f).values()),
                trend_href=href("/trend", theme_of(request), product=f.product))


# ---------- New session ----------

def decimal_of(raw: str, pattern: re.Pattern) -> Decimal | None:
    text = raw.strip()
    return Decimal(text.replace(",", ".")) if pattern.fullmatch(text) else None


def session_form(lot: str = Form(""), batch_code: str = Form(""), check_type: str = Form(""), cupped_on: str = Form(""),
                 tea_grams: str = Form(""), water_ml: str = Form(""), water_temp_c: str = Form(""),
                 steep_minutes: str = Form(""), water_source: str = Form(""), blind: str = Form("")) -> dict:
    return {"lot": lot, "batch_code": batch_code, "check_type": check_type, "cupped_on": cupped_on, "tea_grams": tea_grams,
            "water_ml": water_ml, "water_temp_c": water_temp_c, "steep_minutes": steep_minutes,
            "water_source": water_source, "blind": blind in ("1", "on", "true")}


def default_form(lot: str = "") -> dict:
    return {"lot": lot, "batch_code": "", "check_type": "dau_me", "cupped_on": today().isoformat(), "tea_grams": "3",
            "water_ml": "150", "water_temp_c": "85", "steep_minutes": "5", "water_source": "", "blind": False}


def read_session_form(form: dict, lots: list[core_client.Lot], core_error: str | None) -> tuple[dict, dict[str, str]]:
    """Validated values for store.create_session, and the Vietnamese errors by field ("form" belongs to no single field)."""
    errors: dict[str, str] = {}
    lot = next((x for x in lots if x.id == form["lot"]), None)
    if core_error:
        errors["form"] = core_error
    elif lot is None:
        errors["lot"] = LOT_REFUSED
    if form["check_type"] not in tcvn.CHECK_TYPES:
        errors["check_type"] = "Hãy chọn loại kiểm tra."
    day = appkit.parse_date(form["cupped_on"].strip())
    if day is None:
        errors["cupped_on"] = "Ngày thử nếm không hợp lệ."
    grams = decimal_of(form["tea_grams"], GRAM_RE)
    if grams is None or not 0 < grams <= 50:
        errors["tea_grams"] = "Lượng trà phải lớn hơn 0 và tối đa 50 g, một chữ số lẻ (ví dụ 3 hoặc 2,5)."
    ml = form["water_ml"].strip()
    if not INT_RE.fullmatch(ml) or not 50 <= int(ml) <= 1000:
        errors["water_ml"] = "Lượng nước phải từ 50 đến 1000 ml."
    temp = form["water_temp_c"].strip()
    if not INT_RE.fullmatch(temp) or not 60 <= int(temp) <= 100:
        errors["water_temp_c"] = "Nhiệt độ nước phải từ 60 đến 100 °C."
    minutes = decimal_of(form["steep_minutes"], MINUTE_RE)
    seconds = int((minutes * 60).to_integral_value(ROUND_HALF_UP)) if minutes is not None else 0
    if not 30 <= seconds <= 1800:
        errors["steep_minutes"] = "Thời gian hãm phải từ 0,5 đến 30 phút (ví dụ 5 hoặc 3,5)."
    batch = form["batch_code"].strip()
    if len(batch) > 64:
        errors["batch_code"] = "Mã mẻ tối đa 64 ký tự."
    source = form["water_source"].strip()
    if len(source) > 120:
        errors["water_source"] = "Nguồn nước tối đa 120 ký tự."
    if errors:
        return {}, errors
    return {"lot_id": lot.id, "lot_code": lot.lot_code[:64], "product": lot.commodity[:120], "batch_code": batch,
            "check_type": form["check_type"], "tea_grams": grams, "water_ml": int(ml), "water_temp_c": int(temp),
            "steep_seconds": seconds, "water_source": source, "blind": form["blind"], "cupped_on": day}, {}


def new_page(request, lots, core_error, form, status=200, errors=None):
    chosen = next((x for x in lots if x.id == form["lot"]), None)
    return page(request, "session_new.html", status, lots=lots, core_error=core_error, form=form, errors=errors or {},
                chosen=chosen)


@app.get("/sessions/new")
def session_new(request: Request, claims: Claims = Depends(staff), authorization: str = Header(), lot: str = ""):
    lots, core_error = lots_or_error(authorization, claims)
    return new_page(request, lots, core_error, default_form(lot[:64]))


@app.post("/sessions/new")
def session_create(request: Request, claims: Claims = Depends(staff), authorization: str = Header(),
                   form: dict = Depends(session_form)):
    lots, core_error = lots_or_error(authorization, claims)
    values, errors = read_session_form(form, lots, core_error)
    if errors:
        return new_page(request, lots, core_error, form, 400, errors)
    with open_db() as conn:
        session_id = store.create_session(conn, claims.htx_code, **values, created_by=claims.sub,
                                          created_by_name=judge_name(claims))
    return redirect(request, f"/sessions/{session_id}", notice="created")


# ---------- One session: my card ----------

def row_or_404(conn, claims: Claims, session_id: int) -> store.Row:
    row = store.get_row(conn, claims.htx_code, session_id)
    if row is None:
        raise HTTPException(404)
    return row


def my_card(row: store.Row, claims: Claims) -> store.Card | None:
    return next((c for c in row.cards if c.judge_sub == claims.sub), None)


def card_defaults(card: store.Card | None) -> dict:
    if card is None:
        return {"scores": dict.fromkeys(tcvn.KEYS), "tags": [], "note": ""}
    return {"scores": card.scores, "tags": list(card.tags), "note": card.note}


def session_page(request: Request, row: store.Row, claims: Claims, status: int = 200, errors: dict | None = None,
                 form: dict | None = None):
    s = row.session
    mine = my_card(row, claims)
    sees_all = (not s.blind) or s.locked
    return page(request, "session.html", status, row=row, s=s, current_tab="card", mine=mine, errors=errors or {},
                form=form or card_defaults(mine), sees_all=sees_all, cards=row.cards if sees_all else [],
                count=len(row.cards), scale=tcvn.HALF_VALUES, can_edit=not s.locked, is_manager="manager" in claims.roles)


@app.get("/sessions/{session_id}")
def session_detail(request: Request, session_id: int, claims: Claims = Depends(staff), conn=Depends(db)):
    return session_page(request, row_or_404(conn, claims, session_id), claims)


def card_form(appearance: str = Form(""), liquor: str = Form(""), aroma: str = Form(""), taste: str = Form(""),
              tags: list[str] = Form([]), note: str = Form("")) -> dict:
    return {"raw": {"appearance": appearance, "liquor": liquor, "aroma": aroma, "taste": taste}, "tags": tags, "note": note}


def read_card_form(form: dict) -> tuple[dict, dict[str, str], dict]:
    """The half-point scores (all four are required), the errors by field, and the values to show again."""
    errors: dict[str, str] = {}
    scores: dict[str, int | None] = {}
    for c in tcvn.CRITERIA:
        text = form["raw"][c.key].strip()
        scores[c.key] = tcvn.parse_score(text) if text else None
        if not text:
            errors[c.key] = f"Chưa chọn điểm cho {c.label}."
        elif scores[c.key] is None:
            errors[c.key] = f"Điểm {c.label} phải từ 1,0 đến 5,0, cách nhau 0,5."
    tags = list(dict.fromkeys(form["tags"]))
    if not tcvn.valid_tags(tags):
        errors["tags"] = f"Thẻ mô tả không hợp lệ (tối đa {tcvn.MAX_TAGS} thẻ trong danh sách có sẵn)."
    note = form["note"].strip()
    if len(note) > 1000:
        errors["note"] = "Ghi chú tối đa 1000 ký tự."
    shown = {"scores": scores, "tags": [t for t in tags if t in tcvn.TAG_LABELS], "note": form["note"]}
    return scores, errors, shown


@app.post("/sessions/{session_id}/card")
def card_save(request: Request, session_id: int, claims: Claims = Depends(staff), conn=Depends(db),
              form: dict = Depends(card_form)):
    row = row_or_404(conn, claims, session_id)
    if row.session.locked:
        return message(request, 409, LOCKED_TEXT)
    scores, errors, shown = read_card_form(form)
    if errors:
        return session_page(request, row, claims, 400, errors, shown)
    result = store.upsert_card(conn, claims.htx_code, session_id, claims.sub, judge_name(claims), scores, shown["tags"],
                               form["note"].strip())
    if result == store.LOCKED:
        return message(request, 409, LOCKED_TEXT)
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}", notice="saved")


@app.post("/sessions/{session_id}/card/delete")
def card_delete(request: Request, session_id: int, claims: Claims = Depends(staff), conn=Depends(db)):
    row_or_404(conn, claims, session_id)
    result = store.delete_card(conn, claims.htx_code, session_id, claims.sub)
    if result == store.LOCKED:
        return message(request, 409, LOCKED_TEXT)
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}", notice="deleted")


# ---------- Panel, lock ----------

def panel_context(row: store.Row, conn, claims: Claims) -> dict:
    """The council table: one line per criterion with every judge's score, mean, spread and the flag."""
    s, p = row.session, row.panel
    lines = [{"c": c, "scores": [tcvn.score_text(card.scores[c.key]) for card in row.cards], "mean": p.means[c.key],
              "spread": p.spreads[c.key], "flag": c.key in p.flags, "weighted": p.weighted_means[c.key]} for c in tcvn.CRITERIA]
    alert = tcvn.drop_alert(p.means, store.previous_means(conn, claims.htx_code, s)) if s.locked else None
    return {"lines": lines, "judges": [card.judge_name or "Người chấm" for card in row.cards], "alert": alert,
            "tags": tcvn.tag_summary([card.tags for card in row.cards])}


def panel_page(request: Request, conn, row: store.Row, claims: Claims, status: int = 200, errors: dict | None = None,
               summary: str | None = None):
    s = row.session
    is_manager = "manager" in claims.roles
    hidden = s.blind and not s.locked and not is_manager  # an officer never sees the others while the session is open
    context = panel_context(row, conn, claims) if row.panel and not hidden else {}
    return page(request, "panel.html", status, row=row, s=s, current_tab="panel", hidden=hidden, count=len(row.cards),
                is_manager=is_manager, errors=errors or {}, summary=s.summary if summary is None else summary,
                blind_manager_note=s.blind and not s.locked and is_manager, **context)


@app.get("/sessions/{session_id}/panel")
def panel_view(request: Request, session_id: int, claims: Claims = Depends(staff), conn=Depends(db)):
    return panel_page(request, conn, row_or_404(conn, claims, session_id), claims)


@app.post("/sessions/{session_id}/lock")
def session_lock(request: Request, session_id: int, claims: Claims = Depends(manager_only), conn=Depends(db),
                 summary: str = Form("")):
    row = row_or_404(conn, claims, session_id)
    text = summary.strip()
    if len(text) > 2000:
        return panel_page(request, conn, row, claims, 400, {"summary": "Nhận xét tối đa 2000 ký tự."}, summary)
    result = store.lock(conn, claims.htx_code, session_id, claims.sub, text)
    if result == store.NO_CARDS:
        return message(request, 409, "Chưa có phiếu chấm nào.")
    if result == store.LOCKED:
        return message(request, 409, "Phiên đã chốt.")
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}/panel", notice="locked")


@app.post("/sessions/{session_id}/unlock")
def session_unlock(request: Request, session_id: int, claims: Claims = Depends(manager_only), conn=Depends(db)):
    row_or_404(conn, claims, session_id)
    result = store.unlock(conn, claims.htx_code, session_id)
    if result == store.PUBLISHED:
        return message(request, 409, "Phiếu đã phát hành, thu hồi phiếu trước khi mở lại.")
    if result == store.NOT_LOCKED:
        return message(request, 409, "Phiên chưa chốt.")
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}/panel", notice="unlocked")


# ---------- Result sheet: preview, publish, print ----------

def public_path(htx: str, code: str) -> str:
    return f"{PREFIX}/public/{htx}/phieu/{code}"


def public_link(htx: str, code: str) -> tuple[str, str | None]:
    """(the link to show, the absolute URL for the QR or None). PUBLIC_BASE_URL decides whether the URL is absolute."""
    base = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")
    path = public_path(htx, code)
    return (base + path, base + path) if base else (path, None)


def qr_svg(url: str) -> str:
    # Inline SVG made on the server; no script and no style attribute, the light square keeps it scannable in dark theme.
    return segno.make(url, error="m").svg_inline(scale=4, dark="#000000", light="#ffffff", border=2, title="Mã QR phiếu kết quả")


def result_of(row: store.Row) -> dict:
    p = row.panel
    lines = [{"c": c, "mean": p.means[c.key], "weighted": p.weighted_means[c.key]} for c in tcvn.CRITERIA]
    return {"s": row.session, "panel": p, "grade": p.grade, "lines": lines, "count": len(row.cards),
            "tags": tcvn.tag_summary([card.tags for card in row.cards])}


@app.get("/sessions/{session_id}/sheet")
def sheet_view(request: Request, session_id: int, claims: Claims = Depends(staff), conn=Depends(db)):
    row = row_or_404(conn, claims, session_id)
    s = row.session
    extra = {}
    if s.locked:
        extra = {"r": result_of(row)}
        if s.published:
            link, absolute = public_link(claims.htx_code, s.public_code)
            extra.update(link=link, qr=qr_svg(absolute) if absolute else None)
    return page(request, "sheet.html", row=row, s=s, current_tab="sheet", is_manager="manager" in claims.roles, **extra)


@app.post("/sessions/{session_id}/publish")
def sheet_publish(request: Request, session_id: int, claims: Claims = Depends(manager_only), conn=Depends(db)):
    row_or_404(conn, claims, session_id)
    result = store.publish(conn, claims.htx_code, session_id, claims.sub)
    if result == store.NOT_LOCKED:
        return message(request, 409, NOT_LOCKED_TEXT)
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}/sheet", notice="published")


@app.post("/sessions/{session_id}/unpublish")
def sheet_unpublish(request: Request, session_id: int, claims: Claims = Depends(manager_only), conn=Depends(db)):
    row_or_404(conn, claims, session_id)
    store.unpublish(conn, claims.htx_code, session_id)
    return redirect(request, f"/sessions/{session_id}/sheet", notice="unpublished")


@app.post("/sessions/{session_id}/share")
def sheet_share(request: Request, session_id: int, claims: Claims = Depends(manager_only), conn=Depends(db),
                share: str = Form("")):
    row_or_404(conn, claims, session_id)
    result = store.set_share(conn, claims.htx_code, session_id, share in ("1", "on", "true"))
    if result == store.NOT_LOCKED:
        return message(request, 409, NOT_LOCKED_TEXT)
    if result == store.NOT_FOUND:
        raise HTTPException(404)
    return redirect(request, f"/sessions/{session_id}/sheet", notice="shared")


@app.get("/sessions/{session_id}/print")
def sheet_print(request: Request, session_id: int, claims: Claims = Depends(staff), authorization: str = Header()):
    try:  # the core first: a slow core never holds a database slot
        htx_name = core_client.htx_name(authorization, core_role(claims))
    except core_client.CoreError as exc:
        log.warning("HTX name unavailable: %s", exc)
        htx_name = claims.htx_code
    with open_db() as conn:
        row = row_or_404(conn, claims, session_id)
    s = row.session
    if not s.locked:
        return message(request, 409, NOT_LOCKED_TEXT)
    link = qr = None
    if s.published:
        link, absolute = public_link(claims.htx_code, s.public_code)
        qr = qr_svg(absolute) if absolute else None
    role_name = "manager" if "manager" in claims.roles else "officer"
    return page(request, "sheet_print.html", r=result_of(row), s=s, htx_name=htx_name, link=link, qr=qr, today=today(),
                back=appkit.shell_url(role_name, "tea-cupping", f"/sessions/{session_id}/sheet"))


# ---------- Trend ----------

TREND_COUNT = 10


def trend_data(conn, htx: str, product: str):
    names = store.products(conn, htx, locked_only=True)
    chosen = product if product in names else (names[0] if names else "")
    rows = [r for r in store.trend_rows(conn, htx, chosen, TREND_COUNT) if r.panel] if chosen else []
    return names, chosen, rows


def trend_summary(rows: list[store.Row]) -> str | None:
    if not rows:
        return None
    totals = [r.panel.total for r in rows]
    good = sum(1 for r in rows if r.panel.grade.key in ("tot", "kha"))
    n = appkit.number
    return (f"{len(rows)} phiên, trung bình D = {n(sum(totals, Decimal(0)) / len(totals))}, thấp nhất {n(min(totals))}, "
            f"cao nhất {n(max(totals))}, {good}/{len(rows)} phiên đạt Tốt hoặc Khá")


@app.get("/trend")
def trend(request: Request, claims: Claims = Depends(staff), conn=Depends(db), product: str = ""):
    names, chosen, rows = trend_data(conn, claims.htx_code, product.strip()[:120])
    svg = chart.line_chart([(f"{r.session.cupped_on:%d/%m}", r.panel.total) for r in rows])
    return page(request, "trend.html", tabs_for="trend", names=names, chosen=chosen, rows=rows, svg=svg,
                summary=trend_summary(rows), csv_href=href("/trend.csv", "", product=chosen) if chosen else None)


@app.get("/trend.csv")
def trend_csv(claims: Claims = Depends(staff), conn=Depends(db), product: str = ""):
    _, chosen, rows = trend_data(conn, claims.htx_code, product.strip()[:120])
    n = appkit.number
    return appkit.csv_response(
        appkit.csv_filename("tea-cupping", claims.htx_code, "xu-huong-cam-quan", today()),
        ("Ngày thử nếm", "Mã lô", "Sản phẩm", "Ngoại hình", "Màu nước", "Mùi", "Vị", "Tổng điểm D", "Xếp loại"),
        ((appkit.vn_date(r.session.cupped_on), r.session.lot_code, r.session.product,
          *(n(r.panel.means[k], 2) for k in tcvn.KEYS), n(r.panel.total), r.panel.grade.label) for r in rows))


# ---------- Farmer ----------

@app.get("/mine")
def mine(request: Request, claims: Claims = Depends(farmer_only), authorization: str = Header()):
    try:
        lots, core_error = core_client.farmer_lots(authorization), None
    except core_client.CoreError as exc:
        log.warning("Lots unavailable: %s", exc)
        lots, core_error = [], CORE_DOWN
    shared = {}
    if lots:
        with open_db() as conn:
            shared = store.shared_results(conn, claims.htx_code, [lot.id for lot in lots])
    items = []
    for lot in lots:
        row = shared.get(lot.id)
        passed = row.panel.grade.key in tcvn.PASSING if row else None  # only this yes/no leaves the app: never D or scores
        items.append({"lot": lot, "day": row.session.cupped_on if row else None, "passed": passed,
                      "product": (row.session.product if row else "") or lot.commodity})
    return page(request, "mine.html", items=items, core_error=core_error, advice=FARMER_ADVICE)


# ---------- Public sheet (no sign-in) ----------

def public_htx(htx: str) -> str:
    if not HTX_RE.fullmatch(htx):
        raise HTTPException(404)
    return htx


@app.get("/public/{htx}/phieu/{code}")
def public_sheet(request: Request, code: str, htx: str = Depends(public_htx), conn=Depends(db)):
    row = store.public_row(conn, htx, code) if CODE_RE.fullmatch(code) else None
    if row is None or row.panel is None:
        raise HTTPException(404)  # the same answer for an unknown and an unpublished sheet
    response = page(request, "public_sheet.html", r=result_of(row), s=row.session, htx=htx)
    response.headers["cache-control"] = "no-store"  # a recalled sheet must stop showing at once
    response.headers["x-robots-tag"] = "noindex"
    return response
