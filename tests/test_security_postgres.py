import asyncio
import json
import logging
import os
import re
import threading
import time
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from app.media_cleanup import cleanup_unused_images
from app.operator import takedown_article
from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser
from test_media_postgres import article, media_apps, png, upload_headers

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


def _session_row(app, client):
    digest = sha256(client.cookies[COOKIE].encode("ascii")).digest()
    with app.state.engine.connect() as conn:
        return conn.execute(
            text("SELECT id, author_id, expires_at FROM browser_sessions WHERE token_hash = :d"),
            {"d": digest},
        ).one()


async def _publish(client, data):
    response = await client.post("/articles", headers=WRITE_HEADERS, json=data)
    assert response.status_code == 201, response.text
    return response.headers["location"], response.headers["etag"]


async def test_independent_article_permissions_expiry_revocation_and_anniversary(apps):
    app = apps()
    data = {"title": "Shared author", "author_name": "Writer", "markdown": "# Body"}
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as other,
        browser(manager) as cloned,
    ):
        await establish_session(owner)
        await establish_session(other)
        path_a, etag_a = await _publish(owner, {**data, "title": "Article A"})
        path_b, etag_b = await _publish(owner, {**data, "title": "Article B"})
        path_c, _ = await _publish(other, {**data, "title": "Article C"})
        session = _session_row(app, owner)
        with app.state.engine.connect() as conn:
            perms = {
                row.article_id: row
                for row in conn.execute(
                    text(
                        "SELECT article_id, session_id, expires_at, revoked_at FROM article_permissions "
                        "WHERE session_id = :s"
                    ),
                    {"s": session.id},
                )
            }
        assert len(perms) == 2
        with app.state.engine.connect() as conn:
            id_a = conn.scalar(
                text("SELECT id FROM articles WHERE public_id = :p"),
                {"p": UUID(path_a.rsplit("/", 1)[-1])},
            )
            id_b = conn.scalar(
                text("SELECT id FROM articles WHERE public_id = :p"),
                {"p": UUID(path_b.rsplit("/", 1)[-1])},
            )
        assert id_a in perms and id_b in perms
        # perms keys are strings of internal article ids.

        # Owner edits A and B; other session cannot read/edit them or clone C.
        assert 'id="draft-title"' in (await owner.get(path_a)).text
        assert 'id="draft-title"' in (await owner.get(path_b)).text
        assert 'id="draft-title"' not in (await other.get(path_a)).text
        assert 'id="draft-title"' not in (await other.get(path_b)).text
        assert (await other.put(
            "/articles" + path_a, headers={**WRITE_HEADERS, "If-Match": etag_a},
            json={"title": "Hijack"},
        )).status_code == 404
        assert 'id="draft-title"' not in (await owner.get(path_c)).text
        assert (await owner.put(
            "/articles" + path_c, headers={**WRITE_HEADERS, "If-Match": '"1"'},
            json={"title": "Hijack"},
        )).status_code == 404

        # Copying the whole session opens all of its active permissions (accepted boundary).
        cloned.cookies.set(COOKIE, owner.cookies[COOKIE])
        assert 'id="draft-title"' in (await cloned.get(path_a)).text
        assert 'id="draft-title"' in (await cloned.get(path_b)).text

        # Revoke A: A loses editing, B stays active; activity on B never extends A.
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE article_permissions SET revoked_at = now() WHERE article_id = :a"),
                {"a": id_a},
            )
            a_before = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :a"), {"a": id_a}
            )
            b_before = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :b"), {"b": id_b}
            )
            conn.execute(
                text(
                    "UPDATE article_permissions SET expires_at = now() + interval '100 days' WHERE article_id = :b"
                ),
                {"b": id_b},
            )
            b_before = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :b"), {"b": id_b}
            )
        assert 'id="draft-title"' not in (await owner.get(path_a)).text
        assert (await owner.put(
            "/articles" + path_a, headers={**WRITE_HEADERS, "If-Match": etag_a},
            json={"title": "No access"},
        )).status_code == 404
        assert (await owner.put(
            "/articles" + path_b, headers={**WRITE_HEADERS, "If-Match": etag_b},
            json={"title": "Still editable"},
        )).status_code == 204
        with app.state.engine.connect() as conn:
            a_after = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :a"), {"a": id_a}
            )
            b_after = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :b"), {"b": id_b}
            )
        assert a_after == a_before
        assert b_after > b_before

        # Before the anniversary of B's permission it works and gets extended;
        # after the anniversary it is denied while A remains revoked.
        with app.state.engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE article_permissions SET expires_at = now() + interval '1 day' WHERE article_id = :b"
                ),
                {"b": id_b},
            )
            conn.execute(
                text(
                    "UPDATE browser_sessions SET expires_at = now() + interval '2 days' WHERE id = :s"
                ),
                {"s": session.id},
            )
        assert 'id="draft-title"' in (await owner.get(path_b)).text
        with app.state.engine.connect() as conn:
            extended = conn.scalar(
                text("SELECT expires_at FROM article_permissions WHERE article_id = :b"), {"b": id_b}
            )
        assert extended > datetime.now(UTC) + timedelta(days=300)
        with app.state.engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE article_permissions SET expires_at = now() - interval '1 second' WHERE article_id = :b"
                ),
                {"b": id_b},
            )
            conn.execute(
                text(
                    "UPDATE browser_sessions SET expires_at = now() + interval '1 day' WHERE id = :s"
                ),
                {"s": session.id},
            )
        assert 'id="draft-title"' not in (await owner.get(path_b)).text
        assert (await owner.put(
            "/articles" + path_b, headers={**WRITE_HEADERS, "If-Match": '"2"'},
            json={"title": "Expired"},
        )).status_code == 404
        assert 'id="draft-title"' not in (await owner.get(path_a)).text


