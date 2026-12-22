from fastapi import APIRouter
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app import schemas
from app.dependencies import Current, DB, ObjectId
from app.errors import ApiError, not_found
from app.models import Anomaly, Meter, Reading, Recognition, User, utcnow
from app.services.storage import discard

router = APIRouter(prefix="/meters", tags=["Приборы"])


def accessible(user: User, query):
    return query if user.role == "admin" else query.where(Meter.user_id == user.id)


def get_meter(db, user, meter_id, *, writable=False):
    meter = db.scalar(accessible(user, select(Meter).where(Meter.id == meter_id)))
    if meter is None:
        raise not_found()
    if writable and meter.archived_at is not None:
        raise ApiError(409, "meter_locked", "Прибор в архиве. Доступен только просмотр истории.")
    return meter


def meter_query(user):
    last = (select(Reading.id).where(Reading.meter_id == Meter.id)
            .order_by(Reading.reading_date.desc(), Reading.id.desc()).limit(1)
            .correlate(Meter).scalar_subquery())
    count = (select(func.count(Reading.id)).where(Reading.meter_id == Meter.id)
             .correlate(Meter).scalar_subquery())
    marks = select(func.count(Anomaly.id)).where(Anomaly.meter_id == Meter.id).scalar_subquery()
    query = (select(Meter, User.full_name, count, marks, Reading.id, Reading.final_value, Reading.reading_date)
             .join(User, User.id == Meter.user_id).outerjoin(Reading, Reading.id == last))
    return accessible(user, query)


def serialize(row):
    meter, owner, count, marks, last_id, value, date = row
    return schemas.MeterOut.model_validate(meter).model_copy(update={
        "owner_name": owner, "readings_count": count, "anomalies_count": marks,
        "latest_reading_id": last_id, "latest_value": float(value) if value is not None else None,
        "latest_date": schemas.as_utc(date) if date else None,
    })


@router.get("", response_model=list[schemas.MeterOut])
def list_meters(db: DB, user: Current, archived: bool = False):
    condition = Meter.archived_at.is_not(None) if archived else Meter.archived_at.is_(None)
    return [serialize(row) for row in db.execute(meter_query(user).where(condition).order_by(Meter.id))]


@router.get("/{meter_id}", response_model=schemas.MeterOut)
def detail(meter_id: ObjectId, db: DB, user: Current):
    row = db.execute(meter_query(user).where(Meter.id == meter_id)).one_or_none()
    if row is None:
        raise not_found()
    return serialize(row)


def save_meter(db, user, meter):
    meter.serial_key = meter.serial_number.casefold()
    db.add(meter)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise ApiError(409, "duplicate_serial", "Прибор с таким номером уже зарегистрирован.") from exc
    return detail(meter.id, db, user)


@router.post("", response_model=schemas.MeterOut, status_code=201)
def create(body: schemas.MeterCreate, db: DB, user: Current):
    return save_meter(db, user, Meter(user_id=user.id, **body.model_dump()))


def has_readings(db, meter_id):
    return db.scalar(select(Reading.id).where(Reading.meter_id == meter_id).limit(1)) is not None


@router.patch("/{meter_id}", response_model=schemas.MeterOut)
def update(meter_id: ObjectId, body: schemas.MeterUpdate, db: DB, user: Current):
    meter = get_meter(db, user, meter_id, writable=True)
    changes = {key: value for key, value in body.model_dump(exclude_unset=True).items()
               if getattr(meter, key) != value}
    if changes.keys() - {"location"}:
        if has_readings(db, meter_id):
            raise ApiError(409, "meter_locked", "После первого показания можно изменить только место установки.")
        meter.scale_version += 1
    for key, value in changes.items():
        setattr(meter, key, value)
    return save_meter(db, user, meter)


@router.delete("/{meter_id}")
def remove(meter_id: ObjectId, db: DB, user: Current):
    meter = get_meter(db, user, meter_id, writable=True)
    archive = has_readings(db, meter_id)
    drafts = []
    if archive:
        meter.archived_at = utcnow()
    else:
        drafts = db.scalars(select(Recognition.id).where(Recognition.meter_id == meter_id)).all()
        db.delete(meter)
    db.commit()
    discard(drafts)
    return {"ok": True, "archived": archive}
