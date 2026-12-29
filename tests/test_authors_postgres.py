from hashlib import sha256
from secrets import token_urlsafe
from uuid import UUID

import httpx
import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS, establish_session

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


@pytest.fixture
async def author_app(migrated_database, monkeypatch, anyio_backend):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    app = create_app()
    async with LifespanManager(app) as manager:
        yield app, httpx.ASGITransport(app=manager.app)


def stored_session(app, cookie):
    with app.state.engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT id, author_id, expires_at FROM browser_sessions "
                "WHERE token_hash = :digest"
            ),
            {"digest": sha256(cookie.encode("ascii")).digest()},
        ).first()


async def test_two_browsers_get_independent_persistent_sessions(author_app, caplog):
    app, transport = author_app
    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as first:
        response = await first.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204 and not response.content
        assert response.headers["cache-control"] == "no-store"
        flags = response.headers["set-cookie"].lower().split("; ")
        assert {"secure", "httponly", "samesite=lax", "path=/", "max-age=31536000"} <= set(flags)
        assert not any(attr.startswith("domain=") for attr in flags)
        token = first.cookies[COOKIE]
        session = stored_session(app, token)
        assert isinstance(session.id, UUID) and isinstance(session.author_id, UUID)
        assert token not in str(response.request.url)
        assert token not in caplog.text

    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as second:
        await establish_session(second)
        other = second.cookies[COOKIE]
        assert other != token
        assert stored_session(app, other).author_id != session.author_id

    async with httpx.AsyncClient(
        transport=transport, base_url=ORIGIN, cookies={COOKIE: token}
    ) as returning:
        response = await returning.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204
        assert f"__Host-markletto-author={token}" in response.headers["set-cookie"]

    # Legacy author token digests never authenticate a browser session.
    with app.state.engine.begin() as conn:
        legacy = conn.execute(
            text("SELECT token_hash FROM authors WHERE id = :id"), {"id": session.author_id}
        ).scalar()
    legacy_token = token_urlsafe(32)
    legacy_digest = sha256(legacy_token.encode("ascii")).digest()
    assert legacy_digest != legacy
    async with httpx.AsyncClient(
        transport=transport, base_url=ORIGIN, cookies={COOKIE: legacy_token}
    ) as stale:
        response = await stale.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204
        assert response.cookies[COOKIE] != legacy_token


async def test_expired_or_revoked_session_is_replaced(author_app):
    app, transport = author_app
    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as client:
        await establish_session(client)
        token = client.cookies[COOKIE]
        session = stored_session(app, token)
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE browser_sessions SET expires_at = now() - interval '1 second' WHERE id = :id"),
                {"id": session.id},
            )
    async with httpx.AsyncClient(
        transport=transport, base_url=ORIGIN, cookies={COOKIE: token}
    ) as expired:
        response = await expired.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204
        assert response.cookies[COOKIE] != token
        assert stored_session(app, token) is None or stored_session(app, token).id != stored_session(
            app, response.cookies[COOKIE]
        ).id
