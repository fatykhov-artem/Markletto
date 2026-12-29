import os
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID, uuid4

import pytest
from asgi_lifespan import LifespanManager
from sqlalchemy import text

from app.media_cleanup import cleanup_unused_images
from test_author_requests import COOKIE, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser
from test_media_postgres import article, media_apps, png, upload_headers

pytestmark = pytest.mark.integration


@pytest.mark.anyio
async def test_cleanup_removes_only_old_unused_images_and_orphans(media_apps):
    create_app, root = media_apps
    app = create_app()
    now = datetime.now(UTC)
    old = now - timedelta(hours=48)
    async with LifespanManager(app) as manager, browser(manager) as owner:
        await establish_session(owner)

        async def upload():
            response = await owner.post("/media/images", headers=upload_headers(), content=png())
            assert response.status_code == 201
            path = response.headers["location"]
            return UUID(path.rsplit("/", 1)[-1]), path

        published_id, published_path = await upload()
        draft_id, draft_path = await upload()
        unused_id, _ = await upload()
        recent_id, recent_path = await upload()
        assert (await owner.post(
            "/articles", headers=WRITE_HEADERS, json=article(f"![Published]({published_path})")
        )).status_code == 201

        token_hash = sha256(owner.cookies[COOKIE].encode("ascii")).digest()
        with app.state.engine.begin() as conn:
            author_id = conn.scalar(
                text("SELECT author_id FROM browser_sessions WHERE token_hash = :hash"),
                {"hash": token_hash},
            )
            conn.execute(text(
                "INSERT INTO articles (id, author_id, title, author_name, markdown) "
                "VALUES (:id, :author, 'Draft with image', 'Author', :markdown)"
            ), {"id": uuid4(), "author": author_id, "markdown": f"![Draft]({draft_path})"})
            conn.execute(text(
                "UPDATE media_images SET created_at = :old WHERE id = :id"
            ), {"old": old, "id": unused_id})
            conn.execute(text(
                "UPDATE media_images SET created_at = :old WHERE id = :id"
            ), {"old": old, "id": published_id})

        old_timestamp = old.timestamp()
        os.utime(root / f"{unused_id}.png", (old_timestamp, old_timestamp))
        orphan_id = uuid4()
        orphan_path = root / f"{orphan_id}.png"
        orphan_path.write_bytes(png())
        os.utime(orphan_path, (old_timestamp, old_timestamp))
        unknown_path = root / "keeper.txt"
        unknown_path.write_text("not an image", encoding="utf-8")
        os.utime(unknown_path, (old_timestamp, old_timestamp))

        dry_run = cleanup_unused_images(
            app.state.engine, root, str(app.state.public_origin), 24, dry_run=True, now=now
        )
        assert str(unused_id) in dry_run["row_candidates"]
        assert str(published_id) not in dry_run["row_candidates"]
        assert str(draft_id) not in dry_run["row_candidates"]
        assert str(recent_id) not in dry_run["row_candidates"]
        assert f"{orphan_id}.png" in dry_run["orphan_files"]
        assert (root / f"{unused_id}.png").is_file()
        assert orphan_path.is_file()

        result = cleanup_unused_images(
            app.state.engine, root, str(app.state.public_origin), 24, now=now
        )
        assert result["errors"] == []
        assert result["deleted_rows"] >= 1
        assert result["deleted_files"] >= 2
        assert not (root / f"{unused_id}.png").exists()
        assert not orphan_path.exists()
        assert (root / f"{published_id}.png").is_file()
        assert (root / f"{draft_id}.png").is_file()
        assert (root / f"{recent_id}.png").is_file()
        assert unknown_path.is_file()
        with app.state.engine.connect() as conn:
            remaining = set(conn.scalars(text("SELECT id FROM media_images")))
        assert unused_id not in remaining
        assert {published_id, draft_id, recent_id} <= remaining
        assert (await owner.get(recent_path)).status_code == 200
