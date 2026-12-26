import json
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from uuid import uuid4

import pytest

from app import config
from app.services import billing


@pytest.fixture
def reading(client, meter):
    response = client.post("/api/readings", json=dict(
        request_id=str(uuid4()), meter_id=meter["id"], reading_date="2026-03-03T12:00:00Z",
        previous_reading_id=None, final_value=0, recognition_id=None, manual_comment="Не отправлять",
    ))
    assert response.status_code == 201
    return response.json()


BILL = "/api/readings/1/billing"
EXTERNAL = BILL + "?mode=external"
LOGS = "/api/admin/billing-logs"


def test_local_check_is_separate(client, admin, reading, monkeypatch):
    monkeypatch.setattr(billing, "deliver", lambda *args: pytest.fail("Локальная проверка обратилась к сети"))
    assert reading["billing_mode"] == "mock"
    assert client.post(EXTERNAL).status_code == 409
    ack = client.post(BILL).json()
    assert ack["status"] == "tested" and ack["mode"] == "mock" and ack["status_code"] is None
    assert client.post(BILL).json() == ack
    assert client.get(LOGS).status_code == 403
    assert admin.get(LOGS).json() == [ack]
    summary = admin.get("/api/admin/reports/summary").json()
    assert summary["billing_sent"] == 0
    assert summary["rows"][0]["unit"] == "м³" and summary["rows"][0]["decimal_digits"] == 3
    assert client.delete("/api/meters/1").json()["archived"]
    assert client.post(BILL).status_code == 409


def test_local_receiver_and_retries(client, admin, reading, monkeypatch):
    requests = []

    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.headers, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(503 if len(requests) == 1 else 201)
            self.end_headers()
            self.wfile.write(b"sensitive text")

        def log_message(self, *args):
            pass

    assert client.post(BILL).status_code == 200
    with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        monkeypatch.setattr(config, "BILLING_WEBHOOK_URL", f"http://127.0.0.1:{server.server_port}/private")
        monkeypatch.setattr(config, "BILLING_API_KEY", "test-only")
        try:
            assert client.get("/api/readings").json()[0]["billing_mode"] == "external"
            assert client.post(BILL).status_code == 409
            failure = client.post(EXTERNAL)
            assert failure.status_code == 502 and failure.json()["error"]["code"] == "billing_failed"
            assert client.get("/api/readings").json()[0]["billing_status"] == "error"
            ack = client.post(EXTERNAL).json()
            assert ack["status"] == "sent" and ack["mode"] == "external" and ack["status_code"] == 201
            assert admin.post(EXTERNAL).json() == ack
        finally:
            server.shutdown()
    assert len(requests) == 2
    (headers, body), (retry, again) = requests
    assert headers["Idempotency-Key"] == retry["Idempotency-Key"] and body == again
    assert headers["Authorization"] == "Bearer test-only"
    assert body == dict(reading_id=1, meter_serial="000123", meter_type="water", unit="м³", value="0.000",
                        reading_date="2026-03-03T12:00:00+00:00", consumption_delta=None, is_manual_override=True)
    logs = admin.get(LOGS)
    assert [r["status"] for r in logs.json()] == ["sent", "error", "tested"]
    assert all(secret not in logs.text for secret in ("sensitive", "private", "test-only"))
    assert admin.get("/api/admin/reports/summary").json()["billing_sent"] == 1


def test_parallel_and_timeout(client, admin, reading, monkeypatch):
    started, release = Event(), Event()

    def hold(*args):
        started.set()
        assert release.wait(10)
        return None

    monkeypatch.setattr(config, "BILLING_WEBHOOK_URL", "https://example.invalid/")
    monkeypatch.setattr(billing, "deliver", hold)
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(client.post, EXTERNAL)
        try:
            assert started.wait(5)
            response = admin.post(EXTERNAL)
            assert response.status_code == 409 and response.json()["error"]["code"] == "billing_busy"
            assert admin.post("/api/notifications/read-all").status_code == 200
        finally:
            release.set()
        assert first.result().status_code == 502
    log, = admin.get(LOGS).json()
    assert log["status"] == "error" and log["status_code"] is None


@pytest.mark.parametrize("url", ["http://example.invalid/", "https://name:pass@example.invalid/", "broken"])
def test_reject_invalid_url(url, client, reading, monkeypatch):
    monkeypatch.setattr(config, "BILLING_WEBHOOK_URL", url)
    monkeypatch.setattr(billing, "deliver", lambda *args: pytest.fail("Неверный URL"))
    assert client.post(EXTERNAL).status_code == 503
    assert client.get("/api/readings").json()[0]["billing_status"] == "pending"
