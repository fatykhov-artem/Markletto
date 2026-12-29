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
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictInt, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.authors import (
    WriteAuthor, WriteSession, authorize_article, author_token, current_identity,
    deny_request, grant_permission, set_session_cookie, touch_permission,
)
from app.markdown import markdown_description, normalize_code_language, render_markdown
from app.media import first_public_image, update_article_images
from app.models import Article, ArticlePermission
from app.security_log import log_request_event

PUBLISH_KEY_HEADER = "X-Markletto-Publish-Key"
PUBLISH_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{32,128}")
PRIVATE = {"Cache-Control": "no-store"}
PUBLIC_CACHE_CONTROL = "private, no-cache"


def _csp(
    *, nonce: str | None = None, allow_external_images: bool = True,
    embeddable: bool = False, local_http_mode: bool = False,
) -> str:
    style_src = "style-src 'self'" + (f" 'nonce-{nonce}'; style-src-attr 'unsafe-inline'" if nonce else "")
    img_src = "'self'" + (" https:" if allow_external_images else "")
    if embeddable:
        frame_ancestors = "frame-ancestors https:"
        if local_http_mode:
            frame_ancestors += " http://localhost:* http://127.0.0.1:*"
    else:
        frame_ancestors = "frame-ancestors 'none'"
    return (
        "default-src 'self'; script-src 'self'; " + style_src + "; object-src 'none'; "
        f"img-src {img_src}; base-uri 'none'; form-action 'self'; {frame_ancestors}"
    )


def page_headers(
    nonce: str | None = None,
    *,
    allow_external_images: bool = True,
    allow_indexing: bool = True,
    embeddable: bool = False,
    local_http_mode: bool = False,
) -> dict[str, str]:
    headers = {
        **PRIVATE,
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": _csp(
            nonce=nonce, allow_external_images=allow_external_images,
            embeddable=embeddable, local_http_mode=local_http_mode,
        ),
    }
    return headers


def public_article_headers(
    *,
    allow_external_images: bool = True,
    allow_indexing: bool = True,
    embeddable: bool = True,
    local_http_mode: bool = False,
) -> dict[str, str]:
    headers = {
        "Cache-Control": PUBLIC_CACHE_CONTROL,
        "Vary": "Cookie",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": _csp(
            allow_external_images=allow_external_images,
            embeddable=embeddable, local_http_mode=local_http_mode,
        ),
    }
    if not allow_indexing:
        headers["X-Robots-Tag"] = "noindex, nofollow"
    return headers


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


class TableSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fills: list[list[Annotated[StrictInt, Field(ge=0, le=6)]]] = Field(default_factory=list)

    @field_validator("fills")
    @classmethod
    def rectangular_fills(cls, value: list[list[int]]) -> list[list[int]]:
        if not value:
            return value
        width = len(value[0])
        if width == 0 or any(len(row) != width for row in value):
            raise ValueError("Table fill rows must have the same non-zero length")
        return value


TableSettings = list[TableSetting]


class PreviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    markdown: MarkdownText


class DraftInput(PreviewInput):
    title: TitleText
    author_name: BylineText
    code_settings: CodeSettings = Field(default_factory=list)
    table_settings: TableSettings = Field(default_factory=list)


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


def same_publish_content(article: Article, data: DraftInput) -> bool:
    return (
        article.title == data.title
        and article.author_name == data.author_name
        and article.markdown == data.markdown
        and article.code_settings == data.model_dump()["code_settings"]
        and article.table_settings == data.model_dump()["table_settings"]
    )


@router.get("/drafts/{article_id}", response_class=HTMLResponse)
def open_draft(request: Request, article_id: UUID):
    """Keep previously saved private drafts accessible only with a live permission."""
    with Session(request.app.state.engine) as session:
        identity = current_identity(request, session)
        article = authorize_article(session, article_id, identity, touch=True)
        if article is None:
            deny_request(request, 404, "Resource not found", "no_article_permission", headers=PRIVATE)
        session.commit()
        token = author_token(request)
        if article.status == "published":
            response = RedirectResponse(
                public_path(request, article.public_id),
                status_code=303,
                headers=PRIVATE,
            )
            if token is not None:
                set_session_cookie(response, token)
            log_request_event(request, "permission.refreshed", status=303, reason="draft_open")
            return response
        nonce = secrets.token_urlsafe(16)
        response = request.app.state.templates.TemplateResponse(
            request, "index.html",
            {
                "draft": article,
                "editor_code_settings": article.code_settings or [],
                "editor_table_settings": article.table_settings or [],
                "csp_nonce": nonce,
                "publish_path": request.url_for("publish_saved_draft", article_id=article.id).path,
            },
            headers=page_headers(
                nonce,
                allow_external_images=request.app.state.security_settings.allow_external_images,
                allow_indexing=request.app.state.security_settings.allow_indexing,
                embeddable=False,
                local_http_mode=request.app.state.local_http_mode,
            ),
        )
        if token is not None:
            set_session_cookie(response, token)
        log_request_event(request, "permission.refreshed", status=200, reason="draft_open")
        return response


