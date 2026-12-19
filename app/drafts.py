import re
import secrets
from datetime import UTC, datetime
from hashlib import sha256
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.routing import APIRoute
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.authors import (
    WriteAuthor, WriteSession, author_token, create_author, lookup_author,
    require_owner, rotate_author_token, set_author_cookie,
)
from app.markdown import markdown_description, normalize_code_language, render_markdown
from app.media import first_public_image, update_article_images
from app.models import Article

PUBLISH_KEY_HEADER = "X-Markletto-Publish-Key"
PUBLISH_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{32,128}")
PRIVATE = {"Cache-Control": "no-store"}


def page_headers(nonce: str | None = None) -> dict[str, str]:
    style_src = "style-src 'self'" + (f" 'nonce-{nonce}'; style-src-attr 'unsafe-inline'" if nonce else "")
    return {
        **PRIVATE,
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": (
            "default-src 'self'; script-src 'self'; " + style_src + "; object-src 'none'; "
            "img-src 'self' https:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        ),
    }


PAGE_HEADERS = page_headers()


class DraftRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError:
                # Do not reflect draft text or attempt to serialize invalid Unicode.
                return JSONResponse(
                    {"detail": "Invalid draft request"}, status_code=422, headers=PRIVATE
                )

        return handle


router = APIRouter(route_class=DraftRoute)


def validate_text(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Text cannot contain NUL")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Text must be valid Unicode") from None
    return value


DbText = Annotated[str, AfterValidator(validate_text)]
MarkdownText = Annotated[DbText, Field(max_length=200_000)]
TitleText = DbText
BylineText = DbText


class CodeSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: Annotated[str, Field(max_length=64)] = "text"
    collapse: bool = True

    @field_validator("language")
    @classmethod
    def canonical_language(cls, value: str) -> str:
        return normalize_code_language(value)


CodeSettings = Annotated[list[CodeSetting], Field(max_length=500)]


class PreviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    markdown: MarkdownText


class DraftInput(PreviewInput):
    title: TitleText
    author_name: BylineText
    code_settings: CodeSettings = Field(default_factory=list)


class DraftChanges(DraftInput):
    # Omitted fields are left untouched; an explicit empty string clears a field.
    markdown: MarkdownText = ""
    title: TitleText = ""
    author_name: BylineText = ""


def validate_article_limits(request: Request, data: DraftInput | DraftChanges) -> None:
    limits = request.app.state.article_limits
    for field in ("title", "author_name"):
        if len(getattr(data, field)) > limits[field]:
            raise HTTPException(422, "Invalid draft request", headers=PRIVATE)


def owned_article(
    session: Session, article_id: UUID, author_id: UUID | None, *, lock: bool = False
) -> Article:
    article = None
    if author_id is not None:
        query = select(Article).where(Article.id == article_id, Article.author_id == author_id)
        article = session.scalar(query.with_for_update() if lock else query)
    if article is None:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    try:
        require_owner(author_id, article.author_id)
    except HTTPException as error:
        raise HTTPException(404, error.detail, headers=PRIVATE) from None
    return article


@router.get("/drafts/{article_id}", response_class=HTMLResponse)
def open_draft(request: Request, article_id: UUID):
    """Keep previously saved private drafts accessible by their existing URL."""
    token = author_token(request)
    if token is None:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    with Session(request.app.state.engine) as session:
        article = owned_article(session, article_id, lookup_author(session, token))
        if article.status == "published":
            return RedirectResponse(
                request.url_for("public_article", public_id=article.public_id).path,
                status_code=303,
                headers=PRIVATE,
            )
        nonce = secrets.token_urlsafe(16)
        return request.app.state.templates.TemplateResponse(
            request, "index.html",
            {
                "draft": article,
                "editor_code_settings": article.code_settings or [],
                "csp_nonce": nonce,
                "publish_path": request.url_for("publish_saved_draft", article_id=article.id).path,
            },
            headers=page_headers(nonce),
        )


