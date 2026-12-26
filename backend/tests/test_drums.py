"""Воспроизводимые проверки раздельных окошек. В сеть тесты не обращаются."""
from decimal import Decimal
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from app.services import recognition
from app.services.drums import read_windows
from app.services.recognition import Scale


def panel(text, *, inverted=False):
    image = np.full((96, 60 * len(text)), 246, np.uint8)
    for i, digit in enumerate(text):
        left = i * 60
        if i:
            image[:, left - 6:left + 6] = 18
        if digit == " ":
            continue
        cv2.putText(image, digit, (left + 9, 70), cv2.FONT_HERSHEY_SIMPLEX, 2, 20, 4, cv2.LINE_AA)
    return 255 - image if inverted else image


@pytest.mark.parametrize("inverted", [False, True])
def test_separated_windows(inverted):
    gray = panel("328507", inverted=inverted)
    assert read_windows(gray, 6, lambda region: recognition._line(recognition._engine(), region), .90)[0] == "328507"


@pytest.mark.parametrize("text", ["32 507", " 28507", "32850 "])
def test_missing_drum_is_not_inferred(text):
    assert read_windows(panel(text), 6, lambda _: pytest.fail("Нельзя дополнять неполный ряд"), .90) is None


def test_window_variants_must_agree():
    gray = panel("328507")
    for outputs in [
        [("328507", .99), ("328508", .99)],
        [("328507", .99), ("328507", .80)],
        [("328507", .99), ("328507", .99), ("8", .99)],
    ]:
        assert read_windows(gray, 6, lambda _: outputs.pop(0), .90) is None
        assert not outputs


def test_separate_fractional_window(monkeypatch):
    # Детектор отрезал последнюю контрастную ячейку. Повторный запуск
    # реальной модели должен прочесть все разряды без их дописывания.
    image = np.full((170, 660, 3), 255, np.uint8)
    cv2.putText(image, "045764", (19, 110), cv2.FONT_HERSHEY_SIMPLEX, 4,
                (34, 41, 38), 6, cv2.LINE_AA)
    box = np.float32([[8, 8], [416, 8], [416, 133], [8, 133]])
    engine = recognition._engine()

    def detect(frame, **kwargs):
        if kwargs["use_det"]:
            return SimpleNamespace(txts=["04576"], scores=[.98], boxes=[box])
        return engine(frame, **kwargs)

    monkeypatch.setattr(recognition, "_engine", lambda: detect)
    scale = Scale("drum", 5, 1, "1234", 1)
    result = recognition.recognize(image, scale)
    assert result.value == Decimal("4576.4"), result
    assert recognition.recognize(image, Scale("drum", 5, 1, "045764", 1)).value is None
    image[:, 416:] = 255
    assert recognition.recognize(image, scale).value is None


def test_extra_digits_must_be_only_separators(monkeypatch):
    box = np.float32([[0, 0], [360, 0], [360, 96], [0, 96]])
    frame = cv2.cvtColor(panel("328507"), cv2.COLOR_GRAY2BGR)
    monkeypatch.setattr(recognition, "read_windows", lambda *args: ("328507", .99))
    scale = Scale("drum", 5, 1, "1234", 1)

    def verify(text, serial="1234"):
        return recognition._windows(None, frame, [(text, .99, box)], scale, serial).value

    assert verify("33238353037") == Decimal("32850.7")
    assert verify("33238353037", "328507") is None
    assert verify("33238353036") is None
    assert verify("32850A7") is None
