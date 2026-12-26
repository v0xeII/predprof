"""Чтение ряда десятичных стрелочных шкал с нулём вверху."""
import math
from functools import lru_cache

import cv2
import numpy as np


class UnclearDial(ValueError):
    """Положение или направление нельзя установить по этому кадру."""


def _find_row(gray, count):
    # Рамка и внутренняя сторона одной шкалы дают несколько концентрических контуров.
    smooth = cv2.GaussianBlur(gray, (5, 5), 1)
    _, binary = cv2.threshold(smooth, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    contours = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)[0]
    circles = []
    for c in contours:
        if len(c) < 150 or cv2.contourArea(c) < 2400:
            continue
        (x, y), (a, b), _ = cv2.fitEllipse(c)
        r = (a + b) / 4
        if not (a > b * .87 and 30 <= r <= gray.shape[1] / count * .55):
            continue
        if not (.91 < cv2.contourArea(c) / (math.pi*r*r) < 1.08):
            continue
        if min(x, y, gray.shape[1]-x, gray.shape[0]-y) < r * .93:
            continue
        circles.append((x, y, r))

    distinct = []
    for x, y, r in sorted(circles, key=lambda p: -p[2]):
        if not any(math.hypot(x-a, y-b) < radius * .5 for a, b, radius in distinct):
            distinct.append((x, y, r))
    rows = set()
    for x, y, r in distinct:
        row = tuple(sorted((a, b, radius) for a, b, radius in distinct
                           if abs(r - radius) < r * .18 and abs(b-y) < r * .35 + abs(x-a)*.22))
        if len(row) != count:
            continue
        angle = math.atan2(row[-1][1] - row[0][1], row[-1][0] - row[0][0])
        if abs(angle) > .21 or any(abs(b - y - (a - x)*math.tan(angle)) > r*.18 for a, b, _ in row):
            continue
        gaps = np.diff([dial[0] for dial in row])
        if gaps.min() < 1.83*r or gaps.max() > gaps.min() * 1.45:
            continue
        rows.add((row, angle))
    if len(rows) != 1:
        raise UnclearDial("Нужен ровный ряд циферблатов. Снимите все шкалы целиком и проверьте число разрядов.")
    return rows.pop()


def _normalize(mask):
    x, y, w, h = cv2.boundingRect(mask)
    if w == 0:
        return np.zeros((32, 24), np.float32)
    glyph = cv2.resize(mask[y:y+h, x:x+w], (24, 32), interpolation=cv2.INTER_AREA)
    return cv2.GaussianBlur(glyph.astype(np.float32)/255, (5, 5), 1.25)


@lru_cache(maxsize=1)
def _digits():
    patterns = []
    for number in range(10):
        group = []
        for font in (cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX, cv2.FONT_HERSHEY_PLAIN):
            for thickness in (2, 4):
                mask = np.zeros((70, 60), np.uint8)
                cv2.putText(mask, str(number), (5, 54), font, 2 if font != cv2.FONT_HERSHEY_PLAIN else 4,
                            255, thickness, cv2.LINE_AA)
                group.append(_normalize(mask))
        patterns.append(group)
    return np.array(patterns)


def _graduation(mask):
    """Сравниваем подписи в двух направлениях. Нельзя полагаться на чередование."""
    labels = {}
    contours = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
    for c in contours:
        x, y, w, h = cv2.boundingRect(c)
        if not (10 <= h <= 36 and 3 <= w <= 31 and w < 1.2*h):
            continue
        dx, dy = x+w/2-128, y+h/2-128
        if not 75 < math.hypot(dx, dy) < 106:
            continue
        position = math.atan2(dx, -dy) * 5/math.pi
        slot = round(position)
        if abs(position - slot) > .20:
            continue
        key = slot % 10
        if key not in labels or labels[key][0] < h:
            labels[key] = (h, position-slot, _normalize(mask[y:y+h, x:x+w]))
    if len(labels) < 7 or 0 not in labels:
        raise UnclearDial("Не видны деления шкалы. Снимите циферблаты крупнее, без бликов.")

    scores, offsets = [], []
    for index, (_, offset, glyph) in labels.items():
        losses = np.abs(_digits() - glyph).mean(axis=(2, 3)).min(axis=1)
        if index == 0 and losses[0] > .30:
            raise UnclearDial("Не видно нулевой отметки. Поверните прибор нулём вверх.")
        if index not in (0, 5):
            scores.append((losses[index], losses[-index]))
        offsets.append(offset)
    cost = np.mean(scores, axis=0)
    if abs(cost[0]-cost[1]) < .033 or min(cost) > .28:
        raise UnclearDial("Неясно направление отсчёта. Проверьте цифры по снимку.")
    return (1 if cost[0] < cost[1] else -1), float(np.median(offsets)), float(min(cost))


def _position(mask):
    # Учитываем только длинную часть стрелки вне втулки и короткого противовеса.
    y, x = np.nonzero(mask)
    x, y = x-128, y-128
    radius = np.hypot(x, y)
    ring = (radius >= 33) & (radius <= 65)
    rays = (x[ring] - 1j*y[ring]) / radius[ring]
    if len(rays) < 44 or np.max(radius[ring]) < 56:
        raise UnclearDial("Стрелку не видно. Проверьте положение по фото.")
    direction = np.mean(rays)
    if abs(direction) < .94:
        raise UnclearDial("Не удалось выделить одну стрелку на каждом циферблате.")
    return math.atan2(direction.real, direction.imag)*5/math.pi


def read_dials(image, count):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    row, angle = _find_row(gray, count)
    digits, scores = [], []
    for x, y, r in row:
        matrix = cv2.getRotationMatrix2D((x, y), math.degrees(angle), 120/r)
        matrix[:, 2] += [128-x, 128-y]
        face = cv2.warpAffine(gray, matrix, (256, 256), borderMode=cv2.BORDER_REPLICATE)
        if face.std() < 16:
            raise UnclearDial("Снимок слишком светлый или тёмный.")
        mask = cv2.threshold(face, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]
        sign, offset, cost = _graduation(mask)
        value = (sign * (_position(mask) - offset)) % 10
        # У перехода между цифрами оставляем решение обходчику.
        fraction = abs(value - round(value))
        if fraction < .095:
            raise UnclearDial("Стрелка на границе делений. Введите показание по снимку.")
        digits.append(str(math.floor(value)))
        scores.append(min(1-cost, .75 + fraction/2, .99))
    return "".join(digits), round(min(scores), 3)
