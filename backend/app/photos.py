"""Приём одного снимка, выдача черновика и доступ к подтверждённым фото."""
from datetime import timedelta
from pathlib import PureWindowsPath
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app import config, schemas
from app.auth import get_current_user
from app.dependencies import Current, DB, ObjectId
from app.errors import ApiError, not_found
from app.meters import accessible, get_meter
from app.models import Meter, Reading, Recognition, utcnow
from app.services import photo_worker, storage
from app.services.recognition import Scale

router = APIRouter(tags=["Фотографии"])
MULTIPART = {"requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
    "type": "object", "required": ["meter_id", "file"],
    "properties": {"meter_id": {"type": "integer", "minimum": 1},
                   "file": {"type": "string", "format": "binary"}},
}}}}}


class TooLarge(MultiPartException):
    pass


class PhotoParser(MultiPartParser):
    complete = False
    file_size = 0

    def on_end(self):
        self.complete = True

    def on_part_data(self, data, start, end):
        if self._current_part.file is not None:
            self.file_size += end - start
            if self.file_size > config.MAX_UPLOAD_SIZE_BYTES:
                raise TooLarge("Лимит загрузки превышен")
        super().on_part_data(data, start, end)


async def limited_stream(request):
    remaining = config.MAX_UPLOAD_SIZE_BYTES + 16 * 1024
    async for chunk in request.stream():
        remaining -= len(chunk)
        if remaining < 0:
            raise TooLarge("Лимит загрузки превышен")
        yield chunk


async def upload(request: Request, db: DB, user: Current):
    # Нельзя удерживать соединение с базой на время передачи большого файла.
    await run_in_threadpool(db.rollback)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "multipart/form-data":
        raise ApiError(422, "validation_error", "Передайте номер прибора и файл в multipart/form-data.")
    parser = PhotoParser(request.headers, limited_stream(request), max_files=1, max_fields=1,
                         max_part_size=128)
    try:
        form = await parser.parse()
        if not parser.complete:
            await form.close()
            if parser._current_part.file:
                await parser._current_part.file.close()
            raise MultiPartException("Загрузка прервана")
    except TooLarge as exc:
        raise ApiError(413, "file_too_large", "Размер файла превышает допустимый.") from exc
    except (MultiPartException, ValueError) as exc:
        raise ApiError(422, "validation_error", "Передайте один файл и номер прибора.") from exc
    try:
        file = form.get("file")
        raw_id = form.get("meter_id")
        if not isinstance(raw_id, str) or not raw_id.isdecimal() or not 0 < int(raw_id) < 2**63:
            raise ApiError(422, "validation_error", "Укажите прибор.")
        if not isinstance(file, UploadFile) or not file.size:
            raise ApiError(422, "validation_error", "Выберите непустой файл фотографии.")
        yield int(raw_id), file
    finally:
        await form.close()


def scale_changed():
    return ApiError(409, "scale_changed", "Параметры прибора изменились. Загрузите снимок ещё раз.")


@router.post("/recognitions", status_code=201, response_model=schemas.RecognitionItemResult,
             openapi_extra=MULTIPART)
def recognize(request: Request, db: DB, user: Current, data: Annotated[tuple, Depends(upload)]):
    meter_id, file = data
    meter = get_meter(db, user, meter_id, writable=True)
    scale = Scale.from_meter(meter)
    db.rollback()
    jpeg, result = photo_worker.process(file.file, scale)
    key = str(uuid4())
    expires = utcnow() + timedelta(hours=24)
    output = schemas.RecognitionItemResult(
        recognition_id=key, meter_id=meter_id, filename=PureWindowsPath(file.filename or "").name[:255],
        display_mode=scale.display_mode, ok=result.value is not None, recognized_value=result.value,
        raw_digits=result.raw_digits, digit_hint=result.digit_hint, confidence=result.confidence,
        error=result.error, expires_at=expires,
    )
    # За время ожидания роль, параметры или доступность прибора могли измениться.
    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
    author = get_current_user(request, db)
    meter = get_meter(db, author, meter_id, writable=True)
    if Scale.from_meter(meter) != scale:
        raise scale_changed()
    db.add(Recognition(id=key, meter_id=meter.id, user_id=author.id, scale_version=scale.version,
                       display_mode=scale.display_mode, scale_digits=scale.scale_digits,
                       decimal_digits=scale.decimal_digits, raw_digits=result.raw_digits,
                       recognized_value=result.value, confidence=result.confidence,
                       error=result.error, expires_at=expires))
    db.flush()
    target = storage.path_for(key).open("xb")
    try:
        with target:
            target.write(jpeg)
        db.commit()
    except BaseException:
        storage.discard([key])
        raise
    return output


def get_draft(db, user, meter, key):
    draft = db.get(Recognition, str(key))
    if not draft or draft.user_id != user.id or draft.meter_id != meter.id:
        raise not_found()
    if db.scalar(select(Reading.id).where(Reading.recognition_id == draft.id)) is not None:
        raise ApiError(409, "recognition_used", "Показание по этому снимку уже сохранено.")
    if schemas.as_utc(draft.expires_at) <= utcnow():
        raise ApiError(410, "recognition_expired", "Срок хранения снимка истёк. Загрузите его ещё раз.")
    if draft.scale_version != meter.scale_version:
        raise scale_changed()
    if not storage.path_for(draft.id).is_file():
        raise not_found()
    return draft


@router.get("/readings/{reading_id}/image", response_class=FileResponse,
            responses={200: {"content": {"image/jpeg": {}}}})
def image(reading_id: ObjectId, db: DB, user: Current):
    query = select(Reading.recognition_id).join(Meter).where(Reading.id == reading_id)
    key = db.scalar(accessible(user, query))
    if not key or not storage.path_for(key).is_file():
        raise not_found()
    return FileResponse(storage.path_for(key), media_type="image/jpeg",
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
