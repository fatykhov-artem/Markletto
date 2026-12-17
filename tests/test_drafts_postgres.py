import asyncio
from hashlib import sha256
from uuid import uuid4

import httpx
import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


@pytest.fixture
def apps(migrated_database, monkeypatch):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", ORIGIN)
    return create_app


def browser(manager, **kwargs):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=manager.app), base_url=ORIGIN, **kwargs
    )


async def test_existing_private_draft_remains_accessible_only_via_its_link(apps):
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        assert (await owner.post("/author", headers=WRITE_HEADERS)).status_code == 204
        token_hash = sha256(owner.cookies[COOKIE].encode("ascii")).digest()
        article_id = uuid4()
        with app.state.engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO articles (id, author_id, title, author_name, markdown) "
                "SELECT :id, id, 'Old draft', 'Author', '# Before' FROM authors WHERE token_hash = :hash"
            ), {"id": article_id, "hash": token_hash})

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
