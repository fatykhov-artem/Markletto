import re
from secrets import token_urlsafe

import httpx
import pytest
from asgi_lifespan import LifespanManager

from test_author_requests import COOKIE
from test_media_postgres import png

pytestmark = [pytest.mark.integration, pytest.mark.anyio]

LOCAL_ORIGIN = "http://localhost:8000"
LOCAL_HEADERS = {"Origin": LOCAL_ORIGIN, "X-Markletto-Intent": "author-write"}
PUBLISH_KEY = token_urlsafe(32)


def cookie_header(token):
    return {"Cookie": f"{COOKIE}={token}"}


def token_from(response):
    match = re.search(r"__Host-markletto-author=([A-Za-z0-9_-]{43})", response.headers["set-cookie"])
    assert match, response.headers.get("set-cookie")
    return match.group(1)


async def test_local_http_author_publish_edit_cookie_and_image_flow(
    migrated_database, monkeypatch, tmp_path
):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_PUBLIC_ORIGIN", LOCAL_ORIGIN)
    monkeypatch.setenv("MARKLETTO_LOCAL_HTTP_MODE", "true")
    monkeypatch.setenv("MARKLETTO_MEDIA_DIR", str(tmp_path / "media"))
    app = create_app()
    async with LifespanManager(app) as manager:
        transport = httpx.ASGITransport(app=manager.app)
        async with httpx.AsyncClient(transport=transport, base_url=LOCAL_ORIGIN) as client:
            author = await client.post("/author", headers=LOCAL_HEADERS)
            assert author.status_code == 204
            flags = author.headers["set-cookie"].lower().split("; ")
            assert {"secure", "httponly", "samesite=lax", "path=/", "max-age=31536000"} <= set(flags)
            assert not any(attr.startswith("domain=") for attr in flags)
            token = token_from(author)

            image = await client.post(
                "/media/images",
                headers={**LOCAL_HEADERS, **cookie_header(token), "Content-Type": "image/png"},
                content=png(),
            )
            assert image.status_code == 201
            image_path = image.headers["location"]
            assert "set-cookie" not in image.headers
            assert (await client.get(image_path, headers=cookie_header(token))).status_code == 200
            assert (await client.get(image_path)).status_code == 404

            published = await client.post(
                "/articles",
                headers={
                    **LOCAL_HEADERS,
                    **cookie_header(token),
                    "X-Markletto-Publish-Key": PUBLISH_KEY,
                },
                json={
                    "title": "Local HTTP article",
                    "author_name": "Local Author",
                    "markdown": f"# Local\n\n![Local image]({image_path})",
                },
            )
            assert published.status_code == 201
            assert f"__Host-markletto-author={token}" in published.headers["set-cookie"]
            public_path = published.headers["location"]
            version_one = published.headers["etag"]

            reader = await client.get(public_path)
            assert reader.status_code == 200
            assert f'<link rel="canonical" href="{LOCAL_ORIGIN}{public_path}">' in reader.text
            assert f'property="og:url" content="{LOCAL_ORIGIN}{public_path}"' in reader.text
            assert (await client.get(image_path)).status_code == 200
            owner_page = await client.get(
                public_path, headers={**cookie_header(token)}
            )
            assert owner_page.status_code == 200
            assert 'id="visual-editor"' in owner_page.text and "Local HTTP article" in owner_page.text

            updated = await client.put(
                "/articles" + public_path,
                headers={
                    **LOCAL_HEADERS,
                    **cookie_header(token),
                    "If-Match": version_one,
                },
                json={"title": "Edited over local HTTP"},
            )
            assert updated.status_code == 204
            assert (await client.get(public_path)).text.count("Edited over local HTTP") >= 1
            assert (await client.get(public_path)).status_code == 200

            untrusted_host = await client.put(
                "/articles" + public_path,
                headers={
                    **LOCAL_HEADERS,
                    **cookie_header(token),
                    "Host": "evil.example:8000",
                    "If-Match": updated.headers["etag"],
                },
                json={"title": "Host spoof"},
            )
            assert untrusted_host.status_code == 403

    # A fresh browser confirms an anonymous session before its first write;
    # publishing uses that session and never issues a cookie itself.
    async with LifespanManager(create_app()) as manager:
        transport = httpx.ASGITransport(app=manager.app)
        async with httpx.AsyncClient(transport=transport, base_url=LOCAL_ORIGIN) as fresh:
            author = await fresh.post("/author", headers=LOCAL_HEADERS)
            assert author.status_code == 204
            token = token_from(author)
            response = await fresh.post(
                "/articles",
                headers={**LOCAL_HEADERS, **cookie_header(token),
                         "X-Markletto-Publish-Key": token_urlsafe(32)},
                json={"title": "Anonymous local", "author_name": "Anon", "markdown": "Hello"},
            )
            assert response.status_code == 201
            assert response.headers["location"].startswith("/")
            assert f"__Host-markletto-author={token}" in response.headers["set-cookie"]
