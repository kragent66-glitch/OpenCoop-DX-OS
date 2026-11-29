# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Mini-app ocop-dossier: gom minh chứng, tự chấm điểm OCOP theo ba phần A–B–C và xuất bộ hồ sơ nộp Hội đồng.

The gateway strips /apps/ocop-dossier, so routes are /, /dossiers/...; every link, form and redirect writes the prefix
back, because the browser goes through the web proxy and the gateway. Writes are POST + 303.
"""
import json
import logging
import os
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode

from fastapi import Body, Depends, FastAPI, File, Form, Header, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from ocop_dossier import appkit, assistant, core_client, criteria, reading, scans, scoring, store
from ocop_dossier.claims import Claims, read_claims
from ocop_dossier.core_client import CoreNumbers

APP_ID = "ocop-dossier"
PREFIX = "/apps/ocop-dossier"
THEMES = ("light", "dark")  # the shell passes ?theme=; without it /dxos-app.css follows the system setting
VN_TZ = timezone(timedelta(hours=7))  # Asia/Ho_Chi_Minh: UTC+7 with no DST since 1975, so no tzdata is needed
ERRORS = {401: "Cần đăng nhập để xem trang này.", 403: "Tài khoản của bạn không được làm việc này.",
          404: "Không có trang này.", 405: "Không có trang này.",
          503: "Hệ thống đang bận. Vui lòng thử lại sau ít phút."}
# Fixed keys only: ?notice= never carries free text into the page.
NOTICES = {"created": "Đã tạo hồ sơ.", "doc": "Đã lưu giấy tờ.", "story": "Đã lưu câu chuyện sản phẩm.",
           "snapshot": "Đã chốt ảnh số liệu.", "score": "Đã lưu điểm.", "locked": "Đã chốt bảng tự chấm.",
           "unlocked": "Đã mở lại bảng tự chấm.", "finalised": "Đã đánh dấu hồ sơ hoàn tất.",
           "scan_deleted": "Đã xoá bản scan.",
           "draft_ai": "AI đã soạn nháp câu chuyện. Đọc lại, sửa rồi bấm Lưu câu chuyện.",
           "draft_mau": "AI chưa trả lời được, đã soạn khung câu chuyện từ số liệu của HTX. Điền các chỗ trong ngoặc rồi lưu.",
           "reminder_done": "Đã đánh dấu xong việc.", "draft_gone": "Đã bỏ bản nháp, ô soạn hiện lại câu chuyện đã lưu.",
           "read_found": "Đã đọc bản scan và điền sẵn vào form bên dưới. Đối chiếu với giấy rồi bấm Lưu giấy tờ.",
           "read_none": "Đã đọc bản scan nhưng không tìm thấy số giấy hay ngày. Anh/chị nhập tay.",
           "read_failed": "Đã lưu bản scan nhưng chưa đọc được chữ. Bấm Đọc lại hoặc nhập tay.",
           "read_pending": "Đã lưu bản scan, đang đọc chữ. Chờ khoảng nửa phút rồi bấm Tải lại trang để xem phần điền sẵn."}
NO_CORE = "Chưa đọc được số liệu từ lõi nên chưa chốt được ảnh số liệu. Vui lòng thử lại sau ít phút."
REQUEST_BUDGET_S = 9.0  # the web waits 10 s for an app
READ_WAIT_S = 3.0  # how long an upload waits for the text of its scan before answering "still reading"
DB_MAX_CONNECTIONS = 8  # the app role allows 10; leaves room for ./dxos install and an admin
DB_WAIT_S = 2
OCR_DB_WAIT_S = 15
DB_SLOTS = threading.BoundedSemaphore(DB_MAX_CONNECTIONS)
STORY_MAX, NUMBER_MAX, NOTE_MAX, SCORE_NOTE_MAX, NAME_MAX = 5000, 80, 500, 1000, 120

log = logging.getLogger("ocop_dossier")
# The root path (PREFIX) is set on the server, `uvicorn --root-path /apps/ocop-dossier`.
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
UPLOAD_BODY_LIMIT = scans.MAX_UPLOAD_BYTES + 1024 * 1024  # the file plus the multipart framing


class BodyLimit:
    """Every POST body is capped at UPLOAD_BODY_LIMIT: refused from its content-length before anything is read, and
    counted byte by byte while it is read, so a chunked body without a content-length cannot fill the disk either."""

    def __init__(self, app, limit: int):
        self.app, self.limit = app, limit

    async def refuse(self, scope, receive, send):
        request = Request(scope)
        if agent_path(request):
            return await JSONResponse({"message_vi": scans.TOO_LARGE}, 413)(scope, receive, send)
        await message(request, 413, scans.TOO_LARGE)(scope, receive, send)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "POST":
            return await self.app(scope, receive, send)
        length = dict(scope["headers"]).get(b"content-length", b"")
        if length.isdigit() and int(length) > self.limit:
            return await self.refuse(scope, receive, send)
        state = {"read": 0, "over": False, "answered": False}

        async def counted_receive():
            msg = await receive()
            if msg["type"] == "http.request":
                state["read"] += len(msg.get("body", b""))
                if state["read"] > self.limit:
                    state["over"] = True
                    return {"type": "http.disconnect"}  # the form parser stops reading here
            return msg

        async def guarded_send(msg):
            if not state["over"]:
                return await send(msg)
            if msg["type"] == "http.response.start" and not state["answered"]:
                state["answered"] = True  # whatever the app answered to the cut body, the user sees the size message
                await self.refuse(scope, receive, send)

        try:
            await self.app(scope, counted_receive, guarded_send)
        except Exception:
            if state["over"] and not state["answered"]:
                return await self.refuse(scope, receive, send)
            raise


# Added first, so the gateway guard (added next) is outermost: a request from elsewhere gets 403, whatever its size.
app.add_middleware(BodyLimit, limit=UPLOAD_BODY_LIMIT)
appkit.require_gateway(app)  # only requests that came through APISIX; /healthz stays open
templates = Jinja2Templates(directory=Path(__file__).parent / "templates")


def href(path: str, theme: str = "", **params) -> str:
    query = {**params, **({"theme": theme} if theme else {})}
    return f"{PREFIX}{path}" + (f"?{urlencode(query)}" if query else "")


PILL_TONES = {"Nháp": " neutral", "Đã chốt điểm": " warn", "Hết hạn": " danger", "Chưa có": " neutral",
              "Sắp hết hạn": " warn", "Thiếu minh chứng": " warn"}


def pill(label: str) -> str:
    return "pill" + PILL_TONES.get(label, "")


def fmt_ha(value) -> str:
    whole, _, frac = f"{value:.2f}".partition(".")
    return f"{int(whole):,}".replace(",", ".") + "," + frac + " ha"


def vn_date(d) -> str:
    return d.strftime("%d/%m/%Y")


def vn_time(t) -> str:
    return t.astimezone(VN_TZ).strftime("%d/%m/%Y %H:%M")


templates.env.globals.update(href=href, prefix=PREFIX, pill=pill, criteria=criteria, disclaimer=criteria.DISCLAIMER,
                             sample_note=criteria.SAMPLE_NOTE, unread=core_client.UNREAD,
                             scan_max=scans.MAX_PER_DOCUMENT)
templates.env.filters["vn_date"] = vn_date
templates.env.filters["vn_time"] = vn_time


def page(request: Request, name: str, status: int = 200, tabs=None, current: str = "", **context) -> HTMLResponse:
    theme = request.query_params.get("theme", "")
    theme = theme if theme in THEMES else ""
    return templates.TemplateResponse(request, name, {"theme": theme, "tabs": tabs, "current": current, **context},
                                      status_code=status)


def message(request: Request, status: int, text: str) -> HTMLResponse:
    return page(request, "message.html", status, message=text)


def redirect(request: Request, path: str, _anchor: str = "", **params) -> RedirectResponse:
    theme = request.query_params.get("theme", "")
    url = href(path, theme if theme in THEMES else "", **params) + (f"#{_anchor}" if _anchor else "")
    return RedirectResponse(url, status_code=303)


def agent_path(request: Request) -> bool:
    return "/agent/" in request.url.path


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    if agent_path(request):  # the agent and the web's executor read JSON, not pages
        return JSONResponse({"message_vi": ERRORS.get(exc.status_code, "Có lỗi xảy ra.")}, exc.status_code)
    return message(request, exc.status_code, ERRORS.get(exc.status_code, "Có lỗi xảy ra."))


@app.exception_handler(RequestValidationError)
async def bad_path(request: Request, exc: RequestValidationError):
    if agent_path(request):
        return JSONResponse({"message_vi": "Dữ liệu gửi lên không hợp lệ."}, 400)
    # Only path ids are typed (form fields are read as text), so a validation error is a page that does not exist.
    return message(request, 404, ERRORS[404])


@app.exception_handler(Exception)
async def server_error(request: Request, exc: Exception):
    if agent_path(request):
        return JSONResponse({"message_vi": "Có lỗi xảy ra. Vui lòng thử lại sau."}, 500)
    # Starlette re-raises after this response, so uvicorn still logs the traceback; the user never sees it.
    return message(request, 500, "Có lỗi xảy ra. Vui lòng thử lại sau.")


def signed_in(request: Request, authorization: str | None = Header(None)) -> Claims:
    # The headers matter only for the dxos-apps-actor token: they name the approver of an assistant proposal.
    # The acting headers count only on the action routes; anywhere else an actor token is nobody.
    claims = read_claims(authorization, request.headers if "/agent/actions/" in request.url.path else None)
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
agent_only = role("agent")


@contextmanager
def open_db(*, wait_s: float = DB_WAIT_S):
    """At most DB_MAX_CONNECTIONS at once, below the role's CONNECTION LIMIT 10; a full house answers 503."""
    if not DB_SLOTS.acquire(timeout=wait_s):
        raise HTTPException(503)
    try:
        with store.connect(os.environ["DXOS_APP_DB_URL"]) as conn:
            yield conn
    finally:
        DB_SLOTS.release()








