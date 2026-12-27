"""Проверки барабанов на рисунках. Оба файла ONNX поставляются вместе с приложением."""

import hashlib
from decimal import Decimal
from pathlib import Path

import cv2
import numpy as np
import pytest
from app.services import recognition, wheels
from app.services.recognition import Result, Scale, recognize

SCALE = Scale("drum", 5, 3, "0240-12", 1)


def counter(text="00013486", reverse=True, gap=4):
    image = np.full((300, 400, 3), (204, 207, 220), dtype=np.uint8)
    cv2.circle(image, (200, 150), 145, (25, 30, 40), 4)
    cv2.putText(image, "WATER", (130, 66), 0, 1, (30, 30, 30), 2)
    cv2.putText(image, "m3", (181, 209), 0, 1, (20, 20, 20), 2)
    for k, digit in enumerate(text):
        left = round(200 - len(text) * 14) + k * 28
        ink = (30, 34, 30) if k < len(text) - 3 else (36, 34, 188)
        paper = (236, 234, 237)
        if reverse:
            ink, paper = paper, ink
        cell = image[91:127, left : left + 28 - gap]
        cell[:] = paper
        glyph = np.empty((48, 36, 3), np.uint8)
        glyph[:] = paper
        cv2.putText(glyph, digit, (2, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.6, ink, 3, cv2.LINE_AA)
        cell[4:32, 4:19] = cv2.resize(glyph, (15, 28), interpolation=cv2.INTER_AREA)
    return image


def test_packaged_onnx_files():
    weights = Path(wheels.__file__).resolve().parents[1] / "weights"
    for filename, digest in {
        "row.onnx": "883e43b610117f8f98fec18d5e3f6bd413712c6fdbddb1d153b63920f055ae01",
        "wheels-v3.onnx": "2f992ef69f80b2bc14d268ad24ffc57ab12628af35c09361ce21b76060cfc663",
    }.items():
        assert hashlib.sha256((weights / filename).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("turns", range(4))
def test_locates_both_parts_without_orientation_metadata(turns):
    image = np.rot90(counter(), turns).copy()
    answer = recognize(image, SCALE)
    assert answer.value == Decimal("13.486") and answer.raw_digits == "00013486"
    assert answer.error is None and 0 < answer.confidence <= 1


@pytest.mark.parametrize(
    "text,turns",
    [
        ("007865432", 0),
        ("007865432", 1),
        ("007865432", 2),
        ("007865432", 3),
        ("1234567", 0),
        ("0000 123", 0),
        (" 0938017", 2),
    ],
)
def test_cannot_discard_extra_wheel_or_invent_missing_digits(text, turns):
    image = np.rot90(counter(text), turns).copy()
    assert wheels.read_wheels(image, 5, 3) is None
    assert recognize(image, SCALE).value is None


def test_rejects_two_displays_and_a_different_decimal_position():
    first = counter()
    second = counter("09380172")
    assert wheels.read_wheels(np.vstack([first, second]), 5, 3) is None
    assert wheels.read_wheels(first, 6, 2) is None
    assert wheels.read_wheels(first, 8, 0) is None
    assert wheels.read_wheels(second, 5, 3)[0] == "09380172"


def test_small_light_drum_under_a_warm_lamp():
    # Освещение придаёт красноватый оттенок и целым разрядам.
    matrix = cv2.getRotationMatrix2D((200, 150), 0, 0.4)
    scene = cv2.warpAffine(counter(reverse=False), matrix, (400, 300), borderValue=(154, 145, 148))
    scene = np.clip(scene * (0.48, 0.53, 1.02), 0, 255).astype(np.uint8)
    result = recognize(scene, SCALE)
    assert result.raw_digits == "00013486" and result.value == Decimal("13.486")


def test_faint_drum_behind_hazy_glass():
    matrix = cv2.getRotationMatrix2D((200, 150), 0, 0.5)
    scene = cv2.warpAffine(counter(reverse=False), matrix, (400, 300), borderValue=(190, 190, 190))
    hazy = ((scene.astype(float) - 96) * 0.18 + 151).astype(np.uint8)
    result = recognize(hazy, SCALE)
    assert result.raw_digits == "00013486" and result.value == Decimal("13.486")


def test_tiny_digits_need_a_closer_image():
    matrix = cv2.getRotationMatrix2D((200, 150), -12, 0.34)
    scene = cv2.warpAffine(counter(reverse=False), matrix, (400, 300), borderValue=(154, 145, 148))
    assert wheels.read_wheels(scene, 5, 3) is None


def test_readings_from_different_scales_must_agree(monkeypatch):
    # Оба варианта по отдельности проходят все три проверки высоты рамки.
    probabilities = np.zeros((3, 8, 100))
    probabilities[:, :, 0] = 1.0
    other = probabilities.copy()
    other[:, -1, 0] = 0.0
    other[:, -1, 10] = 1.0
    monkeypatch.setattr(wheels, "_regions", lambda *_: [(1, 2), (3, 4)])
    monkeypatch.setattr(wheels, "_probabilities",
                        lambda gray, left, right, count: probabilities if left == 1 else other)
    assert wheels.read_wheels(counter(), 5, 3) is None


def test_rejects_serial_with_prefix_in_both_paths():
    scale = Scale("drum", 5, 3, "№ A-0001-3486", 1)
    assert recognize(counter(), scale).value is None
    # Тот же номер как одиночная печатная строка на корпусе.
    image = np.full((154, 620, 3), 255, np.uint8)
    cv2.putText(image, "00013486", (25, 122), 0, 3.55, (0, 0, 0), 6, cv2.LINE_AA)
    assert recognize(image, scale).value is None


def test_conflicting_predictions_need_confirmation(monkeypatch):
    unclear = Result(raw_digits="00013485", confidence=0.78, error=recognition.UNCLEAR)
    monkeypatch.setattr(recognition, "_read_line", lambda *_: unclear)
    monkeypatch.setattr(recognition, "read_wheels", lambda *_: ("00013486", 0.98))
    rejected = recognize(counter(), SCALE)
    assert rejected.error == recognition.AMBIGUOUS and rejected.value is None


def test_reading_does_not_override_obstruction_or_ambiguity(monkeypatch):
    refused = Result(error=recognition.AMBIGUOUS)
    monkeypatch.setattr(recognition, "_read_line", lambda *_: refused)
    monkeypatch.setattr(recognition, "read_wheels", lambda *_: pytest.fail("Недопустимый повтор"))
    assert recognize(counter(), SCALE) is refused


def test_consensus_handles_zero_wrap_halfway_and_disagreement():
    probs = np.zeros((3, 8, 100))
    probs[:, :, 99] = 1.0
    assert wheels._consensus(probs) == ("00000000", 1.0)
    probs[:, 2, :] = 0
    probs[:, 2, 5] = 1.0
    assert wheels._consensus(probs) is None
    probs[:, 2, :] = 0
    probs[:2, 2, 9] = 1.0
    probs[2, 2, 0] = 1.0
    assert wheels._consensus(probs) is None
    probs[:, 2, :] = 0
    probs[:, 2, 9] = 0.82
    probs[:, 2, 12] = 0.18
    assert wheels._consensus(probs) == ("00100000", 1.0)
    probs[:, 2, 12] = 0.0
    probs[:, 2, 20] = 0.18
    assert wheels._consensus(probs) is None