def article_etag(article: Article) -> str:
    return f'"{article.version}"'


def request_publish_key(request: Request) -> bytes | None:
    values = request.headers.getlist(PUBLISH_KEY_HEADER)
    if not values:
        return None
    if len(values) != 1 or PUBLISH_KEY_PATTERN.fullmatch(values[0]) is None:
        raise HTTPException(400, "Invalid publish key", headers=PRIVATE)
    return sha256(values[0].encode("ascii")).digest()


def require_article_version(request: Request, article: Article) -> None:
    values = request.headers.getlist("If-Match")
    if not values:
        raise HTTPException(
            428, "Article version required", headers={**PRIVATE, "ETag": article_etag(article)}
        )
    if len(values) != 1:
        raise HTTPException(400, "Invalid article version", headers=PRIVATE)
    candidate = values[0].strip()
    if candidate.startswith("W/"):
        candidate = candidate[2:]
    if len(candidate) >= 2 and candidate[0] == candidate[-1] == '"':
        candidate = candidate[1:-1]
    if not candidate.isdigit() or int(candidate) < 1:
        raise HTTPException(400, "Invalid article version", headers=PRIVATE)
    if int(candidate) != article.version:
        raise HTTPException(
            409, "Article changed in another tab",
            headers={**PRIVATE, "ETag": article_etag(article)},
        )


def mark_published(article: Article) -> None:
    article.status = "published"
    article.public_id = uuid4()
    article.published_at = article.updated_at = datetime.now(UTC)


def apply_content(article: Article, changes: dict) -> None:
    for field, value in changes.items():
        setattr(article, field, value)


def public_path(request: Request, public_id: UUID) -> str:
    return request.url_for("public_article", public_id=public_id).path


def replay_first_publish(
    request: Request, session: Session, article: Article, data: DraftInput, author_id: UUID | None
) -> Response:
    if author_id is not None and author_id != article.author_id:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    token = None
    if author_id is None and article.publish_author_created:
        # The original response never reached a newly created author. The
        # high-entropy idempotency key is the capability to recover the cookie.
        token = rotate_author_token(session, article.author_id)
        session.commit()
    location = public_path(request, article.public_id)
    headers = {**PRIVATE, "Location": location, "ETag": article_etag(article)}
    same_content = (
        article.title == data.title
        and article.author_name == data.author_name
        and article.markdown == data.markdown
        and article.code_settings == data.model_dump()["code_settings"]
    )
    if same_content:
        response = Response(status_code=200, headers=headers)
    else:
        response = JSONResponse(
            {"detail": "Article already published"}, status_code=409, headers=headers
        )
    if token is not None:
        set_author_cookie(response, token)
    return response


@router.post("/articles", status_code=201)
def publish_new_article(
    request: Request, data: DraftInput, session: WriteSession, author_id: WriteAuthor
):
    validate_article_limits(request, data)
    key_hash = request_publish_key(request)
    if key_hash is not None:
        existing = session.scalar(select(Article).where(Article.publish_key_hash == key_hash))
        if existing is not None:
            return replay_first_publish(request, session, existing, data, author_id)
    existing_author_id = author_id
    author_created = author_id is None
    token = None
    if author_created:
        author_id, token = create_author(session)
    article = Article(
        author_id=author_id, **data.model_dump(),
        publish_key_hash=key_hash, publish_author_created=author_created,
    )
    mark_published(article)
    try:
        session.add(article)
        session.flush()
        update_article_images(request, session, article)
        location = public_path(request, article.public_id)
        session.commit()
    except IntegrityError:
        session.rollback()
        if key_hash is None:
            raise
        existing = session.scalar(select(Article).where(Article.publish_key_hash == key_hash))
        if existing is None:
            raise
        return replay_first_publish(request, session, existing, data, existing_author_id)
    response = Response(
        status_code=201,
        headers={**PRIVATE, "Location": location, "ETag": article_etag(article)},
    )
    if token is not None:
        set_author_cookie(response, token)
    return response


