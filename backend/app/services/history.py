import json
from itertools import groupby

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.dates import moscow_day
from app.models import READING_ORDER, Anomaly, Reading
from app.services.anomalies import analyze
from app.services.notifications import notify_anomaly


def evaluate(rows, settings):
    inputs = [{"id": row.id, "reading_date": moscow_day(row.reading_date), "final_value": row.final_value,
               "allow_decrease": row.allow_decrease} for row in rows]
    rules = {key: getattr(settings, key) for key in
             ("max_growth_percent", "min_interval_days", "max_interval_days")}
    results = analyze(inputs, rules)
    if [r["reading_id"] for r in results] != [row.id for row in rows]:
        raise ValueError("Анализатор вернул метки для другой истории")
    return results


def apply_result(db, reading, result, *, notify=False):
    reading.consumption_delta = result["consumption_delta"]
    existing = {mark.anomaly_type: mark for mark in reading.anomalies}
    for data in result["anomalies"]:
        kind = data["anomaly_type"]
        mark = existing.pop(kind, None)
        if mark is None:
            mark = Anomaly(meter_id=reading.meter_id, anomaly_type=kind)
            reading.anomalies.append(mark)
        mark.severity = data["severity"]
        mark.message = data["message"]
        mark.details_json = json.dumps(data["details"], ensure_ascii=False)
        if notify:
            notify_anomaly(db, reading.meter, reading, mark.message, mark.severity)
    for old in existing.values():
        reading.anomalies.remove(old)


def recalculate(db, settings):
    query = (select(Reading).options(selectinload(Reading.anomalies))
             .order_by(Reading.meter_id, *READING_ORDER))
    for _, group in groupby(db.scalars(query), key=lambda row: row.meter_id):
        rows = list(group)
        for reading, result in zip(rows, evaluate(rows, settings), strict=True):
            apply_result(db, reading, result)
