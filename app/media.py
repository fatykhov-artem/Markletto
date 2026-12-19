import asyncio
import warnings
from collections.abc import Iterator
from io import BytesIO
from pathlib import Path
from typing import Annotated
from urllib.parse import SplitResult, urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from app.authors import author_token, create_author, lookup_author, require_same_origin, set_author_cookie
from app.markdown import image_details
from app.models import Article, MediaImage, article_images

router = APIRouter()
PRIVATE = {"Cache-Control": "private, no-store"}
IMAGE_HEADERS = {
    **PRIVATE,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
}
FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
MAX_PIXELS = 16_000_000
MAX_DIMENSION = 8192
MAX_STORED = 24 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.filterwarnings("error", category=Image.DecompressionBombWarning)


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


class CappedImageBuffer(BytesIO):
    def write(self, data: bytes) -> int:
        if self.tell() + len(data) > MAX_STORED:
            raise media_error(413, "Decoded image is too large to store")
        return super().write(data)


def normalize_image(data: bytearray, format_name: str) -> bytes:
    """Validate raster content and save only decoded pixels, without metadata."""
    try:
        source = BytesIO(data)
        with Image.open(source, formats=[format_name]) as image:
            if (
                image.format != format_name
                or getattr(image, "n_frames", 1) != 1
                or image.get_format_mimetype() == "image/apng"
            ):
                raise media_error(415, "Only single-frame PNG, JPEG and WebP images are allowed")
            width, height = image.size
            if max(width, height) > MAX_DIMENSION or width * height > MAX_PIXELS:
                raise media_error(413, "Image dimensions are too large")
            image.verify()
        source.seek(0)
        with Image.open(source, formats=[format_name]) as image:
            image.load()
            oriented = ImageOps.exif_transpose(image)
            alpha = "A" in oriented.getbands() or "transparency" in oriented.info
            pixels = oriented.convert("RGBA" if alpha else "RGB")
            pixels.info.clear()
            output = CappedImageBuffer()
            pixels.save(output, format="PNG")
            return output.getvalue()
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise media_error(413, "Image dimensions are too large") from None
    except (OSError, ValueError, SyntaxError, EOFError):
        raise media_error(415, "Invalid or unsupported image") from None


def stored_total_bytes(root: Path) -> int:
    if not root.is_dir():
        return 0
    total = 0
    for path in root.iterdir():
        try:
            if path.is_file():
                total += path.stat().st_size
        except OSError:
            continue
    return total


def upload_image(request: Request, data: bytearray, format_name: str) -> Response:
    png = normalize_image(data, format_name)
    root = request.app.state.media_dir
    image_id = uuid4()
    with Session(request.app.state.engine) as session:
        cookie = author_token(request)
        author_id = lookup_author(session, cookie) if cookie is not None else None
        token = None
        if author_id is None:
            author_id, token = create_author(session)
        session.add(MediaImage(id=image_id, author_id=author_id))
        session.flush()
        path = stored_path(root, image_id)
        with request.app.state.media_write_lock:
            root.mkdir(parents=True, exist_ok=True)
            if stored_total_bytes(root) + len(png) > request.app.state.max_media_storage_bytes:
                raise media_error(413, "Image storage limit reached")
            with path.open("xb") as file:
                try:
                    file.write(png)
                except BaseException:
                    file.close()
                    path.unlink(missing_ok=True)
                    raise
        # If commit's outcome is uncertain, preserve the file; without the
        # committed row no request can serve it.
        session.commit()
        response = Response(
            status_code=201,
            headers={**PRIVATE, "Location": request.url_for("get_image", image_id=image_id).path},
        )
        if token is not None:
            set_author_cookie(response, token)
        return response


@router.post("/media/images", status_code=201)
async def create_image(request: Request, _: Annotated[None, Depends(require_same_origin)]):
    content_type = request.headers.get("content-type", "").lower()
    format_name = FORMATS.get(content_type)
    if format_name is None or request.headers.get("content-encoding", "identity") != "identity":
        raise media_error(415, "Upload a PNG, JPEG or WebP image")
    async with request.app.state.media_upload_slots:
        data = await read_upload(request)
        return await run_in_threadpool(upload_image, request, data, format_name)


def stored_path(root: Path, image_id: UUID) -> Path:
    return root / f"{image_id}.png"


def public_image_ids():
    return (
        select(MediaImage.id)
        .join(article_images, article_images.c.image_id == MediaImage.id)
        .join(Article, Article.id == article_images.c.article_id)
        .where(Article.status == "published", Article.author_id == MediaImage.author_id)
    )


@router.head("/media/images/{image_id}", include_in_schema=False, name="head_image")
@router.get("/media/images/{image_id}", name="get_image")
def get_image(request: Request, image_id: UUID):
    with Session(request.app.state.engine) as session:
        image = session.get(MediaImage, image_id)
        if image is None:
            raise media_error(404, "Image not found")
        published = session.scalar(select(public_image_ids().where(MediaImage.id == image_id).exists()))
        if not published:
            token = author_token(request)
            if token is None or lookup_author(session, token) != image.author_id:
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
        if not path.is_file():
            continue
        try:
            with Image.open(path) as image:
                width, height = image.size
                image_type = Image.MIME.get(image.format or "") or "image/png"
        except (Image.DecompressionBombError, Image.DecompressionBombWarning, OSError, ValueError, SyntaxError, EOFError):
            continue
        return {
            "url": request.app.state.public_origin + request.url_for("get_image", image_id=image_id).path,
            "type": image_type,
            "width": width,
            "height": height,
            "alt": description,
        }
    return None


def first_public_image_url(request: Request, session: Session, markdown: str) -> str | None:
    image = first_public_image(request, session, markdown)
    return image["url"] if image else None


def update_article_images(request: Request, session: Session, article: Article) -> None:
    """Replace references in the same transaction as the published Markdown."""
    ids = set(local_image_references(request, article.markdown))
    session.execute(delete(article_images).where(article_images.c.article_id == article.id))
    if ids:
        owned = session.scalars(
            select(MediaImage.id).where(MediaImage.id.in_(ids), MediaImage.author_id == article.author_id)
        ).all()
        if owned:
            session.execute(insert(article_images), [
                {"article_id": article.id, "image_id": image_id} for image_id in owned
            ])