async def test_public_article_cache_single_render_themes_conditional_and_invalidation(apps, monkeypatch):
    import app.drafts as drafts

    original_render = drafts.render_markdown
    calls = []
    lock = threading.Lock()
    delay = [0.0]

    def counting_render(*args, **kwargs):
        with lock:
            calls.append(args[0] if args else kwargs.get("source", ""))
        if delay[0]:
            time.sleep(delay[0])
        return original_render(*args, **kwargs)

    monkeypatch.setattr(drafts, "render_markdown", counting_render)
    app = apps()
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
        browser(manager) as reader2,
    ):
        await establish_session(owner)
        path, etag = await _publish(owner, {
            "title": "Cached article", "author_name": "Author",
            "markdown": "# Cached heading\n\nBody text.",
        })
        assert len(calls) == 0
        guest = await reader.get(path)
        assert guest.status_code == 200 and guest.headers["cache-control"] == "private, no-cache"
        assert guest.headers["vary"] == "Cookie"
        assert guest.headers["etag"].startswith('"v1-')
        assert "<h1>Cached heading</h1>" in guest.text
        assert len(calls) == 1
        assert (await reader2.get(path)).status_code == 200 and len(calls) == 1

        editor = await owner.get(path)
        assert editor.status_code == 200 and 'id="draft-title"' in editor.text
        assert editor.headers["cache-control"] == "no-store"
        assert len(calls) == 1
        assert 'id="draft-title"' not in (await reader.get(path)).text
        assert len(calls) == 1

        light = await reader.get(path + "?theme=light")
        assert 'data-theme="light"' in light.text and len(calls) == 2
        assert (await reader.get(path + "?theme=light")).status_code == 200 and len(calls) == 2
        assert 'data-theme="dark"' in (await reader.get(path + "?theme=other")).text

        conditional = await reader.get(path, headers={"If-None-Match": guest.headers["etag"]})
        assert conditional.status_code == 304 and not conditional.content
        assert conditional.headers["etag"] == guest.headers["etag"]
        assert conditional.headers["cache-control"] == "private, no-cache"
        assert len(calls) == 2

        updated = await owner.put(
            "/articles" + path, headers={**WRITE_HEADERS, "If-Match": etag},
            json={"markdown": "# Updated heading"},
        )
        assert updated.status_code == 204
        changed = await reader.get(path)
        assert "<h1>Updated heading</h1>" in changed.text and len(calls) == 3
        assert changed.headers["etag"].startswith('"v2-')

        parallel_path, _ = await _publish(owner, {
            "title": "Parallel", "author_name": "Author", "markdown": "Parallel marker",
        })
        baseline = len(calls)
        delay[0] = 0.15
        responses = await asyncio.gather(
            reader.get(parallel_path), reader2.get(parallel_path)
        )
        delay[0] = 0.0
        assert all(response.status_code == 200 for response in responses)
        assert all("Parallel marker" in response.text for response in responses)
        assert len(calls) == baseline + 1
        assert len(app.state.public_cache) <= app.state.public_cache.max_entries


