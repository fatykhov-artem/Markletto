import json
import re
from datetime import datetime
from uuid import UUID

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, WRITE_HEADERS
from test_drafts_postgres import apps, browser

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


async def test_one_publish_action_creates_and_updates_public_article(apps, default_editor_settings):
    source = (
        "\n# First  \n\n## Second\n\n### Third\n\n#### Fourth\n\n"
        'A [link](https://example.test/ "<table>") and **bold** text.\n\n> Quote\n\n- Bullet\n\n1. Numbered\n\n---\n\n'
        '![<table>](/fixture.png "</table>") and `<table>`.\n\n'
        "| A | B |\n| --- | --- |\n| One | Two |\n\n"
        "```python\nprint('<x>')\n```\n\n</textarea><b>literal</b>\n\n<script>literal</script>\n"
    )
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
        assert "A &lt;Writer&gt;" in page.text
        assert '<body class="mk-ui min-h-screen published-article" data-theme="dark">' in page.text
        assert '<main class="page">' in page.text
        assert '<article id="article-content" class="article-body markdown-content">' in page.text
        assert '<h2>Second</h2>' in page.text and '<h3>Third</h3>' in page.text and '<h4>Fourth</h4>' in page.text
        for element in (
            "<blockquote>", "<ul>", "<ol>", "<hr", "<pre><code",
            'aria-label="Table"><table>', 'href="https://example.test/"',
        ):
            assert element in page.text
        assert page.text.count('<div class="table-scroll"') == 1
        assert 'title="&lt;table&gt;"' in page.text
        assert 'alt="&lt;table&gt;" title="&lt;/table&gt;"' in page.text
        assert "<code>&lt;table&gt;</code>" in page.text
        assert not any(control in page.text for control in ("Copy link", "New article", "<nav", "<button", "js/article.js"))
        assert "<textarea" not in page.text and "js/drafts.js" not in page.text
        date = re.search(r'<time datetime="([^"]+)"', page.text)[1]
        assert f'<time datetime="{date}">{datetime.fromisoformat(date):%d.%m.%Y}</time>' in page.text
        light = await reader.get(public + "?theme=light")
        assert '<body class="mk-ui min-h-screen published-article" data-theme="light">' in light.text
        canonical = f'<link rel="canonical" href="{app.state.public_origin + public}">'
        assert canonical in page.text and canonical in light.text
        assert 'data-theme="dark"' in (await reader.get(public + "?theme=other")).text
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
        assert '<body class="mk-ui min-h-screen markletto-editor" data-theme="dark">' in editor.text
        assert "Save changes" not in editor.text and "Edit article" not in editor.text
        controls = re.search(r'<div class="control-row">[\s\S]*?</div>', editor.text)[0]
        assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
            "publish-button", "editor-ai", "editor-theme",
        ]
        assert "Article tools" not in editor.text and "draft-preview" not in editor.text
        initial_source = re.search(r'<script type="application/json" id="editor-source">(.*?)</script>', editor.text, re.S)
        assert json.loads(initial_source[1]) == source
        article_form = re.search(r'<form id="draft-editor"[\s\S]*?</form>', editor.text)[0]
        assert '<textarea id="draft-title"' in article_form and 'maxlength="100"' in article_form
        assert '<textarea id="author-name"' in article_form and 'maxlength="50"' in article_form
        assert 'name="content"' in article_form
        assert '<textarea id="prompt" rows="1" aria-label="AI prompt"' in editor.text
        assert "A &lt;Writer&gt;" in editor.text

        changes = {"title": "Changed title", "author_name": "New byline", "markdown": "# Updated\n"}
        assert (await owner.put(public, json=dict(changes, title="x" * 101), headers=WRITE_HEADERS)).status_code == 422
        assert (await owner.put(public, json=dict(changes, author_name="x" * 51), headers=WRITE_HEADERS)).status_code == 422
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


async def test_article_limits_follow_settings_and_preserve_legacy_values(apps, monkeypatch):
    monkeypatch.setenv("TITLE_MAX_LENGTH", "120")
    monkeypatch.setenv("AUTHOR_NAME_MAX_LENGTH", "60")
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        editor = await owner.get("/")
        title_field = re.search(r'<textarea id="draft-title"[^>]*>', editor.text)[0]
        author_field = re.search(r'<textarea id="author-name"[^>]*>', editor.text)[0]
        assert 'maxlength="120"' in title_field and 'maxlength="60"' in author_field

        assert (await owner.post("/articles", json={
            "title": "t" * 121, "author_name": "a" * 60, "markdown": "x",
        }, headers=WRITE_HEADERS)).status_code == 422
        assert (await owner.post("/articles", json={
            "title": "t" * 120, "author_name": "a" * 61, "markdown": "x",
        }, headers=WRITE_HEADERS)).status_code == 422

        created = await owner.post("/articles", json={
            "title": "t" * 120, "author_name": "a" * 60, "markdown": "x",
        }, headers=WRITE_HEADERS)
        assert created.status_code == 201
        path = created.headers["location"]
        public_id = UUID(path.rsplit("/", 1)[-1])

        legacy_title = "Legacy title " * 9 + "kept"  # longer than the configured limit, within DB capacity
        legacy_author = "Legacy author " * 5 + "kept"
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE articles SET title = :title, author_name = :author WHERE public_id = :id"),
                {"title": legacy_title[:150], "author": legacy_author[:110], "id": public_id},
            )
            row = conn.execute(
                text("SELECT title, author_name FROM articles WHERE public_id = :id"), {"id": public_id}
            ).one()
        assert len(row.title) > 120 and len(row.author_name) > 60
        assert (await owner.put(path, json={"markdown": "updated"}, headers=WRITE_HEADERS)).status_code == 204
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT title, author_name FROM articles WHERE public_id = :id"), {"id": public_id}
            ).one()
        assert (row.title, row.author_name) == (legacy_title[:150], legacy_author[:110])
        public_page = await reader.get(path)
        assert row.title in public_page.text and row.author_name in public_page.text
        editor = await owner.get(path)
        assert row.title in editor.text and row.author_name in editor.text


async def test_public_article_uses_fallbacks_for_blank_title_and_author(apps):
    async with LifespanManager(apps()) as manager, browser(manager) as owner, browser(manager) as reader:
        created = await owner.post("/articles", json={
            "title": "   ", "author_name": "   ", "markdown": "Published content",
        }, headers=WRITE_HEADERS)
        assert created.status_code == 201
        page = await reader.get(created.headers["location"])
        assert '<h1 class="article-title">Untitled article</h1>' in page.text
        assert "<span>Anonymous</span>" in page.text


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
