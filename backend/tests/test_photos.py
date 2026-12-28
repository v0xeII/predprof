from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from io import BytesIO
from threading import Event
from uuid import uuid4

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import config
from app.database import SessionLocal, init_db
from app.main import app
from app.models import Recognition, utcnow
from app.services import history, photo_worker, recognition, storage
from app.services.recognition import Result, Scale, parse_digits


def sample(text="00157827", *, second=None):
    frame = np.full((154 if second is None else 308, 620, 3), 255, np.uint8)
    for i, line in enumerate([text, second]):
        if line:
            cv2.putText(frame, line, (25, 122+i*154), cv2.FONT_HERSHEY_SIMPLEX, 3.55,
                        (0, 0, 0), 6, cv2.LINE_AA)
    return cv2.imencode(".png", frame)[1].tobytes()


def upload(client, data=None, meter_id=1):
    return client.post("/api/recognitions", data={"meter_id": meter_id},
                       files={"file": ("sample.png", sample() if data is None else data, "image/png")})


def confirm(draft, value=157.827, **changes):
    return dict(meter_id=1, recognition_id=draft["recognition_id"], request_id=str(uuid4()),
                previous_reading_id=None, final_value=value, reading_date="2026-04-04T12:00:00Z") | changes


def check(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code


@pytest.fixture
def stub(monkeypatch):
    def read(frame, scale):
        return Result(Decimal("157.827"), "00157827", 0.96)
    monkeypatch.setattr(recognition, "recognize", read)


@pytest.mark.parametrize("text, expected", [
    ("00157827", "157.827"), ("157,827", "157.827"), ("157.827", "157.827"),
    ("00000000", "0"), ("0015782", None), ("157,82", None), ("1.2.3", None),
    ("123456.789", None), ("O0157827", None), ("-00157827", None),
])
def test_parse(text, expected):
    value = parse_digits(text, Scale("drum", 5, 3, "000123", 1))
    assert value == (Decimal(expected) if expected is not None else None)


def test_suspicious_results_are_not_accepted(monkeypatch):
    frame = cv2.imdecode(np.frombuffer(sample(), np.uint8), cv2.IMREAD_COLOR)
    scale = Scale("drum", 5, 3, "000123", 1)
    monkeypatch.setattr(recognition, "_line", lambda *_: ("00157827", 0.75))
    low = recognition._verify(None, frame, "00157827", 0.98, scale)
    assert low.value is None and low.error and low.confidence == 0.75
    monkeypatch.setattr(recognition, "_line", lambda *_: ("00157828", 0.99))
    conflict = recognition._verify(None, frame, "00157827", 0.98, scale)
    assert conflict.value is None and conflict.error
    rolling = np.full((96, 512), 255, np.uint8)
    rolling[:40, 10:50] = 0
    rolling[60:, 10:50] = 0
    assert not recognition._check_positions(None, rolling, "00157827")


@pytest.mark.parametrize("number", [None, Decimal("90.305")])
def test_digit_hint_is_only_for_review_and_does_not_change_the_original(client, meter, monkeypatch, number):
    result = Result(number, None if number is None else "00090305", None if number is None else 0.97,
                    recognition.UNCLEAR if number is None else None, digit_hint="0009030?")
    monkeypatch.setattr(recognition, "recognize", lambda *_: result)
    reply = upload(client)
    assert reply.status_code == 201
    draft = reply.json()
    assert draft["ok"] == (number is not None)
    assert draft["digit_hint"] == "0009030?"
    response = client.post("/api/readings", json=confirm(draft, value=90.306))
    assert response.status_code == 201
    saved = response.json()
    assert saved["is_manual_override"] and saved["final_value"] == 90.306
    assert saved["recognized_value"] == (None if number is None else float(number))
    assert "digit_hint" not in saved


def test_real_model_sequence(client, meter):
    # Без подмены модели. Все примеры сгенерированы в памяти.
    for text, value in [("00157827", 157.827), ("157,827", 157.827), ("00000000", 0),
                        ("0015782", None), ("", None)]:
        response = upload(client, sample(text))
        assert response.status_code == 201, response.text
        result = response.json()
        assert result["ok"] == (value is not None), result
        assert result["recognized_value"] == value
        assert bool(result["error"]) == (value is None)
    conflict = upload(client, sample(second="12345678")).json()
    assert conflict["ok"] is False and conflict["recognized_value"] is None
    assert client.get("/api/readings").json() == []


def test_real_model_contrast_rotation_and_obstruction(client, meter):
    frame = cv2.imdecode(np.frombuffer(sample(), np.uint8), cv2.IMREAD_COLOR)
    glare = frame.copy()
    cv2.rectangle(glare, (235, 0), (380, 154), (255, 255, 255), -1)
    tilt = cv2.warpAffine(frame, cv2.getRotationMatrix2D((310, 77), 6, 0.86),
                          (620, 154), borderValue=(255, 255, 255))
    for image, expected in [(tilt, 157.827), (255 - frame, 157.827), (frame // 4, 157.827),
                            (glare, None), (cv2.GaussianBlur(frame, (51, 51), 14), None)]:
        result = upload(client, cv2.imencode(".png", image)[1].tobytes()).json()
        assert result["recognized_value"] == expected, result
        assert result["ok"] == (expected is not None)


def test_serial_number_is_not_a_reading(client, meter):
    client.patch("/api/meters/1", json={"serial_number": "00157827"})
    assert upload(client).json()["recognized_value"] is None


@pytest.mark.parametrize("barcode", [False, True])
def test_unknown_serial_on_housing_is_not_a_reading(client, meter, barcode):
    # Даже если в карточке временный номер, нельзя предлагать номер с корпуса.
    frame = np.full((840, 960, 3), 234, np.uint8)
    dark = (25, 30, 30)
    cv2.circle(frame, (480, 420), 388, dark, 6)
    if barcode:
        for i in range(52):
            x = 225 + 10 * i
            cv2.rectangle(frame, (x, 95), (x + 2 + i % 5, 194), dark, -1)
        cv2.putText(frame, "15823467", (222, 279), 0, 3.2, dark, 6, cv2.LINE_AA)
    else:
        cv2.putText(frame, "15823467", (355, 224), 0, 1.55, dark, 3, cv2.LINE_AA)
    cv2.rectangle(frame, (158, 370), (799, 520), dark, 6)
    cv2.putText(frame, "m3", (700, 600), 0, 1.4, dark, 4)
    response = upload(client, cv2.imencode(".png", frame)[1].tobytes())
    assert response.status_code == 201
    result = response.json()
    assert result["recognized_value"] is None and not result["ok"], result


def test_photo_roundtrip(client, admin, meter, stub):
    response = upload(client)
    assert response.status_code == 201, response.text
    draft = response.json()
    assert draft["raw_digits"] == "00157827" and draft["recognized_value"] == 157.827
    assert draft["expires_at"].endswith("Z") and "image_path" not in draft
    assert client.get("/api/readings").json() == []
    check(admin.post("/api/readings", json=confirm(draft)), 404, "not_found")
    body = confirm(draft, 158.1, manual_comment="Проверено")
    saved = client.post("/api/readings", json=body)
    assert saved.status_code == 201, saved.text
    row = saved.json()
    assert row["is_manual_override"] and row["recognized_value"] == 157.827 and row["final_value"] == 158.1
    assert row["recognition_confidence"] == 0.96 and row["recognition_id"] == draft["recognition_id"]
    assert row["image_url"] == "/api/readings/1/image" and "image_path" not in row
    repeat = client.post("/api/readings", json=body)
    assert repeat.status_code == 200 and repeat.json() == row
    check(client.post("/api/readings", json=confirm(draft)), 409, "recognition_used")
    init_db()
    assert client.get("/api/readings").json() == [row]
    assert client.delete("/api/meters/1").json()["archived"]
    for viewer in (client, admin):
        image = viewer.get(row["image_url"])
        assert image.status_code == 200 and image.headers["cache-control"] == "private, no-store"
        assert image.headers["content-type"] == "image/jpeg"
        assert Image.open(BytesIO(image.content)).size == (620, 154)
    with TestClient(app) as other:
        check(other.get(row["image_url"]), 401, "unauthenticated")
        other.post("/api/auth/register", json={"username": "other", "password": "other123",
                   "email": "other@example.org", "full_name": "Второй пользователь"})
        check(other.get(row["image_url"]), 404, "not_found")


def test_unknown_and_zero(client, meter, monkeypatch):
    monkeypatch.setattr(recognition, "recognize", lambda *_: Result(error="Блик"))
    unreadable = upload(client).json()
    row = client.post("/api/readings", json=confirm(unreadable, 0)).json()
    assert row["recognized_value"] is None and row["is_manual_override"] and row["image_url"]
    monkeypatch.setattr(recognition, "recognize", lambda *_: Result(Decimal(0), "00000000", 0.97))
    zero = upload(client).json()
    row = client.post("/api/readings", json=confirm(zero, 0, previous_reading_id=1)).json()
    assert row["recognized_value"] == 0 and not row["is_manual_override"]


def test_manual_dial(client, meter):
    client.patch("/api/meters/1", json={"display_mode": "multi_dial"})
    draft = upload(client).json()
    assert draft["display_mode"] == "multi_dial" and not draft["ok"] and draft["error"]
    assert client.post("/api/readings", json=confirm(draft)).json()["image_url"]


def test_limits_and_file_validation(client, meter, monkeypatch, stub):
    check(upload(client, b""), 422, "validation_error")
    unreadable = upload(client, b"wrong type")
    check(unreadable, 415, "unsupported_image")
    assert "Не удалось открыть фото" in unreadable.json()["error"]["message"]
    check(upload(client, sample()[:100]), 422, "validation_error")
    with monkeypatch.context() as patch:
        patch.setattr(config, "MAX_UPLOAD_SIZE_BYTES", 30)
        for size in (31, 17000):
            check(upload(client, b"x" * size), 413, "file_too_large")
    with monkeypatch.context() as patch:
        patch.setattr(storage, "MAX_PIXELS", 20)
        check(upload(client), 413, "file_too_large")
    animated = BytesIO()
    Image.new("RGB", (20, 20)).save(animated, "PNG", save_all=True,
                                    append_images=[Image.new("RGB", (20, 20), "white")])
    check(upload(client, animated.getvalue()), 415, "unsupported_image")
    duplicate = client.post("/api/recognitions", data={"meter_id": 1},
                            files=[("file", ("a.jpg", b"a")), ("file", ("b.jpg", b"b"))])
    check(duplicate, 422, "validation_error")
    incomplete = client.post("/api/recognitions", headers={"Content-Type": "multipart/form-data; boundary=chunk"},
                             content=b'--chunk\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n\r\nabc')
    check(incomplete, 422, "validation_error")
    assert upload(client).status_code == 201


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "BMP", "WEBP"])
def test_decode_and_metadata(kind):
    buf = BytesIO()
    meta = Image.Exif()
    meta[274] = 6
    meta[270] = "test metadata"
    Image.new("RGB", (120, 45)).save(buf, kind, exif=meta)
    jpeg, frame = storage.decode(buf.getvalue())
    with Image.open(BytesIO(jpeg)) as image:
        assert image.format == "JPEG" and not image.getexif()
        assert image.size == ((120, 45) if kind == "BMP" else (45, 120))
        assert frame.shape[:2] == image.size[::-1]


