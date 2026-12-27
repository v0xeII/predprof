"""Проверки барабанов на рисунках. Оба файла ONNX поставляются вместе с приложением."""

import hashlib
from decimal import Decimal
from pathlib import Path

import cv2
import numpy as np
import pytest
from app.services import recognition, wheels
from app.services.recognition import Result, Scale, recognize
from app.services.storage import decode
from samples import counter, rolling_counter

SCALE = Scale("drum", 5, 3, "0240-12", 1)


@pytest.mark.parametrize("offset, expected", [(12, Decimal("90.305")), (18, None)])
def test_rolling_drum_marks_the_last_window_in_a_jpeg(offset, expected):
    _, image = decode(rolling_counter(offset))
    result = recognize(image, SCALE)
    assert result.digit_hint == "0009030?"
    assert result.value == expected
    assert result.raw_digits == ("00090305" if expected is not None else None)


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


@pytest.mark.parametrize("whole,decimal", [(5, 2), (4, 3)])
@pytest.mark.parametrize("turns", range(4))
def test_visible_neighbour_must_not_be_cut_off_by_a_second_search(whole, decimal, turns):
    scene = np.rot90(counter("03242812"), turns).copy()
    assert wheels.read_wheels(scene, whole, decimal) is None


@pytest.mark.parametrize("text,angle,zoom,high,turns", [
    ("26618180", 5.93463, 0.943462, True, 2),
    ("67718535", -1.33922, 0.978786, False, 0),
])
def test_tilted_display_keeps_the_first_window(text, angle, zoom, high, turns):
    scene = counter(text, reverse=False)
    if high:
        scene[91:147] = cv2.resize(scene[91:127], (400, 56))
    matrix = cv2.getRotationMatrix2D((200, 150), angle, zoom)
    frame = cv2.warpAffine(scene, matrix, (400, 300), borderValue=(198, 198, 195))
    image = np.rot90(frame, turns).copy()
    assert wheels.read_wheels(image, 5, 3).digits == text
    assert wheels.read_wheels(image, 4, 3) is None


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


@pytest.mark.parametrize("zoom,contrast", [(0.9, 0.65), (0.42, 1.0)])
def test_faded_red_digits_keep_the_decimal_boundary(zoom, contrast):
    matrix = cv2.getRotationMatrix2D((200, 150), 0, zoom)
    scene = cv2.warpAffine(counter(reverse=False), matrix, (400, 300), borderValue=(198, 198, 195))
    scene = scene.astype(np.float32)
    scene[:, :, 2] -= (scene[:, :, 2] - scene[:, :, 1]) * 0.72
    scene = np.clip((scene - 110) * contrast + 128, 0, 255).astype(np.uint8)
    before = scene.copy()
    answer = wheels.read_wheels(scene, 5, 3)
    assert answer and answer.digits == "00013486"
    assert np.array_equal(before, scene)
    assert wheels.read_wheels(scene, 6, 2) is None


def test_tiny_digits_need_a_closer_image():
    matrix = cv2.getRotationMatrix2D((200, 150), -12, 0.34)
    scene = cv2.warpAffine(counter(reverse=False), matrix, (400, 300), borderValue=(154, 145, 148))
    assert wheels.read_wheels(scene, 5, 3) is None


@pytest.mark.parametrize("digits,height", [("00013486", 52), ("21356408", 60), ("00345921", 56)])
def test_tall_drum_preserves_every_digit(digits, height):
    scene = counter(digits, reverse=False)
    scene[91:91 + height] = cv2.resize(scene[91:127], (400, height))
    result = recognize(scene, SCALE)
    assert result.raw_digits == digits and result.value == Decimal(digits) / 1000
    assert result.error is None


