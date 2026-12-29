import asyncio
import json
import os
import signal
import struct
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from urllib.parse import SplitResult, urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from app.authors import (
    BrowserIdentity, WriteAuthor, author_token, current_identity, deny_request,
    lookup_session, require_same_origin,
)
from app.markdown import image_details
from app.models import Article, ArticlePermission, MediaImage, article_images
from app.security_log import log_request_event

router = APIRouter()
PRIVATE = {"Cache-Control": "private, no-store"}
IMAGE_HEADERS = {
    **PRIVATE,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
}
FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
MAX_STORED = 24 * 1024 * 1024
MAX_CONCURRENT_DECODES = 2
MAX_DECODE_QUEUE = 4
WORKER_TIMEOUT_SECONDS = 8
WORKER_MEMORY_LIMIT = 512 * 1024 * 1024
WORKER_CPU_LIMIT = 8
MEDIA_LOCK_KEY = 0x4D4B4D45  # "MKME" advisory transaction lock for attachment/cleanup
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
WORKER_SCRIPT = Path(__file__).with_name("media_worker.py")
IMAGE_PATH_PREFIX = "/media/images/"


def media_error(status: int, detail: str) -> HTTPException:
    return HTTPException(status, detail, headers=PRIVATE)


async def read_upload(request: Request) -> bytearray:
    data = bytearray()
    limit = request.app.state.max_image_upload_bytes
    try:
        async with asyncio.timeout(20):
            async for chunk in request.stream():
                if len(data) + len(chunk) > limit:
                    raise media_error(413, "Image upload is too large")
                data.extend(chunk)
    except TimeoutError:
        raise media_error(408, "Image upload timed out") from None
    except ClientDisconnect:
        raise media_error(400, "Image upload was interrupted") from None
    return data


class MediaDecodeGate:
    """Bounded decode concurrency with a bounded waiting queue."""

    def __init__(self, max_active: int = MAX_CONCURRENT_DECODES, max_waiting: int = MAX_DECODE_QUEUE):
        self._semaphore = asyncio.Semaphore(max_active)
        self.max_waiting = max_waiting
        self.waiting = 0
        self._lock = asyncio.Lock()

    async def __aenter__(self):
        async with self._lock:
            if self.waiting >= self.max_waiting:
                raise HTTPException(
                    429, "Image processing is busy", headers={**PRIVATE, "Retry-After": "1"}
                )
            self.waiting += 1
        try:
            await self._semaphore.acquire()
        finally:
            async with self._lock:
                self.waiting -= 1
        return self

    async def __aexit__(self, exc_type, exc, tb):
        self._semaphore.release()
        return False


def _worker_env() -> dict[str, str]:
    env = {"PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    if os.name == "nt":
        for key in ("SYSTEMROOT", "WINDIR"):
            if os.environ.get(key):
                env[key] = os.environ[key]
    return env


def _worker_limits() -> None:  # pragma: no cover - exercised on POSIX containers
    try:
        import resource
    except ImportError:
        return
    try:
        resource.setrlimit(resource.RLIMIT_AS, (WORKER_MEMORY_LIMIT, WORKER_MEMORY_LIMIT))
        resource.setrlimit(resource.RLIMIT_CPU, (WORKER_CPU_LIMIT, WORKER_CPU_LIMIT))
        resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_STORED, MAX_STORED))
    except (ValueError, OSError):
        pass


def _worker_command(format_name: str) -> list[str]:
    return [sys.executable, "-I", str(WORKER_SCRIPT), format_name]


