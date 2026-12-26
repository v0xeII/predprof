"""Обучение детектора табло на рисунках. Фотографии и сеть не используются."""

import argparse
import random as rng
import sys
import time
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.services.wheels import features

rand = rng.randint
u = rng.uniform


def gray(lo, hi):
    return (rand(lo, hi),) * 3


def word(length=8):
    return "".join(rng.choices("0123456789", k=length))


@lru_cache(maxsize=256)
def glyph(digit, font, bold):
    width, h = cv2.getTextSize("0", font, 2.0, bold)[0]
    shape = np.ones((h + 12, width + 12), np.uint8) * 255
    cv2.putText(shape, digit, (6, h + 6), font, 2.0, 0, bold, cv2.LINE_AA)
    y, x = np.where(shape < 230)
    return 255 - shape[y.min() : y.max() + 1, x.min() : x.max() + 1]


def scene(size=160):
    """Рисуем шкалу на фоне корпуса, посторонних надписей, пятен и циферблатов."""
    s = 300
    color = gray(176, 252)
    ink = gray(3, 70)
    red = (rand(12, 118), rand(12, 110), rand(104, 239))
    frame = np.full((s, s, 3), gray(20, 200), np.uint8)
    mask = np.zeros((s, s), np.uint8)
    center = (rand(120, 180), rand(120, 180))
    base = rand(103, 250)
    for width in (0, 4, 17):
        cv2.circle(frame, center, base - width, color if width == 17 else rng.choice([red, ink, color]), -1)
    for _ in range(rand(2, 8)):
        p = rand(0, s), rand(0, s)
        r = rand(8, 41)
        cv2.circle(frame, p, r, rng.choice([ink, red, color]), rand(-1, 2))
        cv2.line(frame, p, (p[0] + r, p[1] + rand(-r, r)), red, rand(1, 3))
    if rng.random() < 0.6:
        x, y = rand(0, 193), rng.choice([62, 187])
        for a in range(60):
            if rng.random() > 0.5:
                cv2.line(frame, (x + a * 2, y), (x + a * 2, y + 20), ink, 1)
        cv2.putText(frame, word(9), (x, y + 37), 0, 0.66, ink, 1, cv2.LINE_AA)
    for _ in range(rand(4, 13)):
        text = rng.choice(
            [word(rand(4, 12)), "B15", "V-", "M3", "230V", "Qn 1.5", "90 C", "H / V", "AB3" + word(4)]
        )
        cv2.putText(
            frame,
            text,
            (rand(-55, 250), rand(5, 300)),
            rand(0, 4),
            u(0.35, 1.4),
            rng.choice([red, ink, ink, ink]),
            rand(1, 2),
            cv2.LINE_AA,
        )

    if u(0, 1) > 0.09:
        whole, frac = rng.choice([(5, 3)] * 5 + [(4, 3), (6, 3), (5, 2), (6, 1), (5, 1)])
        count = whole + frac
        pitch = 26
        x, y = 150 - count * 13, rand(120, 147)
        h = rand(26, 48)
        negative = rng.random() < 0.4
        gap = rng.choice([0, 1, 2, 4, 6, 8])
        red_bg = negative or rng.random() < 0.35
        border = rand(0, 4)
        cv2.rectangle(
            frame,
            (x - border, y - border),
            (x + count * pitch + border, y + h + border),
            rng.choice([color, color, ink, ink, gray(65, 185)]),
            -1,
        )
        font, bold = rng.choice([0, 2, 3, 4, 5]), rand(2, 5)
        dh = int(h * u(0.56, 0.89))
        dw = min(int(pitch * u(0.32, 0.64)), pitch - gap - 2, int(dh * 0.71))
        dy = rand(-3, 3)
        face = rng.choice([color, gray(140, 253)]) if not negative else ink
        strokes = rng.random() < 0.25
        for k, digit in enumerate(word(count)):
            left = x + k * pitch
            background, fg = (ink, color) if negative else (face, ink)
            if k >= whole:
                background, fg = (red, color) if red_bg else (color, red)
            cell = frame[y : y + h, left + gap // 2 : left + pitch - (gap + 1) // 2]
            cell[:] = background
            left_margin = (cell.shape[1] - dw) // 2
            top = max(0, min(h - dh, (h - dh) // 2 + dy + rand(-1, 1)))
            inked = cv2.resize(glyph(digit, font, bold), (dw, dh), interpolation=cv2.INTER_AREA)
            cell[top : top + dh, left_margin : left_margin + dw] = np.asarray(background) + inked[
                :, :, None
            ].astype(np.float32) / 255 * (np.asarray(fg) - np.asarray(background))
            if strokes:
                line = rand(0, 5)
                for pos in range(line, h, 8):
                    cell[pos, -2:] = fg
            if gap and rng.random() < 0.55:
                cv2.rectangle(frame, (left, y), (left + pitch - 1, y + h - 1), gray(50, 180), 1)
            mask[y : y + h, left : left + pitch] = 3
            cv2.ellipse(
                mask,
                (left + pitch // 2, y + h // 2),
                (8, round(h * 0.30)),
                0,
                0,
                360,
                1 if k < whole else 2,
                -1,
            )
        if rng.random() < 0.5:
            cv2.circle(frame, (x + whole * pitch, y + h + 3), 3, red, -1)

    size_factor = u(0.33, 0.71)
    angle = rng.choice([0, 90, 180, 270]) + u(-24, 24)
    mat = cv2.getRotationMatrix2D((150, 150), angle, size_factor)
    offset = max(4, int((size - 242 * size_factor) * 0.5))
    mat[:, 2] += [size // 2 - 150 + rand(-offset, offset), size // 2 - 150 + rand(-offset, offset)]
    frame = cv2.warpAffine(frame, mat, (size, size), borderMode=cv2.BORDER_REPLICATE)
    mask = cv2.warpAffine(mask, mat, (size, size), flags=cv2.INTER_NEAREST)

    light = cv2.resize(np.random.uniform(0.60, 1.45, (3, 3)).astype(np.float32), (size, size))
    gain = light[:, :, None] * np.random.uniform(0.73, 1.25, 3).astype(np.float32)
    result = frame.astype(np.float32) * gain * u(0.48, 1.12) + u(-28, 33)
    result += np.random.normal(0, u(0, 9), frame.shape).astype(np.float32)
    photo = cv2.GaussianBlur(np.clip(result, 0, 255).astype(np.uint8), (5, 5), u(0.15, 0.95))
    return photo, mask


def block(cin, cout, stride=1):
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, stride, 1, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True)
    )


class Windows(nn.Module):
    """Различаем фон, центры целых и дробных разрядов и остальную часть шкалы."""

    def __init__(self):
        super().__init__()
        self.low = nn.Sequential(block(3, 12, 2), block(12, 12))
        self.mid = nn.Sequential(block(12, 20, 2), block(20, 20))
        self.high = nn.Sequential(block(20, 32, 2), block(32, 36), block(36, 36))
        self.merge = nn.Sequential(block(56, 24), block(24, 16))
        self.head = nn.Sequential(block(28, 12), nn.Conv2d(12, 4, 1))

    def forward(self, inputs):
        x = self.low(inputs)
        y = self.mid(x)
        z = self.high(y)
        y = self.merge(torch.cat([y, F.interpolate(z, scale_factor=2)], 1))
        return self.head(torch.cat([x, F.interpolate(y, scale_factor=2)], 1))


def batch(n):
    rows = [scene() for _ in range(n)]
    images = torch.from_numpy(np.stack([features(row[0]) for row in rows]))
    labels = torch.from_numpy(np.stack([row[1][::2, ::2] for row in rows]))
    return images, labels.long()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steps", type=int, default=2800)
    parser.add_argument("--out", type=Path, default=Path("row.onnx"))
    opts = parser.parse_args()
    if opts.steps < 20:
        parser.error("Нужно не менее 20 шагов обучения.")
    cv2.setNumThreads(1)
    torch.set_num_threads(3)
    rng.seed(593)
    np.random.seed(593)
    torch.manual_seed(593)
    net = Windows().to(memory_format=torch.channels_last).train()
    optimizer = torch.optim.AdamW(net.parameters(), lr=0.003)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(
        optimizer, max_lr=0.004, total_steps=opts.steps, pct_start=0.09
    )
    start = time.monotonic()
    weights = torch.tensor([1.0, 6.0, 9.0, 2.0])
    for step in range(1, opts.steps + 1):
        inputs, target = batch(10)
        logits = net(inputs.to(memory_format=torch.channels_last))
        loss = F.cross_entropy(logits, target, weights)
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        scheduler.step()
        if step in (1, 20) or step % 100 == 0:
            with torch.no_grad():
                a = logits.argmax(1) > 0
                b = target > 0
                score = (a & b).sum() / (a | b).sum().clamp(min=1)
            print(
                step, f"loss {loss.item():.4f} IoU {score:.2f} {time.monotonic() - start:.1f} c", flush=True
            )
        if step % 400 == 0 or step == opts.steps:
            net.eval()
            torch.onnx.export(
                net,
                torch.zeros((1, 3, 256, 256)),
                opts.out,
                dynamo=False,
                opset_version=17,
                input_names=["frame"],
                output_names=["scores"],
                dynamic_axes={"frame": {2: "height", 3: "width"}, "scores": {2: "h", 3: "w"}},
            )
            net.train()


if __name__ == "__main__":
    main()
