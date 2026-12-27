"""Сверка с Water Meters Dataset (Roman Kucev). Сеть и рабочая БД не требуются."""

import argparse
import csv
import io
import os
import re
import sys
import time
from collections import Counter
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ("row", "sample_id", "expected", "received", "result", "confidence", "seconds", "digit_hint")
LIMIT = 15 * 1024 * 1024
STEP = Decimal("0.001")


def samples(archive):
    """Порядок авторского data.csv. Координаты окошек из разметки не используются."""
    labels = archive.getinfo("WaterMeters/data.csv")
    if labels.file_size > 4 * 1024 * 1024:
        raise ValueError("Слишком большая таблица разметки")
    with archive.open(labels) as stream:
        table = csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig"))
        for index, row in enumerate(table, 1):
            name = row["photo_name"]
            match = re.fullmatch(r"id_(\d+)_value_[\d_]+\.jpg", name)
            if not match:
                raise ValueError(f"В строке {index} неизвестный формат имени файла")
            yield index, int(match[1]), "WaterMeters/images/" + name, Decimal(row["value"])


def evaluate(archive, start, count):
    from app.errors import ApiError
    from app.services.recognition import Scale, recognize
    from app.services.storage import decode

    # Одинаковая конфигурация для всех кадров, включая трудные случаи.
    scale = Scale("drum", 5, 3, "QA", 1)
    for index, sample_id, key, reference in samples(archive):
        if index < start:
            continue
        if count is not None and index >= start + count:
            break
        # В CSV есть хвосты двоичного представления и отдельные шкалы иной точности.
        expected = reference.quantize(STEP)
        if abs(reference - expected) > Decimal("0.00000001"):
            yield index, sample_id, reference, None, "other_precision", None, None, None
            continue
        t0 = time.perf_counter()
        if archive.getinfo(key).file_size > LIMIT:
            yield index, sample_id, expected, None, "file_too_large", None, None, None
            continue
        try:
            _, image = decode(archive.read(key))
        except ApiError as error:
            yield index, sample_id, expected, None, error.code, None, None, None
            continue
        result = recognize(image, scale)
        elapsed = round(time.perf_counter() - t0, 3)
        verdict = "manual" if result.value is None else "match" if result.value == expected else "mismatch"
        yield index, sample_id, expected, result.value, verdict, result.confidence, elapsed, result.digit_hint


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Оригинальный ZIP с Kaggle")
    parser.add_argument("--start", type=int, default=1, help="Первая строка данных, начиная с 1")
    parser.add_argument("--count", type=int, help="Количество строк, по умолчанию до конца")
    parser.add_argument("--output", type=Path, help="Новый CSV с ответами для сверки")
    args = parser.parse_args()
    if args.start < 1 or (args.count is not None and args.count < 1):
        parser.error("Номер строки и размер выборки должны быть положительными.")
    sys.path.insert(0, str(ROOT / "backend"))
    with TemporaryDirectory(prefix="otschet-eval-") as work, ZipFile(args.archive) as source:
        os.environ.update(DATA_DIR=work, UPLOAD_DIR=str(Path(work) / "uploads"),
                          DATABASE_URL="sqlite:///:memory:", SMTP_HOST="", BILLING_WEBHOOK_URL="")
        totals = Counter()
        hints = Counter()
        with (args.output.open("x", encoding="utf-8-sig", newline="") if args.output else io.StringIO()) as out:
            writer = csv.writer(out)
            writer.writerow(FIELDS)
            for record in evaluate(source, args.start, args.count):
                writer.writerow(record)
                totals[record[4]] += 1
                if record[7]:
                    hints[record[4]] += 1
                if totals.total() % 25 == 0:
                    out.flush()
                    print(f"Проверено {totals.total()} фото. {dict(totals)}", flush=True)
        if not totals:
            parser.error("Выбранный диапазон не содержит фотографий.")
        print(f"Всего {totals.total()}. Совпали {totals['match']}, требуют ручной проверки "
              f"{totals['manual']}, отличаются от разметки {totals['mismatch']}.")
        for reason, n in totals.items():
            if reason not in {"match", "manual", "mismatch"}:
                print(f"Пропущено {n} по причине {reason}")
        print(f"Подсказки для ручного ввода на {hints['manual']} снимках. Сверка отдельных цифр предложена "
              f"для {hints['match']} совпадений и {hints['mismatch']} расхождений.")


if __name__ == "__main__":
    main()
