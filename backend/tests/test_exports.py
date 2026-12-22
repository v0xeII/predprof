import csv
from io import BytesIO, StringIO

import pytest
from openpyxl import load_workbook

from app.services.exports import export_history


def make_rows(n):
    return [dict(reading_id=i, reading_date="2026-01-01T12:00:00Z", serial_number="000123",
                 meter_type="water", location='Дом "А"; подъезд 1', owner_name="Тестовый пользователь",
                 recognized_value=None, final_value=0, consumption_delta=None, is_manual_override=True,
                 manual_comment="=42\nвторая строка", anomalies=["Скачок", "Интервал"], billing_status="pending",
                 decimal_digits=3, unit="м³") for i in range(n)]


@pytest.mark.parametrize("count", [0, 1, 51])
def test_csv(count):
    data = export_history(make_rows(count), "csv")
    assert data.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(StringIO(data.decode("utf-8-sig")), delimiter=";"))
    assert len(rows) == count + 1
    for row in rows[1:]:
        assert row[1] == "000123" and row[3] == 'Дом "А"; подъезд 1'
        assert row[6:9] == ["", "0.000", ""]
        assert row[10] == "'=42\nвторая строка"
        assert "Скачок" in row[11] and "Интервал" in row[11]


@pytest.mark.parametrize("count", [0, 1, 51])
def test_xlsx(count):
    book = load_workbook(BytesIO(export_history(make_rows(count), "xlsx")))
    sheet = book.active
    assert sheet.max_row == count + 1
    for row in sheet.iter_rows(min_row=2):
        assert row[1].value == "000123" and row[1].data_type == "s"
        assert row[6].value is row[8].value is None
        assert row[7].value == 0 and row[7].number_format == "0.000"
        assert row[10].value == "=42\nвторая строка" and row[10].data_type == "s"
    book.close()


def test_invalid_format():
    with pytest.raises(ValueError):
        export_history([], "pdf")
