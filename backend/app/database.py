"""SQLite + SQLAlchemy 2.0 database setup and initial seeding."""
from __future__ import annotations

from collections.abc import Generator
from datetime import datetime, timezone

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app import config


class Base(DeclarativeBase):
    pass


def _create_engine(url: str):
    connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    eng = create_engine(url, connect_args=connect_args, future=True)

    if url.startswith("sqlite"):
        @event.listens_for(eng, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record):
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.close()

    return eng


engine = _create_engine(config.DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db(target_engine=None) -> None:
    """Create tables and seed default admin account and anomaly settings."""
    from app import models  # noqa: F401
    from app.auth import hash_password

    eng = target_engine or engine
    Base.metadata.create_all(bind=eng)

    session_factory = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    with session_factory() as db:
        admin = db.query(models.User).filter(models.User.username == config.ADMIN_USERNAME).first()
        if not admin:
            admin = models.User(
                username=config.ADMIN_USERNAME,
                email=config.ADMIN_EMAIL,
                full_name=config.ADMIN_FULL_NAME,
                password_hash=hash_password(config.ADMIN_PASSWORD),
                role="admin",
                is_blocked=False,
                created_at=datetime.now(timezone.utc),
            )
            db.add(admin)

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

        db.commit()