@app.get("/healthz", response_class=PlainTextResponse)
def healthz():
    return "ok"


def today() -> date:
    return datetime.now(VN_TZ).date()


def notice_of(request: Request) -> str | None:
    return NOTICES.get(request.query_params.get("notice", ""))


def role_name(claims: Claims) -> str:
    return "manager" if "manager" in claims.roles else "officer"


def read_core(authorization: str, claims: Claims) -> CoreNumbers:
    """Called before any database connection is opened: a slow core never holds one of the few slots."""
    return core_client.read_core(authorization, role_name(claims))


# ---------- Shared view data ----------

def points_of(scores: dict[str, store.Score]) -> dict[str, int]:
    return {code: s.points for code, s in scores.items()}


def summary(dossier: store.Dossier, docs, scores, day: date) -> dict:
    total, parts = scoring.totals(points_of(scores))
    done, of = scoring.coverage(docs, dossier.story, day)
    return {"total": total, "parts": parts, "star": scoring.star_text(total), "done": done, "of": of,
            "missing": scoring.missing_required(docs, day), "countdown": scoring.countdown(dossier.deadline, day),
            "type_label": criteria.DOSSIER_TYPES.get(dossier.dossier_type, dossier.dossier_type)}


def load(conn, claims: Claims, dossier_id: int):
    dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
    if dossier is None:
        raise HTTPException(404)
    docs = store.list_documents(conn, claims.htx_code, dossier_id).get(dossier_id, {})
    scores = store.list_scores(conn, claims.htx_code, dossier_id).get(dossier_id, {})
    return dossier, docs, scores


