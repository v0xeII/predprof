"""Пересчитать результаты BE-03 из CSV evaluate_water.py без фотографий и загрузки модели."""
import argparse
import csv
import math
import re
import statistics
from collections import Counter
from decimal import Decimal
from pathlib import Path

from evaluate_water import FIELDS, STEP, review_hint


def _reading(text):
    if not re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,3})?", text):
        raise ValueError("Ожидается число для шкалы 5 + 3.")
    return Decimal(text)


def _ratio(n, total):
    percent = f"{100 * n / total:.1f}".replace(".", ",")
    return f"{n} из {total} ({percent} %)"


def _seconds(value):
    return f"{value:.2f}".replace(".", ",") + " с"


def summarize(stream, *, start=None, count=None):
    rows = csv.reader(stream)
    if next(rows, []) != list(FIELDS):
        raise ValueError("Нужен CSV с результатами evaluate_water.py и исходным заголовком.")
    totals, hints = Counter(), Counter()
    seen, timings = set(), []
    skipped = {"other_precision", "file_too_large", "unsupported_image", "validation_error"}
    for number, row in enumerate(rows, 2):
        try:
            index, sample, expected, received, verdict, _, seconds, hint = row
            index, sample = int(index), int(sample)
            if start is None:
                start = index
            if index < 1 or index != start + len(seen) or sample in seen:
                raise ValueError("Пропущена строка или повторяется снимок.")
            seen.add(sample)
            if verdict in skipped:
                if received or hint or seconds:
                    raise ValueError("У пропущенного снимка есть результат.")
                if verdict == "other_precision":
                    if not re.fullmatch(r"[0-9]{1,5}\.[0-9]{4,20}", expected):
                        raise ValueError("Проверьте точность пропущенного показания.")
                    value = Decimal(expected)
                    if abs(value - value.quantize(STEP)) <= Decimal("0.00000001"):
                        raise ValueError("Точность позволяет сверить показание.")
                totals[verdict] += 1
                continue
            target = _reading(expected)
            answer = _reading(received) if received else None
            actual = "manual" if answer is None else "match" if answer == target else "mismatch"
            if verdict != actual:
                raise ValueError("Статус расходится с эталоном и ответом.")
            elapsed = float(seconds)
            if not math.isfinite(elapsed) or elapsed < 0:
                raise ValueError("Некорректное время обработки.")
            timings.append(elapsed)
            if hint:
                if not re.fullmatch(r"[0-9?]{8}", hint) or "?" not in hint:
                    raise ValueError("Некорректная маска разрядов.")
                mask = hint.replace("?", "[0-9]")
                if answer is not None and not re.fullmatch(mask, f"{answer:09.3f}".replace(".", "")):
                    raise ValueError("Цифры подсказки расходятся с ответом.")
                review_hint(hints, verdict, target, hint)
            totals[verdict] += 1
            if actual == "mismatch":
                totals["whole"] += int(int(target) != int(answer))
                totals["litre"] += int(abs(answer - target) == STEP)
        except ValueError as exc:
            raise ValueError(f"Строка CSV {number}. {exc}") from exc
    if not seen or (count is not None and count != len(seen)):
        raise ValueError(f"Проверьте размер выборки. В файле {len(seen)} снимков.")
    correct, wrong, manual = totals["match"], totals["mismatch"], totals["manual"]
    lines = [f"Строки набора с {start} по {start + len(seen) - 1}. Уникальных снимков — {len(seen)}."]
    lines.extend(f"Пропущено по причине {key} — {totals[key]}." for key in sorted(skipped) if totals[key])
    if not timings:
        return "\n".join([*lines, "Для шкалы 5 + 3 подходящих снимков нет."])
    lines.append(f"Точные совпадения среди всех подходящих снимков — {_ratio(correct, len(timings))}.")
    if correct + wrong:
        lines.append(f"Точные совпадения среди ответов с числом — {_ratio(correct, correct + wrong)}.")
    else:
        lines.append("Все показания требуют проверки, числовых ответов нет.")
    lines.append(f"Ручной ввод — {_ratio(manual, len(timings))}. Расхождения — {_ratio(wrong, len(timings))}.")
    if wrong:
        lines.append(f"Только дробная часть — {wrong - totals['whole']}. Различается целая часть — {totals['whole']}. "
                     f"Разница ровно один литр — {totals['litre']}.")
    lines.append(f"Частичных подсказок — {hints['manual']}, с верными видимыми цифрами — {hints['all_shown_match']}.")
    if hints["shown"]:
        lines.append(f"Видимые цифры совпали в {hints['shown'] - hints['errors']} из {hints['shown']} позиций. "
                     f"Скрытых позиций — {8 * hints['manual'] - hints['shown']}.")
    lines.append(f"Верных ответов с подсветкой — {hints['match']}, ошибочных — {hints['mismatch']}.")
    if wrong:
        lines.append(f"Подсветка указала на все расхождения в {hints['all_errors_marked']} из {wrong} ошибок.")
    time = f"Время обработки кадра, медиана {_seconds(statistics.median(timings))}"
    if len(timings) > 1:
        p95 = statistics.quantiles(timings, n=100, method="inclusive")[94]
        time += f", 95-й процентиль {_seconds(p95)}"
    return "\n".join([*lines, time + "."])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results", type=Path, help="Сохранённый CSV со столбцом digit_hint")
    parser.add_argument("--start", type=int, help="Ожидаемая первая строка набора")
    parser.add_argument("--count", type=int, help="Ожидаемое число строк набора")
    args = parser.parse_args()
    try:
        with args.results.open(encoding="utf-8-sig", newline="") as stream:
            print(summarize(stream, start=args.start, count=args.count))
    except (OSError, ValueError, csv.Error) as error:
        parser.error(str(error))
