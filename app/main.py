import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import __version__
from app.authors import router as author_router
from app.config import Settings
from app.db import build_engine
from app.drafts import PAGE_HEADERS, router as drafts_router
from app.media import router as media_router

APP_DIR = Path(__file__).resolve().parent


def create_app() -> FastAPI:
    settings = Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.engine = build_engine(settings)
        app.state.media_upload_slots = asyncio.Semaphore(2)
        try:
            yield
        finally:
            app.state.engine.dispose()

    app = FastAPI(title="Markletto", version=__version__, lifespan=lifespan)
    app.state.public_origin = str(settings.public_origin).rstrip("/")
    app.state.media_dir = settings.media_dir.resolve()
    if app.state.media_dir.is_relative_to((APP_DIR / "static").resolve()):
        raise ValueError("MARKLETTO_MEDIA_DIR must be outside the static directory")
    app.include_router(author_router)
    app.include_router(drafts_router)
    app.include_router(media_router)
    app.mount("/static", StaticFiles(directory=APP_DIR / "static"), name="static")
    app.state.templates = Jinja2Templates(directory=APP_DIR / "templates")

    @app.get("/", response_class=HTMLResponse)
    def home(request: Request):
        return app.state.templates.TemplateResponse(
            request=request, name="index.html", headers=PAGE_HEADERS
        )

    @app.get("/health", responses={503: {"description": "PostgreSQL unavailable"}})
    def health(request: Request):
        try:
            with request.app.state.engine.connect() as conn:
                conn.execute(text("SELECT 1"))
        except SQLAlchemyError:
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ok"}

    return app
