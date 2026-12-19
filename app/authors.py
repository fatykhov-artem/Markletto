import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import normalize_host_authority
from app.models import Author

COOKIE_NAME = "__Host-markletto-author"
COOKIE_MAX_AGE = 365 * 24 * 60 * 60
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
router = APIRouter()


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


def require_same_origin(request: Request) -> None:
    # Browser writes require an exact trusted origin, trusted Host and a
    # non-simple header. No CORS is enabled for author writes.
    if (
        not request_is_secure(request)
        or not request_has_trusted_host(request)
        or request.headers.getlist("Origin") != [request.app.state.public_origin]
        or request.headers.getlist("X-Markletto-Intent") != ["author-write"]
    ):
        raise HTTPException(status_code=403, detail="Untrusted write request")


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


def lookup_author(session: Session, token: str) -> UUID | None:
    return session.scalar(
        select(Author.id).where(
            Author.token_hash == sha256(token.encode("ascii")).digest(),
            Author.expires_at > func.now(),
        )
    )


def author_for_write(request: Request, session: WriteSession) -> UUID | None:
    """Resolve the cookie after CSRF checks; never create an author for edits."""
    token = author_token(request)
    return lookup_author(session, token) if token is not None else None


WriteAuthor = Annotated[UUID | None, Depends(author_for_write)]


def require_owner(author_id: UUID | None, owner_id: UUID) -> None:
    """Compare with the persisted owner ID of the resource, not a client claim."""
    if author_id is None or author_id != owner_id:
        raise HTTPException(status_code=404, detail="Resource not found")


def create_author(session: Session) -> tuple[UUID, str]:
    token = token_urlsafe(32)
    author = Author(
        token_hash=sha256(token.encode("ascii")).digest(),
        expires_at=datetime.now(UTC) + timedelta(seconds=COOKIE_MAX_AGE),
    )
    session.add(author)
    session.flush()
    return author.id, token


def rotate_author_token(session: Session, author_id: UUID) -> str:
    """Issue a new cookie token for an author after an idempotent publish retry."""
    author = session.get(Author, author_id, with_for_update=True)
    if author is None:
        raise HTTPException(404, "Resource not found")
    token = token_urlsafe(32)
    author.token_hash = sha256(token.encode("ascii")).digest()
    author.expires_at = datetime.now(UTC) + timedelta(seconds=COOKIE_MAX_AGE)
    session.flush()
    return token


def set_author_cookie(response: Response, token: str) -> None:
    # Secure cookies with the __Host- prefix are accepted on http://localhost
    # because browsers treat localhost as a secure context.
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=COOKIE_MAX_AGE,
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


@router.post("/author", status_code=204)
def ensure_author(session: WriteSession, author_id: WriteAuthor) -> Response:
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    if author_id is None:
        _, token = create_author(session)
        session.commit()
        set_author_cookie(response, token)
    return response
