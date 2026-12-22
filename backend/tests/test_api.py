from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.database import init_db
from app.main import app
from app.services import history


def assert_error(response, status, code):
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == code and error["message"]
    assert isinstance(error["fields"], dict) and isinstance(error["context"], dict)


def payload(meter, value=0, previous=None, date="2026-01-01", **kwargs):
    return dict(request_id=str(uuid4()), meter_id=meter["id"], final_value=value,
                previous_reading_id=previous, recognition_id=None, reading_date=date + "T12:00:00.000Z",
                **kwargs)


def save(client, *args, **kwargs):
    response = client.post("/api/readings", json=payload(*args, **kwargs))
    assert response.status_code == 201, response.text
    return response.json()


def test_start(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    assert "/api/readings" in client.get("/openapi.json").json()["paths"]
    assert_error(client.get("/api/auth/me"), 401, "unauthenticated")
    assert_error(client.get("/api/missing"), 404, "not_found")
    assert_error(client.post("/api/auth/logout", headers={"Origin": "https://example.org"}), 403, "forbidden")
    assert client.post("/api/auth/logout").content == b""


def test_session_and_registration(client, account):
    assert account["role"] == "user" and "password_hash" not in account
    assert account["created_at"].endswith("Z")
    assert client.get("/api/auth/me").json() == account
    data = dict(username="USER1", email="other@example.org", password="random", full_name="Тест Два")
    assert_error(client.post("/api/auth/register", json=data), 409, "duplicate_account")
    data.update(username="other", email="USER1@example.org")
    assert_error(client.post("/api/auth/register", json=data), 409, "duplicate_account")
    for extra in ({"role": "admin"}, {"email": "invalid"}, {"full_name": "  "}):
        assert_error(client.post("/api/auth/register", json=data | extra), 422, "validation_error")
    assert client.post("/api/auth/logout").status_code == 204
    assert client.get("/api/auth/me").status_code == 401
    login = dict(username="User1", password="pass 1")
    assert_error(client.post("/api/auth/login", json=login), 401, "invalid_credentials")
    with TestClient(app, base_url="https://testserver") as secure:
        resp = secure.post("/api/auth/login", json=login | {"password": " pass 1 "})
        assert resp.json() == account
        cookie = resp.headers["set-cookie"].lower()
        assert all(field in cookie for field in ("secure", "httponly", "samesite=lax"))


def test_access(client, account, admin):
    users = "/api/admin/users"
    assert_error(client.get(users), 403, "forbidden")
    assert_error(client.get("/api/admin/reports/summary"), 403, "forbidden")
    for change in ({"role": "user"}, {"is_blocked": True}):
        assert_error(admin.patch(users + "/1", json=change), 409, "last_admin")
    path = users + "/" + str(account["id"])
    assert admin.patch(path, json={"role": "admin"}).status_code == 200
    assert client.get(users).status_code == 200
    assert admin.patch(path, json={"role": "user"}).status_code == 200
    assert_error(client.get(users), 403, "forbidden")
    assert admin.patch(path, json={"is_blocked": True}).status_code == 200
    assert_error(client.get("/api/meters"), 403, "blocked")


def test_catalog(client, meter, admin):
    assert meter["serial_number"] == "000123" and meter["latest_value"] is None
    data = {"serial_number": "00АБ", "location": "Адрес", "meter_type": "electricity"}
    assert client.post("/api/meters", json=data).status_code == 201
    assert_error(client.post("/api/meters", json=data | {"serial_number": "00аб"}), 409, "duplicate_serial")
    for bad in ({"location": "  "}, {"serial_number": 12}, {"decimal_digits": 5}, {"user_id": 1}):
        assert_error(client.post("/api/meters", json=data | bad), 422, "validation_error")
    assert client.patch("/api/meters/1", json={"scale_digits": 9}).json()["scale_digits"] == 9
    assert client.delete("/api/meters/2").json() == {"ok": True, "archived": False}
    assert admin.get("/api/admin/users").json()[1]["meters_count"] == 1
    assert client.get("/api/meters/2").status_code == 404


def test_foreign_objects(client, meter):
    reading = save(client, meter)
    assert reading["id"] == 1
    with TestClient(app) as other:
        assert other.post("/api/auth/register", json=dict(username="other", full_name="Другой",
                          email="other@example.org", password="second")).status_code == 201
        for path in ("meters", "readings", "notifications", "meters?archived=true"):
            assert other.get("/api/" + path).json() == []
        for response in (
            other.get("/api/meters/1"), other.get("/api/meters/1/export?format=csv"),
            other.patch("/api/meters/1", json={"location": "Новое"}), other.delete("/api/meters/1"),
            other.get("/api/meters/1/readings"), other.post("/api/readings", json=payload(meter)),
            other.post("/api/recognitions", data={"meter_id": 1}, files={"file": ("file.png", b"test")}),
            other.post("/api/readings/1/billing"),
        ):
            assert_error(response, 404, "not_found")


def test_manual_history(client, meter, admin):
    first = save(client, meter)
    assert first["final_value"] == 0 and first["recognized_value"] is None and first["is_manual_override"]
    assert first["image_url"] is None and first["consumption_delta"] is None
    second = save(admin, meter, 0.001, first["id"])
    assert second["user_id"] == 1 and second["consumption_delta"] == 0.001
    init_db()
    latest = client.get("/api/meters/1").json()
    assert latest["latest_reading_id"] == second["id"] and latest["latest_value"] == 0.001
    assert_error(client.patch("/api/meters/1", json={"meter_type": "electricity"}), 409, "meter_locked")
    assert client.patch("/api/meters/1", json={"location": "Новый адрес", "scale_digits": 5}).status_code == 200
    assert client.delete("/api/meters/1").json()["archived"]
    assert client.get("/api/meters").json() == client.get("/api/readings").json() == []
    assert client.get("/api/meters?archived=true").json()[0]["archived_at"]
    assert [r["id"] for r in client.get("/api/meters/1/readings").json()] == [2, 1]
    assert admin.get("/api/admin/reports/summary").json()["total_readings"] == 2
    assert_error(client.post("/api/readings", json=payload(meter)), 409, "meter_locked")
    assert_error(client.post("/api/recognitions", data={"meter_id": 1},
                             files={"file": ("file.png", b"test")}), 409, "meter_locked")


def test_input_validation(client, meter):
    for changes in ({"final_value": v} for v in [-1, 100000, 1.2345, True, "1"]):
        assert_error(client.post("/api/readings", json=payload(meter) | changes), 422, "validation_error")
    for changes in ({"reading_date": "2026-01-01"}, {"recognized_value": 7}, {"image_path": "secret"}):
        assert_error(client.post("/api/readings", json=payload(meter) | changes), 422, "validation_error")
    assert_error(client.post("/api/recognitions", data={"meter_id": 1}), 422, "validation_error")
    assert_error(client.post("/api/readings", json=payload(meter) | {"recognition_id": str(uuid4())}),
                 404, "not_found")
    assert client.get("/api/readings").json() == []


def test_concurrent_writes_and_retry(client, meter):
    data = [payload(meter, 13.123), payload(meter, 20)]
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda body: client.post("/api/readings", json=body), data))
    statuses = [r.status_code for r in results]
    assert sorted(statuses) == [201, 409]
    assert_error(results[statuses.index(409)], 409, "stale_previous")
    winner = data[statuses.index(201)]
    replay = client.post("/api/readings", json=winner)
    assert replay.status_code == 200 and replay.json() == results[statuses.index(201)].json()
    assert_error(client.post("/api/readings", json=winner | {"final_value": 12}), 409, "request_conflict")
    assert len(client.get("/api/readings").json()) == 1


