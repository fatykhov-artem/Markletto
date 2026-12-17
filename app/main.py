import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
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
AI_WORKER_CSP = (
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'; "
    "connect-src https://huggingface.co https://*.cdn.hf.co "
    "https://cas-bridge.xethub.hf.co https://raw.githubusercontent.com data:"
)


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
    app.state.article_limits = {
        "title": settings.title_max_length,
        "author_name": settings.author_name_max_length,
    }
    if app.state.media_dir.is_relative_to((APP_DIR / "static").resolve()):
        raise ValueError("MARKLETTO_MEDIA_DIR must be outside the static directory")
    app.include_router(author_router)
    app.include_router(drafts_router)
    app.include_router(media_router)

    @app.api_route("/static/editor/local-ai-worker.js", methods=["GET", "HEAD"], include_in_schema=False)
    def ai_worker():
        if not settings.ai_enabled:
            raise HTTPException(status_code=404)
        return FileResponse(
            APP_DIR / "editor_runtime" / "local-ai-worker.js",
            media_type="text/javascript",
            headers={
                "Content-Security-Policy": AI_WORKER_CSP,
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-cache",
            },
        )

    app.mount("/static", StaticFiles(directory=APP_DIR / "static"), name="static")
    app.state.templates = Jinja2Templates(directory=APP_DIR / "templates")
    app.state.templates.env.globals.update(
        editor_ai_enabled=settings.ai_enabled,
        editor_default_theme=settings.default_theme,
        editor_theme_switcher_enabled=settings.theme_switcher_enabled,
        title_max_length=settings.title_max_length,
        author_name_max_length=settings.author_name_max_length,
    )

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
