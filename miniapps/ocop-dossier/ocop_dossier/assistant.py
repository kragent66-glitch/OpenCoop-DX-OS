# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Trợ lý AI của hồ sơ OCOP (spec mục 6): nhắc hạn nộp, cảnh báo giấy tờ hết hạn, soạn nháp câu chuyện sản phẩm.

The reminders are fixed rules (the same ones are sent to the platform assistant as proposals). The story draft asks the
platform model through the gateway with the user's own token; the answer may only use the numbers it was given, and
anything else (an invented figure, a price, a health claim, an OCOP star promise) falls back to a plain template.
A person always edits and saves the story; nothing here scores or submits the dossier.
"""
import json
import os
import re
import time
import urllib.request
from dataclasses import dataclass
from datetime import date
from typing import Mapping

from ocop_dossier import criteria, scoring
from ocop_dossier.core_client import CoreNumbers

DEADLINE_STEPS = (15, 45)  # days before 30/04 or 30/10 (spec §6)
REMINDER_KINDS = ("deadline_45", "deadline_15", "doc_expired", "doc_expiring")

LLM_URL = "http://apisix:9081/api/ai/llm/v1/chat/completions"
TIMEOUT_S = 7  # the web gives an app 10 s for the whole request
MIN_MODEL_S = 2.0  # with less time than this left the model is not asked
MIN_CHARS, MAX_CHARS = 200, 3000
# Money phrases and health claims; common words ("cộng đồng", "giá trị", "đánh giá", "đồng đều", "sao chè") stay allowed.
FORBIDDEN_RE = re.compile(
    r"\d[\d.,]*\s*(?:đồng\b|đ\b|vnđ|vnd|nghìn|ngàn|triệu|k\b)|\b(?:nghìn|ngàn|triệu|trăm|chục)\s+đồng\b|\bvnđ\b|\bvnd\b|"
    r"\bgiá\s+(?:bán|thành|chỉ|rẻ|cả|ưu đãi|từ)\b|\bchữa\b|\bbệnh\b|\bung thư\b|\bthuốc\b|\bsức kho[ẻe]\b|\bsức khỏe\b|"
    r"\bgiải độc\b|\bthanh lọc\b|\bphòng ngừa\b|\bgiảm cân\b|\btiêu ho[áa]\b|\btiêu hóa\b|\bhuyết áp\b|\btiểu đường\b|"
    r"\b(?:ba|bốn|năm) sao\b|\bOCOP\b|\bchứng nhận\b|\bđạt chuẩn\b", re.I)
NUMBER_RE = re.compile(r"\d+(?:[.,]\d+)*")
THINK_RE = re.compile(r"<think>.*?</think>", re.S | re.I)
SYSTEM_PROMPT = (
    "Bạn giúp hợp tác xã chè viết nháp phần câu chuyện sản phẩm cho hồ sơ OCOP. Viết 2 đến 4 đoạn văn tiếng Việt giản dị, "
    "chân thật: vùng trà, người làm chè, cách hợp tác xã tổ chức sản xuất, nét riêng của sản phẩm. Chỉ dùng thông tin "
    "được cho; chỉ được viết những con số có trong thông tin được cho. Không nói giá, không nói công dụng chữa bệnh, "
    "không hứa hẹn số sao OCOP hay chứng nhận. Chỉ trả lời phần câu chuyện, không có tiêu đề.")


@dataclass(frozen=True)
class Tip:
    kind: str  # a REMINDER_KINDS value, or "story_missing" / "scan_missing" (in-app only)
    doc_key: str
    text: str
    tab: str  # where the user acts: evidence, score or gaps


def deadline_kind(deadline: date, today: date) -> str | None:
    left = scoring.days_left(deadline, today)
    if 0 <= left <= DEADLINE_STEPS[0]:
        return "deadline_15"
    if 0 <= left <= DEADLINE_STEPS[1]:
        return "deadline_45"
    return None


def missing_required(docs: Mapping[str, scoring.Document], today: date) -> list[str]:
    return [t.label for t in criteria.DOCUMENTS if t.required and not scoring.is_valid(docs.get(t.key), today)]


def reminder_text(kind: str, doc_key: str, *, product: str, deadline: date, docs: Mapping[str, scoring.Document],
                  today: date) -> str | None:
    """The reminder sentence for one kind, or None when the rule no longer holds (checked again when it is approved)."""
    if kind in ("deadline_45", "deadline_15"):
        if deadline_kind(deadline, today) != kind:
            return None
        missing = missing_required(docs, today)
        left = scoring.days_left(deadline, today)
        tail = (f" Còn thiếu {len(missing)} giấy tờ bắt buộc: {', '.join(missing)}." if missing
                else " Giấy tờ bắt buộc đã đủ; rà lại điểm tự chấm và chốt bảng điểm.")
        return (f"Hồ sơ {product}: còn {left} ngày đến hạn nộp {scoring.vn(deadline)}." + tail)[:500]
    doc_type = criteria.DOC_BY_KEY.get(doc_key)
    doc = docs.get(doc_key)
    if doc_type is None:
        return None
    if kind == "doc_expired" and scoring.is_expired(doc, today):
        return f"Hồ sơ {product}: {doc_type.label} đã hết hạn từ {scoring.vn(doc.expires_on)}. Cần xin cấp lại trước khi nộp."
    if kind == "doc_expiring" and scoring.is_expiring(doc, today):
        return f"Hồ sơ {product}: {doc_type.label} hết hạn ngày {scoring.vn(doc.expires_on)}. Nên chuẩn bị gia hạn."
    return None


def reminders_due(*, product: str, deadline: date, docs: Mapping[str, scoring.Document], today: date,
                  locked: bool) -> list[Tip]:
    """The reminders the platform assistant may propose for one dossier (spec §6), most urgent first."""
    out = []
    kind = deadline_kind(deadline, today)
    if kind and not locked:
        out.append(Tip(kind, "", reminder_text(kind, "", product=product, deadline=deadline, docs=docs, today=today), "gaps"))
    for doc_type in criteria.DOCUMENTS:
        for doc_kind in ("doc_expired", "doc_expiring"):
            text = reminder_text(doc_kind, doc_type.key, product=product, deadline=deadline, docs=docs, today=today)
            if text:
                out.append(Tip(doc_kind, doc_type.key, text, "evidence"))
    return out


def in_app_tips(*, product: str, deadline: date, docs: Mapping[str, scoring.Document], today: date, locked: bool,
                story: str, scanned: set[str]) -> list[Tip]:
    """What the dossier page suggests now: the reminders plus two of the app's own."""
    tips = reminders_due(product=product, deadline=deadline, docs=docs, today=today, locked=locked)
    if not story.strip():
        tips.append(Tip("story_missing", "", "Chưa có câu chuyện sản phẩm. AI có thể soạn nháp từ số liệu của HTX để anh/chị sửa.",
                        "evidence"))
    no_scan = [t.label for t in criteria.DOCUMENTS if (d := docs.get(t.key)) and d.has_doc and t.key not in scanned]
    if no_scan:
        tips.append(Tip("scan_missing", "", "Đã đánh dấu có nhưng chưa tải bản scan: " + ", ".join(no_scan) + ".", "evidence"))
    return tips


