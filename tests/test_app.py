import re
import socket
from pathlib import Path

import httpx
import pytest
from asgi_lifespan import LifespanManager
from pydantic import ValidationError


@pytest.fixture
async def client(monkeypatch, anyio_backend, default_editor_settings):
    from app.main import create_app

    # Reserve a port without listening: no risk of reaching a real database.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        monkeypatch.setenv(
            "MARKLETTO_DATABASE_URL",
            f"postgresql+psycopg://unused:unused@127.0.0.1:{port}/unused",
        )
        async with LifespanManager(create_app()) as manager:
            transport = httpx.ASGITransport(app=manager.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                yield client


def test_dockerfile_builds_frontend_and_worker_in_separate_stage():
    root = Path(__file__).resolve().parents[1]
    dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
    assert "FROM node:22.12.0-bookworm-slim AS frontend" in dockerfile
    assert "RUN npm ci" in dockerfile
    assert "npm run build:editor" in dockerfile and "npm run build:css" in dockerfile
    assert "COPY --from=frontend /app/app/static/editor ./app/static/editor" in dockerfile
    assert "COPY --from=frontend /app/app/editor_runtime ./app/editor_runtime" in dockerfile
    assert "COPY --from=frontend /app/app/static/css/tailwind.css ./app/static/css/tailwind.css" in dockerfile
    runtime = dockerfile.split("AS runtime", 1)[1]
    assert "node" not in runtime.lower().replace("python:3.12.16-slim-bookworm", "")


@pytest.mark.anyio
async def test_home_renders_markletto_without_database(client):
    response = await client.get("/")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "<title>Markletto</title>" in response.text
    assert 'type="hidden" id="content" name="content"' in response.text
    article_form = re.search(r'<form id="draft-editor"[\s\S]*?</form>', response.text)[0]
    assert 'id="visual-editor"' in article_form
    assert re.search(r'<textarea id="draft-title"[^>]*maxlength="100"[^>]*>', article_form)
    assert re.search(r'<textarea id="author-name"[^>]*maxlength="50"[^>]*>', article_form)
    assert len(re.findall(r"<textarea\b", article_form)) == 2
    assert 'type="hidden" id="content" name="content"' in article_form
    assert re.findall(r'<button type="submit"[^>]*>(.*?)</button>', article_form) == ["Publish"]
    assert "Save draft" not in response.text
    assert "My drafts" not in response.text
    assert '<body class="mk-ui min-h-screen markletto-editor" data-theme="dark">' in response.text
    for placeholder in ("Title", "Your name"):
        assert f'placeholder="{placeholder}"' in response.text
    assert 'id="editor-ai"' in response.text and "/icons/markletto/ai-button.svg" in response.text
    assert 'id="editor-theme"' in response.text and 'aria-pressed="false"' in response.text


@pytest.mark.anyio
async def test_editor_keeps_only_the_three_primary_controls(client):
    page = await client.get("/")
    controls = re.search(r'<div class="control-row">[\s\S]*?</div>', page.text)[0]
    assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
        "publish-button", "editor-ai", "editor-theme",
    ]
    for obsolete in (
        "Article tools", "Preview", "New article", "Copy link",
        'id="draft-preview"', "data-preview-url",
        "data-image-upload-path", "js/article.js", 'id="ai-prompt"',
    ):
        assert obsolete not in page.text


