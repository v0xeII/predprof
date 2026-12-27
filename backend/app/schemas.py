"""Pydantic v2 request and response schemas."""
from __future__ import annotations

import json
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app import config
from app.dates import as_utc


UTCDateTime = Annotated[datetime, AfterValidator(as_utc)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("*", mode="before")
    @classmethod
    def trim(cls, value, info):
        return value.strip() if isinstance(value, str) and info.field_name != "password" else value


class Patch(Input):
    @model_validator(mode="after")
    def check_fields(self):
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("Укажите хотя бы одно поле и заполните его")
        return self


class UserRegister(Input):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    email: str = Field(min_length=5, max_length=160, pattern=r"^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$")
    full_name: str = Field(min_length=2, max_length=160)
    password: str = Field(min_length=6, max_length=128)


class UserLogin(Input):
    username: str = Field(min_length=1, max_length=160)
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    email: str
    full_name: str
    role: str
    is_blocked: bool
    created_at: UTCDateTime


class UserWithCount(UserOut):
    meters_count: int


class UserAdminUpdate(Patch):
    role: Literal["user", "admin"] | None = None
    is_blocked: bool | None = Field(default=None, strict=True)


# --- Meters ---
class MeterBase(Input):
    meter_type: Literal["water", "electricity"]
    serial_number: str = Field(min_length=1, max_length=80)
    location: str = Field(min_length=1, max_length=255)
    scale_digits: int = Field(default=5, ge=2, le=10, strict=True)
    decimal_digits: int = Field(default=3, ge=0, le=4, strict=True)
    display_mode: Literal["drum", "multi_dial"] = "drum"


class MeterCreate(MeterBase):
    pass


class MeterUpdate(Patch):
    meter_type: Literal["water", "electricity"] | None = None
    serial_number: str | None = Field(default=None, min_length=1, max_length=80)
    location: str | None = Field(default=None, min_length=1, max_length=255)
    scale_digits: int | None = Field(default=None, ge=2, le=10, strict=True)
    decimal_digits: int | None = Field(default=None, ge=0, le=4, strict=True)
    display_mode: Literal["drum", "multi_dial"] | None = None


class MeterOut(MeterBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    scale_version: int = Field(ge=1)
    owner_name: str | None = None
    readings_count: int = 0
    latest_value: float | None = None
    latest_reading_id: int | None = None
    archived_at: UTCDateTime | None = None
    latest_date: UTCDateTime | None = None
    anomalies_count: int = 0
    created_at: UTCDateTime
    updated_at: UTCDateTime


# --- Anomalies & Settings ---
class AnomalyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    reading_id: int
    meter_id: int
    anomaly_type: str
    severity: str
    message: str
    details: dict = Field(validation_alias="details_json")
    is_resolved: bool
    created_at: UTCDateTime

    @field_validator("details", mode="before")
    @classmethod
    def decode_details(cls, value):
        return json.loads(value) if isinstance(value, str) else value


class AnomalySettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    max_growth_percent: float
    min_interval_days: int
    max_interval_days: int
    updated_at: UTCDateTime


class AnomalySettingsUpdate(Input):
    max_growth_percent: float = Field(gt=0, le=1000, strict=True)
    min_interval_days: int = Field(ge=1, le=365, strict=True)
    max_interval_days: int = Field(ge=1, le=365, strict=True)

    @model_validator(mode="after")
    def validate_days(self):
        if self.min_interval_days >= self.max_interval_days:
            raise ValueError("Минимальный интервал должен быть меньше максимального")
        return self


# --- Readings ---
class RecognitionItemResult(BaseModel):
    recognition_id: UUID
    meter_id: int
    filename: str
    ok: bool
    recognized_value: float | None = None
    raw_digits: str | None = None
    digit_hint: str | None = Field(default=None, pattern=r"^[0-9?]{2,14}$")
    confidence: float | None = Field(default=None, ge=0, le=1)
    display_mode: Literal["drum", "multi_dial"]
    error: str | None = None
    expires_at: UTCDateTime


class ReadingCreate(Input):
    request_id: UUID
    meter_id: int = Field(gt=0, le=2**63 - 1, strict=True)
    expected_scale_version: int | None = Field(default=None, ge=1, le=2**63 - 1, strict=True)
    previous_reading_id: int | None = Field(gt=0, le=2**63 - 1, strict=True)
    recognition_id: UUID | None = None
    reading_date: AwareDatetime
    final_value: Decimal = Field(ge=0, lt=10**10, decimal_places=4, allow_inf_nan=False)
    manual_comment: str | None = Field(default=None, max_length=500)
    allow_decrease: bool = Field(default=False, strict=True)

    @field_validator("final_value", mode="before")
    @classmethod
    def numeric(cls, value):
        if type(value) not in (int, float, Decimal):
            raise ValueError("Введите число")
        return value

    @field_validator("reading_date")
    @classmethod
    def noon(cls, value):
        try:
            utc = as_utc(value)
        except OverflowError as exc:
            raise ValueError("Дата выходит за допустимые границы UTC") from exc
        if (utc.hour, utc.minute, utc.second, utc.microsecond) != (12, 0, 0, 0):
            raise ValueError("Передайте дату съёма с временем 12:00 UTC")
        return utc


class ReadingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    meter_id: int
    user_id: int
    reading_date: UTCDateTime
    recognized_value: float | None
    final_value: float
    consumption_delta: float | None
    is_manual_override: bool
    manual_comment: str | None
    recognition_confidence: float | None
    recognition_id: UUID | None = None
    image_url: str | None = None
    allow_decrease: bool
    billing_status: str
    billing_mode: Literal["mock", "external"] = Field(default_factory=config.billing_mode)
    created_at: UTCDateTime
    anomalies: list[AnomalyOut] = Field(default_factory=list)


# --- Notifications ---
class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    reading_id: int | None
    meter_id: int | None = None
    title: str
    message: str
    severity: str
    is_read: bool
    created_at: UTCDateTime


# --- Billing ---
class BillingLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    reading_id: int
    mode: Literal["mock", "external"]
    status_code: int | None
    status: str
    response_text: str | None
    created_at: UTCDateTime


class ReportRow(BaseModel):
    reading_id: int
    reading_date: UTCDateTime
    serial_number: str
    location: str
    meter_type: str
    owner_name: str
    decimal_digits: int
    unit: str
    recognized_value: float | None
    final_value: float
    consumption_delta: float | None
    is_manual_override: bool
    manual_comment: str | None
    anomalies: list[str]
    billing_status: str


class Summary(BaseModel):
    total_meters: int
    total_readings: int
    total_anomalies: int
    manual_overrides: int
    billing_sent: int
    rows: list[ReportRow]


class ErrorDetail(BaseModel):
    code: str
    message: str
    fields: dict[str, str]
    context: dict


class ErrorResponse(BaseModel):
    error: ErrorDetail