# ---------- The story draft ----------

def story_facts(product: str, numbers: CoreNumbers | None) -> tuple[str, set[str]]:
    """The prompt text and the numbers the answer may use."""
    lines = [f"Sản phẩm: {product}."]
    allowed: set[str] = set()
    if numbers is not None:
        if numbers.htx_name:
            lines.append(f"Hợp tác xã: {numbers.htx_name}.")
        if numbers.households is not None:
            lines.append(f"Số hộ xã viên: {numbers.households}.")
            allowed.add(str(numbers.households))
        if numbers.parcels is not None:
            lines.append(f"Số thửa chè: {numbers.parcels}.")
            allowed.add(str(numbers.parcels))
        if numbers.area_ha is not None:
            area = f"{numbers.area_ha:.2f}".rstrip("0").rstrip(".")
            lines.append(f"Diện tích vùng trồng: {area.replace('.', ',')} ha.")
            allowed.update({area, area.replace(".", ","), str(int(numbers.area_ha))})
    return "\n".join(lines), allowed


def acceptable(text: str, allowed_numbers: set[str]) -> bool:
    return (MIN_CHARS <= len(text) <= MAX_CHARS and not FORBIDDEN_RE.search(text)
            and all(n in allowed_numbers for n in NUMBER_RE.findall(text)))


def story_template(product: str, numbers: CoreNumbers | None) -> str:
    """The plain draft used when the model does not answer or is refused: only facts the app knows, with blanks to fill."""
    name = numbers.htx_name if numbers and numbers.htx_name else "Hợp tác xã"
    people = []
    if numbers and numbers.households is not None:
        people.append(f"{numbers.households} hộ xã viên")
    if numbers and numbers.parcels is not None:
        people.append(f"{numbers.parcels} thửa chè")
    if numbers and numbers.area_ha is not None:
        people.append(f"{f'{numbers.area_ha:.2f}'.rstrip('0').rstrip('.').replace('.', ',')} ha vùng trồng")
    scale = f" với {', '.join(people)}" if people else ""
    return (f"{product} là sản phẩm của {name}{scale}.\n\n"
            "[Vùng trà: vị trí, đất, khí hậu, giống chè và lịch sử trồng chè của vùng.]\n\n"
            "[Người làm chè: cách hái, cách sao, bí quyết riêng của các hộ xã viên.]\n\n"
            "[Nét riêng của sản phẩm: hương, vị, cách thưởng thức, điều khách mua nhớ nhất.]")


class LlmError(Exception):
    pass


def ask(authorization: str, prompt: str, allowed_numbers: set[str], budget_s: float = TIMEOUT_S) -> str:
    """`budget_s`: what is left of the request; the whole answer must arrive within it, not just each read."""
    if budget_s < MIN_MODEL_S:
        raise LlmError("no time left for the model")
    deadline = time.monotonic() + min(budget_s, TIMEOUT_S)
    body = {"model": os.environ.get("LLM_MODEL", "qwen2.5:0.5b"), "temperature": 0.4, "max_tokens": 900, "stream": False,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}]}
    request = urllib.request.Request(LLM_URL, data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": authorization, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=min(budget_s, TIMEOUT_S)) as reply:
            chunks = []
            while chunk := reply.read1(65536):
                chunks.append(chunk)
                if time.monotonic() > deadline:
                    raise LlmError("the model answered too slowly")
            text = str(json.loads(b"".join(chunks))["choices"][0]["message"]["content"])
    except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:  # URLError and timeouts are OSError
        raise LlmError(str(exc)[:200]) from exc
    text = "\n\n".join(" ".join(p.split()) for p in THINK_RE.sub("", text).split("\n\n") if p.strip())
    if not acceptable(text, allowed_numbers):
        raise LlmError("answer refused by the guard")
    return text
