import asyncio
import os
import threading
import time
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import pytest
from asgi_lifespan import LifespanManager
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.media import MediaDecodeGate
from app.media_cleanup import cleanup_unused_images
from test_author_requests import COOKIE, ORIGIN, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser
from test_media_postgres import article, media_apps, png, upload_headers

pytestmark = [pytest.mark.integration, pytest.mark.anyio]


async def _upload(client, body=None, mime="image/png"):
    return await client.post("/media/images", headers=upload_headers(mime), content=body or png())


async def _publish(client, markdown, title="Media article"):
    response = await client.post(
        "/articles", headers=WRITE_HEADERS,
        json=article(markdown) | {"title": title},
    )
    assert response.status_code == 201, response.text
    return response.headers["location"], response.headers["etag"]


async def test_exif_gps_metadata_is_removed_and_orientation_is_applied(media_apps):
    create_app, _ = media_apps
    image = Image.new("RGB", (8, 4), "red")
    for y in range(2):
        for x in range(4):
            image.putpixel((x, y), (0, 255, 0))
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees
    exif[0x010E] = "secret-exif-marker"
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (55.0, 45.0, 0.0)
    gps[3] = "E"
    gps[4] = (37.0, 37.0, 0.0)
    data = BytesIO()
    image.save(data, format="JPEG", exif=exif)
    source = data.getvalue()
    with Image.open(BytesIO(source)) as check:
        assert check.getexif().get(0x0112) == 6
    async with LifespanManager(create_app()) as manager, browser(manager) as owner:
        await establish_session(owner)
        uploaded = await _upload(owner, source, "image/jpeg")
        assert uploaded.status_code == 201
        served = await owner.get(uploaded.headers["location"])
        assert served.headers["content-type"] == "image/png"
        assert b"secret-exif-marker" not in served.content
        assert b"GPS" not in served.content
        with Image.open(BytesIO(served.content)) as decoded:
            assert decoded.format == "PNG"
            assert decoded.size == (4, 8)
            assert len(decoded.getexif()) == 0
            green = [
                (x, y) for y in range(decoded.height) for x in range(decoded.width)
                if (lambda p: p[1] > p[0] + 80 and p[1] > p[2] + 80)(decoded.getpixel((x, y)))
            ]
            assert len(green) >= 4


