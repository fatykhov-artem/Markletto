import os
from hashlib import sha256
from secrets import token_urlsafe
from uuid import uuid4

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.engine import make_url

pytestmark = pytest.mark.integration


def _conninfo(url: str, database: str | None = None) -> str:
    parsed = make_url(url)
    if database is not None:
        parsed = parsed.set(database=database)
    return parsed.render_as_string(hide_password=False).replace(
        "postgresql+psycopg://", "postgresql://", 1
    )


def test_migration_0007_preserves_data_and_disables_legacy_recovery(monkeypatch):
    base_url = os.environ.get("MARKLETTO_TEST_DATABASE_URL")
    if not base_url:
        pytest.skip("Set MARKLETTO_TEST_DATABASE_URL for migration integration test")
    database = f"markletto_migration_{uuid4().hex[:12]}_test"
    parsed = make_url(base_url)
    maintenance = _conninfo(base_url, "postgres")
    with psycopg.connect(maintenance, autocommit=True) as admin:
        admin.execute(f'CREATE DATABASE "{database}"')
    temp_url = parsed.set(database=database).render_as_string(hide_password=False)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", temp_url)
    monkeypatch.delenv("MARKLETTO_DATABASE_URL_FILE", raising=False)
    try:
        command.upgrade(Config("alembic.ini"), "0006_code_block_settings")
        author_id = uuid4()
        article_id = uuid4()
        draft_id = uuid4()
        media_one = uuid4()
        media_two = uuid4()
        media_three = uuid4()
        media_four = uuid4()
        public_id = uuid4()
        old_cookie = token_urlsafe(32)
        old_key_hash = sha256(token_urlsafe(32).encode("ascii")).digest()
        with psycopg.connect(_conninfo(temp_url), autocommit=True) as conn:
            conn.execute(
                "INSERT INTO authors (id, token_hash, expires_at) VALUES (%s, %s, now() + interval '1 year')",
                (author_id, sha256(old_cookie.encode("ascii")).digest()),
            )
            conn.execute(
                "INSERT INTO media_images (id, author_id, created_at) VALUES (%s, %s, now() - interval '2 days'), "
                "(%s, %s, now() - interval '2 days'), (%s, %s, now() - interval '2 days'), "
                "(%s, %s, now() - interval '2 days')",
                (media_one, author_id, media_two, author_id, media_three, author_id, media_four, author_id),
            )
            conn.execute(
                "INSERT INTO articles (id, author_id, title, author_name, markdown, status, version, "
                "publish_key_hash, publish_author_created, public_id, published_at, code_settings) "
                "VALUES (%s, %s, 'Published', 'Author', %s, 'published', 2, %s, true, %s, now(), '[]'::json)",
                (
                    article_id, author_id, f"![One](/media/images/{media_one})", old_key_hash, public_id,
                ),
            )
            conn.execute(
                "INSERT INTO articles (id, author_id, title, author_name, markdown, status, version, code_settings) "
                "VALUES (%s, %s, 'Legacy draft', 'Author', %s, 'draft', 1, '[]'::json)",
                (
                    draft_id, author_id,
                    f"![Two](/media/images/{media_two})\n\n"
                    f"![Absolute](https://localhost:8000/media/images/{media_three})\n\n"
                    f"![Foreign](https://other.example/media/images/{media_four})",
                ),
            )
            before_titles = conn.execute(
                "SELECT id, title, markdown, public_id, status FROM articles ORDER BY title"
            ).fetchall()

        command.upgrade(Config("alembic.ini"), "head")
        with psycopg.connect(_conninfo(temp_url), autocommit=True) as conn:
            after = conn.execute(
                "SELECT id, title, markdown, public_id, status FROM articles ORDER BY title"
            ).fetchall()
            assert after == before_titles
            token_hash, expires_at = conn.execute(
                "SELECT token_hash, expires_at FROM authors WHERE id = %s", (author_id,)
            ).fetchone()
            assert token_hash != sha256(old_cookie.encode("ascii")).digest()
            assert expires_at.timestamp() < __import__("time").time()
            assert conn.execute("SELECT count(*) FROM browser_sessions").fetchone()[0] == 0
            assert conn.execute("SELECT count(*) FROM article_permissions").fetchone()[0] == 0
            assert conn.execute(
                "SELECT publish_author_created FROM articles WHERE id = %s", (article_id,)
            ).fetchone()[0] is False
            attached = conn.execute(
                "SELECT attached_at IS NOT NULL, orphaned_at, delete_requested_at FROM media_images "
                "WHERE id = %s", (media_one,)
            ).fetchone()
            assert attached == (True, None, None)
            links = {
                (row[0], row[1])
                for row in conn.execute("SELECT article_id, image_id FROM article_images").fetchall()
            }
            assert links == {
                (article_id, media_one), (draft_id, media_two), (draft_id, media_three),
            }
            assert (draft_id, media_four) not in links
            # Public links are only served through published articles; legacy draft remains stored.
            assert conn.execute(
                "SELECT count(*) FROM articles WHERE id = %s", (draft_id,)
            ).fetchone()[0] == 1

        # Downgrade must not restore old token auth or recovery flags.
        command.downgrade(Config("alembic.ini"), "0006_code_block_settings")
        with psycopg.connect(_conninfo(temp_url), autocommit=True) as conn:
            assert conn.execute(
                "SELECT count(*) FROM information_schema.tables WHERE table_name = 'browser_sessions'"
            ).fetchone()[0] == 0
            token_hash = conn.execute(
                "SELECT token_hash FROM authors WHERE id = %s", (author_id,)
            ).fetchone()[0]
            assert token_hash != sha256(old_cookie.encode("ascii")).digest()
            assert conn.execute(
                "SELECT publish_author_created FROM articles WHERE id = %s", (article_id,)
            ).fetchone()[0] is False
            assert conn.execute("SELECT count(*) FROM articles").fetchone()[0] == 2
        command.upgrade(Config("alembic.ini"), "head")
    finally:
        with psycopg.connect(maintenance, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)')
