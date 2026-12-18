"""Pydantic v2 request and response schemas."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


# --- Auth & Users ---
class UserRegister(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    email: str = Field(min_length=5, max_length=160)
    full_name: str = Field(min_length=2, max_length=160)
    password: str = Field(min_length=6, max_length=128)


class UserLogin(BaseModel):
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
    created_at: datetime


class UserAdminUpdate(BaseModel):
    role: Literal["user", "admin"] | None = None
    is_blocked: bool | None = None


# --- Meters ---
class MeterBase(BaseModel):
    meter_type: Literal["water", "electricity"]
    serial_number: str = Field(min_length=1, max_length=80)
    location: str = Field(min_length=1, max_length=255)
    scale_digits: int = Field(default=5, ge=2, le=10)
    decimal_digits: int = Field(default=3, ge=0, le=4)
    display_mode: Literal["drum", "multi_dial"] = "drum"


class MeterCreate(MeterBase):
    pass


class MeterUpdate(BaseModel):
    meter_type: Literal["water", "electricity"] | None = None
    serial_number: str | None = Field(default=None, min_length=1, max_length=80)
    location: str | None = Field(default=None, min_length=1, max_length=255)
    scale_digits: int | None = Field(default=None, ge=2, le=10)
    decimal_digits: int | None = Field(default=None, ge=0, le=4)
    display_mode: Literal["drum", "multi_dial"] | None = None


class MeterOut(MeterBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    owner_name: str | None = None
    readings_count: int = 0
    latest_value: float | None = None
    latest_date: datetime | None = None
    anomalies_count: int = 0
    created_at: datetime
    updated_at: datetime


# --- Anomalies & Settings ---
class AnomalyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    reading_id: int
    meter_id: int
    anomaly_type: str
    severity: str
    message: str
    details_json: str
    is_resolved: bool
    created_at: datetime


class AnomalySettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    max_growth_percent: float
    min_interval_days: int
    max_interval_days: int
    updated_at: datetime


class AnomalySettingsUpdate(BaseModel):
    max_growth_percent: float = Field(gt=0, le=1000)
    min_interval_days: int = Field(ge=1, le=365)
    max_interval_days: int = Field(ge=1, le=365)


# --- Readings ---
class RecognitionItemResult(BaseModel):
    filename: str
    ok: bool
    recognized_value: float | None = None
    raw_digits: str | None = None
    integer_part: str | None = None
    decimal_part: str | None = None
    confidence: float | None = None
    display_mode: str | None = None
    image_path: str | None = None
    annotated_image_path: str | None = None
    error: str | None = None
    details: dict | None = None


class ReadingCreate(BaseModel):
    meter_id: int
    reading_date: datetime
    recognized_value: float | None = None
    final_value: float = Field(ge=0)
    is_manual_override: bool = False
    manual_comment: str | None = Field(default=None, max_length=500)
    recognition_confidence: float | None = None
    image_path: str | None = None
    annotated_image_path: str | None = None
    allow_decrease: bool = False


class ReadingUpdate(BaseModel):
    final_value: float = Field(ge=0)
    reading_date: datetime | None = None
    manual_comment: str | None = Field(default=None, max_length=500)
    allow_decrease: bool = False


class ReadingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    meter_id: int
    user_id: int
    reading_date: datetime
    recognized_value: float | None
    final_value: float
    consumption_delta: float | None
    is_manual_override: bool
    manual_comment: str | None
    recognition_confidence: float | None
    image_path: str | None
    annotated_image_path: str | None
    billing_status: str
    created_at: datetime
    anomalies: list[AnomalyOut] = Field(default_factory=list)


# --- Notifications ---
class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    reading_id: int | None
    title: str
    message: str
    severity: str
    is_read: bool
    created_at: datetime


# --- Billing ---
class BillingLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    reading_id: int
    target_url: str
    payload_json: str
    status_code: int | None
    status: str
    response_text: str | None
    created_at: datetime
