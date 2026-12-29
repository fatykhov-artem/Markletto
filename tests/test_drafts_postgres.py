import asyncio
from hashlib import sha256
from uuid import uuid4

import httpx
import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS, establish_session

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


@pytest.fixture
def apps(migrated_database, monkeypatch, tmp_path):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("MARKLETTO_MEDIA_DIR", str(tmp_path / "media"))
    return create_app


def browser(manager, **kwargs):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=manager.app), base_url=ORIGIN, **kwargs
    )


def session_ids(app, token):
    digest = sha256(token.encode("ascii")).digest()
    with app.state.engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT s.id, s.author_id FROM browser_sessions s "
                "WHERE s.token_hash = :digest"
            ),
            {"digest": digest},
        ).one()


async def test_existing_private_draft_remains_accessible_only_via_its_link(apps):
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        session_id, author_id = session_ids(app, owner.cookies[COOKIE])
        article_id = uuid4()
        with app.state.engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO articles (id, author_id, title, author_name, markdown) "
                "VALUES (:id, :author, 'Old draft', 'Author', '# Before')"
            ), {"id": article_id, "author": author_id})
            # Legacy drafts created before the permission migration have no
            # grant and stay private/inaccessible; grant explicitly here to
            # exercise the permissioned draft flow.
            conn.execute(text(
                "INSERT INTO article_permissions (article_id, session_id, expires_at) "
                "VALUES (:article, :session, now() + interval '365 days')"
            ), {"article": article_id, "session": session_id})

        edit = f"/drafts/{article_id}"
        old = await owner.get(edit)
        assert old.status_code == 200 and "# Before" in old.text
        assert (await reader.get(edit)).status_code == 404
        assert (await reader.get(f"/articles/{article_id}")).status_code == 404
        assert (await owner.get("/drafts")).status_code == 404

        data = {"title": "Article", "author_name": "Author", "markdown": "# Published"}
        publish_path = edit + "/publish"
        assert (await reader.post(publish_path, json=data, headers=WRITE_HEADERS)).status_code == 404
        answers = await asyncio.gather(*[
            owner.post(publish_path, json=data, headers=WRITE_HEADERS) for _ in range(2)
        ])
        assert sorted(response.status_code for response in answers) == [200, 201]
        public = next(response.headers["location"] for response in answers if response.status_code == 201)
        assert all(response.headers["location"] == public for response in answers)
        conflict = await owner.post(
            publish_path, json={"markdown": "# Other content"}, headers=WRITE_HEADERS
        )
        assert conflict.status_code == 409
        assert conflict.headers["location"] == public
        assert conflict.headers["etag"].startswith('"')
        assert "<h1>Published</h1>" in (await reader.get(public)).text
        redirect = await owner.get(edit)
        assert redirect.status_code == 303 and redirect.headers["location"] == public
        assert (await reader.get(edit)).status_code == 404


async def test_legacy_draft_without_permission_is_kept_but_not_editable(apps):
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        _, author_id = session_ids(app, owner.cookies[COOKIE])
        article_id = uuid4()
        with app.state.engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO articles (id, author_id, title, author_name, markdown) "
                "VALUES (:id, :author, 'Legacy draft', 'Author', 'Kept')"
            ), {"id": article_id, "author": author_id})
            row = conn.execute(
                text("SELECT markdown FROM articles WHERE id = :id"), {"id": article_id}
            ).scalar()
        assert row == "Kept"
        assert (await owner.get(f"/drafts/{article_id}")).status_code == 404
        assert (await owner.post(
            f"/drafts/{article_id}/publish", headers=WRITE_HEADERS,
            json={"title": "New", "author_name": "Author", "markdown": "New"},
        )).status_code == 404
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT markdown FROM articles WHERE id = :id"), {"id": article_id}
            ) == "Kept"
