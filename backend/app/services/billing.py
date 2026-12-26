"""Отправка одного подтверждённого замера по команде пользователя."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import config
from app.errors import ApiError
from app.models import BillingLog, Reading
from app.schemas import as_utc

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
UNKNOWN = "Биллинг не подтвердил приём. Проверьте статус у получателя перед повтором."


def public_log(log: BillingLog) -> dict:
    # Старые журналы могли сохранять полный URL и тело ответа. Не отдаём их браузеру.
    mode = log.target_url if log.target_url in {"mock", "external"} else (
        "mock" if log.target_url.endswith("/api/mock-billing/receive") else "external"
    )
    return dict(id=log.id, reading_id=log.reading_id, status=log.status, mode=mode,
                status_code=log.status_code, created_at=log.created_at,
                response_text=log.response_text if log.target_url == mode else None)


def payload_for(reading):
    meter = reading.meter
    precision = f".{meter.decimal_digits}f"
    return {
        "reading_id": reading.id, "meter_serial": meter.serial_number, "meter_type": meter.meter_type,
        "reading_date": as_utc(reading.reading_date).isoformat(),
        "value": format(reading.final_value, precision),
        "unit": "м³" if meter.meter_type == "water" else "кВт·ч",
        "consumption_delta": (format(reading.consumption_delta, precision)
                              if reading.consumption_delta is not None else None),
        "is_manual_override": reading.is_manual_override,
    }


def endpoint():
    try:
        url = httpx.URL(config.BILLING_WEBHOOK_URL)
        if url.host and not url.userinfo and not url.fragment and (
            url.scheme == "https" or (url.scheme == "http" and url.host in LOCAL_HOSTS)
        ):
            return url
    except httpx.InvalidURL:
        pass
    raise ApiError(503, "service_unavailable", "Проверьте адрес приёмника в настройках сервера.")


def deliver(url, headers, payload):
    try:
        # Не следуем переадресации с ключом, тело внешнего ответа не читаем.
        with httpx.Client(timeout=8, follow_redirects=False, trust_env=False) as client:
            with client.stream("POST", url, headers=headers, json=payload) as response:
                return response.status_code
    except (httpx.HTTPError, UnicodeError):
        return None


def send_reading_to_billing(db: Session, reading: Reading, mode: str) -> dict:
    # До первого commit действует BEGIN IMMEDIATE из get_db. Параллельный
    # запрос увидит либо готовую квитанцию, либо незавершённую попытку.
    prior = list(db.scalars(select(BillingLog).filter_by(reading_id=reading.id)
                            .order_by(BillingLog.id.desc())))
    for previous in prior:
        if previous.status == "sent" and public_log(previous)["mode"] == "external":
            return public_log(previous)
    if mode != config.billing_mode():
        raise ApiError(409, "billing_mode_changed", "Режим биллинга изменился. Обновите историю.")
    if prior and prior[0].status == "sending":
        last = prior[0]
        if datetime.now(timezone.utc) - as_utc(last.created_at) < timedelta(seconds=60):
            raise ApiError(409, "billing_busy", "Показание уже отправляется. Обновите историю через минуту.")
        last.status, last.response_text = "error", UNKNOWN
    if mode == "mock" and prior and prior[0].status == "tested":
        return public_log(prior[0])

    payload = payload_for(reading)
    log = BillingLog(reading_id=reading.id, target_url=mode, payload_json=json.dumps(payload, ensure_ascii=False))
    db.add(log)
    if mode == "mock":
        log.response_text = "Проверка пройдена. Данные остались в приложении."
        reading.billing_status = log.status = "tested"
        db.commit()
        return public_log(log)

    url = endpoint()
    headers = {"Idempotency-Key": f"otschet-{reading.id}-{reading.request_id or reading.meter_id}"}
    if config.BILLING_API_KEY:
        headers["Authorization"] = f"Bearer {config.BILLING_API_KEY}"
    reading.billing_status = log.status = "sending"
    db.commit()

    # Пока ждём сеть, обходчик может сохранять другие показания.
    status = deliver(url, headers, payload)
    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
    db.refresh(reading)
    ok = status is not None and 200 <= status < 300
    log.status_code = status
    log.status = "sent" if ok else "error"
    log.response_text = ("Биллинг принял показание." if ok else
                         UNKNOWN if status is None else f"Приёмник вернул HTTP {status}.")
    if ok or reading.billing_status != "sent":
        reading.billing_status = log.status
    db.commit()
    if not ok:
        raise ApiError(502, "billing_failed", log.response_text)
    return public_log(log)