@pytest.mark.parametrize(("allow_external", "allow_indexing"), [
    (True, True), (True, False), (False, True), (False, False),
])
async def test_external_images_and_indexing_matrix_with_policy_cache_invalidation(
    apps, monkeypatch, allow_external, allow_indexing
):
    monkeypatch.setenv("MARKLETTO_ALLOW_EXTERNAL_IMAGES", "true" if allow_external else "false")
    monkeypatch.setenv("MARKLETTO_ALLOW_INDEXING", "true" if allow_indexing else "false")
    app = apps()
    local = "/media/images/00000000-0000-0000-0000-000000000000"
    markdown = f"![Ext](https://example.test/a.png)\n\n![Local]({local})"
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        path, _ = await _publish(owner, {
            "title": "Policy", "author_name": "Author", "markdown": markdown,
        })
        page = await reader.get(path)
        assert page.status_code == 200
        if allow_external:
            assert 'src="https://example.test/a.png"' in page.text
            assert "img-src 'self' https:" in page.headers["content-security-policy"]
        else:
            assert "https://example.test/a.png" not in page.text
            assert 'alt="Ext"' in page.text
            assert "img-src 'self';" in page.headers["content-security-policy"]
            assert "https:" not in page.headers["content-security-policy"].split("img-src", 1)[1].split(";", 1)[0]
        assert f'src="{local}"' in page.text
        if allow_indexing:
            assert "x-robots-tag" not in page.headers
            assert 'name="robots"' not in page.text
        else:
            assert "noindex" in page.headers["x-robots-tag"]
            assert '<meta name="robots" content="noindex, nofollow">' in page.text

        editor = await owner.get(path)
        assert editor.status_code == 200
        assert f'data-allow-external-images="{"true" if allow_external else "false"}"' in editor.text
        assert "no-store" in editor.headers["cache-control"]
        if not allow_external:
            assert "img-src 'self';" in editor.headers["content-security-policy"]
        # The saved document is never rewritten by the policy switch.
        with app.state.engine.connect() as conn:
            stored = conn.scalar(
                text("SELECT markdown FROM articles WHERE public_id = :id"),
                {"id": UUID(path.rsplit("/", 1)[-1])},
            )
        assert stored == markdown

        preview = await reader.post("/preview", json={"markdown": markdown})
        if allow_external:
            assert 'src="https://example.test/a.png"' in preview.text
        else:
            assert "https://example.test/a.png" not in preview.text
            assert 'alt="Ext"' in preview.text


async def test_policy_change_invalidates_filled_cache_without_erasing_source(apps, monkeypatch):
    import app.drafts as drafts

    original_render = drafts.render_markdown
    calls = []
    monkeypatch.setattr(drafts, "render_markdown", lambda *a, **k: calls.append(1) or original_render(*a, **k))
    monkeypatch.setenv("MARKLETTO_ALLOW_EXTERNAL_IMAGES", "true")
    monkeypatch.setenv("MARKLETTO_ALLOW_INDEXING", "true")
    app = apps()
    markdown = "![External](https://example.test/policy.png)"
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        path, _ = await _publish(owner, {"title": "Switch", "author_name": "Author", "markdown": markdown})
        first = await reader.get(path)
        assert 'src="https://example.test/policy.png"' in first.text and len(calls) == 1
        app.state.security_settings.allow_external_images = False
        app.state.security_settings.allow_indexing = False
        second = await reader.get(path)
        assert "https://example.test/policy.png" not in second.text
        assert "noindex" in second.headers["x-robots-tag"]
        assert len(calls) == 2
        with app.state.engine.connect() as conn:
            stored = conn.scalar(
                text("SELECT markdown FROM articles WHERE public_id = :id"),
                {"id": UUID(path.rsplit("/", 1)[-1])},
            )
        assert stored == markdown