@pytest.mark.anyio
async def test_local_ai_worker_is_served_with_a_separate_policy(client):
    page = await client.get("/")
    assert 'id="ask-ai"' in page.text and 'data-worker-url="/static/editor/local-ai-worker.js"' in page.text
    assert 'id="model-dialog"' not in page.text and "Create local magic" not in page.text
    assert re.search(r'<section\b[^>]*id="picker"[^>]*hidden', page.text)
    assert re.search(r'<div\b[^>]*id="model-list"[^>]*role="radiogroup"', page.text)
    assert 'id="install" disabled>Install</button>' in page.text
    assert 'id="cancel-change" hidden>Cancel</button>' in page.text
    assert "wasm-unsafe-eval" not in page.headers["content-security-policy"]
    assert "huggingface.co" not in page.headers["content-security-policy"]
    worker = await client.get("/static/editor/local-ai-worker.js")
    assert worker.status_code == 200 and worker.headers["content-type"].startswith("text/javascript")
    policy = worker.headers["content-security-policy"]
    assert "script-src 'self' 'wasm-unsafe-eval'" in policy
    assert "https://huggingface.co" in policy and "worker-src 'none'" in policy
    assert "'unsafe-eval'" not in policy
    for method in ("GET", "HEAD"):
        alternate = await client.request(method, "/static/editor/%2e/local-ai-worker.js")
        assert alternate.status_code == 404


@pytest.mark.anyio
async def test_editor_mounts_inline_upload_and_hidden_format_toolbar(client):
    page = await client.get("/")
    assert 'data-upload-url="/media/images"' in page.text
    assert re.findall(r'<input\b[^>]*type="file"[^>]*>', page.text) == [
        '<input type="file" data-image-file accept="image/png,image/jpeg,image/webp" hidden>',
    ]
    assert re.search(r'<template data-image-slot-template>[\s\S]*?data-pick-image type="button">Add image</button>', page.text)
    assert 'role="toolbar" aria-label="Text formatting" hidden' in page.text
    assert re.findall(r'data-mark="([^"]+)"', page.text) == ["strong", "em", "strike", "link", "code"]
    gate = re.search(r'<button\b[^>]*data-ai-edit[^>]*>', page.text)[0]
    assert all(attribute in gate for attribute in ('aria-label="Edit with AI"', 'aria-controls="ask-ai"', "disabled"))
    assert re.search(r'<section id="ask-ai" class="ask-ai"[^>]*role="dialog"[^>]*aria-labelledby="ai-title"[^>]*hidden', page.text)
    assert 'id="ai-backdrop"' in page.text and "data-prompt-backdrop" in page.text
    for part in ("Ask AI", 'id="model-name"', 'id="change-model"', 'id="clear"', 'id="close"',
                 'id="context"', 'id="history"', 'id="prompt"', 'id="send"'):
        assert part in page.text


@pytest.mark.anyio
async def test_editor_block_menu_matches_handoff_and_keeps_ai_inactive(client):
    page = await client.get("/")
    assert re.findall(r'data-block-kind="([^"]+)"', page.text) == [
        "text", "heading-1", "heading-2", "heading-3", "heading-4", "image",
        "quote", "bullet-list", "numbered-list", "divider",
    ]
    assert 'aria-haspopup="menu" aria-controls="editor-add-menu" aria-expanded="false"' in page.text
    assert 'id="editor-add-menu" role="menu" aria-label="Add block" hidden' in page.text
    assert re.search(r'<button class="menu-item magic-item"[^>]*disabled[^>]*>[\s\S]*?Generate with AI', page.text)


@pytest.mark.anyio
async def test_editor_exposes_mobile_controls_and_modals_without_duplicate_ids(client):
    page = await client.get("/")
    assert 'viewport-fit=cover' in page.text
    assert 'data-mobile-add-block' in page.text
    assert 'data-delete-block' in page.text and 'aria-label="Delete block"' in page.text
    assert 'data-cancel-link' in page.text
    assert 'data-add-menu-backdrop' in page.text and 'data-prompt-backdrop' in page.text
    controls = re.search(r'<div class="control-row">[\s\S]*?</div>', page.text)[0]
    assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
        "publish-button", "editor-ai", "editor-theme",
    ]
    mobile_add = re.search(r'<button\b[^>]*data-mobile-add-block[^>]*>', page.text)[0]
    assert all(attribute in mobile_add for attribute in (
        'aria-label="Add block"', 'aria-haspopup="menu"',
        'aria-controls="editor-add-menu"', 'aria-expanded="false"',
    ))
    css = (await client.get("/static/css/design-system.css")).text
    assert "@media (max-width: 768px)" in css
    assert "--keyboard-offset" in css and "--mobile-bar-height" in css


