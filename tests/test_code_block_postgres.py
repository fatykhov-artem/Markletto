import json
import re
from uuid import UUID, uuid4

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from test_author_requests import WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


async def test_code_block_content_language_and_collapse_are_persisted_separately(
    apps, default_editor_settings
):
    lines = "".join(f"print({i})\n" for i in range(8))
    markdown = f"Intro\n\n```python\n{lines}```\n"
    data = {
        "title": "Code article",
        "author_name": "Author",
        "markdown": markdown,
        "code_settings": [{"language": "python", "collapse": False}],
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
        assert "style-src-attr" not in page.headers["content-security-policy"]
        assert "data-code-block" in page.text
        assert '<span class="code-language">Python</span>' in page.text
        assert 'data-collapse="false"' in page.text and 'data-collapsed="false"' in page.text
        assert "data-copy-code" in page.text and "Show full code" not in page.text
        assert "js/code-block.js" in page.text and 'class="tok-' in page.text
        assert "<script>alert" not in page.text and ("tok-mi" in page.text or "tok-mf" in page.text)

        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT markdown, code_settings FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        stored_settings = row.code_settings
        if isinstance(stored_settings, str):
            stored_settings = json.loads(stored_settings)
        assert row.markdown == markdown
        assert stored_settings == [{"language": "python", "collapse": False}]

        editor = await owner.get(public)
        assert editor.status_code == 200
        source = re.search(r'<script type="application/json" id="editor-code-settings">(.*?)</script>', editor.text, re.S)
        assert source and json.loads(source[1]) == [{"language": "python", "collapse": False}]
        assert 'id="code-settings"' in editor.text
        assert 'data-csp-nonce="' in editor.text

        markdown_js = f"Intro\n\n```javascript\n{lines}```\n"
        updated = await owner.put(
            api,
            json={
                "markdown": markdown_js,
                "code_settings": [{"language": "javascript", "collapse": True}],
            },
            headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]},
        )
        assert updated.status_code == 204
        page = await reader.get(public)
        assert '<span class="code-language">JavaScript</span>' in page.text
        assert 'data-collapse="true"' in page.text and 'data-collapsed="true"' in page.text
        assert "Show full code" in page.text and 'class="tok-' in page.text

        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT markdown, code_settings FROM articles WHERE public_id = :id"),
                {"id": public_id},
            ).one()
        assert row.markdown == markdown_js


async def test_code_settings_participate_in_first_publish_replay(apps, default_editor_settings):
    key = uuid4().hex + uuid4().hex
    data = {
        "title": "Replay code",
        "author_name": "Author",
        "markdown": "```python\nprint(1)\n```",
        "code_settings": [{"language": "python", "collapse": True}],
    }
    headers = {**WRITE_HEADERS, "X-Markletto-Publish-Key": key}
    async with LifespanManager(apps()) as manager, browser(manager) as owner:
        await establish_session(owner)
        created = await owner.post("/articles", json=data, headers=headers)
        assert created.status_code == 201
        replay = await owner.post("/articles", json=data, headers=headers)
        assert replay.status_code == 200 and replay.headers["location"] == created.headers["location"]
        conflict = await owner.post(
            "/articles",
            json={**data, "code_settings": [{"language": "python", "collapse": False}]},
            headers=headers,
        )
        assert conflict.status_code == 409


async def test_mixed_indented_and_fenced_blocks_keep_their_own_collapse_settings(
    apps, default_editor_settings
):
    lines = "".join(f"print({i})\n" for i in range(8))
    markdown = f"    legacy = 1\n\n```python\n{lines}```\n"
    data = {
        "title": "Mixed code",
        "author_name": "Author",
        "markdown": markdown,
        "code_settings": [
            {"language": "text", "collapse": False},
            {"language": "python", "collapse": True},
        ],
    }
    async with LifespanManager(apps()) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post("/articles", json=data, headers=WRITE_HEADERS)
        assert created.status_code == 201
        public = created.headers["location"]
        api = "/articles" + public
        page = await reader.get(public)
        blocks = re.findall(
            r'data-code-block="" data-collapse="(true|false)" data-collapsed="(true|false)"',
            page.text,
        )
        assert blocks == [("false", "false"), ("true", "true")]
        assert page.text.index("Plain text") < page.text.index("Python")
        assert 'class="tok-' in page.text

        updated = await owner.put(
            api,
            json={"code_settings": [
                {"language": "text", "collapse": False},
                {"language": "python", "collapse": False},
            ]},
            headers={**WRITE_HEADERS, "If-Match": created.headers["etag"]},
        )
        assert updated.status_code == 204
        page = await reader.get(public)
        assert '<span class="code-language">Python</span>' in page.text
        blocks = re.findall(
            r'data-code-block="" data-collapse="(true|false)" data-collapsed="(true|false)"',
            page.text,
        )
        assert blocks == [("false", "false"), ("false", "false")]
        assert "Show full code" not in page.text


async def test_legacy_articles_without_code_settings_still_render_and_edit(apps, default_editor_settings):
    app = apps()
    lines = "".join(f"value = {i}\n" for i in range(7))
    markdown = f"```python\n{lines}```"
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        created = await owner.post(
            "/articles",
            json={"title": "Legacy", "author_name": "Author", "markdown": markdown},
            headers=WRITE_HEADERS,
        )
        assert created.status_code == 201
        public = created.headers["location"]
        page = await reader.get(public)
        assert page.status_code == 200
        assert "data-collapse=\"true\"" in page.text and "data-collapsed=\"true\"" in page.text
        assert '<span class="code-language">Python</span>' in page.text
        editor = await owner.get(public)
        assert editor.status_code == 200
        assert 'id="editor-code-settings"' in editor.text