async def test_read_only_embed_for_owner_and_frame_policy(apps):
    app = apps()
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        path, _ = await _publish(owner, {
            "title": "Embeddable", "author_name": "Author", "markdown": "# Read only",
        })
        public_id = path.rsplit("/", 1)[-1]
        owner_page = await owner.get(path)
        assert 'id="draft-title"' in owner_page.text
        assert "frame-ancestors 'none'" in owner_page.headers["content-security-policy"]
        assert owner_page.headers["x-frame-options"] == "DENY"

        embed = await owner.get(f"/embed/{public_id}")
        assert embed.status_code == 200
        assert 'id="draft-title"' not in embed.text and "<h1>Read only</h1>" in embed.text
        assert "frame-ancestors https:" in embed.headers["content-security-policy"]
        assert "x-frame-options" not in embed.headers
        embed_query = await owner.get(path + "?embed=1")
        assert 'id="draft-title"' not in embed_query.text
        iframe_dest = await owner.get(path, headers={"Sec-Fetch-Dest": "iframe"})
        assert 'id="draft-title"' not in iframe_dest.text
        assert "frame-ancestors https:" in iframe_dest.headers["content-security-policy"]

        guest = await reader.get(path)
        assert 'id="draft-title"' not in guest.text
        assert "frame-ancestors https:" in guest.headers["content-security-policy"]
        assert "x-frame-options" not in guest.headers

        home = await owner.get("/")
        assert "frame-ancestors 'none'" in home.headers["content-security-policy"]
        assert home.headers["x-frame-options"] == "DENY"
        legacy = await reader.get(f"/articles/{public_id}")
        assert legacy.status_code in (301, 308)
        assert legacy.headers["x-content-type-options"] == "nosniff"
        assert legacy.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"


async def test_rate_limits_shared_across_apps_recover_and_preserve_reading(apps, monkeypatch):
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE", "2")
    import app.drafts as drafts

    original_render = drafts.render_markdown
    renders = []
    monkeypatch.setattr(drafts, "render_markdown", lambda *a, **k: renders.append(1) or original_render(*a, **k))
    app_one = apps()
    app_two = apps()
    async with (
        LifespanManager(app_one) as manager_one,
        LifespanManager(app_two) as manager_two,
        browser(manager_one) as client_one,
        browser(manager_two) as client_two,
        browser(manager_one) as reader,
    ):
        await establish_session(client_one)
        path, _ = await _publish(client_one, {
            "title": "Reading stays open", "author_name": "Author", "markdown": "Read me",
        })
        first = await reader.post("/preview", json={"markdown": "a"})
        assert first.status_code == 200
        render_count = len(renders)
        limited = await client_two.post("/preview", json={"markdown": "blocked"})
        assert limited.status_code == 429 and int(limited.headers["retry-after"]) >= 1
        assert len(renders) == render_count
        assert (await reader.get(path)).status_code == 200
        assert (await reader.get("/")).status_code == 200
        # Simulate the interval passing in the shared database bucket (no long load wait).
        with app_one.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE rate_limit_buckets SET updated_at = now() - interval '31 seconds' "
                     "WHERE bucket_key = 'preview:ip:127.0.0.1'")
            )
        recovered = await client_two.post("/preview", json={"markdown": "c"})
        assert recovered.status_code == 200


async def test_write_and_upload_budgets_small_recover_and_block_before_decode(apps, monkeypatch):
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE", "60")
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_UPLOAD_PER_MINUTE", "2")
    import app.media as media

    original_decode = media.decode_image_isolated
    decoded = []

    def counting_decode(data, format_name):
        decoded.append(format_name)
        return original_decode(data, format_name)

    monkeypatch.setattr(media, "decode_image_isolated", counting_decode)
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as client:
        await establish_session(client)
        for _ in range(29):
            assert (await client.post("/author", headers=WRITE_HEADERS)).status_code == 204
        limited = await client.post("/author", headers=WRITE_HEADERS)
        assert limited.status_code == 429 and limited.headers["retry-after"]
        assert (await client.get("/")).status_code == 200
        await asyncio.sleep(1.15)
        assert (await client.post("/author", headers=WRITE_HEADERS)).status_code == 204

        first = await client.post(
            "/media/images", headers=upload_headers(), content=png()
        )
        assert first.status_code == 201 and len(decoded) == 1
        second = await client.post(
            "/media/images", headers=upload_headers(), content=png()
        )
        assert second.status_code == 429 and second.headers["retry-after"]
        assert len(decoded) == 1
        assert len(list(app.state.media_dir.iterdir())) == 1
        assert (await client.get("/")).status_code == 200


