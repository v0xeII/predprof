"""In-app notification creation and optional SMTP email delivery."""
from __future__ import annotations

import logging
import smtplib
from email.message import EmailMessage

from sqlalchemy.orm import Session

from app import config, models

logger = logging.getLogger(__name__)


def _send_email_safe(recipient: str, subject: str, body: str) -> bool:
    if not config.SMTP_HOST or not recipient:
        return False
    try:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = config.SMTP_FROM or config.SMTP_USER or "noreply@meter-ocr.local"
        msg["To"] = recipient
        msg.set_content(body)

        with smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=8) as server:
            if config.SMTP_USE_TLS:
                server.starttls()
            if config.SMTP_USER:
                server.login(config.SMTP_USER, config.SMTP_PASSWORD)
            server.send_message(msg)
        return True
    except Exception as exc:
        logger.warning("SMTP notification failed for %s: %s", recipient, exc)
        return False


def notify_anomaly(
    db: Session,
    meter: models.Meter,
    reading: models.Reading,
    anomaly_message: str,
    severity: str,
) -> None:
    """Create UI notifications for the meter owner and all active admins."""
    title = f"Аномалия: прибор {meter.serial_number}"
    body = f"Место: {meter.location}. Показание: {reading.final_value}. {anomaly_message}"

    recipients: dict[int, models.User] = {}
    owner = db.get(models.User, meter.user_id)
    if owner and not owner.is_blocked:
        recipients[owner.id] = owner

    admins = (
        db.query(models.User)
        .filter(models.User.role == "admin", models.User.is_blocked.is_(False))
        .all()
    )
    for admin in admins:
        recipients[admin.id] = admin

    for user in recipients.values():
        notif = models.Notification(
            user_id=user.id,
            reading_id=reading.id,
            title=title,
            message=body,
            severity=severity if severity in {"info", "warning", "critical"} else "warning",
            is_read=False,
        )
        db.add(notif)
        if config.SMTP_HOST:
            _send_email_safe(user.email, title, body)
