"""External billing integration with webhook support and built-in mock fallback."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import httpx
from sqlalchemy.orm import Session

from app import config, models


def send_reading_to_billing(
    db: Session,
    reading: models.Reading,
    meter: models.Meter,
    base_url: str = "http://127.0.0.1:8000",
) -> models.BillingLog:
    """Transmit a confirmed meter reading to an external webhook or internal mock billing endpoint."""
    payload = {
        "reading_id": reading.id,
        "meter_serial": meter.serial_number,
        "meter_type": meter.meter_type,
        "location": meter.location,
        "reading_date": reading.reading_date.isoformat(),
        "value": float(reading.final_value),
        "consumption_delta": float(reading.consumption_delta) if reading.consumption_delta is not None else None,
        "is_manual_override": reading.is_manual_override,
        "recognized_value": float(reading.recognized_value) if reading.recognized_value is not None else None,
        "sent_at": datetime.now(timezone.utc).isoformat(),
    }
    payload_str = json.dumps(payload, ensure_ascii=False)

    if config.BILLING_WEBHOOK_URL:
        target_url = config.BILLING_WEBHOOK_URL
        headers = {"Content-Type": "application/json"}
        if config.BILLING_API_KEY:
            headers["Authorization"] = f"Bearer {config.BILLING_API_KEY}"
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(target_url, json=payload, headers=headers)
            status_str = "sent" if 200 <= resp.status_code < 300 else "error"
            log = models.BillingLog(
                reading_id=reading.id,
                target_url=target_url,
                payload_json=payload_str,
                status_code=resp.status_code,
                status=status_str,
                response_text=resp.text[:1000],
            )
        except Exception as exc:
            log = models.BillingLog(
                reading_id=reading.id,
                target_url=target_url,
                payload_json=payload_str,
                status_code=None,
                status="error",
                response_text=str(exc)[:1000],
            )
    else:
        # Built-in mock billing receiver (records locally without external network dependency)
        target_url = f"{base_url.rstrip('/')}/api/mock-billing/receive"
        ack = json.dumps(
            {
                "accepted": True,
                "mode": "mock_billing",
                "receipt_id": f"BILL-{meter.id}-{reading.id}",
                "received_at": datetime.now(timezone.utc).isoformat(),
            },
            ensure_ascii=False,
        )
        log = models.BillingLog(
            reading_id=reading.id,
            target_url=target_url,
            payload_json=payload_str,
            status_code=200,
            status="sent",
            response_text=ack,
        )

    reading.billing_status = log.status
    db.add(log)
    db.commit()
    db.refresh(log)
    return log
