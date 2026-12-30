import asyncio
import hashlib
import secrets
import threading
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from jinja2 import pass_context
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import __version__
from app.authors import router as author_router
from app.config import Settings, trusted_host_authorities
from app.db import build_engine
from app.drafts import page_headers, router as drafts_router
from app.media import MediaDecodeGate, router as media_router
from app.media_cleanup import cleanup_loop
from app.middleware import SecurityMiddleware
from app.public_cache import PublicArticleCache
from app.rate_limit import RateLimitMiddleware, SharedRateLimiter
from app.security_log import log_event

APP_DIR = Path(__file__).resolve().parent
AI_WORKER_CSP = (
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'; "
    "connect-src https://huggingface.co https://*.cdn.hf.co "
    "https://cas-bridge.xethub.hf.co https://raw.githubusercontent.com data:"
)


class NoCacheStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers.setdefault("Cache-Control", "no-cache")
        return response


class JSONBodyLimitMiddleware:
    """Reject oversized JSON bodies before FastAPI parses them."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def too_large(self, scope, receive, send):
        from app.rate_limit import classify_rate_limit

        state = scope.get("state") or {}
        path = scope.get("path", "")
        classified = classify_rate_limit(scope.get("method", ""), path)
        route = classified[1] if classified else "request-body"
        log_event(
            "request.too_large", status=413, route=route,
            request_id=state.get("request_id"), reason="body_limit",
        )
        response = JSONResponse(
            {"detail": "Request body too large"}, status_code=413, headers={"Cache-Control": "no-store"}
        )
        await response(scope, receive, send)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        method = scope.get("method", "")
        path = scope.get("path", "")
        if method not in {"POST", "PUT", "PATCH"} or path.rstrip("/") == "/media/images":
            return await self.app(scope, receive, send)
        # FastAPI parses JSON bodies without Content-Type and with +json
        # subtypes, so limit every non-upload write method regardless of the
        # declared media type. Conflicting duplicate lengths are safe because
        # the streamed body is counted as well.
        for key, value in scope.get("headers", []):
            if key.lower() != b"content-length":
                continue
            try:
                if int(value) > self.max_bytes:
                    return await self.too_large(scope, receive, send)
            except ValueError:
                continue
        chunks = []
        total = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            if message["type"] != "http.request":
                continue
            body = message.get("body", b"")
            total += len(body)
            if total > self.max_bytes:
                return await self.too_large(scope, receive, send)
            chunks.append(body)
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)

        async def replay():
            nonlocal body
            if body is not None:
                current, body = body, None
                return {"type": "http.request", "body": current, "more_body": False}
            # A completed body is not a disconnect. AI waits for the real
            # transport event while the upstream completion is pending.
            return await receive()

        await self.app(scope, replay, send)


def create_app() -> FastAPI:
    settings = Settings()
    if settings.media_dir.resolve().is_relative_to((APP_DIR / "static").resolve()):
        raise ValueError("MARKLETTO_MEDIA_DIR must be outside the static directory")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.engine = build_engine(settings)
        app.state.rate_limiter.set_engine(app.state.engine)
        cleanup_task = asyncio.create_task(cleanup_loop(app))
        try:
            yield
        finally:
            cleanup_task.cancel()
            with suppress(asyncio.CancelledError):
                await cleanup_task
            app.state.engine.dispose()

    app = FastAPI(
        title="Markletto", version=__version__, lifespan=lifespan,
        docs_url="/docs" if settings.api_docs_enabled else None,
        redoc_url="/redoc" if settings.api_docs_enabled else None,
        openapi_url="/openapi.json" if settings.api_docs_enabled else None,
    )
    app.state.security_settings = settings
    app.state.public_origin = str(settings.public_origin).rstrip("/")
    app.state.local_http_mode = settings.local_http_mode
    app.state.trusted_hosts = trusted_host_authorities(
        app.state.public_origin, settings.local_http_mode
    )
    app.state.media_dir = settings.media_dir.resolve()
    app.state.max_image_upload_bytes = settings.max_image_upload_bytes
    app.state.max_media_storage_bytes = settings.max_media_storage_bytes
    app.state.article_limits = {
        "title": settings.title_max_length,
        "author_name": settings.author_name_max_length,
    }
    app.state.media_upload_slots = asyncio.Semaphore(2)
    app.state.media_decode_gate = MediaDecodeGate()
    app.state.media_write_lock = threading.Lock()
    app.state.public_cache = PublicArticleCache()
    app.state.rate_limiter = SharedRateLimiter(budgets={
        "write": settings.rate_limit_write_per_minute,
        "upload": settings.rate_limit_upload_per_minute,
        "preview": settings.rate_limit_preview_per_minute,
        "ai": settings.ai_requests_per_minute,
    })
    app.add_middleware(JSONBodyLimitMiddleware, max_bytes=settings.max_json_body_bytes)
    app.add_middleware(RateLimitMiddleware, limiter=app.state.rate_limiter)
    app.add_middleware(SecurityMiddleware, local_http_mode=settings.local_http_mode)

    app.include_router(author_router)
    app.include_router(drafts_router)
    app.include_router(media_router)
    if settings.ai_mode == "server":
        from app.ai import router as ai_router
        app.include_router(ai_router)

    @app.api_route("/static/editor/local-ai-worker.js", methods=["GET", "HEAD"], include_in_schema=False)
    def ai_worker():
        if settings.ai_mode != "webllm":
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

    static_root = (APP_DIR / "static").resolve()
    static_versions: dict[tuple[str, int, int], str] = {}

    def static_version(path: str) -> str:
        target = (static_root / path.lstrip("/")).resolve()
        if not target.is_relative_to(static_root) or not target.is_file():
            return ""
        stat = target.stat()
        key = (str(target), stat.st_mtime_ns, stat.st_size)
        if key not in static_versions:
            static_versions[key] = hashlib.sha256(target.read_bytes()).hexdigest()[:12]
        return static_versions[key]

    @pass_context
    def static_url(context, path: str) -> str:
        request = context["request"]
        clean = path if path.startswith("/") else "/" + path
        url = str(request.url_for("static", path=clean))
        version = static_version(clean)
        return f"{url}?v={version}" if version else url

    app.mount("/static", NoCacheStaticFiles(directory=static_root), name="static")
    app.state.templates = Jinja2Templates(directory=APP_DIR / "templates")
    app.state.templates.env.globals.update(
        editor_ai_enabled=settings.ai_enabled,
        editor_ai_mode=settings.ai_mode,
        editor_ai_model_name=settings.ai_model_name if settings.ai_mode == "server" else "",
        editor_default_theme=settings.default_theme,
        editor_theme_switcher_enabled=settings.theme_switcher_enabled,
        title_max_length=settings.title_max_length,
        author_name_max_length=settings.author_name_max_length,
        allow_external_images=settings.allow_external_images,
        allow_indexing=settings.allow_indexing,
        static_url=static_url,
    )

    @app.get("/", response_class=HTMLResponse)
    def home(request: Request):
        nonce = secrets.token_urlsafe(16)
        return app.state.templates.TemplateResponse(
            request, "index.html",
            {"csp_nonce": nonce},
            headers=page_headers(
                nonce,
                allow_external_images=settings.allow_external_images,
                allow_indexing=settings.allow_indexing,
                embeddable=False,
                local_http_mode=settings.local_http_mode,
            ),
        )

    @app.get("/health", responses={503: {"description": "PostgreSQL unavailable"}})
    def health(request: Request):
        try:
            with request.app.state.engine.connect() as conn:
                conn.execute(text("SELECT 1"))
        except SQLAlchemyError:
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ok"}

    @app.get("/version")
    def version():
        return {"version": __version__}

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return FileResponse(
            static_root / "favicon.ico",
            media_type="image/x-icon",
            headers={"Cache-Control": "no-cache"},
        )

    return app
