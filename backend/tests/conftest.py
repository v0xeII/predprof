import os
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from fastapi.testclient import TestClient

_TEMP = TemporaryDirectory()
ROOT = Path(_TEMP.name)
os.environ.update(
    DATA_DIR=str(ROOT), UPLOAD_DIR=str(ROOT / "uploads"),
    DATABASE_URL=f"sqlite:///{ROOT.as_posix()}/tests.db",
    FRONTEND_DIST_DIR=str(ROOT / "dist"), ADMIN_USERNAME="admin", ADMIN_PASSWORD="test-admin-only",
    ADMIN_EMAIL="admin@example.org", SECRET_KEY="temporary-test-key",
    SMTP_HOST="", BILLING_WEBHOOK_URL="", BILLING_API_KEY="", DEFAULT_MAX_GROWTH_PERCENT="50",
    DEFAULT_MIN_INTERVAL_DAYS="20", DEFAULT_MAX_INTERVAL_DAYS="35",
)

from app.database import Base, engine


def pytest_sessionfinish(session, exitstatus):
    engine.dispose()
    _TEMP.cleanup()


@pytest.fixture
def client():
    from app.main import app

    assert Path(engine.url.database).resolve() == (ROOT / "tests.db").resolve()
    with engine.begin() as conn:
        Base.metadata.drop_all(conn)
        conn.exec_driver_sql("PRAGMA user_version=0")
    with TestClient(app) as session:
        yield session


@pytest.fixture
def admin(client):
    from app.main import app

    with TestClient(app) as session:
        resp = session.post("/api/auth/login", json={"username": "admin", "password": "test-admin-only"})
        assert resp.status_code == 200
        yield session


@pytest.fixture
def account(client):
    resp = client.post("/api/auth/register", json={
        "username": " User1 ", "password": " pass 1 ", "email": "User1@example.org", "full_name": "Тест Один",
    })
    assert resp.status_code == 201, resp.text
    return resp.json()


@pytest.fixture
def meter(client, account):
    resp = client.post("/api/meters", json={"serial_number": " 000123 ", "location": "Дом 1",
                                           "meter_type": "water"})
    assert resp.status_code == 201, resp.text
    return resp.json()
