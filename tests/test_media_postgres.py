import struct
import zlib
from io import BytesIO

import pytest
from asgi_lifespan import LifespanManager
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser

pytestmark = [
    pytest.mark.integration,
    pytest.mark.anyio,
    pytest.mark.filterwarnings("error::PIL.Image.DecompressionBombWarning"),
]


def png(width=1, height=1):
    def chunk(kind, data):
        return (
            struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
        + chunk(b"IEND", b"")
    )


def upload_headers(content_type="image/png"):
    return {**WRITE_HEADERS, "Content-Type": content_type}


def article(markdown):
    return {"title": "Article with images", "author_name": "Anonymous", "markdown": markdown}


@pytest.fixture
def media_apps(apps, tmp_path, monkeypatch):
    root = tmp_path / "store"
    monkeypatch.setenv("MARKLETTO_MEDIA_DIR", str(root))
    return apps, root


async def test_image_preview_publish_and_revoke_after_article_edit(media_apps):
    create_app, root = media_apps
    async with LifespanManager(create_app()) as manager, browser(manager) as owner, browser(manager) as other:
        await establish_session(owner)
        image = png()
        uploaded = await owner.post("/media/images", headers=upload_headers(), content=image)
        assert uploaded.status_code == 201
        path = uploaded.headers["location"]
        assert path.startswith("/media/images/")
        assert "no-store" in uploaded.headers["cache-control"]
        token = owner.cookies[COOKIE]
        assert len(list(root.iterdir())) == 1
        got = await owner.get(path)
        assert got.status_code == 200 and got.headers["content-type"] == "image/png"
        with Image.open(BytesIO(got.content)) as decoded:
            assert decoded.size == (1, 1) and decoded.getpixel((0, 0)) == (255, 0, 0)
        stored = got.content
        assert got.headers["x-content-type-options"] == "nosniff"
        assert (await other.get(path)).status_code == 404
        assert (await other.head(path)).status_code == 404
        preview = await owner.post("/preview", json={"markdown": f"![Photo]({path})"})
        assert f'src="{path}"' in preview.text and 'alt="Photo"' in preview.text
        assert (await other.post("/author", headers=WRITE_HEADERS)).status_code == 204
        other_article = await other.post("/articles", headers=WRITE_HEADERS, json=article(f"![Not mine]({path})"))
        assert other_article.status_code == 201
        assert (await other.get(path)).status_code == 404

        # A plain link or example in a code block doesn't publish an upload.
        publication = await owner.post(
            "/articles", headers=WRITE_HEADERS,
            json=article(
                f"[Link]({path})\n\n![External](https://external.invalid{path})\n\n"
                f"```md\n![Example]({path})\n```\n"
            ),
        )
        assert publication.status_code == 201
        public = publication.headers["location"]
        api = "/articles" + public
        assert (await other.get(path)).status_code == 404

    async with (
        LifespanManager(create_app()) as manager,
        browser(manager, cookies={COOKIE: token}) as owner,
        browser(manager) as reader,
    ):
        assert (await owner.get(path)).content == stored
        second = await owner.post("/media/images", headers=upload_headers(), content=image)
        assert second.status_code == 201 and "set-cookie" not in second.headers
        new_path = second.headers["location"]
        assert new_path != path and (await reader.get(new_path)).status_code == 404

        changed = f"![First]({ORIGIN}{path}?v=1)\n\n![Second]({new_path}?v=1#photo)"
        updated = await owner.put(
            api, headers={**WRITE_HEADERS, "If-Match": '"1"'}, json={"markdown": changed}
        )
        assert updated.status_code == 204 and updated.headers["etag"] == '"2"'
        page = await reader.get(public)
        assert page.status_code == 200 and f'src="{new_path}?v=1#photo"' in page.text
        assert (await reader.get(path)).content == stored
        assert (await reader.get(new_path)).content == stored
        assert (await reader.get(new_path + "?v=1")).content == stored
        assert (await reader.head(new_path)).status_code == 200
        assert (await owner.put(
            api, headers={**WRITE_HEADERS, "If-Match": updated.headers["etag"]},
            json={"markdown": f"![Only first]({path})"},
        )).status_code == 204
        assert (await reader.get(new_path)).status_code == 404
        assert (await owner.get(new_path)).content == stored