def decode_image_isolated(data: bytes, format_name: str) -> bytes:
    """Decode and re-encode an image in a separate, resource-limited process."""
    with tempfile.TemporaryDirectory(prefix="markletto-decode-") as workdir:
        command = _worker_command(format_name)
        kwargs = {}
        if os.name == "posix":
            kwargs["start_new_session"] = True
            kwargs["preexec_fn"] = _worker_limits
        process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=workdir,
            env=_worker_env(),
            **kwargs,
        )
        try:
            stdout, stderr = process.communicate(data, timeout=WORKER_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            if os.name == "posix":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except OSError:
                    process.kill()
            else:
                process.kill()
            process.communicate()
            raise media_error(503, "Image processing timed out. Please try again.") from None
    if process.returncode != 0:
        code = 503
        detail = "Image processing is unavailable. Please try again."
        if len(stderr) <= 4096:
            try:
                payload = json.loads(stderr.decode("utf-8", "replace"))
                code = int(payload.get("code", 415))
                detail = str(payload.get("detail") or "")
            except (ValueError, TypeError, json.JSONDecodeError):
                pass
        if code == 413:
            raise media_error(
                413,
                detail if detail in {"Image dimensions are too large", "Decoded image is too large to store"}
                else "Image dimensions are too large",
            )
        if code == 415:
            raise media_error(
                415,
                "Only single-frame PNG, JPEG and WebP images are allowed"
                if detail.startswith("Only single-frame") else "Invalid or unsupported image",
            )
        raise media_error(503, "Image processing is unavailable. Please try again.")
    if len(stdout) > MAX_STORED:
        raise media_error(413, "Decoded image is too large to store")
    if not stdout.startswith(PNG_SIGNATURE):
        raise media_error(503, "Image processing is unavailable. Please try again.")
    return stdout


def stored_total_bytes(root: Path) -> int:
    if not root.is_dir():
        return 0
    total = 0
    for path in root.iterdir():
        try:
            if path.is_file() and not path.name.startswith(".tmp-"):
                total += path.stat().st_size
        except OSError:
            continue
    return total


def upload_image(
    request: Request, png: bytes, identity: BrowserIdentity
) -> Response:
    root = request.app.state.media_dir
    image_id = uuid4()
    path = stored_path(root, image_id)
    temp_path = root / f".tmp-{image_id}.png"
    with Session(request.app.state.engine) as session:
        session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MEDIA_LOCK_KEY})
        root.mkdir(parents=True, exist_ok=True)
        if stored_total_bytes(root) + len(png) > request.app.state.max_media_storage_bytes:
            raise media_error(413, "Image storage limit reached")
        session.add(MediaImage(id=image_id, author_id=identity.author_id))
        session.flush()
        try:
            with temp_path.open("xb") as file:
                file.write(png)
                file.flush()
                os.fsync(file.fileno())
            if path.exists():
                raise media_error(503, "Image storage is unavailable. Please try again.")
            os.replace(temp_path, path)
        except HTTPException:
            temp_path.unlink(missing_ok=True)
            raise
        except OSError:
            temp_path.unlink(missing_ok=True)
            raise media_error(503, "Image storage is unavailable. Please try again.") from None
        try:
            session.commit()
        except Exception:
            # An uncertain commit may still have persisted the row; preserve
            # the file until cleanup can verify orphan status.
            raise
        response = Response(
            status_code=201,
            headers={**PRIVATE, "Location": request.url_for("get_image", image_id=image_id).path},
        )
        return response


@router.post("/media/images", status_code=201)
async def create_image(request: Request, identity: WriteAuthor):
    if identity is None:
        deny_request(request, 403, "Write session required", "session_required", headers=PRIVATE)
    content_type = request.headers.get("content-type", "").lower()
    format_name = FORMATS.get(content_type)
    if format_name is None or request.headers.get("content-encoding", "identity") != "identity":
        log_request_event(request, "media.rejected", status=415, reason="unsupported_type")
        raise media_error(415, "Upload a PNG, JPEG or WebP image")
    gate = request.app.state.media_decode_gate
    try:
        async with gate:
            data = await read_upload(request)
            png = await run_in_threadpool(decode_image_isolated, bytes(data), format_name)
            return await run_in_threadpool(upload_image, request, png, identity)
    except HTTPException as error:
        if error.status_code == 429:
            log_request_event(
                request, "rate_limit.exceeded", status=429, reason="decode_queue"
            )
        else:
            reasons = {408: "upload_timeout", 413: "too_large", 415: "invalid_image", 503: "decode_unavailable"}
            log_request_event(
                request, "media.rejected", status=error.status_code,
                reason=reasons.get(error.status_code, "rejected"),
            )
        raise