@pytest.mark.anyio
async def test_home_references_served_static_assets(client):
    page = await client.get("/")
    assets = re.findall(r'(?:href|src)="([^"]+/static/[^"]+)"', page.text)
    assert all("?v=" in url for url in assets)
    assert {url.split("/static/")[1].split("?")[0] for url in assets} == {
        "favicon.svg",
        "css/tailwind.css",
        "css/design-system.css",
        "editor/visual-editor.css",
        "editor/visual-editor.js",
        "icons/markletto/ai-button.svg",
        "icons/markletto/ai-small.svg",
        "icons/markletto/ai.svg",
        "icons/markletto/bold.svg",
        "icons/markletto/bullet-list.svg",
        "icons/markletto/close.svg",
        "icons/markletto/code.svg",
        "icons/markletto/divider.svg",
        "icons/markletto/drag-handle.svg",
        "icons/markletto/heading-1.svg",
        "icons/markletto/heading-2.svg",
        "icons/markletto/heading-3.svg",
        "icons/markletto/heading-4.svg",
        "icons/markletto/image.svg",
        "icons/markletto/italic.svg",
        "icons/markletto/link.svg",
        "icons/markletto/moon.svg",
        "icons/markletto/numbered-list.svg",
        "icons/markletto/paragraph.svg",
        "icons/markletto/plus.svg",
        "icons/markletto/quote.svg",
        "icons/markletto/send.svg",
        "icons/markletto/strikethrough.svg",
        "js/editor-theme.js",
        "js/drafts.js",
    }
    for url in assets:
        response = await client.get(url)
        assert response.status_code == 200, url
        assert response.content
        assert response.headers["cache-control"] == "no-cache"


@pytest.mark.anyio
async def test_design_system_serves_local_fonts_icons_and_licenses(client):
    css = await client.get("/static/css/design-system.css")
    assert css.status_code == 200 and "text/css" in css.headers["content-type"]
    assert css.headers["cache-control"] == "no-cache"
    assert ".mk-ui" in css.text and '[data-theme="light"]' in css.text
    assert "color-scheme: dark" in css.text
    assert "fonts.googleapis" not in css.text and "@import" not in css.text
    assert ".mk-ui .ask-ai" in css.text and "width: min(560px" in css.text and "position: fixed" in css.text
    assert ".mk-ui .ask-ai .ai-change" in css.text and "color: var(--ai-text)" in css.text
    assert '@media (max-width: 768px)' in css.text
    assert 'data-state="loading"' in css.text and 'data-state="installing"' in css.text
    assert 'data-state="error"' in css.text and 'data-state="generating"' in css.text
    urls = re.findall(r'url\("(\.\./fonts/[^"]+\.woff2)"\)', css.text)
    assert set(urls) == {
        f"../fonts/noto-sans/{subset}-{style}.woff2"
        for subset in ("latin", "cyrillic")
        for style in ("normal", "italic")
    }
    for path in set(urls):
        response = await client.get("/static/" + path.removeprefix("../"))
        assert response.status_code == 200 and response.content.startswith(b"wOF2")
        assert response.headers["content-type"] == "font/woff2"
    for path in ("ai.svg", "moon.svg", "sun.svg", "plus.svg", "send.svg"):
        response = await client.get(f"/static/icons/markletto/{path}")
        assert response.status_code == 200 and b"<svg" in response.content
        assert response.headers["content-type"] == "image/svg+xml"
    license = await client.get("/static/fonts/noto-sans/OFL.txt")
    assert license.status_code == 200 and "SIL OPEN FONT LICENSE" in license.text
    license = await client.get("/static/icons/markletto/LICENSE-LUCIDE.txt")
    assert license.status_code == 200 and "Lucide" in license.text


