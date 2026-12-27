"""Чтение барабанной и стрелочной шкалы по одному кадру без EXIF."""
import re
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache

import cv2
import numpy as np

from app.services.dials import UnclearDial, read_dials
from app.services.drums import read_windows
from app.services.wheels import read_wheels

MIN_CONFIDENCE = 0.90
UNCLEAR = "Не удалось уверенно прочитать шкалу. Снимите цифры крупнее или введите их вручную."
AMBIGUOUS = "Видно несколько вариантов показания. Проверьте цифры и введите их вручную."


@dataclass(frozen=True)
class Scale:
    display_mode: str
    scale_digits: int
    decimal_digits: int
    serial_number: str
    version: int

    @classmethod
    def from_meter(cls, meter):
        return cls(meter.display_mode, meter.scale_digits, meter.decimal_digits,
                   meter.serial_number, meter.scale_version)


@dataclass(frozen=True)
class Result:
    value: Decimal | None = None
    raw_digits: str | None = None
    confidence: float | None = None
    error: str | None = None
    digit_hint: str | None = None


def parse_digits(text: str, scale: Scale):
    """Без запятой необходимы все разряды, в том числе ведущие нули."""
    digits = re.sub(r"\s+", "", text).replace(",", ".")
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", digits):
        return None
    whole, sep, fraction = digits.partition(".")
    if sep:
        if len(whole) > scale.scale_digits or len(fraction) != scale.decimal_digits:
            return None
        return Decimal(digits)
    if len(whole) != scale.scale_digits + scale.decimal_digits:
        return None
    return Decimal(whole).scaleb(-scale.decimal_digits)


@lru_cache(maxsize=1)
def _engine():
    from rapidocr import RapidOCR

    return RapidOCR(params={
        "Global.log_level": "error", "Global.use_cls": False,
        "EngineConfig.onnxruntime.intra_op_num_threads": 2,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "Det.limit_type": "max", "Det.limit_side_len": 960,
    })


def _rectify(image, box):
    tl, tr, br, bl = np.asarray(box, dtype=np.float32)
    width = max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl))
    height = max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr))
    if height < 12 or not 0.65 <= width / height <= 18:
        return None
    w, h = round(96 * width / height), 96
    target = np.float32([[0, 0], [w-1, 0], [w-1, h-1], [0, h-1]])
    transform = cv2.getPerspectiveTransform(np.float32([tl, tr, br, bl]), target)
    return cv2.warpPerspective(image, transform, (w, h), borderMode=cv2.BORDER_REPLICATE)


def _line(engine, gray):
    output = engine(cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR), use_det=False, use_cls=False)
    if not output.txts:
        return "", 0.0
    return output.txts[0].strip().translate(_WIDE), float(output.scores[0])


def _looks_like_label(image, box):
    """Мелкую маркировку и подписи штрихкода нельзя принимать по одному тексту."""
    tl, tr, br, bl = np.asarray(box, dtype=np.float32)
    width = max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl))
    height = max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr))
    short_side = min(image.shape[:2])
    if width < .4 * short_side and height < .1 * short_side:
        # Удалённое табло всё ещё можно подтвердить по сетке отдельных окошек.
        return True

    # Выпрямляем полосу над цифрами. У штрихкода много узких тёмных полос
    # с одними и теми же границами на нескольких соседних горизонталях.
    target = np.float32([[0, 64], [255, 64], [255, 96], [0, 96]])
    transform = cv2.getPerspectiveTransform(np.float32(box), target)
    top = cv2.warpPerspective(image, transform, (256, 64), borderMode=cv2.BORDER_CONSTANT)
    gray = cv2.cvtColor(top, cv2.COLOR_BGR2GRAY)
    for y in range(0, 49, 8):
        strip = gray[y:y + 16]
        profile = strip.mean(axis=0)
        dark, light = np.percentile(profile, [10, 90])
        if light - dark < 35:
            continue
        threshold = (dark + light) / 2
        ink = profile < threshold
        bars = np.count_nonzero(ink[1:] & ~ink[:-1])
        if bars >= 16 and ((strip < threshold) == ink).mean() > .83:
            return True
    return False


