"""Чтение механического ряда с красной дробной частью, если строка не прочитана."""

from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

import cv2
import numpy as np


class WheelReading(NamedTuple):
    digits: str | None
    confidence: float | None
    digit_hint: str | None = None


@lru_cache(maxsize=2)
def _session(name):
    import onnxruntime

    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    weights = Path(__file__).resolve().parents[1] / "weights" / name
    return onnxruntime.InferenceSession(
        str(weights), sess_options=options, providers=["CPUExecutionProvider"]
    )


def features(photo):
    """Те же три канала используются при обучении детектора на рисунках."""
    light = photo.min(axis=2)
    edge = cv2.subtract(light, cv2.GaussianBlur(light, (13, 13), 3), dtype=cv2.CV_32F)
    red = cv2.subtract(photo[:, :, 2], photo[:, :, 1], dtype=cv2.CV_32F)
    red -= cv2.GaussianBlur(red, (31, 31), 10) * 0.55
    strength = cv2.GaussianBlur(abs(edge), (23, 23), 6)
    return np.stack([(light.astype(np.float32) - 128) / 96, edge / (strength + 9), red / (strength + 12)])


def _centers(image, side):
    # Детектор имеет три уровня уменьшения, поэтому дополняем края до кратности 8.
    factor = side / max(image.shape[:2])
    h, w = [round(d * factor) for d in image.shape[:2]]
    scaled = cv2.resize(image, (w, h), interpolation=cv2.INTER_AREA if factor <= 1 else cv2.INTER_LINEAR)
    inputs = np.pad(features(scaled), ((0, 0), (0, -h % 8), (0, -w % 8)), mode="edge")
    scores = _session("row.onnx").run(["scores"], {"frame": inputs[None]})[0][0, :, : h // 2, : w // 2]
    probs = np.exp(scores - scores.max(axis=0))
    probs /= probs.sum(0)
    # Используем оценки центров обычных и красных окошек. Остальное — фон и промежутки.
    return cv2.resize(probs[1:3].transpose(1, 2, 0), image.shape[:2][::-1])


def _candidates(heat, count, decimals):
    """Проверяем равномерную сетку, включая оба края и место смены цвета."""
    score = heat.sum(axis=2)
    h, w = score.shape
    peaks = (score == cv2.dilate(score, np.ones((9, 9), np.uint8))) & (score > 0.32)
    y, x = np.nonzero(peaks)
    if not count - 2 <= len(x) <= 128:
        return
    points = np.column_stack((x, y))
    white, red = (heat[y, x] > 0.2).T
    left, right = np.where(white[:, None] & red[None, :])
    # Если у края тень, можно оценить положение шкалы по соседним окошкам.
    # Значение пропущенной цифры это не даёт, читать всё равно нужно каждую.
    for first, last in ((0, count - 1), (1, count - 1), (0, count - 2)):
        delta = (points[right] - points[left]) / (last - first)
        pitch = np.linalg.norm(delta, axis=1)
        usable = (pitch >= 7) & (pitch <= max(w, h) * 1.1 / count)
        grid = points[left[usable], None] + (np.arange(count) - first)[None, :, None] * delta[usable, None]
        inside = ((grid >= 0) & (grid < (w - 1, h - 1))).all(axis=(1, 2))
        grid = grid[inside]
        cells = grid.round().astype(int)
        cx, cy = cells.transpose(2, 0, 1)
        expected = (np.arange(count) >= count - decimals).astype(int)
        color = heat[cy, cx, expected]

        # Лишнее окошко сразу за краем или вместо перегородки указывает на сдвиг.
        edges = np.stack([2 * cells[:, 0] - cells[:, 1], 2 * cells[:, -1] - cells[:, -2]], axis=1)
        ex, ey = edges.transpose(2, 0, 1)
        valid = ((edges >= 0) & (edges < (w, h))).all(axis=2)
        adjacent = score[ey.clip(0, h - 1), ex.clip(0, w - 1)] * valid
        separators = ((grid[:, 1:] + grid[:, :-1]) * 0.5).round().astype(int)
        sx, sy = separators.transpose(2, 0, 1)
        rank = (
            0.7 * color.mean(axis=1)
            + 0.3 * score[cy, cx].mean(axis=1)
            - 0.18 * adjacent.sum(axis=1)
            - 0.1 * score[sy, sx].mean(axis=1)
        )
        for i in np.flatnonzero(rank >= 0.53):
            if (color[i] > 0.32).sum() < count - 1:
                continue
            step = grid[i, 1] - grid[i, 0]
            yield float(rank[i]), grid[i, 0] - 0.5 * step, grid[i, -1] + 0.5 * step


def _align(heat, left, right, count):
    """Уточняем ось по центру каждого окошка, чтобы не зависеть от двух крайних."""
    step = (right - left) / count
    radius = round(np.linalg.norm(step) * 0.38)
    centers = []
    for k in range(count):
        x, y = np.rint(left + step * (k + 0.5)).astype(int)
        x0, y0 = max(0, x - radius), max(0, y - radius)
        area = heat[y0 : y + radius + 1, x0 : x + radius + 1].sum(axis=2)
        mass = cv2.moments(area**3)
        if mass["m00"] == 0:
            return None
        centers.append([x0 + mass["m10"] / mass["m00"], y0 + mass["m01"] / mass["m00"]])
    direction, origin = np.polyfit(np.arange(count) + 0.5, np.asarray(centers), 1)
    return origin, origin + direction * count


def _window(heat, center, radius):
    x, y = np.rint(center).astype(int)
    return heat[max(0, y - radius) : max(0, y + radius + 1), max(0, x - radius) : max(0, x + radius + 1)]


def _complete(heat, left, right, count, decimals):
    """По уточнённой оси проверяем наличие всех окошек, границы цвета и отсутствие лишних."""
    step = (right - left) / count
    radius = round(np.linalg.norm(step) * 0.24)
    for k in range(-1, count + 1):
        patch = _window(heat, left + step * (k + 0.5), radius)
        peak = patch.sum(axis=2).max(initial=0)
        if k in (-1, count):
            if peak >= 0.5:
                return False
        elif peak < 0.35:
            return False
        elif k in (count - decimals - 1, count - decimals):
            white, red = patch.max(axis=(0, 1))
            if (k < count - decimals and red >= white) or (k >= count - decimals and red <= white):
                return False
    return True


class _UnclearLayout(Exception):
    """Несколько шкал или число окошек не совпадает с настройкой прибора."""


def _locate(heat, count, decimals):
    matches = sorted(_candidates(heat, count, decimals), key=lambda hit: -hit[0])
    if not matches:
        return None
    rank, left, right = matches[0]
    pitch = np.linalg.norm(right - left) / count
    aligned = [(left, right)]
    for other, a, b in matches[1:]:
        # Два разных табло или равноправные варианты разметки.
        if np.linalg.norm(left + right - a - b) > 2.5 * pitch:
            raise _UnclearLayout
        if rank - other < 0.06 and max(np.linalg.norm(left - a), np.linalg.norm(right - b)) > 0.55 * pitch:
            return None
        if rank - other < 0.08 and max(np.linalg.norm(left - a), np.linalg.norm(right - b)) < 0.75 * pitch:
            aligned.append((a, b))
    endpoints = _align(heat, *np.mean(aligned, axis=0), count)
    if endpoints is not None and _complete(heat, *endpoints, count, decimals):
        return endpoints
    return None


def _regions(image, count, decimals):
    ratio = min(1.0, 560 / max(image.shape[:2]))
    small = cv2.resize(image, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA) if ratio < 1 else image
    # При тёплом освещении нейтральные ячейки тоже могут выглядеть красными.
    # Выравнивание белого используется только для поиска, цифры читаются с оригинала.
    light = np.percentile(small[::5, ::5], 92, axis=(0, 1))
    gain = np.clip(222 / (light + 1), 0.70, 2.4).astype(np.float32)
    corrected = np.clip(small * gain, 0, 255).astype(np.uint8)
    regions = _views(corrected, ratio, count, decimals)
    if regions:
        return regions

    # Повторный поиск при затемнении или засветке. Мелкий локальный контраст
    # должен остаться видимым даже на неравномерно освещённом циферблате.
    high = cv2.subtract(corrected, cv2.GaussianBlur(corrected, (33, 33), 8), dtype=cv2.CV_32F)
    high[:, :, 2] += 0.5 * (high[:, :, 2] - high[:, :, 1])
    local = np.clip(0.45 * corrected.astype(np.float32) + 80 + 1.15 * high, 0, 255).astype(np.uint8)
    regions = _views(local, ratio, count, decimals)
    if regions:
        return regions

    # На выцветшей шкале отделяем красные штрихи от общего оттенка стекла.
    # Эта копия нужна только детектору. Барабаны по-прежнему читаем с оригинала.
    return _views(_faded_red(corrected), ratio, count, decimals)


def _faded_red(corrected):
    light = corrected.min(axis=2).astype(np.float32)
    background = cv2.GaussianBlur(light, (51, 51), 12)
    contrast = 162 + 0.26 * (background - 162) + 1.4 * (light - background)
    delta = cv2.subtract(corrected[:, :, 2], corrected[:, :, 1], dtype=cv2.CV_32F)
    tint = cv2.GaussianBlur(delta, (61, 61), 19)
    strength = cv2.GaussianBlur(np.abs(delta), (47, 47), 12)
    red = np.maximum(0, delta - 0.8 * tint - 4) * 65 / (strength + 16)
    return np.clip(np.stack([contrast, contrast, contrast + red], axis=2), 0, 255).astype(np.uint8)


def _extra_cell(heats, left, right, count, decimals):
    """Лишнее окошко видно на двух картах или в составе целого более длинного ряда."""
    step = (right - left) / count
    radius = round(np.linalg.norm(step) * 0.24)
    for center, start, end, extra in (
        (left - step / 2, left - step, right, 0),
        (right + step / 2, left, right + step, 1),
    ):
        votes = 0
        for heat in heats:
            if _window(heat, center, radius).sum(axis=2).max(initial=0) < 0.5:
                continue
            votes += 1
            if votes >= 2 or _complete(heat, start, end, count + 1, decimals + extra):
                return True
    return False


def _views(corrected, ratio, count, decimals):
    maps = [_centers(corrected, side) for side in (192, 256, 352, 448, 576, 720)]
    regions = []
    # Объединяем карты центров для обычного, близкого и удалённого счётчика.
    groups = (maps[1:5], maps[:3], maps[3:])
    heats = [cv2.GaussianBlur(np.mean(group, axis=0), (5, 5), 1.0) for group in groups]
    for heat in heats:
        endpoints = _locate(heat, count, decimals)
        if endpoints is None:
            continue
        if np.linalg.norm(endpoints[1] - endpoints[0]) < 11 * ratio * count:
            # При меньшем шаге в исходном кадре расходятся даже чтения 0 и 8.
            continue
        if _extra_cell(heats, *endpoints, count, decimals):
            raise _UnclearLayout
        if regions:
            pitch = np.linalg.norm(regions[0][1] - regions[0][0]) / count
            if max(np.linalg.norm(a - b) for a, b in zip(endpoints, regions[0])) > 0.5 * pitch:
                raise _UnclearLayout
        regions.append(endpoints)
    return [(left / ratio, right / ratio) for left, right in regions]


def _normalize(batch):
    lo, hi = np.percentile(batch, [1, 99], axis=(1, 2), keepdims=True)
    return np.clip((batch - lo) / np.maximum(hi - lo, 1), 0, 1).astype(np.float32)[:, None]


def _probabilities(gray, left, right, count, pitch=32):
    # VisionState читает отдельный барабан и тот же разряд с половинками соседних.
    # Меняем высоту рамки и проверяем, остаётся ли одна и та же цифра на каждом месте.
    step = (right - left) / count
    # Шаг между центрами на выпрямленной полосе. При шаге больше 32
    # в ячейку шириной 32 попадёт меньше перегородок между барабанами.
    pad = (64 - pitch) // 2
    target = np.float32([[pad, 0], [pad, 47], [pad + pitch * count, 0]])
    heights = (1.12, 1.35, 1.60) if pitch == 32 else (1.5, 1.8, 2.1)
    crops = []
    for height in heights:
        up = np.array([step[1], -step[0]]) * height * 0.5
        src = np.float32([left + up, left - up, right + up])
        line = cv2.warpAffine(
            gray, cv2.getAffineTransform(src, target), (pitch * count + 2 * pad, 48), borderMode=cv2.BORDER_REPLICATE
        )
        crops.extend(line[:, x : x + 64] for x in range(0, count * pitch, pitch))
    context = np.stack(crops)
    cells = context[:, :, 16:48]
    # У пустого окна контрастная рамка. Без штрихов в середине нельзя
    # подтвердить даже наличие разряда, поэтому не выдаём и подсказку.
    if cells.std(axis=(1, 2)).min() < 5 or cells[:, 10:38, 7:25].std(axis=(1, 2)).min() < 5:
        return None
    logits = _session("wheels-v3.onnx").run(
        ["logits"], {"cells": _normalize(cells), "context": _normalize(context)}
    )[0]
    probs = np.exp(logits - logits.max(axis=1, keepdims=True))
    return (probs / probs.sum(axis=1, keepdims=True)).reshape(3, count, 100)


def _scores(probs):
    # Сто положений по кругу. Оценка 9,9 расположена рядом с нулём.
    # Ровно половину между соседними цифрами не засчитываем ни одной из них.
    bins = np.roll(probs, 4, axis=-1).reshape(*probs.shape[:2], 10, 10)
    return bins[:, :, :, :9].sum(axis=-1)


def _consensus(probs):
    scores = _scores(probs)
    digits = scores.argmax(axis=-1)
    if not np.all(digits == digits[0]):
        return None
    certainties = scores.max(axis=-1)
    confidence = certainties.mean(axis=0).min()
    if confidence < 0.85 or certainties.min() < 0.72 or certainties.mean() < 0.93:
        return None
    return "".join(map(str, digits[0])), round(float(confidence), 5)


def _offsets(probs):
    # При смещении на 3–5 десятых шага видны части двух соседних цифр.
    # Даже уверенная оценка положения не снимает вопрос, какую из них записать.
    offset = np.abs((probs.argmax(axis=-1) + 5) % 10 - 5)
    return np.median(offset, axis=0)


def _review_hint(views, digits=None):
    """Маска для сверки по фото. Никогда не подставляем её в показание."""
    probs = np.concatenate(views)
    unclear = _offsets(probs) >= 3
    if digits is None:
        scores = _scores(probs)
        choices = scores.argmax(axis=-1)
        confidence = scores.max(axis=-1)
        unclear |= (choices != choices[0]).any(axis=0)
        unclear |= (confidence.min(axis=0) < .90) | (confidence.mean(axis=0) < .96)
        if unclear.sum() > 2 or (~unclear).sum() < 4:
            return None
        digits = choices[0]
    if not unclear.any():
        return None
    return "".join("?" if skip else str(d) for d, skip in zip(digits, unclear))


def _tall_reading(gray, regions, count, views):
    """Для высоких цифр проверяем две ширины и три высоты на каждой найденной оси."""
    original = np.concatenate(views)
    offsets = _offsets(original)
    if np.any(offsets >= 4):
        return None
    prior = _scores(original).mean(axis=0)
    tall = []
    digits, confidence = None, 1.0
    for left, right in regions:
        for pitch in (40, 44):
            probs = _probabilities(gray, left, right, count, pitch)
            answer = _consensus(probs) if probs is not None else None
            if not answer or (digits is not None and answer[0] != digits):
                return None
            digits = answer[0]
            confidence = min(confidence, answer[1])
            tall.append(probs)
    # Не заменяем хорошо различимый разряд первого чтения. Барабан
    # вблизи середины перехода хотя бы в одном режиме оставляем человеку.
    conflict = (prior.argmax(axis=1) != list(map(int, digits))) & (prior.max(axis=1) >= .72)
    offsets = np.maximum(offsets, _offsets(np.concatenate(tall)))
    if conflict.any() or np.any(offsets >= 4):
        return None
    hint = "".join("?" if shift >= 3 else d for d, shift in zip(digits, offsets))
    return WheelReading(digits, confidence, hint if "?" in hint else None)


def read_wheels(image, whole, decimals):
    """Обрабатываем только размеры, представленные при обучении детектора."""
    if (whole, decimals) not in {(4, 3), (5, 3), (6, 3), (5, 2), (5, 1), (6, 1)}:
        return None
    h, w = image.shape[:2]
    if min(h, w) < 14 or max(h, w) / min(h, w) > 12:
        return None
    red = cv2.subtract(image[:, :, 2], image[:, :, 1])
    if np.count_nonzero(red > 15) < 40:
        return None
    count = whole + decimals
    try:
        regions = _regions(image, count, decimals)
    except _UnclearLayout:
        return None
    if not regions:
        return None
    gray = image.min(axis=2)
    answers, views = [], []
    for region in regions:
        probs = _probabilities(gray, *region, count)
        if probs is None:
            continue
        views.append(probs)
        answer = _consensus(probs)
        if answer:
            answers.append((*answer, probs))
    if not answers:
        if len(views) != len(regions):
            return None
        reading = _tall_reading(gray, regions, count, views)
        if reading:
            return reading
        hint = _review_hint(views)
        return WheelReading(None, None, hint) if hint else None
    if len({digits for digits, _, _ in answers}) != 1:
        return None
    digits, confidence, _ = min(answers, key=lambda answer: answer[1])
    return WheelReading(digits, confidence, _review_hint([p for _, _, p in answers], digits))