@pytest.mark.anyio
async def test_health_reports_database_unavailability(client):
    response = await client.get("/health")
    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("ai", "switcher", "theme"),
    [("false", "true", "light"), ("true", "false", "light"), ("false", "false", "dark")],
)
async def test_editor_appearance_follows_settings(monkeypatch, ai, switcher, theme):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://127.0.0.1:1/unused")
    monkeypatch.setenv("AI_ENABLED", ai)
    monkeypatch.setenv("THEME_SWITCHER_ENABLED", switcher)
    monkeypatch.setenv("DEFAULT_THEME", theme)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test",
    ) as client:
        page = await client.get("/")
        if ai == "false":
            for method in ("GET", "HEAD"):
                for path in ("/static/editor/local-ai-worker.js", "/static/editor/%2e/local-ai-worker.js"):
                    worker = await client.request(method, path)
                    assert worker.status_code == 404
    assert page.status_code == 200
    assert f'data-theme="{theme}"' in page.text
    assert 'id="editor-ai"' in page.text
    ai_button = re.search(r'<button\b[^>]*id="editor-ai"[^>]*>', page.text)[0]
    assert f'data-ai-state="{("idle" if ai == "true" else "disabled")}"' in ai_button
    assert "disabled" in ai_button
    assert ("Generate with AI" in page.text) == (ai == "true")
    assert ("Create local magic" not in page.text)
    assert ("data-worker-url" in page.text) == (ai == "true")
    assert ("Edit with AI" in page.text) == (ai == "true")
    assert ('id="ask-ai"' in page.text) == (ai == "true")
    assert ('id="editor-theme"' in page.text) == (switcher == "true")
    assert ("js/editor-theme.js" in page.text) == (switcher == "true")


def test_settings_reject_unknown_editor_theme(monkeypatch):
    from app.config import Settings

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://127.0.0.1:1/unused")
    monkeypatch.setenv("DEFAULT_THEME", "surprise")
    with pytest.raises(ValidationError, match="default_theme|DEFAULT_THEME"):
        Settings(_env_file=None)


def test_editor_settings_have_documented_defaults(monkeypatch):
    from app.config import Settings

    for key in ("AI_ENABLED", "DEFAULT_THEME", "THEME_SWITCHER_ENABLED",
                "TITLE_MAX_LENGTH", "AUTHOR_NAME_MAX_LENGTH", "MAX_JSON_BODY_BYTES",
                "MAX_IMAGE_UPLOAD_BYTES", "MAX_MEDIA_STORAGE_BYTES", "MEDIA_ORPHAN_MIN_AGE_HOURS"):
        monkeypatch.delenv(key, raising=False)
    settings = Settings(database_url="postgresql+psycopg://127.0.0.1:1/unused", _env_file=None)
    assert (settings.ai_enabled, settings.default_theme, settings.theme_switcher_enabled) == (True, "dark", True)
    assert (settings.title_max_length, settings.author_name_max_length) == (100, 50)
    assert (settings.max_json_body_bytes, settings.max_image_upload_bytes) == (4 * 1024 * 1024, 5 * 1024 * 1024)
    assert (settings.max_media_storage_bytes, settings.media_orphan_min_age_hours) == (512 * 1024 * 1024, 24)


@pytest.mark.anyio
async def test_editor_field_limits_follow_settings(monkeypatch):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://127.0.0.1:1/unused")
    monkeypatch.setenv("TITLE_MAX_LENGTH", "123")
    monkeypatch.setenv("AUTHOR_NAME_MAX_LENGTH", "45")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test",
    ) as client:
        page = await client.get("/")
    assert page.status_code == 200
    title = re.search(r'<textarea id="draft-title"[^>]*>', page.text)[0]
    author = re.search(r'<textarea id="author-name"[^>]*>', page.text)[0]
    assert 'maxlength="123"' in title and 'maxlength="45"' in author


