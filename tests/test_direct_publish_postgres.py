import asyncio
import json
import re
from datetime import datetime
from hashlib import sha256
from uuid import UUID

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import COOKIE, WRITE_HEADERS, establish_session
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
        await establish_session(owner)
        rejected = await owner.post("/articles", json=data)
        assert rejected.status_code == 403
        assert "set-cookie" not in rejected.headers
        created = await owner.post("/articles", json=data, headers=WRITE_HEADERS)
        assert created.status_code == 201
        public = created.headers["location"]
        api = "/articles" + public
        public_id = UUID(public.rsplit("/", 1)[-1])
        assert public == f"/{public_id}" and "/articles/" not in public
        token = owner.cookies[COOKIE]

        page = await reader.get(public)
        assert page.status_code == 200 and not reader.cookies
        assert page.headers["cache-control"] == "private, no-cache"
        assert "frame-ancestors https:" in page.headers["content-security-policy"]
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
        assert not any(control in page.text for control in ("Copy link", "New article", "<nav", "js/article.js", "data-code-settings"))
        assert "<textarea" not in page.text and "js/drafts.js" not in page.text
        date = re.search(r'<time datetime="([^"]+)"', page.text)[1]
        assert f'<time datetime="{date}">{datetime.fromisoformat(date):%d.%m.%Y}</time>' in page.text
        light = await reader.get(public + "?theme=light")
        assert '<body class="mk-ui min-h-screen published-article" data-theme="light">' in light.text
        canonical = f'<link rel="canonical" href="{app.state.public_origin + public}">'
        assert canonical in page.text and canonical in light.text
        assert 'data-theme="dark"' in (await reader.get(public + "?theme=other")).text
        assert (await reader.put(api, json=data, headers=WRITE_HEADERS)).status_code == 404
        assert (await reader.post("/author", headers=WRITE_HEADERS)).status_code == 204
        assert (await reader.put(api, json=data, headers=WRITE_HEADERS)).status_code == 404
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
        controls = re.search(r'<nav class="bottom-navigation"[\s\S]*?</nav>', editor.text)[0]
        assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
            "publish-button", "editor-ai", "editor-theme",
        ]
        assert '<span id="publish-label">Save</span>' in controls
        assert 'href="#i-save"' in controls and 'data-state="clean"' in controls
        assert "Article tools" not in editor.text and "draft-preview" not in editor.text
        initial_source = re.search(r'<script type="application/json" id="editor-source">(.*?)</script>', editor.text, re.S)
        assert json.loads(initial_source[1]) == source
        article_form = re.search(r'<form id="draft-editor"[\s\S]*?</form>', editor.text)[0]
        assert '<textarea id="draft-title"' in article_form and 'maxlength="100"' in article_form
        assert '<textarea id="author-name"' in article_form and 'maxlength="50"' in article_form
        assert 'name="content"' in article_form
        assert '<textarea id="prompt" rows="1" aria-label="AI message"' in editor.text
        assert "A &lt;Writer&gt;" in editor.text

        assert created.headers["etag"] == '"1"'
        changes = {"title": "Changed title", "author_name": "New byline", "markdown": "# Updated\n"}
        assert (await owner.put(api, json=dict(changes, title="x" * 101), headers=WRITE_HEADERS)).status_code == 422
        assert (await owner.put(api, json=dict(changes, author_name="x" * 51), headers=WRITE_HEADERS)).status_code == 422
        assert (await owner.put(api, json=changes)).status_code == 403
        assert "<h1>First</h1>" in (await reader.get(public)).text
        updated = await owner.put(
            api, json=changes, headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]}
        )
        assert updated.status_code == 204 and updated.headers["etag"] == '"2"'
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
        await establish_session(owner)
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
        api = "/articles" + path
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
        assert (await owner.put(
            api, json={"markdown": "updated"},
            headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]},
        )).status_code == 204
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
        await establish_session(owner)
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
        await establish_session(owner)
        created = await owner.post("/articles", json={
            "title": title, "author_name": byline, "markdown": source,
        }, headers=WRITE_HEADERS)
        assert created.status_code == 201
        path = created.headers["location"]
        api = "/articles" + path
        public_id = UUID(path.rsplit("/", 1)[-1])

        updated = await owner.put(
            api, json={"title": "New title"}, headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]}
        )
        assert updated.status_code == 204 and updated.headers["etag"] == '"2"'
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT title, author_name, markdown FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert (row.title, row.author_name, row.markdown) == ("New title", byline, source)

        updated = await owner.put(
            api, json={"markdown": ""}, headers={**WRITE_HEADERS, "If-Match": updated.headers["etag"]}
        )
        assert updated.status_code == 204 and updated.headers["etag"] == '"3"'
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT author_name, markdown FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert (row.author_name, row.markdown) == (byline, "")


