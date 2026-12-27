"""Чтение ряда десятичных стрелочных шкал с нулём вверху."""
import math
from functools import lru_cache

import cv2
import numpy as np


class UnclearDial(ValueError):
    """Положение или направление нельзя установить по этому кадру."""


def _circles(binary, count):
    contours = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)[0]
    height, width = binary.shape
    for c in contours:
        if len(c) < 120 or cv2.contourArea(c) < 1100:
            continue
        # У соприкасающихся шкал остаются внутренние контуры. Засечки и
        # примыкающая к ободку стрелка дают выемки, поэтому проверяем оболочку.
        hull = cv2.convexHull(c)
        if len(hull) < 10:
            continue
        (x, y), (a, b), _ = cv2.fitEllipse(hull)
        r = (a + b) / 4
        if not (a > b * .87 and 24 <= r <= width / count * .55):
            continue
        area = math.pi * r * r
        if cv2.contourArea(c) < .65 * area or not .91 < cv2.contourArea(hull) / area < 1.08:
            continue
        if min(x, y, width-x, height-y) < r * .93:
            continue
        yield x, y, r


def _find_row(gray, count):
    smooth = cv2.GaussianBlur(gray, (3, 3), 1)
    dark = cv2.threshold(smooth, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]
    # При боковом освещении у крайних шкал разная яркость фона.
    local = cv2.adaptiveThreshold(smooth, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                  cv2.THRESH_BINARY_INV, 31, 4)
    circles = [*_circles(dark, count), *_circles(local, count)]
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
        if any(b[0] - a[0] < .90 * (a[2] + b[2]) for a, b in zip(row, row[1:])):
            continue
        if gaps.max() > gaps.min() * 1.45:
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
    # У компактных приборов край цифры соприкасается с засечкой и попадает
    # в один контур со всем ободком. Отсекаем наружные 8 из 120 пикселей
    # только при чтении подписей, чтобы сохранить исходную форму стрелки.
    inside = np.zeros_like(mask)
    cv2.circle(inside, (128, 128), 112, 255, -1)
    mask = cv2.bitwise_and(mask, inside)
    labels = {}
    # На маленькой фотографии засечки могут замкнуться в кольцо. RETR_CCOMP
    # сохраняет цифры внутри него отдельными контурами. Дочерние контуры
    # обозначают просветы в самих цифрах, например в «8».
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    for index, c in enumerate(contours):
        if hierarchy[0, index, 3] >= 0:
            continue
        x, y, w, h = cv2.boundingRect(c)
        if not (10 <= h <= 46 and 3 <= w <= 37 and w < 1.2*h):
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
            raise UnclearDial("Не удалось различить ноль вверху шкалы. Снимите циферблаты крупнее и без блика.")
        if index not in (0, 5):
            scores.append((losses[index], losses[-index]))
        offsets.append(offset)
    cost = np.mean(scores, axis=0)
    if abs(cost[0]-cost[1]) < .033 or min(cost) > .28:
        raise UnclearDial("Неясно направление отсчёта. Проверьте цифры по снимку.")
    return (1 if cost[0] < cost[1] else -1), float(np.median(offsets)), float(min(cost))


def _rays(mask):
    # Втулка бывает шириной треть шкалы. Ищем штрих, связанный с центром,
    # и сравниваем направление в двух кольцах между втулкой и подписями.
    _, components = cv2.connectedComponents(mask)
    center = np.unique(components[108:148, 108:148])
    y, x = np.nonzero(np.isin(components, center[center > 0]))
    x, y = x-128, y-128
    radius = np.hypot(x, y)
    ring = (radius >= 45) & (radius <= 63)
    rays = (x[ring] - 1j*y[ring]) / radius[ring]
    return rays, radius[ring] >= 54


def _positions(face, threshold, mask):
    # Тень под широкой стрелкой смещает её ось. При двух порогах яркости
    # тёмная часть стрелки должна давать одно и то же направление.
    ink = np.percentile(face, 2)
    directions = []
    for level in (.5, .75):
        cutoff = ink + level * (threshold - ink)
        core = cv2.threshold(face, cutoff, 255, cv2.THRESH_BINARY_INV)[1]
        rays, outer = _rays(core)
        if len(rays) < 44 or min(outer.sum(), (~outer).sum()) < 16:
            raise UnclearDial("Стрелку не видно. Проверьте положение по фото.")
        direction = np.mean(rays)
        if abs(direction) < .94 or abs(np.mean(rays[outer]) - np.mean(rays[~outer])) > .075:
            raise UnclearDial("Не удалось выделить одну стрелку на каждом циферблате.")
        directions.append(direction)

    # На исходной маске проверяем, нет ли второго, более светлого указателя
    # вдали от найденной оси. Векторы можно сравнивать без поправки на оборот.
    rays, _ = _rays(mask)
    sideways = np.count_nonzero((rays * np.conj(np.mean(directions))).real < .3)
    if sideways >= 16 or abs(directions[0] - directions[1]) > .05:
        raise UnclearDial("Не удалось выделить одну стрелку на каждом циферблате.")
    return [math.atan2(d.real, d.imag)*5/math.pi for d in directions]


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
        threshold, mask = cv2.threshold(face, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        sign, offset, cost = _graduation(mask)
        values = [(sign * (position - offset)) % 10 for position in _positions(face, threshold, mask)]
        digit = math.floor(values[0])
        # У перехода решение оставляем обходчику. На маленькой шкале
        # ошибка даже в один пиксель заметнее, поэтому отступ увеличивается.
        fraction = min(abs(value - round(value)) for value in values)
        if digit != math.floor(values[1]) or fraction < max(.095, 4 / r):
            raise UnclearDial("Стрелка на границе делений. Введите показание по снимку.")
        digits.append(str(digit))
        scores.append(min(1-cost, .75 + fraction/2, .99))
    return "".join(digits), round(min(scores), 3)
