from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.routing import APIRoute
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.authors import (
    WriteAuthor, WriteSession, author_token, create_author, lookup_author,
    require_owner, set_author_cookie,
)
from app.markdown import markdown_description, render_markdown
from app.media import first_public_image_url, update_article_images
from app.models import Article

PRIVATE = {"Cache-Control": "no-store"}
PAGE_HEADERS = {
    **PRIVATE,
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; "
        "img-src 'self' https:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    ),
}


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


class PreviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    markdown: MarkdownText


class DraftInput(PreviewInput):
    title: TitleText
    author_name: BylineText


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
        return request.app.state.templates.TemplateResponse(
            request, "index.html",
            {
                "draft": article,
                "publish_path": request.url_for("publish_saved_draft", article_id=article.id).path,
            },
            headers=PAGE_HEADERS,
        )


def mark_published(article: Article) -> None:
    article.status = "published"
    article.public_id = uuid4()
    article.published_at = article.updated_at = datetime.now(UTC)


def apply_content(article: Article, changes: dict[str, str]) -> None:
    for field, value in changes.items():
        setattr(article, field, value)


def public_path(request: Request, public_id: UUID) -> str:
    return request.url_for("public_article", public_id=public_id).path


@router.post("/articles", status_code=201)
def publish_new_article(
    request: Request, data: DraftInput, session: WriteSession, author_id: WriteAuthor
):
    validate_article_limits(request, data)
    token = None
    if author_id is None:
        author_id, token = create_author(session)
    article = Article(author_id=author_id, **data.model_dump())
    mark_published(article)
    session.add(article)
    session.flush()
    update_article_images(request, session, article)
    location = public_path(request, article.public_id)
    session.commit()
    response = Response(status_code=201, headers={**PRIVATE, "Location": location})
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
            raise HTTPException(409, "Article status changed", headers=PRIVATE)
        return Response(
            status_code=200,
            headers={**PRIVATE, "Location": public_path(request, article.public_id)},
        )
    apply_content(article, changes)
    mark_published(article)
    update_article_images(request, session, article)
    location = public_path(request, article.public_id)
    session.commit()
    return Response(status_code=201, headers={**PRIVATE, "Location": location})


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
    changes = data.model_dump(exclude_unset=True)
    if changes:
        apply_content(article, changes)
        article.updated_at = datetime.now(UTC)
        if "markdown" in changes:
            update_article_images(request, session, article)
        session.commit()
    return Response(status_code=204, headers=PRIVATE)


@router.get("/articles/{public_id}", response_class=HTMLResponse)
def public_article(request: Request, public_id: UUID):
    with Session(request.app.state.engine) as session:
        article = find_public_article(session, public_id)
        token = author_token(request)
        is_owner = token is not None and lookup_author(session, token) == article.author_id
        path = public_path(request, public_id)
        public_url = request.app.state.public_origin + path
        headers = {**PAGE_HEADERS, "Referrer-Policy": "no-referrer"}
        context = {
            "public_url": public_url,
            "article_meta": {
                "title": article.title.strip() or "Untitled article",
                "description": markdown_description(article.markdown),
                "image": first_public_image_url(request, session, article.markdown),
            },
        }
        if is_owner:
            return request.app.state.templates.TemplateResponse(
                request, "index.html",
                {**context, "draft": article, "article_path": path},
                headers=headers,
            )
        return request.app.state.templates.TemplateResponse(
            request, "article.html",
            {
                **context, "article": article,
                "article_html": render_markdown(article.markdown, highlight_code=True),
            },
            headers=headers,
        )


@router.post("/preview", response_class=HTMLResponse)
def preview(data: PreviewInput):
    return HTMLResponse(
        render_markdown(data.markdown),
        headers={
            **PRIVATE, "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; img-src 'self' https:; sandbox",
        },
    )
