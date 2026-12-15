from hashlib import sha256
from secrets import token_urlsafe
from uuid import UUID

import httpx
import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


@pytest.fixture
async def author_app(migrated_database, monkeypatch, anyio_backend):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    app = create_app()
    async with LifespanManager(app) as manager:
        yield app, httpx.ASGITransport(app=manager.app)


def stored_author_id(app, cookie):
    with app.state.engine.connect() as conn:
        return conn.scalar(
            text("SELECT id FROM authors WHERE token_hash = :digest"),
            {"digest": sha256(cookie.encode("ascii")).digest()},
        )


async def test_two_browsers_get_independent_persistent_identities(author_app, caplog):
    app, transport = author_app
    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as first:
        response = await first.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204 and not response.content
        assert response.headers["cache-control"] == "no-store"
        flags = response.headers["set-cookie"].lower().split("; ")
        assert {"secure", "httponly", "samesite=lax", "path=/", "max-age=31536000"} <= set(flags)
        assert not any(attr.startswith("domain=") for attr in flags)
        token = first.cookies[COOKIE]
        assert isinstance(stored_author_id(app, token), UUID)
        assert token not in str(response.request.url)
        assert token not in caplog.text

    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as second:
        assert (await second.post("/author", headers=WRITE_HEADERS)).status_code == 204
        other = second.cookies[COOKIE]
        assert other != token
        assert isinstance(stored_author_id(app, other), UUID)
        assert stored_author_id(app, other) != stored_author_id(app, token)

    async with httpx.AsyncClient(
        transport=transport, base_url=ORIGIN, cookies={COOKIE: token}
    ) as returning:
        response = await returning.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204
        assert "set-cookie" not in response.headers
        assert returning.cookies[COOKIE] == token


async def test_write_guard_allows_only_the_owner(author_app):
    from fastapi import Depends, Response

    from app.authors import author_for_write, require_owner

    app, transport = author_app

    @app.post("/_test/resource/{owner_id}")
    def edit_resource(owner_id: UUID, author_id=Depends(author_for_write)):
        require_owner(author_id, owner_id)
        return Response(status_code=204)

    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as owner:
        assert (await owner.post("/author", headers=WRITE_HEADERS)).status_code == 204
        owner_id = stored_author_id(app, owner.cookies[COOKIE])
        target = f"/_test/resource/{owner_id}"
        assert (await owner.post(target, headers=WRITE_HEADERS)).status_code == 204
        assert (await owner.post(target, headers={"Origin": ORIGIN})).status_code == 403

    async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as other:
        assert (await other.post(target, headers=WRITE_HEADERS)).status_code == 404
        other.cookies.set(COOKIE, token_urlsafe(32))
        denied = await other.post(target, headers=WRITE_HEADERS)
        assert denied.status_code == 404
        assert "set-cookie" not in denied.headers
        other.cookies.clear()
        assert (await other.post("/author", headers=WRITE_HEADERS)).status_code == 204
        assert (await other.post(target, headers=WRITE_HEADERS)).status_code == 404

    with app.state.engine.begin() as conn:
        conn.execute(
            text("UPDATE authors SET expires_at = now() - interval '1 minute' WHERE id = :id"),
            {"id": owner_id},
        )
    async with httpx.AsyncClient(
        transport=transport, base_url=ORIGIN, cookies={COOKIE: owner.cookies[COOKIE]}
    ) as expired:
        assert (await expired.post(target, headers=WRITE_HEADERS)).status_code == 404
        response = await expired.post("/author", headers=WRITE_HEADERS)
        assert response.status_code == 204
        assert response.cookies[COOKIE] != owner.cookies[COOKIE]
