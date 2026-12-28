"""Декодирование фото и приватное хранилище по серверным UUID."""
import logging
from io import BytesIO
from uuid import UUID

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select

from app import config
from app.database import SessionLocal
from app.errors import ApiError
from app.models import Reading, Recognition, utcnow

logger = logging.getLogger(__name__)
MAX_PIXELS = 24_000_000


def decode(data: bytes):
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP", "BMP")) as original:
            if original.width * original.height > MAX_PIXELS or max(original.size) > 16000:
                raise ApiError(413, "file_too_large", "Уменьшите фото до 24 Мп и 16 000 пикселей по стороне.")
            if getattr(original, "n_frames", 1) != 1:
                raise ApiError(415, "unsupported_image", "Выберите один статичный кадр.")
            original.load()
            ImageOps.exif_transpose(original, in_place=True)
            photo = original.convert("RGB")
            photo.info.clear()
    except Image.DecompressionBombError as exc:
        raise ApiError(413, "file_too_large", "Слишком большое разрешение фото.") from exc
    except UnidentifiedImageError as exc:
        raise ApiError(415, "unsupported_image", "Не удалось открыть фото. Проверьте файл и его формат.") from exc
    except (OSError, ValueError, SyntaxError, EOFError) as exc:
        raise ApiError(422, "validation_error", "Не удалось открыть фото. Проверьте файл.") from exc

    clean = BytesIO()
    photo.save(clean, format="JPEG", quality=94)
    photo.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    frame = cv2.cvtColor(np.asarray(photo), cv2.COLOR_RGB2BGR)
    return clean.getvalue(), frame


def path_for(key):
    return config.UPLOAD_DIR / f"{UUID(str(key))}.jpg"


def discard(keys):
    for key in keys:
        try:
            path_for(key).unlink(missing_ok=True)
        except OSError:
            logger.warning("Не удалось удалить снимок %s", key)


def purge_expired():
    # BEGIN IMMEDIATE исключает подтверждение между проверкой ссылки и удалением.
    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        expired = db.scalars(select(Recognition).where(
            Recognition.expires_at <= utcnow(),
            ~select(Reading.id).where(Reading.recognition_id == Recognition.id).exists(),
        )).all()
        keys = [item.id for item in expired]
        for item in expired:
            db.delete(item)
        db.commit()
    discard(keys)
    return len(keys)