async def test_operator_takedown_closes_only_removed_article_and_unshared_media(media_apps):
    create_app, root = media_apps
    app = create_app()
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        shared = (await owner.post("/media/images", headers=upload_headers(), content=png())).headers["location"]
        unique = (await owner.post("/media/images", headers=upload_headers(), content=png())).headers["location"]
        path_a, _ = await _publish(owner, article(f"![Shared]({shared})\n\n![Unique]({unique})"))
        path_b, _ = await _publish(owner, article(f"![Shared again]({shared})"))
        public_a = UUID(path_a.rsplit("/", 1)[-1])
        assert (await reader.get(shared)).status_code == 200
        assert (await reader.get(unique)).status_code == 200

        dry = takedown_article(app.state.engine, public_a, dry_run=True)
        assert dry["found"] is True and dry["deleted"] is False
        assert set(dry["images"]) == {shared.rsplit('/', 1)[-1], unique.rsplit('/', 1)[-1]}
        assert (await reader.get(path_a)).status_code == 200

        done = takedown_article(app.state.engine, public_a)
        assert done["deleted"] is True
        assert (await reader.get(path_a)).status_code == 404
        assert (await reader.get(path_b)).status_code == 200
        assert (await reader.get(shared)).status_code == 200
        assert (await reader.get(unique)).status_code == 404
        with app.state.engine.connect() as conn:
            count = conn.scalar(
                text("SELECT count(*) FROM articles WHERE public_id = :id"), {"id": public_a}
            )
        assert count == 0
        # Cleanup protects legacy/unmarked files once, then removes the unique one later.
        now = datetime.now(UTC)
        cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        later = now + timedelta(hours=5, seconds=1)
        result = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=later)
        assert not (root / f"{unique.rsplit('/', 1)[-1]}.png").exists()
        assert (root / f"{shared.rsplit('/', 1)[-1]}.png").is_file()
        assert (await reader.get(shared)).status_code == 200
        assert result["errors"] == []


async def test_cookie_lifetime_refreshes_with_permission_and_session_activity(apps):
    app = apps()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        token = owner.cookies[COOKIE]
        digest = sha256(token.encode("ascii")).digest()
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE browser_sessions SET expires_at = now() + interval '10 days' "
                     "WHERE token_hash = :d"),
                {"d": digest},
            )
        created = await owner.post("/articles", headers=WRITE_HEADERS, json={
            "title": "Cookie lifetime", "author_name": "Author", "markdown": "Body",
        })
        assert created.status_code == 201
        set_cookie = created.headers["set-cookie"]
        assert f"__Host-markletto-author={token}" in set_cookie
        max_age = int(re.search(r"Max-Age=(\d+)", set_cookie)[1])
        assert max_age > 300 * 24 * 60 * 60
        with app.state.engine.connect() as conn:
            session_expiry = conn.scalar(
                text("SELECT expires_at FROM browser_sessions WHERE token_hash = :d"),
                {"d": digest},
            )
        assert session_expiry > datetime.now(UTC) + timedelta(days=300)

        # Calling /author with an existing valid session aligns the cookie with
        # the remaining server-side session lifetime (no new permission granted).
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE browser_sessions SET expires_at = now() + interval '10 days' "
                     "WHERE token_hash = :d"),
                {"d": digest},
            )
        confirmed = await owner.post("/author", headers=WRITE_HEADERS)
        assert confirmed.status_code == 204
        set_cookie = confirmed.headers["set-cookie"]
        assert f"__Host-markletto-author={token}" in set_cookie
        reflected = int(re.search(r"Max-Age=(\d+)", set_cookie)[1])
        assert 8 * 24 * 60 * 60 < reflected <= 11 * 24 * 60 * 60


