"""SQLAlchemy ORM models for the analog meter digitization platform."""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    Index,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ReadingValue(TypeDecorator):
    """Храним десятитысячные доли без двоичного округления."""
    impl = Integer
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        scaled = Decimal(str(value)) * 10000
        if scaled != int(scaled):
            raise ValueError("Слишком много дробных знаков")
        return int(scaled)

    def process_result_value(self, value, dialect):
        return Decimal(value) / 10000 if value is not None else None


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(160), unique=True, nullable=False, index=True)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="user")  # "user" | "admin"
    is_blocked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    meters: Mapped[list[Meter]] = relationship("Meter", back_populates="owner")
    readings: Mapped[list[Reading]] = relationship("Reading", back_populates="user")
    notifications: Mapped[list[Notification]] = relationship(
        "Notification", back_populates="user", cascade="all, delete-orphan"
    )


class Meter(Base):
    __tablename__ = "meters"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    meter_type: Mapped[str] = mapped_column(String(20), nullable=False)  # "water" | "electricity"
    serial_number: Mapped[str] = mapped_column(String(80), unique=True, nullable=False, index=True)
    serial_key: Mapped[str] = mapped_column(String(240), unique=True)
    scale_version: Mapped[int] = mapped_column(Integer, default=1)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    location: Mapped[str] = mapped_column(String(255), nullable=False)
    scale_digits: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    decimal_digits: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    display_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="drum")  # "drum" | "multi_dial"
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    owner: Mapped[User] = relationship("User", back_populates="meters")
    readings: Mapped[list[Reading]] = relationship(
        "Reading", back_populates="meter", cascade="all, delete-orphan", order_by=lambda: READING_ORDER
    )
    anomalies: Mapped[list[Anomaly]] = relationship(
        "Anomaly", back_populates="meter", cascade="all, delete-orphan"
    )


class Recognition(Base):
    __tablename__ = "recognitions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    meter_id: Mapped[int] = mapped_column(ForeignKey("meters.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    scale_version: Mapped[int] = mapped_column(Integer)
    display_mode: Mapped[str] = mapped_column(String(20))
    scale_digits: Mapped[int] = mapped_column(Integer)
    decimal_digits: Mapped[int] = mapped_column(Integer)
    raw_digits: Mapped[str | None] = mapped_column(String(32))
    recognized_value: Mapped[Decimal | None] = mapped_column(ReadingValue)
    confidence: Mapped[float | None] = mapped_column(Float)
    error: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Reading(Base):
    __tablename__ = "readings"
    __table_args__ = (
        UniqueConstraint("user_id", "request_id"),
        Index("ix_reading_history", "meter_id", "reading_date", "id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    meter_id: Mapped[int] = mapped_column(ForeignKey("meters.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    reading_date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    request_id: Mapped[str | None] = mapped_column(String(36))
    recognition_id: Mapped[str | None] = mapped_column(ForeignKey("recognitions.id"), unique=True)
    request_hash: Mapped[str | None] = mapped_column(String(64))
    allow_decrease: Mapped[bool] = mapped_column(Boolean, default=False)
    recognized_value: Mapped[Decimal | None] = mapped_column(ReadingValue)
    final_value: Mapped[Decimal] = mapped_column(ReadingValue)
    consumption_delta: Mapped[Decimal | None] = mapped_column(ReadingValue)
    is_manual_override: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    manual_comment: Mapped[str | None] = mapped_column(String(500), nullable=True)
    recognition_confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    image_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    annotated_image_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    billing_status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    meter: Mapped[Meter] = relationship("Meter", back_populates="readings")
    user: Mapped[User] = relationship("User", back_populates="readings")
    anomalies: Mapped[list[Anomaly]] = relationship(
        "Anomaly", back_populates="reading", cascade="all, delete-orphan"
    )
    billing_logs: Mapped[list[BillingLog]] = relationship(
        "BillingLog", back_populates="reading", cascade="all, delete-orphan"
    )

    @property
    def image_url(self):
        return f"/api/readings/{self.id}/image" if self.recognition_id else None


# Старые записи могут иметь разное время в пределах одного московского дня.
READING_ORDER = (func.moscow_day(Reading.reading_date), Reading.id)
NEWEST_FIRST = tuple(column.desc() for column in READING_ORDER)


class Anomaly(Base):
    __tablename__ = "anomalies"
    __table_args__ = (UniqueConstraint("reading_id", "anomaly_type"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    reading_id: Mapped[int] = mapped_column(ForeignKey("readings.id", ondelete="CASCADE"), nullable=False, index=True)
    meter_id: Mapped[int] = mapped_column(ForeignKey("meters.id", ondelete="CASCADE"), nullable=False, index=True)
    anomaly_type: Mapped[str] = mapped_column(String(40), nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False, default="warning")
    message: Mapped[str] = mapped_column(String(500), nullable=False)
    details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    is_resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    reading: Mapped[Reading] = relationship("Reading", back_populates="anomalies")
    meter: Mapped[Meter] = relationship("Meter", back_populates="anomalies")


class AnomalySettings(Base):
    __tablename__ = "anomaly_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    max_growth_percent: Mapped[float] = mapped_column(Float, nullable=False, default=50.0)
    min_interval_days: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    max_interval_days: Mapped[int] = mapped_column(Integer, nullable=False, default=35)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    reading_id: Mapped[int | None] = mapped_column(ForeignKey("readings.id", ondelete="SET NULL"), nullable=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    message: Mapped[str] = mapped_column(String(600), nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False, default="info")
    is_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    user: Mapped[User] = relationship("User", back_populates="notifications")


class BillingLog(Base):
    __tablename__ = "billing_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    reading_id: Mapped[int] = mapped_column(ForeignKey("readings.id", ondelete="CASCADE"), nullable=False, index=True)
    target_url: Mapped[str] = mapped_column(String(300), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="sent")
    response_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    reading: Mapped[Reading] = relationship("Reading", back_populates="billing_logs")
