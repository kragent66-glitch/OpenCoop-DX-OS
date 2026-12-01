# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
"""Test-only stand-in for the Anthropic Messages and OpenAI Chat Completions APIs (standard library only).

It answers both request shapes and records every request, so the agentic smoke can check what left the server. For each
rejected entry in the user message it returns a reason naming the parcel, which is what journal-review accepts. Use it
with fake keys only: the recorded headers are kept in memory for the smoke to read.
"""
import json
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ANTHROPIC_PATH = "/v1/messages"
OPENAI_PATH = "/v1/chat/completions"
USAGE_IN = 123
USAGE_OUT = 45
MAX_RECORDED_CALLS = 200
BULLETIN_KEY = "bulletin_vi"
INTENT_KEYS = ('"type"', '"name"', '"args"')  # the A7 intent prompt asks for these keys (contract C7)
INTENT_WEATHER = {"type": "tool", "name": "weather", "args": {}}
CARE_MARKER = "customer_message"  # the A13 prompt names this field of its user message (platform/agent/dxos_agent/agents/customer_care.py)
CARE_BAD_WORD = "smokebad"  # a customer sentence containing it gets a reply with a digit, which the web's guard refuses
BULLETIN_TEXT = "Giá chè trên thị trường tuần này đi ngang, nhu cầu ổn định. Bà con tiếp tục theo dõi thị trường trước khi bán."

_lock = threading.Lock()
_calls: list[dict] = []


def _user_payload(messages):
    """The JSON object the agent puts in its last user message."""
    for msg in reversed(messages):
        if msg.get("role") == "user" and isinstance(msg.get("content"), str):
            try:
                payload = json.loads(msg["content"])
            except json.JSONDecodeError:
                return {}
            return payload if isinstance(payload, dict) else {}
    return {}


def _reply_text(messages):
    reasons = {}
    for item in _user_payload(messages).get("rejected") or []:
        reasons[str(item.get("entry_id", ""))] = f"Nhật ký thửa {item.get('parcel_code', '')} cần kiểm tra lại trước khi duyệt."
    return json.dumps({"reject_reasons": reasons}, ensure_ascii=False)


def _system_text(body):
    """The system prompt as plain text, for both API shapes."""
    system = body.get("system")
    parts = []
    if isinstance(system, str):
        parts.append(system)
    elif isinstance(system, list):
        parts += [b.get("text", "") for b in system if isinstance(b, dict)]
    parts += [m.get("content") for m in body.get("messages") or [] if m.get("role") == "system" and isinstance(m.get("content"), str)]
    return "\n".join(p for p in parts if isinstance(p, str))


def _sentence(messages):
    """The user's sentence: payload.sentence.text (the A7 shape), else payload.text, else the plain user text."""
    for msg in reversed(messages):
        if msg.get("role") == "user" and isinstance(msg.get("content"), str):
            try:
                payload = json.loads(msg["content"])
            except json.JSONDecodeError:
                return msg["content"]
            if not isinstance(payload, dict):
                return msg["content"]
            sentence = payload.get("sentence")
            if isinstance(sentence, dict) and isinstance(sentence.get("text"), str):
                return sentence["text"]
            text = payload.get("text")
            return text if isinstance(text, str) else ""
    return ""


def _plugin_feeding_intent(messages):
    """A feeding sentence ("cho ăn ao A1 12 kg") picks the first plugin action the web listed, with the pond and the amount."""
    plugin = next((a for a in _user_payload(messages).get("actions") or [] if str(a.get("name", "")).startswith("app.")), None)
    sentence = _sentence(messages)
    # The demo sentence "ao A1 cho ăn 12 kg thức ăn số 2" also names the feed; the older "cho ăn ao A1 12 kg" has pond and amount only.
    demo = re.search(r"ao\s+(\w+)\s+cho ăn\s+(\d+)\s*kg\s+(\S.*)", sentence, re.IGNORECASE)
    if plugin is not None and demo is not None:
        args = {"pond_code": demo.group(1), "feed_type": demo.group(3).strip(), "amount_kg": int(demo.group(2))}
        return {"type": "action", "name": plugin["name"], "args": args}
    found = re.search(r"ao\s+(\w+)\s+(\d+)", sentence, re.IGNORECASE)
    if plugin is None or found is None:
        return None
    return {"type": "action", "name": plugin["name"], "args": {"pond_code": found.group(1), "amount_kg": int(found.group(2))}}