def dossier_tabs(dossier_id: int, theme: str):
    base = f"/dossiers/{dossier_id}"
    return [("evidence", "Minh chứng", href(f"{base}/evidence", theme)),
            ("score", "Tự chấm điểm", href(f"{base}/score", theme)),
            ("gaps", "Lỗ hổng và xuất hồ sơ", href(f"{base}/gaps", theme))]


def dossier_page(request: Request, name: str, current: str, claims: Claims, dossier, docs, scores, status: int = 200,
                 **context) -> HTMLResponse:
    theme = request.query_params.get("theme", "")
    theme = theme if theme in THEMES else ""
    day = today()
    return page(request, name, status, dossier_tabs(dossier.id, theme), current, d=dossier, docs=docs, scores=scores,
                o=summary(dossier, docs, scores, day), today=day, is_manager="manager" in claims.roles,
                notice=notice_of(request), **context)


def refused(request: Request, refusal: store.Refusal):
    if refusal is store.Refusal.NOT_FOUND:
        raise HTTPException(404)
    return message(request, 409, refusal.message)


# ---------- Core numbers ----------

NUMBER_LINES = (("Tên HTX", "htx_name"), ("Số hộ xã viên", "households"), ("Số thửa", "parcels"),
                ("Tổng diện tích", "area_ha"), ("Số lô hàng", "lots"), ("Lô có mã QR", "lots_with_qr"),
                ("Lô có thửa nguồn", "lots_with_parcels"))


def number_text(numbers: CoreNumbers | None, attr: str) -> str:
    value = getattr(numbers, attr, None) if numbers is not None else None
    if value is None:
        return core_client.UNREAD
    if attr == "area_ha":
        return fmt_ha(value)
    return str(value) or "—"


def number_lines(live: CoreNumbers, snap: CoreNumbers | None) -> list[tuple[str, str, str]]:
    return [(label, number_text(live, attr), number_text(snap, attr) if snap is not None else "") for label, attr in NUMBER_LINES]


def snapshot_of(dossier: store.Dossier) -> CoreNumbers | None:
    return CoreNumbers.from_json(dossier.snapshot) if dossier.snapshot else None


# ---------- List and create ----------

@app.get("/")
def home(request: Request, claims: Claims = Depends(staff)):
    day = today()
    with open_db() as conn:
        dossiers = store.list_dossiers(conn, claims.htx_code)
        docs = store.list_documents(conn, claims.htx_code)
        scores = store.list_scores(conn, claims.htx_code)
    rows = [(d, summary(d, docs.get(d.id, {}), scores.get(d.id, {}), day)) for d in dossiers]
    return page(request, "home.html", rows=rows, notice=notice_of(request))


def new_form_page(request: Request, status: int = 200, errors=None, form=None):
    deadlines = scoring.next_deadlines(today())
    return page(request, "dossier_new.html", status, deadlines=deadlines, errors=errors or {},
                form=form or {"product_name": "", "dossier_type": "lan_dau", "deadline": deadlines[0].isoformat()})


@app.get("/dossiers/new")
def new_form(request: Request, claims: Claims = Depends(staff)):
    return new_form_page(request)


@app.post("/dossiers/new")
def create(request: Request, claims: Claims = Depends(staff), product_name: str = Form(""),
           dossier_type: str = Form(""), deadline: str = Form("")):
    form = {"product_name": product_name, "dossier_type": dossier_type, "deadline": deadline}
    name, errors = product_name.strip(), {}
    if not 1 <= len(name) <= NAME_MAX:
        errors["product_name"] = f"Tên sản phẩm cần từ 1 đến {NAME_MAX} ký tự."
    if dossier_type not in criteria.DOSSIER_TYPES:
        errors["dossier_type"] = "Hãy chọn loại hồ sơ."
    allowed = {d.isoformat(): d for d in scoring.next_deadlines(today())}
    if deadline not in allowed:
        errors["deadline"] = "Hãy chọn một trong hai hạn nộp."
    if errors:
        return new_form_page(request, 400, errors, form)
    with open_db() as conn:
        dossier_id = store.create_dossier(conn, claims.htx_code, name, dossier_type, allowed[deadline], claims.sub)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", notice="created")