@pytest.mark.parametrize("reason", ["height", "width", "axis", "missing", "prior", "middle", "new_middle"])
def test_tall_drum_needs_every_crop_and_no_conflict(monkeypatch, reason):
    # У первого чтения спорный последний разряд. Все остальные видны чётко.
    original = np.zeros((3, 8, 100))
    original[:, :, 0] = 1
    original[:, -1, [0, 10]] = (0.6, 0.4)
    if reason == "prior":
        original[:, 1, [0, 10]] = (0.1, 0.9)
    if reason == "middle":
        original[:, 2, [0, 4]] = (0, 1)

    def sample(gray, left, right, count, pitch):
        probs = np.zeros((3, count, 100))
        probs[:, :, 0] = 1
        if reason == "new_middle":
            probs[:, 2, [0, 4]] = (0, 1)
        if reason == "axis" and left == 3:
            probs[:, 4, [0, 10]] = (0, 1)
        if left == 3 and pitch == 44:
            if reason == "missing":
                return None
            if reason == "width":
                probs[:, 5, [0, 10]] = (0, 1)
            if reason == "height":
                probs[-1, 6, [0, 10]] = (0, 1)
        return probs

    monkeypatch.setattr(wheels, "_probabilities", sample)
    assert wheels._tall_reading(None, [(1, 2), (3, 4)], 8, [original, original]) is None


def test_tall_drum_keeps_the_transition_from_the_first_reading(monkeypatch):
    original = np.zeros((3, 8, 100))
    original[:, :, 0] = 1
    original[:, 1, [0, 10]] = (0.6, 0.4)
    original[:, 7, [0, 3]] = (0, 1)
    certain = np.zeros_like(original)
    certain[:, :, 0] = 1
    monkeypatch.setattr(wheels, "_probabilities", lambda *_: certain)
    observed = wheels._tall_reading(None, [(1, 2)], 8, [original])
    assert observed == wheels.WheelReading("00000000", 1.0, "0000000?")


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


@pytest.mark.parametrize("peaks,number,hint", [
    ([0, 0, 0, 90, 0, 30, 0, 50], "90.305", None),
    ([0, 0, 0, 90, 0, 30, 0, 53], "90.305", "0009030?"),
    ([0, 0, 0, 90, 0, 30, 0, 55], None, "0009030?"),
    ([99, 0, 0, 95, 0, 30, 0, 55], None, "000?030?"),
    ([0, 5, 0, 95, 0, 30, 0, 55], None, None),
])
def test_hint_marks_transitions_without_inventing_a_number(monkeypatch, peaks, number, hint):
    p = np.zeros((3, 8, 100))
    p[:, np.arange(8), peaks] = 1.0
    monkeypatch.setattr(wheels, "_regions", lambda *_: [(1, 2)])
    monkeypatch.setattr(wheels, "_probabilities", lambda *_: p)
    monkeypatch.setattr(recognition, "_read_line", lambda *_: Result(error=recognition.UNCLEAR))
    observed = recognize(counter(), SCALE)
    assert observed.value == (Decimal(number) if number else None)
    assert observed.digit_hint == hint
    if number:
        assert observed.raw_digits == "00090305" and observed.confidence == 1
        assert observed.error is None
    else:
        assert observed.error and observed.raw_digits is None and observed.confidence is None


def test_partial_digits_need_agreement_on_every_view_and_cannot_match_serial(monkeypatch):
    p = np.zeros((3, 8, 100))
    p[:, :, 0] = 1
    q = p.copy()
    q[:, 1, 0] = 0
    q[:, 1, 90] = 1
    for data in (p, q):
        data[:, 7, 0] = 0
        data[:, 7, 55] = 1
    monkeypatch.setattr(wheels, "_regions", lambda *_: [(1, 2), (3, 4)])
    monkeypatch.setattr(wheels, "_probabilities",
                        lambda gray, left, right, count: p if left == 1 else q)
    monkeypatch.setattr(recognition, "_read_line", lambda *_: Result(error=recognition.UNCLEAR))
    assert recognize(counter(), SCALE).digit_hint == "0?00000?"
    assert recognize(counter(), Scale("drum", 5, 3, "№ 09000005", 1)).digit_hint is None
    # Две противоречивые подсказки из разных алгоритмов показывать нельзя.
    candidate = Result(raw_digits="00000006", confidence=0.76, error=recognition.UNCLEAR)
    monkeypatch.setattr(recognition, "_read_line", lambda *_: candidate)
    assert recognize(counter(), SCALE) is candidate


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
    monkeypatch.setattr(recognition, "read_wheels", lambda *_: wheels.WheelReading("00013486", 0.98))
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