async def test_first_publish_key_is_idempotent_and_never_recovers_rights(apps):
    from secrets import token_hex

    app = apps()
    key = token_hex(32)
    headers = {**WRITE_HEADERS, "X-Markletto-Publish-Key": key}
    key_hash = sha256(key.encode("ascii")).digest()
    data = {"title": "Retry article", "author_name": "Writer", "markdown": "# Once"}
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as fresh,
        browser(manager) as stranger,
    ):
        await establish_session(owner)
        created = await owner.post("/articles", json=data, headers=headers)
        assert created.status_code == 201 and created.headers["etag"] == '"1"'
        assert "__Host-markletto-author=" in created.headers["set-cookie"]
        location = created.headers["location"]
        original_token = owner.cookies[COOKIE]
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM articles WHERE publish_key_hash = :hash"), {"hash": key_hash}
            ) == 1

        replay = await owner.post("/articles", json=data, headers=headers)
        assert replay.status_code == 200 and replay.headers["location"] == location
        assert replay.headers["etag"] == '"1"'
        assert owner.cookies[COOKIE] == original_token
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM articles WHERE publish_key_hash = :hash"), {"hash": key_hash}
            ) == 1

        changed = await owner.post("/articles", json={**data, "markdown": "# Newer"}, headers=headers)
        assert changed.status_code == 409 and changed.headers["location"] == location
        assert changed.headers["etag"] == '"1"'
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM articles WHERE publish_key_hash = :hash"), {"hash": key_hash}
            ) == 1
            assert conn.scalar(text("SELECT markdown FROM articles WHERE public_id = :id"),
                               {"id": UUID(location.rsplit("/", 1)[-1])}) == "# Once"

        # Replaying the key without a confirmed browser session returns the
        # existing result but grants no cookie, permission or editing access.
        recovered = await fresh.post("/articles", json=data, headers=headers)
        assert recovered.status_code == 200 and recovered.headers["location"] == location
        assert "set-cookie" not in recovered.headers and COOKIE not in fresh.cookies
        fresh_page = await fresh.get(location)
        assert fresh_page.status_code == 200 and 'id="draft-title"' not in fresh_page.text
        assert (await fresh.put(
            "/articles" + location, json={"markdown": "# Edited"},
            headers={**WRITE_HEADERS, "If-Match": '"1"'},
        )).status_code == 404

        # Even an established different browser knowing the key gets no rights.
        await establish_session(stranger)
        stranger_token = stranger.cookies[COOKIE]
        old_key_replay = await stranger.post("/articles", json=data, headers=headers)
        assert old_key_replay.status_code == 200 and old_key_replay.headers["location"] == location
        assert "set-cookie" not in old_key_replay.headers
        assert stranger.cookies[COOKIE] == stranger_token
        assert (await stranger.put(
            "/articles" + location, json={"markdown": "# Hijack"},
            headers={**WRITE_HEADERS, "If-Match": '"1"'},
        )).status_code == 404

        established_key = token_hex(32)
        await establish_session(stranger)
        established = await stranger.post(
            "/articles", json={**data, "markdown": "# Established"},
            headers={**WRITE_HEADERS, "X-Markletto-Publish-Key": established_key},
        )
        assert established.status_code == 201
        fresh.cookies.clear()
        no_cookie_replay = await fresh.post(
            "/articles", json={**data, "markdown": "# Established"},
            headers={**WRITE_HEADERS, "X-Markletto-Publish-Key": established_key},
        )
        assert no_cookie_replay.status_code == 200
        assert "set-cookie" not in no_cookie_replay.headers

        # First publish without any confirmed session is rejected before author creation.
        unauthorized = await fresh.post(
            "/articles", json={**data, "markdown": "# No session"},
            headers={**WRITE_HEADERS, "X-Markletto-Publish-Key": token_hex(32)},
        )
        assert unauthorized.status_code == 403
        assert "set-cookie" not in unauthorized.headers


async def test_concurrent_first_publish_with_same_key_is_idempotent(apps):
    from secrets import token_hex

    app = apps()
    key = token_hex(32)
    headers = {**WRITE_HEADERS, "X-Markletto-Publish-Key": key}
    key_hash = sha256(key.encode("ascii")).digest()
    data = {"title": "Concurrent retry", "author_name": "Writer", "markdown": "# Race"}
    async with (
        LifespanManager(app) as manager,
        browser(manager) as first,
        browser(manager) as second,
    ):
        await establish_session(first)
        second.cookies.set(COOKIE, first.cookies[COOKIE])
        answers = await asyncio.gather(
            first.post("/articles", json=data, headers=headers),
            second.post("/articles", json=data, headers=headers),
        )
        assert sorted(response.status_code for response in answers) == [200, 201]
        locations = {response.headers["location"] for response in answers}
        assert len(locations) == 1
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM articles WHERE publish_key_hash = :hash"), {"hash": key_hash}
            ) == 1


async def test_republish_version_conflict_preserves_other_tab_changes(apps):
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        created = await owner.post(
            "/articles", headers=WRITE_HEADERS,
            json={"title": "Original", "author_name": "Author", "markdown": "Body"},
        )
        assert created.status_code == 201
        path = created.headers["location"]
        api = "/articles" + path
        token = owner.cookies[COOKIE]
        async with browser(manager, cookies={COOKIE: token}) as second:
            first_update = await owner.put(
                api, json={"title": "First tab"}, headers={**WRITE_HEADERS, "If-Match": '"1"'}
            )
            assert first_update.status_code == 204 and first_update.headers["etag"] == '"2"'
            missing = await second.put(api, json={"author_name": "No version"}, headers=WRITE_HEADERS)
            assert missing.status_code == 428
            conflict = await second.put(
                api, json={"author_name": "Second tab"}, headers={**WRITE_HEADERS, "If-Match": '"1"'}
            )
            assert conflict.status_code == 409 and conflict.headers["etag"] == '"2"'
            with app.state.engine.connect() as conn:
                row = conn.execute(
                    text("SELECT title, author_name FROM articles WHERE public_id = :id"),
                    {"id": UUID(path.rsplit("/", 1)[-1])},
                ).one()
            assert (row.title, row.author_name) == ("First tab", "Author")
            retried = await second.put(
                api, json={"author_name": "Second tab"},
                headers={**WRITE_HEADERS, "If-Match": conflict.headers["etag"]},
            )
            assert retried.status_code == 204 and retried.headers["etag"] == '"3"'
            with app.state.engine.connect() as conn:
                row = conn.execute(
                    text("SELECT title, author_name FROM articles WHERE public_id = :id"),
                    {"id": UUID(path.rsplit("/", 1)[-1])},
                ).one()
            assert (row.title, row.author_name) == ("First tab", "Second tab")
