import re
import socket

import httpx
import pytest
from asgi_lifespan import LifespanManager
from pydantic import ValidationError


@pytest.fixture
async def client(monkeypatch, anyio_backend):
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


@pytest.mark.anyio
async def test_home_renders_markletto_without_database(client):
    response = await client.get("/")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "<title>Markletto</title>" in response.text
    assert 'name="content"' in response.text
    assert re.findall(r'<button type="submit"[^>]*>(.*?)</button>', response.text) == ["Publish"]
    assert "Save draft" not in response.text
    assert "My drafts" not in response.text


@pytest.mark.anyio
async def test_home_references_served_static_assets(client):
    page = await client.get("/")
    assets = re.findall(r'(?:href|src)="([^"]+/static/[^"]+)"', page.text)
    assert {url.split("/static/")[1] for url in assets} == {
        "favicon.svg",
        "css/tailwind.css",
        "css/styles.css",
        "js/editor.js",
        "js/drafts.js",
        "js/article.js",
    }
    for url in assets:
        response = await client.get(url)
        assert response.status_code == 200, url
        assert response.content


@pytest.mark.anyio
async def test_health_reports_database_unavailability(client):
    response = await client.get("/health")
    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}


@pytest.mark.anyio
async def test_markdown_preview_supports_required_formatting(client):
    source = (
        "# Heading\n\n**bold** and *italic*\n\n> Quote\n\n"
        "1. One\n2. Two\n\n- Bullet\n\n[link](https://example.test/)\n\n"
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```python\nprint('<x>')\n```\n"
    )
    response = await client.post("/preview", json={"markdown": source})
    assert response.status_code == 200
    for html in (
        "<h1>Heading</h1>", "<strong>bold</strong>", "<em>italic</em>",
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
