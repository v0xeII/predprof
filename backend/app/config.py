"""Application configuration loaded from environment variables."""
from __future__ import annotations

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BASE_DIR.parent
DATA_DIR = Path(os.getenv("DATA_DIR", str(BASE_DIR / "data")))
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", str(DATA_DIR / "uploads")))
FRONTEND_DIST_DIR = Path(os.getenv("FRONTEND_DIST_DIR", str(PROJECT_ROOT / "frontend" / "dist")))

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{(DATA_DIR / 'meters.db').as_posix()}")


def _secret(name: str) -> str:
    if value := os.getenv(name):
        return value
    path = DATA_DIR / f".{name.lower()}"
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        value = path.read_text(encoding="utf-8").strip()
        if not value:
            raise RuntimeError(f"Пустой файл {path.name}")
        return value
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        value = secrets.token_urlsafe(32)
        file.write(value)
        return value


def initial_admin_password() -> str:
    password = _secret("ADMIN_PASSWORD")
    if password == "admin123" or not 6 <= len(password) <= 128:
        raise RuntimeError("Задайте собственный пароль администратора длиной от 6 до 128 символов.")
    return password


SECRET_KEY = _secret("SECRET_KEY")
SESSION_COOKIE_NAME = "meter_session"
SESSION_MAX_AGE_SECONDS = int(os.getenv("SESSION_MAX_AGE_SECONDS", str(60 * 60 * 24 * 7)))

ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "admin")
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@meter-ocr.local")
ADMIN_FULL_NAME = os.getenv("ADMIN_FULL_NAME", "Администратор системы")

DEFAULT_MAX_GROWTH_PERCENT = float(os.getenv("DEFAULT_MAX_GROWTH_PERCENT", "50.0"))
DEFAULT_MIN_INTERVAL_DAYS = int(os.getenv("DEFAULT_MIN_INTERVAL_DAYS", "20"))
DEFAULT_MAX_INTERVAL_DAYS = int(os.getenv("DEFAULT_MAX_INTERVAL_DAYS", "35"))

# Optional SMTP settings for anomaly email notifications
SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM = os.getenv("SMTP_FROM", "")
SMTP_USE_TLS = os.getenv("SMTP_USE_TLS", "true").lower() in {"1", "true", "yes"}

# Optional external billing webhook URL; when empty, internal mock receiver URL is recorded/used
BILLING_WEBHOOK_URL = os.getenv("BILLING_WEBHOOK_URL", "")
BILLING_API_KEY = os.getenv("BILLING_API_KEY", "")

# Maximum uploaded photo size in bytes (15 MB)
MAX_UPLOAD_SIZE_BYTES = int(os.getenv("MAX_UPLOAD_SIZE_BYTES", str(15 * 1024 * 1024)))
ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