def test_scale_changes_and_removal(client, meter, stub):
    draft = upload(client).json()
    key = draft["recognition_id"]
    client.post("/api/meters", json={"serial_number": "000124", "location": "Дом 2", "meter_type": "water"})
    check(client.post("/api/readings", json=confirm(draft, meter_id=2)), 404, "not_found")
    for digits in [4, 5]:
        assert client.patch("/api/meters/1", json={"scale_digits": digits}).status_code == 200
    check(client.post("/api/readings", json=confirm(draft)), 409, "scale_changed")
    assert storage.path_for(key).exists()
    assert client.delete("/api/meters/1").json()["archived"] is False
    assert not storage.path_for(key).exists()


def test_expiry_and_rollback(client, meter, stub, monkeypatch):
    used, expired = upload(client).json(), upload(client).json()
    client.patch("/api/meters/1", json={"location": "Другой адрес"})
    body = confirm(used)
    with monkeypatch.context() as patch:
        patch.setattr(history, "analyze", lambda *_: (_ for _ in ()).throw(RuntimeError("Сбой")))
        with pytest.raises(RuntimeError, match="Сбой"):
            client.post("/api/readings", json=body)
    assert client.post("/api/readings", json=body).status_code == 201
    with SessionLocal.begin() as db:
        for draft in (used, expired):
            db.get(Recognition, draft["recognition_id"]).expires_at = utcnow() - timedelta(hours=1)
    check(client.post("/api/readings", json=confirm(expired)), 410, "recognition_expired")
    assert storage.purge_expired() == 1
    assert storage.path_for(used["recognition_id"]).is_file()
    assert not storage.path_for(expired["recognition_id"]).exists()
    assert client.get("/api/readings/1/image").status_code == 200