@pytest.mark.parametrize(("mime", "body", "expected"), [
    ("image/svg+xml", b"<svg/>", 415),
    ("image/png", b"not an image", 415),
    ("image/png", png()[:-10], 415),
    ("image/jpeg", png(), 415),
    ("image/png", png(5000, 5000), 413),
    ("image/png", b"x" * (5 * 1024 * 1024 + 1), 413),
])
async def test_bad_image_does_not_create_cookie_or_file(media_apps, mime, body, expected):
    create_app, root = media_apps
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        response = await client.post("/media/images", headers=upload_headers(mime), content=body)
        assert response.status_code == expected
        assert "set-cookie" not in response.headers
        assert not list(root.glob("*"))


async def test_upload_and_storage_limits_follow_settings(media_apps, monkeypatch):
    create_app, root = media_apps
    monkeypatch.setenv("MAX_IMAGE_UPLOAD_BYTES", "10")
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        too_large = await client.post("/media/images", headers=upload_headers(), content=png())
        assert too_large.status_code == 413
        assert "set-cookie" not in too_large.headers
        assert not list(root.glob("*"))

    monkeypatch.setenv("MAX_IMAGE_UPLOAD_BYTES", str(5 * 1024 * 1024))
    monkeypatch.setenv("MAX_MEDIA_STORAGE_BYTES", "1")
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        full = await client.post("/media/images", headers=upload_headers(), content=png())
        assert full.status_code == 413
        assert "set-cookie" not in full.headers
        assert not list(root.glob("*"))


async def test_upload_enforces_csrf_and_stream_limit(media_apps):
    create_app, root = media_apps
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        denied = await client.post("/media/images", headers={"Content-Type": "image/png"}, content=png())
        assert denied.status_code == 403

        async def chunks():
            for _ in range(6):
                yield b"x" * (1024 * 1024)

        oversized = await client.post("/media/images", headers=upload_headers(), content=chunks())
        assert oversized.status_code == 413
        assert not list(root.glob("*"))


@pytest.mark.parametrize(("format_name", "mime"), [("JPEG", "image/jpeg"), ("WEBP", "image/webp")])
async def test_other_raster_formats_are_served_as_valid_png(media_apps, format_name, mime):
    create_app, _ = media_apps
    data = BytesIO()
    Image.new("RGB", (4, 3), "red").save(data, format=format_name)
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        uploaded = await client.post("/media/images", headers=upload_headers(mime), content=data.getvalue())
        assert uploaded.status_code == 201
        image = await client.get(uploaded.headers["location"])
        assert image.headers["content-type"] == "image/png"
        with Image.open(BytesIO(image.content)) as decoded:
            assert decoded.size == (4, 3) and decoded.format == "PNG"
            decoded.load()


async def test_png_is_reencoded_without_metadata_or_trailing_bytes(media_apps):
    create_app, _ = media_apps
    data = BytesIO()
    metadata = PngInfo()
    metadata.add_text("Comment", "metadata marker")
    Image.new("RGBA", (1, 1), (12, 34, 56, 78)).save(data, format="PNG", pnginfo=metadata)
    async with LifespanManager(create_app()) as manager, browser(manager) as client:
        await establish_session(client)
        uploaded = await client.post(
            "/media/images", headers=upload_headers(), content=data.getvalue() + b"trailing marker"
        )
        assert uploaded.status_code == 201
        image = await client.get(uploaded.headers["location"])
        assert b"metadata marker" not in image.content and b"trailing marker" not in image.content
        with Image.open(BytesIO(image.content)) as decoded:
            assert decoded.getpixel((0, 0)) == (12, 34, 56, 78)
