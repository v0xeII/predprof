"""Локальная реализация выгрузки BE-06 для разработки без установщика."""
import csv
from io import BytesIO, StringIO

from openpyxl import Workbook

COLUMNS = ("Дата", "Заводской номер", "Ресурс", "Место установки", "Владелец", "Единица",
           "Распознано", "Показание", "Расход", "Ручной ввод", "Комментарий", "Аномалии", "Биллинг")


def values(row):
    return [row["reading_date"][:10], row["serial_number"],
            "Вода" if row["meter_type"] == "water" else "Электроэнергия",
            row["location"], row["owner_name"], row["unit"], row["recognized_value"],
            row["final_value"], row["consumption_delta"], "Да" if row["is_manual_override"] else "Нет",
            row["manual_comment"], " / ".join(row["anomalies"]), row["billing_status"]]


def csv_value(value, digits):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    if isinstance(value, (int, float)):
        return f"{value:.{digits}f}"
    return value


def export_history(rows, format):
    if format == "csv":
        text = StringIO(newline="")
        writer = csv.writer(text, delimiter=";")
        writer.writerow(COLUMNS)
        for row in rows:
            writer.writerow(csv_value(v, row["decimal_digits"]) for v in values(row))
        return text.getvalue().encode("utf-8-sig")
    if format != "xlsx":
        raise ValueError("Поддерживаются только CSV и XLSX")
    book = Workbook()
    sheet = book.active
    sheet.title = "Показания"
    sheet.freeze_panes = "A2"
    sheet.append(COLUMNS)
    for index, row in enumerate(rows, 2):
        digits = row["decimal_digits"]
        for col, value in enumerate(values(row), 1):
            cell = sheet.cell(index, col, value)
            if isinstance(value, str):
                cell.data_type = "s"
            elif value is not None:
                cell.number_format = "0" + ("." + "0" * digits if digits else "")
    output = BytesIO()
    book.save(output)
    return output.getvalue()
