import json
import re
from uuid import UUID

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


async def test_nested_blocks_reopen_with_both_settings_after_a_text_update(apps, default_editor_settings):
    source = (
        "> Foo\n> Bar\n> ---\n\n\n"
        "> - | Left | Right |\n>   | :- | -: |\n>   | First | Second |\n"
        ">\n>   ~~~js\n>   let x = 1;\n>   ~~~\n\nEnd"
    )
    settings = {
        "table_settings": [{"fills": [[0, 2], [4, 0]]}],
        "code_settings": [{"language": "javascript", "collapse": False}],
    }
    async with LifespanManager(apps()) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post("/articles", headers=WRITE_HEADERS, json={
            "title": "Nested", "author_name": "Test", "markdown": source, **settings,
        })
        assert created.status_code == 201
        public = created.headers["location"]
        updated = await owner.put(
            "/articles" + public, json={"markdown": source + "!", **settings},
            headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]},
        )
        assert updated.status_code == 204
        page = await reader.get(public)
        assert '<div class="empty-line"></div>' in page.text
        assert '<td data-align="left" data-fill="4">First</td>' in page.text
        assert 'data-collapse="false"' in page.text
        editor = await owner.get(public)
        for field, value in {"source": source + "!", **settings}.items():
            name = field.replace("_", "-")
            match = re.search(fr'id="editor-{name}">(.*?)</script>', editor.text, re.S)
            assert match and json.loads(match[1]) == value


async def test_table_settings_persist_without_changing_markdown_and_render_publicly(
    apps, default_editor_settings
):
    markdown = (
        "| Task | Status |\n"
        "| :--- | ---: |\n"
        "| **Design** | Done |\n"
        "| Publish | Planned |\n"
    )
    settings = [{"fills": [[0, 5], [3, 0], [0, 2]]}]
    data = {
        "title": "Table article",
        "author_name": "Author",
        "markdown": markdown,
        "table_settings": settings,
    }
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post("/articles", json=data, headers=WRITE_HEADERS)
        assert created.status_code == 201
        public = created.headers["location"]
        api = "/articles" + public
        public_id = UUID(public.rsplit("/", 1)[-1])

        page = await reader.get(public)
        assert page.status_code == 200
        assert '<th data-align="left">Task</th>' in page.text
        assert '<th data-align="right" data-fill="5">Status</th>' in page.text
        assert '<td data-align="left" data-fill="3"><strong>Design</strong></td>' in page.text
        assert '<td data-align="right" data-fill="2">Planned</td>' in page.text
        assert "<table-toolbar" not in page.text and "contenteditable" not in page.text
        assert "style-src-attr" not in page.headers["content-security-policy"]

        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT markdown, table_settings FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        stored = row.table_settings
        if isinstance(stored, str):
            stored = json.loads(stored)
        assert row.markdown == markdown
        assert stored == settings

        editor = await owner.get(public)
        assert editor.status_code == 200
        source = re.search(
            r'<script type="application/json" id="editor-table-settings">(.*?)</script>',
            editor.text, re.S,
        )
        assert source and json.loads(source[1]) == settings
        assert 'id="table-settings"' in editor.text
        assert "css/table-ui.css" in editor.text

        updated = await owner.put(
            api,
            json={"table_settings": [{"fills": [[0, 6], [0, 0], [0, 0]]}]},
            headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]},
        )
        assert updated.status_code == 204
        page = await reader.get(public)
        assert 'data-fill="6"' in page.text and 'data-fill="3"' not in page.text
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT markdown, table_settings FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert row.markdown == markdown

        rejected = await owner.put(
            api,
            json={"table_settings": [{"fills": [[7]]}]},
            headers={**WRITE_HEADERS, "If-Match": updated.headers["etag"]},
        )
        assert rejected.status_code == 422


async def test_controlled_table_line_breaks_survive_publication(apps, default_editor_settings):
    markdown = (
        "| Note | Value |\n"
        "| :--- | ---: |\n"
        "| first line<br>second line | **bold**<br>tail |\n"
    )
    data = {
        "title": "Table line breaks",
        "author_name": "Author",
        "markdown": markdown,
        "table_settings": [{"fills": [[0, 4], [2, 0]]}],
    }
    async with LifespanManager(apps()) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post("/articles", json=data, headers=WRITE_HEADERS)
        assert created.status_code == 201
        public = created.headers["location"]
        page = await reader.get(public)
        assert page.status_code == 200
        assert '<td data-align="left" data-fill="2">first line<br>' in page.text
        assert "second line</td>" in page.text
        assert '<td data-align="right"><strong>bold</strong><br>' in page.text
        assert "tail</td>" in page.text
        assert "&lt;br" not in page.text

        editor = await owner.get(public)
        assert editor.status_code == 200
        source = re.search(r'<script type="application/json" id="editor-source">(.*?)</script>', editor.text, re.S)
        assert source and json.loads(source[1]) == markdown


async def test_legacy_article_without_table_settings_renders_and_edits(apps, default_editor_settings):
    markdown = "| A | B |\n| --- | --- |\n| 1 | 2 |"
    async with LifespanManager(apps()) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post(
            "/articles",
            json={"title": "Legacy table", "author_name": "Author", "markdown": markdown},
            headers=WRITE_HEADERS,
        )
        assert created.status_code == 201
        public = created.headers["location"]
        page = await reader.get(public)
        assert page.status_code == 200
        assert '<div class="table-scroll"' in page.text
        assert "data-fill" not in page.text
        editor = await owner.get(public)
        assert editor.status_code == 200
        source = re.search(
            r'<script type="application/json" id="editor-table-settings">(.*?)</script>',
            editor.text, re.S,
        )
        assert source and json.loads(source[1]) == []
