"""Синтетические снимки без персональных данных. Запуск из backend через python samples.py."""
import math
from pathlib import Path

import cv2
import numpy as np


def label(frame, text, center, size, color, weight=2, font=cv2.FONT_HERSHEY_SIMPLEX):
    (w, h), _ = cv2.getTextSize(text, font, size, weight)
    cv2.putText(frame, text, (int(center[0]-w/2), int(center[1]+h/2)), font, size, color, weight, cv2.LINE_AA)


def dials(values=(1.34, 3.46, 4.65, 6.5), *, directions=None, labels=True, hand=True, font=0):
    width = 270 * len(values) + 60
    image = np.full((400, width, 3), (227, 231, 228), np.uint8)
    ink = (50, 49, 37)
    cv2.rectangle(image, (8, 8), (width-9, 391), ink, 5)
    label(image, "kW h", (width/2, 45), .85, ink)
    for i, value in enumerate(values):
        sign = directions[i] if directions else (-1)**i
        center = (165 + i*270, 192)

        def point(mark, radius):
            radians = sign * mark * math.pi/5
            return (round(center[0]+math.sin(radians)*radius), round(center[1]-math.cos(radians)*radius))

        cv2.circle(image, center, 119, (250, 250, 250), -1, cv2.LINE_AA)
        cv2.circle(image, center, 119, ink, 4, cv2.LINE_AA)
        for t in range(50):
            cv2.line(image, point(t/5, 102 if t % 5 == 0 else 108), point(t/5, 112), ink, 2, cv2.LINE_AA)
        if labels:
            for digit in range(10):
                label(image, str(digit), point(digit, 86), .90, ink, font=font)
        if hand:
            cv2.line(image, point(value, -22), point(value, 69), (37, 45, 181), 6, cv2.LINE_AA)
            cv2.circle(image, center, 11, ink, -1, cv2.LINE_AA)
        label(image, "x" + str(10**(len(values)-1-i)), (center[0], 350), .7, ink)
    return image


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


def rolling_counter(offset):
    """Последний барабан идёт от 5 к 6. Полный шаг между цифрами равен 36 пикселям."""
    image = counter("00090305")
    next_image = counter("00090306")
    cell = image[91:127, 284:308]
    strip = np.vstack([cell, next_image[91:127, 284:308]])
    cell[:] = strip[offset : offset + 36]
    return cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 96])[1].tobytes()


def drum(digits, *, fraction=3, divided=False):
    width = 960
    image = np.full((530, width, 3), (208, 211, 207), np.uint8)
    ink = (45, 48, 37)
    cv2.rectangle(image, (14, 14), (945, 515), (98, 102, 95), 7, cv2.LINE_AA)
    for x in (52, 906):
        for y in (54, 474):
            cv2.circle(image, (x, y), 16, (116, 121, 113), -1, cv2.LINE_AA)
            cv2.line(image, (x-8, y+7), (x+8, y-7), ink, 3, cv2.LINE_AA)
    label(image, "WATER  /  DN 15", (480, 86), .86, ink)
    cv2.rectangle(image, (90, 150), (870, 332), ink, -1)
    if divided:
        for i, digit in enumerate(digits):
            x = 120+i*90
            color = ink if i < len(digits)-fraction else (45, 50, 182)
            cv2.rectangle(image, (x, 176), (x+83, 305), color, -1)
            cv2.line(image, (x-3, 174), (x-3, 309), (88, 88, 88), 1)
            label(image, digit, (x+42, 238), 3.6, (248, 248, 248), 6)
    else:
        cv2.rectangle(image, (108, 168), (852, 314), (252, 252, 252), -1)
        label(image, digits, (480, 236), 4, ink, 7)
    label(image, "m3", (480, 394), 1.2, ink)
    label(image, "No. 0240-12", (480, 462), .72, ink)
    return image


def tilted(frame, angle=5):
    h, w = frame.shape[:2]
    matrix = cv2.getRotationMatrix2D((w/2, h/2), angle, .85)
    return cv2.warpAffine(frame, matrix, (w, h), borderValue=(125, 128, 122))


def encode(frame):
    return cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 93])[1].tobytes()


def examples():
    yield "water-100", drum("00100000")
    yield "water-110", drum("00110000")
    yield "water-125", drum("00125000")
    yield "water-two-colors", tilted(drum("00157827", divided=True))
    yield "power-dials-1346", tilted(dials())
    yield "dial-boundary", dials((1.33, 3.45, 4.61, 6.0))
    glare = drum("00157827")
    cv2.ellipse(glare, (435, 235), (165, 94), 11, 0, 360, (255, 255, 255), -1)
    yield "glare", glare


if __name__ == "__main__":
    folder = Path(__file__).resolve().parents[1] / "examples"
    folder.mkdir(exist_ok=True)
    for name, image in examples():
        (folder / f"{name}.jpg").write_bytes(encode(image))