def replay_first_publish(
    request: Request, session: Session, article: Article, data: DraftInput, identity
) -> Response:
    authorized = identity is not None and authorize_article(
        session, article.id, identity, touch=True
    ) is not None
    if identity is None:
        log_request_event(request, "access.denied", status=403, reason="publish_replay_without_session")
    elif not authorized:
        log_request_event(request, "access.denied", status=403, reason="publish_replay_without_permission")
    location = public_path(request, article.public_id)
    headers = {**PRIVATE, "Location": location, "ETag": article_etag(article)}
    if same_publish_content(article, data):
        response = Response(status_code=200, headers=headers)
    else:
        response = JSONResponse(
            {"detail": "Article already published"}, status_code=409, headers=headers
        )
    if authorized:
        session.commit()
        token = author_token(request)
        if token is not None:
            set_session_cookie(response, token)
    return response


@router.post("/articles", status_code=201)
def publish_new_article(
    request: Request, data: DraftInput, session: WriteSession, identity: WriteAuthor
):
    validate_article_limits(request, data)
    key_hash = request_publish_key(request)
    if key_hash is not None:
        existing = session.scalar(select(Article).where(Article.publish_key_hash == key_hash))
        if existing is not None:
            return replay_first_publish(request, session, existing, data, identity)
    if identity is None:
        deny_request(request, 403, "Write session required", "session_required")
    article = Article(
        author_id=identity.author_id, **data.model_dump(),
        publish_key_hash=key_hash, publish_author_created=False,
    )
    mark_published(article)
    try:
        session.add(article)
        session.flush()
        grant_permission(session, article.id, identity)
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
        return replay_first_publish(request, session, existing, data, identity)
    request.app.state.public_cache.clear()
    log_request_event(request, "permission.granted", status=201, reason="first_publish")
    response = Response(
        status_code=201,
        headers={**PRIVATE, "Location": location, "ETag": article_etag(article)},
    )
    token = author_token(request)
    if token is not None:
        set_session_cookie(response, token)
    return response


@router.post("/drafts/{article_id}/publish", status_code=201)
def publish_saved_draft(
    request: Request, article_id: UUID, data: DraftChanges, session: WriteSession, identity: WriteAuthor
):
    validate_article_limits(request, data)
    if identity is None:
        deny_request(request, 404, "Resource not found", "no_article_permission", headers=PRIVATE)
    article = authorize_article(session, article_id, identity, lock=True)
    if article is None:
        deny_request(request, 404, "Resource not found", "no_article_permission", headers=PRIVATE)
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
        response = Response(
            status_code=200,
            headers={
                **PRIVATE,
                "Location": public_path(request, article.public_id),
                "ETag": article_etag(article),
            },
        )
    else:
        apply_content(article, changes)
        mark_published(article)
        article.version += 1
        update_article_images(request, session, article)
        location = public_path(request, article.public_id)
        response = Response(
            status_code=201,
            headers={**PRIVATE, "Location": location, "ETag": article_etag(article)},
        )
    if not touch_permission(session, article.id, identity):
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    session.commit()
    request.app.state.public_cache.clear()
    log_request_event(request, "permission.refreshed", status=response.status_code, reason="publish_saved_draft")
    token = author_token(request)
    if token is not None:
        set_session_cookie(response, token)
    return response


def find_public_article(session: Session, public_id: UUID, *, lock: bool = False):
    query = select(Article).where(Article.public_id == public_id, Article.status == "published")
    if lock:
        query = query.with_for_update()
    article = session.scalar(query)
    if article is None:
        raise HTTPException(404, "Resource not found", headers=PRIVATE)
    return article


@router.put("/articles/{public_id}", status_code=204)
def republish_article(
    request: Request, public_id: UUID, data: DraftChanges, session: WriteSession, identity: WriteAuthor
):
    validate_article_limits(request, data)
    if identity is None:
        deny_request(request, 404, "Resource not found", "no_article_permission", headers=PRIVATE)
    article = find_public_article(session, public_id, lock=True)
    if authorize_article(session, article.id, identity) is None:
        deny_request(request, 404, "Resource not found", "no_article_permission", headers=PRIVATE)
    require_article_version(request, article)
    changes = data.model_dump(exclude_unset=True)
    if changes:
        apply_content(article, changes)
        article.updated_at = datetime.now(UTC)
        article.version += 1
        if "markdown" in changes:
            update_article_images(request, session, article)
        if not touch_permission(session, article.id, identity):
            raise HTTPException(404, "Resource not found", headers=PRIVATE)
        session.commit()
        request.app.state.public_cache.clear()
        log_request_event(request, "permission.refreshed", status=204, reason="save")
    response = Response(status_code=204, headers={**PRIVATE, "ETag": article_etag(article)})
    token = author_token(request)
    if token is not None:
        set_session_cookie(response, token)
    return response


def _public_theme(request: Request) -> str:
    return "light" if request.query_params.get("theme") == "light" else "dark"