@pytest.mark.anyio
async def test_markdown_preview_supports_required_formatting(client):
    source = (
        "# Heading\n\n#### &#8232;First&#8232;Second\n\nEnd&#8232;\n\n"
        "**bold** and *italic* and ~~strike~~ and \\*literal\\*\n\n> Quote\n\n"
        "1. One\n2. Two\n\n- Bullet\n\n[link](https://example.test/)\n\n"
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```python\nprint('<x>')\n```\n"
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    for html in (
        "<h1>Heading</h1>", "<strong>bold</strong>", "<em>italic</em>",
        "<s>strike</s>", "*literal*", "<h4><br>\nFirst<br>\nSecond</h4>", "<p>End<br>\n</p>",
        "<blockquote>", "<ol>", "<ul>", 'href="https://example.test/"',
        "<table>", "<pre><code", "&lt;x&gt;",
    ):
        assert html in response.text


@pytest.mark.anyio
async def test_markdown_preview_does_not_render_raw_html_or_unsafe_links(client):
    source = (
        "<script>ignored</script>\n\n<b onclick=\"ignored\">text</b>\n\n"
        "[unsafe](javascript:ignored)\n\n![unsafe](data:image/svg+xml;base64,AAAA)"
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]
    assert "<script" not in response.text
    assert "<b " not in response.text
    assert 'href="javascript:' not in response.text
    assert "<img" not in response.text


@pytest.mark.anyio
async def test_preview_renders_external_https_image_without_raw_html(client):
    response = await client.post(
        "/preview", json={"markdown": '![External](https://example.test/a.png)\n\n<img src="/raw.png">'}
    )
    assert response.status_code == 200
    assert 'src="https://example.test/a.png"' in response.text
    assert 'alt="External"' in response.text
    assert '<img src="/raw.png">' not in response.text


@pytest.mark.anyio
async def test_preview_rejects_oversized_markdown(client):
    response = await client.post("/preview", json={"markdown": "a" * 200_001})
    assert response.status_code == 422


@pytest.mark.anyio
async def test_json_body_limit_rejects_oversized_requests_before_parsing(monkeypatch):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://127.0.0.1:1/unused")
    monkeypatch.setenv("MAX_JSON_BODY_BYTES", "1024")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test",
    ) as client:
        body = b'{"markdown":"' + b"private-marker" + b"x" * 2000 + b'"}'
        for headers in (
            {"Content-Type": "application/json"},
            {"Content-Type": "application/vnd.api+json"},
            {"Content-Type": "text/plain"},
            {},
        ):
            response = await client.post("/preview", content=body, headers=headers)
            assert response.status_code == 413, headers
            assert response.headers["cache-control"] == "no-store"
            assert "private-marker" not in response.text
        duplicate = await client.post(
            "/preview", content=body,
            headers=[("Content-Type", "application/json"), ("Content-Type", "text/plain")],
        )
        assert duplicate.status_code == 413

        async def chunks():
            yield b'{"markdown":"private-marker'
            yield b"x" * 2000
            yield b'"}'

        streamed = await client.post("/preview", content=chunks())
        assert streamed.status_code == 413
        assert "private-marker" not in streamed.text


@pytest.mark.anyio
async def test_invalid_unicode_in_preview_returns_422_without_echoing_input(client):
    response = await client.post(
        "/preview",
        content=b'{"markdown":"private-marker\\ud800"}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert "private-marker" not in response.text


@pytest.mark.parametrize(
    "url",
    [
        "sqlite:///test.db",
        "postgresql+asyncpg://localhost/markletto",
        "not-a-url",
        "postgresql+psycopg://localhost/markletto_test?dbname=other",
    ],
)
def test_settings_reject_unsupported_database_urls(monkeypatch, url):
    from app.config import Settings

    monkeypatch.setenv("MARKLETTO_DATABASE_URL", url)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)