def stored_path(root: Path, image_id: UUID) -> Path:
    return root / f"{image_id}.png"


def public_image_ids():
    return (
        select(MediaImage.id)
        .join(article_images, article_images.c.image_id == MediaImage.id)
        .join(Article, Article.id == article_images.c.article_id)
        .where(Article.status == "published", Article.author_id == MediaImage.author_id)
    )


def _session_has_linked_permission(
    session: Session, image_id: UUID, identity: BrowserIdentity
) -> bool:
    return session.scalar(
        select(ArticlePermission.article_id)
        .join(article_images, article_images.c.article_id == ArticlePermission.article_id)
        .join(Article, Article.id == ArticlePermission.article_id)
        .where(
            article_images.c.image_id == image_id,
            ArticlePermission.session_id == identity.session_id,
            ArticlePermission.revoked_at.is_(None),
            ArticlePermission.expires_at > func.now(),
            Article.author_id == identity.author_id,
        )
        .limit(1)
    ) is not None


@router.head("/media/images/{image_id}", include_in_schema=False, name="head_image")
@router.get("/media/images/{image_id}", name="get_image")
def get_image(request: Request, image_id: UUID):
    with Session(request.app.state.engine) as session:
        image = session.get(MediaImage, image_id)
        if image is None or image.delete_requested_at is not None:
            log_request_event(request, "access.denied", status=404, reason="image_not_found")
            raise media_error(404, "Image not found")
        published = session.scalar(select(public_image_ids().where(MediaImage.id == image_id).exists()))
        if not published:
            identity = current_identity(request, session)
            if identity is None or identity.author_id != image.author_id:
                log_request_event(request, "access.denied", status=404, reason="image_not_found")
                raise media_error(404, "Image not found")
            linked = session.scalar(
                select(article_images.c.article_id).where(article_images.c.image_id == image_id).limit(1)
            )
            if linked is not None and not _session_has_linked_permission(session, image_id, identity):
                log_request_event(request, "access.denied", status=404, reason="image_not_found")
                raise media_error(404, "Image not found")
    path = stored_path(request.app.state.media_dir, image_id)
    if not path.is_file():
        raise media_error(404, "Image not found")
    headers = {**IMAGE_HEADERS, "Cross-Origin-Resource-Policy": "cross-origin"} if published else IMAGE_HEADERS
    return FileResponse(path, media_type="image/png", headers=headers)


def origin_key(url: SplitResult) -> tuple[str, str | None, int]:
    port = url.port
    return url.scheme, url.hostname, 443 if port is None else port


def local_image_entries_from(
    prefix: str, public_origin: str, markdown: str
) -> Iterator[tuple[UUID, str]]:
    """Resolve local image URLs and descriptions in Markdown order."""
    origin = origin_key(urlsplit(public_origin))
    for url, description in image_details(markdown):
        parsed = urlsplit(url)
        if parsed.scheme:
            try:
                if origin_key(parsed) != origin:
                    continue
            except ValueError:
                continue  # Invalid explicit port.
        if parsed.path.startswith(prefix):
            suffix = parsed.path.removeprefix(prefix)
            try:
                image_id = UUID(suffix)
            except ValueError:
                continue
            if suffix == str(image_id):
                yield image_id, description


def local_image_references_from(prefix: str, public_origin: str, markdown: str) -> Iterator[UUID]:
    """Resolve local image URLs in Markdown order using the configured origin."""
    for image_id, _ in local_image_entries_from(prefix, public_origin, markdown):
        yield image_id


