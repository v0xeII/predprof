"""SQLite + SQLAlchemy 2.0 database setup and initial seeding."""
from __future__ import annotations

from collections.abc import Generator
from datetime import datetime, timezone

from fastapi import Request
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app import config
from app.dates import sqlite_moscow_day


class Base(DeclarativeBase):
    pass


def _create_engine(url: str):
    connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    eng = create_engine(url, connect_args=connect_args, future=True)

    if url.startswith("sqlite"):
        @event.listens_for(eng, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record):
            dbapi_connection.create_function("moscow_day", 1, sqlite_moscow_day, deterministic=True)
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.close()

    return eng


engine = _create_engine(config.DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db(request: Request) -> Generator[Session, None, None]:
    with SessionLocal() as db:
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.url.path not in {
            "/api/auth/login", "/api/recognitions",
        }:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        yield db


def init_db(target_engine=None) -> None:
    """Create tables and seed default admin account and anomaly settings."""
    from app import models  # noqa: F401
    from app.auth import hash_password, verify_password
    from app.migrations import migrate

    eng = target_engine or engine
    with Session(eng) as db, db.begin():
        conn = db.connection()
        conn.exec_driver_sql("BEGIN IMMEDIATE")
        migrate(conn)
        if db.scalar(select(models.User.id).limit(1)) is None:
            admin = models.User(
                username=config.ADMIN_USERNAME.strip().casefold(),
                email=config.ADMIN_EMAIL.strip().casefold(),
                full_name=config.ADMIN_FULL_NAME,
                password_hash=hash_password(config.initial_admin_password()),
                role="admin",
                is_blocked=False,
                created_at=datetime.now(timezone.utc),
            )
            db.add(admin)
        else:
            admins = db.scalars(select(models.User).filter_by(role="admin", is_blocked=False)).all()
            if not admins:
                raise RuntimeError("В базе нет активного администратора")
            for admin in admins:
                if verify_password("admin123", admin.password_hash):
                    raise RuntimeError("Замените стандартный пароль администратора в старой базе")

        settings = db.query(models.AnomalySettings).filter(models.AnomalySettings.id == 1).first()
        if not settings:
            settings = models.AnomalySettings(
                id=1,
                max_growth_percent=config.DEFAULT_MAX_GROWTH_PERCENT,
                min_interval_days=config.DEFAULT_MIN_INTERVAL_DAYS,
                max_interval_days=config.DEFAULT_MAX_INTERVAL_DAYS,
                updated_at=datetime.now(timezone.utc),
            )
            db.add(settings)