def _public_etag(article: Article, theme: str, settings) -> str:
    external = "ext1" if settings.allow_external_images else "ext0"
    indexing = "idx1" if settings.allow_indexing else "idx0"
    return f'"v{article.version}-{theme}-{external}-{indexing}"'


def _etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    for item in header.split(","):
        candidate = item.strip()
        if candidate == "*":
            return True
        if candidate.startswith("W/"):
            candidate = candidate[2:]
        if candidate == etag:
            return True
    return False


def _render_guest_response(
    request: Request, session: Session, article: Article, *, theme: str,
    allow_external_images: bool, allow_indexing: bool,
) -> Response:
    settings = request.app.state.security_settings
    path = public_path(request, article.public_id)
    public_url = request.app.state.public_origin + path
    etag = _public_etag(article, theme, settings)
    headers = {
        **public_article_headers(
            allow_external_images=allow_external_images,
            allow_indexing=allow_indexing,
            embeddable=True,
            local_http_mode=request.app.state.local_http_mode,
        ),
        "ETag": etag,
    }
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)

    key = (
        str(article.public_id), article.version, theme,
        bool(allow_external_images), bool(allow_indexing), path,
    )

    def render() -> str:
        context = {
            "public_url": public_url,
            "article_meta": {
                "title": article.title.strip() or "Untitled article",
                "description": markdown_description(article.markdown),
                "image": first_public_image(request, session, article.markdown),
            },
            "article": article,
            "article_html": render_markdown(
                article.markdown, highlight_code=True,
                code_settings=article.code_settings or [],
                table_settings=article.table_settings or [],
                allow_external_images=allow_external_images,
            ),
        }
        template_response = request.app.state.templates.TemplateResponse(
            request, "article.html", context
        )
        return template_response.body.decode("utf-8")

    html = request.app.state.public_cache.get_or_render(key, render)
    return HTMLResponse(html, headers=headers)


@router.get("/{public_id:uuid}", response_class=HTMLResponse)
def public_article(request: Request, public_id: UUID):
    with Session(request.app.state.engine) as session:
        article = find_public_article(session, public_id)
        embed = request.query_params.get("embed") == "1" or request.headers.get(
            "sec-fetch-dest", ""
        ).lower() == "iframe"
        identity = current_identity(request, session)
        owner_article = None
        if not embed and identity is not None:
            owner_article = authorize_article(session, article.id, identity, touch=True)
        if owner_article is not None:
            session.commit()
            path = public_path(request, public_id)
            public_url = request.app.state.public_origin + path
            nonce = secrets.token_urlsafe(16)
            response = request.app.state.templates.TemplateResponse(
                request, "index.html",
                {
                    "public_url": public_url,
                    "article_meta": {
                        "title": owner_article.title.strip() or "Untitled article",
                        "description": markdown_description(owner_article.markdown),
                        "image": first_public_image(request, session, owner_article.markdown),
                    },
                    "draft": owner_article, "article_path": path,
                    "editor_code_settings": owner_article.code_settings or [],
                    "editor_table_settings": owner_article.table_settings or [],
                    "csp_nonce": nonce,
                },
                headers=page_headers(
                    nonce,
                    allow_external_images=request.app.state.security_settings.allow_external_images,
                    allow_indexing=request.app.state.security_settings.allow_indexing,
                    embeddable=False,
                    local_http_mode=request.app.state.local_http_mode,
                ),
            )
            token = author_token(request)
            if token is not None:
                set_session_cookie(response, token)
            log_request_event(request, "permission.refreshed", status=200, reason="editor_open")
            return response
        if identity is not None and not embed:
            session.rollback()
            log_request_event(request, "access.denied", status=404, reason="no_article_permission")
        # Guest and embed views are always read-only and never include owner actions.
        return _render_guest_response(
            request, session, article, theme=_public_theme(request),
            allow_external_images=request.app.state.security_settings.allow_external_images,
            allow_indexing=request.app.state.security_settings.allow_indexing,
        )


@router.get("/embed/{public_id:uuid}", response_class=HTMLResponse, include_in_schema=False)
def embed_public_article(request: Request, public_id: UUID):
    with Session(request.app.state.engine) as session:
        article = find_public_article(session, public_id)
        return _render_guest_response(
            request, session, article, theme=_public_theme(request),
            allow_external_images=request.app.state.security_settings.allow_external_images,
            allow_indexing=request.app.state.security_settings.allow_indexing,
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
def preview(request: Request, data: PreviewInput):
    allow_external = request.app.state.security_settings.allow_external_images
    img_src = "'self' https:" if allow_external else "'self'"
    return HTMLResponse(
        render_markdown(data.markdown, allow_external_images=allow_external),
        headers={
            **PRIVATE, "Referrer-Policy": "no-referrer",
            "X-Robots-Tag": "noindex, nofollow",
            "Content-Security-Policy": f"default-src 'none'; img-src {img_src}; sandbox; frame-ancestors 'none'",
        },
    )