def local_image_references(request: Request, markdown: str) -> Iterator[UUID]:
    prefix = request.url_for("get_image", image_id=UUID(int=0)).path.rsplit("/", 1)[0] + "/"
    yield from local_image_references_from(prefix, request.app.state.public_origin, markdown)


def local_image_entries(request: Request, markdown: str) -> Iterator[tuple[UUID, str]]:
    prefix = request.url_for("get_image", image_id=UUID(int=0)).path.rsplit("/", 1)[0] + "/"
    yield from local_image_entries_from(prefix, request.app.state.public_origin, markdown)


def _png_dimensions(path: Path) -> tuple[int, int] | None:
    try:
        with path.open("rb") as file:
            header = file.read(24)
    except OSError:
        return None
    if len(header) != 24 or not header.startswith(PNG_SIGNATURE) or header[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", header[16:24])
    if width <= 0 or height <= 0:
        return None
    return width, height


def first_public_image(request: Request, session: Session, markdown: str) -> dict | None:
    candidates: dict[UUID, str] = {}
    for image_id, description in local_image_entries(request, markdown):
        candidates.setdefault(image_id, description)
    if not candidates:
        return None
    available = set(session.scalars(public_image_ids().where(MediaImage.id.in_(candidates))))
    for image_id, description in candidates.items():
        if image_id not in available:
            continue
        path = stored_path(request.app.state.media_dir, image_id)
        # Uploads are always stored as PNG; read IHDR directly to avoid running
        # a raster decoder inside the API process.
        dimensions = _png_dimensions(path)
        if dimensions is None:
            continue
        width, height = dimensions
        return {
            "url": request.app.state.public_origin + request.url_for("get_image", image_id=image_id).path,
            "type": "image/png",
            "width": width,
            "height": height,
            "alt": description,
        }
    return None


def first_public_image_url(request: Request, session: Session, markdown: str) -> str | None:
    image = first_public_image(request, session, markdown)
    return image["url"] if image else None


def image_referenced(session: Session, public_origin: str, image_id: UUID) -> bool:
    """Canonical active links are kept in article_images for every article.

    Use this O(1) check inside the media advisory lock; legacy Markdown-only
    references are collected once per cleanup pass before candidates are
    processed.
    """
    return session.scalar(
        select(article_images.c.article_id).where(article_images.c.image_id == image_id).limit(1)
    ) is not None


def update_article_images(request: Request, session: Session, article: Article) -> None:
    """Replace references in the same transaction as the article Markdown."""
    ids = set(local_image_references(request, article.markdown))
    session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": MEDIA_LOCK_KEY})
    old_links = set(
        session.scalars(select(article_images.c.image_id).where(article_images.c.article_id == article.id))
    )
    owned_rows = (
        session.execute(
            select(MediaImage)
            .where(MediaImage.id.in_(ids), MediaImage.author_id == article.author_id)
            .with_for_update()
        ).scalars().all()
        if ids else []
    )
    owned = {row.id: row for row in owned_rows}
    if any(row.delete_requested_at is not None for row in owned_rows):
        log_request_event(request, "media.rejected", status=409, reason="image_delete_pending")
        raise media_error(409, "Image is no longer available")
    now = datetime.now(UTC)
    session.execute(delete(article_images).where(article_images.c.article_id == article.id))
    new_ids = set(owned)
    if new_ids:
        session.execute(insert(article_images), [
            {"article_id": article.id, "image_id": image_id} for image_id in new_ids
        ])
    for image_id in new_ids - old_links:
        row = owned[image_id]
        row.attached_at = now
        row.orphaned_at = None
    removed = old_links - new_ids
    if removed:
        rows = session.execute(
            select(MediaImage).where(MediaImage.id.in_(removed)).with_for_update()
        ).scalars().all()
        for row in rows:
            if row.delete_requested_at is not None:
                continue
            if image_referenced(session, request.app.state.public_origin, row.id):
                row.orphaned_at = None
            else:
                row.orphaned_at = now