@router.post("/drafts/{article_id}/publish", status_code=201)
def publish_saved_draft(
    request: Request, article_id: UUID, data: DraftChanges, session: WriteSession, author_id: WriteAuthor
):
    validate_article_limits(request, data)
    article = owned_article(session, article_id, author_id, lock=True)
    changes = data.model_dump(exclude_unset=True)
    if article.status != "draft":
        if any(getattr(article, field) != value for field, value in changes.items()):
            raise HTTPException(
                409, "Article status changed",
                headers={
                    **PRIVATE,
                    "ETag": article_etag(article),
                    "Location": public_path(request, article.public_id),
                },
            )
        return Response(
            status_code=200,
            headers={
                **PRIVATE,
                "Location": public_path(request, article.public_id),
                "ETag": article_etag(article),
            },
        )
    apply_content(article, changes)
    mark_published(article)
    article.version += 1
    update_article_images(request, session, article)
    location = public_path(request, article.public_id)
    session.commit()
    return Response(
        status_code=201,
        headers={**PRIVATE, "Location": location, "ETag": article_etag(article)},
    )


def find_public_article(session: Session, public_id: UUID, *, author_id: UUID | None = None):
    query = select(Article).where(Article.public_id == public_id, Article.status == "published")
    if author_id is not None:
        query = query.where(Article.author_id == author_id).with_for_update()
    article = session.scalar(query)
    if article is None:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    return article


@router.put("/articles/{public_id}", status_code=204)
def republish_article(request: Request, public_id: UUID, data: DraftChanges, session: WriteSession, author_id: WriteAuthor):
    validate_article_limits(request, data)
    if author_id is None:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    article = find_public_article(session, public_id, author_id=author_id)
    require_article_version(request, article)
    changes = data.model_dump(exclude_unset=True)
    if changes:
        apply_content(article, changes)
        article.updated_at = datetime.now(UTC)
        article.version += 1
        if "markdown" in changes:
            update_article_images(request, session, article)
        session.commit()
    return Response(status_code=204, headers={**PRIVATE, "ETag": article_etag(article)})


@router.get("/{public_id:uuid}", response_class=HTMLResponse)
def public_article(request: Request, public_id: UUID):
    with Session(request.app.state.engine) as session:
        article = find_public_article(session, public_id)
        token = author_token(request)
        is_owner = token is not None and lookup_author(session, token) == article.author_id
        path = public_path(request, public_id)
        public_url = request.app.state.public_origin + path
        context = {
            "public_url": public_url,
            "article_meta": {
                "title": article.title.strip() or "Untitled article",
                "description": markdown_description(article.markdown),
                "image": first_public_image(request, session, article.markdown),
            },
        }
        if is_owner:
            nonce = secrets.token_urlsafe(16)
            return request.app.state.templates.TemplateResponse(
                request, "index.html",
                {
                    **context, "draft": article, "article_path": path,
                    "editor_code_settings": article.code_settings or [],
                    "csp_nonce": nonce,
                },
                headers=page_headers(nonce),
            )
        headers = {**PAGE_HEADERS, "Referrer-Policy": "no-referrer"}
        return request.app.state.templates.TemplateResponse(
            request, "article.html",
            {
                **context, "article": article,
                "article_html": render_markdown(
                    article.markdown, highlight_code=True, code_settings=article.code_settings or []
                ),
            },
            headers=headers,
        )


@router.get("/articles/{public_id:uuid}", include_in_schema=False)
def legacy_public_article(request: Request, public_id: UUID):
    with Session(request.app.state.engine) as session:
        find_public_article(session, public_id)
    target = public_path(request, public_id)
    if request.url.query:
        target += "?" + request.url.query
    return RedirectResponse(target, status_code=301)


@router.post("/preview", response_class=HTMLResponse)
def preview(data: PreviewInput):
    return HTMLResponse(
        render_markdown(data.markdown),
        headers={
            **PRIVATE, "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; img-src 'self' https:; sandbox",
        },
    )
