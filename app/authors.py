import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_bytes, token_urlsafe
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.config import normalize_host_authority
from app.models import Article, ArticlePermission, Author, BrowserSession
from app.security_log import log_event, log_request_event

COOKIE_NAME = "__Host-markletto-author"
COOKIE_MAX_AGE = 365 * 24 * 60 * 60
PERMISSION_PERIOD = timedelta(days=365)
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
router = APIRouter()


@dataclass(frozen=True)
class BrowserIdentity:
    session_id: UUID
    author_id: UUID
    expires_at: datetime


def request_is_secure(request: Request) -> bool:
    """Allow plain HTTP only in the explicitly configured localhost mode."""
    expected = "http" if request.app.state.local_http_mode else "https"
    return request.url.scheme == expected


def request_has_trusted_host(request: Request) -> bool:
    values = request.headers.getlist("host")
    if len(values) != 1:
        return False
    scheme = request.url.scheme
    authority = normalize_host_authority(values[0], scheme)
    return authority is not None and authority in request.app.state.trusted_hosts


def deny_request(request: Request, status: int, detail: str, reason: str, headers: dict | None = None):
    log_request_event(request, "access.denied", status=status, reason=reason)
    raise HTTPException(status_code=status, detail=detail, headers=headers)


def require_same_origin(request: Request) -> None:
    # Browser writes require an exact trusted origin, trusted Host and a
    # non-simple header. No CORS is enabled for author writes.
    if not request_is_secure(request):
        deny_request(request, 403, "Untrusted write request", "insecure_transport")
    if not request_has_trusted_host(request):
        deny_request(request, 403, "Untrusted write request", "untrusted_host")
    if request.headers.getlist("Origin") != [request.app.state.public_origin]:
        deny_request(request, 403, "Untrusted write request", "untrusted_origin")
    if request.headers.getlist("X-Markletto-Intent") != ["author-write"]:
        deny_request(request, 403, "Untrusted write request", "missing_write_intent")


def write_session(request: Request, _: Annotated[None, Depends(require_same_origin)]):
    with Session(request.app.state.engine) as session:
        yield session


WriteSession = Annotated[Session, Depends(write_session)]


def author_token(request: Request) -> str | None:
    if not request_is_secure(request) or not request_has_trusted_host(request):
        return None
    token = request.cookies.get(COOKIE_NAME)
    if token is None or TOKEN_PATTERN.fullmatch(token) is None:
        return None
    return token


def token_digest(token: str) -> bytes:
    return sha256(token.encode("ascii")).digest()


def lookup_session(session: Session, token: str) -> BrowserIdentity | None:
    row = session.execute(
        select(BrowserSession.id, BrowserSession.author_id, BrowserSession.expires_at).where(
            BrowserSession.token_hash == token_digest(token),
            BrowserSession.revoked_at.is_(None),
            BrowserSession.expires_at > func.now(),
        )
    ).first()
    if row is None:
        return None
    return BrowserIdentity(session_id=row[0], author_id=row[1], expires_at=row[2])


def current_identity(request: Request, session: Session) -> BrowserIdentity | None:
    token = author_token(request)
    return lookup_session(session, token) if token is not None else None


def author_for_write(request: Request, session: WriteSession) -> BrowserIdentity | None:
    """Resolve a browser session cookie after CSRF checks; never creates one."""
    return current_identity(request, session)


WriteAuthor = Annotated[BrowserIdentity | None, Depends(author_for_write)]


def create_session(session: Session) -> tuple[BrowserIdentity, str]:
    now = datetime.now(UTC)
    author = Author(token_hash=token_bytes(32), expires_at=now)
    session.add(author)
    session.flush()
    token = token_urlsafe(32)
    expires_at = now + PERMISSION_PERIOD
    browser_session = BrowserSession(
        author_id=author.id,
        token_hash=token_digest(token),
        expires_at=expires_at,
    )
    session.add(browser_session)
    session.flush()
    return BrowserIdentity(browser_session.id, author.id, expires_at), token


