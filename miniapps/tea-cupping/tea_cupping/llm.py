# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Gợi ý đoạn mô tả hương vị cho phiếu kết quả bằng mô hình ngôn ngữ của nền tảng, qua gateway, bằng token của trưởng HTX.

The model only rewrites the judges' own tags into sentences; it never sees or writes a score. An answer with a digit,
a price or a health claim, or one that is empty or too long, is dropped for the plain template (tcvn.flavor_template).
The manager reads and edits the draft before it reaches the sheet.
"""
import json
import os
import re
import urllib.request

LLM_URL = "http://apisix:9081/api/ai/llm/v1/chat/completions"
TIMEOUT_S = 7  # the web gives an app 10 s for the whole request
MIN_CHARS, MAX_CHARS = 40, 800
# Money phrases and health claims; common words ("cộng đồng", "giá trị", "đánh giá", "đồng đều", "sao chè") stay allowed.
FORBIDDEN_RE = re.compile(
    r"\d[\d.,]*\s*(?:đồng\b|đ\b|vnđ|vnd|nghìn|ngàn|triệu|k\b)|\b(?:nghìn|ngàn|triệu|trăm|chục)\s+đồng\b|\bvnđ\b|\bvnd\b|"
    r"\bgiá\s+(?:bán|thành|chỉ|rẻ|cả|ưu đãi|từ)\b|\bchữa\b|\bbệnh\b|\bung thư\b|\bthuốc\b|\bsức kho[ẻe]\b|\bsức khỏe\b|"
    r"\bgiải độc\b|\bthanh lọc\b|\bphòng ngừa\b|\bgiảm cân\b|\btiêu ho[áa]\b|\btiêu hóa\b|\bhuyết áp\b|\btiểu đường\b", re.I)
THINK_RE = re.compile(r"<think>.*?</think>", re.S | re.I)

SYSTEM_PROMPT = (
    "Bạn viết đoạn mô tả hương vị chè cho phiếu kết quả gửi khách mua sỉ. Viết 2 đến 4 câu tiếng Việt giản dị, "
    "lần lượt nói về ngoại hình, màu nước, mùi, vị. Chỉ dùng các nhận xét được cho, không thêm nhận xét khác. "
    "Không viết chữ số, không nói điểm, không nói giá, không nói công dụng chữa bệnh. Chỉ trả lời đoạn mô tả.")


class LlmError(Exception):
    pass


def grade_word(mean) -> str:
    """The judges' mean (1,0..5,0) in words, so the model never sees a number."""
    if mean >= 4.5:
        return "rất tốt"
    if mean >= 3.5:
        return "tốt"
    if mean >= 2.5:
        return "trung bình"
    return "kém"


def build_prompt(product: str, grade_label: str, lines: list[tuple[str, str, list[str]]]) -> str:
    """lines: (criterion label, grade word, chosen tag labels)."""
    parts = [f"Sản phẩm: {product or 'chè'}. Xếp loại chung: {grade_label}."]
    for label, word, tags in lines:
        parts.append(f"{label}: {word}" + (f"; nhận xét của người chấm: {', '.join(tags)}" if tags else "") + ".")
    return "\n".join(parts)


def acceptable(text: str) -> bool:
    return (MIN_CHARS <= len(text) <= MAX_CHARS and not any(ch.isdigit() for ch in text)
            and not FORBIDDEN_RE.search(text))


def clean(text: str) -> str:
    return " ".join(THINK_RE.sub("", text).split())


def ask(authorization: str, prompt: str) -> str:
    """The model's answer, cleaned; LlmError on any failure or an answer the guard refuses."""
    body = {"model": os.environ.get("LLM_MODEL", "qwen2.5:0.5b"), "temperature": 0.3, "max_tokens": 300, "stream": False,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}]}
    request = urllib.request.Request(LLM_URL, data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": authorization, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            text = clean(str(json.loads(reply.read())["choices"][0]["message"]["content"]))
    except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:  # URLError and timeouts are OSError
        raise LlmError(str(exc)[:200]) from exc
    if not acceptable(text):
        raise LlmError("answer refused by the guard")
    return text
