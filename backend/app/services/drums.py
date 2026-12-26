"""Поиск и проверка окошек, когда OCR принимает деления шкалы за цифры."""

import cv2
import numpy as np


def _layout(gray, count):
    """Ищем ряд из count - 1 разделителей с одинаковым шагом, не подбирая цифры."""
    height, width = gray.shape
    nominal = width / count
    if count < 5 or nominal < 14 or not .36 <= nominal / height <= 1.26:
        return
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    _, binary = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    core = binary[height // 4:3 * height // 4].mean(axis=0)
    for light, mask in ((False, core < 26), (True, core > 229)):
        limits = np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)
        bars = [((a + b) / 2, b - a) for a, b in limits if .11 * nominal <= b - a <= .43 * nominal]
        if len(bars) < count - 1:
            continue
        for start, _ in bars:
            if not .75 * nominal < start < 1.35 * nominal:
                continue
            for last, _ in bars:
                # На крайнем барабане справа могут находиться риски делений.
                if not .73 * nominal < width - last < 1.66 * nominal:
                    continue
                pitch = (last - start) / (count - 2)
                if not .82 * nominal < pitch <= 1.1 * nominal:
                    continue
                expected = np.linspace(start, last, count - 1)
                row = [min(bars, key=lambda bar: abs(bar[0] - x)) for x in expected]
                centers, widths = np.array(row).T
                if np.max(abs(centers - expected)) > pitch * .10:
                    continue
                pitch = np.median(np.diff(centers))
                first = np.median(centers - np.arange(len(centers)) * pitch) - pitch / 2
                if min(first, width - first - (count - 1) * pitch) < pitch * .40:
                    continue
                yield first, pitch, light, np.median(widths)


def _glyph(cell):
    """Убираем короткие риски сбоку, сохраняя один цельный символ на барабане."""
    gray = cv2.resize(cell, (56, 92), interpolation=cv2.INTER_CUBIC)
    if gray.std() < 15:
        return None
    _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    count, labels, stats, centers = cv2.connectedComponentsWithStats(bw)
    candidates = []
    for k in range(1, count):
        _, _, width, height, _ = stats[k]
        if height >= .36 * len(gray) and 11 < centers[k, 0] < 45 and width >= 9:
            candidates.append(k)
    if len(candidates) != 1:
        return None
    index = candidates[0]
    x, y, w, h, _ = stats[index]
    if h < .52 * len(gray) or not .12 < w / h < .95:
        return None
    mask = cv2.dilate((labels == index).astype(np.uint8), np.ones((4, 4), np.uint8))
    bg = np.where(mask, gray, np.percentile(gray, 88)).astype(np.uint8)
    ink = cv2.normalize(bg, None, 0, 255, cv2.NORM_MINMAX)[y:y+h, x:x+w]
    digit = cv2.resize(ink, (min(44, round(56 * w / h)), 56), interpolation=cv2.INTER_CUBIC)
    image = np.full((76, 50), 255, dtype=np.uint8)
    left = 25 - digit.shape[1] // 2
    image[10:66, left:left + digit.shape[1]] = digit
    return image


def read_windows(gray, count, read, threshold):
    """Требуем согласия полного ряда, бинарного ряда и каждой отдельной цифры."""
    layouts = list(_layout(gray, count))
    if len(layouts) != 1:
        return None
    first, pitch, light, gap = layouts[0]
    half_width = (pitch - gap) * .46
    edge = int(gray.shape[0] * .19)
    glyphs = []
    for pos in first + np.arange(count) * pitch:
        cell = gray[edge:-edge, round(pos - half_width):round(pos + half_width)]
        symbol = _glyph(255 - cell if light else cell)
        if symbol is None:
            return None
        glyphs.append(symbol)

    row = np.hstack(glyphs)
    text, score = read(row)
    if score < threshold or not text.isascii() or not text.isdigit() or len(text) != count:
        return None
    _, binary = cv2.threshold(row, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    check, confidence = read(binary)
    if check != text or confidence < threshold:
        return None
    score = min(score, confidence)
    for digit, glyph in zip(text, glyphs):
        char, confidence = read(glyph)
        if char != digit or confidence < threshold:
            return None
        score = min(score, confidence)
    return text, score
