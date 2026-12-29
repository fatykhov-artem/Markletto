import json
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
    assert "node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS frontend" in dockerfile
    assert "RUN npm ci" in dockerfile
    assert "npm run build:editor" in dockerfile and "npm run build:css" in dockerfile
    assert "COPY --from=frontend /app/app/static/editor ./app/static/editor" in dockerfile
    assert "COPY --from=frontend /app/app/editor_runtime ./app/editor_runtime" in dockerfile
    assert "COPY --from=frontend /app/app/static/css/tailwind.css ./app/static/css/tailwind.css" in dockerfile
    runtime = dockerfile.split("AS runtime", 1)[1]
    assert "node" not in runtime.lower().replace(
        "python:3.12.16-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2", ""
    )
    assert "USER 10001:10001" in runtime
    assert "HEALTHCHECK" in runtime and "app.healthcheck" in runtime
    assert "COPY LICENSE VERSION alembic.ini ./" in runtime
    assert "ENTRYPOINT" in runtime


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
    publish = re.search(r'<button type="submit" id="publish-button"[^>]*>([\s\S]*?)</button>', article_form)
    assert publish and '<span id="publish-label">Publish</span>' in publish[1]
    assert 'href="#i-publish"' in publish[1] and " disabled" in publish[0]
    assert "Save draft" not in response.text
    assert "My drafts" not in response.text
    assert '<body class="mk-ui min-h-screen markletto-editor" data-theme="dark">' in response.text
    for placeholder in ("Title", "Your name"):
        assert f'placeholder="{placeholder}"' in response.text
    assert 'id="editor-ai"' in response.text and '<use href="#i-sparkles"/>' in response.text
    assert "ai-button.svg" not in response.text
    assert 'id="editor-theme"' in response.text and 'aria-pressed="false"' in response.text
    nav = re.search(r'<nav class="bottom-navigation" id="bottom-navigation"[\s\S]*?</nav>', response.text)[0]
    assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', nav) == [
        "publish-button", "editor-ai", "editor-theme",
    ]
    assert nav.index('id="publish-button"') < nav.index('class="nav-divider"')
    assert nav.index('class="nav-divider"') < nav.index('id="editor-ai"')
    assert nav.index('id="editor-ai"') < nav.index('id="editor-theme"')
    assert "editor-top-controls" not in response.text
    for symbol in ("i-publish", "i-save", "i-moon", "i-sun"):
        assert f'<symbol id="{symbol}"' in response.text


@pytest.mark.anyio
async def test_editor_code_editor_gets_a_style_nonce_without_weakening_scripts(client):
    page = await client.get("/")
    nonce = re.search(r'id="visual-editor" data-csp-nonce="([^"]+)"', page.text)[1]
    policy = page.headers["content-security-policy"]
    assert f"style-src 'self' 'nonce-{nonce}'" in policy
    assert "style-src-attr 'unsafe-inline'" in policy
    assert "script-src 'self';" in policy and "'unsafe-eval'" not in policy
    assert "'unsafe-inline'" not in policy.split("style-src-attr")[0]
    assert 'id="code-settings"' in page.text
    assert 'id="table-settings"' in page.text
    assert re.search(r'<script type="application/json" id="editor-code-settings">\[\]</script>', page.text)
    assert re.search(r'<script type="application/json" id="editor-table-settings">\[\]</script>', page.text)