def grant_permission(session: Session, article_id: UUID, identity: BrowserIdentity) -> ArticlePermission:
    now = datetime.now(UTC)
    expires_at = now + PERMISSION_PERIOD
    permission = session.get(ArticlePermission, article_id)
    if permission is None:
        permission = ArticlePermission(
            article_id=article_id,
            session_id=identity.session_id,
            expires_at=expires_at,
        )
        session.add(permission)
    elif (
        permission.session_id != identity.session_id
        or permission.revoked_at is not None
        or permission.expires_at <= now
    ):
        raise HTTPException(404, "Resource not found")
    else:
        permission.expires_at = max(permission.expires_at, expires_at)
    session.execute(
        update(BrowserSession)
        .where(BrowserSession.id == identity.session_id)
        .values(expires_at=func.greatest(BrowserSession.expires_at, permission.expires_at))
    )
    session.flush()
    return permission


def authorize_article(
    session: Session,
    article_id: UUID,
    identity: BrowserIdentity | None,
    *,
    lock: bool = False,
    touch: bool = False,
) -> Article | None:
    """Return an article only when the session holds a live permission for it."""
    if identity is None:
        return None
    query = (
        select(Article)
        .join(ArticlePermission, ArticlePermission.article_id == Article.id)
        .join(BrowserSession, BrowserSession.id == ArticlePermission.session_id)
        .where(
            Article.id == article_id,
            Article.author_id == identity.author_id,
            ArticlePermission.session_id == identity.session_id,
            ArticlePermission.revoked_at.is_(None),
            ArticlePermission.expires_at > func.now(),
            BrowserSession.revoked_at.is_(None),
            BrowserSession.expires_at > func.now(),
        )
    )
    if lock:
        query = query.with_for_update()
    article = session.scalar(query)
    if article is None:
        return None
    if touch and not touch_permission(session, article_id, identity):
        return None
    return article


def touch_permission(session: Session, article_id: UUID, identity: BrowserIdentity) -> bool:
    """Extend one article permission after a confirmed editor open/save."""
    now = datetime.now(UTC)
    expires_at = now + PERMISSION_PERIOD
    permission = session.get(ArticlePermission, article_id, with_for_update=True)
    browser_session = session.get(BrowserSession, identity.session_id, with_for_update=True)
    if permission is None or permission.revoked_at is not None or permission.expires_at <= now:
        return False
    if permission.session_id != identity.session_id:
        return False
    if browser_session is None or browser_session.revoked_at is not None or browser_session.expires_at <= now:
        return False
    permission.expires_at = max(permission.expires_at, expires_at)
    browser_session.expires_at = max(browser_session.expires_at, permission.expires_at)
    session.flush()
    return True


def revoke_permission(session: Session, article_id: UUID, *, session_id: UUID | None = None) -> int:
    query = update(ArticlePermission).where(ArticlePermission.article_id == article_id)
    if session_id is not None:
        query = query.where(ArticlePermission.session_id == session_id)
    result = session.execute(query.values(revoked_at=func.now()))
    count = int(result.rowcount or 0)
    if count:
        log_event("permission.revoked", status=204, route="permission", reason="revoked", count=count)
    return count


def set_session_cookie(response: Response, token: str, *, max_age: int = COOKIE_MAX_AGE) -> None:
    # Secure cookies with the __Host- prefix are accepted on http://localhost
    # because browsers treat localhost as a secure context.
    age = max(0, min(COOKIE_MAX_AGE, int(max_age)))
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=age,
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def refresh_session_cookie(response: Response, token: str, identity: BrowserIdentity) -> None:
    """Align the browser cookie lifetime with the remaining server session lifetime."""
    remaining = int((identity.expires_at - datetime.now(UTC)).total_seconds())
    set_session_cookie(response, token, max_age=max(1, remaining))


@router.post("/author", status_code=204)
def ensure_author(request: Request, session: WriteSession, identity: WriteAuthor) -> Response:
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    if identity is None:
        _, token = create_session(session)
        session.commit()
        set_session_cookie(response, token)
        log_request_event(request, "session.issued", status=204, reason="anonymous")
    else:
        token = author_token(request)
        if token is not None:
            refresh_session_cookie(response, token, identity)
    return response
