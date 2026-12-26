"""Календарные дни замеров и время хранения в SQLite."""
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

try:
    MOSCOW = ZoneInfo("Europe/Moscow")
except ZoneInfoNotFoundError:
    # На Windows без базы tzdata используем современное московское время.
    MOSCOW = timezone(timedelta(hours=3))


def as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def moscow_day(value: datetime) -> date:
    return as_utc(value).astimezone(MOSCOW).date()


def sqlite_moscow_day(stamp: str) -> str:
    # datetime.fromisoformat сохраняет микросекунды на границе суток.
    return moscow_day(datetime.fromisoformat(stamp)).isoformat()