@pytest.mark.anyio
async def test_editor_keeps_only_the_three_primary_controls(client):
    page = await client.get("/")
    controls = re.search(r'<nav class="bottom-navigation"[\s\S]*?</nav>', page.text)[0]
    assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
        "publish-button", "editor-ai", "editor-theme",
    ]
    assert "editor-top-controls" not in page.text and "control-row" not in page.text
    without_link_popover = re.sub(r'<section class="link-popover"[\s\S]*?</section>', "", page.text)
    assert "Copy link" not in without_link_popover
    for obsolete in (
        "Article tools", "Preview", "New article",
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
    assert re.search(r'<button\b[^>]*id="install"[^>]*disabled>Install</button>', page.text)
    assert re.search(r'<button\b[^>]*id="cancel-change"[^>]*hidden>Cancel</button>', page.text)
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
    slot = re.search(r'<template data-image-slot-template>[\s\S]*?</template>', page.text)[0]
    for part in (
        'data-action="upload"', 'data-pick-image', 'Add an image',
        'Drag and drop or click to upload', 'Tap to choose an image', 'Upload image',
    ):
        assert part in slot
    for template in (
        "data-image-upload-template", "data-image-error-template", "data-image-block-template",
    ):
        assert template in page.text
    for part in (
        'placeholder="Write a caption..."', 'aria-label="Replace image"', 'aria-label="Image actions"',
        'Delete image', "Couldn't upload image", "Try again",
    ):
        assert part in page.text
    assert 'role="toolbar" aria-label="Text formatting" hidden' in page.text
    assert re.findall(r'data-mark="([^"]+)"', page.text) == ["strong", "em", "strike", "underline", "link"]
    assert re.findall(r'data-block-style="([^"]+)"', page.text) == ["paragraph", "h1", "h2", "h3", "h4"]
    toolbar = re.search(r'<div class="floating-toolbar"[\s\S]*?<section class="link-popover"', page.text)[0]
    assert 'id="editor-block-type-menu"' not in toolbar
    type_menu = page.text[page.text.index('id="editor-block-type-menu"'):page.text.index('id="editor-more-menu"')]
    assert re.findall(r'data-label="([^"]+)"', type_menu) == [
        "Paragraph", "Heading 1", "Heading 2", "Heading 3", "Heading 4",
    ]
    assert toolbar.index('class="type-picker"') < toolbar.index('data-mark="strong"')
    assert toolbar.index('data-mark="link"') < toolbar.index('data-ai-edit')
    assert toolbar.count('class="format-divider"') == 2
    assert "Inline code" not in toolbar
    gate = re.search(r'<button\b[^>]*data-ai-edit[^>]*>', page.text)[0]
    assert all(attribute in gate for attribute in ('aria-label="Edit with AI"', 'aria-controls="ask-ai"', "disabled"))
    assert "format-ai" in gate and 'href="#i-sparkles"' in page.text
    assert re.search(r'<section id="ask-ai" class="ask-ai"[^>]*role="dialog"[^>]*aria-label="AI writing assistant"[^>]*hidden', page.text)
    assert 'id="ai-backdrop"' in page.text and "data-prompt-backdrop" in page.text
    for part in ("Ask AI", 'id="model-name"', 'id="change-model"', 'id="clear"', 'id="close"',
                 'id="context"', 'id="history"', 'id="prompt"', 'id="send"'):
        assert part in page.text


@pytest.mark.anyio
async def test_editor_block_menu_matches_handoff_and_keeps_ai_inactive(client):
    page = await client.get("/")
    assert re.findall(r'data-block-kind="([^"]+)"', page.text) == [
        "text", "heading-1", "heading-2", "heading-3", "heading-4",
        "bullet-list", "numbered-list", "quote", "image", "code", "table", "divider",
    ]
    assert 'aria-haspopup="dialog" aria-controls="editor-add-menu" aria-expanded="false"' in page.text
    picker = page.text[page.text.index('<section class="block-picker"'):page.text.index('<div class="block-drop-indicator"')]
    assert re.search(r'id="editor-add-menu" role="dialog" aria-modal="false" aria-label="Add a block" hidden', picker)
    assert 'placeholder="Filter blocks..."' in picker and 'aria-label="Filter blocks"' in picker
    assert picker.count('class="block-group"') == 3
    assert picker.index('aria-label="Text"') < picker.index('aria-label="Lists &amp; quotes"') < picker.index('aria-label="Media &amp; blocks"')
    assert ">Text</h2>" in picker and ">Lists &amp; quotes</h2>" in picker and ">Media &amp; blocks</h2>" in picker
    assert picker.index('id="editor-block-results"') < picker.index('class="block-picker-footer"')
    assert 'No matching blocks' in picker and 'Filter blocks...' in picker
    assert 'class="block-shortcut">#</span>' in picker
    assert 'class="block-shortcut">####</span>' in picker
    assert 'class="block-shortcut">1.</span>' in picker
    assert 'class="block-shortcut">&gt;</span>' in picker
    assert picker.count('class="block-shortcut"') == 7
    assert "Close menu" not in picker and "Generate with AI" not in picker
    assert re.search(
        r'<button class="block-ai-action"[^>]*data-local-ai-gate[^>]*data-ai-generate[^>]*disabled[^>]*>'
        r'[\s\S]*?href="#i-sparkles"[\s\S]*?<span>Ask AI</span>',
        picker,
    )


@pytest.mark.anyio
async def test_editor_exposes_mobile_controls_and_modals_without_duplicate_ids(client):
    page = await client.get("/")
    assert 'viewport-fit=cover' in page.text
    assert 'data-mobile-add-block' in page.text
    assert 'data-delete-block' in page.text and 'aria-label="Delete block"' in page.text
    assert 'data-link-form' in page.text and 'data-link-input' in page.text
    assert 'placeholder="Paste a link..."' in page.text
    assert 'data-cancel-link' in page.text and 'data-copy-link' in page.text and 'data-edit-link' in page.text
    assert 'data-open-link' in page.text and 'data-unlink-link' in page.text
    assert 'data-add-menu-backdrop' in page.text and 'data-prompt-backdrop' in page.text
    controls = re.search(r'<nav class="bottom-navigation"[\s\S]*?</nav>', page.text)[0]
    assert re.findall(r'<button\b[^>]*\bid="([^"]+)"', controls) == [
        "publish-button", "editor-ai", "editor-theme",
    ]
    mobile_add = re.search(r'<button\b[^>]*data-mobile-add-block[^>]*>', page.text)[0]
    assert all(attribute in mobile_add for attribute in (
        'aria-label="Add block"', 'aria-haspopup="dialog"',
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
        "apple-touch-icon.png",
        "favicon-96x96.png",
        "favicon.ico",
        "favicon.svg",
        "site.webmanifest",
        "css/tailwind.css",
        "css/design-system.css",
        "css/table-ui.css",
        "editor/visual-editor.css",
        "editor/visual-editor.js",
        "icons/markletto/ai.svg",
        "icons/markletto/close.svg",
        "icons/markletto/drag-handle.svg",
        "icons/markletto/plus.svg",
        "icons/markletto/arrow-up.svg",
        "js/editor-theme.js",
        "js/drafts.js",
    }
    for url in assets:
        response = await client.get(url)
        assert response.status_code == 200, url
        assert response.content
        assert response.headers["cache-control"] == "no-cache"


@pytest.mark.anyio
async def test_favicon_set_and_web_manifest_are_linked_and_served(client):
    static = Path(__file__).resolve().parents[1] / "app" / "static"
    page = (await client.get("/")).text
    assert page.count('rel="icon"') == 3
    assert re.search(
        r'<link rel="icon" href="[^"]+/static/favicon\.svg\?v=[0-9a-f]+" type="image/svg\+xml">',
        page,
    )
    assert re.search(
        r'<link rel="icon" href="[^"]+/static/favicon-96x96\.png\?v=[0-9a-f]+" type="image/png" sizes="96x96">',
        page,
    )
    assert re.search(
        r'<link rel="icon" href="[^"]+/static/favicon\.ico\?v=[0-9a-f]+" sizes="any">',
        page,
    )
    assert re.search(
        r'<link rel="apple-touch-icon" href="[^"]+/static/apple-touch-icon\.png\?v=[0-9a-f]+" sizes="180x180">',
        page,
    )
    assert re.search(
        r'<link rel="manifest" href="[^"]+/static/site\.webmanifest\?v=[0-9a-f]+">',
        page,
    )

    expected_types = {
        "favicon.svg": "image/svg+xml",
        "favicon-96x96.png": "image/png",
        "apple-touch-icon.png": "image/png",
        "web-app-manifest-192x192.png": "image/png",
        "web-app-manifest-512x512.png": "image/png",
    }
    for name, content_type in expected_types.items():
        response = await client.get(f"/static/{name}")
        assert response.status_code == 200
        assert response.content == (static / name).read_bytes()
        assert response.headers["content-type"].startswith(content_type)
        assert response.headers["cache-control"] == "no-cache"

    ico = (static / "favicon.ico").read_bytes()
    static_ico = await client.get("/static/favicon.ico")
    assert static_ico.status_code == 200 and static_ico.content == ico
    assert static_ico.headers["content-type"] in {"image/x-icon", "image/vnd.microsoft.icon"}
    root_ico = await client.get("/favicon.ico")
    assert root_ico.status_code == 200 and root_ico.content == ico
    assert root_ico.headers["content-type"].startswith("image/")
    assert root_ico.headers["cache-control"] == "no-cache"

    manifest_response = await client.get("/static/site.webmanifest")
    assert manifest_response.status_code == 200
    assert manifest_response.headers["content-type"].startswith("application/manifest+json")
    assert manifest_response.headers["cache-control"] == "no-cache"
    manifest = json.loads(manifest_response.text)
    assert manifest["name"] == "Markletto" and manifest["short_name"] == "Markletto"
    assert manifest["start_url"] == "/" and manifest["scope"] == "/"
    assert manifest["display"] == "standalone"
    assert manifest["theme_color"] == "#191919" and manifest["background_color"] == "#191919"
    assert "localhost" not in manifest_response.text
    assert "http://" not in manifest_response.text and "https://" not in manifest_response.text
    assert manifest["icons"] == [
        {
            "src": "/static/web-app-manifest-192x192.png",
            "sizes": "192x192",
            "type": "image/png",
            "purpose": "maskable",
        },
        {
            "src": "/static/web-app-manifest-512x512.png",
            "sizes": "512x512",
            "type": "image/png",
            "purpose": "maskable",
        },
    ]
    for icon in manifest["icons"]:
        response = await client.get(icon["src"])
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("image/png")
        assert response.content == (static / Path(icon["src"]).name).read_bytes()


@pytest.mark.anyio
async def test_design_system_serves_local_fonts_icons_and_licenses(client):
    css = await client.get("/static/css/design-system.css")
    assert css.status_code == 200 and "text/css" in css.headers["content-type"]
    assert css.headers["cache-control"] == "no-cache"
    assert ".mk-ui" in css.text and '[data-theme="light"]' in css.text
    assert "color-scheme: dark" in css.text
    assert "fonts.googleapis" not in css.text and "@import" not in css.text
    assert ".mk-ui .ask-ai" in css.text and "--ai-panel-w: 548px" in css.text and "position: fixed" in css.text
    assert ".mk-ui .ask-ai .model-chip" in css.text and "background: var(--ai-blue)" in css.text
    assert '@media (max-width: 768px)' in css.text
    assert 'data-chat="true"' in css.text and 'data-has-history="true"' in css.text
    assert 'data-resized="true"' in css.text and 'data-state="generating"' in css.text
    assert "--dock-height: 56px" in css.text and "--dock-gap: 12px" in css.text
    assert ".markletto-editor .bottom-navigation" in css.text and "width: max-content" in css.text
    assert "var(--dock-clearance)" in css.text and "--dock-bottom: max(24px" in css.text
    assert "ai-button.svg" not in css.text and "ai-toggle::before" not in css.text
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
    for path in ("ai.svg", "plus.svg", "arrow-up.svg", "stop.svg", "close.svg", "drag-handle.svg", "copy.svg", "chevron-down.svg"):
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
    assert ('class="block-picker-footer"' in page.text) == (ai == "true")
    assert ("Generate with AI" not in page.text)
    assert ("Create local magic" not in page.text)
    assert ("data-worker-url" in page.text) == (ai == "true")
    assert ("Edit with AI" in page.text) == (ai == "true")
    assert ('id="ask-ai"' in page.text) == (ai == "true")
    assert ('id="editor-theme"' in page.text) == (switcher == "true")
    assert ("js/editor-theme.js" in page.text) == (switcher == "true")
    if switcher == "true":
        assert f'href="{"#i-sun" if theme == "light" else "#i-moon"}"' in page.text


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
    assert (settings.max_media_storage_bytes, settings.media_orphan_min_age_hours) == (512 * 1024 * 1024, 5)
    assert (settings.allow_external_images, settings.allow_indexing, settings.api_docs_enabled) == (True, True, False)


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
        "**bold** and *italic* and ~~strike~~ and <u>underline</u> and \\*literal\\*\n\n> Quote\n\n"
        "1. One\n2. Two\n\n- Bullet\n\n[link](https://example.test/)\n\n"
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```python\nprint('<x>')\n```\n"
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    for html in (
        "<h1>Heading</h1>", "<strong>bold</strong>", "<em>italic</em>",
        "<s>strike</s>", "<u>underline</u>", "*literal*", "<h4><br>\nFirst<br>\nSecond</h4>",
        "<p>End<br>\n</p>",
        "<blockquote>", "<ol>", "<ul>", 'href="https://example.test/"',
        "<table>", "<pre><code", "&lt;x&gt;",
    ):
        assert html in response.text


@pytest.mark.anyio
async def test_markdown_preview_renders_blank_lines_as_spacers(client):
    marker = "\u200b"
    source = f"First\n\n{marker}\n\n{marker}\n\nSecond"
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    assert response.text.count('<div class="empty-line"></div>') == 2
    assert marker not in response.text
    assert response.text.index("<p>First</p>") < response.text.index("empty-line") < response.text.index("<p>Second</p>")


@pytest.mark.anyio
async def test_markdown_preview_renders_multi_block_overlapping_formatting(client):
    source = (
        "**First paragraph.**\n\n"
        "* **Bullet one**\n* **Bullet two**\n\n"
        "1. _first **item**_\n\n"
        "> _two **words**_ **rest**\n"
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    for html in (
        "<p><strong>First paragraph.</strong></p>",
        "<li><strong>Bullet one</strong></li>",
        "<li><strong>Bullet two</strong></li>",
        "<li><em>first <strong>item</strong></em></li>",
        "<blockquote>",
        "<em>two <strong>words</strong></em> <strong>rest</strong>",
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
async def test_preview_supports_sanitized_underline_without_enabling_raw_html(client):
    source = (
        '<u>under</u> and <u>**bold**</u> and `<u>code</u>`\n\n'
        '<u onclick="x">bad</u>\n\n<U>upper</u>'
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    assert "<u>under</u>" in response.text
    assert "<u><strong>bold</strong></u>" in response.text
    assert "<code>&lt;u&gt;code&lt;/u&gt;</code>" in response.text
    assert '<u onclick' not in response.text
    assert "&lt;u onclick=" in response.text
    assert "<u>upper</u>" not in response.text
    assert "&lt;U&gt;upper&lt;/u&gt;" in response.text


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
