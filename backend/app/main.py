import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from fastapi import Depends, FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException

from app import accounts, config, meters, photos, readings, reports
from app.database import init_db
from app.dependencies import DB
from app.errors import ApiError, check_origin, handle_error
from app.models import AnomalySettings
from app.schemas import ErrorResponse
from app.services.storage import purge_expired


async def cleanup_loop():
    while True:
        await asyncio.sleep(3600)
        try:
            await asyncio.to_thread(purge_expired)
        except Exception:
            logging.getLogger(__name__).exception("Ошибка при очистке временных фотографий")


@asynccontextmanager
async def lifespan(app):
    init_db()
    purge_expired()
    cleanup = asyncio.create_task(cleanup_loop())
    try:
        yield
    finally:
        cleanup.cancel()
        with suppress(asyncio.CancelledError):
            await cleanup


def create_app():
    app = FastAPI(title="Отсчёт", lifespan=lifespan, dependencies=[Depends(check_origin)],
                  responses={code: {"model": ErrorResponse} for code in ("4XX", "5XX")})
    for error in (HTTPException, RequestValidationError, Exception):
        app.add_exception_handler(error, handle_error)
    for router in (accounts.router, meters.router, readings.router, photos.router, reports.router):
        app.include_router(router, prefix="/api")

    @app.get("/api/health")
    def health(db: DB):
        try:
            if db.get(AnomalySettings, 1):
                return {"status": "ok"}
        except SQLAlchemyError:
            pass
        raise ApiError(503, "service_unavailable", "База данных недоступна.")

    dist = config.FRONTEND_DIST_DIR
    if (dist / "index.html").is_file():
        if (dist / "assets").is_dir():
            app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        def index():
            return FileResponse(dist / "index.html")

        for path in ("/", "/meters", "/history", "/admin", "/scan"):
            app.add_api_route(path, index, include_in_schema=False)

        @app.get("/mark.svg", include_in_schema=False)
        def icon():
            return FileResponse(dist / "mark.svg")

        @app.get("/quarter.svg", include_in_schema=False)
        def quarter():
            return FileResponse(dist / "quarter.svg")

        @app.get("/manifest.webmanifest", include_in_schema=False)
        def manifest():
            return FileResponse(dist / "manifest.webmanifest")

    return app


app = create_app()
