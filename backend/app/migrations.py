"""Миграции SQLite. Версия 0 соответствует исходным моделям без HTTP API."""
from decimal import Decimal

from sqlalchemy import inspect

from app.database import Base


def _upgrade_legacy(conn):
    sql = conn.exec_driver_sql
    sql("ALTER TABLE meters ADD COLUMN archived_at DATETIME")
    sql("ALTER TABLE meters ADD COLUMN serial_key VARCHAR(240)")
    for mid, serial in sql("SELECT id, serial_number FROM meters").all():
        sql("UPDATE meters SET serial_key=? WHERE id=?", (serial.strip().casefold(), mid))
    sql("CREATE UNIQUE INDEX uq_meter_serial ON meters(serial_key)")
    sql("ALTER TABLE readings ADD COLUMN request_id VARCHAR(36)")
    sql("ALTER TABLE readings ADD COLUMN request_hash VARCHAR(64)")
    sql("ALTER TABLE readings ADD COLUMN allow_decrease BOOLEAN NOT NULL DEFAULT 0")
    sql("CREATE UNIQUE INDEX uq_reading_request ON readings(user_id, request_id)")
    sql("CREATE INDEX ix_reading_history ON readings(meter_id, reading_date, id)")
    sql("CREATE UNIQUE INDEX uq_reading_anomaly ON anomalies(reading_id, anomaly_type)")

    before = sql("SELECT count(*) FROM readings").scalar_one()
    for column in ("recognized_value", "final_value", "consumption_delta"):
        required = " NOT NULL DEFAULT 0" if column == "final_value" else ""
        sql(f"ALTER TABLE readings ADD COLUMN scaled INTEGER{required}")
        rows = sql(f"""SELECT r.id, r.{column}, m.decimal_digits FROM readings r
                       JOIN meters m ON m.id=r.meter_id WHERE r.{column} IS NOT NULL""")
        for rid, value, digits in rows:
            number = Decimal(str(value))
            scaled = round(number * 10000)
            if round(Decimal(scaled) / 10000, digits) != round(number, digits):
                raise ValueError(f"Проверьте точность {column} в записи {rid}")
            sql("UPDATE readings SET scaled=? WHERE id=?", (scaled, rid))
        sql(f"ALTER TABLE readings DROP COLUMN {column}")
        sql(f"ALTER TABLE readings RENAME COLUMN scaled TO {column}")
    if sql("SELECT count(*) FROM readings").scalar_one() != before:
        raise RuntimeError("При переносе изменилось число показаний")
    decrease = sql("""
        SELECT id FROM (
            SELECT id, final_value, lag(final_value) OVER
                (PARTITION BY meter_id ORDER BY moscow_day(reading_date), id) AS prior FROM readings
        ) WHERE final_value < prior
    """).first()
    if decrease:
        raise ValueError(f"В старой базе есть снижение без подтверждения. Проверьте запись {decrease[0]}")


def migrate(conn):
    version = conn.exec_driver_sql("PRAGMA user_version").scalar_one()
    if version > 2:
        raise RuntimeError("Версия базы новее версии приложения")
    legacy = False
    if version == 0:
        legacy = inspect(conn).has_table("meters")
        Base.metadata.create_all(conn)
        if legacy:
            _upgrade_legacy(conn)
        # Вход и регистрация сравнивают нормализованные строки.
        for uid, username, email in conn.exec_driver_sql("SELECT id, username, email FROM users").all():
            conn.exec_driver_sql("UPDATE users SET username=?, email=? WHERE id=?",
                                 (username.strip().casefold(), email.strip().casefold(), uid))
        if conn.exec_driver_sql("PRAGMA foreign_key_check").first():
            raise RuntimeError("Нарушена целостность связей в БД")
    if version == 1 or legacy:
        Base.metadata.tables["recognitions"].create(conn, checkfirst=True)
        sql = conn.exec_driver_sql
        sql("ALTER TABLE meters ADD COLUMN scale_version INTEGER NOT NULL DEFAULT 1")
        sql("ALTER TABLE readings ADD COLUMN recognition_id VARCHAR(36) REFERENCES recognitions(id)")
        sql("CREATE UNIQUE INDEX uq_readings_recognition ON readings(recognition_id)")
    if version < 2:
        conn.exec_driver_sql("PRAGMA user_version=2")
