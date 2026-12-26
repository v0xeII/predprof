import re
from typing import Literal

from fastapi import APIRouter, Response
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app import schemas
from app.dates import moscow_day
from app.dependencies import Admin, Current, DB, ObjectId
from app.meters import get_meter
from app.models import NEWEST_FIRST, BillingLog, Meter, Reading, User
from app.services.billing import public_log
from app.services.exports import export_history

router = APIRouter(tags=["Отчёты"])
Format = Literal["csv", "xlsx"]
INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def report_rows(db, meter_id=None, *, for_download=False):
    query = (select(Reading, Meter, User.full_name)
             .join(Meter, Reading.meter_id == Meter.id).join(User, Meter.user_id == User.id)
             .options(selectinload(Reading.anomalies))
             .order_by(*NEWEST_FIRST))
    if meter_id is not None:
        query = query.where(Meter.id == meter_id)
    for reading, meter, owner in db.execute(query):
        stamp = moscow_day(reading.reading_date) if for_download else schemas.as_utc(reading.reading_date)
        yield {
            "reading_id": reading.id, "reading_date": stamp.isoformat(),
            "serial_number": meter.serial_number, "location": meter.location, "meter_type": meter.meter_type,
            "owner_name": owner, "decimal_digits": meter.decimal_digits,
            "unit": "м³" if meter.meter_type == "water" else "кВт·ч",
            "recognized_value": float(reading.recognized_value) if reading.recognized_value is not None else None,
            "final_value": float(reading.final_value),
            "consumption_delta": float(reading.consumption_delta) if reading.consumption_delta is not None else None,
            "is_manual_override": reading.is_manual_override, "manual_comment": reading.manual_comment,
            "anomalies": [item.message for item in reading.anomalies], "billing_status": reading.billing_status,
        }


@router.get("/admin/reports/summary", response_model=schemas.Summary)
def summary(db: DB, admin: Admin):
    rows = list(report_rows(db))
    return {
        "total_meters": db.scalar(select(func.count(Meter.id))), "total_readings": len(rows),
        "total_anomalies": sum(len(r["anomalies"]) for r in rows),
        "manual_overrides": sum(r["is_manual_override"] for r in rows),
        "billing_sent": sum(r["billing_status"] == "sent" for r in rows), "rows": rows,
    }


def xlsx_row(row):
    # Вставленный из документа текст может содержать недопустимые в XML символы.
    clean = {key: INVALID_XML.sub(" ", value) if isinstance(value, str) else value
             for key, value in row.items()}
    clean["anomalies"] = [INVALID_XML.sub(" ", message) for message in row["anomalies"]]
    return clean


def download(db, format, name, meter_id=None):
    rows = report_rows(db, meter_id, for_download=True)
    if format == "xlsx":
        rows = map(xlsx_row, rows)
    mime = ("text/csv" if format == "csv" else
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    return Response(content=export_history(rows, format), media_type=mime,
                    headers={"Content-Disposition": f'attachment; filename="{name}.{format}"',
                             "Cache-Control": "private, no-store"})


@router.get("/meters/{meter_id}/export", response_class=Response)
def meter_export(meter_id: ObjectId, format: Format, db: DB, user: Current):
    get_meter(db, user, meter_id)
    return download(db, format, f"meter_{meter_id}", meter_id)


@router.get("/admin/reports/summary/export", response_class=Response)
def summary_export(format: Format, db: DB, admin: Admin):
    return download(db, format, "summary")


@router.get("/admin/billing-logs", response_model=list[schemas.BillingLogOut])
def logs(db: DB, admin: Admin):
    return [public_log(row) for row in db.scalars(select(BillingLog).order_by(BillingLog.id.desc()))]