def test_rollback(client, meter, monkeypatch):
    def fail(*args):
        raise RuntimeError("Отказ анализатора")
    monkeypatch.setattr(history, "analyze", fail)
    with pytest.raises(RuntimeError, match="Отказ"):
        client.post("/api/readings", json=payload(meter))
    assert client.get("/api/readings").json() == []


def test_reset(client, meter):
    save(client, meter, 110)
    assert_error(client.post("/api/readings", json=payload(meter, 120, 1, "2025-12-31")), 409, "date_before_latest")
    for change in ({}, {"allow_decrease": True}, {"manual_comment": "Сброс"}):
        assert_error(client.post("/api/readings", json=payload(meter, 8, 1, **change)),
                     409, "decrease_confirmation_required")
    reset = save(client, meter, 8, 1, "2026-01-31", allow_decrease=True, manual_comment="Сброс")
    assert reset["consumption_delta"] is None and reset["anomalies"][0]["anomaly_type"] == "decreasing_value"
    assert save(client, meter, 12, 2, "2026-03-02")["consumption_delta"] == 4


def test_recompute(client, admin, meter):
    save(client, meter, 100)
    save(client, meter, 110, 1, "2026-01-31")
    row = save(client, meter, 126, 2, "2026-03-08")
    assert len(row["anomalies"]) == 2
    current = client.get("/api/meters").json()[0]
    assert current["readings_count"] == 3 and current["anomalies_count"] == 2
    assert admin.get("/api/admin/reports/summary").json()["total_anomalies"] == 2
    notices = client.get("/api/notifications").json()
    assert len(notices) == 2 and notices[0]["meter_id"] == 1
    path = f"/api/notifications/{notices[0]['id']}/read"
    assert_error(admin.post(path), 404, "not_found")
    assert client.post(path).json()["is_read"]
    assert client.post("/api/notifications/read-all").json()["ok"]
    params = dict(max_growth_percent=60, min_interval_days=20, max_interval_days=35)
    url = "/api/admin/settings/anomalies"
    assert_error(client.put(url, json=params), 403, "forbidden")
    assert_error(admin.put(url, json=params | {"min_interval_days": 35}), 422, "validation_error")
    assert admin.put(url, json=params).status_code == 200
    marks = client.get("/api/readings").json()[0]["anomalies"]
    assert len(marks) == 1 and marks[0]["details"]["interval_days"] == 36
    assert all(n["is_read"] for n in client.get("/api/notifications").json())


def test_archived_downloads(client, admin, meter):
    save(client, meter, 0)
    assert client.delete("/api/meters/1").json()["archived"]
    path = "/api/admin/reports/summary/export?format=xlsx"
    assert_error(client.get(path), 403, "forbidden")
    response = admin.get(path)
    assert response.status_code == 200 and 'filename="summary.xlsx"' in response.headers["content-disposition"]
    book = load_workbook(BytesIO(response.content))
    assert book.active["B2"].value == "000123" and book.active["H2"].value == 0
    book.close()
    response = client.get("/api/meters/1/export?format=csv")
    assert response.headers["content-type"].startswith("text/csv")
    assert "000123" in response.content.decode("utf-8-sig")
    assert_error(client.get("/api/meters/1/export?format=pdf"), 422, "validation_error")


def test_scale_precision(client, meter):
    response = client.patch("/api/meters/1", json={"scale_digits": 10, "decimal_digits": 4})
    assert response.status_code == 200
    save(client, meter, 9999999999.9998)
    save(client, meter, 9999999999.9999, 1)
    latest = client.get("/api/readings").json()[0]
    assert latest["final_value"] == 9999999999.9999 and latest["consumption_delta"] == 0.0001