async def test_animation_and_unsupported_formats_are_rejected(media_apps):
    create_app, root = media_apps
    webp = BytesIO()
    frames = [Image.new("RGB", (4, 4), color) for color in ("red", "blue")]
    frames[0].save(webp, format="WEBP", save_all=True, append_images=frames[1:])
    apng = BytesIO()
    frames[0].save(apng, format="PNG", save_all=True, append_images=frames[1:])
    gif = BytesIO()
    frames[0].save(gif, format="GIF", save_all=True, append_images=frames[1:])
    cases = [
        ("image/webp", webp.getvalue()),
        ("image/png", apng.getvalue()),
        ("image/gif", gif.getvalue()),
        ("image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
    ]
    async with LifespanManager(create_app()) as manager, browser(manager) as owner:
        await establish_session(owner)
        for mime, body in cases:
            response = await _upload(owner, body, mime)
            assert response.status_code == 415, mime
            assert "set-cookie" not in response.headers
        assert not list(root.glob("*.png"))


async def test_decoder_worker_has_minimal_environment_and_no_media_path(media_apps, monkeypatch):
    create_app, root = media_apps
    monkeypatch.setenv("MARKLETTO_SECRET_MARKER", "must-not-reach-worker")
    import app.media as media

    captured = []
    original_popen = media.subprocess.Popen

    def capture_popen(*args, **kwargs):
        captured.append({"args": args, "kwargs": kwargs})
        return original_popen(*args, **kwargs)

    monkeypatch.setattr(media.subprocess, "Popen", capture_popen)
    async with LifespanManager(create_app()) as manager, browser(manager) as owner:
        await establish_session(owner)
        response = await _upload(owner)
        assert response.status_code == 201
    assert len(captured) == 1
    call = captured[0]
    command = call["args"][0]
    kwargs = call["kwargs"]
    assert command[1] == "-I" and command[2].endswith("media_worker.py")
    env = kwargs["env"]
    assert not any(key.startswith("MARKLETTO_") for key in env)
    assert "markletto_test" not in str(env) and "must-not-reach-worker" not in str(env)
    cwd = Path(kwargs["cwd"])
    assert cwd != root and root not in cwd.parents and not cwd.exists()
    assert len(list(root.glob("*.png"))) == 1


@pytest.mark.parametrize("script", [
    "import time\ntime.sleep(10)\n",
    "import sys\nsys.stderr.write('not-json')\nsys.exit(2)\n",
])
async def test_decoder_failure_or_timeout_does_not_stop_api_or_leave_files(
    media_apps, monkeypatch, tmp_path, script
):
    create_app, root = media_apps
    import app.media as media

    worker = tmp_path / "worker.py"
    worker.write_text(script, encoding="utf-8")
    monkeypatch.setattr(media, "WORKER_SCRIPT", worker)
    monkeypatch.setattr(media, "WORKER_TIMEOUT_SECONDS", 0.4)
    app = create_app()
    async with (
        LifespanManager(app) as manager,
        browser(manager) as owner,
        browser(manager) as reader,
    ):
        await establish_session(owner)
        path, _ = await _publish(owner, "Existing article stays readable")
        failed = await _upload(owner)
        assert failed.status_code == 503
        assert "set-cookie" not in failed.headers
        assert not list(root.glob("*"))
        assert (await reader.get(path)).status_code == 200
        assert (await reader.get("/health")).status_code == 200
        with app.state.engine.connect() as conn:
            assert conn.scalar(text("SELECT count(*) FROM media_images")) == 0


async def test_decode_gate_bounds_waiting_queue():
    gate = MediaDecodeGate(max_active=1, max_waiting=1)
    started = asyncio.Event()
    release = asyncio.Event()

    async def hold():
        async with gate:
            started.set()
            await release.wait()

    first = asyncio.create_task(hold())
    await started.wait()

    async def wait_once():
        async with gate:
            return "done"

    second = asyncio.create_task(wait_once())
    await asyncio.sleep(0.02)
    with pytest.raises(HTTPException) as error:
        async with gate:
            pass
    assert error.value.status_code == 429
    assert error.value.headers["Retry-After"] == "1"
    release.set()
    await first
    assert await second == "done"


async def test_cleanup_threshold_undo_two_links_and_saved_draft(media_apps):
    create_app, root = media_apps
    app = create_app()
    now = datetime.now(UTC)
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        image = await _upload(owner)
        assert image.status_code == 201
        image_path = image.headers["location"]
        image_id = image_path.rsplit("/", 1)[-1]
        path_a, etag_a = await _publish(owner, f"![Photo]({image_path})", "A")
        assert (await reader.get(image_path)).status_code == 200

        removed = await owner.put(
            "/articles" + path_a, headers={**WRITE_HEADERS, "If-Match": etag_a},
            json={"markdown": "No image now"},
        )
        assert removed.status_code == 204
        assert (await reader.get(image_path)).status_code == 404
        with app.state.engine.connect() as conn:
            orphaned_at, attached_at = conn.execute(
                text("SELECT orphaned_at, attached_at FROM media_images WHERE id = :id"),
                {"id": image_id},
            ).one()
        assert orphaned_at is not None and attached_at is not None

        before = orphaned_at + timedelta(hours=4, minutes=59, seconds=59)
        result = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=before)
        assert result["deleted_rows"] == 0
        assert (root / f"{image_id}.png").is_file()

        # Undo before cleanup: reattaching resets the timer and preserves the file.
        restored = await owner.put(
            "/articles" + path_a, headers={**WRITE_HEADERS, "If-Match": removed.headers["etag"]},
            json={"markdown": f"![Photo]({image_path})"},
        )
        assert restored.status_code == 204
        assert (await reader.get(image_path)).status_code == 200
        with app.state.engine.connect() as conn:
            row = conn.execute(
                text("SELECT attached_at, orphaned_at FROM media_images WHERE id = :id"),
                {"id": image_id},
            ).one()
        assert row.orphaned_at is None
        after_undo = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5, now=orphaned_at + timedelta(hours=10)
        )
        assert after_undo["deleted_rows"] == 0 and (root / f"{image_id}.png").is_file()

        # Removing again starts a fresh 5-hour window; exactly 5 hours is eligible.
        removed_again = await owner.put(
            "/articles" + path_a, headers={**WRITE_HEADERS, "If-Match": restored.headers["etag"]},
            json={"markdown": "Removed again"},
        )
        assert removed_again.status_code == 204
        with app.state.engine.connect() as conn:
            second_orphan = conn.scalar(
                text("SELECT orphaned_at FROM media_images WHERE id = :id"), {"id": image_id}
            )
        assert second_orphan > orphaned_at
        kept = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5,
            now=second_orphan + timedelta(hours=4, minutes=59, seconds=59),
        )
        assert kept["deleted_rows"] == 0 and (root / f"{image_id}.png").is_file()
        deleted = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5, now=second_orphan + timedelta(hours=5)
        )
        assert deleted["errors"] == []
        assert deleted["deleted_rows"] == 1 and deleted["deleted_files"] == 1
        assert not (root / f"{image_id}.png").exists()
        assert (await reader.get(image_path)).status_code == 404
        assert (await owner.get(image_path)).status_code == 404

        # Two references keep the file protected until the last link is removed.
        shared = await _upload(owner)
        shared_path = shared.headers["location"]
        shared_id = shared_path.rsplit("/", 1)[-1]
        path_one, etag_one = await _publish(owner, f"![One]({shared_path})", "One")
        path_two, etag_two = await _publish(owner, f"![Two]({shared_path})", "Two")
        assert (await owner.put(
            "/articles" + path_one, headers={**WRITE_HEADERS, "If-Match": etag_one},
            json={"markdown": "One removed"},
        )).status_code == 204
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT orphaned_at FROM media_images WHERE id = :id"), {"id": shared_id}
            ) is None
        future = datetime.now(UTC) + timedelta(hours=10)
        assert cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=future)["deleted_rows"] in (0, 1)
        assert (root / f"{shared_id}.png").is_file()
        assert (await reader.get(shared_path)).status_code == 200
        assert (await owner.put(
            "/articles" + path_two, headers={**WRITE_HEADERS, "If-Match": etag_two},
            json={"markdown": "Two removed"},
        )).status_code == 204
        assert (await reader.get(shared_path)).status_code == 404
        with app.state.engine.connect() as conn:
            orphan = conn.scalar(
                text("SELECT orphaned_at FROM media_images WHERE id = :id"), {"id": shared_id}
            )
        assert orphan is not None
        deleted_shared = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5, now=orphan + timedelta(hours=5)
        )
        assert deleted_shared["deleted_rows"] >= 1
        assert not (root / f"{shared_id}.png").exists()

        # A saved draft (Markdown reference without article_images row) also protects the file.
        draft_image = await _upload(owner)
        draft_path = draft_image.headers["location"]
        draft_id = draft_path.rsplit("/", 1)[-1]
        with app.state.engine.begin() as conn:
            author_id = conn.scalar(
                text("SELECT author_id FROM browser_sessions WHERE token_hash = :d"),
                {"d": __import__("hashlib").sha256(owner.cookies[COOKIE].encode("ascii")).digest()},
            )
            conn.execute(
                text(
                    "INSERT INTO articles (id, author_id, title, author_name, markdown) "
                    "VALUES (:id, :author, 'Draft', 'Author', :markdown)"
                ),
                {"id": uuid4(), "author": author_id, "markdown": f"![Draft]({draft_path})"},
            )
            conn.execute(
                text("UPDATE media_images SET created_at = :old WHERE id = :id"),
                {"old": now - timedelta(days=2), "id": draft_id},
            )
        kept_draft = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=future)
        assert (root / f"{draft_id}.png").is_file()
        assert kept_draft["errors"] == []


