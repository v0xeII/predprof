from decimal import Decimal

import pytest
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError

from app import config
from app.database import _create_engine, init_db
from app.migrations import migrate
from app.models import ReadingValue


@pytest.fixture
def legacy(tmp_path):
    engine = _create_engine(f"sqlite:///{tmp_path.as_posix()}/legacy.db")
    with engine.begin() as conn:
        sql = conn.exec_driver_sql
        sql("CREATE TABLE meters (id INTEGER PRIMARY KEY, serial_number TEXT, decimal_digits INTEGER)")
        sql("INSERT INTO meters VALUES (1,'0000123А',4)")
        sql("""CREATE TABLE readings (id INTEGER PRIMARY KEY, meter_id INTEGER, user_id INTEGER,
            reading_date DATETIME, recognized_value FLOAT, final_value FLOAT, consumption_delta FLOAT)""")
        sql("INSERT INTO readings VALUES (1,1,1,'2026-01-01',NULL,0,NULL)")
        sql("INSERT INTO readings VALUES (2,1,1,'2026-02-01',157.827,157.8271,157.8271)")
    try:
        yield engine
    finally:
        engine.dispose()


def test_migration_idempotent(legacy):
    for _ in range(2):
        with legacy.begin() as conn:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            migrate(conn)
            sql = conn.exec_driver_sql
            assert sql("PRAGMA user_version").scalar_one() == 2
            assert sql("SELECT serial_number, serial_key FROM meters").one() == ("0000123А", "0000123а")
            assert sql("SELECT recognized_value, final_value, consumption_delta FROM readings ORDER BY id").all() == [
                (None, 0, None), (1578270, 1578271, 1578271)]
            assert ReadingValue().process_result_value(1578271, None) == Decimal("157.8271")


def test_legacy_conflict_rolls_back(legacy):
    with legacy.begin() as conn:
        conn.exec_driver_sql("INSERT INTO meters VALUES (2, '0000123а', 3)")
    with pytest.raises(IntegrityError):
        init_db(legacy)
    with legacy.connect() as conn:
        assert conn.exec_driver_sql("PRAGMA user_version").scalar_one() == 0
        assert "serial_key" not in {col["name"] for col in inspect(conn).get_columns("meters")}
        assert conn.exec_driver_sql("SELECT final_value FROM readings WHERE id=2").scalar_one() == 157.8271


def test_legacy_same_day_order_keeps_source_times(legacy):
    with legacy.begin() as conn:
        sql = conn.exec_driver_sql
        sql("BEGIN IMMEDIATE")
        sql("UPDATE readings SET reading_date='2026-01-02 18:00:00' WHERE id=1")
        sql("UPDATE readings SET reading_date='2026-01-01 21:00:00' WHERE id=2")
        migrate(conn)
        assert sql("SELECT reading_date FROM readings ORDER BY id").scalars().all() == [
            "2026-01-02 18:00:00", "2026-01-01 21:00:00",
        ]


def test_generated_admin_password(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.delenv("ADMIN_PASSWORD")
    value = config.initial_admin_password()
    assert len(value) >= 32 and config.initial_admin_password() == value
    monkeypatch.setenv("ADMIN_PASSWORD", "admin123")
    with pytest.raises(RuntimeError):
        config.initial_admin_password()


def test_v1_adds_optional_photo_without_rescaling(tmp_path):
    engine = _create_engine(f"sqlite:///{tmp_path.as_posix()}/v1.db")
    try:
        with engine.begin() as conn:
            sql = conn.exec_driver_sql
            sql("CREATE TABLE users (id INTEGER PRIMARY KEY)")
            sql("CREATE TABLE meters (id INTEGER PRIMARY KEY)")
            sql("CREATE TABLE readings (id INTEGER PRIMARY KEY, final_value INTEGER NOT NULL)")
            sql("INSERT INTO meters VALUES (1)")
            sql("INSERT INTO readings VALUES (1, 1578270)")
            sql("PRAGMA user_version=1")
        with engine.begin() as conn:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            migrate(conn)
            sql = conn.exec_driver_sql
            assert sql("PRAGMA user_version").scalar_one() == 2
            assert sql("SELECT scale_version FROM meters").scalar_one() == 1
            assert sql("SELECT final_value, recognition_id FROM readings").one() == (1578270, None)
            assert sql("PRAGMA foreign_key_check").first() is None
            assert sql("SELECT count(*) FROM recognitions").scalar_one() == 0
    finally:
        engine.dispose()