def _intent_text(messages):
    feeding = _plugin_feeding_intent(messages) if "cho ăn" in _sentence(messages).lower() else None
    if feeding:
        return json.dumps(feeding, ensure_ascii=False)
    # A sentence containing "mai" is a weather question; anything else is not understood.
    if "mai" in _sentence(messages).lower():
        return json.dumps(INTENT_WEATHER, ensure_ascii=False)
    return json.dumps({"type": "unknown"})


def _care_text(messages):
    """The A13 answer (schema of spec 2.2): placeholders only, as the web renders them. A product in the grounding is named with its
    price, else the cooperative's page; the bad word gives a reply with a digit."""
    payload = _user_payload(messages)
    text = (payload.get("customer_message") or {}).get("text", "")
    products = (payload.get("grounding") or {}).get("products") or []
    if CARE_BAD_WORD in text:
        part, intent = "Dạ giá 50000 đồng ạ.", "price"
    elif products:
        code = products[0]["code"]
        part, intent = f"Dạ, {{product:{code}}} giá {{price:{code}}} ạ.", "price"
    else:
        part, intent = "Dạ, anh chị xem thêm thông tin của HTX tại {htx_page} ạ.", "other"
    return json.dumps({"reply_parts": [part], "intent": intent, "needs_human": False, "quick_replies": []}, ensure_ascii=False)


def _answer_text(body):
    # The bulletin agent (A5) asks for the bulletin_vi key in its system message; every other request keeps the review answer.
    system = _system_text(body)
    if BULLETIN_KEY in system:
        return json.dumps({BULLETIN_KEY: BULLETIN_TEXT}, ensure_ascii=False)
    if CARE_MARKER in system:
        return _care_text(body.get("messages") or [])
    if all(key in system for key in INTENT_KEYS):
        return _intent_text(body.get("messages") or [])
    return _reply_text(body.get("messages") or [])


def _anthropic_answer(body):
    text = _answer_text(body)
    return {
        "id": "msg_stub",
        "type": "message",
        "role": "assistant",
        "model": body.get("model", ""),
        # Like current Claude models: a (hidden) thinking block comes before the answer.
        "content": [{"type": "thinking", "thinking": "", "signature": "stub"}, {"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": USAGE_IN, "output_tokens": USAGE_OUT},
    }


def _openai_answer(body):
    text = _answer_text(body)
    return {
        "id": "chatcmpl-stub",
        "object": "chat.completion",
        "model": body.get("model", ""),
        "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": USAGE_IN, "completion_tokens": USAGE_OUT},
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "dxos-llm-stub"

    def log_message(self, fmt, *args):
        return

    def _send(self, status, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/healthz":
            self._send(200, {"ok": True})
        elif self.path == "/control/calls":
            with _lock:
                self._send(200, {"calls": list(_calls)})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/control/reset":
            with _lock:
                _calls.clear()
            self._send(200, {"ok": True})
            return
        if self.path not in (ANTHROPIC_PATH, OPENAI_PATH):
            self._send(404, {"error": "not found"})
            return
        try:
            body = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            self._send(400, {"error": "invalid json"})
            return
        if not isinstance(body, dict):
            self._send(400, {"error": "body must be an object"})
            return
        record = {
            "path": self.path,
            "x-api-key": self.headers.get("x-api-key"),
            "anthropic-version": self.headers.get("anthropic-version"),
            "authorization": self.headers.get("Authorization"),
            "body": body,
        }
        with _lock:
            _calls.append(record)
            del _calls[:-MAX_RECORDED_CALLS]
        answer = _anthropic_answer(body) if self.path == ANTHROPIC_PATH else _openai_answer(body)
        self._send(200, answer)


def make_server(port, host="0.0.0.0"):
    return ThreadingHTTPServer((host, port), Handler)


if __name__ == "__main__":
    make_server(int(os.environ.get("DXOS_LLM_STUB_PORT", "8082"))).serve_forever()