async def test_legacy_upload_without_detach_timestamp_gets_protective_window(media_apps):
    create_app, root = media_apps
    app = create_app()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        uploaded = await _upload(owner)
        image_id = uploaded.headers["location"].rsplit("/", 1)[-1]
        now = datetime.now(UTC)
        old = now - timedelta(days=3)
        with app.state.engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE media_images SET created_at = :old, attached_at = :old, orphaned_at = NULL "
                    "WHERE id = :id"
                ),
                {"old": old, "id": image_id},
            )
        first = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        assert first["deleted_rows"] == 0 and (root / f"{image_id}.png").is_file()
        with app.state.engine.connect() as conn:
            orphaned = conn.scalar(
                text("SELECT orphaned_at FROM media_images WHERE id = :id"), {"id": image_id}
            )
        assert orphaned is not None and abs((orphaned - now).total_seconds()) < 5
        still_kept = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5, now=orphaned + timedelta(hours=4, minutes=59)
        )
        assert still_kept["deleted_rows"] == 0
        deleted = cleanup_unused_images(
            app.state.engine, root, ORIGIN, 5, now=orphaned + timedelta(hours=5, seconds=1)
        )
        assert deleted["deleted_rows"] == 1 and not (root / f"{image_id}.png").exists()


async def test_cleanup_retries_after_filesystem_and_database_failures(media_apps, monkeypatch):
    create_app, root = media_apps
    import app.media_cleanup as cleanup_module

    app = create_app()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        uploaded = await _upload(owner)
        image_id = uploaded.headers["location"].rsplit("/", 1)[-1]
        now = datetime.now(UTC)
        with app.state.engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE media_images SET created_at = :old, orphaned_at = :old WHERE id = :id"
                ),
                {"old": now - timedelta(hours=6), "id": image_id},
            )
        path = root / f"{image_id}.png"
        original_unlink = Path.unlink

        def failing_unlink(self, *args, **kwargs):
            if self == path:
                raise OSError(13, "simulated filesystem failure")
            return original_unlink(self, *args, **kwargs)

        with patch.object(Path, "unlink", failing_unlink):
            failed = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        assert failed["errors"]
        assert path.is_file()
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT delete_requested_at FROM media_images WHERE id = :id"), {"id": image_id}
            ) is not None
        retried = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        assert retried["errors"] == [] and retried["deleted_rows"] == 1
        assert not path.exists()

        second = await _upload(owner)
        second_id = second.headers["location"].rsplit("/", 1)[-1]
        second_path = root / f"{second_id}.png"
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE media_images SET created_at = :old, orphaned_at = :old WHERE id = :id"),
                {"old": now - timedelta(hours=6), "id": second_id},
            )
        original_delete = cleanup_module.delete

        def failing_delete(*args, **kwargs):
            raise SQLAlchemyError("simulated database failure")

        monkeypatch.setattr(cleanup_module, "delete", failing_delete)
        db_failed = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        assert db_failed["errors"]
        assert not second_path.exists()
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT delete_requested_at FROM media_images WHERE id = :id"), {"id": second_id}
            ) is not None
        monkeypatch.setattr(cleanup_module, "delete", original_delete)
        db_retried = cleanup_unused_images(app.state.engine, root, ORIGIN, 5, now=now)
        assert db_retried["errors"] == []
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM media_images WHERE id = :id"), {"id": second_id}
            ) == 0


