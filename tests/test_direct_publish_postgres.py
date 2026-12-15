import re
from html import unescape
from uuid import UUID

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, WRITE_HEADERS
from test_drafts_postgres import apps, browser

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


async def test_one_publish_action_creates_and_updates_public_article(apps):
    source = "\n# First  \n\n```python\nprint('<x>')\n```\n\n</textarea><b>literal</b>\n\n<script>literal</script>\n"
    data = {"title": 'Article "<title>"', "author_name": "A <Writer>", "markdown": source}
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        rejected = await owner.post("/articles", json=data)
        assert rejected.status_code == 403
        assert "set-cookie" not in rejected.headers
        created = await owner.post("/articles", json=data, headers=WRITE_HEADERS)
        assert created.status_code == 201
        public = created.headers["location"]
        public_id = UUID(public.rsplit("/", 1)[-1])
        token = owner.cookies[COOKIE]

        page = await reader.get(public)
        assert page.status_code == 200 and not reader.cookies
        assert "no-store" in page.headers["cache-control"]
        assert "<h1>First</h1>" in page.text and 'class="tok-' in page.text
        assert "<script>literal" not in page.text
        assert "A &lt;Writer&gt;" in page.text and "Copy link" in page.text
        assert "<textarea" not in page.text and "js/drafts.js" not in page.text
        date = re.search(r'<time datetime="([^"]+)"', page.text)[1]
        assert (await reader.put(public, json=data, headers=WRITE_HEADERS)).status_code == 404
        assert (await reader.post("/author", headers=WRITE_HEADERS)).status_code == 204
        assert (await reader.put(public, json=data, headers=WRITE_HEADERS)).status_code == 404
        assert "<textarea" not in (await reader.get(public)).text

    app = apps()
    async with (
        LifespanManager(app) as manager,
        browser(manager, cookies={COOKIE: token}) as owner,
        browser(manager) as reader,
    ):
        editor = await owner.get(public)
        assert editor.status_code == 200
        assert "no-store" in editor.headers["cache-control"]
        assert '<button type="submit" id="publish-button"' in editor.text
        assert "Save changes" not in editor.text and "Edit article" not in editor.text
        assert "Copy link" in editor.text and "New article" in editor.text
        textarea = re.search(r'<textarea\b[^>]*>(.*?)</textarea>', editor.text, re.S)[1]
        assert unescape(textarea.removeprefix("\n")) == source
        assert "A &lt;Writer&gt;" in editor.text

        changes = {"title": "Changed title", "author_name": "New byline", "markdown": "# Updated\n"}
        invalid = dict(changes, title="x" * 201)
        assert (await owner.put(public, json=invalid, headers=WRITE_HEADERS)).status_code == 422
        assert (await owner.put(public, json=changes)).status_code == 403
        assert "<h1>First</h1>" in (await reader.get(public)).text
        updated = await owner.put(public, json=changes, headers=WRITE_HEADERS)
        assert updated.status_code == 204
        visible = await reader.get(public)
        assert "<h1>Updated</h1>" in visible.text and "New byline" in visible.text
        assert "Changed title" in visible.text and f'<time datetime="{date}"' in visible.text
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT id, status, markdown, created_at, updated_at, published_at "
                     "FROM articles WHERE public_id = :id"), {"id": public_id}
            ).one()
        assert row.id != public_id and row.status == "published"
        assert row.markdown == changes["markdown"] and row.updated_at > row.created_at
        assert row.published_at.isoformat() == date


async def test_republish_changes_only_fields_submitted_by_the_editor(apps):
    source = "First line\r\nSecond line\r\n"
    title = "Line 1\nLine 2"
    byline = "Name\nSurname"
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        created = await owner.post("/articles", json={
            "title": title, "author_name": byline, "markdown": source,
        }, headers=WRITE_HEADERS)
        assert created.status_code == 201
        path = created.headers["location"]
        public_id = UUID(path.rsplit("/", 1)[-1])

        assert (await owner.put(path, json={"title": "New title"}, headers=WRITE_HEADERS)).status_code == 204
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT title, author_name, markdown FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert (row.title, row.author_name, row.markdown) == ("New title", byline, source)

        assert (await owner.put(path, json={"markdown": ""}, headers=WRITE_HEADERS)).status_code == 204
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT author_name, markdown FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert (row.author_name, row.markdown) == (byline, "")
