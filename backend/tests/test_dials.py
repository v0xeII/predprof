from decimal import Decimal
from uuid import uuid4

import cv2
import numpy as np
import pytest

from app.services.recognition import Scale, recognize
from samples import dials, encode, examples, tilted


@pytest.mark.parametrize("values, directions, font, expected", [
    ((.35, 3.42, 4.65, 6.43), (-1, 1, -1, 1), cv2.FONT_HERSHEY_SIMPLEX, "0346"),
    ((9.87, 8.76, 7.57, 5.38), (1, 1, 1, 1), cv2.FONT_HERSHEY_DUPLEX, "9875"),
    ((2.46, 4.68, 6.32), (1, -1, 1), cv2.FONT_HERSHEY_SIMPLEX, "246"),
])
def test_direction_per_dial(values, directions, font, expected):
    frame = dials(values, directions=directions, font=font)
    scale = Scale("multi_dial", len(values)-1, 1, "0012", 1)
    for variant in (frame, tilted(frame, -6), frame//2):
        result = recognize(variant, scale)
        assert result.raw_digits == expected, result
        assert result.value == Decimal(expected).scaleb(-1)
        assert 0 < result.confidence <= 1


@pytest.mark.parametrize("options", [
    {"hand": False}, {"labels": False}, {"values": (1.3, 3.7, 7.8)},
    {"values": (1.3, 3.7, 7.99, 9.5)}, {"values": (1.3, 3.7, 7.4, .01)},
])
def test_no_guess(options):
    result = recognize(dials(**options), Scale("multi_dial", 4, 0, "0012", 1))
    assert result.error and result.value is None


def test_dials_http_roundtrip(client, meter):
    response = client.patch("/api/meters/1", json={
        "display_mode": "multi_dial", "meter_type": "electricity", "scale_digits": 4, "decimal_digits": 0,
    })
    assert response.status_code == 200
    draft = client.post("/api/recognitions", data={"meter_id": 1},
                        files={"file": ("dials.jpg", encode(tilted(dials())), "image/jpeg")}).json()
    assert draft["ok"] and draft["raw_digits"] == "1346", draft
    saved = client.post("/api/readings", json={
        "request_id": str(uuid4()), "meter_id": 1, "previous_reading_id": None,
        "reading_date": "2026-03-03T12:00:00Z", "final_value": 1346, "recognition_id": draft["recognition_id"],
    })
    assert saved.status_code == 201
    assert saved.json()["recognized_value"] == 1346 and not saved.json()["is_manual_override"]


def test_sample_images_end_to_end():
    expected = {"water-100": "100", "water-110": "110", "water-125": "125", "water-two-colors": "157.827",
                "power-dials-1346": "1346", "dial-boundary": None, "glare": None}
    for name, image in examples():
        scale = (Scale("multi_dial", 4, 0, "0240-12", 1) if "dial" in name else
                 Scale("drum", 5, 3, "0240-12", 1))
        frame = cv2.imdecode(np.frombuffer(encode(image), np.uint8), cv2.IMREAD_COLOR)
        result = recognize(frame, scale)
        value = expected.pop(name)
        assert result.value == (Decimal(value) if value else None), (name, result)
    assert not expected