async def test_parallel_publish_and_cleanup_keeps_linked_file(media_apps, monkeypatch):
    create_app, root = media_apps
    import app.drafts as drafts

    app = create_app()
    now = datetime.now(UTC)
    locked = threading.Event()
    release = threading.Event()
    original_update = drafts.update_article_images

    def delayed_update(request, session, article):
        result = original_update(request, session, article)
        locked.set()
        release.wait(timeout=5)
        return result

    monkeypatch.setattr(drafts, "update_article_images", delayed_update)
    async with LifespanManager(app) as manager, browser(manager) as owner, browser(manager) as reader:
        await establish_session(owner)
        uploaded = await _upload(owner)
        image_path = uploaded.headers["location"]
        image_id = image_path.rsplit("/", 1)[-1]
        with app.state.engine.begin() as conn:
            conn.execute(
                text("UPDATE media_images SET created_at = :old WHERE id = :id"),
                {"old": now - timedelta(hours=10), "id": image_id},
            )
        publish_task = asyncio.create_task(owner.post(
            "/articles", headers=WRITE_HEADERS,
            json={"title": "Race", "author_name": "Author", "markdown": f"![Race]({image_path})"},
        ))
        while not locked.is_set():
            await asyncio.sleep(0.02)
        cleanup_result = {}
        cleanup_thread = threading.Thread(target=lambda: cleanup_result.update(
            cleanup_unused_images(
                app.state.engine, root, ORIGIN, 5, now=now + timedelta(hours=1)
            )
        ))
        cleanup_thread.start()
        time.sleep(0.15)
        release.set()
        cleanup_thread.join(timeout=5)
        published = await publish_task
        assert published.status_code == 201
        assert cleanup_result["errors"] == []
        assert (root / f"{image_id}.png").is_file()
        assert (await reader.get(image_path)).status_code == 200
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT count(*) FROM article_images WHERE image_id = :id"), {"id": image_id}
            ) == 1
            assert conn.scalar(
                text("SELECT delete_requested_at FROM media_images WHERE id = :id"), {"id": image_id}
            ) is None


async def test_automatic_cleanup_loop_removes_old_unused_upload(media_apps, monkeypatch):
    create_app, root = media_apps
    import app.media_cleanup as cleanup_module

    monkeypatch.setattr(cleanup_module, "MEDIA_CLEANUP_INTERVAL_SECONDS", 0.05)
    app = create_app()
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)
        uploaded = await _upload(owner)
        image_id = uploaded.headers["location"].rsplit("/", 1)[-1]
        with app.state.engine.begin() as conn:
            author_id = conn.scalar(
                text("SELECT author_id FROM browser_sessions s JOIN authors a ON a.id = s.author_id "
                     "WHERE s.token_hash = :d"),
                {"d": __import__("hashlib").sha256(owner.cookies[COOKIE].encode("ascii")).digest()},
            )
            conn.execute(
                text("UPDATE media_images SET created_at = :old WHERE id = :id"),
                {"old": datetime.now(UTC) - timedelta(hours=6), "id": image_id},
            )
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with app.state.engine.connect() as conn:
                exists = conn.scalar(
                    text("SELECT 1 FROM media_images WHERE id = :id"), {"id": image_id}
                )
            if not exists and not (root / f"{image_id}.png").exists():
                break
            await asyncio.sleep(0.05)
        assert not (root / f"{image_id}.png").exists()
        with app.state.engine.connect() as conn:
            assert conn.scalar(
                text("SELECT 1 FROM media_images WHERE id = :id"), {"id": image_id}
            ) is None
