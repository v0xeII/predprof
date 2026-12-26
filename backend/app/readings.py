from hashlib import sha256
from typing import Literal

from fastapi import APIRouter, Response
from sqlalchemy import select, update
from sqlalchemy.orm import selectinload

from app import schemas
from app.dates import moscow_day
from app.dependencies import Admin, Current, DB, ObjectId
from app.errors import ApiError, not_found
from app.meters import accessible, get_meter
from app.models import NEWEST_FIRST, AnomalySettings, Meter, Notification, Reading, utcnow
from app.photos import get_draft
from app.services import history
from app.services.billing import send_reading_to_billing

router = APIRouter(tags=["Показания"])


@router.get("/settings/anomalies", response_model=schemas.AnomalySettingsOut)
def settings(db: DB, user: Current):
    return db.get(AnomalySettings, 1)


@router.put("/admin/settings/anomalies", response_model=schemas.AnomalySettingsOut)
def change_settings(body: schemas.AnomalySettingsUpdate, db: DB, admin: Admin):
    rules = db.get(AnomalySettings, 1)
    for key, value in body.model_dump().items():
        setattr(rules, key, value)
    history.recalculate(db, rules)
    db.commit()
    return rules


@router.get("/readings", response_model=list[schemas.ReadingOut])
def list_all(db: DB, user: Current):
    query = select(Reading).join(Meter).where(Meter.archived_at.is_(None))
    return db.scalars(accessible(user, query).options(selectinload(Reading.anomalies)).order_by(*NEWEST_FIRST)).all()


@router.get("/meters/{meter_id}/readings", response_model=list[schemas.ReadingOut])
def for_meter(meter_id: ObjectId, db: DB, user: Current):
    get_meter(db, user, meter_id)
    query = select(Reading).where(Reading.meter_id == meter_id).options(selectinload(Reading.anomalies))
    return db.scalars(query.order_by(*NEWEST_FIRST)).all()


def validate_reading(body, meter, last):
    day = moscow_day(body.reading_date)
    if day > moscow_day(utcnow()):
        raise ApiError(422, "validation_error", "Дата замера ещё не наступила.",
                       fields={"reading_date": "Выберите сегодняшний день по Москве или более раннюю дату."})
    value = body.final_value
    if value >= 10**meter.scale_digits or value != round(value, meter.decimal_digits):
        raise ApiError(422, "validation_error", "Показание не соответствует разрядности шкалы.",
                       fields={"final_value": "Проверьте число целых и дробных знаков."})
    context = {
        "previous_reading_id": last.id if last else None,
        "previous_value": float(last.final_value) if last else None,
        "previous_date": schemas.as_utc(last.reading_date).isoformat() if last else None,
    }
    if body.previous_reading_id != context["previous_reading_id"]:
        raise ApiError(409, "stale_previous", "История изменилась. Сверьте расход ещё раз.", context=context)
    if last and day < moscow_day(last.reading_date):
        raise ApiError(409, "date_before_latest", "Дата раньше последнего замера.", context=context)
    if last and value < last.final_value and not (body.allow_decrease and body.manual_comment):
        raise ApiError(409, "decrease_confirmation_required",
                       "Подтвердите снижение и укажите причину.", context=context)


@router.post("/readings", status_code=201, responses={200: {"model": schemas.ReadingOut}},
             response_model=schemas.ReadingOut)
def create(body: schemas.ReadingCreate, response: Response, db: DB, user: Current):
    meter = get_meter(db, user, body.meter_id)
    key = str(body.request_id)
    # Сохраняем совпадение с запросами, принятыми до появления версии шкалы в форме.
    skip = {"expected_scale_version"} if body.expected_scale_version is None else None
    signature = sha256(body.model_dump_json(exclude=skip).encode()).hexdigest()
    prior = db.scalar(select(Reading).filter_by(user_id=user.id, request_id=key))
    if prior:
        if signature != prior.request_hash:
            raise ApiError(409, "request_conflict", "С этим ключом уже сохранено другое показание.")
        response.status_code = 200
        return prior
    if meter.archived_at:
        raise ApiError(409, "meter_locked", "Прибор в архиве.")
    if body.expected_scale_version is not None and body.expected_scale_version != meter.scale_version:
        raise ApiError(409, "scale_changed", "Параметры прибора изменились. Обновите карточку и сверьте показание.")
    draft = get_draft(db, user, meter, body.recognition_id) if body.recognition_id else None
    original = draft.recognized_value if draft else None

    # Двух последних замеров достаточно для сравнения соседних расходов.
    recent = db.scalars(select(Reading).filter_by(meter_id=meter.id).order_by(*NEWEST_FIRST).limit(2)).all()
    last = recent[0] if recent else None
    validate_reading(body, meter, last)
    reading = Reading(meter=meter, user_id=user.id, request_id=key, request_hash=signature,
                      reading_date=body.reading_date, final_value=body.final_value,
                      manual_comment=body.manual_comment or None, is_manual_override=original != body.final_value,
                      recognition_id=draft.id if draft else None, recognized_value=original,
                      recognition_confidence=draft.confidence if draft else None,
                      allow_decrease=bool(last and body.final_value < last.final_value))
    db.add(reading)
    db.flush()
    results = history.evaluate([*reversed(recent), reading], db.get(AnomalySettings, 1))
    history.apply_result(db, reading, results[-1], notify=True)
    db.flush()
    result = schemas.ReadingOut.model_validate(reading)
    db.commit()
    return result


@router.post("/readings/{reading_id}/billing", response_model=schemas.BillingLogOut)
def billing(reading_id: ObjectId, db: DB, user: Current, mode: Literal["mock", "external"] = "mock"):
    query = select(Reading).join(Meter).where(Reading.id == reading_id)
    reading = db.scalar(accessible(user, query))
    if reading is None:
        raise not_found()
    if reading.meter.archived_at:
        raise ApiError(409, "meter_locked", "Прибор в архиве.")
    return send_reading_to_billing(db, reading, mode)


def inbox(user):
    # Уведомление могло прийти, когда у адресата были права администратора.
    query = (select(Notification, Reading.meter_id)
             .join(Reading, Notification.reading_id == Reading.id)
             .join(Meter, Meter.id == Reading.meter_id)
             .where(Notification.user_id == user.id))
    return accessible(user, query)


def notification(item, meter_id):
    return schemas.NotificationOut.model_validate(item).model_copy(update={"meter_id": meter_id})


@router.get("/notifications", response_model=list[schemas.NotificationOut])
def notifications(db: DB, user: Current):
    query = inbox(user).order_by(Notification.id.desc())
    return [notification(*row) for row in db.execute(query)]


@router.post("/notifications/read-all")
def read_all(db: DB, user: Current):
    ids = inbox(user).with_only_columns(Notification.id)
    db.execute(update(Notification).where(Notification.id.in_(ids)).values(is_read=True))
    db.commit()
    return {"ok": True}


@router.post("/notifications/{item_id}/read", response_model=schemas.NotificationOut)
def read_one(item_id: ObjectId, db: DB, user: Current):
    row = db.execute(inbox(user).where(Notification.id == item_id)).one_or_none()
    if row is None:
        raise not_found()
    row[0].is_read = True
    db.commit()
    return notification(*row)