@app.get("/dossiers/{dossier_id}")
def dossier_root(request: Request, dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        load(conn, claims, dossier_id)
    return redirect(request, f"/dossiers/{dossier_id}/evidence")


# ---------- Evidence ----------

def doc_form_of(doc: scoring.Document) -> dict:
    return {"has_doc": doc.has_doc, "number": doc.number, "note": doc.note,
            "issued_on": doc.issued_on.isoformat() if doc.issued_on else "",
            "expires_on": doc.expires_on.isoformat() if doc.expires_on else ""}


def prefill(form: dict, doc_type: criteria.DocType, doc: scoring.Document, found_scans: list) -> tuple[list, list]:
    """Puts what was read on the scans (newest first) into the empty fields of the form. Returns the labels of the
    fields filled, and a sentence for each saved value the scans disagree with (a saved value is never replaced)."""
    # All three values from one scan (the newest that gave any): an identity card uploaded later never mixes in.
    source = next((s for s in reversed(found_scans) if s.read_status == "found"), None)
    if source is None:
        return [], []
    wanted = [("number", "Số giấy", source.read_number, doc.number),
              ("issued_on", "Ngày cấp", source.read_issued, doc.issued_on)]
    if doc_type.has_expiry:
        wanted.append(("expires_on", "Ngày hết hạn", source.read_expires, doc.expires_on))
    filled, differs = [], []
    for field, label, read, saved in wanted:
        if not read:
            continue
        shown = vn_date(read) if isinstance(read, date) else read
        if not saved:
            form[field] = read.isoformat() if isinstance(read, date) else read
            filled.append(label)
        elif saved != read:
            differs.append(f"{label}: bản scan ghi {shown}")
    if filled:
        form["has_doc"] = True
    return filled, differs


def evidence_page(request, claims, dossier_id, live: CoreNumbers, status=200, doc_key=None, doc_form=None,
                  doc_errors=None, story_text=None, story_error=None, scan_key=None, scan_error=None):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
        scan_map = store.list_scans(conn, claims.htx_code, dossier_id)
        reminders = store.list_reminders(conn, claims.htx_code, dossier_id)
    day = today()
    rows = []
    for doc_type in criteria.DOCUMENTS:
        doc = docs.get(doc_type.key) or scoring.Document(doc_type.key)
        found_scans = scan_map.get(doc_type.key, [])
        filled, differs = [], []
        if doc_type.key == doc_key:
            form = doc_form
        else:
            form = doc_form_of(doc)
            if not dossier.finalised:
                filled, differs = prefill(form, doc_type, doc, found_scans)
        rows.append({"type": doc_type, "doc": doc, "status": scoring.doc_status(doc, day), "form": form,
                     "errors": doc_errors if doc_type.key == doc_key else {}, "scans": found_scans,
                     "filled": filled, "differs": differs,
                     "scan_error": scan_error if doc_type.key == scan_key else None,
                     "open": request.query_params.get("doc") == doc_type.key})
    return dossier_page(request, "evidence.html", "evidence", claims, dossier, docs, scores, status, doc_rows=rows,
                        tips=tips_of(dossier, docs, set(scan_map), day), reminders=reminders,
                        lines=number_lines(live, snapshot_of(dossier)), has_snapshot=dossier.snapshot is not None,
                        fixed_lines=core_client.FIXED_LINES,
                        story_text=(dossier.story_draft or dossier.story) if story_text is None else story_text,
                        story_error=story_error)


@app.get("/dossiers/{dossier_id}/evidence")
def evidence(request: Request, dossier_id: int, claims: Claims = Depends(staff), authorization: str = Header()):
    live = read_core(authorization, claims)
    return evidence_page(request, claims, dossier_id, live)


@app.post("/dossiers/{dossier_id}/snapshot")
def snapshot(request: Request, dossier_id: int, claims: Claims = Depends(staff), authorization: str = Header()):
    live = read_core(authorization, claims)
    if not live.any_read:
        return message(request, 400, NO_CORE)
    data = {**live.to_json(), "taken_at": datetime.now(VN_TZ).isoformat()}
    with open_db() as conn:
        refusal = store.save_snapshot(conn, claims.htx_code, dossier_id, data, claims.sub)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", notice="snapshot")


def read_doc_form(doc_type: criteria.DocType, has_doc: str, number: str, issued_on: str, expires_on: str, note: str):
    """The values to store and the Vietnamese errors by field."""
    errors = {}
    if len(number) > NUMBER_MAX:
        errors["number"] = f"Số giấy tối đa {NUMBER_MAX} ký tự."
    if len(note) > NOTE_MAX:
        errors["note"] = f"Ghi chú tối đa {NOTE_MAX} ký tự."
    issued = appkit.parse_date(issued_on.strip()) if issued_on.strip() else None
    expires = appkit.parse_date(expires_on.strip()) if doc_type.has_expiry and expires_on.strip() else None
    if issued_on.strip() and issued is None:
        errors["issued_on"] = "Ngày cấp không hợp lệ."
    if doc_type.has_expiry and expires_on.strip() and expires is None:
        errors["expires_on"] = "Ngày hết hạn không hợp lệ."
    if issued and expires and expires < issued:
        errors["expires_on"] = "Ngày hết hạn phải sau hoặc bằng ngày cấp."
    return {"has_doc": bool(has_doc), "number": number.strip(), "issued_on": issued, "expires_on": expires,
            "note": note.strip()}, errors


@app.post("/dossiers/{dossier_id}/documents/{key}")
def save_document(request: Request, dossier_id: int, key: str, claims: Claims = Depends(staff),
                  authorization: str = Header(), has_doc: str = Form(""), number: str = Form(""),
                  issued_on: str = Form(""), expires_on: str = Form(""), note: str = Form("")):
    doc_type = criteria.DOC_BY_KEY.get(key)
    if doc_type is None:
        raise HTTPException(404)
    values, errors = read_doc_form(doc_type, has_doc, number, issued_on, expires_on, note)
    if errors:
        live = read_core(authorization, claims)
        with open_db() as conn:
            dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
        if dossier is None:
            raise HTTPException(404)
        if dossier.finalised:
            return refused(request, store.Refusal.FINALISED)
        typed = {"has_doc": bool(has_doc), "number": number, "issued_on": issued_on, "expires_on": expires_on,
                 "note": note}
        return evidence_page(request, claims, dossier_id, live, 400, key, typed, errors)
    with open_db() as conn:
        refusal = store.save_document(conn, claims.htx_code, dossier_id, key, updated_by=claims.sub, **values)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", notice="doc")


# ---------- Assistant: tips, story draft, accepted reminders, and the platform's suggestions ----------

def tips_of(dossier: store.Dossier, docs, scanned: set[str], day: date) -> list[assistant.Tip]:
    return assistant.in_app_tips(product=dossier.product_name, deadline=dossier.deadline, docs=docs, today=day,
                                 locked=dossier.locked, story=dossier.story, scanned=scanned)


@app.post("/dossiers/{dossier_id}/story/draft")
def story_draft(request: Request, dossier_id: int, claims: Claims = Depends(staff), authorization: str = Header()):
    started = time.monotonic()
    live = read_core(authorization, claims)  # the core first, then the model, each with no database slot held
    with open_db() as conn:
        dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
    if dossier is None:
        raise HTTPException(404)
    if dossier.finalised:
        return refused(request, store.Refusal.FINALISED)
    prompt, allowed = assistant.story_facts(dossier.product_name, live if live.any_read else None)
    try:
        left = REQUEST_BUDGET_S - (time.monotonic() - started)
        text, source = assistant.ask(authorization, prompt, allowed, left), "ai"
    except assistant.LlmError as exc:
        log.warning("Story model unavailable or refused: %s", exc)
        text, source = assistant.story_template(dossier.product_name, live if live.any_read else None), "mau"
    with open_db() as conn:
        refusal = store.save_story_draft(conn, claims.htx_code, dossier_id, text, source)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", "story", notice=f"draft_{source}")


@app.post("/dossiers/{dossier_id}/story/discard")
def story_discard(request: Request, dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        refusal = store.save_story_draft(conn, claims.htx_code, dossier_id, "", "")
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", "story", notice="draft_gone")


@app.post("/dossiers/{dossier_id}/reminders/{reminder_id}/done")
def reminder_done(request: Request, dossier_id: int, reminder_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        refusal = store.finish_reminder(conn, claims.htx_code, dossier_id, reminder_id, claims.sub)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/gaps", notice="reminder_done")


AGENT_MAX = 10


def taken(accepted: list[store.Reminder], dossier_id: int, tip: assistant.Tip) -> bool:
    """Already on the to-do list, or done for the same facts: a deadline is reminded once per step; a document comes
    back when its sentence changes (renewed, then expiring again on another date)."""
    return any(r.dossier_id == dossier_id and r.kind == tip.kind and r.doc_key == tip.doc_key
               and (r.done_at is None or tip.kind.startswith("deadline") or r.text == tip.text) for r in accepted)


@app.get("/agent/suggestions")
def agent_suggestions(claims: Claims = Depends(agent_only)):
    """dxos-agent asks every 30 minutes: the reminders of every open dossier (deadline 45 and 15 days, documents that
    expired or are about to), the ones already accepted left out."""
    day = today()
    with open_db() as conn:
        dossiers = [d for d in store.list_dossiers(conn, claims.htx_code) if not d.locked]
        docs = store.list_documents(conn, claims.htx_code)
        accepted = store.list_reminders(conn, claims.htx_code)
    out = []
    for d in dossiers:
        for tip in assistant.reminders_due(product=d.product_name, deadline=d.deadline, docs=docs.get(d.id, {}), today=day,
                                           locked=d.locked):
            if taken(accepted, d.id, tip):
                continue
            out.append({"action": "dossier.remind", "payload": {"dossier_id": d.id, "kind": tip.kind, "doc_key": tip.doc_key},
                        "labels": {"product_name": d.product_name}, "reason_vi": tip.text,
                        "subjects": [f"{d.id}:{tip.kind}:{tip.doc_key}"]})
    return {"suggestions": out[:AGENT_MAX]}


@app.post("/agent/actions/dossier-remind")
def agent_remind(body: dict | None = Body(None), claims: Claims = Depends(staff)):
    """An approved reminder becomes an item on the dossier's to-do list. The app re-checks that the rule still holds."""
    body = body if isinstance(body, dict) else {}
    if set(body) != {"dossier_id", "kind", "doc_key"}:
        return JSONResponse({"message_vi": "Thiếu hoặc thừa thông tin nhắc việc."}, 400)
    dossier_id, kind, doc_key = body["dossier_id"], body["kind"], body["doc_key"]
    if type(dossier_id) is not int or not 1 <= dossier_id < 2 ** 63 or type(kind) is not str or type(doc_key) is not str:
        return JSONResponse({"message_vi": "Thông tin nhắc việc không hợp lệ."}, 400)
    if kind not in assistant.REMINDER_KINDS or (kind.startswith("deadline") != (doc_key == "")):
        return JSONResponse({"message_vi": "Loại nhắc việc không hợp lệ."}, 400)
    with open_db() as conn:
        dossier, docs, _ = load(conn, claims, dossier_id)
        text = assistant.reminder_text(kind, doc_key, product=dossier.product_name, deadline=dossier.deadline,
                                       docs=docs, today=today())
        if text is None or dossier.locked:
            return JSONResponse({"message_vi": "Nhắc việc này không còn đúng với hồ sơ hiện tại."}, 409)
        made = store.add_reminder(conn, claims.htx_code, dossier_id, kind, doc_key, text, claims.sub)
    if isinstance(made, store.Refusal):
        return JSONResponse({"message_vi": made.message}, 404 if made is store.Refusal.NOT_FOUND else 409)
    if made == store.REMINDER_EXISTS:
        return JSONResponse({"message_vi": "Việc này đã có trong danh sách của hồ sơ."}, 409)
    return {"reminder_id": made}


# ---------- Scans of Block B documents ----------

@app.post("/dossiers/{dossier_id}/documents/{key}/scans")
def scan_upload(request: Request, dossier_id: int, key: str, claims: Claims = Depends(staff),
                authorization: str = Header(), scan: UploadFile | None = File(None)):
    """A plain def: the blocking read, Pillow and the database run in the thread pool, never on the event loop."""
    if key not in criteria.DOC_BY_KEY:
        raise HTTPException(404)
    raw = scan.file.read(scans.MAX_UPLOAD_BYTES + 1) if scan is not None else b""
    try:
        done = scans.process(raw)
        error = None
    except scans.ScanError as exc:
        done, error = None, str(exc)
    if done is not None:
        with open_db() as conn:
            made = store.add_scan(conn, claims.htx_code, dossier_id, key, done.file_type,
                                  scans.clean_filename(scan.filename if scan else ""), done.data, done.width, done.height,
                                  claims.sub, scans.MAX_PER_DOCUMENT)
        if isinstance(made, store.Refusal):
            return refused(request, made)
        if made == store.TOO_MANY_SCANS:
            error = scans.TOO_MANY
    if error is None:
        status = read_scan(claims, dossier_id, made, done.file_type, done.data)
        return redirect(request, f"/dossiers/{dossier_id}/evidence", f"doc-{key}", notice=f"read_{status}", doc=key)
    live = read_core(authorization, claims)  # the core before the connection, as on every evidence page
    with open_db() as conn:
        dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
    if dossier is None:
        raise HTTPException(404)
    if dossier.finalised:
        return refused(request, store.Refusal.FINALISED)
    return evidence_page(request, claims, dossier_id, live, 400, scan_key=key, scan_error=error)


def read_scan(claims: Claims, dossier_id: int, scan_id: int, file_type: str, data: bytes) -> str:
    """Marks the scan as being read, reads it in a thread and waits a few seconds for the answer: found, none or failed,
    or pending when the page takes longer (the thread saves the result; the user reloads)."""
    with open_db() as conn:
        store.save_reading(conn, claims.htx_code, dossier_id, scan_id, "pending")
    result: list[str] = []

    def work():
        try:
            fields = reading.read_fields(file_type, data)
            status = "found" if fields.found else "none"
        except Exception as exc:  # whatever goes wrong, the scan must not stay "pending"
            log.warning("Scan %s not read: %s", scan_id, exc)
            fields, status = reading.Fields(), "failed"
        try:
            with open_db(wait_s=OCR_DB_WAIT_S) as conn:  # no database slot is held while reading
                store.save_reading(conn, claims.htx_code, dossier_id, scan_id, status, fields.number, fields.issued_on,
                                   fields.expires_on)
        except Exception:
            log.exception("Reading of scan %s not saved", scan_id)
        else:
            result.append(status)

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    thread.join(READ_WAIT_S)
    return result[0] if result else "pending"


@app.post("/dossiers/{dossier_id}/scans/{scan_id}/read")
def scan_read(request: Request, dossier_id: int, scan_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
        found = store.scan_data(conn, claims.htx_code, dossier_id, scan_id)
    if dossier is None or found is None:
        raise HTTPException(404)
    if dossier.finalised:
        return refused(request, store.Refusal.FINALISED)
    data, file_type, _, key = found
    status = read_scan(claims, dossier_id, scan_id, file_type, data)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", f"doc-{key}", notice=f"read_{status}", doc=key)


@app.get("/dossiers/{dossier_id}/scans/{scan_id}")
def scan_view(dossier_id: int, scan_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        found = store.scan_data(conn, claims.htx_code, dossier_id, scan_id)
    if found is None:
        raise HTTPException(404)
    data, file_type, filename, doc_key = found
    if file_type == "pdf":  # always a download: a PDF is never rendered inside the app's pages
        name = f"ho-so-ocop-{dossier_id}-{doc_key}-{scan_id}.pdf"
        return Response(data, media_type="application/pdf",
                        headers={"content-disposition": f'attachment; filename="{name}"', "cache-control": "private, no-store"})
    return Response(data, media_type="image/jpeg", headers={"cache-control": "private, max-age=3600"})


@app.post("/dossiers/{dossier_id}/scans/{scan_id}/delete")
def scan_delete(request: Request, dossier_id: int, scan_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        result = store.delete_scan(conn, claims.htx_code, dossier_id, scan_id)
    if isinstance(result, store.Refusal):
        return refused(request, result)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", f"doc-{result}", notice="scan_deleted")


@app.post("/dossiers/{dossier_id}/story")
def save_story(request: Request, dossier_id: int, claims: Claims = Depends(staff), authorization: str = Header(),
               story: str = Form("")):
    text = story.strip()
    if len(text) > STORY_MAX:
        live = read_core(authorization, claims)
        with open_db() as conn:
            dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
        if dossier is None:
            raise HTTPException(404)
        if dossier.finalised:
            return refused(request, store.Refusal.FINALISED)
        return evidence_page(request, claims, dossier_id, live, 400, story_text=story,
                             story_error=f"Câu chuyện tối đa {STORY_MAX} ký tự.")
    with open_db() as conn:
        refusal = store.save_story(conn, claims.htx_code, dossier_id, text)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/evidence", notice="story")


# ---------- Scores ----------

def criterion_parts(dossier, docs, scores, numbers: CoreNumbers | None, day: date) -> list[dict]:
    """The three parts with every criterion: confirmed score, suggestion and evidence status."""
    ctx = scoring.Context(docs, dossier.story, numbers, day)
    out = []
    for code, title, top in criteria.PARTS:
        rows = []
        for c in criteria.in_part(code):
            suggested, reason = scoring.suggest(c.code, ctx)
            rows.append({"c": c, "score": scores.get(c.code), "suggested": suggested, "reason": reason,
                         "evidence": scoring.evidence_status(c, docs, day)})
        got = sum(r["score"].points for r in rows if r["score"])
        out.append({"code": code, "title": title, "max": top, "got": got, "rows": rows})
    return out


def score_page(request, claims, dossier_id, live: CoreNumbers, status=200, errors=None, forms=None):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
    numbers = snapshot_of(dossier) or live
    parts = criterion_parts(dossier, docs, scores, numbers, today())
    return dossier_page(request, "score.html", "score", claims, dossier, docs, scores, status, parts=parts,
                        using_snapshot=dossier.snapshot is not None, errors=errors or {}, forms=forms or {})


@app.get("/dossiers/{dossier_id}/score")
def score(request: Request, dossier_id: int, claims: Claims = Depends(staff), authorization: str = Header()):
    return score_page(request, claims, dossier_id, read_core(authorization, claims))


@app.post("/dossiers/{dossier_id}/score/part/{part}")
async def save_part(request: Request, dossier_id: int, part: str, claims: Claims = Depends(staff),
                    authorization: str = Header()):
    if part not in criteria.PART_MAX:
        raise HTTPException(404)
    posted = await request.form()
    # Only the form read is async: the core read, the DB slot wait and psycopg all block, so they run in the threadpool
    # like the other (sync) routes instead of stalling the event loop.
    return await run_in_threadpool(save_part_sync, request, dossier_id, part, claims, authorization, posted)


def save_part_sync(request: Request, dossier_id: int, part: str, claims: Claims, authorization: str, posted):
    rows, typed, errors = [], {}, {}
    for c in criteria.in_part(part):
        points = str(posted.get(f"points_{c.code}") or "").strip()
        note = str(posted.get(f"note_{c.code}") or "")
        typed[c.code] = {"points": points, "note": note}
        value = appkit.parse_int(points, 0, 1000) if points else None
        if points and (value is None or value not in c.levels):
            errors[c.code] = "Điểm phải là một trong các bậc: " + ", ".join(str(n) for n in c.levels) + "."
        elif len(note) > SCORE_NOTE_MAX:
            errors[c.code] = f"Ghi chú tối đa {SCORE_NOTE_MAX} ký tự."
        rows.append((c.code, value, note.strip()))
    if errors:
        live = read_core(authorization, claims)
        with open_db() as conn:
            dossier = store.get_dossier(conn, claims.htx_code, dossier_id)
        if dossier is None:
            raise HTTPException(404)
        if dossier.finalised:
            return refused(request, store.Refusal.FINALISED)
        if dossier.locked:
            return refused(request, store.Refusal.LOCKED)
        return score_page(request, claims, dossier_id, live, 400, errors, typed)
    with open_db() as conn:
        refusal = store.save_part_scores(conn, claims.htx_code, dossier_id, rows, claims.sub)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/score", notice="score", _anchor=f"part-{part}")


@app.post("/dossiers/{dossier_id}/lock")
def lock(request: Request, dossier_id: int, claims: Claims = Depends(manager)):
    with open_db() as conn:
        refusal = store.lock_scores(conn, claims.htx_code, dossier_id, claims.sub)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/score", notice="locked")


@app.post("/dossiers/{dossier_id}/unlock")
def unlock(request: Request, dossier_id: int, claims: Claims = Depends(manager)):
    with open_db() as conn:
        refusal = store.unlock_scores(conn, claims.htx_code, dossier_id)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/score", notice="unlocked")


# ---------- Gaps and finalise ----------

@app.get("/dossiers/{dossier_id}/gaps")
def gaps(request: Request, dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
        scanned = set(store.list_scans(conn, claims.htx_code, dossier_id))
        reminders = store.list_reminders(conn, claims.htx_code, dossier_id)
    found = scoring.gaps(docs=docs, story=dossier.story, has_snapshot=dossier.snapshot is not None,
                         points=points_of(scores), locked=dossier.locked, deadline=dossier.deadline, today=today(),
                         scanned=scanned)
    return dossier_page(request, "gaps.html", "gaps", claims, dossier, docs, scores,
                        high=[t for s, t in found if s == "cao"], medium=[t for s, t in found if s == "vừa"],
                        base=f"/dossiers/{dossier_id}", tips=tips_of(dossier, docs, scanned, today()), reminders=reminders)


@app.post("/dossiers/{dossier_id}/finalise")
def finalise(request: Request, dossier_id: int, claims: Claims = Depends(manager)):
    with open_db() as conn:
        refusal = store.finalise(conn, claims.htx_code, dossier_id, claims.sub)
    if refusal:
        return refused(request, refusal)
    return redirect(request, f"/dossiers/{dossier_id}/gaps", notice="finalised")


# ---------- Print and exports ----------

@app.get("/dossiers/{dossier_id}/print")
def print_page(request: Request, dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
        scan_map = store.list_scans(conn, claims.htx_code, dossier_id)
    day = today()
    snap = snapshot_of(dossier)
    doc_rows = [{"type": t, "doc": docs.get(t.key) or scoring.Document(t.key),
                 "status": scoring.doc_status(docs.get(t.key), day), "scan_count": len(scan_map.get(t.key, []))}
                for t in criteria.DOCUMENTS]
    return page(request, "print.html", d=dossier, o=summary(dossier, docs, scores, day), today=day,
                parts=criterion_parts(dossier, docs, scores, snap, day), doc_rows=doc_rows, story=dossier.story,
                htx_name=(snap.htx_name if snap and snap.htx_name else claims.htx_code), htx_code=claims.htx_code,
                lines=number_lines(snap, None) if snap else [],
                back=appkit.shell_url(role_name(claims), APP_ID, f"/dossiers/{dossier_id}/gaps"))


def attachment(body: bytes, media_type: str, filename: str) -> Response:
    return Response(body, media_type=media_type, headers={"content-disposition": f'attachment; filename="{filename}"'})


@app.get("/dossiers/{dossier_id}/export.csv")
def export_csv(dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
    day = today()
    rows = []
    for part in criterion_parts(dossier, docs, scores, snapshot_of(dossier), day):
        for r in part["rows"]:
            s = r["score"]
            rows.append((part["code"], r["c"].code, r["c"].title, r["c"].max, s.points if s else "",
                         s.note if s else "", r["evidence"]))
    rows.append(())
    rows.append(("Mã giấy tờ", "Giấy tờ", "Bắt buộc", "Có", "Số giấy", "Ngày cấp", "Ngày hết hạn", "Tình trạng"))
    for t in criteria.DOCUMENTS:
        doc = docs.get(t.key) or scoring.Document(t.key)
        rows.append((t.key, t.label, "Có" if t.required else "Không", "Có" if doc.has_doc else "Không", doc.number,
                     vn_date(doc.issued_on) if doc.issued_on else "", vn_date(doc.expires_on) if doc.expires_on else "",
                     scoring.doc_status(doc, day)))
    return appkit.csv_response(f"ho-so-ocop-{dossier_id}.csv",
                               ("Phần", "Mã", "Tiêu chí", "Điểm tối đa", "Điểm tự chấm", "Ghi chú", "Minh chứng"), rows)


def document_json(t: criteria.DocType, doc: scoring.Document) -> dict:
    return {"key": t.key, "label": t.label, "required": t.required, "has_doc": doc.has_doc, "number": doc.number,
            "issued_on": doc.issued_on and doc.issued_on.isoformat(),
            "expires_on": doc.expires_on and doc.expires_on.isoformat(), "note": doc.note}


@app.get("/dossiers/{dossier_id}/export.json")
def export_json(dossier_id: int, claims: Claims = Depends(staff)):
    with open_db() as conn:
        dossier, docs, scores = load(conn, claims, dossier_id)
    total, parts = scoring.totals(points_of(scores))
    data = {
        "id": dossier.id, "product_name": dossier.product_name, "dossier_type": dossier.dossier_type,
        "deadline": dossier.deadline.isoformat(), "criteria_version": dossier.criteria_version, "story": dossier.story,
        "status": dossier.status, "score_locked_at": dossier.score_locked_at and dossier.score_locked_at.isoformat(),
        "finalised_at": dossier.finalised_at and dossier.finalised_at.isoformat(),
        "scores": [{"code": c.code, "part": c.part, "max": c.max, "points": scores[c.code].points,
                    "note": scores[c.code].note} for c in criteria.CRITERIA if c.code in scores],
        "documents": [document_json(t, docs.get(t.key) or scoring.Document(t.key)) for t in criteria.DOCUMENTS],
        "snapshot": dossier.snapshot, "snapshot_at": dossier.snapshot_at and dossier.snapshot_at.isoformat(),
        "part_totals": parts, "total": total, "star": scoring.star(total), "disclaimer": criteria.DISCLAIMER,
    }
    return attachment(json.dumps(data, ensure_ascii=False, indent=2).encode(), "application/json; charset=utf-8",
                      f"ho-so-ocop-{dossier_id}.json")
