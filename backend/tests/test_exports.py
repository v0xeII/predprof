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


HEADERS = ["Дата", "Заводской номер", "Ресурс", "Место установки", "Владелец", "Единица",
           "Распознано", "Показание", "Расход", "Ручной ввод", "Комментарий", "Аномалии", "Биллинг"]


def test_columns_and_precision_for_mixed_resources():
    rows = make_rows(2)
    rows[0].update(recognized_value=1.2, final_value=0, decimal_digits=4, consumption_delta=0.0007)
    rows[1].update(meter_type="electricity", unit="кВт·ч", serial_number="000210", decimal_digits=0,
                   final_value=230, consumption_delta=45, is_manual_override=False, manual_comment=None,
                   anomalies=[], billing_status="sent")
    csv_file = export_history(iter(rows), "csv")
    headings, water, power = csv.reader(StringIO(csv_file.decode("utf-8-sig")), delimiter=";")
    assert headings == HEADERS
    assert water[:6] == ["2026-01-01", "000123", "Вода", 'Дом "А"; подъезд 1', "Тестовый пользователь", "м³"]
    assert water[6:10] == ["1.2000", "0.0000", "0.0007", "Да"]
    assert water[11:] == ["Скачок / Интервал", "pending"]
    assert power[1:3] == ["000210", "Электроэнергия"]
    assert power[5:] == ["кВт·ч", "", "230", "45", "Нет", "", "", "sent"]
    book = load_workbook(BytesIO(export_history(iter(rows), "xlsx")))
    sheet = book.active
    assert sheet.title == "Показания" and sheet.freeze_panes == "A2"
    assert [cell.value for cell in sheet[1]] == HEADERS
    assert [cell.value for cell in sheet[2][6:9]] == [1.2, 0, 0.0007]
    assert all(cell.data_type == "n" and cell.number_format == "0.0000" for cell in sheet[2][6:9])
    assert sheet["H3"].value == 230 and sheet["H3"].number_format == "0"
    assert sheet["L2"].value == "Скачок / Интервал" and sheet["M3"].value == "sent"
    book.close()


def test_user_text_never_becomes_a_formula():
    row, = make_rows(1)
    row.update(serial_number=" +123", location="-1", owner_name="@test", manual_comment="    =1+1")
    data = export_history([row], "csv")
    _, cells = csv.reader(StringIO(data.decode("utf-8-sig")), delimiter=";")
    assert [cells[i] for i in [1, 3, 4, 10]] == ["' +123", "'-1", "'@test", "'    =1+1"]
    book = load_workbook(BytesIO(export_history([row], "xlsx")))
    assert [book.active[2][i].value for i in [1, 3, 4, 10]] == [" +123", "-1", "@test", "    =1+1"]
    assert all(cell.data_type != "f" for cell in book.active[2])
    book.close()
