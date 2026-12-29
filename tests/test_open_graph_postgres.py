from html.parser import HTMLParser
from io import BytesIO
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import pytest
from asgi_lifespan import LifespanManager
from PIL import Image

from test_author_requests import ORIGIN, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser
from test_media_postgres import article, media_apps, png, upload_headers

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


class Head(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.og = {}
        self.description = None
        self.canonical = None
        self.title = ""
        self.in_title = False
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "title":
            self.in_title = True
        if tag == "meta":
            prop = fields.get("property", "")
            if prop.startswith("og:"):
                assert prop not in self.og
                self.og[prop] = fields["content"]
            if fields.get("name") == "description":
                self.description = fields["content"]
        if tag == "link" and fields.get("rel") == "canonical":
            self.canonical = fields["href"]

    def handle_data(self, data):
        if self.in_title:
            self.title += data

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False


def api_path(public_path):
    return "/articles" + public_path


async def upload(client, body=None):
    response = await client.post("/media/images", headers=upload_headers(), content=body or png())
    assert response.status_code == 201
    return response.headers["location"]


async def publish(client, data):
    response = await client.post("/articles", headers=WRITE_HEADERS, json=data)
    assert response.status_code == 201
    return response.headers["location"]


async def test_open_graph_uses_published_content_and_configured_origin(media_apps):
    create_app, _ = media_apps
    async with (
        LifespanManager(create_app()) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        title = 'A "title" & <example>'
        path = await publish(owner, {
            **article("# A heading\n\n**Bold** and [read the docs](https://example.test/)."),
            "title": title,
        })
        response = await reader.get(path, headers={"Host": "alias.invalid"})
        assert response.status_code == 200 and not reader.cookies
        assert 'og:title" content="A &#34;title&#34; &amp; &lt;example&gt;"' in response.text
        head = Head(response.text)
        url = ORIGIN + path
        assert head.og == {
            "og:title": title,
            "og:description": "A heading Bold and read the docs.",
            "og:url": url,
            "og:type": "article",
            "og:site_name": "Markletto",
        }
        assert head.description == head.og["og:description"]
        assert head.title == f"{title} | Markletto" and head.canonical == url
        assert Head((await owner.get(path)).text).og == head.og
        assert not Head((await owner.get("/")).text).og

        pending = await upload(owner)
        preview = await owner.post("/preview", json={"markdown": f"**new draft text**\n\n![Draft]({pending})"})
        assert not Head(preview.text).og
        assert Head((await reader.get(path)).text).og == head.og
        assert (await reader.get(pending)).status_code == 404
        assert (await owner.get(pending)).headers["cross-origin-resource-policy"] == "same-origin"

        response = await owner.put(
            api_path(path), headers={**WRITE_HEADERS, "If-Match": '"1"'},
            json={"title": "Revised", "markdown": f"New **published** text.\n\n![Image]({pending})"},
        )
        assert response.status_code == 204 and response.headers["etag"] == '"2"'
        updated = Head((await reader.get(path)).text)
        assert updated.og["og:title"] == "Revised"
        assert updated.og["og:description"] == "New published text."
        assert updated.og["og:image"] == ORIGIN + pending
        assert updated.og["og:image:type"] == "image/png"
        assert updated.og["og:image:width"] == "1"
        assert updated.og["og:image:height"] == "1"
        assert updated.og["og:image:alt"] == "Image"
        assert updated.canonical == url
        public_image = await reader.get(pending)
        assert public_image.status_code == 200
        assert public_image.headers["content-type"] == "image/png"
        assert public_image.headers["cross-origin-resource-policy"] == "cross-origin"


async def test_open_graph_skips_nonpublic_and_missing_images_and_preserves_order(media_apps):
    create_app, root = media_apps
    async with (
        LifespanManager(create_app()) as manager,
        browser(manager) as owner,
        browser(manager) as other,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        await establish_session(other)
        private = await upload(other)
        missing = await upload(owner)
        first = await upload(owner)
        last = await upload(owner)
        nonexistent = f"/media/images/{uuid4()}"
        path = await publish(owner, article(
            f"![Private]({private})\n\n![External](https://example.test/external.png)\n\n"
            f"![Unknown]({nonexistent})\n\n![Missing]({missing})\n\n"
            f"![First]({ORIGIN}{first}?v=2#photo)\n\n![Last]({last})"
        ))
        (root / f"{missing.rsplit('/', 1)[-1]}.png").unlink()
        head = Head((await reader.get(path)).text)
        assert head.og["og:image"] == ORIGIN + first
        assert (await reader.get(first)).status_code == 200
        assert (await reader.get(private)).status_code == 404
        assert (await reader.get(missing)).status_code == 404
        assert (await owner.put(api_path(path), headers={**WRITE_HEADERS, "If-Match": '"1"'}, json={
            "markdown": f"![Private]({private})\n\n![External](https://example.test/external.png)"
        })).status_code == 204
        no_image = Head((await reader.get(path)).text).og
        assert "og:image" not in no_image
        assert not any(key.startswith("og:image:") for key in no_image)

        await publish(other, article(f"![Now public]({private})"))
        assert Head((await reader.get(path)).text).og["og:image"] == ORIGIN + private

        # A borrowed, public upload still comes first for an equivalent origin.
        origin = urlsplit(ORIGIN)
        uppercase_host = f"{origin.scheme}://{origin.netloc.upper()}"
        reordered = await publish(owner, article(f"![Public]({uppercase_host}{private})\n\n![Other]({last})"))
        assert (await reader.get(private)).status_code == 200
        assert Head((await reader.get(reordered)).text).og["og:image"] == ORIGIN + private


def sized_png(width, height):
    data = BytesIO()
    Image.new("RGB", (width, height), "blue").save(data, format="PNG")
    return data.getvalue()


async def test_open_graph_reports_first_image_metadata_and_alt(media_apps):
    create_app, _ = media_apps
    async with (
        LifespanManager(create_app()) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        first = await upload(owner, sized_png(320, 240))
        second = await upload(owner, sized_png(640, 480))
        path = await publish(owner, article(
            f"![First photo]({first} \"Caption\")\n\n![Second]({second})"
        ))
        public_id = UUID(path.rsplit("/", 1)[-1])
        assert path == f"/{public_id}"
        url = ORIGIN + path
        head = Head((await reader.get(path)).text)
        assert head.canonical == url and head.og["og:url"] == url
        assert head.og["og:image"] == ORIGIN + first
        assert head.og["og:image:type"] == "image/png"
        assert head.og["og:image:width"] == "320"
        assert head.og["og:image:height"] == "240"
        assert head.og["og:image:alt"] == "First photo"

        assert (await owner.put(api_path(path), headers={**WRITE_HEADERS, "If-Match": '"1"'}, json={
            "markdown": f"![]({first} \"Caption only\")"
        })).status_code == 204
        captioned = Head((await reader.get(path)).text)
        assert captioned.og["og:image:alt"] == "Caption only"

        assert (await owner.put(api_path(path), headers={**WRITE_HEADERS, "If-Match": '"2"'}, json={
            "markdown": f"![]({first})"
        })).status_code == 204
        undescribed = Head((await reader.get(path)).text)
        assert undescribed.og["og:image"] == ORIGIN + first
        assert "og:image:alt" not in undescribed.og


async def test_legacy_article_url_redirects_and_short_url_has_no_route_conflicts(media_apps):
    create_app, _ = media_apps
    async with (
        LifespanManager(create_app()) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        image = await upload(owner, sized_png(12, 10))
        path = await publish(owner, article(f"![Photo]({image})"))
        public_id = UUID(path.rsplit("/", 1)[-1])
        assert path == f"/{public_id}" and "/articles/" not in path
        legacy = f"/articles/{public_id}"

        for client in (owner, reader):
            redirect = await client.get(legacy)
            assert redirect.status_code in (301, 308)
            assert redirect.headers["location"] == path
            themed = await client.get(legacy + "?theme=light")
            assert themed.status_code in (301, 308)
            assert themed.headers["location"] == path + "?theme=light"

        assert (await owner.get(path)).status_code == 200
        page = await reader.get(path)
        assert page.status_code == 200
        head = Head(page.text)
        assert head.canonical == ORIGIN + path and head.og["og:url"] == ORIGIN + path
        assert Head((await owner.get(path)).text).og["og:url"] == ORIGIN + path
        assert (await reader.get(f"/articles/{uuid4()}")).status_code == 404
        assert (await reader.get(urlsplit(f"{ORIGIN}{image}").path)).status_code == 200
        assert (await reader.get("/health")).status_code == 200
        assert (await reader.get("/favicon.ico")).status_code == 200
        assert (await reader.get("/static/favicon.ico")).status_code == 200
        assert '/static/favicon.svg?v=' in page.text
        assert '/static/favicon-96x96.png?v=' in page.text
        assert '/static/favicon.ico?v=' in page.text
        assert '/static/apple-touch-icon.png?v=' in page.text
        assert '/static/site.webmanifest?v=' in page.text
        assert (await reader.get("/not-a-publication")).status_code == 404
        assert (await reader.get("/articles")).status_code in (404, 405)
