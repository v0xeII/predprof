import math
from decimal import Decimal
from uuid import uuid4

import cv2
import numpy as np
import pytest

from app.services.recognition import Scale, recognize
from samples import dials, encode, examples, label, tilted


def compact_dials(values, *, hand=True, second_hand=False, label_radius=.705, shadow=False):
    """Соприкасающиеся ободки, чёрные стрелки и широкие втулки под боковым светом."""
    radii = [105, 112, 107, 114, 109]
    signs = [1, -1, 1, 1, -1]
    image = np.full((310, 1160, 3), 235, np.uint8)
    ink = (32, 32, 32)
    x = 145
    for i, (value, r, sign) in enumerate(zip(values, radii, signs, strict=True)):
        if i:
            x += radii[i-1] + r - 3
        center = (x, 150)

        def point(mark, radius, across=0):
            angle = sign * mark * math.pi / 5
            return (round(x + radius * math.sin(angle) + across * math.cos(angle)),
                    round(150 - radius * math.cos(angle) + across * math.sin(angle)))

        cv2.circle(image, center, r, ink, 3, cv2.LINE_AA)
        for digit in range(10):
            cv2.line(image, point(digit, r * .92), point(digit, r), ink, 2, cv2.LINE_AA)
            label(image, str(digit), point(digit, r * label_radius), 1.4, ink)
        if hand:
            width, length = (26, .92) if shadow else (16, .82)

            def triangle(offset):
                return np.int32([point(value, 0, offset-width), point(value, 0, offset+width),
                                 point(value, r * length, offset)])

            if shadow:
                cv2.fillConvexPoly(image, triangle(14), (135, 135, 135), cv2.LINE_AA)
            pointer = triangle(0)
            cv2.fillConvexPoly(image, pointer, ink, cv2.LINE_AA)
        if second_hand and i == 2:
            color = (110, 110, 110) if shadow else ink
            cv2.line(image, center, point(value + 4, r * .65), color, 8, cv2.LINE_AA)
        cv2.circle(image, center, 36, ink, -1, cv2.LINE_AA)
        cv2.circle(image, center, 5, (160, 160, 160), -1, cv2.LINE_AA)
    light = np.linspace(.52, 1, image.shape[1])
    return (image * light[None, :, None]).astype(np.uint8)


@pytest.mark.parametrize("values, expected", [
    ((2.35, 4.68, 6.45, 3.56, 5.46), "24635"),
    ((7.43, 5.54, 2.45, 8.44, 1.65), "75281"),
])
def test_touching_dials_with_black_pointers(values, expected):
    frame = compact_dials(values)
    scale = Scale("multi_dial", 4, 1, "0012", 1)
    small = cv2.resize(frame, None, fx=.26, fy=.26, interpolation=cv2.INTER_AREA)
    for variant in (frame, tilted(frame, -5), small):
        jpeg = cv2.imdecode(np.frombuffer(encode(variant), np.uint8), cv2.IMREAD_COLOR)
        result = recognize(jpeg, scale)
        assert result.raw_digits == expected, result
        assert result.value == Decimal(expected).scaleb(-1)


@pytest.mark.parametrize("last, count, options", [
    (5.00, 5, {}), (5.04, 5, {}), (5.46, 4, {}),
    (5.04, 5, {"label_radius": .8}),
    (5.04, 5, {"shadow": True}), (5.46, 5, {"shadow": True, "second_hand": True}),
    (5.46, 5, {"hand": False}), (5.46, 5, {"second_hand": True}),
])
def test_compact_dials_no_guess(last, count, options):
    frame = compact_dials((2.35, 4.68, 6.45, 3.56, last), **options)
    result = recognize(frame, Scale("multi_dial", count, 0, "0012", 1))
    assert result.error and result.value is None


def test_labels_touching_ticks_on_rim():
    frame = compact_dials((3.42, 4.65, 6.43, 2.45, 1.65), label_radius=.8)
    scale = Scale("multi_dial", 5, 0, "0012", 1)
    small = cv2.resize(frame, None, fx=.4, fy=.4, interpolation=cv2.INTER_AREA)
    for variant in (frame, tilted(frame, -4), small):
        jpeg = cv2.imdecode(np.frombuffer(encode(variant), np.uint8), cv2.IMREAD_COLOR)
        assert recognize(jpeg, scale).raw_digits == "34621"
    # Засечка на ободке сама по себе не подтверждает наличие нуля.
    cv2.rectangle(frame, (125, 49), (165, 86), (129, 129, 129), -1)
    assert recognize(frame, scale).value is None


def test_small_photo_with_a_closed_rim():
    # При съёмке с телефона тонкие засечки иногда сливаются в кольцо
    # вокруг всех подписей. Порядок цифр по-прежнему виден.
    scale = Scale("multi_dial", 4, 0, "0012", 1)

    def captured(frame):
        small = cv2.resize(tilted(frame), (320, 112), interpolation=cv2.INTER_AREA)
        jpeg = cv2.imdecode(np.frombuffer(encode(small), np.uint8), cv2.IMREAD_COLOR)
        return recognize(jpeg, scale)

    assert captured(dials()).raw_digits == "1346"
    assert captured(dials(labels=False)).value is None
    assert captured(dials((1.34, 3.46, 4.65, 6.0))).value is None


def test_wide_hands_and_cast_shadows():
    frame = compact_dials((3.42, 4.65, 6.43, 2.45, 1.65), shadow=True)
    scale = Scale("multi_dial", 5, 0, "0012", 1)
    for variant in (frame, tilted(frame, -4)):
        jpeg = cv2.imdecode(np.frombuffer(encode(variant), np.uint8), cv2.IMREAD_COLOR)
        assert recognize(jpeg, scale).raw_digits == "34621"


def test_multiple_rows_and_obscured_zero_need_review():
    frame = compact_dials((2.35, 4.68, 6.45, 3.56, 5.46))
    scale = Scale("multi_dial", 5, 0, "0012", 1)
    assert recognize(np.vstack([frame, frame]), scale).value is None
    cv2.rectangle(frame, (125, 55), (165, 98), (129, 129, 129), -1)
    assert recognize(frame, scale).value is None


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