def test_ocr_does_not_hold_db_lock(client, meter, monkeypatch):
    started, release = Event(), Event()

    def slow(*args):
        started.set()
        assert release.wait(5)
        return Result(error="Тест")

    monkeypatch.setattr(recognition, "recognize", slow)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(upload, client)
        try:
            assert started.wait(3)
            assert client.get("/api/readings").json() == []
            assert client.patch("/api/meters/1", json={"decimal_digits": 2}).status_code == 200
        finally:
            release.set()
        check(future.result(), 409, "scale_changed")


def test_overload_and_failures(client, meter, monkeypatch):
    def broken(*args):
        raise RuntimeError("internal detail")
    monkeypatch.setattr(recognition, "recognize", broken)
    response = upload(client)
    check(response, 503, "service_unavailable")
    assert "internal detail" not in response.text
    with photo_worker._slots, photo_worker._slots:
        check(upload(client), 503, "service_unavailable")
    assert client.get("/api/readings").json() == []


def test_timeout_leaves_no_draft(client, meter, monkeypatch):
    finished, release = Event(), Event()

    def blocked(*args):
        release.wait(5)
        finished.set()
        return Result(error="Тест")

    monkeypatch.setattr(photo_worker, "TIMEOUT_SECONDS", 0.2)
    monkeypatch.setattr(recognition, "recognize", blocked)
    try:
        check(upload(client), 503, "service_unavailable")
    finally:
        release.set()
    assert finished.wait(2)
    with SessionLocal() as db:
        assert not db.query(Recognition).count()


def test_parallel_confirmation_uses_draft_once(client, meter, stub):
    draft = upload(client).json()
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: client.post("/api/readings", json=confirm(draft)), range(2)))
    assert sorted(response.status_code for response in responses) == [201, 409]
    check(next(r for r in responses if r.status_code == 409), 409, "recognition_used")
    assert len(client.get("/api/readings").json()) == 1
