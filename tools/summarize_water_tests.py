"""Проверки повторной сверки BE-03. Все строки и показания вымышленные."""
import csv
import io
import unittest

from evaluate_water import FIELDS
from summarize_water import summarize


def results(*rows):
    stream = io.StringIO()
    writer = csv.writer(stream)
    writer.writerow(FIELDS)
    writer.writerows(rows)
    stream.seek(0)
    return stream


ZERO = (145, 1, "0.000", "0.000", "match", 0.95, 1.0, "")
ERROR = (146, 2, "12.346", "12.345", "mismatch", 0.92, 3.0, "0001234?")
MANUAL = (147, 3, "21.090", "", "manual", "", 4.0, "0002108?")
SKIP = (148, 4, "22.1123", "", "other_precision", "", "", "")


class WaterReportTests(unittest.TestCase):
    def test_denominators_hints_and_elapsed_time(self):
        text = summarize(results(ZERO, ERROR, MANUAL, SKIP), start=145, count=4)
        self.assertIn("1 из 3 (33,3", text)
        self.assertIn("1 из 2 (50,0", text)
        self.assertIn("other_precision — 1", text)
        self.assertIn("целая часть — 0", text)
        self.assertIn("ровно один литр — 1", text)
        self.assertIn("медиана 3,00 с", text)
        self.assertIn("95-й процентиль 3,90 с", text)
        self.assertIn("Видимые цифры совпали в 6 из 7", text)
        self.assertIn("все расхождения в 1 из 1", text)

    def test_all_refusals_and_empty_accepted_group(self):
        text = summarize(results(MANUAL))
        self.assertIn("0 из 1 (0,0", text)
        self.assertIn("числовых ответов нет", text)
        self.assertIn("медиана 4,00 с", text)
        self.assertNotIn("процентиль", text)
        self.assertIn("подходящих снимков нет", summarize(results(SKIP)))

    def test_fractional_difference_and_change_of_whole_part(self):
        extra = (147, 3, "9.999", "10.000", "mismatch", 0.96, 0.5, "")
        text = summarize(results(ERROR, extra))
        self.assertIn("Только дробная часть — 1", text)
        self.assertIn("целая часть — 1", text)
        self.assertIn("ровно один литр — 2", text)
        with self.assertRaises(ValueError):
            summarize(results((148, 4, "22.112", *SKIP[3:])))

    def test_rejects_empty_incomplete_or_repeated_rows(self):
        for stream in (results(), results(ZERO, MANUAL), results(ZERO, ZERO),
                       results(ZERO, (146, 1, *ERROR[2:]))):
            with self.assertRaises(ValueError):
                summarize(stream)
        with self.assertRaises(ValueError):
            summarize(results(ZERO), start=146)
        with self.assertRaises(ValueError):
            summarize(results(ZERO), start=145, count=2)

    def test_wrong_schema_or_totals_are_reported(self):
        with self.assertRaises(ValueError):
            summarize(io.StringIO("photo_name,value\na.jpg,10\n"))
        for key, value in (("result", "manual"), ("result", "unknown"), ("seconds", "-1"),
                           ("seconds", "NaN"), ("received", "12.346"), ("digit_hint", "012?"),
                           ("digit_hint", "0002234?"), ("expected", "inf"), ("received", "12.3456")):
            row = list(ERROR)
            row[FIELDS.index(key)] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                summarize(results(row))


if __name__ == "__main__":
    unittest.main()