def _check_positions(engine, binary, digits):
    # Проверяем отдельные цифры только при надёжном разделении ячеек.
    if not digits.isascii() or not digits.isdigit():
        return True
    h, w = binary.shape
    contours, _ = cv2.findContours(255 - binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cells = sorted(cv2.boundingRect(c) for c in contours if cv2.contourArea(c) > 10)
    # Две половины цифр по вертикали в одной позиции указывают на переход барабана.
    fragments = [(x, y, cw, ch) for x, y, cw, ch in cells
                 if h * 0.18 < ch < h * 0.65 and cw > 0.25 * w / len(digits)]
    for x, y, cw, ch in fragments:
        if y > h * 0.22:
            continue
        if any(y2 >= y + ch and y2 + ch2 >= h * 0.78 and
               abs((x2 + cw2 / 2) - (x + cw / 2)) < min(cw, cw2) / 2
               for x2, y2, cw2, ch2 in fragments):
            return False
    cells = [(x, y, cw, ch) for x, y, cw, ch in cells if ch >= h * 0.5 and cw < w * 0.7]
    if len(cells) != len(digits):
        return True
    for expected, (x, y, cw, ch) in zip(digits, cells):
        if y == 0 or y + ch == h:
            return False
        glyph = cv2.copyMakeBorder(binary[y:y+ch, x:x+cw], 10, 10, 10, 10,
                                   cv2.BORDER_CONSTANT, value=255)
        text, score = _line(engine, glyph)
        if len(text) == 1 and text.isdigit() and score >= MIN_CONFIDENCE and text != expected:
            return False
    return True


def _verify(engine, region, text, score, scale):
    gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
    if gray.std() < 12 or cv2.Laplacian(gray, cv2.CV_32F).var() < 8:
        return Result(error="Шкала размыта или засвечена. Переснимите её без блика.")
    # Для светлых цифр на тёмном фоне инвертируем полярность.
    enhanced = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(6, 3)).apply(gray)
    _, binary = cv2.threshold(cv2.GaussianBlur(gray, (3, 3), 0), 0, 255,
                              cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    if binary.mean() < 127:
        binary, enhanced = 255 - binary, 255 - enhanced
    expected = parse_digits(text, scale)
    matches = [score]
    for variant in (enhanced, binary):
        other, confidence = _line(engine, variant)
        value = parse_digits(other, scale)
        if value is not None and value != expected:
            return Result(error=AMBIGUOUS)
        if value == expected:
            matches.append(confidence)
    confidence = min(matches)
    if len(matches) < 2 or confidence < MIN_CONFIDENCE:
        return Result(raw_digits=text, confidence=confidence, error=UNCLEAR)
    if not _check_positions(engine, binary, text):
        return Result(error=AMBIGUOUS)
    return Result(expected, text, confidence)


# Приводим только полноширинные десятичные знаки. Буквы вроде O не заменяем нулями.
_WIDE = str.maketrans("０１２３４５６７８９", "0123456789")


def _extra_window(engine, image, text, score, box, scale, serial):
    # Красное окошко десятых иногда выделяется детектором в отдельный блок.
    # Проверяем целую строку ещё раз. Достраивать отсутствующие цифры нельзя.
    if scale.decimal_digits != 1 or len(text) != scale.scale_digits or score < MIN_CONFIDENCE:
        return None
    tl, tr, br, bl = np.asarray(box, dtype=np.float32)
    pitch = (tr - tl) / len(text)
    if pitch[0] <= 0 or abs(pitch[1]) > .3 * pitch[0]:
        return None
    wide = np.float32([tl, tr + 1.1 * pitch, br + 1.1 * pitch, bl])
    if wide[:, 0].max() >= image.shape[1]:
        return None
    region = _rectify(image, wide)
    if region is None:
        return None
    digits, confidence = _line(engine, cv2.cvtColor(region, cv2.COLOR_BGR2GRAY))
    if (not digits.isascii() or not digits.isdigit() or len(digits) != len(text) + 1
            or not digits.startswith(text) or digits == serial):
        return None
    return _verify(engine, region, digits, min(score, confidence), scale)


def _split_tenths(engine, image, rows, scale, serial):
    """Детектор разделил крупный план на фрагменты. Число берём только с полного кадра."""
    h, w = image.shape[:2]
    count = scale.scale_digits + 1
    if scale.decimal_digits != 1 or len(rows) < 2 or not 3 <= w / h <= 6:
        return None
    # На табло с отдельным красным окошком десятых проверяем, что разряды
    # действительно лежат на одной строке и занимают центральную часть кадра.
    red = cv2.subtract(image[:, :, 2], np.maximum(image[:, :, 0], image[:, :, 1])) > 35
    if red[:, 3 * w // 4:].mean() < .05 or red[:, :w // 2].mean() > .02:
        return None
    confidence = min(score for _, score, _ in rows)
    if confidence < MIN_CONFIDENCE:
        return None
    pieces = []
    center = right = -1
    for text, _, box in sorted(rows, key=lambda row: np.mean(row[2][:, 0])):
        x, y = np.mean(box, axis=0)
        # Края соседних рамок могут пересекаться. Центр одной внутри другой
        # означает двойную детекцию одного участка.
        if x <= right or box[:, 0].min() <= center or not text.isascii():
            return None
        if not .3 * h < y < .7 * h or np.ptp(box[:, 1]) < .2 * h:
            return None
        center, right = x, box[:, 0].max()
        pieces.append(text)
    if not max(4, count - 2) <= sum(map(len, pieces)) <= count or center < .6 * w:
        return None

    text, score = _line(engine, cv2.cvtColor(image, cv2.COLOR_BGR2GRAY))
    if score < MIN_CONFIDENCE or len(text) != count + 1 or not re.fullmatch(r"[0-9]+[.,][0-9]", text):
        return None
    digits = text[:-2] + text[-1]
    if digits == serial:
        return None
    # Пропуски детекции допустимы только между целыми фрагментами.
    # У последнего фрагмента должна совпасть и крайняя цифра справа.
    offset = 0
    for piece in pieces:
        index = digits.find(piece, offset)
        if index < 0:
            return Result(error=AMBIGUOUS)
        offset = index + len(piece)
    if not digits.endswith(pieces[-1]):
        return Result(error=AMBIGUOUS)
    return _verify(engine, image, text, min(score, confidence), scale)


def _windows(engine, image, rows, scale, serial):
    count = scale.scale_digits + scale.decimal_digits
    matches = []
    for text, score, box in rows:
        if not text.isascii() or not text.isdigit():
            continue
        if len(text) == count - 1:
            result = _extra_window(engine, image, text, score, box, scale, serial)
            if result is not None and result.value is not None:
                matches.append(result)
        elif count < len(text) <= count * 2:
            region = _rectify(image, box)
            if region is None:
                continue
            gray = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
            answer = read_windows(gray, count, lambda row: _line(engine, row), MIN_CONFIDENCE)
            if answer is None:
                continue
            digits, confidence = answer
            # Принимаем только удаление ложных символов между разрядами.
            # Не допускаем замены цифр, распознанных на исходной строке.
            original = iter(text)
            if digits != serial and all(ch in original for ch in digits):
                matches.append(Result(parse_digits(digits, scale), digits, confidence))
    if len(matches) > 1:
        return Result(error=AMBIGUOUS)
    if matches:
        return matches[0]
    return _split_tenths(engine, image, rows, scale, serial) or Result(error=UNCLEAR)


def recognize(image, scale: Scale) -> Result:
    if scale.display_mode == "multi_dial":
        try:
            digits, score = read_dials(image, scale.scale_digits + scale.decimal_digits)
        except UnclearDial as error:
            return Result(error=str(error))
        return Result(parse_digits(digits, scale), digits, score)
    # В номере могут быть префикс «№», пробелы, буквы и дефисы.
    serial = re.sub(r"[^0-9]", "", scale.serial_number.translate(_WIDE))
    result = _read_line(image, scale, serial)
    if result.error != UNCLEAR:
        return result
    wheels = read_wheels(image, scale.scale_digits, scale.decimal_digits)
    if wheels is None:
        return result
    digits = wheels.digits
    if digits is None:
        # Не показываем подсказку, если она может быть частью заводского номера
        # или обычный OCR уже дал отдельный, непроверенный вариант.
        hint = wheels.digit_hint
        if result.raw_digits or not hint or re.fullmatch(hint.replace("?", "[0-9]"), serial):
            return result
        return Result(error="Сверьте нечёткие цифры по фото и введите показание целиком.", digit_hint=hint)
    if digits == serial:
        return result
    value = parse_digits(digits, scale)
    if result.raw_digits and parse_digits(result.raw_digits, scale) != value:
        return Result(error=AMBIGUOUS)
    return Result(value, digits, wheels.confidence, digit_hint=wheels.digit_hint)


def _read_line(image, scale, serial):
    engine = _engine()
    output = engine(image, use_det=True, use_cls=False)
    candidates, windows = [], []
    for i, raw in enumerate(output.txts or ()):
        text = "".join(raw.split()).translate(_WIDE)
        if text.replace(",", "").replace(".", "") == serial:
            continue
        box = output.boxes[i] if getattr(output, "boxes", None) is not None else None
        row = (text, float(output.scores[i]), box)
        if parse_digits(text, scale) is not None:
            if box is not None and text.isdecimal() and _looks_like_label(image, box):
                continue
            candidates.append(row)
        elif box is not None and text.isdecimal():
            windows.append(row)
    if len(candidates) > 1:
        return Result(error=AMBIGUOUS)
    if candidates:
        text, score, box = candidates[0]
        region = _rectify(image, box) if box is not None else image
    elif not output.txts and 2 <= image.shape[1] / image.shape[0] <= 16:
        # Уже обрезанное табло без рамки иногда не даёт области детекции.
        text, score = _line(engine, cv2.cvtColor(image, cv2.COLOR_BGR2GRAY))
        if text.replace(",", "").replace(".", "") == serial or parse_digits(text, scale) is None:
            return Result(error=UNCLEAR)
        region = image
    elif 0 < len(windows) <= 16:
        return _windows(engine, image, windows, scale, serial)
    else:
        return Result(error=UNCLEAR)
    if region is None:
        return Result(error=UNCLEAR)
    return _verify(engine, region, text, score, scale)
