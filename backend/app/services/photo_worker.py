"""Один исполнитель на процесс. Ожидать своей очереди может только один снимок."""
import logging
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from threading import BoundedSemaphore

from app.errors import ApiError
from app.services import recognition, storage

logger = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="meter-ocr")
_slots = BoundedSemaphore(2)
TIMEOUT_SECONDS = 25


def _process(data, scale):
    jpeg, frame = storage.decode(data)
    if min(frame.shape[:2]) < 12:
        return jpeg, recognition.Result(error=recognition.UNCLEAR)
    return jpeg, recognition.recognize(frame, scale)


def process(file, scale):
    if not _slots.acquire(blocking=False):
        raise ApiError(503, "service_unavailable", "Распознавание занято. Повторите попытку через минуту.")
    try:
        # После таймаута FastAPI закроет файл. Исполнитель владеет своей копией байтов.
        future = _executor.submit(_process, file.read(), scale)
    except BaseException:
        _slots.release()
        raise
    future.add_done_callback(lambda _: _slots.release())
    try:
        return future.result(timeout=TIMEOUT_SECONDS)
    except TimeoutError as exc:
        future.cancel()
        raise ApiError(503, "service_unavailable", "Распознавание заняло слишком много времени.") from exc
    except ApiError:
        raise
    except Exception as exc:
        logger.error("Ошибка обработки фото (%s)", type(exc).__name__)
        raise ApiError(503, "service_unavailable", "Распознавание недоступно. Введите показание вручную.") from exc
