"""Локальный приёмник для демонстрации HTTP-интеграции с синтетическими замерами."""
import hashlib
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from decimal import Decimal, InvalidOperation


class Receiver(BaseHTTPRequestHandler):
    def answer(self, code, message):
        data = json.dumps(message, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/readings":
            return self.answer(404, {"error": "Неизвестный адрес"})
        key = self.headers.get("Idempotency-Key", "")
        if not key or len(key) > 160 or self.headers.get_content_type() != "application/json":
            return self.answer(400, {"error": "Нужны Idempotency-Key и JSON"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                return self.answer(413, {"error": "Проверьте размер запроса"})
            raw = self.rfile.read(size)
            event = json.loads(raw)
            serial = event["meter_serial"]
            date = event["reading_date"]
            value = Decimal(event["value"])
            unit = event["unit"]
            if (not value.is_finite() or value < 0 or value >= 10**10
                    or not isinstance(serial, str) or not serial.strip() or len(serial) > 80
                    or not isinstance(date, str) or unit not in ("м³", "кВт·ч")):
                raise ValueError
        except (ValueError, KeyError, TypeError, InvalidOperation):
            return self.answer(422, {"error": "Проверьте поля показания"})

        digest = hashlib.sha256(raw).digest()
        if key in self.server.receipts:
            if self.server.receipts[key] != digest:
                return self.answer(409, {"error": "Ключ использован для другого запроса"})
            return self.answer(200, {"accepted": True, "duplicate": True})
        self.server.receipts[key] = digest
        print(f"Принято № {serial!r} · {date[:10]!r} · {value} {unit}", flush=True)
        self.answer(201, {"accepted": True, "duplicate": False})


def receiver(port=8765):
    server = HTTPServer(("127.0.0.1", port), Receiver)
    server.receipts = {}
    return server


if __name__ == "__main__":
    with receiver() as listener:
        print("Приёмник запущен на http://127.0.0.1:8765/readings. Только учебные данные.", flush=True)
        try:
            listener.serve_forever()
        except KeyboardInterrupt:
            print("Принято уникальных записей", len(listener.receipts))