async def test_session_cookie_rotation_does_not_bypass_source_budget(apps, monkeypatch):
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_WRITE_PER_MINUTE", "6")
    app = apps()
    async with (
        LifespanManager(app) as manager,
        browser(manager) as first,
        browser(manager) as second,
    ):
        assert (await first.post("/author", headers=WRITE_HEADERS)).status_code == 204
        assert (await first.post("/author", headers=WRITE_HEADERS)).status_code == 204
        assert (await second.post("/author", headers=WRITE_HEADERS)).status_code == 204
        blocked = await second.post("/articles", headers=WRITE_HEADERS, json={
            "title": "Rotated session", "author_name": "Author", "markdown": "Blocked",
        })
        assert blocked.status_code == 429 and blocked.headers["retry-after"]
        assert (await second.get("/")).status_code == 200
        with app.state.engine.connect() as conn:
            assert conn.scalar(text("SELECT count(*) FROM articles")) == 0


async def test_structured_security_events_hide_sensitive_markers(apps, monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger="markletto.security")
    monkeypatch.setenv("MARKLETTO_RATE_LIMIT_PREVIEW_PER_MINUTE", "4")
    monkeypatch.setenv("MAX_JSON_BODY_BYTES", "1024")
    app = apps()
    secret_markdown = "article-private-marker"
    secret_query = "query-secret-marker"
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as other,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        cookie_token = owner.cookies[COOKIE]
        publish_key = "publish-key-marker-" + "k" * 48
        created = await owner.post(
            "/articles",
            headers={**WRITE_HEADERS, "X-Markletto-Publish-Key": publish_key},
            json={"title": "Secret title marker", "author_name": "Author", "markdown": secret_markdown},
        )
        assert created.status_code == 201
        path = created.headers["location"]
        etag = created.headers["etag"]

        denied = await owner.post("/author", headers={"Origin": ORIGIN})
        assert denied.status_code == 403
        denied_id = denied.headers["x-request-id"]
        assert any(
            record.get("type") == "access.denied" and record.get("status") == 403
            and record.get("request_id") == denied_id and record.get("route") == "/author"
            for record in map(json.loads, caplog.messages)
        )
        await establish_session(other)
        foreign = await other.put(
            "/articles" + path, headers={**WRITE_HEADERS, "If-Match": etag},
            json={"title": "Foreign"},
        )
        assert foreign.status_code == 404
        public_read = await reader.get(path + f"?secret={secret_query}")
        assert public_read.status_code == 200
        too_large = await owner.post(
            "/preview", content=b'{"markdown":"' + b"x" * 5000 + b'"}',
            headers={"Content-Type": "application/json"},
        )
        assert too_large.status_code == 413
        first_preview = await reader.post("/preview", json={"markdown": "ok"})
        assert first_preview.status_code == 200
        limited = await reader.post("/preview", json={"markdown": "ok"})
        assert limited.status_code == 429
        bad_upload = await owner.post(
            "/media/images", headers={**WRITE_HEADERS, "Content-Type": "image/png"}, content=b"not-png"
        )
        assert bad_upload.status_code == 415
        cleanup_unused_images(app.state.engine, app.state.media_dir, ORIGIN, 5)

    records = [json.loads(message) for message in caplog.messages]
    types = {record["type"] for record in records}
    assert {"access.denied", "request.too_large", "rate_limit.exceeded", "media.rejected", "media.cleanup"} <= types
    statuses = {(record["type"], record.get("status")) for record in records}
    assert ("access.denied", 403) in statuses
    assert ("access.denied", 404) in statuses
    assert ("request.too_large", 413) in statuses
    assert ("rate_limit.exceeded", 429) in statuses
    for record in records:
        assert record["time"] and record["route"] and record["request_id"]
    logged = caplog.text
    for marker in (cookie_token, publish_key, secret_markdown, secret_query, "Secret title marker",
                   "markletto_test", "127.0.0.1:55441"):
        assert marker not in logged
    # A successful read does not create a failure event with query details.
    assert "secret=" not in logged
